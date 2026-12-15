import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import {
  classifyHysteresisZone,
  computeNextEma,
  evaluateAllCategoriesAdaptiveDifficulty,
  evaluateCategoryAdaptiveDifficulty,
  stepQuestDifficulty,
  validateAdaptiveDifficultyRecommendation,
  type Quest,
  type QuestCategory,
  type QuestDifficulty,
  type QuestEffortFeedback,
  type QuestProposal,
  type SkillProgress,
} from '../src/domain/quest'
import { createJournalEntry, listJournalEntries } from '../src/features/journal/journalService'
import {
  getFinanceWeekId,
  initializeFinanceWallet,
  listFinanceRecords,
} from '../src/features/financeService'
import {
  evaluateAdaptiveDifficultyFromVault,
  evaluateCategoryAdaptiveDifficultyFromVault,
} from '../src/features/quest/adaptiveDifficultyService'
import { acceptQuestProposalRecord } from '../src/features/quest/questApprovalService'
import {
  completeQuestRecord,
  getRpgProfileWithEnvelopeMeta,
  listXpLedgerWithEnvelopeMeta,
  startQuestRecord,
} from '../src/features/quest/questExecutionService'
import {
  deferQuestProposalRecord,
  rejectQuestProposalRecord,
  stageQuestProposal,
} from '../src/features/quest/questProposalService'
import { createTask } from '../src/features/taskService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { changeVaultPassphrase } from '../src/services/encryption/vaultPassphraseService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import { MutationConflictError } from '../src/services/storage/mutationErrors'
import type { VaultRepository } from '../src/services/storage/vaultRepository'
import { InMemoryVaultRepository } from '../src/testFixtures/inMemoryRepository'
import type { TaskItem } from '../src/types/models'

const PASS_1 = 'Ai44b#StrongPass1!'
const PASS_2 = 'Ai44b#RotatedPass2!'

let originalWindowDescriptor: PropertyDescriptor | undefined
let originalIdbDescriptor: PropertyDescriptor | undefined
let originalKeyRangeDescriptor: PropertyDescriptor | undefined

function setupBrowserGlobals() {
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: fakeIndexedDB,
  })
  Object.defineProperty(globalThis, 'IDBKeyRange', {
    configurable: true,
    writable: true,
    value: fakeIDBKeyRange,
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      crypto: globalThis.crypto,
      btoa: globalThis.btoa,
      atob: globalThis.atob,
      indexedDB: fakeIndexedDB,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
}

function makeQuestFixture(params: {
  id: string
  category?: QuestCategory
  difficulty?: QuestDifficulty
  status?: Quest['status']
  estMinutes?: number
  actualMinutes?: number
  effortFeedback?: QuestEffortFeedback
  completedAt?: string
  startedAt?: string
  cancelledAt?: string
  suggestedDeadline?: string
  acceptedAt?: string
  editedFromDifficulty?: QuestDifficulty
  cancelReasonCode?: 'too_difficult' | 'not_enough_time' | 'priority_changed' | 'no_longer_relevant' | 'unclear' | 'other'
}): Quest {
  const category = params.category ?? 'study'
  const difficulty = params.difficulty ?? 'normal'
  const status = params.status ?? 'completed'
  const acceptedAt = params.acceptedAt ?? '2026-12-01T08:00:00.000Z'
  const completedAt =
    status === 'completed'
      ? params.completedAt ?? '2026-12-01T09:00:00.000Z'
      : undefined
  const cancelledAt =
    status === 'cancelled'
      ? params.cancelledAt ?? '2026-12-01T09:00:00.000Z'
      : undefined
  const updatedAt = completedAt ?? cancelledAt ?? acceptedAt

  const transitionHistory: Quest['transitionHistory'] = [
    {
      from: 'pending_approval',
      to: 'accepted',
      actor: 'user',
      reasonCode: params.editedFromDifficulty ? 'user_edited' : 'accepted',
      at: acceptedAt,
      ...(params.editedFromDifficulty
        ? { metadata: { previousDifficulty: params.editedFromDifficulty } }
        : {}),
    },
  ]

  if (params.startedAt) {
    transitionHistory.push({
      from: 'accepted',
      to: 'in_progress',
      actor: 'user',
      reasonCode: 'started',
      at: params.startedAt,
    })
  }
  if (status === 'completed' && completedAt) {
    transitionHistory.push({
      from: 'in_progress',
      to: 'completed',
      actor: 'user',
      reasonCode: 'verified_completion',
      at: completedAt,
    })
  }
  if (status === 'cancelled' && cancelledAt) {
    transitionHistory.push({
      from: params.startedAt ? 'in_progress' : 'accepted',
      to: 'cancelled',
      actor: 'user',
      reasonCode: params.cancelReasonCode ?? 'other',
      at: cancelledAt,
    })
  }

  return {
    schemaVersion: 1,
    id: params.id,
    sourceProposalId: `prop_${params.id}`,
    status,
    title: `Quest ${params.id} luyện tập chuyên sâu`,
    normalizedTitleHash: 'a'.repeat(64),
    description: 'Hoàn thành nhiệm vụ với tiêu chí rõ ràng.',
    category,
    difficulty,
    estMinutes: params.estMinutes ?? 30,
    ...(params.suggestedDeadline ? { suggestedDeadline: params.suggestedDeadline } : {}),
    acceptanceCriteria: [{ id: 'c1', text: 'Hoàn thành đầy đủ các bước đã nêu' }],
    criteriaHash: 'b'.repeat(64),
    reason: 'Phù hợp mục tiêu hiện tại.',
    source: {
      agentKey: 'quest_master',
      origin: params.editedFromDifficulty ? 'user_edited' : 'ai_generated',
      idempotencyKey: `idem_${params.id}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'c'.repeat(64),
    },
    reward: {
      xpReward: 50,
      skillCategory: category,
      formulaVersion: 'xp_v1',
    },
    transitionHistory,
    acceptedAt,
    ...(params.startedAt ? { startedAt: params.startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(params.actualMinutes !== undefined ? { actualMinutes: params.actualMinutes } : {}),
    ...(params.effortFeedback !== undefined ? { effortFeedback: params.effortFeedback } : {}),
    ...(cancelledAt ? { cancelledAt } : {}),
    createdAt: acceptedAt,
    updatedAt,
  }
}

function makeProposalFixture(params: {
  proposalId: string
  category?: QuestCategory
  difficulty?: QuestDifficulty
  status?: QuestProposal['status']
  reasonCode?: string
  at?: string
  estMinutes?: number
}): QuestProposal {
  const at = params.at ?? '2026-12-05T10:00:00.000Z'
  const category = params.category ?? 'study'
  const status = params.status ?? 'deferred'
  return {
    schemaVersion: 1,
    proposalId: params.proposalId,
    status,
    guardLevel: 'L2',
    title: `Đề xuất ${params.proposalId} luyện tập`,
    description: 'Thực hiện một phiên rèn luyện có tiêu chí cụ thể.',
    category,
    difficulty: params.difficulty ?? 'normal',
    estMinutes: params.estMinutes ?? 45,
    acceptanceCriteria: [{ id: 'c1', text: 'Ghi chép kết quả sau phiên học' }],
    reason: 'Gợi ý luyện tập theo mục tiêu.',
    source: {
      agentKey: 'quest_master',
      origin: 'ai_generated',
      idempotencyKey: `idem_${params.proposalId}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'd'.repeat(64),
    },
    previewReward: {
      xpReward: 50,
      skillCategory: category,
      formulaVersion: 'xp_v1',
    },
    transitionHistory: [
      {
        from: 'pending_approval',
        to: status,
        actor: 'user',
        reasonCode: (params.reasonCode ?? 'other') as QuestProposal['transitionHistory'][number]['reasonCode'],
        at,
      },
    ],
    createdAt: '2026-12-05T08:00:00.000Z',
    updatedAt: at,
  }
}

async function createIsolatedBackends() {
  const inMemory = new InMemoryVaultRepository()
  const { canary: memCanary, key: memKey } = await createVaultCanary(PASS_1)
  await inMemory.initializeVaultMetadata({ canary: memCanary })

  const dbName = `mylife_ai44b_${Math.random().toString(36).slice(2)}`
  const idbRepo = new EncryptedRepository(dbName)
  const { canary: idbCanary, key: idbKey } = await createVaultCanary(PASS_1)
  await idbRepo.initializeVaultMetadata({ canary: idbCanary })

  return [
    { name: 'InMemoryVaultRepository', repository: inMemory, vaultKey: memKey, dbName: 'mem' },
    { name: 'EncryptedRepository(IDB)', repository: idbRepo, vaultKey: idbKey, dbName },
  ] as const
}

function makeRawProposal(
  proposalId: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    proposalId,
    guardLevel: 'L2',
    title: `Nhiệm vụ Adaptive Study ${proposalId}`,
    description: 'Hoàn thành bài tập và tự kiểm tra ít nhất 2 bước cụ thể.',
    category: 'study',
    difficulty: 'normal',
    estMinutes: 30,
    suggestedDeadline: '2026-12-28',
    acceptanceCriteria: [
      'Đọc kỹ nội dung và tóm tắt ý chính',
      'Hoàn thành bài tự kiểm tra cuối phiên',
    ],
    reason: 'Phù hợp mục tiêu học tập.',
    source: {
      agentKey: 'study_agent',
      origin: 'ai_generated',
      sourceJobId: `job_${proposalId}`,
      idempotencyKey: `idem_${proposalId}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'e'.repeat(64),
    },
    createdAt: '2026-12-10T08:00:00.000Z',
    expiresAt: '2099-12-31T23:59:59.000Z',
    ...overrides,
  }
}

async function stageAcceptStartAndCompleteQuest(params: {
  vaultKey: CryptoKey
  repository: VaultRepository
  proposalId: string
  category?: QuestCategory
  difficulty?: QuestDifficulty
  estMinutes?: number
  actualMinutes?: number
  effortFeedback?: QuestEffortFeedback
  nowIso: string
  expectedGeneration?: number
}) {
  const gen = params.expectedGeneration ?? 1
  const staged = await stageQuestProposal({
    vaultKey: params.vaultKey,
    repository: params.repository,
    rawProposal: makeRawProposal(params.proposalId, {
      category: params.category ?? 'study',
      difficulty: params.difficulty ?? 'normal',
      estMinutes: params.estMinutes ?? 30,
      createdAt: params.nowIso,
    }),
    expectedGeneration: gen,
    nowIso: params.nowIso,
  })
  const accepted = await acceptQuestProposalRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    proposalId: staged.proposal.proposalId,
    expectedGeneration: gen,
    expectedUpdatedAt: staged.proposal.updatedAt,
    expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
    nowIso: new Date(Date.parse(params.nowIso) + 60_000).toISOString(),
  })
  const started = await startQuestRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    questId: accepted.quest.id,
    expectedGeneration: gen,
    expectedUpdatedAt: accepted.quest.updatedAt,
    expectedEnvelopeUpdatedAt: accepted.questEnvelopeUpdatedAt,
    nowIso: new Date(Date.parse(params.nowIso) + 120_000).toISOString(),
  })
  return completeQuestRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    questId: started.quest.id,
    verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
    expectedGeneration: gen,
    expectedUpdatedAt: started.quest.updatedAt,
    expectedEnvelopeUpdatedAt: started.questEnvelopeUpdatedAt,
    actualMinutes: params.actualMinutes,
    effortFeedback: params.effortFeedback,
    nowIso: new Date(Date.parse(params.nowIso) + 180_000).toISOString(),
  })
}

describe('Phase AI-4.4B — Deterministic Adaptive Difficulty Engine', () => {
  beforeEach(() => {
    originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
    originalIdbDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
    originalKeyRangeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange')
    setupBrowserGlobals()
  })

  afterEach(async () => {
    await closeAllActiveConnections()
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
    }
    if (originalIdbDescriptor) {
      Object.defineProperty(globalThis, 'indexedDB', originalIdbDescriptor)
    }
    if (originalKeyRangeDescriptor) {
      Object.defineProperty(globalThis, 'IDBKeyRange', originalKeyRangeDescriptor)
    }
  })

  it('1. No history (cold start): preserves user-chosen difficulty with insufficient_data and low confidence', () => {
    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'tft',
      quests: [],
      proposals: [],
      userChosenDifficulty: 'hard',
      nowIso: '2026-12-12T10:00:00.000Z',
    })

    expect(rec.currentDifficulty).toBe('hard')
    expect(rec.recommendedDifficulty).toBe('hard')
    expect(rec.direction).toBe('insufficient_data')
    expect(rec.evidenceSampleSize).toBe(0)
    expect(rec.confidence).toBeLessThanOrEqual(0.3)
    expect(rec.dominantFactor).toBe('insufficient_data')
    expect(rec.returningFromBreak).toBe(false)
  })

  it('2. 1–2 relevant samples: refuses premature adaptation even if both are too_easy or too_hard', () => {
    const twoEasy = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'normal',
      quests: [
        makeQuestFixture({
          id: 'q1',
          difficulty: 'normal',
          effortFeedback: 'too_easy',
          completedAt: '2026-12-10T09:00:00.000Z',
        }),
        makeQuestFixture({
          id: 'q2',
          difficulty: 'normal',
          effortFeedback: 'too_easy',
          completedAt: '2026-12-11T09:00:00.000Z',
        }),
      ],
      nowIso: '2026-12-11T12:00:00.000Z',
    })

    expect(twoEasy.evidenceSampleSize).toBe(2)
    expect(twoEasy.direction).toBe('insufficient_data')
    expect(twoEasy.recommendedDifficulty).toBe('normal')

    const oneHard = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'hard',
      quests: [
        makeQuestFixture({
          id: 'q3',
          difficulty: 'hard',
          effortFeedback: 'too_hard',
          completedAt: '2026-12-11T09:00:00.000Z',
        }),
      ],
      nowIso: '2026-12-11T12:00:00.000Z',
    })

    expect(oneHard.evidenceSampleSize).toBe(1)
    expect(oneHard.direction).toBe('insufficient_data')
    expect(oneHard.recommendedDifficulty).toBe('hard')
  })

  it('3. Exact 3 too_easy samples cross EMA >= 0.82 and recommend +1 step up', () => {
    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'normal',
      quests: [
        makeQuestFixture({
          id: 'q1',
          difficulty: 'normal',
          effortFeedback: 'too_easy',
          actualMinutes: 15,
          estMinutes: 30,
          completedAt: '2026-12-10T09:00:00.000Z',
        }),
        makeQuestFixture({
          id: 'q2',
          difficulty: 'normal',
          effortFeedback: 'too_easy',
          actualMinutes: 18,
          estMinutes: 30,
          completedAt: '2026-12-11T09:00:00.000Z',
        }),
        makeQuestFixture({
          id: 'q3',
          difficulty: 'normal',
          effortFeedback: 'too_easy',
          actualMinutes: 16,
          estMinutes: 30,
          completedAt: '2026-12-12T09:00:00.000Z',
        }),
      ],
      nowIso: '2026-12-12T10:00:00.000Z',
    })

    expect(rec.evidenceSampleSize).toBe(3)
    expect(rec.emaScore).toBeGreaterThanOrEqual(0.82)
    expect(rec.currentDifficulty).toBe('normal')
    expect(rec.recommendedDifficulty).toBe('hard')
    expect(rec.direction).toBe('increase')
    expect(rec.dominantFactor).toBe('mastery')
  })

  it('4 & 15. Repeated easy enforces gradual max-1-step adaptation without skipping levels', () => {
    const manyEasy = Array.from({ length: 8 }, (_, idx) =>
      makeQuestFixture({
        id: `easy_${idx + 1}`,
        category: 'life',
        difficulty: 'easy',
        effortFeedback: 'too_easy',
        actualMinutes: 10,
        estMinutes: 30,
        completedAt: new Date(Date.parse('2026-12-01T08:00:00.000Z') + idx * 3_600_000).toISOString(),
      })
    )

    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'life',
      baselineDifficulty: 'easy',
      quests: manyEasy,
      nowIso: '2026-12-02T12:00:00.000Z',
    })

    expect(rec.currentDifficulty).toBe('easy')
    expect(rec.recommendedDifficulty).toBe('normal')
    expect(rec.direction).toBe('increase')
    expect(stepQuestDifficulty('epic', 1)).toBe('epic')
    expect(stepQuestDifficulty('easy', -1)).toBe('easy')
  })

  it('5. Repeated too-hard / cancelled overload drops difficulty by max 1 step', () => {
    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'tft',
      baselineDifficulty: 'hard',
      quests: [
        makeQuestFixture({
          id: 'h1',
          category: 'tft',
          difficulty: 'hard',
          effortFeedback: 'too_hard',
          completedAt: '2026-12-10T09:00:00.000Z',
        }),
        makeQuestFixture({
          id: 'h2',
          category: 'tft',
          difficulty: 'hard',
          status: 'cancelled',
          startedAt: '2026-12-11T08:00:00.000Z',
          cancelledAt: '2026-12-11T08:25:00.000Z',
          cancelReasonCode: 'too_difficult',
        }),
        makeQuestFixture({
          id: 'h3',
          category: 'tft',
          difficulty: 'hard',
          effortFeedback: 'too_hard',
          completedAt: '2026-12-12T09:00:00.000Z',
        }),
      ],
      nowIso: '2026-12-12T10:00:00.000Z',
    })

    expect(rec.emaScore).toBeLessThanOrEqual(0.42)
    expect(rec.currentDifficulty).toBe('hard')
    expect(rec.recommendedDifficulty).toBe('normal')
    expect(rec.direction).toBe('decrease')
    expect(rec.dominantFactor).toBe('skill_overload')
    expect(rec.workloadAdjustment).toBe('split_step')
  })

  it('6. Missing optional feedback (actualMinutes & effortFeedback omitted) runs safely and remains conservative', () => {
    const withExplicit = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'normal',
      quests: [1, 2, 3].map((n) =>
        makeQuestFixture({
          id: `exp_${n}`,
          difficulty: 'normal',
          effortFeedback: 'too_easy',
          actualMinutes: 20,
          completedAt: `2026-12-1${n}T09:00:00.000Z`,
        })
      ),
      nowIso: '2026-12-13T12:00:00.000Z',
    })

    const withMissing = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'normal',
      quests: [1, 2, 3].map((n) =>
        makeQuestFixture({
          id: `mis_${n}`,
          difficulty: 'normal',
          completedAt: `2026-12-1${n}T09:00:00.000Z`,
        })
      ),
      nowIso: '2026-12-13T12:00:00.000Z',
    })

    expect(withMissing.evidenceSampleSize).toBe(3)
    expect(withMissing.signalCounts.missingFeedbackCount).toBe(3)
    expect(withMissing.recommendedDifficulty).toBe('normal')
    expect(withMissing.direction).toBe('maintain')
    expect(withMissing.confidence).toBeLessThan(withExplicit.confidence)
  })

  it('7. Lack of time (not_enough_time) preserves difficulty level while reducing duration and workload', () => {
    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'life',
      baselineDifficulty: 'hard',
      quests: [1, 2, 3].map((n) =>
        makeQuestFixture({
          id: `ok_${n}`,
          category: 'life',
          difficulty: 'hard',
          estMinutes: 45,
          actualMinutes: 45,
          effortFeedback: 'about_right',
          completedAt: `2026-12-0${n}T09:00:00.000Z`,
        })
      ),
      proposals: [
        makeProposalFixture({
          proposalId: 'p_time_1',
          category: 'life',
          difficulty: 'hard',
          status: 'deferred',
          reasonCode: 'not_enough_time',
          at: '2026-12-08T09:00:00.000Z',
        }),
        makeProposalFixture({
          proposalId: 'p_time_2',
          category: 'life',
          difficulty: 'hard',
          status: 'deferred',
          reasonCode: 'not_enough_time',
          at: '2026-12-09T09:00:00.000Z',
        }),
        makeProposalFixture({
          proposalId: 'p_time_3',
          category: 'life',
          difficulty: 'hard',
          status: 'rejected',
          reasonCode: 'not_enough_time',
          at: '2026-12-10T09:00:00.000Z',
        }),
      ],
      nowIso: '2026-12-10T12:00:00.000Z',
    })

    expect(rec.recommendedDifficulty).toBe('hard')
    expect(rec.direction).toBe('maintain')
    expect(rec.dominantFactor).toBe('time_scarcity')
    expect(rec.workloadAdjustment).toBe('reduce_duration_and_load')
    expect(rec.recommendedMaxMinutes).toBeLessThanOrEqual(25)
    expect(rec.signalCounts.timeScarcityCount).toBe(3)
  })

  it('8 & 9 & 10. Changed priorities, generic rejection, and unclear defer never penalize skill difficulty', () => {
    const priorityAndReject = evaluateCategoryAdaptiveDifficulty({
      category: 'tft',
      baselineDifficulty: 'normal',
      quests: [1, 2, 3].map((n) =>
        makeQuestFixture({
          id: `tft_ok_${n}`,
          category: 'tft',
          difficulty: 'normal',
          effortFeedback: 'about_right',
          completedAt: `2026-12-0${n}T10:00:00.000Z`,
        })
      ),
      proposals: [
        makeProposalFixture({
          proposalId: 'p_prio_1',
          category: 'tft',
          status: 'rejected',
          reasonCode: 'priority_changed',
          at: '2026-12-06T10:00:00.000Z',
        }),
        makeProposalFixture({
          proposalId: 'p_rel_1',
          category: 'tft',
          status: 'rejected',
          reasonCode: 'no_longer_relevant',
          at: '2026-12-07T10:00:00.000Z',
        }),
        makeProposalFixture({
          proposalId: 'p_gen_rej',
          category: 'tft',
          status: 'rejected',
          reasonCode: 'other',
          at: '2026-12-08T10:00:00.000Z',
        }),
        makeProposalFixture({
          proposalId: 'p_unclear',
          category: 'tft',
          status: 'deferred',
          reasonCode: 'unclear',
          at: '2026-12-09T10:00:00.000Z',
        }),
      ],
      nowIso: '2026-12-09T12:00:00.000Z',
    })

    expect(priorityAndReject.recommendedDifficulty).toBe('normal')
    expect(priorityAndReject.direction).toBe('maintain')
    expect(priorityAndReject.signalCounts.tooHardOrCancelledCount).toBe(0)
    expect(priorityAndReject.signalCounts.priorityOrRelevanceShiftCount).toBe(2)
    expect(priorityAndReject.clarityHint).toBe('require_concrete_criteria')
  })

  it('11. Long break & return (>= 7 days) avoids punishment and suggests gentle re-entry sessions', () => {
    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'hard',
      quests: [1, 2, 3].map((n) =>
        makeQuestFixture({
          id: `brk_${n}`,
          category: 'study',
          difficulty: 'hard',
          effortFeedback: 'too_easy',
          estMinutes: 45,
          completedAt: `2026-11-0${n}T09:00:00.000Z`,
        })
      ),
      nowIso: '2026-11-20T09:00:00.000Z',
    })

    expect(rec.returningFromBreak).toBe(true)
    expect(rec.reEntrySessionsSuggested).toBe(2)
    expect(rec.recommendedDifficulty).toBe('hard')
    expect(rec.direction).toBe('maintain')
    expect(rec.dominantFactor).toBe('returning_from_break')
    expect(rec.recommendedMaxMinutes).toBeLessThanOrEqual(30)
  })

  it('12. Category isolation guarantees study mastery/RPG skill never leaks into tft or life', () => {
    const studyQuests = [1, 2, 3, 4].map((n) =>
      makeQuestFixture({
        id: `study_${n}`,
        category: 'study',
        difficulty: 'normal',
        effortFeedback: 'too_easy',
        completedAt: `2026-12-1${n}T08:00:00.000Z`,
      })
    )
    const tftQuests = [
      makeQuestFixture({
        id: 'tft_1',
        category: 'tft',
        difficulty: 'normal',
        effortFeedback: 'about_right',
        completedAt: '2026-12-10T10:00:00.000Z',
      }),
    ]
    const highStudySkill: SkillProgress = {
      category: 'study',
      level: 15,
      totalXp: 5000,
      currentLevelXp: 100,
      nextLevelXpRequired: 500,
      questsCompleted: 40,
    }
    const lowTftSkill: SkillProgress = {
      category: 'tft',
      level: 1,
      totalXp: 0,
      currentLevelXp: 0,
      nextLevelXpRequired: 100,
      questsCompleted: 0,
    }

    const all = evaluateAllCategoriesAdaptiveDifficulty({
      quests: [...studyQuests, ...tftQuests],
      skillsByCategory: { study: highStudySkill, tft: lowTftSkill },
      userChosenDifficultyByCategory: { life: 'easy' },
      nowIso: '2026-12-14T12:00:00.000Z',
    })

    expect(all.study.direction).toBe('increase')
    expect(all.study.recommendedDifficulty).toBe('hard')

    expect(all.tft.evidenceSampleSize).toBe(1)
    expect(all.tft.direction).toBe('insufficient_data')
    expect(all.tft.recommendedDifficulty).toBe('normal')

    expect(all.life.evidenceSampleSize).toBe(0)
    expect(all.life.direction).toBe('insufficient_data')
    expect(all.life.recommendedDifficulty).toBe('easy')
  })

  it('13. Cooldown enforces 72h wait after step change (< 72h blocked, >= 72h allowed)', () => {
    const baseTime = Date.parse('2026-12-01T08:00:00.000Z')
    const quests: Quest[] = [
      // First 3 quests at 'easy' trigger historical step easy -> normal at t = +4h
      makeQuestFixture({
        id: 'cd_1',
        difficulty: 'easy',
        effortFeedback: 'too_easy',
        completedAt: new Date(baseTime).toISOString(),
      }),
      makeQuestFixture({
        id: 'cd_2',
        difficulty: 'easy',
        effortFeedback: 'too_easy',
        completedAt: new Date(baseTime + 2 * 3_600_000).toISOString(),
      }),
      makeQuestFixture({
        id: 'cd_3',
        difficulty: 'easy',
        effortFeedback: 'too_easy',
        completedAt: new Date(baseTime + 4 * 3_600_000).toISOString(),
      }),
      // Next 3 quests at 'normal' also too_easy, completing at +24h (< 72h from +4h)
      makeQuestFixture({
        id: 'cd_4',
        difficulty: 'normal',
        effortFeedback: 'too_easy',
        completedAt: new Date(baseTime + 10 * 3_600_000).toISOString(),
      }),
      makeQuestFixture({
        id: 'cd_5',
        difficulty: 'normal',
        effortFeedback: 'too_easy',
        completedAt: new Date(baseTime + 16 * 3_600_000).toISOString(),
      }),
      makeQuestFixture({
        id: 'cd_6',
        difficulty: 'normal',
        effortFeedback: 'too_easy',
        completedAt: new Date(baseTime + 24 * 3_600_000).toISOString(),
      }),
    ]

    const withinCooldown = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      quests,
      nowIso: new Date(baseTime + 50 * 3_600_000).toISOString(),
    })

    expect(withinCooldown.cooldownActive).toBe(true)
    expect(withinCooldown.currentDifficulty).toBe('normal')
    expect(withinCooldown.recommendedDifficulty).toBe('normal')
    expect(withinCooldown.direction).toBe('maintain')

    const afterCooldown = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      quests,
      nowIso: new Date(baseTime + 76 * 3_600_000).toISOString(),
    })

    expect(afterCooldown.cooldownActive).toBe(false)
    expect(afterCooldown.currentDifficulty).toBe('normal')
    expect(afterCooldown.recommendedDifficulty).toBe('hard')
    expect(afterCooldown.direction).toBe('increase')
  })

  it('14. Hysteresis boundaries [0.42, 0.82] hold stability inside the band and trigger cleanly at boundaries', () => {
    expect(classifyHysteresisZone(0.82)).toBe('increase_eligible')
    expect(classifyHysteresisZone(0.8199)).toBe('maintain_band')
    expect(classifyHysteresisZone(0.4201)).toBe('maintain_band')
    expect(classifyHysteresisZone(0.42)).toBe('decrease_eligible')
    expect(computeNextEma(0.75, 0.25, 0.25)).toBeCloseTo(0.625, 4)

    // Mixed sequence stays comfortably inside (0.42, 0.82) -> maintain
    const mixed = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'normal',
      quests: [
        makeQuestFixture({
          id: 'mx_1',
          difficulty: 'normal',
          effortFeedback: 'too_easy',
          completedAt: '2026-12-10T08:00:00.000Z',
        }),
        makeQuestFixture({
          id: 'mx_2',
          difficulty: 'normal',
          effortFeedback: 'about_right',
          completedAt: '2026-12-11T08:00:00.000Z',
        }),
        makeQuestFixture({
          id: 'mx_3',
          difficulty: 'normal',
          effortFeedback: 'too_hard',
          completedAt: '2026-12-12T08:00:00.000Z',
        }),
        makeQuestFixture({
          id: 'mx_4',
          difficulty: 'normal',
          effortFeedback: 'about_right',
          completedAt: '2026-12-13T08:00:00.000Z',
        }),
      ],
      nowIso: '2026-12-13T10:00:00.000Z',
    })

    expect(mixed.emaScore).toBeGreaterThan(0.42)
    expect(mixed.emaScore).toBeLessThan(0.82)
    expect(mixed.direction).toBe('maintain')
    expect(mixed.recommendedDifficulty).toBe('normal')
  })

  it('16. Malformed and forbidden history entries are safely sanitized and counted without failing', () => {
    const malformedInputs: unknown[] = [
      null,
      'invalid-string',
      { id: 'bad_ts', category: 'study', difficulty: 'normal', status: 'completed', estMinutes: 30, completedAt: 'not-a-date' },
      { id: 'bad_min', category: 'study', difficulty: 'normal', status: 'completed', estMinutes: -10, completedAt: '2026-12-10T08:00:00.000Z' },
      { id: 'forbidden_fin', category: 'study', difficulty: 'normal', status: 'completed', estMinutes: 30, finance: { secret: 1 }, completedAt: '2026-12-10T08:00:00.000Z' },
      makeQuestFixture({
        id: 'valid_one',
        category: 'study',
        difficulty: 'normal',
        effortFeedback: 'about_right',
        completedAt: '2026-12-11T08:00:00.000Z',
      }),
    ]

    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'normal',
      quests: malformedInputs,
      proposals: [{ proposalId: 'bad_prop', finance: true }, null],
      nowIso: '2026-12-11T10:00:00.000Z',
    })

    expect(rec.ignoredMalformedCount).toBe(7)
    expect(rec.evidenceSampleSize).toBe(1)
    expect(rec.direction).toBe('insufficient_data')
    expect(rec.recommendedDifficulty).toBe('normal')
  })

  it('17. Duplicate history records are deduplicated and cannot inflate minSamples or skew EMA', () => {
    const q1 = makeQuestFixture({
      id: 'dup_1',
      difficulty: 'normal',
      effortFeedback: 'too_easy',
      completedAt: '2026-12-12T08:00:00.000Z',
    })

    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'normal',
      quests: [q1, { ...q1 }, { ...q1 }, { ...q1 }],
      nowIso: '2026-12-12T10:00:00.000Z',
    })

    expect(rec.deduplicatedEventCount).toBe(3)
    expect(rec.evidenceSampleSize).toBe(1)
    expect(rec.direction).toBe('insufficient_data')
    expect(rec.recommendedDifficulty).toBe('normal')
  })

  it('Overload protection blocks upward difficulty step when workload signals exceed threshold', () => {
    const overdueTasks: TaskItem[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `tsk_${idx}`,
      title: `Task tồn đọng ${idx}`,
      dueDate: '2026-12-01',
      completed: false,
      createdAt: '2026-11-25T08:00:00.000Z',
      updatedAt: '2026-11-25T08:00:00.000Z',
    }))

    const activeOverdueQuests = [1, 2, 3, 4].map((idx) =>
      makeQuestFixture({
        id: `active_stalled_${idx}`,
        category: 'study',
        difficulty: 'normal',
        status: 'accepted',
        acceptedAt: '2026-12-01T08:00:00.000Z',
        suggestedDeadline: '2026-12-05',
      })
    )

    const easyCompletions = [1, 2, 3].map((idx) =>
      makeQuestFixture({
        id: `easy_over_${idx}`,
        category: 'study',
        difficulty: 'normal',
        effortFeedback: 'too_easy',
        completedAt: `2026-12-1${idx}T09:00:00.000Z`,
      })
    )

    const rec = evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      baselineDifficulty: 'normal',
      quests: [...activeOverdueQuests, ...easyCompletions],
      openTasks: overdueTasks,
      nowIso: '2026-12-14T12:00:00.000Z',
    })

    expect(rec.workloadState).toBe('overloaded')
    expect(rec.direction).toBe('maintain')
    expect(rec.recommendedDifficulty).toBe('normal')
    expect(rec.workloadAdjustment).toBe('reduce_duration_and_load')
    expect(rec.recommendedMaxMinutes).toBeLessThanOrEqual(25)
  })

  it('18. Vault integration (InMemory + EncryptedRepository IDB) reads real Quests/Tasks/RPG strictly read-only, leaves Finance/Journal/XP intact, and enforces Generation Guard', async () => {
    const backends = await createIsolatedBackends()

    for (const { repository, vaultKey } of backends) {
      // Seed unrelated Finance & Journal data to prove non-interference
      const weekId = getFinanceWeekId('2026-12-12')
      await initializeFinanceWallet({
        vaultKey,
        repository,
        weekId,
        livingOpeningBalance: 1_000_000,
        savingsOpeningBalance: 5_000_000,
      })
      await createJournalEntry({
        vaultKey,
        repository,
        input: {
          title: 'Nhật ký riêng tư',
          content: 'Nội dung Journal không được phép lộ sang AI Adaptive.',
          mood: 'calm',
        },
      })

      // Seed 3 too_easy completed study Quests + 1 deferred life proposal + 1 open task
      for (const n of [1, 2, 3]) {
        await stageAcceptStartAndCompleteQuest({
          vaultKey,
          repository,
          proposalId: `prop_vault_study_${n}`,
          category: 'study',
          difficulty: 'normal',
          estMinutes: 30,
          actualMinutes: 18,
          effortFeedback: 'too_easy',
          nowIso: `2026-12-1${n}T08:00:00.000Z`,
        })
      }

      const lifeDeferred = await stageQuestProposal({
        vaultKey,
        repository,
        rawProposal: makeRawProposal('prop_vault_life_defer', {
          category: 'life',
          difficulty: 'hard',
          createdAt: '2026-12-11T08:00:00.000Z',
        }),
        expectedGeneration: 1,
        nowIso: '2026-12-11T08:05:00.000Z',
      })
      await deferQuestProposalRecord({
        vaultKey,
        repository,
        proposalId: lifeDeferred.proposal.proposalId,
        expectedGeneration: 1,
        expectedUpdatedAt: lifeDeferred.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: lifeDeferred.envelopeUpdatedAt,
        reasonCode: 'not_enough_time',
        nowIso: '2026-12-11T09:00:00.000Z',
      })

      const tftRejected = await stageQuestProposal({
        vaultKey,
        repository,
        rawProposal: makeRawProposal('prop_vault_tft_reject', {
          category: 'tft',
          difficulty: 'normal',
          createdAt: '2026-12-12T08:00:00.000Z',
        }),
        expectedGeneration: 1,
        nowIso: '2026-12-12T08:05:00.000Z',
      })
      await rejectQuestProposalRecord({
        vaultKey,
        repository,
        proposalId: tftRejected.proposal.proposalId,
        expectedGeneration: 1,
        expectedUpdatedAt: tftRejected.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: tftRejected.envelopeUpdatedAt,
        reasonCode: 'priority_changed',
        nowIso: '2026-12-12T09:00:00.000Z',
      })

      await createTask({
        vaultKey,
        repository,
        input: { title: 'Việc cá nhân bình thường' },
        expectedGeneration: 1,
      })

      const beforeProfile = await getRpgProfileWithEnvelopeMeta({ vaultKey, repository })
      const beforeLedger = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })

      const snapshot = await evaluateAdaptiveDifficultyFromVault({
        vaultKey,
        repository,
        expectedGeneration: 1,
        baselineDifficultyByCategory: { study: 'normal', life: 'hard', tft: 'normal' },
        nowIso: '2026-12-13T12:00:00.000Z',
      })

      validateAdaptiveDifficultyRecommendation(snapshot.recommendationsByCategory.study)
      validateAdaptiveDifficultyRecommendation(snapshot.recommendationsByCategory.life)
      validateAdaptiveDifficultyRecommendation(snapshot.recommendationsByCategory.tft)

      expect(snapshot.recommendationsByCategory.study.direction).toBe('increase')
      expect(snapshot.recommendationsByCategory.study.recommendedDifficulty).toBe('hard')
      expect(snapshot.recommendationsByCategory.life.direction).toBe('insufficient_data')
      expect(snapshot.recommendationsByCategory.life.signalCounts.timeScarcityCount).toBe(1)
      expect(snapshot.recommendationsByCategory.life.recommendedDifficulty).toBe('hard')
      expect(snapshot.recommendationsByCategory.tft.dominantFactor).toBe('priority_shift')
      expect(snapshot.recommendationsByCategory.tft.recommendedDifficulty).toBe('normal')

      expect(snapshot.telemetry.verifiedCompletedWithLedgerCount).toBe(3)
      expect(snapshot.telemetry.xpLedgerEntryCount).toBe(3)

      const studySingle = await evaluateCategoryAdaptiveDifficultyFromVault({
        vaultKey,
        repository,
        category: 'study',
        expectedGeneration: 1,
        baselineDifficulty: 'normal',
        nowIso: '2026-12-13T12:00:00.000Z',
      })
      expect(studySingle.recommendedDifficulty).toBe('hard')

      // Verify XP Ledger, RPG Profile, Finance, and Journal are completely unchanged
      const afterProfile = await getRpgProfileWithEnvelopeMeta({ vaultKey, repository })
      const afterLedger = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
      expect(afterProfile?.profile).toEqual(beforeProfile?.profile)
      expect(afterLedger.entries).toEqual(beforeLedger.entries)

      const financeAfter = await listFinanceRecords({ vaultKey, repository })
      const journalAfter = await listJournalEntries({ vaultKey, repository })
      expect(financeAfter.length).toBeGreaterThan(0)
      expect(journalAfter.length).toBe(1)

      // Rotate Vault passphrase -> old expectedGeneration=1 must fail closed
      const { newKey } = await changeVaultPassphrase(repository, PASS_1, PASS_2)

      await expect(
        evaluateAdaptiveDifficultyFromVault({
          vaultKey: newKey,
          repository,
          expectedGeneration: 1,
        })
      ).rejects.toThrow(MutationConflictError)

      const gen2Result = await evaluateAdaptiveDifficultyFromVault({
        vaultKey: newKey,
        repository,
        expectedGeneration: 2,
        baselineDifficultyByCategory: { study: 'normal', life: 'hard', tft: 'normal' },
        nowIso: '2026-12-13T12:00:00.000Z',
      })
      expect(gen2Result.telemetry.activeGeneration).toBe(2)
      expect(gen2Result.recommendationsByCategory.study.recommendedDifficulty).toBe('hard')
    }
  })
})

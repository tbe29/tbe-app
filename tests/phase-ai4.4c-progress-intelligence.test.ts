import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import {
  evaluateProgressIntelligence,
  type Quest,
  type QuestCategory,
  type QuestDifficulty,
  type QuestEffortFeedback,
  type QuestProposal,
  type XPEntry,
} from '../src/domain/quest'
import { createJournalEntry, listJournalEntries } from '../src/features/journal/journalService'
import {
  getFinanceWeekId,
  initializeFinanceWallet,
  listFinanceRecords,
} from '../src/features/financeService'
import { evaluateProgressIntelligenceFromVault } from '../src/features/quest/progressIntelligenceService'
import { acceptQuestProposalRecord } from '../src/features/quest/questApprovalService'
import {
  completeQuestRecord,
  getRpgProfileWithEnvelopeMeta,
  listXpLedgerWithEnvelopeMeta,
  startQuestRecord,
} from '../src/features/quest/questExecutionService'
import {
  stageQuestProposal,
} from '../src/features/quest/questProposalService'
import { createTask, listTasksWithEnvelopeMeta } from '../src/features/taskService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { changeVaultPassphrase } from '../src/services/encryption/vaultPassphraseService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import { MutationConflictError } from '../src/services/storage/mutationErrors'
import type { VaultRepository } from '../src/services/storage/vaultRepository'
import { InMemoryVaultRepository } from '../src/testFixtures/inMemoryRepository'

const PASS_1 = 'Ai44c#StrongPass1!'
const PASS_2 = 'Ai44c#RotatedPass2!'
const NOW_ISO = '2026-12-28T10:00:00.000Z'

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

function isoDaysBefore(days: number, hourOffset = 0): string {
  const base = Date.parse(NOW_ISO) - days * 24 * 60 * 60 * 1000 + hourOffset * 3_600_000
  return new Date(base).toISOString()
}

function makeQuest(params: {
  id: string
  category?: QuestCategory
  difficulty?: QuestDifficulty
  status?: Quest['status']
  estMinutes?: number
  actualMinutes?: number
  effortFeedback?: QuestEffortFeedback
  daysAgo: number
  suggestedDeadlineDaysAgo?: number
  xpReward?: number
  started?: boolean
  cancelReasonCode?: string
}): Quest {
  const category = params.category ?? 'study'
  const difficulty = params.difficulty ?? 'normal'
  const status = params.status ?? 'completed'
  const ts = isoDaysBefore(params.daysAgo)
  const acceptedTs =
    status === 'accepted' || status === 'in_progress'
      ? ts
      : isoDaysBefore(params.daysAgo, -1)

  return {
    schemaVersion: 1,
    id: params.id,
    sourceProposalId: `prop_${params.id}`,
    status,
    title: `Quest ${params.id} luyện tập có kiểm chứng`,
    normalizedTitleHash: 'a'.repeat(64),
    description: 'Hoàn thành bài tập và ghi chép kết quả.',
    category,
    difficulty,
    estMinutes: params.estMinutes ?? 30,
    ...(params.suggestedDeadlineDaysAgo !== undefined
      ? { suggestedDeadline: isoDaysBefore(params.suggestedDeadlineDaysAgo).slice(0, 10) }
      : {}),
    acceptanceCriteria: [{ id: 'c1', text: 'Hoàn thành tiêu chí chính', completed: status === 'completed' }],
    criteriaHash: 'b'.repeat(64),
    reason: 'Phù hợp kế hoạch hiện tại.',
    source: {
      agentKey: 'quest_master',
      origin: 'ai_generated',
      idempotencyKey: `idem_${params.id}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'c'.repeat(64),
      formulaVersion: 'v1',
    },
    reward: {
      xpReward: params.xpReward ?? 50,
      formulaVersion: 'v1',
      category,
      computedFrom: {
        difficulty,
        estMinutes: params.estMinutes ?? 30,
        criteriaCount: 1,
      },
    },
    transitionHistory:
      status === 'cancelled'
        ? [
            {
              from: params.started ? 'in_progress' : 'accepted',
              to: 'cancelled',
              actor: 'user',
              reasonCode: params.cancelReasonCode ?? 'other',
              at: ts,
            },
          ]
        : [],
    acceptedAt: acceptedTs,
    ...(params.started ? { startedAt: acceptedTs } : {}),
    ...(status === 'completed' ? { completedAt: ts } : {}),
    ...(status === 'cancelled' ? { cancelledAt: ts } : {}),
    ...(status === 'expired' ? { expiredAt: ts } : {}),
    ...(params.actualMinutes !== undefined ? { actualMinutes: params.actualMinutes } : {}),
    ...(params.effortFeedback !== undefined ? { effortFeedback: params.effortFeedback } : {}),
    createdAt: acceptedTs,
    updatedAt: ts,
  }
}

function makeXpEntry(params: {
  entryId: string
  questId: string
  category: QuestCategory
  deltaXp?: number
  daysAgo: number
}): XPEntry {
  const ts = isoDaysBefore(params.daysAgo)
  const deltaXp = params.deltaXp ?? 50
  return {
    schemaVersion: 1,
    entryId: params.entryId,
    idempotencyKey: `xp_${params.questId}`,
    questId: params.questId,
    category: params.category,
    entryType: 'quest_completion',
    deltaXp,
    rawComputedXp: deltaXp,
    cappedByDailyLimit: false,
    antiFarmZeroed: false,
    formulaVersion: 'v1',
    criteriaHash: 'b'.repeat(64),
    dateKey: ts.slice(0, 10),
    createdAt: ts,
  }
}

function makeProposal(params: {
  proposalId: string
  category?: QuestCategory
  status: QuestProposal['status']
  reasonCode: string
  daysAgo: number
}): QuestProposal {
  const ts = isoDaysBefore(params.daysAgo)
  const category = params.category ?? 'study'
  return {
    schemaVersion: 1,
    proposalId: params.proposalId,
    status: params.status,
    guardLevel: 'L2',
    title: `Proposal ${params.proposalId} luyện tập`,
    description: 'Đề xuất phiên học/luyện tập ngắn.',
    category,
    difficulty: 'normal',
    estMinutes: 30,
    acceptanceCriteria: [{ id: 'c1', text: 'Hoàn thành phiên luyện tập', completed: false }],
    reason: 'Gợi ý theo mục tiêu.',
    source: {
      agentKey: 'quest_master',
      origin: 'ai_generated',
      idempotencyKey: `idem_${params.proposalId}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'd'.repeat(64),
      formulaVersion: 'v1',
    },
    previewReward: {
      xpReward: 50,
      formulaVersion: 'v1',
      category,
      computedFrom: { difficulty: 'normal', estMinutes: 30, criteriaCount: 1 },
    },
    transitionHistory: [
      {
        from: 'pending_approval',
        to: params.status,
        actor: 'user',
        reasonCode: params.reasonCode,
        at: ts,
      },
    ],
    createdAt: isoDaysBefore(params.daysAgo, -1),
    updatedAt: ts,
  }
}

async function createIsolatedBackends() {
  const inMemory = new InMemoryVaultRepository()
  const { canary: memCanary, key: memKey } = await createVaultCanary(PASS_1)
  await inMemory.initializeVaultMetadata({ canary: memCanary })

  const dbName = `mylife_ai44c_${Math.random().toString(36).slice(2)}`
  const idbRepo = new EncryptedRepository(dbName)
  const { canary: idbCanary, key: idbKey } = await createVaultCanary(PASS_1)
  await idbRepo.initializeVaultMetadata({ canary: idbCanary })

  return [
    { name: 'InMemoryVaultRepository', repository: inMemory, vaultKey: memKey },
    { name: 'EncryptedRepository(IDB)', repository: idbRepo, vaultKey: idbKey },
  ] as const
}

function makeRawProposal(
  proposalId: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    proposalId,
    guardLevel: 'L2',
    title: `Nhiệm vụ Progress ${proposalId}`,
    description: 'Hoàn thành bài tập và tự kiểm tra ít nhất 2 bước rõ ràng.',
    category: 'study',
    difficulty: 'normal',
    estMinutes: 30,
    suggestedDeadline: '2026-12-30',
    acceptanceCriteria: [
      'Đọc và tóm tắt nội dung chính',
      'Hoàn thành bài tự kiểm tra cuối phiên',
    ],
    reason: 'Phù hợp kế hoạch học tập.',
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
    createdAt: '2026-12-20T08:00:00.000Z',
    expiresAt: '2099-12-31T23:59:59.000Z',
    ...overrides,
  }
}

async function stageAcceptStartComplete(params: {
  vaultKey: CryptoKey
  repository: VaultRepository
  proposalId: string
  category?: QuestCategory
  difficulty?: QuestDifficulty
  actualMinutes?: number
  effortFeedback?: QuestEffortFeedback
  nowIso: string
}) {
  const staged = await stageQuestProposal({
    vaultKey: params.vaultKey,
    repository: params.repository,
    rawProposal: makeRawProposal(params.proposalId, {
      category: params.category ?? 'study',
      difficulty: params.difficulty ?? 'normal',
      createdAt: params.nowIso,
    }),
    expectedGeneration: 1,
    nowIso: params.nowIso,
  })
  const accepted = await acceptQuestProposalRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    proposalId: staged.proposal.proposalId,
    expectedGeneration: 1,
    expectedUpdatedAt: staged.proposal.updatedAt,
    expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
    nowIso: new Date(Date.parse(params.nowIso) + 60_000).toISOString(),
  })
  const started = await startQuestRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    questId: accepted.quest.id,
    expectedGeneration: 1,
    expectedUpdatedAt: accepted.quest.updatedAt,
    expectedEnvelopeUpdatedAt: accepted.questEnvelopeUpdatedAt,
    nowIso: new Date(Date.parse(params.nowIso) + 120_000).toISOString(),
  })
  return completeQuestRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    questId: started.quest.id,
    verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
    expectedGeneration: 1,
    expectedUpdatedAt: started.quest.updatedAt,
    expectedEnvelopeUpdatedAt: started.questEnvelopeUpdatedAt,
    actualMinutes: params.actualMinutes,
    effortFeedback: params.effortFeedback,
    nowIso: new Date(Date.parse(params.nowIso) + 180_000).toISOString(),
  })
}

describe('Phase AI-4.4C — Progress Intelligence & Insight Engine', () => {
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

  it('1. Cold start / empty data returns insufficient_data across all insights with stable IDs and no negative judgment', () => {
    const report = evaluateProgressIntelligence({
      quests: [],
      proposals: [],
      xpEntries: [],
      nowIso: NOW_ISO,
    })

    expect(report.generatedAt).toBe(NOW_ISO)
    expect(report.timeWindow.windowDays).toBe(28)
    expect(report.allInsights.length).toBe(17)

    for (const insight of report.allInsights) {
      expect(insight.insightId).toBe(
        `insight:${insight.category}:${insight.kind}:${report.timeWindow.windowDays}d`
      )
      expect(insight.status).toBe('insufficient_data')
      expect(insight.confidence).toBeLessThanOrEqual(0.3)
      expect(insight.evidence.causalInferenceAllowed).toBe(false)
      expect(insight.recommendation).toBeUndefined()
    }
  })

  it('2. Below minimum sample threshold (< 3) stays insufficient_data and guards against false stagnation', () => {
    const report = evaluateProgressIntelligence({
      quests: [
        makeQuest({ id: 's1', category: 'study', daysAgo: 3 }),
        makeQuest({ id: 's2', category: 'study', daysAgo: 2 }),
      ],
      xpEntries: [
        makeXpEntry({ entryId: 'xp1', questId: 's1', category: 'study', daysAgo: 3 }),
        makeXpEntry({ entryId: 'xp2', questId: 's2', category: 'study', daysAgo: 2 }),
      ],
      nowIso: NOW_ISO,
    })

    const studyTrend = report.byCategory.study.insights.find(
      (i) => i.kind === 'progress_trend'
    )!
    const studyStagnation = report.byCategory.study.insights.find(
      (i) => i.kind === 'stagnation_check'
    )!
    const balance = report.overallInsights.find(
      (i) => i.kind === 'cross_category_balance'
    )!

    expect(studyTrend.status).toBe('insufficient_data')
    expect(studyTrend.reasoningCode).toBe('TREND_INSUFFICIENT_SAMPLES')
    expect(studyStagnation.status).toBe('insufficient_data')
    expect(studyStagnation.evidence.metrics.stagnationDetected).toBe(false)
    expect(balance.status).toBe('insufficient_data')
  })

  it('3 & 4. Sufficient samples detect upward, steady, and downward trends while separating easy-Quest volume from capability', () => {
    // Upward in study (1 prior, 4 recent), steady in tft (2 prior, 2 recent), downward in life (3 prior, 1 recent)
    const quests: Quest[] = [
      makeQuest({ id: 'st_p1', category: 'study', difficulty: 'easy', daysAgo: 22 }),
      makeQuest({ id: 'st_r1', category: 'study', difficulty: 'easy', daysAgo: 5 }),
      makeQuest({ id: 'st_r2', category: 'study', difficulty: 'easy', daysAgo: 4 }),
      makeQuest({ id: 'st_r3', category: 'study', difficulty: 'easy', daysAgo: 3 }),
      makeQuest({ id: 'st_r4', category: 'study', difficulty: 'easy', daysAgo: 2 }),

      makeQuest({ id: 'tf_p1', category: 'tft', daysAgo: 25 }),
      makeQuest({ id: 'tf_p2', category: 'tft', daysAgo: 20 }),
      makeQuest({ id: 'tf_r1', category: 'tft', daysAgo: 6 }),
      makeQuest({ id: 'tf_r2', category: 'tft', daysAgo: 2 }),

      makeQuest({ id: 'lf_p1', category: 'life', daysAgo: 24 }),
      makeQuest({ id: 'lf_p2', category: 'life', daysAgo: 21 }),
      makeQuest({ id: 'lf_p3', category: 'life', daysAgo: 18 }),
      makeQuest({ id: 'lf_r1', category: 'life', daysAgo: 2 }),
    ]

    const xpEntries = quests.map((q, idx) =>
      makeXpEntry({
        entryId: `xp_${idx}`,
        questId: q.id,
        category: q.category,
        daysAgo:
          idx === 0
            ? 22
            : q.category === 'study'
              ? 6 - idx
              : q.category === 'tft'
                ? idx % 2 === 0
                  ? 20
                  : 5
                : 20,
      })
    )

    const report = evaluateProgressIntelligence({
      quests,
      xpEntries,
      nowIso: NOW_ISO,
    })

    const studyTrend = report.byCategory.study.insights.find(
      (i) => i.kind === 'progress_trend'
    )!
    const studyConsistency = report.byCategory.study.insights.find(
      (i) => i.kind === 'completion_consistency'
    )!
    const tftTrend = report.byCategory.tft.insights.find(
      (i) => i.kind === 'progress_trend'
    )!
    const lifeTrend = report.byCategory.life.insights.find(
      (i) => i.kind === 'progress_trend'
    )!

    expect(studyTrend.status).toBe('supported')
    expect(studyTrend.reasoningCode).toBe('TREND_UPWARD')
    expect(studyConsistency.reasoningCode).toBe('CONSISTENCY_STEADY_RHYTHM')
    expect(studyConsistency.evidence.metrics.separatesVolumeFromSkill).toBe(true)
    expect(studyConsistency.evidence.metrics.easyCompletedCount).toBe(5)

    expect(tftTrend.status).toBe('supported')
    expect(tftTrend.reasoningCode).toBe('TREND_STEADY')

    expect(lifeTrend.status).toBe('supported')
    expect(lifeTrend.reasoningCode).toBe('TREND_DOWNWARD_OBSERVED')
    expect(lifeTrend.recommendation?.actionCode).toBe('SMALL_RESTART_SESSION')
  })

  it('5 & 9. Missing timestamps are safely excluded, downgrade only affected category to low_confidence, and stay isolated from other categories', () => {
    const quests: unknown[] = [
      makeQuest({ id: 's1', category: 'study', daysAgo: 5 }),
      makeQuest({ id: 's2', category: 'study', daysAgo: 4 }),
      makeQuest({ id: 's3', category: 'study', daysAgo: 2 }),
      // Corrupted TFT quest missing timestamps
      {
        id: 'tft_missing_ts',
        category: 'tft',
        difficulty: 'normal',
        status: 'completed',
        estMinutes: 30,
      },
      makeQuest({ id: 't1', category: 'tft', daysAgo: 5 }),
      makeQuest({ id: 't2', category: 'tft', daysAgo: 4 }),
      makeQuest({ id: 't3', category: 'tft', daysAgo: 2 }),
    ]

    const report = evaluateProgressIntelligence({
      quests,
      nowIso: NOW_ISO,
    })

    const studyTrend = report.byCategory.study.insights.find(
      (i) => i.kind === 'progress_trend'
    )!
    const tftTrend = report.byCategory.tft.insights.find(
      (i) => i.kind === 'progress_trend'
    )!

    expect(report.dataQuality.missingTimestampCount).toBe(1)
    expect(studyTrend.status).toBe('supported')
    expect(studyTrend.evidence.missingTimestampCount).toBe(0)
    expect(tftTrend.status).toBe('low_confidence')
    expect(tftTrend.evidence.missingTimestampCount).toBe(1)
  })

  it('6. Duplicate Quest, Proposal, and XP entries are deduplicated without double counting metrics or XP', () => {
    const q1 = makeQuest({ id: 'dup_q1', category: 'study', daysAgo: 3, xpReward: 50 })
    const q2 = makeQuest({ id: 'dup_q2', category: 'study', daysAgo: 2, xpReward: 50 })
    const xp1 = makeXpEntry({ entryId: 'dup_xp1', questId: 'dup_q1', category: 'study', deltaXp: 50, daysAgo: 3 })
    const xp2 = makeXpEntry({ entryId: 'dup_xp2', questId: 'dup_q2', category: 'study', deltaXp: 50, daysAgo: 2 })
    const p1 = makeProposal({
      proposalId: 'dup_p1',
      category: 'study',
      status: 'deferred',
      reasonCode: 'not_enough_time',
      daysAgo: 1,
    })

    const report = evaluateProgressIntelligence({
      quests: [q1, { ...q1 }, { ...q1 }, q2],
      xpEntries: [xp1, { ...xp1 }, xp2],
      proposals: [p1, { ...p1 }],
      nowIso: NOW_ISO,
    })

    expect(report.dataQuality.deduplicatedEventCount).toBe(4)
    expect(report.byCategory.study.completedCountInWindow).toBe(2)
    expect(report.byCategory.study.verifiedXpInWindow).toBe(100)
    const studyTrend = report.byCategory.study.insights.find(
      (i) => i.kind === 'progress_trend'
    )!
    expect(studyTrend.status).toBe('insufficient_data')
  })

  it('7. Rejected and deferred quests (priority_changed / no_longer_relevant / not_enough_time) never trigger stagnation or negative downward bias', () => {
    const report = evaluateProgressIntelligence({
      quests: [
        makeQuest({ id: 's1', category: 'study', daysAgo: 22 }),
        makeQuest({ id: 's2', category: 'study', daysAgo: 19 }),
        makeQuest({ id: 's3', category: 'study', daysAgo: 2 }),
      ],
      proposals: [
        makeProposal({
          proposalId: 'pr1',
          category: 'study',
          status: 'rejected',
          reasonCode: 'priority_changed',
          daysAgo: 4,
        }),
        makeProposal({
          proposalId: 'pr2',
          category: 'study',
          status: 'rejected',
          reasonCode: 'no_longer_relevant',
          daysAgo: 3,
        }),
        makeProposal({
          proposalId: 'pr3',
          category: 'study',
          status: 'deferred',
          reasonCode: 'not_enough_time',
          daysAgo: 1,
        }),
      ],
      nowIso: NOW_ISO,
    })

    const studyTrend = report.byCategory.study.insights.find(
      (i) => i.kind === 'progress_trend'
    )!
    const studyStagnation = report.byCategory.study.insights.find(
      (i) => i.kind === 'stagnation_check'
    )!

    expect(studyTrend.reasoningCode).toBe('TREND_DOWNWARD_TIME_OR_BREAK_GUARDED')
    expect(studyStagnation.reasoningCode).toBe('STAGNATION_PROTECTED_BY_EXTERNAL_OR_PRIORITY')
    expect(studyStagnation.evidence.metrics.stagnationDetected).toBe(false)
  })

  it('8. Long break (>= 7 days) is never penalized and marks consistency paused without judgment', () => {
    const report = evaluateProgressIntelligence({
      quests: [
        makeQuest({ id: 'b1', category: 'life', daysAgo: 15 }),
        makeQuest({ id: 'b2', category: 'life', daysAgo: 12 }),
        makeQuest({ id: 'b3', category: 'life', daysAgo: 10 }),
      ],
      nowIso: NOW_ISO,
    })

    const consistency = report.byCategory.life.insights.find(
      (i) => i.kind === 'completion_consistency'
    )!
    const stagnation = report.byCategory.life.insights.find(
      (i) => i.kind === 'stagnation_check'
    )!
    const difficulty = report.byCategory.life.insights.find(
      (i) => i.kind === 'difficulty_progression'
    )!

    expect(consistency.reasoningCode).toBe('CONSISTENCY_PAUSED_NO_PENALTY')
    expect(stagnation.reasoningCode).toBe('STAGNATION_PROTECTED_BY_BREAK')
    expect(stagnation.evidence.metrics.stagnationDetected).toBe(false)
    expect(difficulty.reasoningCode).toBe('DIFFICULTY_BREAK_PRESERVED')
  })

  it('9b. Genuine stagnation with stalled active quests + friction signals emits neutral micro-quest recommendation', () => {
    const report = evaluateProgressIntelligence({
      quests: [
        makeQuest({ id: 'st_ok_1', category: 'study', daysAgo: 20 }),
        makeQuest({
          id: 'st_stall_1',
          category: 'study',
          status: 'accepted',
          daysAgo: 10,
          suggestedDeadlineDaysAgo: 4,
        }),
        makeQuest({
          id: 'st_stall_2',
          category: 'study',
          status: 'in_progress',
          daysAgo: 8,
          suggestedDeadlineDaysAgo: 2,
        }),
        makeQuest({
          id: 'st_fail_1',
          category: 'study',
          status: 'cancelled',
          started: true,
          cancelReasonCode: 'too_difficult',
          daysAgo: 3,
        }),
        makeQuest({
          id: 'st_fail_2',
          category: 'study',
          status: 'cancelled',
          started: true,
          cancelReasonCode: 'too_difficult',
          daysAgo: 1,
        }),
      ],
      nowIso: NOW_ISO,
    })

    const stagnation = report.byCategory.study.insights.find(
      (i) => i.kind === 'stagnation_check'
    )!

    expect(stagnation.status).toBe('supported')
    expect(stagnation.reasoningCode).toBe('STAGNATION_STALLED_EXECUTION_DETECTED')
    expect(stagnation.evidence.metrics.stagnationDetected).toBe(true)
    expect(stagnation.recommendation?.actionCode).toBe('SPLIT_TO_MICRO_QUEST')
    expect(stagnation.recommendation?.suggestedMaxMinutes).toBeLessThanOrEqual(25)
  })

  it('10 & 11. Heterogeneous history (missing optional feedback vs complete actualMinutes) & strictly non-causal correlation', () => {
    // 4 study quests completed with actualMinutes > 1.5 * estMinutes (too long) -> supported effort adjustment
    // 4 tft quests completed WITHOUT actualMinutes or effortFeedback -> low_confidence, never fabricated
    // Mixed duration completion outcomes -> non-causal observational correlation
    const quests: Quest[] = [
      makeQuest({
        id: 'ef1',
        category: 'study',
        estMinutes: 20,
        actualMinutes: 40,
        effortFeedback: 'about_right',
        daysAgo: 5,
      }),
      makeQuest({
        id: 'ef2',
        category: 'study',
        estMinutes: 20,
        actualMinutes: 38,
        effortFeedback: 'about_right',
        daysAgo: 4,
      }),
      makeQuest({
        id: 'ef3',
        category: 'study',
        estMinutes: 20,
        actualMinutes: 35,
        effortFeedback: 'about_right',
        daysAgo: 3,
      }),
      makeQuest({
        id: 't1',
        category: 'tft',
        estMinutes: 25,
        daysAgo: 4,
      }),
      makeQuest({
        id: 't2',
        category: 'tft',
        estMinutes: 25,
        daysAgo: 3,
      }),
      makeQuest({
        id: 't3',
        category: 'tft',
        estMinutes: 25,
        daysAgo: 2,
      }),
      // Longer quests cancelled -> observational correlation between <=30m and higher completion rate
      makeQuest({
        id: 'c_long1',
        category: 'study',
        status: 'cancelled',
        started: true,
        cancelReasonCode: 'not_enough_time',
        estMinutes: 60,
        daysAgo: 2,
      }),
      makeQuest({
        id: 'c_long2',
        category: 'life',
        status: 'cancelled',
        started: true,
        cancelReasonCode: 'not_enough_time',
        estMinutes: 60,
        daysAgo: 1,
      }),
    ]

    const report = evaluateProgressIntelligence({
      quests,
      nowIso: NOW_ISO,
    })

    const studyEffort = report.byCategory.study.insights.find(
      (i) => i.kind === 'effort_and_duration'
    )!
    const tftEffort = report.byCategory.tft.insights.find(
      (i) => i.kind === 'effort_and_duration'
    )!
    const correlation = report.overallInsights.find(
      (i) => i.kind === 'activity_correlation'
    )!
    const balance = report.overallInsights.find(
      (i) => i.kind === 'cross_category_balance'
    )!

    expect(studyEffort.status).toBe('supported')
    expect(studyEffort.reasoningCode).toBe('EFFORT_TAKES_LONGER_THAN_EST')
    expect(studyEffort.evidence.metrics.medianActualToEstRatio).toBeGreaterThan(1.5)

    expect(tftEffort.status).toBe('low_confidence')
    expect(tftEffort.reasoningCode).toBe('EFFORT_MISSING_OPTIONAL_FEEDBACK')
    expect(tftEffort.evidence.metrics.avgActualMinutes).toBeUndefined()

    expect(correlation.status).toBe('supported')
    expect(correlation.reasoningCode).toBe('CORRELATION_SHORT_SESSIONS_HIGHER_RATE')
    expect(correlation.evidence.causalInferenceAllowed).toBe(false)
    expect(correlation.summary).toContain('không kết luận quan hệ nhân quả')

    expect(balance.status).toBe('supported')
    expect(balance.reasoningCode).toBe('BALANCE_WITHIN_NORMAL_VARIANCE')
  })

  it('12. Vault integration (InMemory + Encrypted IDB): strictly read-only, never reads Finance/Journal, preserves XP/Profile/Tasks, enforces Generation Guard', async () => {
    const backends = await createIsolatedBackends()

    for (const { repository, vaultKey } of backends) {
      const weekId = getFinanceWeekId('2026-12-20')
      await initializeFinanceWallet({
        vaultKey,
        repository,
        weekId,
        livingOpeningBalance: 2_000_000,
        savingsOpeningBalance: 8_000_000,
      })
      await createJournalEntry({
        vaultKey,
        repository,
        input: {
          title: 'Journal bí mật',
          content: 'Dữ liệu cá nhân tuyệt đối không để Insight Engine đọc.',
          mood: 'focused',
        },
      })

      for (const n of [1, 2, 3]) {
        await stageAcceptStartComplete({
          vaultKey,
          repository,
          proposalId: `prop_pi_${n}`,
          category: 'study',
          difficulty: 'normal',
          actualMinutes: 22,
          effortFeedback: 'too_easy',
          nowIso: `2026-12-2${n}T08:00:00.000Z`,
        })
      }
      await createTask({
        vaultKey,
        repository,
        input: { title: 'Task thường ngày' },
        expectedGeneration: 1,
      })

      const beforeProfile = await getRpgProfileWithEnvelopeMeta({ vaultKey, repository })
      const beforeLedger = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
      const beforeTasks = await listTasksWithEnvelopeMeta({ vaultKey, repository })

      const listSpy = vi.spyOn(repository, 'listDecryptedRecords')
      const putSpy = vi.spyOn(repository, 'updateEncryptedRecord')
      const createSpy = vi.spyOn(repository, 'createEncryptedRecord')
      const batchSpy = vi.spyOn(repository, 'commitEncryptedMutationBatch')

      const result = await evaluateProgressIntelligenceFromVault({
        vaultKey,
        repository,
        expectedGeneration: 1,
        nowIso: NOW_ISO,
      })

      // Never accesses finance or journal modules
      const accessedModules = listSpy.mock.calls.map((call) => call[1])
      expect(accessedModules).not.toContain('finance')
      expect(accessedModules).not.toContain('journal')

      // Zero writes triggered
      expect(putSpy).not.toHaveBeenCalled()
      expect(createSpy).not.toHaveBeenCalled()
      expect(batchSpy).not.toHaveBeenCalled()

      listSpy.mockRestore()
      putSpy.mockRestore()
      createSpy.mockRestore()
      batchSpy.mockRestore()

      expect(result.activeGeneration).toBe(1)
      expect(result.report.byCategory.study.completedCountInWindow).toBe(3)
      expect(result.report.byCategory.study.verifiedXpInWindow).toBeGreaterThan(0)

      // XP, Profile, Tasks, Finance, Journal unchanged
      const afterProfile = await getRpgProfileWithEnvelopeMeta({ vaultKey, repository })
      const afterLedger = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
      const afterTasks = await listTasksWithEnvelopeMeta({ vaultKey, repository })
      expect(afterProfile?.profile).toEqual(beforeProfile?.profile)
      expect(afterLedger.entries).toEqual(beforeLedger.entries)
      expect(afterTasks.tasks).toEqual(beforeTasks.tasks)
      expect((await listFinanceRecords({ vaultKey, repository })).length).toBeGreaterThan(0)
      expect((await listJournalEntries({ vaultKey, repository })).length).toBe(1)

      // Passphrase rotation invalidates generation=1 reader
      const { newKey } = await changeVaultPassphrase(repository, PASS_1, PASS_2)
      await expect(
        evaluateProgressIntelligenceFromVault({
          vaultKey: newKey,
          repository,
          expectedGeneration: 1,
          nowIso: NOW_ISO,
        })
      ).rejects.toThrow(MutationConflictError)

      const gen2 = await evaluateProgressIntelligenceFromVault({
        vaultKey: newKey,
        repository,
        expectedGeneration: 2,
        nowIso: NOW_ISO,
      })
      expect(gen2.activeGeneration).toBe(2)
      expect(gen2.report.byCategory.study.completedCountInWindow).toBe(3)
    }
  })

  it('13. Adversarial Section B checks: 1-2 sample correlation, heterogeneous series, overwhelming single-category neutrality, and XP without Ledger evidence', () => {
    // a) Correlation from only 1-2 samples -> must stay insufficient_data
    const corrSmall = evaluateProgressIntelligence({
      quests: [
        makeQuest({ id: 'c1', estMinutes: 20, daysAgo: 2 }),
        makeQuest({ id: 'c2', estMinutes: 45, status: 'cancelled', started: true, daysAgo: 1 }),
      ],
      nowIso: NOW_ISO,
    })
    const smallCorrInsight = corrSmall.overallInsights.find(
      (i) => i.kind === 'activity_correlation'
    )!
    expect(smallCorrInsight.status).toBe('insufficient_data')
    expect(smallCorrInsight.reasoningCode).toBe('CORRELATION_INSUFFICIENT_COMPARISON_SAMPLES')
    expect(smallCorrInsight.recommendation).toBeUndefined()

    // b) Completed quests with explicit empty xpEntries ([]) -> verifiedXpInWindow MUST be 0 & trend low_confidence
    const missingLedgerReport = evaluateProgressIntelligence({
      quests: [
        makeQuest({ id: 'nol_1', category: 'study', daysAgo: 20, xpReward: 50 }),
        makeQuest({ id: 'nol_2', category: 'study', daysAgo: 3, xpReward: 50 }),
        makeQuest({ id: 'nol_3', category: 'study', daysAgo: 2, xpReward: 50 }),
      ],
      xpEntries: [],
      nowIso: NOW_ISO,
    })
    const missingLedgerTrend = missingLedgerReport.byCategory.study.insights.find(
      (i) => i.kind === 'progress_trend'
    )!
    expect(missingLedgerReport.byCategory.study.verifiedXpInWindow).toBe(0)
    expect(missingLedgerTrend.status).toBe('low_confidence')
    expect(missingLedgerTrend.evidence.metrics.unverifiedXpQuestCount).toBe(3)

    // c) Heterogeneous two time series + One category overwhelming others -> neutral balance, zero cross-leakage
    const dominantReport = evaluateProgressIntelligence({
      quests: [
        makeQuest({ id: 'dom_1', category: 'study', estMinutes: 20, actualMinutes: 18, effortFeedback: 'about_right', daysAgo: 6 }),
        makeQuest({ id: 'dom_2', category: 'study', estMinutes: 25, daysAgo: 5 }),
        makeQuest({ id: 'dom_3', category: 'study', estMinutes: 20, actualMinutes: 19, effortFeedback: 'too_easy', daysAgo: 4 }),
        makeQuest({ id: 'dom_4', category: 'study', estMinutes: 20, daysAgo: 3 }),
        makeQuest({ id: 'dom_5', category: 'study', estMinutes: 20, actualMinutes: 20, effortFeedback: 'too_easy', daysAgo: 2 }),
      ],
      nowIso: NOW_ISO,
    })
    const balance = dominantReport.overallInsights.find(
      (i) => i.kind === 'cross_category_balance'
    )!
    expect(balance.status).toBe('supported')
    expect(balance.reasoningCode).toBe('BALANCE_CONCENTRATED_NEUTRAL')
    expect(balance.summary).toContain('không đánh giá lĩnh vực nào quan trọng hơn')
    expect(dominantReport.byCategory.tft.completedCountInWindow).toBe(0)
    expect(dominantReport.byCategory.tft.adaptiveRecommendation.direction).toBe('insufficient_data')
    expect(dominantReport.byCategory.life.adaptiveRecommendation.direction).toBe('insufficient_data')
  })
})

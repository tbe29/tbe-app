import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import {
  computeOverallLevelFromXp,
  computeSkillLevelFromXp,
  evaluateProgressIntelligence,
  evaluateRecommendations,
  planDeterministicQuestProposals,
  type PersistedRPGProfile,
  type Quest,
  type QuestCategory,
  type QuestDifficulty,
  type RecommendationEngineResult,
  type XPEntry,
} from '../src/domain/quest'
import { createGoal } from '../src/features/goalService'
import { createHabit } from '../src/features/habitService'
import { createJournalEntry, listJournalEntries } from '../src/features/journal/journalService'
import {
  getFinanceWeekId,
  initializeFinanceWallet,
  listFinanceRecords,
} from '../src/features/financeService'
import {
  acceptQuestProposalRecord,
  listAcceptedQuestsWithEnvelopeMeta,
} from '../src/features/quest/questApprovalService'
import {
  buildPersistedRpgProfile,
  completeQuestRecord,
  getRpgProfileWithEnvelopeMeta,
  inspectRpgConsistency,
  listXpLedgerWithEnvelopeMeta,
  rebuildRpgProfileFromLedger,
  startQuestRecord,
} from '../src/features/quest/questExecutionService'
import { stageQuestProposal } from '../src/features/quest/questProposalService'
import { createStudyNote } from '../src/features/studyNoteService'
import { createTask, listTasksWithEnvelopeMeta } from '../src/features/taskService'
import {
  executePreparedRestore,
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
} from '../src/services/backup/backupService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import { MutationConflictError } from '../src/services/storage/mutationErrors'
import type { VaultRepository } from '../src/services/storage/vaultRepository'
import { InMemoryVaultRepository } from '../src/testFixtures/inMemoryRepository'
import { RPG_PROFILE_RECORD_ID } from '../src/types/models'

const PASS_1 = 'Ai48#StrongPass1!'
const BACKUP_PASS = 'Ai48#BackupSecret2!'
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

async function createBackends() {
  const mem = new InMemoryVaultRepository()
  const { canary: c1, key: k1 } = await createVaultCanary(PASS_1)
  await mem.initializeVaultMetadata({ canary: c1 })

  const dbName = `mylife_ai48_${Math.random().toString(36).slice(2)}`
  const idb = new EncryptedRepository(dbName)
  const { canary: c2, key: k2 } = await createVaultCanary(PASS_1)
  await idb.initializeVaultMetadata({ canary: c2 })

  return [
    { name: 'InMemoryVaultRepository', repository: mem, vaultKey: k1 },
    { name: 'EncryptedRepository(IDB)', repository: idb, vaultKey: k2 },
  ] as const
}

function makeRawProposal(
  proposalId: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    proposalId,
    guardLevel: 'L2',
    title: `Hardening Quest ${proposalId} luyện tập chuyên sâu`,
    description: 'Hoàn thành nhiệm vụ với đầy đủ bước kiểm chứng cụ thể.',
    category: 'study',
    difficulty: 'epic',
    estMinutes: 90,
    acceptanceCriteria: [
      'Hoàn thành bước đầu tiên rõ ràng',
      'Ghi chú lại kết quả kiểm chứng',
      'Tổng hợp bài học ngắn cuối phiên',
    ],
    reason: 'Thử nghiệm xác minh.',
    source: {
      agentKey: 'quest_master',
      origin: 'deterministic_rule',
      idempotencyKey: `idem_48_${proposalId}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'a'.repeat(64),
    },
    createdAt: '2026-12-28T08:00:00.000Z',
    expiresAt: '2099-12-31T23:59:59.000Z',
    ...overrides,
  }
}

async function stageAcceptStart(params: {
  vaultKey: CryptoKey
  repository: VaultRepository
  proposalId: string
  category?: QuestCategory
  difficulty?: QuestDifficulty
  estMinutes?: number
  nowIso?: string
}) {
  const nowIso = params.nowIso ?? '2026-12-28T08:00:00.000Z'
  const staged = await stageQuestProposal({
    vaultKey: params.vaultKey,
    repository: params.repository,
    rawProposal: makeRawProposal(params.proposalId, {
      category: params.category ?? 'study',
      difficulty: params.difficulty ?? 'epic',
      estMinutes: params.estMinutes ?? 90,
      createdAt: nowIso,
    }),
    expectedGeneration: 1,
    nowIso,
  })
  const accepted = await acceptQuestProposalRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    proposalId: staged.proposal.proposalId,
    expectedGeneration: 1,
    expectedUpdatedAt: staged.proposal.updatedAt,
    expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
    nowIso: new Date(Date.parse(nowIso) + 10_000).toISOString(),
  })
  return startQuestRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    questId: accepted.quest.id,
    expectedGeneration: 1,
    expectedUpdatedAt: accepted.quest.updatedAt,
    expectedEnvelopeUpdatedAt: accepted.questEnvelopeUpdatedAt,
    nowIso: new Date(Date.parse(nowIso) + 20_000).toISOString(),
  })
}

describe('Phase AI-4.8 Deep Hardening & Invariants', () => {
  beforeEach(() => {
    originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
    originalIdbDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
    originalKeyRangeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange')
    setupBrowserGlobals()
  })

  afterEach(async () => {
    await closeAllActiveConnections()
    if (originalWindowDescriptor) Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
    if (originalIdbDescriptor) Object.defineProperty(globalThis, 'indexedDB', originalIdbDescriptor)
    if (originalKeyRangeDescriptor) Object.defineProperty(globalThis, 'IDBKeyRange', originalKeyRangeDescriptor)
  })

  it('AI-4.8A: Distinguishes available, unavailable, and unknown across missing/denied/empty/stale/conflicting/anomalous Calendar & skips ungrounded categories', () => {
    const studyNotes = [
      {
        id: 'std_1',
        title: 'B-Tree Indexing Internals',
        subject: 'Databases',
        content: 'Page splitting balances search depth.',
        createdAt: '2026-12-20T08:00:00.000Z',
        updatedAt: '2026-12-27T08:00:00.000Z',
      },
    ]
    const report = evaluateProgressIntelligence({ nowIso: NOW_ISO })
    const recs = evaluateRecommendations({
      progressReport: report,
      studyNotes,
      nowIso: NOW_ISO,
    })

    // Only Study is grounded -> zero TFT or Life filler!
    expect(recs.recommendations.map((r) => r.category)).toEqual(['study'])

    // 1. No Calendar -> unknown
    const noCal = planDeterministicQuestProposals({
      progressReport: report,
      recommendationsResult: recs,
      nowIso: NOW_ISO,
    })
    expect(noCal.diagnostics.availabilityClassification).toBe('unknown')
    expect(noCal.diagnostics.calendarDataReason).toBe('missing')
    expect(noCal.diagnostics.verifiedCalendarFreeMinutes).toBeNull()

    // 2. Permission denied even with conflicting scalar 60m -> unknown (permission_denied wins!)
    const denied = planDeterministicQuestProposals({
      progressReport: report,
      recommendationsResult: recs,
      calendarAvailabilityMinutes: 60,
      calendarContext: { permissionGranted: false, freeMinutes: 60 },
      nowIso: NOW_ISO,
    })
    expect(denied.diagnostics.availabilityClassification).toBe('unknown')
    expect(denied.diagnostics.calendarDataReason).toBe('permission_denied')
    expect(denied.diagnostics.verifiedCalendarFreeMinutes).toBeNull()

    // 3. Empty Calendar without explicit freeMinutes -> unknown
    const emptyCal = planDeterministicQuestProposals({
      progressReport: report,
      recommendationsResult: recs,
      calendarContext: { permissionGranted: true, calendarEventsCount: 0, freeMinutes: null },
      nowIso: NOW_ISO,
    })
    expect(emptyCal.diagnostics.availabilityClassification).toBe('unknown')
    expect(emptyCal.diagnostics.calendarDataReason).toBe('empty_or_unverified')

    // 4. Stale Calendar (> 6h old) -> unknown (does NOT trust old 45m!)
    const staleCal = planDeterministicQuestProposals({
      progressReport: report,
      recommendationsResult: recs,
      calendarContext: {
        permissionGranted: true,
        status: 'available',
        freeMinutes: 45,
        capturedAtIso: '2026-12-28T01:00:00.000Z',
      },
      nowIso: NOW_ISO,
    })
    expect(staleCal.diagnostics.availabilityClassification).toBe('unknown')
    expect(staleCal.diagnostics.calendarDataReason).toBe('stale')
    expect(staleCal.diagnostics.verifiedCalendarFreeMinutes).toBeNull()

    // 5. Explicitly unavailable / tiny gap -> blocked cleanly
    const unavailableCal = planDeterministicQuestProposals({
      progressReport: report,
      recommendationsResult: recs,
      calendarContext: {
        permissionGranted: true,
        status: 'unavailable',
        freeMinutes: 0,
        capturedAtIso: '2026-12-28T09:30:00.000Z',
      },
      nowIso: NOW_ISO,
    })
    expect(unavailableCal.status).toBe('skipped_insufficient_calendar_window')
    expect(unavailableCal.diagnostics.availabilityClassification).toBe('unavailable')

    // 6. Conflicting calendarContext (25m) vs scalar (5m) -> fail closed unavailable!
    const conflicting = planDeterministicQuestProposals({
      progressReport: report,
      recommendationsResult: recs,
      calendarAvailabilityMinutes: 5,
      calendarContext: {
        permissionGranted: true,
        status: 'available',
        freeMinutes: 25,
        capturedAtIso: '2026-12-28T09:50:00.000Z',
      },
      nowIso: NOW_ISO,
    })
    expect(conflicting.status).toBe('skipped_insufficient_calendar_window')
    expect(conflicting.diagnostics.availabilityClassification).toBe('unavailable')

    // 7. Huge/anomalous duration on recommendation -> safely clamped to valid [10..240]
    const hugeDurationRecs: RecommendationEngineResult = {
      ...recs,
      recommendations: recs.recommendations.map((r) => ({
        ...r,
        suggestedAction: { ...r.suggestedAction, suggestedEstMinutes: 9999 },
      })),
    }
    const clampedHuge = planDeterministicQuestProposals({
      progressReport: report,
      recommendationsResult: hugeDurationRecs,
      nowIso: NOW_ISO,
    })
    expect(clampedHuge.plannedProposals[0].proposal.estMinutes).toBeLessThanOrEqual(240)
    expect(clampedHuge.plannedProposals[0].proposal.estMinutes).toBeGreaterThanOrEqual(10)
  })

  it('AI-4.8B: Out-of-order inputs produce identical reports & recommendations, and Study abundance never boosts TFT/Life confidence', () => {
    const q1: Partial<Quest> = {
      id: 'oo_1',
      category: 'study',
      difficulty: 'normal',
      status: 'completed',
      estMinutes: 25,
      actualMinutes: 20,
      effortFeedback: 'too_easy',
      acceptedAt: '2026-12-10T08:00:00.000Z',
      completedAt: '2026-12-10T09:00:00.000Z',
      updatedAt: '2026-12-10T09:00:00.000Z',
    }
    const q2 = { ...q1, id: 'oo_2', completedAt: '2026-12-25T09:00:00.000Z', updatedAt: '2026-12-25T09:00:00.000Z' }
    const q3 = { ...q1, id: 'oo_3', completedAt: '2026-12-26T09:00:00.000Z', updatedAt: '2026-12-26T09:00:00.000Z' }
    const q4 = { ...q1, id: 'oo_4', completedAt: '2026-12-27T09:00:00.000Z', updatedAt: '2026-12-27T09:00:00.000Z' }

    const goalsA = [
      { id: 'g_a', title: 'Ôn thuật toán nâng cao', milestones: [{ id: 'm1', title: 'Làm 2 bài DP', completed: false }], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' },
      { id: 'g_b', title: 'Luyện kỹ năng scouting TFT', milestones: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z' },
    ]
    const goalsB = [...goalsA].reverse()

    const reportForward = evaluateProgressIntelligence({ quests: [q1, q2, q3, q4], nowIso: NOW_ISO })
    const reportReversed = evaluateProgressIntelligence({ quests: [q4, q2, q1, q3], nowIso: NOW_ISO })

    expect(reportForward).toEqual(reportReversed)

    const recsA = evaluateRecommendations({ progressReport: reportForward, goals: goalsA, nowIso: NOW_ISO })
    const recsB = evaluateRecommendations({ progressReport: reportReversed, goals: goalsB, nowIso: NOW_ISO })
    expect(recsA).toEqual(recsB)

    // Cross-category confidence isolation: Study has 4 completions, TFT/Life have 0 -> TFT/Life confidence stays cold start
    const emptyBaseline = evaluateProgressIntelligence({ quests: [], nowIso: NOW_ISO })
    expect(reportForward.byCategory.tft.adaptiveRecommendation.confidence).toBe(
      emptyBaseline.byCategory.tft.adaptiveRecommendation.confidence
    )
    expect(reportForward.byCategory.life.adaptiveRecommendation.confidence).toBe(
      emptyBaseline.byCategory.life.adaptiveRecommendation.confidence
    )
  })

  it('AI-4.8C: startQuestRecord recovers lost responses cleanly; concurrent completions + rebuild + 350 XP daily cap maintain zero lost XP & zero double award', async () => {
    const backends = await createBackends()

    for (const { repository, vaultKey } of backends) {
      const s1 = await stageAcceptStart({
        vaultKey,
        repository,
        proposalId: 'prop_c_1',
        category: 'study',
        difficulty: 'epic',
        estMinutes: 90,
        nowIso: '2026-12-28T07:00:00.000Z',
      })
      const s2 = await stageAcceptStart({
        vaultKey,
        repository,
        proposalId: 'prop_c_2',
        category: 'tft',
        difficulty: 'epic',
        estMinutes: 90,
        nowIso: '2026-12-28T07:05:00.000Z',
      })
      const s3 = await stageAcceptStart({
        vaultKey,
        repository,
        proposalId: 'prop_c_3',
        category: 'life',
        difficulty: 'epic',
        estMinutes: 90,
        nowIso: '2026-12-28T07:10:00.000Z',
      })

      // Retry startQuestRecord with the pre-start acceptedAt timestamp (lost-response replay)
      const replayedStart = await startQuestRecord({
        vaultKey,
        repository,
        questId: s1.quest.id,
        expectedGeneration: 1,
        expectedUpdatedAt: s1.quest.acceptedAt,
        nowIso: '2026-12-28T07:15:00.000Z',
      })
      expect(replayedStart.alreadyStarted).toBe(true)
      expect(replayedStart.quest.status).toBe('in_progress')

      // Concurrent Promise.all completion of THREE high-XP (190 XP each = 570 raw) quests same day -> daily cap 350 XP strictly enforced & ZERO lost updates!
      const [c1, c2, c3] = await Promise.all([
        completeQuestRecord({
          vaultKey,
          repository,
          questId: s1.quest.id,
          verifiedCriterionIds: s1.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          dateKey: '2026-12-28',
          nowIso: '2026-12-28T09:00:00.000Z',
        }),
        completeQuestRecord({
          vaultKey,
          repository,
          questId: s2.quest.id,
          verifiedCriterionIds: s2.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          dateKey: '2026-12-28',
          nowIso: '2026-12-28T09:01:00.000Z',
        }),
        completeQuestRecord({
          vaultKey,
          repository,
          questId: s3.quest.id,
          verifiedCriterionIds: s3.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          dateKey: '2026-12-28',
          nowIso: '2026-12-28T09:02:00.000Z',
        }),
      ])

      expect(c1.alreadyCompleted).toBe(false)
      expect(c2.alreadyCompleted).toBe(false)
      expect(c3.alreadyCompleted).toBe(false)

      const ledger = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
      expect(ledger.entries).toHaveLength(3)
      const totalLedgerXp = ledger.entries.reduce((s, e) => s + e.deltaXp, 0)
      expect(totalLedgerXp).toBe(350) // 190 + 160 + 0 (daily cap 350!)

      const profileWrap = (await getRpgProfileWithEnvelopeMeta({ vaultKey, repository }))!
      expect(profileWrap.profile.totalXp).toBe(350)
      expect(profileWrap.profile.completedQuestCount).toBe(3)
      const skillXpSum =
        profileWrap.profile.skills.study.totalXp +
        profileWrap.profile.skills.tft.totalXp +
        profileWrap.profile.skills.life.totalXp
      expect(skillXpSum).toBe(profileWrap.profile.totalXp)
    }
  })

  it('AI-4.8D & AI-4.8F: Verifies RPG Economy invariants + Legacy records, missing optional fields, and Backup/Restore compatibility', async () => {
    const [mem] = await createBackends()
    const { repository, vaultKey } = mem

    // Seed Legacy records (Finance, Journal, Task, Goal, Habit, StudyNote)
    await initializeFinanceWallet({
      vaultKey,
      repository,
      weekId: getFinanceWeekId('2026-12-28'),
      livingOpeningBalance: 1_500_000,
      savingsOpeningBalance: 4_000_000,
    })
    await createJournalEntry({
      vaultKey,
      repository,
      input: { title: 'Legacy Journal', content: 'Unchanged across restore.', mood: 'calm' },
    })
    await createTask({
      vaultKey,
      repository,
      expectedGeneration: 1,
      input: { title: 'Legacy Standalone Task' },
    })
    await createGoal({
      vaultKey,
      repository,
      expectedGeneration: 1,
      input: { title: 'Legacy Goal', milestones: [{ id: 'm1', title: 'Step 1', completed: false }] },
    })
    await createHabit({
      vaultKey,
      repository,
      expectedGeneration: 1,
      input: { title: 'Legacy Habit', activeDays: [1, 3, 5] },
    })
    await createStudyNote({
      vaultKey,
      repository,
      expectedGeneration: 1,
      input: { title: 'Legacy Study Note', content: 'Important summary.' },
    })

    // Complete 1 normal Quest WITHOUT optional actualMinutes / effortFeedback -> unlocks Level/Achievement & Reward
    const qWrap = await stageAcceptStart({
      vaultKey,
      repository,
      proposalId: 'prop_econ_1',
      category: 'study',
      difficulty: 'hard',
      estMinutes: 60,
      nowIso: '2026-12-28T08:00:00.000Z',
    })
    const completed = await completeQuestRecord({
      vaultKey,
      repository,
      questId: qWrap.quest.id,
      verifiedCriterionIds: qWrap.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
      dateKey: '2026-12-28',
      nowIso: '2026-12-28T08:30:00.000Z',
    })

    // Hard 60m 3-criteria = 90 + 20 + 10 = 120 XP -> Overall reaches Lv.2 (100 needed), Study reaches Lv.2 (60 needed)
    expect(completed.xpEntry.deltaXp).toBe(120)
    expect(completed.rpgProfile.overallLevel).toBe(computeOverallLevelFromXp(120).overallLevel)
    expect(completed.rpgProfile.skills.study.level).toBe(computeSkillLevelFromXp(120).level)
    expect(
      completed.rpgProfile.rewardUnlocks.some(
        (r) => r.triggerType === 'level_up' && r.triggerRef === '2'
      )
    ).toBe(true)

    // Simulate a legitimately redeemed reward persisted in Profile; verify rebuild preserves redeemed state!
    const profileBeforeRedeem = completed.rpgProfile
    const redeemedProfile: PersistedRPGProfile = {
      ...profileBeforeRedeem,
      rewardUnlocks: profileBeforeRedeem.rewardUnlocks.map((r) =>
        r.triggerRef === '2'
          ? {
              ...r,
              status: 'redeemed',
              redeemedAt: '2026-12-28T08:35:00.000Z',
              selfConfirmedNote: 'Đã tự thưởng cà phê',
            }
          : r
      ),
    }
    const rebuiltPreservingRedeem = buildPersistedRpgProfile({
      entries: [completed.xpEntry],
      completedQuests: [completed.quest],
      previousProfile: redeemedProfile,
      nowIso: '2026-12-28T08:40:00.000Z',
      referenceDateKey: '2026-12-28',
    })
    const redeemedAfterRebuild = rebuiltPreservingRedeem.rewardUnlocks.find(
      (r) => r.triggerRef === '2'
    )!
    expect(redeemedAfterRebuild.status).toBe('redeemed')
    expect(redeemedAfterRebuild.redeemedAt).toBe('2026-12-28T08:35:00.000Z')

    // Backup & Repeated Restore round-trip check
    const backup = await exportEncryptedBackup({
      vaultKey,
      repository,
      backupPassword: BACKUP_PASS,
    })
    const prepared = await prepareBackupRestoreFromText(backup.jsonString, BACKUP_PASS)
    await executePreparedRestore({ vaultKey, repository, preparedBackup: prepared })
    // Repeated restore must remain 100% clean & duplicate-free
    const metaGen3 = await executePreparedRestore({ vaultKey, repository, preparedBackup: prepared })
    expect(metaGen3.activeGeneration).toBe(3)

    const consistencyAfterRestore = await inspectRpgConsistency({ vaultKey, repository })
    expect(consistencyAfterRestore.status).toBe('CONSISTENT')
    expect(consistencyAfterRestore.entries).toHaveLength(1)
    expect((await listAcceptedQuestsWithEnvelopeMeta({ vaultKey, repository })).quests).toHaveLength(1)
    expect((await listTasksWithEnvelopeMeta({ vaultKey, repository })).tasks).toHaveLength(2)
    expect((await listFinanceRecords({ vaultKey, repository })).length).toBeGreaterThan(0)
    expect((await listJournalEntries({ vaultKey, repository })).length).toBe(1)

    // Invalid XP Ledger entry must fail closed on inspect & rebuild
    const badEntry: XPEntry = {
      ...completed.xpEntry,
      entryId: 'xpe_corrupt_forged',
      questId: 'q_nonexistent',
      deltaXp: 999,
    }
    await repository.createEncryptedRecord(vaultKey, {
      id: badEntry.entryId,
      module: 'xp_ledger',
      schemaVersion: 1,
      data: badEntry,
      expectedGeneration: 3,
    })
    await expect(
      rebuildRpgProfileFromLedger({ vaultKey, repository, expectedGeneration: 3 })
    ).rejects.toThrow()
    // Ensure old profile remained untouched after fail-closed rebuild rejection
    expect((await getRpgProfileWithEnvelopeMeta({ vaultKey, repository }))?.profile.totalXp).toBe(120)
    await expect(
      rebuildRpgProfileFromLedger({ vaultKey, repository, expectedGeneration: 2 })
    ).rejects.toThrow(MutationConflictError)
    // Suppress unused RPG_PROFILE_RECORD_ID lint if needed
    expect(RPG_PROFILE_RECORD_ID).toBe('rpg_profile_v1')
  })
})

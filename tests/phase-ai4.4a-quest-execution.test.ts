import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import {
  computeCriteriaIntegrityHash,
  deriveTaskIdFromProposalId,
  deriveXpEntryIdFromQuestId,
  QuestLifecycleError,
  QuestValidationError,
  type PersistedRPGProfile,
  type Quest,
  type XPEntry,
} from '../src/domain/quest'
import { createJournalEntry, listJournalEntries } from '../src/features/journal/journalService'
import {
  getFinanceWeekId,
  initializeFinanceWallet,
  listFinanceRecords,
} from '../src/features/financeService'
import { acceptQuestProposalRecord } from '../src/features/quest/questApprovalService'
import {
  buildPersistedRpgProfile,
  completeQuestRecord,
  getRpgProfileWithEnvelopeMeta,
  inspectRpgConsistency,
  listXpLedgerWithEnvelopeMeta,
  QuestExecutionConflictError,
  rebuildRpgProfileFromLedger,
  startQuestRecord,
} from '../src/features/quest/questExecutionService'
import {
  deferQuestProposalRecord,
  rejectQuestProposalRecord,
  stageQuestProposal,
} from '../src/features/quest/questProposalService'
import { createTask, listTasksWithEnvelopeMeta, updateTask } from '../src/features/taskService'
import {
  executePreparedRestore,
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
} from '../src/services/backup/backupService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { changeVaultPassphrase } from '../src/services/encryption/vaultPassphraseService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import {
  EncryptedRepository,
  type EncryptedMutationBatchParams,
} from '../src/services/storage/encryptedRepository'
import type { VaultRepository } from '../src/services/storage/vaultRepository'
import { validateRecordPayloadByModule, validateTaskItem } from '../src/services/validation/validators'
import { InMemoryVaultRepository } from '../src/testFixtures/inMemoryRepository'
import { RPG_PROFILE_RECORD_ID, type ModuleKey, type VaultMetadata } from '../src/types/models'

const PASS_1 = 'Ai44a#StrongPass1!'
const PASS_2 = 'Ai44a#RotatedPass2!'
const BACKUP_PASS = 'Ai44a#BackupSecret3!'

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

async function createIsolatedBackends() {
  const inMemory = new InMemoryVaultRepository()
  const { canary: memCanary, key: memKey } = await createVaultCanary(PASS_1)
  await inMemory.initializeVaultMetadata({ canary: memCanary })

  const dbName = `mylife_ai44a_${Math.random().toString(36).slice(2)}`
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
    title: `Nhiệm vụ học tập thuật toán ${proposalId}`,
    description: 'Hoàn thành bài tập và tự kiểm tra tối thiểu 2 bước.',
    category: 'study',
    difficulty: 'normal',
    estMinutes: 45,
    suggestedDeadline: '2026-12-25',
    acceptanceCriteria: [
      'Đọc và tóm tắt ý chính rõ ràng',
      'Hoàn thành bài tự kiểm tra cuối phiên',
    ],
    reason: 'Phù hợp mục tiêu Study hiện tại.',
    source: {
      agentKey: 'study_agent',
      origin: 'ai_generated',
      sourceJobId: `job_${proposalId}`,
      idempotencyKey: `idem_${proposalId}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'a'.repeat(64),
    },
    createdAt: '2026-12-12T08:00:00.000Z',
    expiresAt: '2099-12-31T23:59:59.000Z',
    ...overrides,
  }
}

async function stageAndAcceptQuest(params: {
  vaultKey: CryptoKey
  repository: VaultRepository
  proposalId: string
  overrides?: Record<string, unknown>
  nowIso?: string
}) {
  const nowIso = params.nowIso ?? '2026-12-12T08:05:00.000Z'
  const staged = await stageQuestProposal({
    vaultKey: params.vaultKey,
    repository: params.repository,
    rawProposal: makeRawProposal(params.proposalId, params.overrides),
    expectedGeneration: 1,
    nowIso,
  })
  return acceptQuestProposalRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    proposalId: staged.proposal.proposalId,
    expectedGeneration: 1,
    expectedUpdatedAt: staged.proposal.updatedAt,
    expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
    nowIso,
  })
}

class ExecutionFaultWrapper implements VaultRepository {
  private readonly inner: VaultRepository
  private readonly hooks: {
    beforeCommitBatch?: (params: EncryptedMutationBatchParams) => Promise<void> | void
    afterCommitBatch?: (params: EncryptedMutationBatchParams, meta: VaultMetadata) => Promise<void> | void
  }

  constructor(
    inner: VaultRepository,
    hooks: {
      beforeCommitBatch?: (params: EncryptedMutationBatchParams) => Promise<void> | void
      afterCommitBatch?: (params: EncryptedMutationBatchParams, meta: VaultMetadata) => Promise<void> | void
    }
  ) {
    this.inner = inner
    this.hooks = hooks
  }

  getDatabaseName() { return this.inner.getDatabaseName() }
  initializeVaultMetadata(p: Parameters<VaultRepository['initializeVaultMetadata']>[0]) {
    return this.inner.initializeVaultMetadata(p)
  }
  getVaultMetadata() { return this.inner.getVaultMetadata() }
  getConsistentBackupSnapshot() { return this.inner.getConsistentBackupSnapshot() }
  markBackupExported(r: number, t: string) { return this.inner.markBackupExported(r, t) }
  commitGenerationRestore(p: Parameters<VaultRepository['commitGenerationRestore']>[0]) {
    return this.inner.commitGenerationRestore(p)
  }
  commitVaultPassphraseChange(p: Parameters<VaultRepository['commitVaultPassphraseChange']>[0]) {
    return this.inner.commitVaultPassphraseChange(p)
  }
  commitFinanceMutation(p: Parameters<VaultRepository['commitFinanceMutation']>[0]) {
    return this.inner.commitFinanceMutation(p)
  }
  async commitEncryptedMutationBatch(params: EncryptedMutationBatchParams) {
    if (this.hooks.beforeCommitBatch) await this.hooks.beforeCommitBatch(params)
    const meta = await this.inner.commitEncryptedMutationBatch(params)
    if (this.hooks.afterCommitBatch) await this.hooks.afterCommitBatch(params, meta)
    return meta
  }
  getEnvelopeById(id: string) { return this.inner.getEnvelopeById(id) }
  deleteRecord(id: string, o?: Parameters<VaultRepository['deleteRecord']>[1]) {
    return this.inner.deleteRecord(id, o)
  }
  createEncryptedRecord<T>(k: CryptoKey, p: Parameters<VaultRepository['createEncryptedRecord']>[1]) {
    return this.inner.createEncryptedRecord<T>(k, p as never)
  }
  updateEncryptedRecord<T>(k: CryptoKey, p: Parameters<VaultRepository['updateEncryptedRecord']>[1]) {
    return this.inner.updateEncryptedRecord<T>(k, p as never)
  }
  getDecryptedRecordById<T>(k: CryptoKey, id: string) {
    return this.inner.getDecryptedRecordById<T>(k, id)
  }
  listDecryptedRecords<T>(k: CryptoKey, m?: ModuleKey) {
    return this.inner.listDecryptedRecords<T>(k, m)
  }
}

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

describe('Phase AI-4.4A: Quest Execution & RPG Persistence', () => {
  it('1-6: validates Start/Complete lifecycle, criteria integrity, duplicate & concurrent Complete idempotency', async () => {
    for (const backend of await createIsolatedBackends()) {
      // 2. Pending proposal cannot be started before Accept
      await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_unaccepted'),
        expectedGeneration: 1,
        nowIso: '2026-12-12T08:00:00.000Z',
      })
      await expect(
        startQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: 'qpr_unaccepted',
          expectedGeneration: 1,
        })
      ).rejects.toThrow(QuestLifecycleError)

      const accepted = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_exec_1',
        nowIso: '2026-12-12T08:10:00.000Z',
      })
      const taskCountBeforeStart = (
        await listTasksWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })
      ).tasks.length

      // 4. Accepted Quest cannot jump directly to Complete without Start
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: accepted.quest.id,
          verifiedCriterionIds: accepted.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          expectedUpdatedAt: accepted.quest.updatedAt,
          expectedEnvelopeUpdatedAt: accepted.questEnvelopeUpdatedAt,
        })
      ).rejects.toThrow(QuestLifecycleError)

      // 1. Valid Start Quest -> in_progress without creating extra Task
      const started = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: accepted.quest.id,
        expectedGeneration: 1,
        expectedUpdatedAt: accepted.quest.updatedAt,
        expectedEnvelopeUpdatedAt: accepted.questEnvelopeUpdatedAt,
        nowIso: '2026-12-12T08:15:00.000Z',
      })
      expect(started.quest.status).toBe('in_progress')
      expect(typeof started.quest.startedAt).toBe('string')
      expect(Date.parse(started.quest.startedAt!)).toBeGreaterThan(
        Date.parse(accepted.quest.updatedAt)
      )
      expect(
        (await listTasksWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).tasks
      ).toHaveLength(taskCountBeforeStart)

      // 5. Partial criteria rejected
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: started.quest.id,
          verifiedCriterionIds: [started.quest.acceptanceCriteria[0].id],
          expectedGeneration: 1,
          expectedUpdatedAt: started.quest.updatedAt,
          expectedEnvelopeUpdatedAt: started.envelopeUpdatedAt,
        })
      ).rejects.toThrow(QuestLifecycleError)

      // 3 & 7. Concurrent Promise.all Complete -> exactly 1 XP award
      const [compA, compB] = await Promise.all([
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: started.quest.id,
          verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          expectedUpdatedAt: started.quest.updatedAt,
          expectedEnvelopeUpdatedAt: started.envelopeUpdatedAt,
          dateKey: '2026-12-12',
          nowIso: '2026-12-12T08:30:00.000Z',
        }),
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: started.quest.id,
          verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          expectedUpdatedAt: started.quest.updatedAt,
          expectedEnvelopeUpdatedAt: started.envelopeUpdatedAt,
          dateKey: '2026-12-12',
          nowIso: '2026-12-12T08:31:00.000Z',
        }),
      ])

      const newlyCompleted = [compA, compB].filter((r) => !r.alreadyCompleted)
      const replayed = [compA, compB].filter((r) => r.alreadyCompleted)
      expect(newlyCompleted).toHaveLength(1)
      expect(replayed).toHaveLength(1)

      // 6. Sequential duplicate Complete never awards XP twice
      const thirdCall = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: started.quest.id,
        verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
      })
      expect(thirdCall.alreadyCompleted).toBe(true)

      const ledger = await listXpLedgerWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(ledger.entries).toHaveLength(1)
      expect(ledger.entries[0].idempotencyKey).toBe(`xp_award:${started.quest.id}`)
    }
  })

  it('8-10: enforces multi-category skill progression, 200 XP quest cap, 350 XP daily cap, and same-title anti-farm zeroing', async () => {
    for (const backend of await createIsolatedBackends()) {
      // Test 1: Study Epic 180m 3 criteria -> capped at 200 XP (raw 150 + 40 + 10 = 200)
      const accStudy = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_cap_study',
        overrides: {
          category: 'study',
          difficulty: 'epic',
          estMinutes: 180,
          acceptanceCriteria: [
            'Hoàn thành phần lý thuyết số 1',
            'Hoàn thành phần thực hành số 2',
            'Tổng hợp bài kiểm tra số 3',
          ],
        },
        nowIso: '2026-12-12T07:00:00.000Z',
      })
      const stStudy = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: accStudy.quest.id,
        expectedGeneration: 1,
        nowIso: '2026-12-12T07:05:00.000Z',
      })
      const doneStudy = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: stStudy.quest.id,
        verifiedCriterionIds: stStudy.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
        dateKey: '2026-12-12',
        nowIso: '2026-12-12T07:30:00.000Z',
      })
      expect(doneStudy.xpEntry.deltaXp).toBeLessThanOrEqual(200)
      expect(doneStudy.xpEntry.deltaXp).toBe(200)
      expect(doneStudy.rpgProfile.skills.study.totalXp).toBe(200)

      // Test 2: TFT Epic 180m 3 criteria on same day -> daily cap remaining = 350 - 200 = 150 XP!
      const accTft = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_cap_tft',
        overrides: {
          title: 'Phân tích ván đấu TFT cấp 8 và xoay đội hình chuẩn',
          category: 'tft',
          difficulty: 'epic',
          estMinutes: 180,
          acceptanceCriteria: [
            'Ghi chú kinh tế vòng 3 chi tiết',
            'Ghi chú scouting đối thủ vòng 4',
            'Rút ra 2 quyết định chọn Lõi hợp lý',
          ],
          source: { agentKey: 'tft_agent', origin: 'ai_generated', idempotencyKey: 'idem_tft_cap' },
        },
        nowIso: '2026-12-12T08:00:00.000Z',
      })
      const stTft = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: accTft.quest.id,
        expectedGeneration: 1,
        nowIso: '2026-12-12T08:05:00.000Z',
      })
      const doneTft = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: stTft.quest.id,
        verifiedCriterionIds: stTft.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
        dateKey: '2026-12-12',
        nowIso: '2026-12-12T08:30:00.000Z',
      })
      expect(doneTft.xpEntry.cappedByDailyLimit).toBe(true)
      expect(doneTft.xpEntry.deltaXp).toBe(150)
      expect(doneTft.rpgProfile.totalXp).toBe(350)
      expect(doneTft.rpgProfile.skills.tft.totalXp).toBe(150)

      // Test 3: Same-title anti-farm (>3 per day) on next day -> 4th yields antiFarmZeroed: true, deltaXp = 0
      const farmTitle = 'Luyện tập nhanh kiểm tra bài học cơ bản mỗi ngày'
      for (let i = 1; i <= 4; i += 1) {
        const pid = `qpr_farm_${i}`
        const acc = await stageAndAcceptQuest({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: pid,
          overrides: {
            title: farmTitle,
            category: 'life',
            difficulty: 'easy',
            estMinutes: 15,
            acceptanceCriteria: ['Hoàn thành 1 lượt nhanh tiêu chuẩn'],
            source: { agentKey: 'life_agent', origin: 'deterministic_rule', idempotencyKey: `idem_farm_${i}` },
          },
          nowIso: `2026-12-13T0${i}:00:00.000Z`,
        })
        const st = await startQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: acc.quest.id,
          expectedGeneration: 1,
          nowIso: `2026-12-13T0${i}:05:00.000Z`,
        })
        const done = await completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: st.quest.id,
          verifiedCriterionIds: st.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          dateKey: '2026-12-13',
          nowIso: `2026-12-13T0${i}:10:00.000Z`,
        })
        if (i <= 3) {
          expect(done.xpEntry.antiFarmZeroed).toBe(false)
          expect(done.xpEntry.deltaXp).toBeGreaterThan(0)
        } else {
          expect(done.xpEntry.antiFarmZeroed).toBe(true)
          expect(done.xpEntry.deltaXp).toBe(0)
          expect(done.rpgProfile.skills.life.questsCompleted).toBe(4)
        }
      }

      const finalProf = await getRpgProfileWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(finalProf?.profile.skills.study.totalXp).toBe(200)
      expect(finalProf?.profile.skills.tft.totalXp).toBe(150)
      expect(finalProf?.profile.skills.life.totalXp).toBe(90) // (25 + 5)*3 = 90
      expect(finalProf?.profile.totalXp).toBe(440)
      expect(finalProf?.profile.overallLevel).toBeGreaterThan(1)
    }
  })

  it('11 & 12: handles optional completion feedback and optional Defer/Reject structured or legacy reasons cleanly', async () => {
    for (const backend of await createIsolatedBackends()) {
      // Completion WITHOUT feedback
      const acc1 = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_nofeed_1',
        nowIso: '2026-12-12T09:00:00.000Z',
      })
      const st1 = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: acc1.quest.id,
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:05:00.000Z',
      })
      const doneNoFeed = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: st1.quest.id,
        verifiedCriterionIds: st1.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:10:00.000Z',
      })
      expect(doneNoFeed.quest.actualMinutes).toBeUndefined()
      expect(doneNoFeed.quest.effortFeedback).toBeUndefined()

      // Completion WITH optional feedback + reject invalid actualMinutes
      const acc2 = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_feed_2',
        nowIso: '2026-12-12T09:15:00.000Z',
      })
      const st2 = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: acc2.quest.id,
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:20:00.000Z',
      })
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: st2.quest.id,
          verifiedCriterionIds: st2.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          actualMinutes: 0,
        })
      ).rejects.toThrow(QuestValidationError)

      const doneWithFeed = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: st2.quest.id,
        verifiedCriterionIds: st2.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
        actualMinutes: 55,
        effortFeedback: 'too_hard',
        nowIso: '2026-12-12T09:25:00.000Z',
      })
      expect(doneWithFeed.quest.actualMinutes).toBe(55)
      expect(doneWithFeed.quest.effortFeedback).toBe('too_hard')

      // Defer with structured reason, Reject without reason -> 0 XP change
      const xpBeforeDefer = doneWithFeed.rpgProfile.totalXp
      const defProp = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_reason_defer'),
        expectedGeneration: 1,
      })
      const deferred = await deferQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_reason_defer',
        expectedGeneration: 1,
        expectedUpdatedAt: defProp.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: defProp.envelopeUpdatedAt,
        reasonCode: 'not_enough_time',
      })
      expect(deferred.proposal.transitionHistory.at(-1)?.reasonCode).toBe('not_enough_time')

      const rejProp = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_reason_reject'),
        expectedGeneration: 1,
        nowIso: '2026-12-13T09:30:00.000Z',
      })
      const rejected = await rejectQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_reason_reject',
        expectedGeneration: 1,
        expectedUpdatedAt: rejProp.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: rejProp.envelopeUpdatedAt,
      })
      expect(rejected.proposal.transitionHistory.at(-1)?.reasonCode).toBe('USER_REJECTED')
      const profileAfter = await getRpgProfileWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(profileAfter?.profile.totalXp).toBe(xpBeforeDefer)
    }
  })

  it('13-16 & 20: enforces CAS, Vault Lock/Generation Guard, atomic failure rollback, and Ledger/Profile rebuild recovery across InMemory/IDB', async () => {
    const parityStates: string[] = []

    for (const backend of await createIsolatedBackends()) {
      // Seed Q1 + Q2 in_progress
      const acc1 = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_cas_q1',
        nowIso: '2026-12-12T10:00:00.000Z',
      })
      const acc2 = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_cas_q2',
        nowIso: '2026-12-12T10:01:00.000Z',
      })
      const st1 = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: acc1.quest.id,
        expectedGeneration: 1,
        nowIso: '2026-12-12T10:02:00.000Z',
      })
      const st2 = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: acc2.quest.id,
        expectedGeneration: 1,
        nowIso: '2026-12-12T10:03:00.000Z',
      })

      // 14a. Mid-WebCrypto Vault Lock -> SESSION_INVALIDATED, zero writes
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: st1.quest.id,
          verifiedCriterionIds: st1.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          assertSessionActiveBeforeCommit: () => false,
        })
      ).rejects.toMatchObject({ name: 'QuestExecutionConflictError', code: 'SESSION_INVALIDATED' })
      expect((await listXpLedgerWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).entries).toHaveLength(0)

      // 15a. Batch failure before commit -> Quest stays in_progress, 0 XPEntry, 0 RPGProfile
      const abortWrap = new ExecutionFaultWrapper(backend.repository, {
        beforeCommitBatch: () => {
          throw new Error('Simulated IDB commit failure')
        },
      })
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: abortWrap,
          questId: st1.quest.id,
          verifiedCriterionIds: st1.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
        })
      ).rejects.toThrow('Simulated IDB commit failure')
      expect((await getRpgProfileWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository }))).toBeNull()

      // 15b. Lost response after commit -> retry recognizes commit cleanly
      const lostWrap = new ExecutionFaultWrapper(backend.repository, {
        afterCommitBatch: () => {
          throw new Error('Lost response after complete')
        },
      })
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: lostWrap,
          questId: st1.quest.id,
          verifiedCriterionIds: st1.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          expectedUpdatedAt: st1.quest.updatedAt,
          expectedEnvelopeUpdatedAt: st1.envelopeUpdatedAt,
          nowIso: '2026-12-12T10:05:00.000Z',
        })
      ).rejects.toThrow('Lost response after complete')

      const recovered1 = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: st1.quest.id,
        verifiedCriterionIds: st1.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
        expectedUpdatedAt: st1.quest.updatedAt,
        expectedEnvelopeUpdatedAt: st1.envelopeUpdatedAt,
      })
      expect(recovered1.alreadyCompleted).toBe(true)

      // 13. Complete Q2 with stale RPGProfile snapshot? Force CAS check on Start/Complete using stale Quest version!
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: st2.quest.id,
          verifiedCriterionIds: st2.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          expectedUpdatedAt: acc2.quest.updatedAt, // stale pre-Start version!
          expectedEnvelopeUpdatedAt: acc2.questEnvelopeUpdatedAt,
        })
      ).rejects.toMatchObject({ name: 'MutationConflictError', code: 'ENVELOPE_CONFLICT' })

      // 16. Delete RPGProfile -> Ledger exists yet Profile missing -> inspect detects PROFILE_MISSING; Complete replay or rebuild repairs without duplicating XP
      await backend.repository.deleteRecord(RPG_PROFILE_RECORD_ID, { expectedGeneration: 1 })
      const missingInspect = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(missingInspect.status).toBe('PROFILE_MISSING')

      const rebuilt = await rebuildRpgProfileFromLedger({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        expectedGeneration: 1,
        nowIso: '2026-12-12T10:10:00.000Z',
      })
      expect(rebuilt.profile.totalXp).toBe(recovered1.xpEntry.deltaXp)

      const consistentInspect = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(consistentInspect.status).toBe('CONSISTENT')
      expect(
        (await listXpLedgerWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).entries
      ).toHaveLength(1)

      // 14b. Generation Guard across passphrase change
      await changeVaultPassphrase(backend.repository, PASS_1, PASS_2)
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: st2.quest.id,
          verifiedCriterionIds: st2.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
        })
      ).rejects.toMatchObject({ name: 'MutationConflictError', code: 'GENERATION_MISMATCH' })

      parityStates.push(
        `${missingInspect.status}:${consistentInspect.status}:${rebuilt.profile.totalXp}`
      )
    }

    expect(parityStates[0]).toBe(parityStates[1])
  })

  it('17-19 & 21-22: preserves Legacy Vault + TaskItem + Finance/Journal isolation, round-trips Backup/Restore, and blocks forged XP/Profile entries', async () => {
    for (const backend of await createIsolatedBackends()) {
      // Seed Legacy Vault data WITHOUT any RPG modules first -> EMPTY_CONSISTENT
      const legacyTask = await createTask({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Task cũ không liên quan Quest' },
        expectedGeneration: 1,
      })
      const weekId = getFinanceWeekId('2026-12-12')
      await initializeFinanceWallet({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        livingOpeningBalance: 500_000,
        effectiveDate: weekId,
      })
      await createJournalEntry({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Nhật ký bảo mật', content: 'Nội dung riêng tư tuyệt đối.' },
        expectedGeneration: 1,
      })

      const emptyRpgCheck = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(emptyRpgCheck.status).toBe('EMPTY_CONSISTENT')

      // Legacy Vault backup & restore before RPG exists -> 100% compatible
      const legacyBackup = await exportEncryptedBackup({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        backupPassword: BACKUP_PASS,
      })
      const prepLegacy = await prepareBackupRestoreFromText(legacyBackup.jsonString, BACKUP_PASS)
      await executePreparedRestore({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        preparedBackup: prepLegacy,
      })

      // Now stage, accept, start, complete a Quest in gen 2 -> adjust stage helper for gen 2
      const staged = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_full_cycle'),
        expectedGeneration: 2,
        nowIso: '2026-12-12T11:00:00.000Z',
      })
      const accepted = await acceptQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: staged.proposal.proposalId,
        expectedGeneration: 2,
        expectedUpdatedAt: staged.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
        nowIso: '2026-12-12T11:01:00.000Z',
      })

      // 22. AI actor forbidden on Start & Complete
      await expect(
        startQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: accepted.quest.id,
          expectedGeneration: 2,
          actor: 'ai' as unknown as 'user',
        })
      ).rejects.toThrow(QuestLifecycleError)

      const started = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: accepted.quest.id,
        expectedGeneration: 2,
        expectedUpdatedAt: accepted.quest.updatedAt,
        expectedEnvelopeUpdatedAt: accepted.questEnvelopeUpdatedAt,
        nowIso: '2026-12-12T11:02:00.000Z',
      })

      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: started.quest.id,
          verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 2,
          actor: 'ai' as unknown as 'user',
        })
      ).rejects.toThrow(QuestLifecycleError)

      const completed = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: started.quest.id,
        verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 2,
        expectedUpdatedAt: started.quest.updatedAt,
        expectedEnvelopeUpdatedAt: started.envelopeUpdatedAt,
        actualMinutes: 40,
        effortFeedback: 'about_right',
        dateKey: '2026-12-12',
        nowIso: '2026-12-12T11:30:00.000Z',
      })

      // 21. Legacy TaskItem & Quest TaskItem still strictly obey 7-field TaskItem contract
      const toggledLegacy = await updateTask({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        id: legacyTask.task.id,
        completed: true,
        expectedGeneration: 2,
      })
      validateTaskItem(toggledLegacy.task)
      expect(Object.keys(toggledLegacy.task)).not.toContain('xpReward')

      // 17. Backup & Restore with rpg_profile + xp_ledger + completed Quest -> gen 3 intact
      const fullBackup = await exportEncryptedBackup({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        backupPassword: BACKUP_PASS,
      })
      const prepFull = await prepareBackupRestoreFromText(fullBackup.jsonString, BACKUP_PASS)
      const metaGen3 = await executePreparedRestore({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        preparedBackup: prepFull,
      })
      expect(metaGen3.activeGeneration).toBe(3)

      const consistencyGen3 = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(consistencyGen3.status).toBe('CONSISTENT')
      expect(consistencyGen3.storedProfile?.totalXp).toBe(completed.rpgProfile.totalXp)
      expect(consistencyGen3.entries).toHaveLength(1)

      // 22. Finance and Journal untouched
      expect((await listFinanceRecords({ vaultKey: backend.vaultKey, repository: backend.repository })).length).toBeGreaterThan(0)
      expect(await listJournalEntries({ vaultKey: backend.vaultKey, repository: backend.repository })).toHaveLength(1)
      expect((await listTasksWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).tasks).toHaveLength(2)
      expect(deriveTaskIdFromProposalId(staged.proposal.proposalId)).toBe(accepted.task.id)

      // 19. Forged / malformed XP entry & RPG profile rejected strictly by validators
      const forgedEntry: XPEntry = {
        ...completed.xpEntry,
        deltaXp: 999,
      }
      expect(() =>
        validateRecordPayloadByModule('xp_ledger', forgedEntry.entryId, forgedEntry)
      ).toThrow(QuestValidationError)

      const forgedKeyEntry: XPEntry = {
        ...completed.xpEntry,
        idempotencyKey: 'xp_award:other_quest',
      }
      expect(() =>
        validateRecordPayloadByModule('xp_ledger', forgedKeyEntry.entryId, forgedKeyEntry)
      ).toThrow(QuestValidationError)

      const forgedProfile: PersistedRPGProfile = {
        ...completed.rpgProfile,
        overallLevel: 99,
      }
      expect(() =>
        validateRecordPayloadByModule('rpg_profile', RPG_PROFILE_RECORD_ID, forgedProfile)
      ).toThrow(QuestValidationError)

      // 5b. Criteria tampering detection on Quest record
      const tamperedQuest: Quest = {
        ...started.quest,
        acceptanceCriteria: [
          { id: 'crit_1', text: 'Tiêu chí bị sửa trái phép sau accept', completed: false },
          started.quest.acceptanceCriteria[1],
        ],
      }
      expect(() =>
        validateRecordPayloadByModule('quests', tamperedQuest.id, tamperedQuest)
      ).toThrow(QuestValidationError)
      expect(computeCriteriaIntegrityHash({
        title: started.quest.title,
        difficulty: started.quest.difficulty,
        estMinutes: started.quest.estMinutes,
        acceptanceCriteria: started.quest.acceptanceCriteria,
      })).toBe(started.quest.criteriaHash)
      expect(deriveXpEntryIdFromQuestId(started.quest.id)).toBe(completed.xpEntry.entryId)
    }
  })

  it('[AI-4.4A.2] Section 2: handles Promise.all concurrent completion of TWO different Quests without losing XP or duplicating entries on InMemory & IDB', async () => {
    const paritySummaries: string[] = []

    for (const backend of await createIsolatedBackends()) {
      const accStudy = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_conc_diff_1',
        overrides: {
          title: 'Nghiên cứu thuật toán cây phân đoạn Segment Tree',
          category: 'study',
          difficulty: 'normal',
          estMinutes: 45,
        },
        nowIso: '2026-12-12T12:00:00.000Z',
      })
      const accTft = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_conc_diff_2',
        overrides: {
          title: 'Thực hành scout và quản lý kinh tế vòng 3-2 đến 4-2',
          category: 'tft',
          difficulty: 'hard',
          estMinutes: 60,
          source: { agentKey: 'tft_agent', origin: 'ai_generated', idempotencyKey: 'idem_conc_tft' },
        },
        nowIso: '2026-12-12T12:01:00.000Z',
      })

      const [stStudy, stTft] = await Promise.all([
        startQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: accStudy.quest.id,
          expectedGeneration: 1,
          nowIso: '2026-12-12T12:02:00.000Z',
        }),
        startQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: accTft.quest.id,
          expectedGeneration: 1,
          nowIso: '2026-12-12T12:03:00.000Z',
        }),
      ])

      // Concurrent Promise.all on two DIFFERENT Quests sharing singleton rpg_profile_v1
      const [doneStudy, doneTft] = await Promise.all([
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: stStudy.quest.id,
          verifiedCriterionIds: stStudy.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          expectedUpdatedAt: stStudy.quest.updatedAt,
          expectedEnvelopeUpdatedAt: stStudy.envelopeUpdatedAt,
          dateKey: '2026-12-12',
          nowIso: '2026-12-12T12:10:00.000Z',
        }),
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: stTft.quest.id,
          verifiedCriterionIds: stTft.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          expectedUpdatedAt: stTft.quest.updatedAt,
          expectedEnvelopeUpdatedAt: stTft.envelopeUpdatedAt,
          dateKey: '2026-12-12',
          nowIso: '2026-12-12T12:11:00.000Z',
        }),
      ])

      expect(doneStudy.alreadyCompleted).toBe(false)
      expect(doneTft.alreadyCompleted).toBe(false)

      const ledgerAfter = await listXpLedgerWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(ledgerAfter.entries).toHaveLength(2)

      const profileAfter = await getRpgProfileWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      const expectedStudyXp = doneStudy.xpEntry.deltaXp
      const expectedTftXp = doneTft.xpEntry.deltaXp
      const expectedTotal = expectedStudyXp + expectedTftXp
      expect(expectedStudyXp).toBeGreaterThan(0)
      expect(expectedTftXp).toBeGreaterThan(0)
      expect(profileAfter?.profile.ledgerEntryCount).toBe(2)
      expect(profileAfter?.profile.completedQuestCount).toBe(2)
      expect(profileAfter?.profile.skills.study.totalXp).toBe(expectedStudyXp)
      expect(profileAfter?.profile.skills.tft.totalXp).toBe(expectedTftXp)
      expect(profileAfter?.profile.totalXp).toBe(expectedTotal)

      const consistency = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(consistency.status).toBe('CONSISTENT')

      // Retrying either Quest must not double-award XP
      const [retryStudy, retryTft] = await Promise.all([
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: stStudy.quest.id,
          verifiedCriterionIds: stStudy.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
        }),
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: stTft.quest.id,
          verifiedCriterionIds: stTft.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
        }),
      ])
      expect(retryStudy.alreadyCompleted).toBe(true)
      expect(retryTft.alreadyCompleted).toBe(true)
      expect(
        (await listXpLedgerWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).entries
      ).toHaveLength(2)

      paritySummaries.push(
        `${expectedStudyXp}:${expectedTftXp}:${profileAfter?.profile.totalXp}:${consistency.status}`
      )
    }

    expect(paritySummaries[0]).toBe(paritySummaries[1])
  })

  it('[AI-4.4A.2] Section 1 & 3: closes all 7 recovery & security test gaps (orphan Quest, invalid Ledger, stale Profile auto-rebuild, safe achievements/rewards, Finance/Journal injection)', async () => {
    for (const backend of await createIsolatedBackends()) {
      // Seed Q1 completed cleanly
      const acc1 = await stageAndAcceptQuest({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_gap_1',
        nowIso: '2026-12-12T13:00:00.000Z',
      })
      const st1 = await startQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: acc1.quest.id,
        expectedGeneration: 1,
        nowIso: '2026-12-12T13:05:00.000Z',
      })
      const done1 = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: st1.quest.id,
        verifiedCriterionIds: st1.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
        dateKey: '2026-12-12',
        nowIso: '2026-12-12T13:10:00.000Z',
      })

      // 6 & 7: Direct Finance payload in xp_ledger validator & Journal payload in rpg_profile validator MUST throw
      expect(() =>
        validateRecordPayloadByModule('xp_ledger', done1.xpEntry.entryId, {
          ...done1.xpEntry,
          finance: { livingOpeningBalance: 500_000 },
        })
      ).toThrow(QuestValidationError)
      expect(() =>
        validateRecordPayloadByModule('xp_ledger', done1.xpEntry.entryId, {
          ...done1.xpEntry,
          note: 'Rút tiền finance wallet transfer',
        })
      ).toThrow(QuestValidationError)
      expect(() =>
        validateRecordPayloadByModule('rpg_profile', RPG_PROFILE_RECORD_ID, {
          ...done1.rpgProfile,
          journalEntry: { content: 'Nhật ký bí mật' },
        })
      ).toThrow(QuestValidationError)

      // 3 & 4: PROFILE_STALE_OR_MISMATCHED -> auto-rebuild inside completeQuestRecord replay & clean bogus unearned available items while preserving valid redeemed ones
      const staleProfile = buildPersistedRpgProfile({
        entries: [],
        completedQuests: [],
        previousProfile: null,
        nowIso: '2026-12-12T13:00:00.000Z',
      })
      await backend.repository.updateEncryptedRecord(backend.vaultKey, {
        id: RPG_PROFILE_RECORD_ID,
        module: 'rpg_profile',
        schemaVersion: 1,
        data: staleProfile,
        expectedGeneration: 1,
        expectedEnvelopeUpdatedAt: done1.rpgProfileEnvelopeUpdatedAt,
      })

      const staleInspect = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(staleInspect.status).toBe('PROFILE_STALE_OR_MISMATCHED')

      // 4. Auto-rebuild directly inside completeQuestRecord replay (no second XPEntry created!)
      const autoRebuiltReplay = await completeQuestRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        questId: st1.quest.id,
        verifiedCriterionIds: st1.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
      })
      expect(autoRebuiltReplay.alreadyCompleted).toBe(true)
      expect(autoRebuiltReplay.profileRebuilt).toBe(true)
      expect(autoRebuiltReplay.rpgProfile.totalXp).toBe(done1.xpEntry.deltaXp)
      expect(
        autoRebuiltReplay.rpgProfile.achievements.some((a) => a.achievementId === 'ach_first_quest')
      ).toBe(true)
      expect(
        (await listXpLedgerWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).entries
      ).toHaveLength(1)

      // Preserve valid redeemed reward when rebuilding stale profile, while rejecting unverified redeemed reward
      const validWithExtraBogusAvailable: PersistedRPGProfile = {
        ...autoRebuiltReplay.rpgProfile,
        achievements: [
          ...autoRebuiltReplay.rpgProfile.achievements,
          {
            schemaVersion: 1,
            achievementId: 'ach_epic_conqueror',
            title: 'Chinh phục thử thách lớn',
            description: 'Giả mạo thành tích Epic dù chưa làm Epic Quest.',
            domain: 'overall',
            unlockedAt: '2026-12-12T13:10:00.000Z',
            verifiedMetrics: { epicCompleted: 1 },
          },
        ],
        rewardUnlocks: autoRebuiltReplay.rpgProfile.rewardUnlocks.map((r) => ({
          ...r,
          status: 'redeemed' as const,
          redeemedAt: '2026-12-12T13:12:00.000Z',
        })),
      }
      await backend.repository.updateEncryptedRecord(backend.vaultKey, {
        id: RPG_PROFILE_RECORD_ID,
        module: 'rpg_profile',
        schemaVersion: 1,
        data: validWithExtraBogusAvailable,
        expectedGeneration: 1,
        expectedEnvelopeUpdatedAt: autoRebuiltReplay.rpgProfileEnvelopeUpdatedAt,
      })
      const cleanedInspect = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(cleanedInspect.status).toBe('PROFILE_STALE_OR_MISMATCHED')
      const cleanedRebuilt = await rebuildRpgProfileFromLedger({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        expectedGeneration: 1,
      })
      // Bogus unearned achievement stripped; valid redeemed reward preserved
      expect(
        cleanedRebuilt.profile.achievements.some((a) => a.achievementId === 'ach_epic_conqueror')
      ).toBe(false)
      expect(
        cleanedRebuilt.profile.rewardUnlocks.every((r) => r.status === 'redeemed')
      ).toBe(true)

      // Unverified already-redeemed bogus reward triggers INVALID_LEDGER_DATA and blocks auto-rebuild
      const unverifiedRedeemedProfile: PersistedRPGProfile = {
        ...cleanedRebuilt.profile,
        rewardUnlocks: [
          ...cleanedRebuilt.profile.rewardUnlocks,
          {
            schemaVersion: 1,
            ticketId: 'rwd_lvl_9',
            triggerType: 'level_up',
            triggerRef: '9',
            title: 'Phần thưởng cấp 9 không có bằng chứng Ledger',
            unlockedAt: '2026-12-12T13:12:00.000Z',
            status: 'redeemed',
            redeemedAt: '2026-12-12T13:13:00.000Z',
          },
        ],
      }
      await backend.repository.updateEncryptedRecord(backend.vaultKey, {
        id: RPG_PROFILE_RECORD_ID,
        module: 'rpg_profile',
        schemaVersion: 1,
        data: unverifiedRedeemedProfile,
        expectedGeneration: 1,
        expectedEnvelopeUpdatedAt: cleanedRebuilt.envelopeUpdatedAt,
      })
      const unverifiedInspect = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(unverifiedInspect.status).toBe('INVALID_LEDGER_DATA')
      await expect(
        rebuildRpgProfileFromLedger({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          expectedGeneration: 1,
        })
      ).rejects.toMatchObject({ code: 'RPG_LEDGER_PROFILE_MISMATCH' })

      // Restore clean profile before testing ORPHAN_COMPLETED_QUEST & MISSING_XP_ENTRY
      await backend.repository.deleteRecord(RPG_PROFILE_RECORD_ID, { expectedGeneration: 1 })
      await rebuildRpgProfileFromLedger({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        expectedGeneration: 1,
      })

      // Test INVALID_LEDGER_DATA when an XPEntry mismatches Quest criteriaHash
      const forgedCriteriaEntry: XPEntry = {
        ...done1.xpEntry,
        criteriaHash: 'f'.repeat(64),
      }
      await backend.repository.updateEncryptedRecord(backend.vaultKey, {
        id: done1.xpEntry.entryId,
        module: 'xp_ledger',
        schemaVersion: 1,
        data: forgedCriteriaEntry,
        expectedGeneration: 1,
      })
      const invalidLedgerInspect = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(invalidLedgerInspect.status).toBe('INVALID_LEDGER_DATA')
      await expect(
        rebuildRpgProfileFromLedger({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          expectedGeneration: 1,
        })
      ).rejects.toBeInstanceOf(QuestExecutionConflictError)

      // 1 & 2: ORPHAN_COMPLETED_QUEST & MISSING_XP_ENTRY (Quest completed without XPEntry)
      await backend.repository.deleteRecord(done1.xpEntry.entryId, { expectedGeneration: 1 })
      const profileBeforeOrphan = (
        await getRpgProfileWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })
      )!.profile

      const orphanInspect = await inspectRpgConsistency({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(orphanInspect.status).toBe('ORPHAN_COMPLETED_QUEST')
      expect(orphanInspect.orphanCompletedQuestIds).toEqual([done1.quest.id])

      // rebuildRpgProfileFromLedger MUST refuse to overwrite RPG Profile when ORPHAN_COMPLETED_QUEST exists
      await expect(
        rebuildRpgProfileFromLedger({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          expectedGeneration: 1,
        })
      ).rejects.toMatchObject({
        name: 'QuestExecutionConflictError',
        code: 'MISSING_XP_ENTRY',
      })
      const profileAfterRefusedRebuild = (
        await getRpgProfileWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })
      )!.profile
      expect(profileAfterRefusedRebuild.totalXp).toBe(profileBeforeOrphan.totalXp)

      // 2. completeQuestRecord on completed Quest missing XPEntry -> MISSING_XP_ENTRY (never mints duplicate XP!)
      await expect(
        completeQuestRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          questId: done1.quest.id,
          verifiedCriterionIds: done1.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
        })
      ).rejects.toMatchObject({
        name: 'QuestExecutionConflictError',
        code: 'MISSING_XP_ENTRY',
      })
      expect(
        (await listXpLedgerWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).entries
      ).toHaveLength(0)
    }
  })
})

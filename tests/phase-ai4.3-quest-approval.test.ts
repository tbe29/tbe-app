import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import {
  acceptQuestProposal,
  deriveQuestIdFromProposalId,
  deriveTaskIdFromProposalId,
  normalizeQuestDeadlineToTaskDueDate,
  QuestLifecycleError,
  QuestValidationError,
  sha256HexAsync,
  type QuestProposal,
} from '../src/domain/quest'
import { createGoal, listGoals } from '../src/features/goalService'
import { createHabit, listHabits } from '../src/features/habitService'
import { createJournalEntry, listJournalEntries } from '../src/features/journal/journalService'
import {
  acceptQuestProposalRecord,
  editAndAcceptQuestProposalRecord,
  inspectQuestApprovalState,
  listAcceptedQuestsWithEnvelopeMeta,
} from '../src/features/quest/questApprovalService'
import {
  deferQuestProposalRecord,
  editStagedQuestProposal,
  listQuestProposalsWithEnvelopeMeta,
  rejectQuestProposalRecord,
  reopenDeferredQuestProposalRecord,
  stageQuestProposal,
} from '../src/features/quest/questProposalService'
import {
  createTask,
  deleteTask,
  listTasksWithEnvelopeMeta,
  TASK_SCHEMA_VERSION,
  updateTask,
} from '../src/features/taskService'
import {
  executePreparedRestore,
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
} from '../src/services/backup/backupService'
import {
  createVaultCanary,
  type EncryptedRecordEnvelope,
} from '../src/services/encryption/cryptoService'
import { changeVaultPassphrase } from '../src/services/encryption/vaultPassphraseService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import {
  EncryptedRepository,
  type EncryptedMutationBatchParams,
} from '../src/services/storage/encryptedRepository'
import type { VaultRepository } from '../src/services/storage/vaultRepository'
import { validateTaskItem } from '../src/services/validation/validators'
import { InMemoryVaultRepository } from '../src/testFixtures/inMemoryRepository'
import type { ModuleKey, TaskItem, VaultMetadata } from '../src/types/models'

const PASS_1 = 'Ai43#StrongPass1!'
const PASS_2 = 'Ai43#RotatedPass2!'
const BACKUP_PASS = 'Ai43#BackupSecret3!'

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

  const dbName = `mylife_ai43_${Math.random().toString(36).slice(2)}`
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
    title: 'Ôn tập chủ động 45 phút chủ đề Hệ điều hành',
    description: 'Hoàn thành ghi chú tóm tắt deadlock và làm 5 câu trắc nghiệm tự kiểm tra.',
    category: 'study',
    difficulty: 'normal',
    estMinutes: 45,
    suggestedDeadline: '2099-12-30',
    acceptanceCriteria: [
      'Hoàn thành tóm tắt ít nhất 3 mục cốt lõi',
      'Đạt tối thiểu 4/5 câu tự kiểm tra',
    ],
    reason: 'Phù hợp mục tiêu Study tuần hiện tại.',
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

class FaultInjectedVaultRepository implements VaultRepository {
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
    if (this.hooks.beforeCommitBatch) {
      await this.hooks.beforeCommitBatch(params)
    }
    const meta = await this.inner.commitEncryptedMutationBatch(params)
    if (this.hooks.afterCommitBatch) {
      await this.hooks.afterCommitBatch(params, meta)
    }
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

describe('Phase AI-4.3: Quest Approval & Task Integration', () => {
  it('1-2 & 17-18: validates full 64-hex SHA-256 IDs, deadline timestamp normalization, user Accept & Edit+Accept without touching XP', async () => {
    const qId = deriveQuestIdFromProposalId('qpr_hash_check')
    const tId = deriveTaskIdFromProposalId('qpr_hash_check')
    const expectedQHex = await sha256HexAsync('mylife:quest:v1:qpr_hash_check')
    const expectedTHex = await sha256HexAsync('mylife:task:v1:qpr_hash_check')
    expect(qId).toBe(`qst_${expectedQHex}`)
    expect(qId.length).toBe(68)
    expect(tId).toBe(`tsk_q_${expectedTHex}`)
    expect(tId.length).toBe(70)
    expect(normalizeQuestDeadlineToTaskDueDate('2026-12-25T19:45:00.000Z')).toBe('2026-12-25')
    expect(normalizeQuestDeadlineToTaskDueDate('2026-12-26')).toBe('2026-12-26')

    const backends = await createIsolatedBackends()
    for (const backend of backends) {
      // 1. Standard Accept with ISO timestamp deadline
      const staged1 = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_accept_1', {
          suggestedDeadline: '2026-12-28T16:00:00.000Z',
        }),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:00:00.000Z',
      })

      const accepted1 = await acceptQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: staged1.proposal.proposalId,
        expectedGeneration: 1,
        expectedUpdatedAt: staged1.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: staged1.envelopeUpdatedAt,
        nowIso: '2026-12-12T09:05:00.000Z',
      })

      expect(accepted1.alreadyAccepted).toBe(false)
      expect(accepted1.proposal.status).toBe('accepted')
      expect(accepted1.quest.id).toBe(deriveQuestIdFromProposalId('qpr_accept_1'))
      expect(accepted1.quest.sourceProposalId).toBe('qpr_accept_1')
      expect(accepted1.quest.linkedTaskId).toBe(deriveTaskIdFromProposalId('qpr_accept_1'))
      expect(accepted1.quest.criteriaHash).toHaveLength(64)
      expect(accepted1.task.id).toBe(accepted1.quest.linkedTaskId)
      expect(accepted1.task.dueDate).toBe('2026-12-28')
      expect(accepted1.task.completed).toBe(false)
      expect(Object.keys(accepted1.task).sort()).toEqual([
        'completed',
        'createdAt',
        'dueDate',
        'id',
        'notes',
        'title',
        'updatedAt',
      ])
      validateTaskItem(accepted1.task)

      // Zero XP persistence or extraneous modules written at Accept time
      const snapshotAfterAccept = await backend.repository.getConsistentBackupSnapshot()
      expect(
        snapshotAfterAccept.envelopes.filter(
          (env) => env.module !== 'quests' && env.module !== 'tasks'
        )
      ).toHaveLength(0)

      // 2. Reject & Defer never create Tasks; deferred cannot be directly accepted
      const stagedRej = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_rej_1'),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:10:00.000Z',
      })
      await rejectQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_rej_1',
        expectedGeneration: 1,
        expectedUpdatedAt: stagedRej.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: stagedRej.envelopeUpdatedAt,
      })

      const stagedDef = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_def_1'),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:15:00.000Z',
      })
      const deferred = await deferQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_def_1',
        expectedGeneration: 1,
        expectedUpdatedAt: stagedDef.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: stagedDef.envelopeUpdatedAt,
      })
      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_def_1',
          expectedGeneration: 1,
          expectedUpdatedAt: deferred.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: deferred.envelopeUpdatedAt,
        })
      ).rejects.toThrow(QuestLifecycleError)

      const reopened = await reopenDeferredQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_def_1',
        expectedGeneration: 1,
        expectedUpdatedAt: deferred.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: deferred.envelopeUpdatedAt,
      })

      // 3. Edit + Accept in single atomic transaction
      const editAccepted = await editAndAcceptQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_def_1',
        expectedGeneration: 1,
        expectedUpdatedAt: reopened.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: reopened.envelopeUpdatedAt,
        patch: {
          title: 'Chiến thuật TFT: Đánh giá 3 vòng xoay cấp 8 thực tế',
          difficulty: 'hard',
          estMinutes: 60,
          suggestedDeadline: '2026-12-29',
        },
      })
      expect(editAccepted.proposal.transitionHistory.slice(-2).map((t) => t.to)).toEqual([
        'edited',
        'accepted',
      ])
      expect(editAccepted.quest.reward.xpReward).toBeGreaterThan(accepted1.quest.reward.xpReward)
      expect(editAccepted.task.title).toBe('Chiến thuật TFT: Đánh giá 3 vòng xoay cấp 8 thực tế')
      expect(editAccepted.task.dueDate).toBe('2026-12-29')

      const allTasks = await listTasksWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(allTasks.tasks).toHaveLength(2)
      const allQuests = await listAcceptedQuestsWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(allQuests.quests).toHaveLength(2)
    }
  })

  it('3 & 4 (Test 2-3): prevents duplicate Quest/Task under sequential Duplicate Accept and Promise.all Concurrent Accept', async () => {
    const backends = await createIsolatedBackends()
    for (const backend of backends) {
      const staged = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_race_1'),
        expectedGeneration: 1,
        nowIso: '2026-12-12T10:00:00.000Z',
      })

      // Concurrent Promise.all using exact same snapshot
      const [resA, resB] = await Promise.all([
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_race_1',
          expectedGeneration: 1,
          expectedUpdatedAt: staged.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
          nowIso: '2026-12-12T10:01:00.000Z',
        }),
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_race_1',
          expectedGeneration: 1,
          expectedUpdatedAt: staged.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
          nowIso: '2026-12-12T10:01:01.000Z',
        }),
      ])

      const newlyAcceptedCount = [resA, resB].filter((r) => !r.alreadyAccepted).length
      const replayCount = [resA, resB].filter((r) => r.alreadyAccepted).length
      expect(newlyAcceptedCount).toBe(1)
      expect(replayCount).toBe(1)
      expect(resA.task.id).toBe(resB.task.id)
      expect(resA.quest.id).toBe(resB.quest.id)

      // Sequential replay using even old snapshot returns idempotent alreadyAccepted: true
      const seqReplay = await acceptQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_race_1',
        expectedGeneration: 1,
        expectedUpdatedAt: staged.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
      })
      expect(seqReplay.alreadyAccepted).toBe(true)

      // Different editPatch during replay must fail with ALREADY_ACCEPTED_DIFFERENT_EDIT
      await expect(
        editAndAcceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_race_1',
          expectedGeneration: 1,
          patch: { title: 'Thay đổi tiêu đề sau khi đã accepted hoàn toàn' },
        })
      ).rejects.toMatchObject({
        name: 'QuestApprovalConflictError',
        code: 'ALREADY_ACCEPTED_DIFFERENT_EDIT',
      })

      const tasks = await listTasksWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(tasks.tasks).toHaveLength(1)
    }
  })

  it('4 & 12 (C5-C6): detects colliding Task ID with mismatched metadata without overwriting or deleting existing record', async () => {
    const backends = await createIsolatedBackends()
    for (const backend of backends) {
      const staged = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_collide_1'),
        expectedGeneration: 1,
      })

      const derivedTaskId = deriveTaskIdFromProposalId('qpr_collide_1')
      const legacyTask: TaskItem = {
        id: derivedTaskId,
        title: 'Task cũ trùng ID nhưng không phải từ Quest',
        completed: false,
        createdAt: '2026-12-01T08:00:00.000Z',
        updatedAt: '2026-12-01T08:00:00.000Z',
      }
      await backend.repository.createEncryptedRecord<TaskItem>(backend.vaultKey, {
        id: derivedTaskId,
        module: 'tasks',
        schemaVersion: TASK_SCHEMA_VERSION,
        data: legacyTask,
        expectedGeneration: 1,
      })

      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_collide_1',
          expectedGeneration: 1,
          expectedUpdatedAt: staged.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
        })
      ).rejects.toMatchObject({
        name: 'QuestApprovalConflictError',
        code: 'LINKED_RECORD_CONFLICT',
      })

      const inspected = await inspectQuestApprovalState({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_collide_1',
      })
      expect(inspected.status).toBe('LINKED_RECORD_CONFLICT')
      expect(inspected.recoveryCode).toBe('LINKED_RECORD_CONFLICT')

      // Legacy colliding Task MUST be preserved intact and Proposal still pending_approval
      const storedTask = await backend.repository.getDecryptedRecordById<TaskItem>(
        backend.vaultKey,
        derivedTaskId
      )
      expect(storedTask?.data.title).toBe('Task cũ trùng ID nhưng không phải từ Quest')
      const storedProposal = await backend.repository.getDecryptedRecordById<QuestProposal>(
        backend.vaultKey,
        'qpr_collide_1'
      )
      expect(storedProposal?.data.status).toBe('pending_approval')
    }
  })

  it('5, 6, 7 & 8 (C1-C4): enforces CAS, Generation Guard, mid-WebCrypto Vault Lock, and atomic mid-batch abort', async () => {
    const backends = await createIsolatedBackends()
    for (const backend of backends) {
      // A. Proposal edited/rejected concurrently -> CAS ENVELOPE_CONFLICT
      const sCas = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_cas_1'),
        expectedGeneration: 1,
        nowIso: '2026-12-12T10:00:00.000Z',
      })
      await editStagedQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_cas_1',
        expectedGeneration: 1,
        expectedUpdatedAt: sCas.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: sCas.envelopeUpdatedAt,
        patch: { title: 'Tab B đã sửa tiêu đề Proposal trước khi Tab A accept' },
      })

      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_cas_1',
          expectedGeneration: 1,
          expectedUpdatedAt: sCas.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: sCas.envelopeUpdatedAt,
        })
      ).rejects.toMatchObject({
        name: 'MutationConflictError',
        code: 'ENVELOPE_CONFLICT',
      })
      expect(
        (await listTasksWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).tasks
      ).toHaveLength(0)

      // B. Vault Lock immediately after WebCrypto and before commit tx (C3)
      const sLock = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_lock_1'),
        expectedGeneration: 1,
        nowIso: '2026-12-12T10:05:00.000Z',
      })
      const metaBeforeLock = await backend.repository.getVaultMetadata()
      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_lock_1',
          expectedGeneration: 1,
          expectedUpdatedAt: sLock.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: sLock.envelopeUpdatedAt,
          assertSessionActiveBeforeCommit: () => false,
        })
      ).rejects.toMatchObject({
        name: 'QuestApprovalConflictError',
        code: 'SESSION_INVALIDATED',
      })
      expect((await backend.repository.getVaultMetadata())?.currentRevision).toBe(
        metaBeforeLock?.currentRevision
      )
      expect(await backend.repository.getEnvelopeById(deriveQuestIdFromProposalId('qpr_lock_1'))).toBeNull()
      expect(await backend.repository.getEnvelopeById(deriveTaskIdFromProposalId('qpr_lock_1'))).toBeNull()

      // C. Fault-injection abort before/during batch commit -> zero partial mutations
      const abortWrapper = new FaultInjectedVaultRepository(backend.repository, {
        beforeCommitBatch: () => {
          throw new Error('Simulated IDB abort during batch commit')
        },
      })
      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: abortWrapper,
          proposalId: 'qpr_lock_1',
          expectedGeneration: 1,
          expectedUpdatedAt: sLock.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: sLock.envelopeUpdatedAt,
        })
      ).rejects.toThrow('Simulated IDB abort during batch commit')
      expect((await backend.repository.getVaultMetadata())?.currentRevision).toBe(
        metaBeforeLock?.currentRevision
      )

      // D. Low-level commitEncryptedMutationBatch atomic rollback on partial create collision
      const envProposalBefore = await backend.repository.getEnvelopeById('qpr_lock_1')
      expect(envProposalBefore).not.toBeNull()
      const decoyTaskId = deriveTaskIdFromProposalId('qpr_lock_1')
      // Insert ONLY Quest first via batch? Wait: test rollback when create #2 collides!
      await backend.repository.createEncryptedRecord(backend.vaultKey, {
        id: 'tsk_collision_guard',
        module: 'tasks',
        data: {
          id: 'tsk_collision_guard',
          title: 'Collision Guard Task',
          completed: false,
          createdAt: '2026-12-12T10:06:00.000Z',
          updatedAt: '2026-12-12T10:06:00.000Z',
        },
        expectedGeneration: 1,
      })
      const badCreateEnvelope: EncryptedRecordEnvelope = {
        ...envProposalBefore!,
        id: 'tsk_collision_guard',
        module: 'tasks',
      }
      const goodQuestEnvelope: EncryptedRecordEnvelope = {
        ...envProposalBefore!,
        id: deriveQuestIdFromProposalId('qpr_lock_1'),
        module: 'quests',
      }
      await expect(
        backend.repository.commitEncryptedMutationBatch({
          expectedGeneration: 1,
          updates: [
            {
              envelope: {
                ...envProposalBefore!,
                updatedAt: '2026-12-12T10:07:00.000Z',
              },
              expectedEnvelopeUpdatedAt: envProposalBefore!.updatedAt,
            },
          ],
          creates: [goodQuestEnvelope, badCreateEnvelope],
        })
      ).rejects.toMatchObject({
        name: 'MutationConflictError',
        code: 'ALREADY_EXISTS',
      })
      // Neither proposal update nor goodQuestEnvelope was written!
      expect(await backend.repository.getEnvelopeById(goodQuestEnvelope.id)).toBeNull()
      expect((await backend.repository.getEnvelopeById('qpr_lock_1'))?.updatedAt).toBe(
        envProposalBefore!.updatedAt
      )
      expect(decoyTaskId).toHaveLength(70)

      // E. Generation mismatch after passphrase change (gen 1 -> gen 2)
      const rotated = await changeVaultPassphrase(
        backend.repository,
        PASS_1,
        PASS_2
      )
      expect(rotated.vaultMeta.activeGeneration).toBe(2)

      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_lock_1',
          expectedGeneration: 1,
          expectedUpdatedAt: sLock.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: sLock.envelopeUpdatedAt,
        })
      ).rejects.toMatchObject({
        name: 'MutationConflictError',
        code: 'GENERATION_MISMATCH',
      })
    }
  })

  it('9, 10, 11 & 19: recovers cleanly on lost response & reload, refuses resurrecting deleted Task or fixing inconsistent backup, and asserts InMemory/IDB parity', async () => {
    const backends = await createIsolatedBackends()
    const paritySummaries: string[] = []

    for (const backend of backends) {
      const staged = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_recover_1'),
        expectedGeneration: 1,
        nowIso: '2026-12-12T11:00:00.000Z',
      })

      // 9. Response lost AFTER atomic commit succeeded
      const lostResponseWrapper = new FaultInjectedVaultRepository(backend.repository, {
        afterCommitBatch: () => {
          throw new Error('Simulated connection drop after commit')
        },
      })
      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: lostResponseWrapper,
          proposalId: 'qpr_recover_1',
          expectedGeneration: 1,
          expectedUpdatedAt: staged.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
          nowIso: '2026-12-12T11:01:00.000Z',
        })
      ).rejects.toThrow('Simulated connection drop after commit')

      // App crash / reload: close IDB connections cleanly and reopen
      if (backend.dbName !== 'mem') {
        await closeAllActiveConnections()
      }
      const reloadedRepo =
        backend.dbName === 'mem' ? backend.repository : new EncryptedRepository(backend.dbName)

      const inspectedAfterCrash = await inspectQuestApprovalState({
        vaultKey: backend.vaultKey,
        repository: reloadedRepo,
        proposalId: 'qpr_recover_1',
      })
      expect(inspectedAfterCrash.status).toBe('ACCEPTED_COMPLETE')

      // Retry with STALE snapshot (T0, E0) recognizes prior commit and returns idempotent success
      const retried = await acceptQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: reloadedRepo,
        proposalId: 'qpr_recover_1',
        expectedGeneration: 1,
        expectedUpdatedAt: staged.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
      })
      expect(retried.alreadyAccepted).toBe(true)
      expect(
        (await listTasksWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: reloadedRepo })).tasks
      ).toHaveLength(1)

      // 11. User deletes linked Task via TaskSection -> Recovery MUST NOT resurrect Task
      await deleteTask({
        vaultKey: backend.vaultKey,
        repository: reloadedRepo,
        id: retried.task.id,
        expectedEnvelopeUpdatedAt: retried.taskEnvelopeUpdatedAt,
        expectedGeneration: 1,
      })
      const afterDeleteInspection = await inspectQuestApprovalState({
        vaultKey: backend.vaultKey,
        repository: reloadedRepo,
        proposalId: 'qpr_recover_1',
      })
      expect(afterDeleteInspection.status).toBe('ACCEPTED_TASK_MISSING')
      expect(afterDeleteInspection.recoveryCode).toBe('NEEDS_MANUAL_RECOVERY')

      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: reloadedRepo,
          proposalId: 'qpr_recover_1',
          expectedGeneration: 1,
        })
      ).rejects.toMatchObject({
        name: 'QuestApprovalConflictError',
        code: 'NEEDS_MANUAL_RECOVERY',
      })
      // Still 0 Tasks — no zombie resurrection!
      expect(
        (await listTasksWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: reloadedRepo })).tasks
      ).toHaveLength(0)

      // 12b. Accepted Proposal missing Quest entity (corrupted/incomplete restore simulation)
      await reloadedRepo.deleteRecord(retried.quest.id, { expectedGeneration: 1 })
      const missingQuestInspect = await inspectQuestApprovalState({
        vaultKey: backend.vaultKey,
        repository: reloadedRepo,
        proposalId: 'qpr_recover_1',
      })
      expect(missingQuestInspect.status).toBe('NEEDS_MANUAL_RECOVERY')
      expect(missingQuestInspect.recoveryCode).toBe('NEEDS_MANUAL_RECOVERY')

      paritySummaries.push(
        `${inspectedAfterCrash.status}:${retried.alreadyAccepted}:${afterDeleteInspection.status}:${missingQuestInspect.status}`
      )
    }

    // 19. Identical observable behavior across InMemory and IndexedDB
    expect(paritySummaries[0]).toBe(paritySummaries[1])
  })

  it('13, 14, 15 & 16: preserves Legacy Tasks + Backup/Restore, blocks AI Auto-Accept and Finance/Journal leakage', async () => {
    const backends = await createIsolatedBackends()
    for (const backend of backends) {
      // Seed legacy user Task + Goal + Habit + Journal
      const legacyTask = await createTask({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Task cũ do người dùng tự tạo', notes: 'Không thuộc Quest' },
        expectedGeneration: 1,
      })
      await createGoal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Đọc xong 2 chương sách', milestones: [] },
        expectedGeneration: 1,
      })
      await createHabit({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Thiền 10 phút', activeDays: [1, 2, 3, 4, 5] },
        expectedGeneration: 1,
      })
      await createJournalEntry({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Nhật ký riêng tư', content: 'Thông tin cá nhân mật.' },
        expectedGeneration: 1,
      })

      const staged = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal('qpr_backup_1'),
        expectedGeneration: 1,
      })

      // 15. AI / system cannot call Accept directly
      await expect(
        acceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_backup_1',
          expectedGeneration: 1,
          actor: 'ai' as unknown as 'user',
        })
      ).rejects.toThrow(QuestLifecycleError)
      expect(() =>
        acceptQuestProposal({
          proposal: staged.proposal,
          questId: deriveQuestIdFromProposalId('qpr_backup_1'),
          linkedTaskId: deriveTaskIdFromProposalId('qpr_backup_1'),
          actor: 'ai' as unknown as 'user',
          nowIso: '2026-12-12T12:00:00.000Z',
        })
      ).toThrowError(
        expect.objectContaining({
          name: 'QuestLifecycleError',
          code: 'AUTO_ACCEPT_FORBIDDEN',
        })
      )

      // 16. Finance/Journal content cannot sneak into Edit+Accept
      await expect(
        editAndAcceptQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_backup_1',
          expectedGeneration: 1,
          expectedUpdatedAt: staged.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
          patch: {
            title: 'Đọc lại số dư Finance wallet và journal hôm qua',
          },
        })
      ).rejects.toThrow(QuestValidationError)

      // Accept cleanly as user
      const approved = await acceptQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_backup_1',
        expectedGeneration: 1,
        expectedUpdatedAt: staged.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
      })

      // 13. Toggle legacy task and Quest-linked task cleanly via taskService
      const toggledLegacy = await updateTask({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        id: legacyTask.task.id,
        completed: true,
        expectedUpdatedAt: legacyTask.task.updatedAt,
        expectedEnvelopeUpdatedAt: legacyTask.envelopeUpdatedAt,
        expectedGeneration: 1,
      })
      expect(toggledLegacy.task.completed).toBe(true)

      const toggledQuestTask = await updateTask({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        id: approved.task.id,
        completed: true,
        expectedUpdatedAt: approved.task.updatedAt,
        expectedEnvelopeUpdatedAt: approved.taskEnvelopeUpdatedAt,
        expectedGeneration: 1,
      })
      expect(toggledQuestTask.task.completed).toBe(true)

      // 14. Full Encrypted Backup & Restore into generation 2
      const exported = await exportEncryptedBackup({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        backupPassword: BACKUP_PASS,
      })
      const prepared = await prepareBackupRestoreFromText(
        exported.jsonString,
        BACKUP_PASS
      )
      const restoredMeta = await executePreparedRestore({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        preparedBackup: prepared,
      })
      expect(restoredMeta.activeGeneration).toBe(2)

      const tasksAfter = await listTasksWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      const proposalsAfter = await listQuestProposalsWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      const questsAfter = await listAcceptedQuestsWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(tasksAfter.tasks.map((t) => t.id).sort()).toEqual(
        [legacyTask.task.id, approved.task.id].sort()
      )
      expect((proposalsAfter.proposals[0].status as string)).toBe('accepted')
      expect(questsAfter.quests).toHaveLength(1)
      expect(questsAfter.quests[0].linkedTaskId).toBe(approved.task.id)
      expect((await listGoals({ vaultKey: backend.vaultKey, repository: backend.repository }))).toHaveLength(1)
      expect((await listHabits({ vaultKey: backend.vaultKey, repository: backend.repository }))).toHaveLength(1)
      expect((await listJournalEntries({ vaultKey: backend.vaultKey, repository: backend.repository }))).toHaveLength(1)
    }
  })
})

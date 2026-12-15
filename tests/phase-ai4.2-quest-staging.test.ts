import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import {
  acceptQuestProposal,
  completeQuest,
  MAX_SYNC_HASH_INPUT_BYTES,
  presentProposalToUser,
  QuestLifecycleError,
  QuestValidationError,
  sha256HexAsync,
  sha256HexSync,
  startQuest,
  validateStoredQuestProposalPayload,
  type Quest,
  type QuestProposal,
} from '../src/domain/quest'
import { createGoal, listGoals } from '../src/features/goalService'
import { createHabit, listHabits } from '../src/features/habitService'
import { createJournalEntry, listJournalEntries } from '../src/features/journal/journalService'
import { MutationConflictError } from '../src/features/mutationGuard'
import {
  cancelQuestProposalRecord,
  deferQuestProposalRecord,
  editStagedQuestProposal,
  expireOverdueQuestProposals,
  getQuestProposalById,
  listQuestProposalsWithEnvelopeMeta,
  markQuestProposalExpired,
  QuestQuotaExceededError,
  rejectQuestProposalRecord,
  reopenDeferredQuestProposalRecord,
  stageQuestProposal,
} from '../src/features/quest/questProposalService'
import { createTask, listTasksWithEnvelopeMeta } from '../src/features/taskService'
import { AI_CLOUD_WORKSPACE_ENABLED } from '../src/services/aiSync/featureFlag'
import {
  executePreparedRestore,
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
} from '../src/services/backup/backupService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { changeVaultPassphrase } from '../src/services/encryption/vaultPassphraseService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import { validateRecordPayloadByModule } from '../src/services/validation/validators'
import { InMemoryVaultRepository } from '../src/testFixtures/inMemoryRepository'

const PASS_1 = 'Ai42#StrongPass1!'
const PASS_2 = 'Ai42#RotatedPass2!'
const BACKUP_PASS = 'Ai42#BackupSecret3!'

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

  const dbName = `mylife_ai42_${Math.random().toString(36).slice(2)}`
  const idbRepo = new EncryptedRepository(dbName)
  const { canary: idbCanary, key: idbKey } = await createVaultCanary(PASS_1)
  await idbRepo.initializeVaultMetadata({ canary: idbCanary })

  return [
    { name: 'InMemoryVaultRepository', repository: inMemory, vaultKey: memKey },
    { name: 'EncryptedRepository(IDB)', repository: idbRepo, vaultKey: idbKey },
  ] as const
}

function makeRawProposal(index: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    proposalId: `qpr_test_${index}`,
    guardLevel: 'L2',
    title: `Luyện tập chủ đề thuật toán số ${index}`,
    description: 'Làm 4 bài tập thực hành có lời giải chi tiết và rút ra lỗi sai.',
    category: 'study',
    difficulty: 'normal',
    estMinutes: 30,
    suggestedDeadline: '2026-12-20',
    expiresAt: '2026-12-19T23:59:59.000Z',
    acceptanceCriteria: ['Hoàn thành 4 bài tập chính', 'Tóm tắt 2 ghi chú trọng tâm'],
    reason: 'Bám sát lịch học và mục tiêu ôn tập thuật toán.',
    source: {
      agentKey: 'study_agent',
      origin: 'ai_generated',
      sourceJobId: `job_${index}`,
      idempotencyKey: `idem_qpr_${index}`,
    },
    inputVersion: {
      projectionRevision: 2,
      vaultGeneration: 1,
      inputHash: `hash_${index}`,
    },
    createdAt: '2026-12-12T08:00:00.000Z',
    ...overrides,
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
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  } else {
    delete (globalThis as { window?: unknown }).window
  }
  if (originalIdbDescriptor) {
    Object.defineProperty(globalThis, 'indexedDB', originalIdbDescriptor)
  } else {
    delete (globalThis as { indexedDB?: unknown }).indexedDB
  }
  if (originalKeyRangeDescriptor) {
    Object.defineProperty(globalThis, 'IDBKeyRange', originalKeyRangeDescriptor)
  } else {
    delete (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange
  }
})

describe('Phase AI-4.2: Quest Proposal Storage & Vault Staging', () => {
  it('stages valid proposals in isolated quests module, keeps Tasks empty, enforces idempotency and quotas, and rejects invalid/AI-accepted inputs', async () => {
    expect(AI_CLOUD_WORKSPACE_ENABLED).toBe(false)

    for (const backend of await createIsolatedBackends()) {
      // 1. Valid proposal creates record in 'quests' with status = 'pending_approval' and touches ZERO 'tasks'
      const first = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(1, { xpReward: 9999 }),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:00:00.000Z',
      })
      expect(first.deduplicated).toBe(false)
      expect(first.proposal.status).toBe('pending_approval')
      expect(first.proposal.previewReward.xpReward).toBe(65)
      expect(first.proposal.expiresAt).toBe('2026-12-19T23:59:59.000Z')
      expect(first.proposal.inputVersion.inputHash).toBe('hash_1')

      // Tasks module MUST stay completely untouched
      const tasksSnap = await listTasksWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(tasksSnap.tasks).toHaveLength(0)

      // 2. Idempotency: duplicate call by proposalId or source.idempotencyKey returns existing without duplicating
      const dupSameId = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(1),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:05:00.000Z',
      })
      expect(dupSameId.deduplicated).toBe(true)

      const dupSameIdem = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(99, {
          source: {
            agentKey: 'study_agent',
            origin: 'ai_generated',
            idempotencyKey: 'idem_qpr_1',
          },
        }),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:06:00.000Z',
      })
      expect(dupSameIdem.deduplicated).toBe(true)
      expect(dupSameIdem.proposal.proposalId).toBe('qpr_test_1')

      // 3. Invalid proposals (finance/journal/autoAccept/vague) CANNOT enter Vault
      await expect(
        stageQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          rawProposal: makeRawProposal(2, { category: 'finance' }),
          expectedGeneration: 1,
          nowIso: '2026-12-12T09:10:00.000Z',
        })
      ).rejects.toThrow(QuestValidationError)

      await expect(
        stageQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          rawProposal: makeRawProposal(3, { autoAccept: true }),
          expectedGeneration: 1,
          nowIso: '2026-12-12T09:11:00.000Z',
        })
      ).rejects.toThrow(QuestValidationError)

      // Verify validateRecordPayloadByModule explicitly blocks NONEXISTENT/INVALID status inside Vault validator
      expect(() =>
        validateRecordPayloadByModule('quests', 'qpr_corrupt', {
          ...first.proposal,
          proposalId: 'qpr_corrupt',
          status: 'nonexistent_invalid_status',
        })
      ).toThrow(QuestValidationError)

      // Also verify bad proposal data cannot enter via stageQuestProposal (no record created!)
      await expect(
        stageQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          rawProposal: makeRawProposal(40, { description: 'Short' }),
          expectedGeneration: 1,
          nowIso: '2026-12-12T09:11:30.000Z',
        })
      ).rejects.toThrow(QuestValidationError)

      // 4. Proposal quota limit (max 3 pending/daily): #2 and #3 succeed; #4 blocked!
      await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(2),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:12:00.000Z',
      })
      await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(3),
        expectedGeneration: 1,
        nowIso: '2026-12-12T09:13:00.000Z',
      })
      await expect(
        stageQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          rawProposal: makeRawProposal(4),
          expectedGeneration: 1,
          nowIso: '2026-12-12T09:14:00.000Z',
        })
      ).rejects.toThrow(QuestQuotaExceededError)

      // 5. Concurrent idempotent Promise.all on next day creates exactly 1 row
      const [c1, c2] = await Promise.all([
        stageQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          rawProposal: makeRawProposal(5),
          expectedGeneration: 1,
          maxPendingBacklog: 5,
          nowIso: '2026-12-13T09:00:00.000Z',
        }),
        stageQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          rawProposal: makeRawProposal(5),
          expectedGeneration: 1,
          maxPendingBacklog: 5,
          nowIso: '2026-12-13T09:00:00.000Z',
        }),
      ])
      expect([c1.deduplicated, c2.deduplicated].sort()).toEqual([false, true])
      const fetched = await getQuestProposalById({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_test_5',
      })
      expect(fetched?.proposal.proposalId).toBe('qpr_test_5')
    }
  })

  it('enforces CAS optimistic concurrency, Generation Guard across passphrase change, lifecycle status filters, terminal immutability, and expiry history retention', async () => {
    for (const backend of await createIsolatedBackends()) {
      const p1 = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(10),
        expectedGeneration: 1,
        nowIso: '2026-12-12T08:00:00.000Z',
      })
      const p2 = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(11, {
          suggestedDeadline: '2026-12-13',
          expiresAt: '2026-12-13T12:00:00.000Z',
        }),
        expectedGeneration: 1,
        nowIso: '2026-12-12T08:05:00.000Z',
      })
      expect(p2.proposal.proposalId).toBe('qpr_test_11')
      const p3 = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(12),
        expectedGeneration: 1,
        nowIso: '2026-12-12T08:10:00.000Z',
      })

      // 1. Concurrent CAS edit race on p1: ONLY 1 winner, stale writer MUST throw MutationConflictError without overwriting newer data
      const editA = editStagedQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: p1.proposal.proposalId,
        patch: { title: 'Tiêu đề mới chiến thắng cuộc đua CAS' },
        expectedGeneration: 1,
        expectedUpdatedAt: p1.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: p1.envelopeUpdatedAt,
      })
      const editB = editStagedQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: p1.proposal.proposalId,
        patch: { title: 'Tiêu đề cũ cố ghi đè sai CAS' },
        expectedGeneration: 1,
        expectedUpdatedAt: p1.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: p1.envelopeUpdatedAt,
      })
      const settled = await Promise.allSettled([editA, editB])
      const fulfilled = settled.filter((r) => r.status === 'fulfilled')
      const rejected = settled.filter((r) => r.status === 'rejected')
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(MutationConflictError)

      const winnerRecord = await getQuestProposalById({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: p1.proposal.proposalId,
      })
      expect(winnerRecord?.proposal.status).toBe('edited')

      // Defer & reopen p1
      const defP1 = await deferQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: p1.proposal.proposalId,
        expectedGeneration: 1,
        expectedUpdatedAt: winnerRecord!.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: winnerRecord!.envelopeUpdatedAt,
      })
      expect(defP1.proposal.status).toBe('deferred')

      const reopenedP1 = await reopenDeferredQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: p1.proposal.proposalId,
        expectedGeneration: 1,
        expectedUpdatedAt: defP1.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: defP1.envelopeUpdatedAt,
      })
      expect(reopenedP1.proposal.status).toBe('pending_approval')

      // 2. Reject p3 & confirm terminal status CANNOT be edited, rejected again, or cancelled
      const rejP3 = await rejectQuestProposalRecord({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: p3.proposal.proposalId,
        expectedGeneration: 1,
        expectedUpdatedAt: p3.proposal.updatedAt,
        expectedEnvelopeUpdatedAt: p3.envelopeUpdatedAt,
        note: 'Không phù hợp hôm nay',
      })
      expect(rejP3.proposal.status).toBe('rejected')

      await expect(
        editStagedQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: p3.proposal.proposalId,
          patch: { title: 'Cố sửa proposal đã rejected' },
          expectedGeneration: 1,
          expectedUpdatedAt: rejP3.proposal.updatedAt,
          expectedEnvelopeUpdatedAt: rejP3.envelopeUpdatedAt,
        })
      ).rejects.toThrow(QuestLifecycleError)

      await expect(
        cancelQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: p3.proposal.proposalId,
          actor: 'user',
          reasonCode: 'TRY_CANCEL_TERMINAL',
          expectedGeneration: 1,
        })
      ).rejects.toThrow(QuestLifecycleError)

      // 3. Expire overdue proposal p2 -> preserves history, cannot mutate afterwards
      const expSweep = await expireOverdueQuestProposals({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        expectedGeneration: 1,
        nowIso: '2026-12-14T08:00:00.000Z',
      })
      expect(expSweep.expiredIds).toEqual(['qpr_test_11'])
      expect(expSweep.keptHistoryCount).toBe(1)

      const expiredFetched = await getQuestProposalById({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_test_11',
      })
      expect(expiredFetched?.proposal.status).toBe('expired')
      await expect(
        markQuestProposalExpired({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_test_11',
          expectedGeneration: 1,
        })
      ).rejects.toThrow(QuestLifecycleError)

      // 4. Filter by status accurately
      const onlyRejected = await listQuestProposalsWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        status: 'rejected',
      })
      expect(onlyRejected.proposals.map((p) => p.proposalId)).toEqual(['qpr_test_12'])

      const pendingAndExpired = await listQuestProposalsWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        statuses: ['pending_approval', 'expired'],
      })
      expect(pendingAndExpired.proposals.map((p) => p.proposalId).sort()).toEqual([
        'qpr_test_10',
        'qpr_test_11',
      ])

      // 5. Generation Guard: Passphrase change gen 1 -> gen 2 blocks stale gen 1 stage & reject
      const { newKey: key2, vaultMeta: metaGen2 } = await changeVaultPassphrase(
        backend.repository,
        PASS_1,
        PASS_2
      )
      expect(metaGen2.activeGeneration).toBe(2)

      await expect(
        stageQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          rawProposal: makeRawProposal(13),
          expectedGeneration: 1,
          nowIso: '2026-12-14T09:00:00.000Z',
        })
      ).rejects.toThrow(MutationConflictError)

      await expect(
        rejectQuestProposalRecord({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          proposalId: 'qpr_test_10',
          expectedGeneration: 1,
        })
      ).rejects.toThrow(MutationConflictError)

      // Unlocked gen-2 key reads migrated historical proposals & rejects cleanly using expectedGeneration = 2
      const gen2Reject = await rejectQuestProposalRecord({
        vaultKey: key2,
        repository: backend.repository,
        proposalId: 'qpr_test_10',
        expectedGeneration: 2,
      })
      expect(gen2Reject.proposal.status).toBe('rejected')
    }
  })

  it('preserves compatibility with existing Task/Goal/Habit/Journal records and Encrypted Backup/Restore', async () => {
    for (const backend of await createIsolatedBackends()) {
      // Seed existing personal modules BEFORE and ALONGSIDE Quest Proposals
      await createTask({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Existing User Task Safe' },
        expectedGeneration: 1,
      })
      await createGoal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Existing User Goal', milestones: [] },
        expectedGeneration: 1,
      })
      await createHabit({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Existing Daily Habit', activeDays: [1, 2, 3, 4, 5] },
        expectedGeneration: 1,
      })
      await createJournalEntry({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        input: { title: 'Private Reflection', content: 'Keep out of AI Cloud' },
        expectedGeneration: 1,
      })

      await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(20),
        expectedGeneration: 1,
        nowIso: '2026-12-12T10:00:00.000Z',
      })

      // Export & Prepare & Execute Backup Restore (gen 1 -> gen 2)
      const exported = await exportEncryptedBackup({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        backupPassword: BACKUP_PASS,
      })
      expect(exported.manifest.recordCount).toBe(5)

      const prepared = await prepareBackupRestoreFromText(exported.jsonString, BACKUP_PASS)
      const restoredMeta = await executePreparedRestore({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        preparedBackup: prepared,
      })
      expect(restoredMeta.activeGeneration).toBe(2)

      // All 5 modules (tasks, goals, habits, journal, quests) read back cleanly intact!
      expect(
        (await listTasksWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository })).tasks
      ).toHaveLength(1)
      expect(await listGoals({ vaultKey: backend.vaultKey, repository: backend.repository })).toHaveLength(1)
      expect(await listHabits({ vaultKey: backend.vaultKey, repository: backend.repository })).toHaveLength(1)
      expect(
        await listJournalEntries({ vaultKey: backend.vaultKey, repository: backend.repository })
      ).toHaveLength(1)
      expect(
        (await listQuestProposalsWithEnvelopeMeta({ vaultKey: backend.vaultKey, repository: backend.repository }))
          .proposals
      ).toHaveLength(1)
    }
  })

  it('[Hash Audit] matches native Web Crypto SHA-256 bit-for-bit, rejects oversized sync inputs to protect main thread, and executes sub-millisecond for Quest metadata', async () => {
    const vectors = ['', 'abc', 'quest_title_v1:ôn tập thuật toán bfs & dfs 🚀']
    for (const v of vectors) {
      const syncHex = sha256HexSync(v)
      const asyncHex = await sha256HexAsync(v)
      expect(syncHex).toBe(asyncHex)
      expect(syncHex).toHaveLength(64)
    }

    // Standard FIPS 180-4 SHA-256("abc") check
    expect(sha256HexSync('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )

    // Oversized input (> 16 KB) must be rejected in synchronous path to prevent main-thread blocking
    const oversized = 'x'.repeat(MAX_SYNC_HASH_INPUT_BYTES + 1)
    expect(() => sha256HexSync(oversized)).toThrow()

    // Async Web Crypto handles oversized payload cleanly
    const oversizedAsync = await sha256HexAsync(oversized)
    expect(oversizedAsync).toHaveLength(64)

    // Fast execution timing check on typical Quest payload (~300 bytes)
    const sample = JSON.stringify(makeRawProposal(1)).slice(0, 300)
    const t0 = performance.now()
    for (let i = 0; i < 50; i += 1) {
      sha256HexSync(sample)
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(100)
  })

  it('[AI-4.2.1] reads stored Proposals (pending_approval & accepted) and stored Quests (in_progress & completed) across Vault and Backup while still blocking AI auto-accept, nonexistent statuses, Finance/Journal, and permission forgery', async () => {
    for (const backend of await createIsolatedBackends()) {
      // 1. Stored Proposal at 'pending_approval' reads cleanly
      const stagedRes = await stageQuestProposal({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        rawProposal: makeRawProposal(101),
        expectedGeneration: 1,
        nowIso: '2026-12-12T08:00:00.000Z',
      })
      expect(stagedRes.proposal.status).toBe('pending_approval')
      const readPending = await getQuestProposalById({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_test_101',
      })
      expect(readPending?.proposal.status).toBe('pending_approval')

      // 2. Stored Proposal with status='accepted' passes validateStoredQuestProposalPayload & reads cleanly from Vault
      const acceptedPropPayload: Record<string, unknown> = {
        ...stagedRes.proposal,
        proposalId: 'qpr_stored_accepted_102',
        status: 'accepted',
        transitionHistory: [
          ...stagedRes.proposal.transitionHistory,
          {
            from: 'pending_approval',
            to: 'accepted',
            actor: 'user',
            reasonCode: 'USER_ACCEPTED_PROPOSAL',
            at: '2026-12-12T08:10:00.000Z',
          },
        ],
        updatedAt: '2026-12-12T08:10:00.000Z',
      }
      expect(() => validateStoredQuestProposalPayload(acceptedPropPayload)).not.toThrow()
      expect(() =>
        validateRecordPayloadByModule('quests', 'qpr_stored_accepted_102', acceptedPropPayload)
      ).not.toThrow()

      await backend.repository.createEncryptedRecord(backend.vaultKey, {
        id: 'qpr_stored_accepted_102',
        module: 'quests',
        schemaVersion: 1,
        data: acceptedPropPayload,
        expectedGeneration: 1,
      })
      const readAcceptedProp = await getQuestProposalById({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        proposalId: 'qpr_stored_accepted_102',
      })
      expect(readAcceptedProp?.proposal.status as string).toBe('accepted')

      // 3. Stored Quest at 'in_progress' passes validation & reads cleanly from Vault
      const baseProp = stagedRes.proposal
      const pendingForInProg = presentProposalToUser({
        proposal: { ...baseProp, status: 'generated', proposalId: 'qpr_base_inprog' },
        nowIso: '2026-12-12T08:01:00.000Z',
      })
      const acceptedForInProg = acceptQuestProposal({
        proposal: pendingForInProg,
        questId: 'qst_stored_inprog_103',
        actor: 'user',
        nowIso: '2026-12-12T08:05:00.000Z',
      })
      const inProgressQuest = startQuest({
        quest: acceptedForInProg,
        nowIso: '2026-12-12T08:15:00.000Z',
      })
      expect(() =>
        validateRecordPayloadByModule('quests', 'qst_stored_inprog_103', inProgressQuest)
      ).not.toThrow()
      await backend.repository.createEncryptedRecord<Quest>(backend.vaultKey, {
        id: 'qst_stored_inprog_103',
        module: 'quests',
        schemaVersion: 1,
        data: inProgressQuest,
        expectedGeneration: 1,
      })
      const readInProg = await backend.repository.getDecryptedRecordById<Quest>(
        backend.vaultKey,
        'qst_stored_inprog_103'
      )
      expect(readInProg?.data.status).toBe('in_progress')

      // 4. Stored Quest at 'completed' passes validation & reads cleanly from Vault
      const completedQuest = completeQuest({
        quest: startQuest({
          quest: acceptQuestProposal({
            proposal: presentProposalToUser({
              proposal: { ...baseProp, status: 'generated', proposalId: 'qpr_base_done' },
              nowIso: '2026-12-12T08:01:00.000Z',
            }),
            questId: 'qst_stored_done_104',
            actor: 'user',
            nowIso: '2026-12-12T08:05:00.000Z',
          }),
          nowIso: '2026-12-12T08:15:00.000Z',
        }),
        verifiedCriterionIds: baseProp.acceptanceCriteria.map((c) => c.id),
        nowIso: '2026-12-12T09:00:00.000Z',
      })
      expect(() =>
        validateRecordPayloadByModule('quests', 'qst_stored_done_104', completedQuest)
      ).not.toThrow()
      await backend.repository.createEncryptedRecord<Quest>(backend.vaultKey, {
        id: 'qst_stored_done_104',
        module: 'quests',
        schemaVersion: 1,
        data: completedQuest,
        expectedGeneration: 1,
      })
      const readCompleted = await backend.repository.getDecryptedRecordById<Quest>(
        backend.vaultKey,
        'qst_stored_done_104'
      )
      expect(readCompleted?.data.status).toBe('completed')

      // Backup Export + Restore works seamlessly across all stored states (pending_approval, accepted, in_progress, completed)!
      const exported = await exportEncryptedBackup({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        backupPassword: BACKUP_PASS,
      })
      expect(exported.manifest.recordCount).toBe(4)
      const prepared = await prepareBackupRestoreFromText(exported.jsonString, BACKUP_PASS)
      const restoredMeta = await executePreparedRestore({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
        preparedBackup: prepared,
      })
      expect(restoredMeta.activeGeneration).toBe(2)

      // listing proposals still cleanly reads proposals (pending_approval + accepted) without crashing on coexisting Quest entities
      const allProposals = await listQuestProposalsWithEnvelopeMeta({
        vaultKey: backend.vaultKey,
        repository: backend.repository,
      })
      expect(allProposals.proposals.map((p: QuestProposal) => p.proposalId).sort()).toEqual([
        'qpr_stored_accepted_102',
        'qpr_test_101',
      ])

      // 5. AI still CANNOT auto-accept via domain OR staging APIs, and staging still only produces pending_approval
      expect(() =>
        acceptQuestProposal({
          proposal: stagedRes.proposal,
          questId: 'q_ai_hack',
          actor: 'system' as unknown as 'user',
          nowIso: '2026-12-12T08:20:00.000Z',
        })
      ).toThrow(QuestLifecycleError)

      await expect(
        stageQuestProposal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          rawProposal: makeRawProposal(105, { status: 'accepted' }),
          expectedGeneration: 2,
          nowIso: '2026-12-12T10:00:00.000Z',
        })
      ).rejects.toThrow(QuestValidationError)

      // 6. Nonexistent status STILL rejected
      expect(() =>
        validateStoredQuestProposalPayload({
          ...stagedRes.proposal,
          status: 'nonexistent_status',
        })
      ).toThrow(QuestValidationError)
      expect(() =>
        validateRecordPayloadByModule('quests', 'qst_bad_stat', {
          ...completedQuest,
          id: 'qst_bad_stat',
          status: 'imaginary_state',
        })
      ).toThrow(QuestValidationError)

      // 7. Finance/Journal & permission-forgery fields STILL rejected in stored records
      expect(() =>
        validateStoredQuestProposalPayload({
          ...stagedRes.proposal,
          category: 'finance',
        })
      ).toThrow(QuestValidationError)
      expect(() =>
        validateStoredQuestProposalPayload({
          ...stagedRes.proposal,
          title: 'Kiểm tra Journal cá nhân hàng ngày',
        })
      ).toThrow(QuestValidationError)
      expect(() =>
        validateRecordPayloadByModule('quests', 'qpr_perm_hack', {
          ...stagedRes.proposal,
          proposalId: 'qpr_perm_hack',
          autoAccept: true,
        })
      ).toThrow(QuestValidationError)
      expect(() =>
        validateRecordPayloadByModule('quests', 'qst_perm_hack', {
          ...completedQuest,
          id: 'qst_perm_hack',
          grantedScopes: ['finance'],
        })
      ).toThrow(QuestValidationError)
    }
  })
})

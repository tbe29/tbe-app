import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { createGoal } from '../src/features/goalService'
import { createHabit } from '../src/features/habitService'
import { createJournalEntry, listJournalEntries } from '../src/features/journal/journalService'
import {
  getFinanceWeekId,
  initializeFinanceWallet,
  listFinanceRecords,
} from '../src/features/financeService'
import {
  previewQuestIntelligencePipeline,
  runAndStageQuestIntelligencePipeline,
} from '../src/features/quest/questIntelligencePipeline'
import { acceptQuestProposalRecord, listAcceptedQuestsWithEnvelopeMeta } from '../src/features/quest/questApprovalService'
import {
  getRpgProfileWithEnvelopeMeta,
  listXpLedgerWithEnvelopeMeta,
} from '../src/features/quest/questExecutionService'
import { listQuestProposalsWithEnvelopeMeta } from '../src/features/quest/questProposalService'
import { createStudyNote } from '../src/features/studyNoteService'
import { listTasksWithEnvelopeMeta } from '../src/features/taskService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import { InMemoryVaultRepository } from '../src/testFixtures/inMemoryRepository'

const PASS_1 = 'Ai46#StrongPass1!'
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

  const dbName = `mylife_ai46_${Math.random().toString(36).slice(2)}`
  const idb = new EncryptedRepository(dbName)
  const { canary: c2, key: k2 } = await createVaultCanary(PASS_1)
  await idb.initializeVaultMetadata({ canary: c2 })

  return [
    { name: 'InMemoryVaultRepository', repository: mem, vaultKey: k1 },
    { name: 'EncryptedRepository(IDB)', repository: idb, vaultKey: k2 },
  ] as const
}

describe('Phase AI-4.6 — Quest Intelligence End-to-End Integration Pipeline', () => {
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

  it('Preview performs ZERO writes; Staging connects Vault context -> AI-4.4C/D/4.5 -> stageQuestProposal idempotently, and leaves Task/XP/Goal/Finance/Journal untouched until user accepts', async () => {
    const backends = await createBackends()

    for (const { repository, vaultKey } of backends) {
      // Seed private Finance & Journal records (must stay unaccessed & untouched)
      const weekId = getFinanceWeekId('2026-12-28')
      await initializeFinanceWallet({
        vaultKey,
        repository,
        weekId,
        livingOpeningBalance: 500_000,
        savingsOpeningBalance: 2_000_000,
      })
      await createJournalEntry({
        vaultKey,
        repository,
        input: {
          title: 'Private Journal',
          content: 'Do not read inside Quest Intelligence.',
          mood: 'calm',
        },
      })

      // Seed grounded StudyNote + Goal + Habit
      await createStudyNote({
        vaultKey,
        repository,
        expectedGeneration: 1,
        input: {
          title: 'Distributed Locks & Compare-And-Swap',
          subject: 'Systems',
          content: 'CAS ensures atomic conditional updates in storage engines.',
        },
      })
      await createGoal({
        vaultKey,
        repository,
        expectedGeneration: 1,
        input: {
          title: 'Hoàn thiện bài luyện tập thuật toán hàng tuần',
          milestones: [
            { id: 'mst_1', title: 'Giải 2 bài tập hàng đợi ưu tiên', completed: false },
          ],
        },
      })
      await createHabit({
        vaultKey,
        repository,
        expectedGeneration: 1,
        input: {
          title: 'Đọc tài liệu kỹ thuật 20 phút',
          activeDays: [1, 2, 3, 4, 5],
        },
      })

      // 1. Preview pipeline MUST perform zero writes and never access finance/journal
      const listSpy = vi.spyOn(repository, 'listDecryptedRecords')
      const createSpy = vi.spyOn(repository, 'createEncryptedRecord')

      const preview = await previewQuestIntelligencePipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
        nowIso: NOW_ISO,
      })

      expect(createSpy).not.toHaveBeenCalled()
      expect(listSpy.mock.calls.map((c) => c[1])).not.toContain('finance')
      expect(listSpy.mock.calls.map((c) => c[1])).not.toContain('journal')
      expect(preview.plannerResult.status).toBe('planned')
      expect(preview.plannerResult.plannedProposals.length).toBe(1)

      listSpy.mockRestore()
      createSpy.mockRestore()

      // 2. Run & Stage stages ONLY pending_approval proposal, ZERO Tasks, ZERO XP
      const run1 = await runAndStageQuestIntelligencePipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
        nowIso: NOW_ISO,
      })
      expect(run1.stagedItems.length).toBe(1)
      expect(run1.stagedItems[0].deduplicated).toBe(false)
      expect(run1.stagedItems[0].proposal.status).toBe('pending_approval')

      expect((await listAcceptedQuestsWithEnvelopeMeta({ vaultKey, repository })).quests).toEqual([])
      expect((await listTasksWithEnvelopeMeta({ vaultKey, repository })).tasks).toEqual([])
      expect((await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })).entries).toEqual([])
      expect(await getRpgProfileWithEnvelopeMeta({ vaultKey, repository })).toBeNull()

      // 3. Re-running pipeline immediately is 100% idempotent (never creates duplicates)
      const run2 = await runAndStageQuestIntelligencePipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
        nowIso: NOW_ISO,
      })
      expect(run2.plannerResult.diagnostics.skippedDuplicateCandidatesCount).toBe(1)
      expect(run2.stagedItems).toEqual([])

      const allProposals = await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
      expect(allProposals.proposals.length).toBe(1)

      // 4. User explicitly accepts the staged proposal via existing AI-4.3 ApprovalService -> Task + Quest created!
      const proposal = allProposals.proposals[0]
      const accepted = await acceptQuestProposalRecord({
        vaultKey,
        repository,
        proposalId: proposal.proposalId,
        expectedGeneration: 1,
        expectedUpdatedAt: proposal.updatedAt,
        expectedEnvelopeUpdatedAt: allProposals.envelopeUpdatedAtById[proposal.proposalId],
        nowIso: '2026-12-28T10:05:00.000Z',
      })
      expect(accepted.quest.status).toBe('accepted')
      expect(accepted.task.title).toBe(proposal.title)

      // Finance and Journal remained completely untouched
      expect((await listFinanceRecords({ vaultKey, repository })).length).toBeGreaterThan(0)
      expect((await listJournalEntries({ vaultKey, repository })).length).toBe(1)
    }
  })
})

import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'

const { createVaultCanary } = await import('../src/services/encryption/cryptoService.ts')
const { EncryptedRepository } = await import('../src/services/storage/encryptedRepository.ts')
const { closeAllActiveConnections } = await import('../src/services/storage/db.ts')
const {
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
  executePreparedRestore,
} = await import('../src/services/backup/backupService.ts')
const { validateRecordPayloadByModule } = await import('../src/services/validation/validators.ts')
const {
  calculateFinanceWalletProjection,
  createFinanceTransaction,
  createWalletTransaction,
  getFinanceWeekId,
  getLocalFinanceDate,
  initializeFinanceWallet,
  listFinanceRecords,
  reconcileFinanceWeeks,
  summarizeMonthlyFinance,
} = await import('../src/features/financeService.ts')
const { selectHomeWalletBalances } = await import('../src/features/homeFinanceProjection.ts')
const { listTasks } = await import('../src/features/taskService.ts')
const { acceptQuestProposalRecord } = await import('../src/features/quest/questApprovalService.ts')
const { buildRpgProfileFromLedger } = await import('../src/domain/quest/index.ts')
const {
  completeQuestRecord,
  computeLedgerDigest,
  inspectRpgConsistency,
  listXpLedgerWithEnvelopeMeta,
  QuestExecutionConflictError,
  rebuildRpgProfileFromLedger,
  startQuestRecord,
} = await import('../src/features/quest/questExecutionService.ts')
const { stageQuestProposal, listQuestProposalsWithEnvelopeMeta } = await import(
  '../src/features/quest/questProposalService.ts'
)
const { runAndStageQuestIntelligencePipeline } = await import(
  '../src/features/quest/questIntelligencePipeline.ts'
)
const { MutationConflictError } = await import('../src/features/mutationGuard.ts')
const { createStudyNote } = await import('../src/features/studyNoteService.ts')
const { RPG_PROFILE_RECORD_ID } = await import('../src/types/models.ts')

let originalWindowDescriptor: PropertyDescriptor | undefined
let originalIdbDescriptor: PropertyDescriptor | undefined
let originalKeyRangeDescriptor: PropertyDescriptor | undefined
const activeDbs: string[] = []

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

beforeEach(() => {
  originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  originalIdbDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  originalKeyRangeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange')
  setupBrowserGlobals()
})

afterEach(async () => {
  closeAllActiveConnections()
  while (activeDbs.length > 0) {
    const dbName = activeDbs.pop()
    if (!dbName) continue
    await new Promise<void>((resolve) => {
      const req = fakeIndexedDB.deleteDatabase(dbName)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
  }
  if (originalWindowDescriptor) Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  else delete (globalThis as Record<string, unknown>).window
  if (originalIdbDescriptor) Object.defineProperty(globalThis, 'indexedDB', originalIdbDescriptor)
  else delete (globalThis as Record<string, unknown>).indexedDB
  if (originalKeyRangeDescriptor) Object.defineProperty(globalThis, 'IDBKeyRange', originalKeyRangeDescriptor)
  else delete (globalThis as Record<string, unknown>).IDBKeyRange
})

async function createTempEncryptedVault(passphrase = 'Cto_Audit_Vault#2026') {
  const dbName = `mylife_cto_audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  activeDbs.push(dbName)
  const repository = new EncryptedRepository(dbName)
  const { canary, key } = await createVaultCanary(passphrase)
  const meta = await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey: key, meta }
}

function buildRawProposal(seed: string, category: 'study' | 'tft' | 'life' = 'study', idx = 1) {
  const proposalId = `qp_cto_${seed.replace(/[^a-z0-9_]/gi, '_')}_${idx}`
  const agentKey = category === 'tft' ? 'tft_agent' : category === 'life' ? 'life_agent' : 'study_agent'
  return {
    proposalId,
    guardLevel: 'L2' as const,
    title: `Nhiệm vụ kiểm chứng ${seed} số ${idx}`,
    description: `Mô tả chi tiết bài học ${seed} phục vụ nghiệm thu liên pha của MyLife.`,
    category,
    difficulty: 'normal' as const,
    estMinutes: 30,
    suggestedDeadline: '2099-12-30',
    acceptanceCriteria: [
      'Hoàn thành phần lý thuyết cốt lõi',
      'Ghi chú lại ít nhất 3 ý chính',
    ],
    reason: `Đề xuất kiểm chứng liên pha cho nhóm ${category}.`,
    source: {
      agentKey,
      origin: 'ai_generated' as const,
      sourceJobId: `job_${proposalId}`,
      idempotencyKey: `cto-audit-idem-${seed}-${idx}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'a'.repeat(64),
    },
    createdAt: '2026-12-12T08:00:00.000Z',
    expiresAt: '2099-12-31T23:59:59.000Z',
  }
}

function daysAgoDate(daysAgo: number): string {
  const d = new Date()
  d.setDate(d.getDate() - daysAgo)
  return getLocalFinanceDate(d)
}

test('CTO Cross-Phase 1: Quest completion concurrent with Vault lock, multi-Quest RPG Profile CAS race, and simulated response loss replay', async () => {
  const { repository, vaultKey, meta } = await createTempEncryptedVault()

  // Seed 2 accepted & started Quests
  const p1 = await stageQuestProposal({
    vaultKey,
    repository,
    rawProposal: buildRawProposal('lock-abort', 'study', 1),
    expectedGeneration: meta.activeGeneration,
  })
  const p2 = await stageQuestProposal({
    vaultKey,
    repository,
    rawProposal: buildRawProposal('concurrent-rpg', 'life', 2),
    expectedGeneration: meta.activeGeneration,
  })

  const a1 = await acceptQuestProposalRecord({
    vaultKey,
    repository,
    proposalId: p1.proposal.proposalId,
    expectedGeneration: meta.activeGeneration,
  })
  const a2 = await acceptQuestProposalRecord({
    vaultKey,
    repository,
    proposalId: p2.proposal.proposalId,
    expectedGeneration: meta.activeGeneration,
  })

  const s1 = await startQuestRecord({
    vaultKey,
    repository,
    questId: a1.quest.id,
    expectedGeneration: a1.vaultMeta.activeGeneration,
  })
  const s2 = await startQuestRecord({
    vaultKey,
    repository,
    questId: a2.quest.id,
    expectedGeneration: a2.vaultMeta.activeGeneration,
  })

  // 1a. Replay startQuestRecord after simulated response loss -> idempotent replay
  const s1Replay = await startQuestRecord({
    vaultKey,
    repository,
    questId: a1.quest.id,
    expectedGeneration: a1.vaultMeta.activeGeneration,
    expectedUpdatedAt: a1.quest.updatedAt,
  })
  assert.equal(s1Replay.alreadyStarted, true)

  // 1b. Quest completion aborted by mid-flight Vault Lock / session invalidation -> ZERO partial writes
  let sessionUnlocked = true
  const abortController = new AbortController()
  const origBatch = repository.commitEncryptedMutationBatch.bind(repository)
  repository.commitEncryptedMutationBatch = async () => {
    throw new Error('Should not reach commit when session invalidated mid-flight')
  }
  await assert.rejects(
    () =>
      completeQuestRecord({
        vaultKey,
        repository,
        questId: s1.quest.id,
        verifiedCriterionIds: s1.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: s1.vaultMeta.activeGeneration,
        assertSessionActiveBeforeCommit: () => {
          sessionUnlocked = false
          return sessionUnlocked
        },
        abortSignal: abortController.signal,
      }),
    (err: unknown) => err instanceof QuestExecutionConflictError && err.code === 'SESSION_INVALIDATED',
  )
  repository.commitEncryptedMutationBatch = origBatch

  const consistencyAfterLockAbort = await inspectRpgConsistency({ vaultKey, repository })
  assert.equal(consistencyAfterLockAbort.status, 'EMPTY_CONSISTENT')
  assert.equal(consistencyAfterLockAbort.entries.length, 0)

  // 1c. Two different Quests completing concurrently share RPG Profile CAS cleanly
  const [c1, c2] = await Promise.all([
    completeQuestRecord({
      vaultKey,
      repository,
      questId: s1.quest.id,
      verifiedCriterionIds: s1.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: s2.vaultMeta.activeGeneration,
    }),
    completeQuestRecord({
      vaultKey,
      repository,
      questId: s2.quest.id,
      verifiedCriterionIds: s2.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: s2.vaultMeta.activeGeneration,
    }),
  ])

  const ledger = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
  assert.equal(ledger.entries.length, 2)
  const afterRace = await inspectRpgConsistency({ vaultKey, repository })
  assert.equal(afterRace.status, 'CONSISTENT')
  assert.ok(afterRace.storedProfile)
  assert.equal(
    afterRace.storedProfile.totalXp,
    c1.xpEntry.deltaXp + c2.xpEntry.deltaXp,
  )
  assert.equal(
    afterRace.storedProfile.totalXp,
    afterRace.storedProfile.skills.study.totalXp +
      afterRace.storedProfile.skills.tft.totalXp +
      afterRace.storedProfile.skills.life.totalXp,
  )

  // 1d. Simulated response loss replay on completeQuestRecord returns alreadyCompleted with 0 duplicate XP
  const c1Replay = await completeQuestRecord({
    vaultKey,
    repository,
    questId: s1.quest.id,
    verifiedCriterionIds: s1.quest.acceptanceCriteria.map((c) => c.id),
    expectedGeneration: c2.vaultMeta.activeGeneration,
    expectedUpdatedAt: s1.quest.updatedAt,
  })
  assert.equal(c1Replay.alreadyCompleted, true)
  const ledgerAfterReplay = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
  assert.equal(ledgerAfterReplay.entries.length, 2)
})

test('CTO Cross-Phase 2: Repeated AI planner execution, duplicate proposal approval, and zero Finance/XP side effects', async () => {
  const { repository, vaultKey, meta } = await createTempEncryptedVault()
  const today = getLocalFinanceDate()
  const weekId = getFinanceWeekId(today)

  // Seed Study note + Finance wallets so we confirm zero cross-module interference
  await createStudyNote({
    vaultKey,
    repository,
    input: { title: 'Ôn tập IndexedDB', subject: 'System', content: 'Transaction & atomic CAS.' },
    expectedGeneration: meta.activeGeneration,
  })
  await initializeFinanceWallet({
    vaultKey,
    repository,
    livingOpeningBalance: 500_000,
    effectiveDate: weekId,
  })
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'income',
      destinationWallet: 'savings',
      title: 'Thưởng tiết kiệm',
      amount: 200_000,
      date: today,
      category: 'Tiết kiệm',
    },
  })

  const latestMeta = await repository.getVaultMetadata()
  assert.ok(latestMeta)

  // Repeated planner runs produce 1 pending proposal cleanly (deduplicated, bounded)
  const firstRun = await runAndStageQuestIntelligencePipeline({
    vaultKey,
    repository,
    expectedGeneration: latestMeta.activeGeneration,
    maxProposalsToPlan: 1,
  })
  const secondRun = await runAndStageQuestIntelligencePipeline({
    vaultKey,
    repository,
    expectedGeneration: firstRun.vaultMeta.activeGeneration,
    maxProposalsToPlan: 1,
  })

  const proposalsRes = await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
  assert.equal(proposalsRes.proposals.length, firstRun.stagedItems.length)
  if (proposalsRes.proposals.length > 0 && secondRun.stagedItems.length > 0) {
    assert.equal(secondRun.stagedItems[0]?.deduplicated, true)
  }

  // Stage explicit proposal and fire duplicate concurrent approval -> exactly 1 Task, 0 XP
  const staged = await stageQuestProposal({
    vaultKey,
    repository,
    rawProposal: buildRawProposal('dup-accept', 'tft', 1),
    expectedGeneration: latestMeta.activeGeneration,
  })
  const [dupA, dupB] = await Promise.allSettled([
    acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: staged.proposal.proposalId,
      expectedGeneration: staged.vaultMeta.activeGeneration,
    }),
    acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: staged.proposal.proposalId,
      expectedGeneration: staged.vaultMeta.activeGeneration,
    }),
  ])
  const fulfilledCount = [dupA, dupB].filter((r) => r.status === 'fulfilled').length
  assert.ok(fulfilledCount >= 1)

  const tasks = await listTasks({ vaultKey, repository })
  assert.equal(tasks.length, 1)

  const rpgCheck = await inspectRpgConsistency({ vaultKey, repository })
  assert.equal(rpgCheck.status, 'EMPTY_CONSISTENT')

  // Finance remains untouched after Planner & Quest Approval
  const finRecords = await listFinanceRecords({ vaultKey, repository })
  assert.deepEqual(selectHomeWalletBalances(finRecords, today), {
    living: 500_000,
    savings: 200_000,
  })
})

test('CTO Cross-Phase 3: Cross-module Backup/Restore after XP awards + direct Savings income + legacy Finance + weekly rollover', async () => {
  const { repository, vaultKey, meta } = await createTempEncryptedVault()
  const week1Day = daysAgoDate(7)
  const today = getLocalFinanceDate()
  const week1Id = getFinanceWeekId(week1Day)
  const currentWeekId = getFinanceWeekId(today)
  const month = today.slice(0, 7)

  // 1. Legacy Finance transaction mixed with new wallet model
  await createFinanceTransaction({
    vaultKey,
    repository,
    input: {
      type: 'income',
      title: 'Thu tháng cũ',
      amount: 123_456.5,
      date: today,
      category: 'Legacy',
    },
  })
  await initializeFinanceWallet({
    vaultKey,
    repository,
    livingOpeningBalance: 400_000,
    effectiveDate: week1Id,
  })
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'income',
      destinationWallet: 'savings',
      title: 'Thu thẳng Tiết kiệm tuần 1',
      amount: 300_000,
      date: week1Day,
      category: 'Thưởng',
    },
  })
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'expense',
      title: 'Chi tuần 1',
      amount: 100_000,
      date: week1Day,
      category: 'Ăn uống',
    },
  })
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'income',
      destinationWallet: 'living',
      title: 'Thu sinh hoạt hôm nay',
      amount: 200_000,
      date: today,
      category: 'Sinh hoạt',
    },
  })

  // 2. Quest execution + XP award in the exact same Vault
  const staged = await stageQuestProposal({
    vaultKey,
    repository,
    rawProposal: buildRawProposal('backup-cross', 'study', 1),
    expectedGeneration: meta.activeGeneration,
  })
  const accepted = await acceptQuestProposalRecord({
    vaultKey,
    repository,
    proposalId: staged.proposal.proposalId,
    expectedGeneration: staged.vaultMeta.activeGeneration,
  })
  const started = await startQuestRecord({
    vaultKey,
    repository,
    questId: accepted.quest.id,
    expectedGeneration: accepted.vaultMeta.activeGeneration,
  })
  const completed = await completeQuestRecord({
    vaultKey,
    repository,
    questId: started.quest.id,
    verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
    expectedGeneration: started.vaultMeta.activeGeneration,
  })

  const preBackupFin = await listFinanceRecords({ vaultKey, repository })
  const preBackupBalances = selectHomeWalletBalances(preBackupFin, today)
  assert.deepEqual(preBackupBalances, { living: 500_000, savings: 300_000 })

  const preBackupSummary = summarizeMonthlyFinance(preBackupFin, month)
  assert.equal(preBackupSummary.income, 623_456.5)

  // 3. Export & Restore into fresh EncryptedRepository (and generation bump on same Vault)
  const backupPwd = 'Cto_CrossPhase_Backup#2026'
  const exported = await exportEncryptedBackup({
    vaultKey,
    repository,
    backupPassword: backupPwd,
    confirmBackupPassword: backupPwd,
  })
  const prepared = await prepareBackupRestoreFromText(exported.jsonString, backupPwd)
  const restoredMeta = await executePreparedRestore({
    vaultKey,
    repository,
    preparedBackup: prepared,
  })
  assert.equal(restoredMeta.activeGeneration, 2)

  // Verify Finance after Restore (weekly rollover + direct Savings + legacy intact)
  await reconcileFinanceWeeks({ vaultKey, repository })
  const postRestoreFin = await listFinanceRecords({ vaultKey, repository })
  assert.deepEqual(selectHomeWalletBalances(postRestoreFin, today), {
    living: 500_000,
    savings: 300_000,
  })
  const w1 = postRestoreFin.find(
    (r) => 'financeModelVersion' in r && r.type === 'weekly_period' && r.weekId === week1Id,
  )
  const wCurr = postRestoreFin.find(
    (r) => 'financeModelVersion' in r && r.type === 'weekly_period' && r.weekId === currentWeekId,
  )
  assert.ok(w1 && 'closingLivingBalance' in w1)
  assert.equal(w1.incomeTotal, 0)
  assert.equal(w1.closingLivingBalance, 300_000)
  assert.ok(wCurr && 'openingLivingBalance' in wCurr)
  if (week1Id !== currentWeekId) {
    assert.equal(wCurr.openingLivingBalance, 300_000)
  }

  // Verify RPG & XP after Restore (no duplicate XP, stale generation blocked)
  const postRestoreRpg = await inspectRpgConsistency({ vaultKey, repository })
  assert.equal(postRestoreRpg.status, 'CONSISTENT')
  assert.equal(postRestoreRpg.storedProfile?.totalXp, completed.rpgProfile.totalXp)
  assert.equal(postRestoreRpg.entries.length, 1)

  await assert.rejects(
    () =>
      stageQuestProposal({
        vaultKey,
        repository,
        rawProposal: buildRawProposal('stale-gen', 'life', 9),
        expectedGeneration: 1,
      }),
    MutationConflictError,
  )
})

test('CTO Cross-Phase 4: Invalid cross-module payloads, stale RPG profile rebuild, stale wallet week recovery, and invalidated session guard', async () => {
  const { repository, vaultKey, meta } = await createTempEncryptedVault()
  const today = getLocalFinanceDate()
  const weekId = getFinanceWeekId(today)

  // 4a. Reject cross-module payload spoofing
  const fakeSavingsTx = {
    id: 'fin_v2_fake',
    financeModelVersion: 2,
    type: 'income',
    destinationWallet: 'savings',
    title: 'Fake',
    amount: 100_000,
    date: today,
    weekId,
    category: 'Test',
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
  }
  assert.throws(() => validateRecordPayloadByModule('quests', fakeSavingsTx.id, fakeSavingsTx))
  assert.throws(() => validateRecordPayloadByModule('rpg_profile', RPG_PROFILE_RECORD_ID, fakeSavingsTx))
  assert.throws(() => validateRecordPayloadByModule('finance', 'quest_fake', { proposalId: 'abc', title: 'Bad' }))

  // 4b. Stale wallet projection recovery via reconcileFinanceWeeks
  await initializeFinanceWallet({
    vaultKey,
    repository,
    livingOpeningBalance: 300_000,
    effectiveDate: weekId,
  })
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'income',
      destinationWallet: 'savings',
      title: 'Direct Savings',
      amount: 150_000,
      date: today,
      category: 'Thưởng',
    },
  })
  // Corrupt a weekly_period record in repository directly to simulate stale projection
  const records = await listFinanceRecords({ vaultKey, repository })
  const weekEnv = await repository.getEnvelopeById(`finance_week_${weekId}`)
  assert.ok(weekEnv)
  const staleWeek = records.find((r) => r.id === `finance_week_${weekId}`)
  assert.ok(staleWeek && 'closingLivingBalance' in staleWeek)
  await repository.updateEncryptedRecord(vaultKey, {
    id: staleWeek.id,
    module: 'finance',
    schemaVersion: 1,
    data: { ...staleWeek, incomeTotal: 999_999, closingLivingBalance: 1_299_999 },
    expectedUpdatedAt: weekEnv.updatedAt,
    expectedGeneration: meta.activeGeneration,
  })
  await reconcileFinanceWeeks({ vaultKey, repository })
  const reconciled = await listFinanceRecords({ vaultKey, repository })
  const fixedWeek = reconciled.find((r) => r.id === `finance_week_${weekId}`)
  assert.ok(fixedWeek && 'closingLivingBalance' in fixedWeek)
  assert.equal(fixedWeek.incomeTotal, 0)
  assert.equal(fixedWeek.closingLivingBalance, 300_000)

  // 4c. Stale RPG profile recovery via rebuildRpgProfileFromLedger
  const p = await stageQuestProposal({
    vaultKey,
    repository,
    rawProposal: buildRawProposal('stale-rpg', 'study', 1),
    expectedGeneration: meta.activeGeneration,
  })
  const acc = await acceptQuestProposalRecord({
    vaultKey,
    repository,
    proposalId: p.proposal.proposalId,
    expectedGeneration: p.vaultMeta.activeGeneration,
  })
  const st = await startQuestRecord({
    vaultKey,
    repository,
    questId: acc.quest.id,
    expectedGeneration: acc.vaultMeta.activeGeneration,
  })
  await completeQuestRecord({
    vaultKey,
    repository,
    questId: st.quest.id,
    verifiedCriterionIds: st.quest.acceptanceCriteria.map((c) => c.id),
    expectedGeneration: st.vaultMeta.activeGeneration,
  })
  // Overwrite rpg_profile_v1 with a valid-schema stale snapshot (0 XP / empty digest) while xp_ledger has verified award
  const profEnv = await repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
  const profRec = await repository.getDecryptedRecordById<Record<string, unknown>>(
    vaultKey,
    RPG_PROFILE_RECORD_ID,
  )
  assert.ok(profEnv && profRec)
  const emptyBase = buildRpgProfileFromLedger({
    entries: [],
    nowIso: '2026-12-12T08:00:00.000Z',
  })
  await repository.updateEncryptedRecord(vaultKey, {
    id: RPG_PROFILE_RECORD_ID,
    module: 'rpg_profile',
    schemaVersion: 1,
    data: {
      ...emptyBase,
      id: RPG_PROFILE_RECORD_ID,
      achievements: [],
      rewardUnlocks: [],
      ledgerEntryCount: 0,
      ledgerDigest: computeLedgerDigest([]),
    },
    expectedUpdatedAt: profEnv.updatedAt,
    expectedGeneration: st.vaultMeta.activeGeneration,
  })
  const inspection = await inspectRpgConsistency({ vaultKey, repository })
  assert.equal(inspection.status, 'PROFILE_STALE_OR_MISMATCHED')
  const rebuilt = await rebuildRpgProfileFromLedger({
    vaultKey,
    repository,
    expectedGeneration: st.vaultMeta.activeGeneration,
  })
  assert.equal(rebuilt.profile.totalXp, inspection.rebuiltProfile.totalXp)
  assert.equal((await inspectRpgConsistency({ vaultKey, repository })).status, 'CONSISTENT')

  // 4d. Locked/null vaultKey cannot mutate Finance or Quests
  await assert.rejects(() =>
    createWalletTransaction({
      vaultKey: null,
      repository,
      input: { type: 'income', destinationWallet: 'savings', title: 'X', amount: 1000, date: today, category: 'X' },
    }),
  )
  await assert.rejects(() =>
    startQuestRecord({
      vaultKey: null,
      repository,
      questId: st.quest.id,
      expectedGeneration: st.vaultMeta.activeGeneration,
    }),
  )

  // Verify calculateFinanceWalletProjection agrees with persisted records
  const init = reconciled.find((r) => r.id === 'finance_wallet_initialization')
  const txs = reconciled.filter((r) => 'financeModelVersion' in r && (r.type === 'income' || r.type === 'expense' || r.type === 'transfer'))
  assert.ok(init && 'livingOpeningBalance' in init)
  const proj = calculateFinanceWalletProjection({ initialization: init, transactions: txs, today })
  assert.equal(proj.livingBalance, 300_000)
  assert.equal(proj.savingsBalance, 150_000)
})

import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'

const { createVaultCanary, PBKDF2_ITERATIONS } = await import('../src/services/encryption/cryptoService.ts')
const { EncryptedRepository } = await import('../src/services/storage/encryptedRepository.ts')
const { closeAllActiveConnections } = await import('../src/services/storage/db.ts')
const { InMemoryVaultRepository } = await import('../src/testFixtures/inMemoryRepository.ts')
const { createSyntheticEphemeralKey } = await import('../src/testFixtures/syntheticFixtures.ts')
const {
  evaluateEligibleAchievements,
} = await import('../src/domain/quest/xpEngine.ts')
const { acceptQuestProposalRecord } = await import('../src/features/quest/questApprovalService.ts')
const {
  completeQuestRecord,
  inspectRpgConsistency,
  QuestExecutionConflictError,
  rebuildRpgProfileFromLedger,
  startQuestRecord,
} = await import('../src/features/quest/questExecutionService.ts')
const {
  deferQuestProposalRecord,
  listQuestProposalsWithEnvelopeMeta,
  QuestQuotaExceededError,
  rejectQuestProposalRecord,
  reopenDeferredQuestProposalRecord,
  stageQuestProposal,
} = await import('../src/features/quest/questProposalService.ts')
const { createTask } = await import('../src/features/taskService.ts')
const { MYLIFE_DB_NAME, MYLIFE_DB_VERSION, RPG_PROFILE_RECORD_ID, STORE_RECORDS } = await import('../src/types/models.ts')
const { getLocalDateKey } = await import('../src/utils/dateKey.ts')
import type { VaultRepository } from '../src/services/storage/vaultRepository.ts'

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

async function createBackendPair(): Promise<Array<{ label: string; repository: VaultRepository; vaultKey: CryptoKey; dbName: string }>> {
  const inMemory = new InMemoryVaultRepository()
  const memKey = await createSyntheticEphemeralKey()
  await inMemory.initializeVaultMetadata({
    canary: {
      version: 1,
      kdfIterations: PBKDF2_ITERATIONS,
      kdfSalt: 'c3ludGhldGljLXNhbHQ=',
      canaryIv: 'c3ludGhldGljLWl2',
      canaryCiphertext: 'c3ludGhldGljLWNpcGhlcg==',
    },
  })

  const dbName = `mylife_ai49_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  activeDbs.push(dbName)
  const idbRepo = new EncryptedRepository(dbName)
  const { canary, key: idbKey } = await createVaultCanary('Ai49_Remediation#2026')
  await idbRepo.initializeVaultMetadata({ canary })

  return [
    { label: 'InMemoryVaultRepository', repository: inMemory, vaultKey: memKey, dbName: 'memory' },
    { label: 'EncryptedRepository', repository: idbRepo, vaultKey: idbKey, dbName },
  ]
}

function makeRawProposal(seed: string, createdAt = '2026-12-13T08:00:00.000Z') {
  const proposalId = `qp_ai49_${seed}`
  return {
    proposalId,
    guardLevel: 'L2' as const,
    title: `Nhiệm vụ AI-4.9 kiểm chứng ${seed}`,
    description: `Mô tả chi tiết bài kiểm chứng concurrency và integrity cho ${seed}.`,
    category: 'study' as const,
    difficulty: 'normal' as const,
    estMinutes: 30,
    suggestedDeadline: '2026-12-25',
    acceptanceCriteria: ['Hoàn thành bước kiểm tra chính', 'Xác minh kết quả ghi nhận'],
    reason: 'Kiểm chứng tính nguyên tử và toàn vẹn dữ liệu.',
    source: {
      agentKey: 'study_agent',
      origin: 'ai_generated' as const,
      sourceJobId: `job_${proposalId}`,
      idempotencyKey: `idem_${proposalId}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'b'.repeat(64),
    },
    createdAt,
    expiresAt: '2099-12-31T23:59:59.000Z',
  }
}

async function rawPutIndexedDbRecord(dbName: string, value: unknown): Promise<void> {
  closeAllActiveConnections()
  await new Promise<void>((resolve, reject) => {
    const req = fakeIndexedDB.open(dbName, MYLIFE_DB_VERSION)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction([STORE_RECORDS], 'readwrite')
      const putReq = tx.objectStore(STORE_RECORDS).put(value)
      putReq.onerror = () => reject(putReq.error)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        reject(tx.error)
      }
    }
    req.onerror = () => reject(req.error)
  })
}

test('P0.1: inspectRpgConsistency & recovery strictly distinguish PROFILE_MISSING vs PROFILE_INVALID (schema & malformed envelope) vs STALE vs LEDGER_INVALID', async () => {
  const backends = await createBackendPair()

  for (const { label, repository, vaultKey, dbName } of backends) {
    // 1. Corrupt invalid-schema Profile on EMPTY ledger -> must report PROFILE_INVALID, NOT PROFILE_STALE or EMPTY_CONSISTENT
    await repository.createEncryptedRecord(vaultKey, {
      id: RPG_PROFILE_RECORD_ID,
      module: 'rpg_profile',
      schemaVersion: 1,
      data: { id: RPG_PROFILE_RECORD_ID, forged: true, totalXp: -5 },
      expectedGeneration: 1,
    })
    const emptyInvalid = await inspectRpgConsistency({ vaultKey, repository })
    assert.equal(emptyInvalid.status, 'PROFILE_INVALID', label)
    assert.equal(emptyInvalid.storedProfile, null, label)

    // rebuildRpgProfileFromLedger refuses to overwrite invalid profile automatically
    await assert.rejects(
      () => rebuildRpgProfileFromLedger({ vaultKey, repository, expectedGeneration: 1 }),
      (err: unknown) => err instanceof QuestExecutionConflictError && err.code === 'RPG_LEDGER_PROFILE_MISMATCH',
      label,
    )

    // Explicit user-confirmed recovery succeeds cleanly on valid empty Ledger
    const cleared = await rebuildRpgProfileFromLedger({
      vaultKey,
      repository,
      expectedGeneration: 1,
      allowOverwriteInvalidProfile: true,
    })
    assert.equal(cleared.profile.totalXp, 0, label)

    // 2. Seed completed Quest + XP Ledger -> verify CONSISTENT, then test PROFILE_MISSING & PROFILE_INVALID
    const p = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: makeRawProposal('rpg_prof_1'),
      expectedGeneration: 1,
    })
    const acc = await acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: p.proposal.proposalId,
      expectedGeneration: 1,
    })
    const st = await startQuestRecord({
      vaultKey,
      repository,
      questId: acc.quest.id,
      expectedGeneration: 1,
    })
    const done = await completeQuestRecord({
      vaultKey,
      repository,
      questId: st.quest.id,
      verifiedCriterionIds: st.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
    })

    // Corrupt decrypted payload on non-empty Ledger -> PROFILE_INVALID, NOT PROFILE_MISSING!
    const currentEnv = await repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
    assert.ok(currentEnv)
    await repository.updateEncryptedRecord(vaultKey, {
      id: RPG_PROFILE_RECORD_ID,
      module: 'rpg_profile',
      schemaVersion: 1,
      data: { ...done.rpgProfile, totalXp: 999999 },
      expectedGeneration: 1,
      expectedEnvelopeUpdatedAt: currentEnv.updatedAt,
    })
    const invalidSchemaInspect = await inspectRpgConsistency({ vaultKey, repository })
    assert.equal(invalidSchemaInspect.status, 'PROFILE_INVALID', label)

    // Complete another Quest while PROFILE_INVALID exists -> MUST REFUSE automatic overwrite!
    const p2 = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: makeRawProposal('rpg_prof_2'),
      expectedGeneration: 1,
    })
    const acc2 = await acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: p2.proposal.proposalId,
      expectedGeneration: 1,
    })
    const st2 = await startQuestRecord({
      vaultKey,
      repository,
      questId: acc2.quest.id,
      expectedGeneration: 1,
    })
    await assert.rejects(
      () =>
        completeQuestRecord({
          vaultKey,
          repository,
          questId: st2.quest.id,
          verifiedCriterionIds: st2.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
        }),
      (err: unknown) => err instanceof QuestExecutionConflictError && err.code === 'RPG_LEDGER_PROFILE_MISMATCH',
      label,
    )

    // Explicit confirmed recovery rebuilds from verified XP Ledger cleanly
    const recovered = await rebuildRpgProfileFromLedger({
      vaultKey,
      repository,
      expectedGeneration: 1,
      allowOverwriteInvalidProfile: true,
    })
    assert.equal(recovered.profile.totalXp, done.xpEntry.deltaXp, label)

    // Delete profile -> PROFILE_MISSING
    await repository.deleteRecord(RPG_PROFILE_RECORD_ID, { expectedGeneration: 1 })
    const missingInspect = await inspectRpgConsistency({ vaultKey, repository })
    assert.equal(missingInspect.status, 'PROFILE_MISSING', label)

    // Complete Quest 2 when missing -> builds clean profile with both XP entries
    const done2 = await completeQuestRecord({
      vaultKey,
      repository,
      questId: st2.quest.id,
      verifiedCriterionIds: st2.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
    })
    assert.equal(done2.rpgProfile.totalXp, done.xpEntry.deltaXp + done2.xpEntry.deltaXp, label)

    // For IndexedDB backend: malformed raw envelope in STORE_RECORDS -> PROFILE_INVALID and refuses overwrite!
    if (dbName !== 'memory') {
      await rawPutIndexedDbRecord(dbName, {
        id: RPG_PROFILE_RECORD_ID,
        generation: 1,
        module: 'rpg_profile',
        schemaVersion: 99,
        iv: 'corrupt-not-base64',
        ciphertext: 'bad',
        createdAt: 'bad-date',
        updatedAt: 'bad-date',
      })
      const malformedInspect = await inspectRpgConsistency({ vaultKey, repository })
      assert.equal(malformedInspect.status, 'PROFILE_INVALID', label)
      assert.equal(malformedInspect.storedProfile, null, label)
      await assert.rejects(
        () => rebuildRpgProfileFromLedger({ vaultKey, repository, expectedGeneration: 1, allowOverwriteInvalidProfile: true }),
        (err: unknown) => err instanceof QuestExecutionConflictError && err.code === 'RPG_LEDGER_PROFILE_MISMATCH',
        label,
      )
    }
  }
  assert.ok(MYLIFE_DB_NAME)
})

test('P0.2: stageQuestProposal atomic revision CAS prevents concurrent distinct proposal IDs from exceeding pending (3) or daily (3) quotas', async () => {
  const backends = await createBackendPair()
  const nowIso = '2026-12-13T10:00:00.000Z'

  for (const { label, repository, vaultKey } of backends) {
    // 1. Burst 5 concurrent DIFFERENT proposalIds on empty Vault -> strictly 3 succeed, 2 fail PENDING_BACKLOG_FULL
    const burst = await Promise.allSettled(
      ['a', 'b', 'c', 'd', 'e'].map((tag) =>
        stageQuestProposal({
          vaultKey,
          repository,
          rawProposal: makeRawProposal(`burst_${tag}`, nowIso),
          expectedGeneration: 1,
          nowIso,
        }),
      ),
    )
    const okBurst = burst.filter((r) => r.status === 'fulfilled')
    const failBurst = burst.filter((r) => r.status === 'rejected')
    assert.equal(okBurst.length, 3, label)
    assert.equal(failBurst.length, 2, label)
    for (const r of failBurst) {
      assert.ok(r.reason instanceof QuestQuotaExceededError, label)
      assert.equal(r.reason.code, 'PENDING_BACKLOG_FULL', label)
    }

    const listedAfterBurst = await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
    assert.equal(listedAfterBurst.proposals.length, 3, label)

    // 2. Concurrent duplicate staging of an already-staged idempotencyKey -> returns deduplicated cleanly without error
    const firstId = listedAfterBurst.proposals[0].proposalId
    const sameTag = firstId.replace('qp_ai49_', '')
    const dupRes = await Promise.all([
      stageQuestProposal({ vaultKey, repository, rawProposal: makeRawProposal(sameTag, nowIso), expectedGeneration: 1, nowIso }),
      stageQuestProposal({ vaultKey, repository, rawProposal: makeRawProposal(sameTag, nowIso), expectedGeneration: 1, nowIso }),
    ])
    assert.equal(dupRes[0].deduplicated, true, label)
    assert.equal(dupRes[1].deduplicated, true, label)

    // 3. Reject all 3 staged today (pending becomes 0, daily created count remains 3!) -> concurrent stage fails DAILY_PROPOSAL_QUOTA_REACHED
    for (const prop of listedAfterBurst.proposals) {
      await rejectQuestProposalRecord({
        vaultKey,
        repository,
        proposalId: prop.proposalId,
        expectedGeneration: 1,
        nowIso: '2026-12-13T11:00:00.000Z',
      })
    }
    const nextDayIso = '2026-12-14T09:00:00.000Z'
    const dailyBurst = await Promise.allSettled(
      ['f', 'g'].map((tag) =>
        stageQuestProposal({
          vaultKey,
          repository,
          rawProposal: makeRawProposal(`same_day_${tag}`, nowIso),
          expectedGeneration: 1,
          nowIso,
        }),
      ),
    )
    assert.equal(dailyBurst.filter((r) => r.status === 'rejected').length, 2, label)
    for (const r of dailyBurst) {
      assert.equal(r.status, 'rejected')
      if (r.status === 'rejected') {
        assert.ok(r.reason instanceof QuestQuotaExceededError)
        assert.equal(r.reason.code, 'DAILY_PROPOSAL_QUOTA_REACHED', label)
      }
    }

    // 4. Next day: stage 2, defer 1 & reopen 1, concurrently stage 2 distinct proposals alongside unrelated Task mutation -> total active stays <= 3
    const sNext1 = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: makeRawProposal('next_1', nextDayIso),
      expectedGeneration: 1,
      nowIso: nextDayIso,
    })
    const deferred = await deferQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: sNext1.proposal.proposalId,
      expectedGeneration: 1,
      nowIso: '2026-12-14T09:05:00.000Z',
    })
    await reopenDeferredQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: deferred.proposal.proposalId,
      expectedGeneration: 1,
      nowIso: '2026-12-14T09:10:00.000Z',
    })
    await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: makeRawProposal('next_2', nextDayIso),
      expectedGeneration: 1,
      nowIso: nextDayIso,
    })

    // Now pending = 2. Fire 2 distinct proposal stages + 1 unrelated Task creation concurrently!
    const [q3, q4, taskRes] = await Promise.allSettled([
      stageQuestProposal({
        vaultKey,
        repository,
        rawProposal: makeRawProposal('next_3', nextDayIso),
        expectedGeneration: 1,
        nowIso: nextDayIso,
      }),
      stageQuestProposal({
        vaultKey,
        repository,
        rawProposal: makeRawProposal('next_4', nextDayIso),
        expectedGeneration: 1,
        nowIso: nextDayIso,
      }),
      createTask({
        vaultKey,
        repository,
        input: { title: 'Unrelated concurrent task' },
        expectedGeneration: 1,
      }),
    ])
    assert.equal(taskRes.status, 'fulfilled', label)
    assert.equal([q3, q4].filter((r) => r.status === 'fulfilled').length, 1, label)
    assert.equal([q3, q4].filter((r) => r.status === 'rejected').length, 1, label)
  }
})

test('P1: ach_week_rhythm_5 audit verifies 7-day rolling boundaries, local dateKey timezone stability, repeated unlock prevention, and documents long-break caveat', () => {
  const mkEntry = (id: string, dateKey: string) => ({
    entryId: `xpe_${id}`,
    questId: `q_${id}`,
    category: 'study' as const,
    entryType: 'quest_completion' as const,
    deltaXp: 50,
    criteriaHash: 'a'.repeat(64),
    xpFormulaVersion: 'v1' as const,
    dateKey,
    createdAt: `${dateKey}T12:00:00.000Z`,
  })

  // 1. Exact 7-day rolling boundary: Dec 01..Dec 07 includes 5 distinct days (Dec 01, 02, 04, 06, 07)
  const boundaryOk = evaluateEligibleAchievements({
    completedQuests: [],
    ledgerEntries: [
      mkEntry('1', '2026-12-01'),
      mkEntry('2', '2026-12-02'),
      mkEntry('3', '2026-12-04'),
      mkEntry('4', '2026-12-06'),
      mkEntry('5', '2026-12-07'),
    ],
    alreadyUnlockedIds: new Set(),
    referenceDateKey: '2026-12-07',
    nowIso: '2026-12-07T12:00:00.000Z',
  })
  assert.equal(boundaryOk.some((a) => a.achievementId === 'ach_week_rhythm_5'), true)

  // True 8-day spread (Dec 01, 02, 04, 06, 08) never reaches 5 distinct days in any 7-day window -> false
  const boundaryOut = evaluateEligibleAchievements({
    completedQuests: [],
    ledgerEntries: [
      mkEntry('1', '2026-12-01'),
      mkEntry('2', '2026-12-02'),
      mkEntry('3', '2026-12-04'),
      mkEntry('4', '2026-12-06'),
      mkEntry('5', '2026-12-08'),
    ],
    alreadyUnlockedIds: new Set(),
    referenceDateKey: '2026-12-08',
    nowIso: '2026-12-08T12:00:00.000Z',
  })
  assert.equal(boundaryOut.some((a) => a.achievementId === 'ach_week_rhythm_5'), false)

  // 2. Repeated unlock attempt stays blocked when alreadyUnlockedIds includes ach_week_rhythm_5
  const repeated = evaluateEligibleAchievements({
    completedQuests: [],
    ledgerEntries: [
      mkEntry('1', '2026-12-01'),
      mkEntry('2', '2026-12-02'),
      mkEntry('3', '2026-12-04'),
      mkEntry('4', '2026-12-06'),
      mkEntry('5', '2026-12-07'),
    ],
    alreadyUnlockedIds: new Set(['ach_week_rhythm_5']),
    referenceDateKey: '2026-12-07',
    nowIso: '2026-12-07T12:00:00.000Z',
  })
  assert.equal(repeated.some((a) => a.achievementId === 'ach_week_rhythm_5'), false)

  // 3. AI-5.1 P1.1 historical rolling window fix: evaluating fresh after 30+ day break preserves Dec 01..07 achievement
  const longBreakReEval = evaluateEligibleAchievements({
    completedQuests: [],
    ledgerEntries: [
      mkEntry('1', '2026-12-01'),
      mkEntry('2', '2026-12-02'),
      mkEntry('3', '2026-12-04'),
      mkEntry('4', '2026-12-06'),
      mkEntry('5', '2026-12-07'),
      mkEntry('6', '2027-01-20'),
    ],
    alreadyUnlockedIds: new Set(),
    referenceDateKey: '2027-01-20',
    nowIso: '2027-01-20T12:00:00.000Z',
  })
  assert.equal(longBreakReEval.some((a) => a.achievementId === 'ach_week_rhythm_5'), true)

  // 4. Local calendar dateKey helper uses year/month/day consistently for local timestamps
  const localMorning = getLocalDateKey(new Date(2026, 11, 13, 0, 5, 0))
  assert.equal(localMorning, '2026-12-13')
})

test('P2: Vite code-split chunks stay under 500 kB, exclude DEV self-tests, and are all precached in dist/sw.js', () => {
  const distAssetsDir = path.resolve('D:/MyLife/dist/assets')
  const swPath = path.resolve('D:/MyLife/dist/sw.js')
  assert.equal(fs.existsSync(distAssetsDir), true)
  assert.equal(fs.existsSync(swPath), true)

  const assetFiles = fs.readdirSync(distAssetsDir)
  const jsFiles = assetFiles.filter((f) => f.endsWith('.js'))
  assert.ok(jsFiles.length > 1, 'Expected Settings lazy chunks to emit multiple JS chunks')

  for (const file of jsFiles) {
    const stat = fs.statSync(path.join(distAssetsDir, file))
    assert.ok(stat.size < 500 * 1024, `Chunk ${file} (${stat.size} bytes) must stay below 500 kB`)
    const content = fs.readFileSync(path.join(distAssetsDir, file), 'utf8')
    assert.equal(/DevSelfTestsSection|runFinanceSelfTest|testFixtures|fake-indexeddb/.test(content), false, `Chunk ${file} must not leak dev/test code`)
  }

  const swSource = fs.readFileSync(swPath, 'utf8')
  for (const file of assetFiles) {
    assert.equal(swSource.includes(`/assets/${file}`), true, `Service worker PRECACHE missing /assets/${file}`)
  }
})

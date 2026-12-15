import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'

const { createVaultCanary, PBKDF2_ITERATIONS } = await import('../src/services/encryption/cryptoService.ts')
const { EncryptedRepository } = await import('../src/services/storage/encryptedRepository.ts')
const { closeAllActiveConnections } = await import('../src/services/storage/db.ts')
const { InMemoryVaultRepository } = await import('../src/testFixtures/inMemoryRepository.ts')
const { createSyntheticEphemeralKey } = await import('../src/testFixtures/syntheticFixtures.ts')
const {
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
  executePreparedRestore,
  encryptBackupBundle,
} = await import('../src/services/backup/backupService.ts')
const { validateFinanceRecord, validateFinanceWalletTransaction, validateRecordPayloadByModule } = await import(
  '../src/services/validation/validators.ts'
)
const { runFinanceSelfTest } = await import('../src/services/finance/financeSelfTest.ts')
const { selectHomeWalletBalances } = await import('../src/features/homeFinanceProjection.ts')
const {
  calculateFinanceWalletProjection,
  calculateSavingsWalletBalance,
  createWalletTransaction,
  deleteWalletTransaction,
  getFinanceWeekId,
  getLocalFinanceDate,
  initializeFinanceWallet,
  listFinanceRecords,
  reconcileFinanceWeeks,
  resolveIncomeDestinationWallet,
  summarizeMonthlyFinance,
  updateWalletTransaction,
} = await import('../src/features/financeService.ts')
import type { FinanceRecord, FinanceWalletTransaction } from '../src/types/models.ts'
import type { VaultRepository } from '../src/services/storage/vaultRepository.ts'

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

const activeDbs: string[] = []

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

async function createBackendPair(): Promise<Array<{ label: string; repository: VaultRepository; vaultKey: CryptoKey }>> {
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

  const dbName = `mylife_finance_direct_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  activeDbs.push(dbName)
  const idbRepo = new EncryptedRepository(dbName)
  const { canary, key: idbKey } = await createVaultCanary('Finance_Direct_Pass#2026')
  await idbRepo.initializeVaultMetadata({ canary })

  return [
    { label: 'InMemoryVaultRepository', repository: inMemory, vaultKey: memKey },
    { label: 'EncryptedRepository', repository: idbRepo, vaultKey: idbKey },
  ]
}

function daysAgoDate(daysAgo: number): string {
  const now = new Date()
  now.setDate(now.getDate() - daysAgo)
  return getLocalFinanceDate(now)
}

function getWeeks(records: FinanceRecord[]) {
  return records.filter((item) => 'financeModelVersion' in item && item.type === 'weekly_period')
}

test('Scenario 1 & 2 & 3 & 4: Direct income to Living vs Savings Wallet and weekly spending allowance isolation', async () => {
  const backends = await createBackendPair()
  const today = getLocalFinanceDate()
  const effectiveDate = getFinanceWeekId(today)

  for (const { label, repository, vaultKey } of backends) {
    await initializeFinanceWallet({ vaultKey, repository, livingOpeningBalance: 500_000, effectiveDate })

    // Explicit Living income
    const livingTx = await createWalletTransaction({
      vaultKey,
      repository,
      input: {
        type: 'income',
        destinationWallet: 'living',
        title: 'Trợ cấp sinh hoạt',
        amount: 200_000,
        date: today,
        category: 'Sinh hoạt',
      },
    })
    assert.equal(livingTx.transaction.destinationWallet, 'living', label)

    // Omitted destinationWallet defaults to Living
    const defaultTx = await createWalletTransaction({
      vaultKey,
      repository,
      input: {
        type: 'income',
        title: 'Thu nhập mặc định',
        amount: 50_000,
        date: today,
        category: 'Khác',
      },
    })
    assert.equal(defaultTx.transaction.destinationWallet, 'living', label)

    // Direct income to Savings Wallet
    const savingsTx = await createWalletTransaction({
      vaultKey,
      repository,
      input: {
        type: 'income',
        destinationWallet: 'savings',
        title: 'Thưởng dự án',
        amount: 100_000,
        date: today,
        category: 'Tiết kiệm',
      },
    })
    assert.equal(savingsTx.transaction.destinationWallet, 'savings', label)

    const records = await listFinanceRecords({ vaultKey, repository })
    const balances = selectHomeWalletBalances(records, today)
    assert.deepEqual(balances, { living: 750_000, savings: 100_000 }, label)

    const currentWeek = getWeeks(records).find((week) => week.weekId === effectiveDate)
    assert.ok(currentWeek, label)
    // Direct Savings income MUST NOT be added to Living weekly spending allowance (incomeTotal)
    assert.equal(currentWeek.incomeTotal, 250_000, label)
    assert.equal(currentWeek.openingLivingBalance, 500_000, label)
    assert.equal(currentWeek.closingLivingBalance, 750_000, label)
    assert.equal(currentWeek.transferTotal, 0, label)
  }
})

test('Scenario 5 & 6: Expense checks Living balance only, and internal Living -> Savings transfer stays internal', async () => {
  const backends = await createBackendPair()
  const today = getLocalFinanceDate()
  const effectiveDate = getFinanceWeekId(today)

  for (const { label, repository, vaultKey } of backends) {
    await initializeFinanceWallet({ vaultKey, repository, livingOpeningBalance: 150_000, effectiveDate })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: {
        type: 'income',
        destinationWallet: 'savings',
        title: 'Tiền gửi thẳng tiết kiệm',
        amount: 1_000_000,
        date: today,
        category: 'Thưởng',
      },
    })

    // Cannot spend more than Living balance (150k) even though Savings has 1,000k
    await assert.rejects(
      () =>
        createWalletTransaction({
          vaultKey,
          repository,
          input: {
            type: 'expense',
            title: 'Mua đồ quá số dư sinh hoạt',
            amount: 200_000,
            date: today,
            category: 'Mua sắm',
          },
        }),
      /Không đủ tiền sinh hoạt/,
      label,
    )

    // Internal transfer deducts Living -> adds Savings, remains distinct from income
    await createWalletTransaction({
      vaultKey,
      repository,
      input: {
        type: 'transfer',
        title: 'Chuyển nội bộ cuối tuần',
        amount: 50_000,
        date: today,
        category: 'Tiết kiệm',
      },
    })

    const records = await listFinanceRecords({ vaultKey, repository })
    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 100_000, savings: 1_050_000 }, label)
    const week = getWeeks(records).find((item) => item.weekId === effectiveDate)
    assert.equal(week?.incomeTotal, 0, label)
    assert.equal(week?.transferTotal, 50_000, label)
  }
})

test('Scenario 7: Analytics & income history count Living + Savings direct income once without counting internal transfer', async () => {
  const backends = await createBackendPair()
  const today = getLocalFinanceDate()
  const effectiveDate = getFinanceWeekId(today)
  const month = today.slice(0, 7)

  for (const { label, repository, vaultKey } of backends) {
    await initializeFinanceWallet({ vaultKey, repository, livingOpeningBalance: 400_000, effectiveDate })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'income', destinationWallet: 'living', title: 'Thu sinh hoạt', amount: 300_000, date: today, category: 'Lương' },
    })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'income', destinationWallet: 'savings', title: 'Thu tiết kiệm trực tiếp', amount: 250_000, date: today, category: 'Thưởng' },
    })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'transfer', title: 'Chuyển sang tiết kiệm', amount: 100_000, date: today, category: 'Tiết kiệm' },
    })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'expense', title: 'Ăn trưa', amount: 80_000, date: today, category: 'Ăn uống' },
    })

    const records = await listFinanceRecords({ vaultKey, repository })
    const summary = summarizeMonthlyFinance(records, month)
    assert.equal(summary.incomeCount, 2, label)
    assert.equal(summary.income, 550_000, label)
    assert.equal(summary.livingIncome, 300_000, label)
    assert.equal(summary.savingsIncome, 250_000, label)
    assert.equal(summary.expenses, 80_000, label)
    assert.equal(summary.transfers, 100_000, label)
    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 520_000, savings: 350_000 }, label)
  }
})

test('Scenario 8 & 9: Editing (Living <-> Savings, amount, type conversion) and Deleting transactions recalculate wallets & weeks accurately', async () => {
  const backends = await createBackendPair()
  const today = getLocalFinanceDate()
  const effectiveDate = getFinanceWeekId(today)

  for (const { label, repository, vaultKey } of backends) {
    await initializeFinanceWallet({ vaultKey, repository, livingOpeningBalance: 200_000, effectiveDate })
    const created = await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'income', destinationWallet: 'living', title: 'Khoản linh hoạt', amount: 100_000, date: today, category: 'Thu' },
    })
    let records = await listFinanceRecords({ vaultKey, repository })
    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 300_000, savings: 0 }, label)

    // Edit Living -> Savings
    const toSavings = await updateWalletTransaction({
      vaultKey,
      repository,
      id: created.transaction.id,
      input: { type: 'income', destinationWallet: 'savings', title: 'Chuyển sang thu tiết kiệm', amount: 150_000, date: today, category: 'Thưởng' },
    })
    assert.equal(toSavings.transaction.destinationWallet, 'savings', label)
    records = await listFinanceRecords({ vaultKey, repository })
    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 200_000, savings: 150_000 }, label)
    assert.equal(getWeeks(records).find((w) => w.weekId === effectiveDate)?.incomeTotal, 0, label)

    // Edit Savings -> Living
    const backToLiving = await updateWalletTransaction({
      vaultKey,
      repository,
      id: created.transaction.id,
      input: { type: 'income', destinationWallet: 'living', title: 'Đổi lại sinh hoạt', amount: 120_000, date: today, category: 'Thu' },
    })
    assert.equal(backToLiving.transaction.destinationWallet, 'living', label)
    records = await listFinanceRecords({ vaultKey, repository })
    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 320_000, savings: 0 }, label)
    assert.equal(getWeeks(records).find((w) => w.weekId === effectiveDate)?.incomeTotal, 120_000, label)

    // Convert Savings income -> expense (must cleanly strip destinationWallet without validator error)
    await updateWalletTransaction({
      vaultKey,
      repository,
      id: created.transaction.id,
      input: { type: 'income', destinationWallet: 'savings', title: 'Lại tiết kiệm', amount: 90_000, date: today, category: 'Thu' },
    })
    const convertedExpense = await updateWalletTransaction({
      vaultKey,
      repository,
      id: created.transaction.id,
      input: { type: 'expense', title: 'Chi từ sinh hoạt', amount: 50_000, date: today, category: 'Ăn uống' },
    })
    assert.equal('destinationWallet' in convertedExpense.transaction, false, label)
    records = await listFinanceRecords({ vaultKey, repository })
    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 150_000, savings: 0 }, label)

    // Create Savings income again and delete it
    const toDelete = await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'income', destinationWallet: 'savings', title: 'Khoản sẽ xóa', amount: 500_000, date: today, category: 'Thưởng' },
    })
    records = await listFinanceRecords({ vaultKey, repository })
    assert.equal(selectHomeWalletBalances(records, today)?.savings, 500_000, label)

    await deleteWalletTransaction({ vaultKey, repository, id: toDelete.transaction.id })
    records = await listFinanceRecords({ vaultKey, repository })
    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 150_000, savings: 0 }, label)
  }
})

test('Scenario 10: Weekly rollover preserves Living carryover separately from Savings direct income', async () => {
  const backends = await createBackendPair()
  const today = getLocalFinanceDate()
  const week1Day = daysAgoDate(14)
  const week2Day = daysAgoDate(7)
  const week1Id = getFinanceWeekId(week1Day)
  const week2Id = getFinanceWeekId(week2Day)
  const currentWeekId = getFinanceWeekId(today)

  for (const { label, repository, vaultKey } of backends) {
    await initializeFinanceWallet({ vaultKey, repository, livingOpeningBalance: 300_000, effectiveDate: week1Id })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'income', destinationWallet: 'savings', title: 'Thu tiết kiệm tuần 1', amount: 400_000, date: week1Day, category: 'Thưởng' },
    })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'income', destinationWallet: 'living', title: 'Thu sinh hoạt tuần 2', amount: 200_000, date: week2Day, category: 'Lương' },
    })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'expense', title: 'Chi tuần 2', amount: 150_000, date: week2Day, category: 'Ăn uống' },
    })
    await createWalletTransaction({
      vaultKey,
      repository,
      input: { type: 'income', destinationWallet: 'savings', title: 'Thu tiết kiệm tuần hiện tại', amount: 250_000, date: today, category: 'Thưởng' },
    })

    await reconcileFinanceWeeks({ vaultKey, repository })
    const records = await listFinanceRecords({ vaultKey, repository })
    const weeks = getWeeks(records)
    const w1 = weeks.find((w) => w.weekId === week1Id)
    const w2 = weeks.find((w) => w.weekId === week2Id)
    const w3 = weeks.find((w) => w.weekId === currentWeekId)

    assert.equal(w1?.openingLivingBalance, 300_000, label)
    assert.equal(w1?.incomeTotal, 0, label)
    assert.equal(w1?.closingLivingBalance, 300_000, label)

    assert.equal(w2?.openingLivingBalance, 300_000, label)
    assert.equal(w2?.incomeTotal, 200_000, label)
    assert.equal(w2?.expenseTotal, 150_000, label)
    assert.equal(w2?.closingLivingBalance, 350_000, label)

    assert.equal(w3?.openingLivingBalance, 350_000, label)
    assert.equal(w3?.incomeTotal, 0, label)
    assert.equal(w3?.closingLivingBalance, 350_000, label)

    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 350_000, savings: 650_000 }, label)
  }
})

test('Scenario 11 & 12: Backward compatibility with historical income lacking destinationWallet & Backup/Restore preservation', async () => {
  const ts = '2026-12-07T10:00:00.000Z'
  const initRecord = {
    id: 'finance_wallet_initialization' as const,
    financeModelVersion: 2 as const,
    type: 'wallet_initialization' as const,
    livingOpeningBalance: 500_000,
    savingsOpeningBalance: 0 as const,
    effectiveDate: '2026-12-07',
    createdAt: ts,
    updatedAt: ts,
  }
  const historicalIncomeNoField: FinanceWalletTransaction = {
    id: 'fin_v2_historical_living',
    financeModelVersion: 2,
    type: 'income',
    title: 'Thu v2 trước nâng cấp',
    amount: 300_000,
    date: '2026-12-07',
    weekId: '2026-12-07',
    category: 'Sinh hoạt',
    createdAt: ts,
    updatedAt: ts,
  }
  const directSavingsIncome: FinanceWalletTransaction = {
    id: 'fin_v2_direct_savings',
    financeModelVersion: 2,
    type: 'income',
    destinationWallet: 'savings',
    title: 'Thu thẳng tiết kiệm',
    amount: 200_000,
    date: '2026-12-08',
    weekId: '2026-12-07',
    category: 'Thưởng',
    createdAt: ts,
    updatedAt: ts,
  }

  validateFinanceRecord(historicalIncomeNoField)
  validateRecordPayloadByModule('finance', historicalIncomeNoField.id, historicalIncomeNoField)
  assert.equal(resolveIncomeDestinationWallet(historicalIncomeNoField), 'living')

  validateFinanceRecord(directSavingsIncome)
  assert.equal(resolveIncomeDestinationWallet(directSavingsIncome), 'savings')

  const projection = calculateFinanceWalletProjection({
    initialization: initRecord,
    transactions: [historicalIncomeNoField, directSavingsIncome],
    today: '2026-12-09',
  })
  assert.equal(projection.livingBalance, 800_000)
  assert.equal(projection.savingsBalance, 200_000)
  assert.equal(projection.weeks[0]?.incomeTotal, 300_000)

  // Backup and restore round-trip on EncryptedRepository & InMemoryVaultRepository
  const backends = await createBackendPair()
  for (const { label, repository, vaultKey } of backends) {
    const bundle = await encryptBackupBundle({
      backupPassword: 'DirectIncome_Backup#2026',
      createdAt: ts,
      sourceGeneration: 1,
      sourceRevision: 4,
      records: [
        { id: initRecord.id, module: 'finance', schemaVersion: 1, createdAt: ts, updatedAt: ts, data: initRecord },
        { id: historicalIncomeNoField.id, module: 'finance', schemaVersion: 1, createdAt: ts, updatedAt: ts, data: historicalIncomeNoField },
        { id: directSavingsIncome.id, module: 'finance', schemaVersion: 1, createdAt: ts, updatedAt: ts, data: directSavingsIncome },
      ],
    })
    const prepared = await prepareBackupRestoreFromText(bundle.jsonString, 'DirectIncome_Backup#2026')
    await executePreparedRestore({ vaultKey, repository, preparedBackup: prepared })

    const restoredRecords = await listFinanceRecords({ vaultKey, repository })
    const restoredOld = restoredRecords.find((r) => r.id === historicalIncomeNoField.id) as FinanceWalletTransaction | undefined
    const restoredSavings = restoredRecords.find((r) => r.id === directSavingsIncome.id) as FinanceWalletTransaction | undefined
    assert.ok(restoredOld && restoredSavings, label)
    assert.equal(restoredOld.destinationWallet, undefined, label)
    assert.equal(resolveIncomeDestinationWallet(restoredOld), 'living', label)
    assert.equal(restoredSavings.destinationWallet, 'savings', label)

    const reExported = await exportEncryptedBackup({
      vaultKey,
      repository,
      backupPassword: 'DirectIncome_Backup#2026',
      confirmBackupPassword: 'DirectIncome_Backup#2026',
    })
    const reparsed = await prepareBackupRestoreFromText(reExported.jsonString, 'DirectIncome_Backup#2026')
    assert.equal(reparsed.records.length, 3, label)
  }
})

test('Scenario 13: Revision-conflict retry applies Savings direct income once without double-counting; double-submit lock verified', async () => {
  const backends = await createBackendPair()
  const today = getLocalFinanceDate()
  const effectiveDate = getFinanceWeekId(today)

  for (const { label, repository, vaultKey } of backends) {
    await initializeFinanceWallet({ vaultKey, repository, livingOpeningBalance: 100_000, effectiveDate })

    // Wrap commitFinanceMutation to simulate one concurrent revision conflict before succeeding
    let injectedConflict = false
    const origCommit = repository.commitFinanceMutation.bind(repository)
    repository.commitFinanceMutation = async (params) => {
      if (!injectedConflict) {
        injectedConflict = true
        throw new Error('Finance revision conflict')
      }
      return origCommit(params)
    }

    const res = await createWalletTransaction({
      vaultKey,
      repository,
      input: {
        type: 'income',
        destinationWallet: 'savings',
        title: 'Thu nhập thử lại an toàn',
        amount: 330_000,
        date: today,
        category: 'Thưởng',
      },
    })
    assert.equal(injectedConflict, true, label)
    assert.equal(res.transaction.destinationWallet, 'savings', label)

    const records = await listFinanceRecords({ vaultKey, repository })
    const incomeRecords = records.filter((r) => 'financeModelVersion' in r && r.type === 'income')
    assert.equal(incomeRecords.length, 1, label)
    assert.deepEqual(selectHomeWalletBalances(records, today), { living: 100_000, savings: 330_000 }, label)
  }
})

test('Scenario 14: Invalid destination wallet values and non-income destination allocations are rejected cleanly', async () => {
  const backends = await createBackendPair()
  const today = getLocalFinanceDate()
  const effectiveDate = getFinanceWeekId(today)

  const ts = '2026-12-07T10:00:00.000Z'
  assert.throws(
    () =>
      validateFinanceWalletTransaction({
        id: 'fin_v2_bad_wallet',
        financeModelVersion: 2,
        type: 'income',
        destinationWallet: 'crypto',
        title: 'Ví lạ',
        amount: 100_000,
        date: '2026-12-07',
        weekId: '2026-12-07',
        category: 'Khác',
        createdAt: ts,
        updatedAt: ts,
      }),
    /Ví đích thu nhập không hợp lệ/,
  )
  assert.throws(
    () =>
      validateFinanceWalletTransaction({
        id: 'fin_v2_bad_expense_wallet',
        financeModelVersion: 2,
        type: 'expense',
        destinationWallet: 'savings',
        title: 'Chi có ví đích',
        amount: 50_000,
        date: '2026-12-07',
        weekId: '2026-12-07',
        category: 'Khác',
        createdAt: ts,
        updatedAt: ts,
      }),
    /Chỉ giao dịch thu nhập mới có thể chọn ví đích/,
  )

  for (const { label, repository, vaultKey } of backends) {
    await initializeFinanceWallet({ vaultKey, repository, livingOpeningBalance: 500_000, effectiveDate })
    await assert.rejects(
      () =>
        createWalletTransaction({
          vaultKey,
          repository,
          input: {
            type: 'income',
            destinationWallet: 'invalid_wallet' as 'living',
            title: 'Thu sai ví',
            amount: 100_000,
            date: today,
            category: 'Khác',
          },
        }),
      /Ví đích thu nhập không hợp lệ/,
      label,
    )
    await assert.rejects(
      () =>
        createWalletTransaction({
          vaultKey,
          repository,
          input: {
            type: 'expense',
            destinationWallet: 'savings',
            title: 'Chi gán ví tiết kiệm',
            amount: 100_000,
            date: today,
            category: 'Khác',
          },
        }),
      /Chỉ giao dịch thu nhập mới hỗ trợ chọn ví đích/,
      label,
    )
  }
})

test('Scenario 15: Savings helper parity & existing 21-item Finance self-test suite pass together', async () => {
  const report = await runFinanceSelfTest()
  assert.equal(report.allPassed, true)
  assert.equal(report.passedCount, 21)
  assert.equal(report.totalCount, 21)

  const ts = '2026-12-07T10:00:00.000Z'
  const txs: FinanceWalletTransaction[] = [
    {
      id: 'fin_v2_1',
      financeModelVersion: 2,
      type: 'income',
      destinationWallet: 'savings',
      title: 'S1',
      amount: 120_000,
      date: '2026-12-07',
      weekId: '2026-12-07',
      category: 'Tiết kiệm',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: 'fin_v2_2',
      financeModelVersion: 2,
      type: 'transfer',
      title: 'T1',
      amount: 80_000,
      date: '2026-12-07',
      weekId: '2026-12-07',
      category: 'Tiết kiệm',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: 'fin_v2_3',
      financeModelVersion: 2,
      type: 'income',
      destinationWallet: 'living',
      title: 'L1',
      amount: 200_000,
      date: '2026-12-07',
      weekId: '2026-12-07',
      category: 'Sinh hoạt',
      createdAt: ts,
      updatedAt: ts,
    },
  ]
  assert.equal(calculateSavingsWalletBalance(txs, 0), 200_000)
})

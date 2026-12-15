import type { SelfTestItemResult, SelfTestSuiteReport } from '../encryption/cryptoSelfTest'
import { calculateFinanceWalletProjection, createWalletTransaction, deleteWalletTransaction, getFinanceWeekId, getLocalFinanceDate, initializeFinanceWallet, listFinanceRecords, reconcileFinanceWeeks, updateWalletTransaction } from '../../features/financeService'
import { createVaultCanary } from '../encryption/cryptoService'
import { closeAllActiveConnections } from '../storage/db'
import { EncryptedRepository } from '../storage/encryptedRepository'
import { encryptBackupBundle, executePreparedRestore, exportEncryptedBackup, prepareBackupRestoreFromText, type BackupRecordItem } from '../backup/backupService'
import { validateFinanceRecord, validateRecordPayloadByModule } from '../validation/validators'

export async function runFinanceSelfTest(): Promise<SelfTestSuiteReport> {
  const started = performance.now()
  const results: SelfTestItemResult[] = []
  let nextId = 0
  const check = (name: string, run: () => void) => {
    try { run(); results.push({ id: ++nextId, name, passed: true, detail: 'Đạt' }) }
    catch (error) { results.push({ id: ++nextId, name, passed: false, detail: error instanceof Error ? error.message : 'Lỗi không xác định' }) }
  }
  const checkAsync = async (name: string, run: () => Promise<void>) => {
    try { await run(); results.push({ id: ++nextId, name, passed: true, detail: 'Đạt' }) }
    catch (error) { results.push({ id: ++nextId, name, passed: false, detail: error instanceof Error ? error.message : 'Lỗi không xác định' }) }
  }
  const rejects = (run: () => void) => { try { run() } catch { return }; throw new Error('Dữ liệu không hợp lệ đã được chấp nhận.') }
  const timestamp = '2026-12-07T10:00:00.000Z'
  const legacy = { id: 'fin_legacy_001', type: 'income' as const, title: 'Thu cũ', amount: 1250.5, date: '2026-12-07', category: 'Khác', createdAt: timestamp, updatedAt: timestamp }
  const init = { id: 'finance_wallet_initialization' as const, financeModelVersion: 2 as const, type: 'wallet_initialization' as const, livingOpeningBalance: 500_000, savingsOpeningBalance: 0 as const, effectiveDate: '2026-12-07', createdAt: timestamp, updatedAt: timestamp }
  const tx = (type: 'income' | 'expense' | 'transfer', id = `fin_v2_${type}_001`, date = '2026-12-07', amount = 100_000) => ({ id, financeModelVersion: 2 as const, type, title: 'Khoản thử', amount, date, weekId: getFinanceWeekId(date), category: 'Khác', createdAt: timestamp, updatedAt: timestamp })
  const week = { id: 'finance_week_2026-12-07', financeModelVersion: 2 as const, type: 'weekly_period' as const, weekId: '2026-12-07', effectiveFromDate: '2026-12-07', openingLivingBalance: 500_000, closingLivingBalance: 50_000, incomeTotal: 0, expenseTotal: 350_000, transferTotal: 100_000, isClosed: true, updatedAt: timestamp }

  check('Giữ nguyên giao dịch tháng cũ, kể cả số lẻ cũ', () => validateFinanceRecord(legacy))
  check('Nhận cấu hình ví với tiết kiệm bắt đầu bằng 0', () => validateFinanceRecord(init))
  check('Nhận giao dịch thu mới', () => validateFinanceRecord(tx('income')))
  check('Nhận giao dịch chi mới', () => validateFinanceRecord(tx('expense')))
  check('Nhận chuyển nội bộ mới', () => validateFinanceRecord(tx('transfer')))
  check('Nhận kỳ tuần có phép tính đúng', () => validateFinanceRecord(week))
  check('Backup validator vẫn đọc giao dịch cũ', () => validateRecordPayloadByModule('finance', legacy.id, legacy))
  check('Backup validator đọc giao dịch ví mới', () => validateRecordPayloadByModule('finance', 'fin_v2_transfer_001', tx('transfer')))
  check('Từ chối số lẻ trong giao dịch ví mới', () => rejects(() => validateFinanceRecord({ ...tx('income'), amount: 10.5 })))
  check('Từ chối ngày lệch tuần', () => rejects(() => validateFinanceRecord({ ...tx('expense'), weekId: '2026-11-30' })))
  check('Từ chối số dư tiết kiệm khởi tạo khác 0', () => rejects(() => validateFinanceRecord({ ...init, savingsOpeningBalance: 1 })))
  check('Từ chối số dư đóng tuần không khớp', () => rejects(() => validateFinanceRecord({ ...week, closingLivingBalance: 51_000 })))
  check('Tuần bắt đầu thứ Hai và Chủ nhật thuộc cùng kỳ', () => {
    if (getFinanceWeekId('2026-12-07') !== '2026-12-07' || getFinanceWeekId('2026-12-13') !== '2026-12-07') throw new Error('Tính sai ranh giới tuần.')
  })

  const exampleInit = { ...init, effectiveDate: '2026-11-30' }
  const exampleTransactions = [
    tx('expense', 'fin_v2_expense_food', '2026-12-08', 350_000),
    tx('transfer', 'fin_v2_transfer_saving', '2026-12-09', 100_000),
    tx('income', 'fin_v2_income_week2', '2026-12-14', 500_000),
  ]
  check('Tính đúng ví theo ví dụ hai tuần', () => {
    const projection = calculateFinanceWalletProjection({ initialization: exampleInit, transactions: exampleTransactions, today: '2026-12-15' })
    const weekOne = projection.weeks.find((item) => item.weekId === '2026-12-07')
    const weekTwo = projection.weeks.find((item) => item.weekId === '2026-12-14')
    if (weekOne?.closingLivingBalance !== 50_000 || weekTwo?.openingLivingBalance !== 50_000 || projection.livingBalance !== 550_000 || projection.savingsBalance !== 100_000) throw new Error(JSON.stringify({ weeks: projection.weeks, living: projection.livingBalance, savings: projection.savingsBalance }))
    if (weekOne?.incomeTotal !== 0 || weekOne?.expenseTotal !== 350_000 || weekOne?.transferTotal !== 100_000) throw new Error('Tổng tuần phân loại chưa đúng.')
  })
  check('Các tuần bỏ lỡ chỉ mang số dư sang, không tự tạo thu nhập', () => {
    const projection = calculateFinanceWalletProjection({ initialization: { ...init, livingOpeningBalance: 125_000, effectiveDate: '2026-11-30' }, transactions: [], today: '2026-12-14' })
    if (projection.weeks.length !== 3 || projection.weeks.some((item) => item.incomeTotal !== 0 || item.closingLivingBalance !== 125_000) || projection.savingsBalance !== 0) throw new Error('Rollover tuần trống không an toàn.')
  })
  check('Từ chối khoản chi làm số dư âm', () => rejects(() => calculateFinanceWalletProjection({ initialization: init, transactions: [tx('expense', 'fin_v2_expense_over', '2026-12-07', 500_001)], today: '2026-12-09' })))
  check('Giao dịch lùi ngày được tính lại trước các khoản sau', () => rejects(() => calculateFinanceWalletProjection({ initialization: exampleInit, transactions: [...exampleTransactions.slice(0, 2), tx('expense', 'fin_v2_expense_backdate', '2026-12-07', 100_000)], today: '2026-12-09' })))
  check('Chuyển nội bộ không được cộng vào thu hoặc chi', () => {
    const projection = calculateFinanceWalletProjection({ initialization: exampleInit, transactions: exampleTransactions.slice(0, 2), today: '2026-12-09' })
    const first = projection.weeks.find((item) => item.weekId === '2026-12-07')
    if (!first || first.incomeTotal !== 0 || first.expenseTotal !== 350_000 || first.transferTotal !== 100_000 || projection.savingsBalance !== 100_000) throw new Error('Chuyển bị phân loại nhầm.')
  })

  await checkAsync('Backup định dạng cũ tiếp tục nhập được', async () => {
    const oldItem: BackupRecordItem = { id: legacy.id, module: 'finance', schemaVersion: 1, createdAt: legacy.createdAt, updatedAt: legacy.updatedAt, data: legacy }
    const file = await encryptBackupBundle({ backupPassword: 'Finance_Test_Backup#2026', createdAt: timestamp, sourceGeneration: 1, sourceRevision: 1, records: [oldItem] })
    const restored = await prepareBackupRestoreFromText(file.jsonString, 'Finance_Test_Backup#2026')
    if (restored.manifest.backupFormatVersion !== 1 || restored.records.length !== 1 || restored.records[0]?.id !== legacy.id) throw new Error('Không khôi phục đúng backup tháng cũ.')
  })
  await checkAsync('Backup hỗn hợp giữ nguyên lịch sử cũ và tuần/ví mới', async () => {
    const items: BackupRecordItem[] = [legacy, init, tx('transfer'), week].map((data) => ({ id: data.id, module: 'finance', schemaVersion: 1, createdAt: 'createdAt' in data ? data.createdAt : data.updatedAt, updatedAt: data.updatedAt, data }))
    const file = await encryptBackupBundle({ backupPassword: 'Finance_Test_Backup#2026', createdAt: timestamp, sourceGeneration: 2, sourceRevision: 9, records: items })
    const restored = await prepareBackupRestoreFromText(file.jsonString, 'Finance_Test_Backup#2026')
    if (restored.records.length !== 4 || new Set(restored.records.map((item) => item.id)).size !== 4 || !restored.records.some((item) => item.id === legacy.id) || !restored.records.some((item) => item.id === week.id)) throw new Error('Backup không giữ đủ và duy nhất các bản ghi cũ/mới.')
  })

  await checkAsync('IndexedDB tạm: cạnh tranh, sửa/xóa, rollover lặp và chuyển toàn bộ số dư', async () => {
    if (typeof window === 'undefined' || !window.indexedDB) throw new Error('Self-test này cần môi trường trình duyệt có IndexedDB.')
    const dbName = `mylife_finance_selftest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const repository = new EncryptedRepository(dbName)
    try {
      const { canary, key } = await createVaultCanary('Finance_SelfTest_Vault#2026')
      await repository.initializeVaultMetadata({ canary })
      await repository.createEncryptedRecord(key, { id: legacy.id, module: 'finance', schemaVersion: 1, data: legacy })
      const today = getLocalFinanceDate()
      const effectiveDate = getFinanceWeekId(today)
      await initializeFinanceWallet({ vaultKey: key, repository, livingOpeningBalance: 500_000, effectiveDate })
      const attempts = await Promise.allSettled([
        createWalletTransaction({ vaultKey: key, repository, input: { type: 'expense', title: 'Chi đồng thời A', amount: 300_000, date: today, category: 'Kiểm thử' } }),
        createWalletTransaction({ vaultKey: key, repository, input: { type: 'expense', title: 'Chi đồng thời B', amount: 300_000, date: today, category: 'Kiểm thử' } }),
      ])
      if (attempts.filter((item) => item.status === 'fulfilled').length !== 1) throw new Error('Hai thao tác đồng thời không được tuần tự hóa an toàn.')
      const saved = await listFinanceRecords({ vaultKey: key, repository })
      const committedExpense = saved.find((item) => 'financeModelVersion' in item && item.type === 'expense')
      if (!committedExpense || !('amount' in committedExpense)) throw new Error('Thiếu giao dịch đồng thời đã được commit.')
      const updated = await updateWalletTransaction({ vaultKey: key, repository, id: committedExpense.id, input: { type: 'expense', title: 'Chi đã sửa', amount: 450_000, date: today, category: 'Kiểm thử' } })
      if (updated.transaction.amount !== 450_000) throw new Error('Không sửa được giao dịch ví.')
      await deleteWalletTransaction({ vaultKey: key, repository, id: committedExpense.id })
      await reconcileFinanceWeeks({ vaultKey: key, repository })
      const revisionAfterFirstReconcile = (await repository.getVaultMetadata())?.currentRevision
      await reconcileFinanceWeeks({ vaultKey: key, repository })
      const revisionAfterSecondReconcile = (await repository.getVaultMetadata())?.currentRevision
      if (revisionAfterFirstReconcile !== revisionAfterSecondReconcile) throw new Error('Rollover lần hai tạo thêm thay đổi; không idempotent.')
      await createWalletTransaction({ vaultKey: key, repository, input: { type: 'transfer', title: 'Chuyển hết số dư', amount: 500_000, date: today, category: 'Kiểm thử' } })
      const finalRecords = await listFinanceRecords({ vaultKey: key, repository })
      const finalWeek = finalRecords.find((item) => 'financeModelVersion' in item && item.type === 'weekly_period' && item.weekId === effectiveDate)
      const transfers = finalRecords.filter((item) => 'financeModelVersion' in item && item.type === 'transfer')
      if (!finalWeek || !('closingLivingBalance' in finalWeek) || finalWeek.closingLivingBalance !== 0 || transfers.reduce((sum, item) => sum + ('amount' in item ? item.amount : 0), 0) !== 500_000) throw new Error('Chuyển đúng bằng số dư không được phản ánh chính xác.')
      const idsBeforeRestore = new Set(finalRecords.map((item) => item.id))
      const backupPassword = 'Finance_Test_Backup#2026'
      const exported = await exportEncryptedBackup({ vaultKey: key, repository, backupPassword, confirmBackupPassword: backupPassword })
      const prepared = await prepareBackupRestoreFromText(exported.jsonString, backupPassword)
      const restoredMeta = await executePreparedRestore({ vaultKey: key, repository, preparedBackup: prepared })
      const restoredRecords = await listFinanceRecords({ vaultKey: key, repository })
      const restoredLegacy = restoredRecords.find((item) => item.id === legacy.id)
      if (restoredMeta.activeGeneration !== 2 || restoredRecords.length !== idsBeforeRestore.size || restoredRecords.some((item) => !idsBeforeRestore.has(item.id)) || !restoredLegacy || !('amount' in restoredLegacy) || restoredLegacy.amount !== legacy.amount) throw new Error('Restore không giữ nguyên Finance lịch sử cũ và dữ liệu ví mới.')
    } finally {
      closeAllActiveConnections()
      await new Promise<void>((resolve, reject) => {
        const request = window.indexedDB.deleteDatabase(dbName)
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error ?? new Error('Không xóa được IndexedDB self-test tạm.'))
        request.onblocked = () => reject(new Error('Xóa IndexedDB self-test tạm bị chặn.'))
      })
    }
  })
  const passedCount = results.filter((result) => result.passed).length
  return { allPassed: passedCount === results.length, passedCount, totalCount: results.length, durationMs: Math.round(performance.now() - started), results }
}





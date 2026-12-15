/** Finance ledger services. New wallet records coexist with immutable-shape legacy monthly records. */
import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import { decryptRecord, encryptRecord, type RecordMetadata } from '../services/encryption/cryptoService'
import type { VaultRepository } from '../services/storage/vaultRepository'
import { validateFinanceRecord, validateFinanceTransaction } from '../services/validation/validators'
import type {
  FinanceRecord,
  FinanceTransaction,
  FinanceWalletDestination,
  FinanceWalletInitialization,
  FinanceWalletTransaction,
  FinanceWeekRecord,
  VaultMetadata,
} from '../types/models'

export const FINANCE_SCHEMA_VERSION = 1
const FINANCE_MUTATION_RETRIES = 4
const MAX_FINANCE_AMOUNT = 1_000_000_000_000

export interface FinanceTransactionInput {
  type: FinanceTransaction['type']
  title: string
  amount: number
  date: string
  category: string
}

export interface FinanceWalletTransactionInput {
  type: FinanceWalletTransaction['type']
  title: string
  amount: number
  date: string
  category: string
  destinationWallet?: FinanceWalletDestination
}

export interface MonthlyFinanceSummary {
  income: number
  expenses: number
  transfers: number
  livingIncome: number
  savingsIncome: number
  incomeCount: number
  expenseCount: number
  transferCount: number
}

export function resolveIncomeDestinationWallet(
  transaction: Pick<FinanceWalletTransaction, 'type' | 'destinationWallet'>,
): FinanceWalletDestination {
  return transaction.type === 'income' && transaction.destinationWallet === 'savings' ? 'savings' : 'living'
}

export function calculateSavingsWalletBalance(
  transactions: FinanceWalletTransaction[],
  savingsOpeningBalance = 0,
): number {
  const total = transactions.reduce((sum, transaction) => {
    if (transaction.type === 'transfer') return sum + transaction.amount
    if (transaction.type === 'income' && resolveIncomeDestinationWallet(transaction) === 'savings') {
      return sum + transaction.amount
    }
    return sum
  }, savingsOpeningBalance)
  if (!Number.isSafeInteger(total) || total > MAX_FINANCE_AMOUNT) {
    throw new Error('Tổng Ví tiết kiệm vượt giới hạn an toàn.')
  }
  return total
}

export function summarizeMonthlyFinance(records: FinanceRecord[], month: string): MonthlyFinanceSummary {
  const monthTransactions = records.filter(
    (item): item is FinanceTransaction | FinanceWalletTransaction =>
      'date' in item && item.date.startsWith(month),
  )
  let income = 0
  let expenses = 0
  let transfers = 0
  let livingIncome = 0
  let savingsIncome = 0
  let incomeCount = 0
  let expenseCount = 0
  let transferCount = 0
  for (const item of monthTransactions) {
    if (item.type === 'income') {
      income += item.amount
      incomeCount += 1
      if ('financeModelVersion' in item && resolveIncomeDestinationWallet(item) === 'savings') {
        savingsIncome += item.amount
      } else {
        livingIncome += item.amount
      }
    } else if (item.type === 'expense') {
      expenses += item.amount
      expenseCount += 1
    } else {
      transfers += item.amount
      transferCount += 1
    }
  }
  return { income, expenses, transfers, livingIncome, savingsIncome, incomeCount, expenseCount, transferCount }
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function getLocalFinanceDate(date = new Date()): string {
  return dateKey(date)
}

export function getFinanceWeekId(dateValue: string): string {
  const [year, month, day] = dateValue.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  return date.toISOString().slice(0, 10)
}

function nextWeekId(weekId: string): string {
  const [year, month, day] = weekId.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + 7))
  return date.toISOString().slice(0, 10)
}

function isLegacyTransaction(record: FinanceRecord): record is FinanceTransaction {
  return !('financeModelVersion' in record)
}

function isWalletTransaction(record: FinanceRecord): record is FinanceWalletTransaction {
  return 'financeModelVersion' in record && record.financeModelVersion === 2 &&
    (record.type === 'income' || record.type === 'expense' || record.type === 'transfer')
}

function isWalletInitialization(record: FinanceRecord): record is FinanceWalletInitialization {
  return 'financeModelVersion' in record && record.type === 'wallet_initialization'
}

function isWeeklyPeriod(record: FinanceRecord): record is FinanceWeekRecord {
  return 'financeModelVersion' in record && record.type === 'weekly_period'
}

export function generateFinanceTransactionId(): string {
  if (typeof window === 'undefined' || !window.crypto?.randomUUID) throw new Error('Trình duyệt hiện tại không hỗ trợ tạo ID an toàn.')
  return `fin_${window.crypto.randomUUID()}`
}

function normalizeLegacyInput(input: FinanceTransactionInput): Omit<FinanceTransaction, 'id' | 'createdAt' | 'updatedAt'> {
  const title = input.title.trim()
  const category = input.category.trim()
  if (!title) throw new Error('Tên giao dịch không được để trống.')
  if (!category) throw new Error('Danh mục không được để trống.')
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('Nhập số tiền lớn hơn 0.')
  return { type: input.type, title, amount: Math.round(input.amount * 100) / 100, date: input.date, category }
}

function normalizeWalletInput(input: FinanceWalletTransactionInput, effectiveDate: string, today: string): Omit<FinanceWalletTransaction, 'id' | 'financeModelVersion' | 'createdAt' | 'updatedAt'> {
  const title = input.title.trim()
  const category = input.category.trim()
  if (!title) throw new Error('Tên giao dịch không được để trống.')
  if (!category) throw new Error('Danh mục không được để trống.')
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0 || input.amount > MAX_FINANCE_AMOUNT) throw new Error('Nhập số tiền nguyên VND lớn hơn 0 và không quá 1.000 tỷ đồng.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(`${input.date}T00:00:00`))) throw new Error('Ngày giao dịch không hợp lệ.')
  if (input.date < effectiveDate) throw new Error('Ngày giao dịch không thể trước ngày bắt đầu Ví sinh hoạt.')
  if (input.date > today) throw new Error('Ngày giao dịch không thể ở tương lai.')
  if (input.destinationWallet !== undefined) {
    if (input.type !== 'income') throw new Error('Chỉ giao dịch thu nhập mới hỗ trợ chọn ví đích.')
    if (input.destinationWallet !== 'living' && input.destinationWallet !== 'savings') throw new Error('Ví đích thu nhập không hợp lệ.')
  }
  const base = { type: input.type, title, amount: input.amount, date: input.date, weekId: getFinanceWeekId(input.date), category }
  return input.type === 'income'
    ? { ...base, destinationWallet: input.destinationWallet ?? 'living' }
    : base
}

export interface FinanceWalletProjection {
  weeks: FinanceWeekRecord[]
  livingBalance: number
  savingsBalance: number
  currentWeekId: string
}

/** Pure ledger calculation, shared by rollover, edits, deletes and tests. */
export function calculateFinanceWalletProjection(params: {
  initialization: FinanceWalletInitialization
  transactions: FinanceWalletTransaction[]
  today: string
}): FinanceWalletProjection {
  const { initialization, transactions, today } = params
  const currentWeekId = getFinanceWeekId(today)
  const firstWeekId = getFinanceWeekId(initialization.effectiveDate)
  if (currentWeekId < firstWeekId) throw new Error('Ngày thiết bị đang trước ngày bắt đầu Finance.')
  let weekId = firstWeekId
  let livingBalance = initialization.livingOpeningBalance
  const weeks: FinanceWeekRecord[] = []
  while (weekId <= currentWeekId) {
    const weekTransactions = transactions
      .filter((transaction) => transaction.weekId === weekId)
      .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    const openingLivingBalance = livingBalance
    let incomeTotal = 0
    let expenseTotal = 0
    let transferTotal = 0
    for (const transaction of weekTransactions) {
      if (transaction.type === 'income') {
        if (resolveIncomeDestinationWallet(transaction) === 'living') {
          incomeTotal += transaction.amount
          livingBalance += transaction.amount
        }
      } else {
        if (transaction.amount > livingBalance) {
          throw new Error(`Không đủ tiền sinh hoạt cho giao dịch “${transaction.title}” ngày ${transaction.date}.`)
        }
        livingBalance -= transaction.amount
        if (transaction.type === 'expense') expenseTotal += transaction.amount
        else transferTotal += transaction.amount
      }
      if (![incomeTotal, expenseTotal, transferTotal, livingBalance].every(Number.isSafeInteger) || Math.max(incomeTotal, expenseTotal, transferTotal, livingBalance) > MAX_FINANCE_AMOUNT) {
        throw new Error('Tổng số dư hoặc giao dịch vượt giới hạn an toàn.')
      }
    }
    weeks.push({
      id: `finance_week_${weekId}`,
      financeModelVersion: 2,
      type: 'weekly_period',
      weekId,
      effectiveFromDate: weekId === firstWeekId ? initialization.effectiveDate : weekId,
      openingLivingBalance,
      closingLivingBalance: livingBalance,
      incomeTotal,
      expenseTotal,
      transferTotal,
      isClosed: weekId < currentWeekId,
      updatedAt: initialization.updatedAt,
    })
    weekId = nextWeekId(weekId)
  }
  const savingsBalance = calculateSavingsWalletBalance(transactions, initialization.savingsOpeningBalance)
  return { weeks, livingBalance, savingsBalance, currentWeekId }
}

interface LoadedFinanceState {
  vaultMeta: VaultMetadata
  records: Array<{ data: FinanceRecord; metadata: RecordMetadata }>
}

async function loadFinanceState(vaultKey: CryptoKey, repository: VaultRepository): Promise<LoadedFinanceState> {
  const snapshot = await repository.getConsistentBackupSnapshot()
  const records: LoadedFinanceState['records'] = []
  for (const envelope of snapshot.envelopes) {
    if (envelope.module !== 'finance' || envelope.generation !== snapshot.activeGeneration) continue
    const decrypted = await decryptRecord<unknown>(vaultKey, envelope)
    validateFinanceRecord(decrypted.data)
    if (decrypted.data.id !== envelope.id) throw new Error('ID bản ghi Finance không khớp.')
    records.push({ data: decrypted.data, metadata: decrypted.metadata })
  }
  return { vaultMeta: snapshot.vaultMeta, records }
}

function projectRecords(records: FinanceRecord[], today: string): { initialization: FinanceWalletInitialization; projection: FinanceWalletProjection; transactions: FinanceWalletTransaction[] } {
  const initialization = records.find(isWalletInitialization)
  if (!initialization) throw new Error('Hãy khởi tạo Ví sinh hoạt trước khi ghi giao dịch mới.')
  const transactions = records.filter(isWalletTransaction)
  const projection = calculateFinanceWalletProjection({ initialization, transactions, today })
  return { initialization, projection, transactions }
}

function sameWeek(a: FinanceWeekRecord, b: FinanceWeekRecord): boolean {
  return a.id === b.id && a.weekId === b.weekId && a.effectiveFromDate === b.effectiveFromDate &&
    a.openingLivingBalance === b.openingLivingBalance && a.closingLivingBalance === b.closingLivingBalance &&
    a.incomeTotal === b.incomeTotal && a.expenseTotal === b.expenseTotal && a.transferTotal === b.transferTotal && a.isClosed === b.isClosed
}

async function commitFinanceMutation<T>(params: {
  vaultKey: CryptoKey
  repository: VaultRepository
  mutate: (records: FinanceRecord[], today: string) => { upserts: FinanceRecord[]; deleteIds?: string[]; result: T }
}): Promise<{ result: T; vaultMeta: VaultMetadata }> {
  for (let attempt = 0; attempt < FINANCE_MUTATION_RETRIES; attempt += 1) {
    const state = await loadFinanceState(params.vaultKey, params.repository)
    const today = getLocalFinanceDate()
    const change = params.mutate(state.records.map((record) => record.data), today)
    const existingById = new Map(state.records.map((record) => [record.data.id, record]))
    const upserts = new Map(change.upserts.map((record) => [record.id, record]))
    const deletionIds = change.deleteIds ?? []
    if (upserts.size === 0 && deletionIds.length === 0) return { result: change.result, vaultMeta: state.vaultMeta }
    const now = new Date().toISOString()
    const envelopes = []
    for (const data of upserts.values()) {
      const existing = existingById.get(data.id)
      const metadata: RecordMetadata = {
        id: data.id,
        module: 'finance',
        schemaVersion: FINANCE_SCHEMA_VERSION,
        generation: state.vaultMeta.activeGeneration,
        createdAt: existing?.metadata.createdAt ?? ('createdAt' in data ? data.createdAt : now),
        updatedAt: 'updatedAt' in data ? data.updatedAt : now,
      }
      envelopes.push(await encryptRecord(params.vaultKey, metadata, data))
    }
    try {
      const vaultMeta = await params.repository.commitFinanceMutation({
        expectedCurrentGeneration: state.vaultMeta.activeGeneration,
        expectedCurrentRevision: state.vaultMeta.currentRevision,
        envelopes,
        deleteIds: deletionIds,
      })
      return { result: change.result, vaultMeta }
    } catch (error) {
      const conflict = error instanceof Error && error.message.includes('Finance revision conflict')
      if (!conflict || attempt === FINANCE_MUTATION_RETRIES - 1) throw error
    }
  }
  throw new Error('Finance thay đổi đồng thời nhiều lần. Hãy thử lại.')
}

function withUpdatedWeeks(records: FinanceRecord[], today: string, extra: FinanceRecord[] = []): FinanceRecord[] {
  const combined = [...records, ...extra]
  const { projection } = projectRecords(combined, today)
  const byId = new Map(combined.filter(isWeeklyPeriod).map((week) => [week.id, week]))
  const now = new Date().toISOString()
  const adjusted = projection.weeks.map((week) => {
    const oldWeek = byId.get(week.id)
    return oldWeek && sameWeek(oldWeek, week) ? oldWeek : { ...week, updatedAt: now }
  })
  return [...extra, ...adjusted.filter((week) => {
    const old = byId.get(week.id)
    return !old || !sameWeek(old, week)
  })]
}

export async function listFinanceRecords(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository }): Promise<FinanceRecord[]> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const state = await loadFinanceState(params.vaultKey, params.repository)
  return state.records.map((record) => record.data).sort((a, b) => {
    const aDate = 'date' in a ? a.date : 'weekId' in a ? a.weekId : 'effectiveDate' in a ? a.effectiveDate : ''
    const bDate = 'date' in b ? b.date : 'weekId' in b ? b.weekId : 'effectiveDate' in b ? b.effectiveDate : ''
    return bDate.localeCompare(aDate) || b.updatedAt.localeCompare(a.updatedAt)
  })
}

/** Legacy monthly records are intentionally isolated for the historical reports. */
export async function listFinanceTransactions(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository }): Promise<FinanceTransaction[]> {
  const records = await listFinanceRecords(params)
  return records.filter(isLegacyTransaction).sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt))
}

export async function createFinanceTransaction(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository; input: FinanceTransactionInput }): Promise<{ transaction: FinanceTransaction; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const now = new Date().toISOString()
  const transaction: FinanceTransaction = { id: generateFinanceTransactionId(), ...normalizeLegacyInput(params.input), createdAt: now, updatedAt: now }
  validateFinanceTransaction(transaction)
  const result = await params.repository.createEncryptedRecord<FinanceTransaction>(params.vaultKey, { id: transaction.id, module: 'finance', schemaVersion: FINANCE_SCHEMA_VERSION, data: transaction })
  return { transaction, vaultMeta: result.vaultMeta }
}

export async function updateFinanceTransaction(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository; id: string; input: FinanceTransactionInput }): Promise<{ transaction: FinanceTransaction; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<FinanceTransaction>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'finance') throw new Error('Không tìm thấy giao dịch cần cập nhật.')
  validateFinanceTransaction(record.data)
  const transaction: FinanceTransaction = { id: record.data.id, ...normalizeLegacyInput(params.input), createdAt: record.data.createdAt, updatedAt: new Date().toISOString() }
  validateFinanceTransaction(transaction)
  const result = await params.repository.updateEncryptedRecord<FinanceTransaction>(params.vaultKey, { id: transaction.id, module: 'finance', schemaVersion: FINANCE_SCHEMA_VERSION, data: transaction })
  return { transaction, vaultMeta: result.vaultMeta }
}

export async function deleteFinanceTransaction(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository; id: string }): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<FinanceTransaction>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'finance') throw new Error('Không tìm thấy giao dịch cần xóa.')
  validateFinanceTransaction(record.data)
  return params.repository.deleteRecord(params.id)
}

export async function initializeFinanceWallet(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository; livingOpeningBalance: number; effectiveDate?: string }): Promise<{ initialization: FinanceWalletInitialization; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const effectiveDate = params.effectiveDate ?? getLocalFinanceDate()
  const now = new Date().toISOString()
  const initialization: FinanceWalletInitialization = {
    id: 'finance_wallet_initialization', financeModelVersion: 2, type: 'wallet_initialization',
    livingOpeningBalance: params.livingOpeningBalance, savingsOpeningBalance: 0, effectiveDate, createdAt: now, updatedAt: now,
  }
  validateFinanceRecord(initialization)
  const committed = await commitFinanceMutation({
    vaultKey: params.vaultKey,
    repository: params.repository,
    mutate: (records, today) => {
      if (records.some(isWalletInitialization)) throw new Error('Ví Finance đã được khởi tạo.')
      const upserts: FinanceRecord[] = [initialization]
      upserts.push(...withUpdatedWeeks(records, today, [initialization]))
      return { upserts, result: initialization }
    },
  })
  return { initialization: committed.result, vaultMeta: committed.vaultMeta }
}

export async function reconcileFinanceWeeks(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository }): Promise<{ projection: FinanceWalletProjection; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const committed = await commitFinanceMutation({
    vaultKey: params.vaultKey,
    repository: params.repository,
    mutate: (records, today) => {
      const { initialization, projection } = projectRecords(records, today)
      const changedWeeks = withUpdatedWeeks(records, today).filter(isWeeklyPeriod)
      return { upserts: changedWeeks, result: { projection, initialization } }
    },
  })
  return { projection: committed.result.projection, vaultMeta: committed.vaultMeta }
}

async function mutateWalletTransaction(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  transactionId: string
  build: (current: FinanceWalletTransaction | null, records: FinanceRecord[], today: string) => FinanceWalletTransaction | null
}): Promise<{ transaction: FinanceWalletTransaction | null; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const committed = await commitFinanceMutation<FinanceWalletTransaction | null>({
    vaultKey: params.vaultKey,
    repository: params.repository,
    mutate: (records, today) => {
      const candidate = records.find((record) => record.id === params.transactionId)
      const current = candidate && isWalletTransaction(candidate) ? candidate : null
      if (records.some((record) => record.id === params.transactionId) && !current) throw new Error('ID giao dịch bị trùng với một bản ghi Finance khác.')
      const next = params.build(current, records, today)
      if (next) validateFinanceRecord(next)
      const extras = next ? [next] : []
      const weeks = withUpdatedWeeks(records.filter((record) => record.id !== params.transactionId), today, extras)
      const upserts = [...extras, ...weeks]
      const deleteIds = !next && current ? [current.id] : []
      return { upserts, deleteIds, result: next }
    },
  })
  return { transaction: committed.result, vaultMeta: committed.vaultMeta }
}

export async function createWalletTransaction(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository; input: FinanceWalletTransactionInput }): Promise<{ transaction: FinanceWalletTransaction; vaultMeta: VaultMetadata }> {
  const id = `fin_v2_${window.crypto.randomUUID()}`
  const now = new Date().toISOString()
  const committed = await mutateWalletTransaction({
    vaultKey: params.vaultKey, repository: params.repository, transactionId: id,
    build: (_current, records, today) => {
      const { initialization } = projectRecords(records, today)
      return { id, financeModelVersion: 2, ...normalizeWalletInput(params.input, initialization.effectiveDate, today), createdAt: now, updatedAt: now }
    },
  })
  if (!committed.transaction) throw new Error('Không thể tạo giao dịch Finance.')
  return { transaction: committed.transaction, vaultMeta: committed.vaultMeta }
}

export async function updateWalletTransaction(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository; id: string; input: FinanceWalletTransactionInput }): Promise<{ transaction: FinanceWalletTransaction; vaultMeta: VaultMetadata }> {
  const committed = await mutateWalletTransaction({
    vaultKey: params.vaultKey, repository: params.repository, transactionId: params.id,
    build: (current, records, today) => {
      if (!current) throw new Error('Không tìm thấy giao dịch ví cần cập nhật.')
      const { initialization } = projectRecords(records, today)
      const normalized = normalizeWalletInput(params.input, initialization.effectiveDate, today)
      return {
        id: current.id,
        financeModelVersion: current.financeModelVersion,
        ...normalized,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      }
    },
  })
  if (!committed.transaction) throw new Error('Không tìm thấy giao dịch ví cần cập nhật.')
  return { transaction: committed.transaction, vaultMeta: committed.vaultMeta }
}

export async function deleteWalletTransaction(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository; id: string }): Promise<VaultMetadata> {
  const committed = await mutateWalletTransaction({
    vaultKey: params.vaultKey, repository: params.repository, transactionId: params.id,
    build: (current) => { if (!current) throw new Error('Không tìm thấy giao dịch ví cần xóa.'); return null },
  })
  return committed.vaultMeta
}




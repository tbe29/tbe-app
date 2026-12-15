import { calculateFinanceWalletProjection } from '../features/financeService.ts?original'
export { calculateFinanceWalletProjection }
const now = new Date().toISOString()
const today = new Date().toLocaleDateString('en-CA')
const monday = new Date(today)
monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
const weekId = monday.toLocaleDateString('en-CA')
export const fixtureFinanceRecords = [
  { id: 'finance_wallet_initialization', financeModelVersion: 2, type: 'wallet_initialization', livingOpeningBalance: 825000, savingsOpeningBalance: 0, effectiveDate: weekId, createdAt: now, updatedAt: now },
  { id: 'fixture-income-1', financeModelVersion: 2, type: 'income', title: 'Trợ cấp tuần', amount: 500000, date: today, weekId, category: 'Trợ cấp', createdAt: now, updatedAt: now },
  { id: 'fixture-expense-1', financeModelVersion: 2, type: 'expense', title: 'Ăn trưa', amount: 125000, date: today, weekId, category: 'Ăn uống', createdAt: now, updatedAt: now },
  { id: 'fixture-transfer-1', financeModelVersion: 2, type: 'transfer', title: 'Tiết kiệm', amount: 100000, date: today, weekId, category: 'Chuyển ví', createdAt: now, updatedAt: now },
]
export async function listFinanceRecords() { return fixtureFinanceRecords }
export async function listFinanceTransactions() { return [] }
export async function reconcileFinanceWeeks() { return { projection: calculateFinanceWalletProjection({ initialization: fixtureFinanceRecords[0], transactions: fixtureFinanceRecords.slice(1), today }), vaultMeta: { currentRevision: 3 } } }
export async function initializeFinanceWallet() { throw new Error('Fixture chỉ đọc') }
export async function createFinanceTransaction() { throw new Error('Fixture chỉ đọc') }
export async function updateFinanceTransaction() { throw new Error('Fixture chỉ đọc') }
export async function deleteFinanceTransaction() { throw new Error('Fixture chỉ đọc') }
export async function createWalletTransaction() { throw new Error('Fixture chỉ đọc') }
export async function updateWalletTransaction() { throw new Error('Fixture chỉ đọc') }
export async function deleteWalletTransaction() { throw new Error('Fixture chỉ đọc') }
export function getFinanceWeekId(date: string) { return date }
export function getLocalFinanceDate() { return today }

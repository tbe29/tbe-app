import { calculateFinanceWalletProjection } from './financeService'
import type { FinanceRecord, FinanceWalletInitialization, FinanceWalletTransaction } from '../types/models'

export function selectHomeWalletBalances(records: FinanceRecord[], today: string): { living: number; savings: number } | null {
  const initialization = records.find((record): record is FinanceWalletInitialization => 'financeModelVersion' in record && record.type === 'wallet_initialization')
  if (!initialization) return null
  const transactions = records.filter((record): record is FinanceWalletTransaction => 'financeModelVersion' in record && (record.type === 'income' || record.type === 'expense' || record.type === 'transfer'))
  const projection = calculateFinanceWalletProjection({ initialization, transactions, today })
  return { living: projection.livingBalance, savings: projection.savingsBalance }
}

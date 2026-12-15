/** Mục tiêu và các mốc được mã hóa bằng VaultKey trong IndexedDB. */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import { EncryptedRepository } from '../services/storage/encryptedRepository'
import { validateGoalItem } from '../services/validation/validators'
import type { GoalItem, GoalMilestone, VaultMetadata } from '../types/models'

export const GOAL_SCHEMA_VERSION = 1

export interface GoalInput {
  title: string
  notes?: string
  targetDate?: string
  milestones: GoalMilestone[]
}

export function generateGoalId(): string {
  if (typeof window === 'undefined' || !window.crypto?.randomUUID) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ tạo ID an toàn.')
  }
  return `gol_${window.crypto.randomUUID()}`
}

export function generateMilestoneId(): string {
  if (typeof window === 'undefined' || !window.crypto?.randomUUID) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ tạo ID an toàn.')
  }
  return `mst_${window.crypto.randomUUID()}`
}

function normalizeInput(input: GoalInput): Omit<GoalItem, 'id' | 'createdAt' | 'updatedAt'> {
  const title = input.title.trim()
  if (!title) throw new Error('Tên mục tiêu không được để trống.')
  const notes = input.notes?.trim() ?? ''
  const targetDate = input.targetDate?.trim() ?? ''
  const milestones = input.milestones.map((milestone) => ({
    ...milestone,
    title: milestone.title.trim(),
  }))
  return {
    title,
    ...(notes ? { notes } : {}),
    ...(targetDate ? { targetDate } : {}),
    milestones,
  }
}

export function sortGoals(goals: GoalItem[]): GoalItem[] {
  return [...goals].sort((a, b) => {
    if (a.targetDate && b.targetDate && a.targetDate !== b.targetDate) {
      return a.targetDate.localeCompare(b.targetDate)
    }
    if (a.targetDate && !b.targetDate) return -1
    if (!a.targetDate && b.targetDate) return 1
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

export async function listGoals(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
}): Promise<GoalItem[]> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<GoalItem>(params.vaultKey, 'goals')
  const goals: GoalItem[] = []
  for (const record of records) {
    validateGoalItem(record.data)
    if (record.data.id !== record.metadata.id) throw new Error('Phát hiện sai lệch ID mục tiêu.')
    goals.push(record.data)
  }
  return sortGoals(goals)
}

export async function createGoal(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
  input: GoalInput
}): Promise<{ goal: GoalItem; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const now = new Date().toISOString()
  const goal: GoalItem = { id: generateGoalId(), ...normalizeInput(params.input), createdAt: now, updatedAt: now }
  validateGoalItem(goal)
  const result = await params.repository.createEncryptedRecord<GoalItem>(params.vaultKey, {
    id: goal.id, module: 'goals', schemaVersion: GOAL_SCHEMA_VERSION, data: goal,
  })
  return { goal, vaultMeta: result.vaultMeta }
}

export async function updateGoal(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
  id: string
  input: GoalInput
}): Promise<{ goal: GoalItem; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<GoalItem>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'goals') throw new Error('Không tìm thấy mục tiêu cần cập nhật.')
  validateGoalItem(record.data)
  const goal: GoalItem = {
    id: record.data.id, ...normalizeInput(params.input), createdAt: record.data.createdAt,
    updatedAt: new Date().toISOString(),
  }
  validateGoalItem(goal)
  const result = await params.repository.updateEncryptedRecord<GoalItem>(params.vaultKey, {
    id: goal.id, module: 'goals', schemaVersion: GOAL_SCHEMA_VERSION, data: goal,
  })
  return { goal, vaultMeta: result.vaultMeta }
}

export async function deleteGoal(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
  id: string
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<GoalItem>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'goals') throw new Error('Không tìm thấy mục tiêu cần xóa.')
  validateGoalItem(record.data)
  return params.repository.deleteRecord(params.id)
}

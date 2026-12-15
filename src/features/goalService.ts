/** Mục tiêu và các mốc được mã hóa bằng VaultKey trong IndexedDB. */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import type { VaultRepository } from '../services/storage/vaultRepository'
import { validateGoalItem } from '../services/validation/validators'
import type { GoalItem, GoalMilestone, VaultMetadata } from '../types/models'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from './mutationGuard'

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

export interface GoalListResult {
  goals: GoalItem[]
  envelopeUpdatedAtById: Record<string, string>
}

export async function listGoalsWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<GoalListResult> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<GoalItem>(params.vaultKey, 'goals')
  const goals: GoalItem[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}
  for (const record of records) {
    validateGoalItem(record.data)
    if (record.data.id !== record.metadata.id) throw new Error('Phát hiện sai lệch ID mục tiêu.')
    goals.push(record.data)
    envelopeUpdatedAtById[record.data.id] = record.metadata.updatedAt
  }
  return {
    goals: sortGoals(goals),
    envelopeUpdatedAtById,
  }
}

export async function listGoals(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<GoalItem[]> {
  const result = await listGoalsWithEnvelopeMeta(params)
  return result.goals
}

export async function createGoal(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  input: GoalInput
  expectedGeneration: number
}): Promise<{ goal: GoalItem; vaultMeta: VaultMetadata; envelopeUpdatedAt: string }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  const now = new Date().toISOString()
  const goal: GoalItem = { id: generateGoalId(), ...normalizeInput(params.input), createdAt: now, updatedAt: now }
  validateGoalItem(goal)
  const result = await params.repository.createEncryptedRecord<GoalItem>(params.vaultKey, {
    id: goal.id,
    module: 'goals',
    schemaVersion: GOAL_SCHEMA_VERSION,
    data: goal,
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
  return { goal, vaultMeta: result.vaultMeta, envelopeUpdatedAt: result.envelope.updatedAt }
}

export async function updateGoal(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  input: GoalInput
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<{ goal: GoalItem; vaultMeta: VaultMetadata; envelopeUpdatedAt: string }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  if (expectedGeneration !== undefined) {
    const meta = await params.repository.getVaultMetadata()
    if (!meta || meta.activeGeneration !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
  }
  const record = await params.repository.getDecryptedRecordById<GoalItem>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'goals') throw new Error('Không tìm thấy mục tiêu cần cập nhật.')
  validateGoalItem(record.data)
  if (
    expectedGeneration !== undefined &&
    record.metadata.generation !== expectedGeneration
  ) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
    )
  }
  if (
    (params.expectedUpdatedAt !== undefined &&
      record.data.updatedAt !== params.expectedUpdatedAt) ||
    (params.expectedEnvelopeUpdatedAt !== undefined &&
      record.metadata.updatedAt !== params.expectedEnvelopeUpdatedAt)
  ) {
    throw new MutationConflictError(
      'Mục tiêu này đã được thay đổi ở nơi khác. Hãy tải lại trạng thái mới nhất.'
    )
  }
  const goal: GoalItem = {
    id: record.data.id,
    ...normalizeInput(params.input),
    createdAt: record.data.createdAt,
    updatedAt: nextMonotonicIsoTimestamp(record.data.updatedAt),
  }
  validateGoalItem(goal)
  const result = await params.repository.updateEncryptedRecord<GoalItem>(params.vaultKey, {
    id: goal.id,
    module: 'goals',
    schemaVersion: GOAL_SCHEMA_VERSION,
    data: goal,
    expectedEnvelopeUpdatedAt:
      params.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
  return { goal, vaultMeta: result.vaultMeta, envelopeUpdatedAt: result.envelope.updatedAt }
}

export async function deleteGoal(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  return params.repository.deleteRecord(params.id, {
    expectedModule: 'goals',
    ...(params.expectedEnvelopeUpdatedAt !== undefined
      ? { expectedEnvelopeUpdatedAt: params.expectedEnvelopeUpdatedAt }
      : {}),
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
}

/** Thói quen và lịch sử được mã hóa bằng VaultKey trong IndexedDB. */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import type { VaultRepository } from '../services/storage/vaultRepository'
import { validateHabitItem } from '../services/validation/validators'
import type { HabitItem, VaultMetadata } from '../types/models'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from './mutationGuard'

export const HABIT_SCHEMA_VERSION = 1
export interface HabitInput { title: string; activeDays: number[] }

export function generateHabitId(): string {
  if (typeof window === 'undefined' || !window.crypto?.randomUUID) throw new Error('Trình duyệt hiện tại không hỗ trợ tạo ID an toàn.')
  return `hab_${window.crypto.randomUUID()}`
}

function normalizeInput(input: HabitInput): Pick<HabitItem, 'title' | 'activeDays'> {
  const title = input.title.trim()
  if (!title) throw new Error('Tên thói quen không được để trống.')
  const activeDays = [...new Set(input.activeDays)].sort((a, b) => a - b)
  if (!activeDays.length) throw new Error('Hãy chọn ít nhất một ngày trong tuần.')
  return { title, activeDays }
}

export async function listHabitsWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<{
  habits: HabitItem[]
  envelopeUpdatedAtById: Record<string, string>
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<HabitItem>(params.vaultKey, 'habits')
  const habits: HabitItem[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}
  for (const record of records) {
    validateHabitItem(record.data)
    if (record.data.id !== record.metadata.id) throw new Error('Phát hiện sai lệch ID thói quen.')
    habits.push(record.data)
    envelopeUpdatedAtById[record.data.id] = record.metadata.updatedAt
  }
  return {
    habits: habits.sort((a, b) => a.title.localeCompare(b.title, 'vi')),
    envelopeUpdatedAtById,
  }
}

export async function listHabits(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<HabitItem[]> {
  const result = await listHabitsWithEnvelopeMeta(params)
  return result.habits
}

export async function createHabit(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  input: HabitInput
  expectedGeneration: number
}): Promise<{
  habit: HabitItem
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  const now = new Date().toISOString()
  const habit: HabitItem = { id: generateHabitId(), ...normalizeInput(params.input), completedDates: [], createdAt: now, updatedAt: now }
  validateHabitItem(habit)
  const result = await params.repository.createEncryptedRecord<HabitItem>(params.vaultKey, {
    id: habit.id,
    module: 'habits',
    schemaVersion: HABIT_SCHEMA_VERSION,
    data: habit,
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
  return {
    habit,
    vaultMeta: result.vaultMeta,
    envelopeUpdatedAt: result.envelope.updatedAt,
  }
}

function assertValidDateKey(dateKey: string): void {
  if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    throw new Error('Ngày hoàn thành thói quen không hợp lệ.')
  }
  const [year, month, day] = dateKey.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error('Ngày hoàn thành thói quen không tồn tại trên lịch.')
  }
}

export async function updateHabit(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  habit?: HabitItem
  habitId?: string
  input?: HabitInput
  completedDates?: string[]
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<{
  habit: HabitItem
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  const targetId = params.habitId ?? params.habit?.id
  if (!targetId) {
    throw new Error('Thiếu ID thói quen cần cập nhật.')
  }
  if (expectedGeneration !== undefined) {
    const meta = await params.repository.getVaultMetadata()
    if (!meta || meta.activeGeneration !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
  }
  const record = await params.repository.getDecryptedRecordById<HabitItem>(params.vaultKey, targetId)
  if (!record || record.metadata.module !== 'habits') throw new Error('Không tìm thấy thói quen cần cập nhật.')
  validateHabitItem(record.data)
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
      'Thói quen này đã được thay đổi ở nơi khác. Hãy tải lại trạng thái mới nhất.'
    )
  }
  const habit: HabitItem = {
    ...record.data,
    ...(params.input ? normalizeInput(params.input) : {}),
    ...(params.completedDates ? { completedDates: [...new Set(params.completedDates)].sort() } : {}),
    updatedAt: nextMonotonicIsoTimestamp(record.data.updatedAt),
  }
  validateHabitItem(habit)
  const result = await params.repository.updateEncryptedRecord<HabitItem>(params.vaultKey, {
    id: habit.id,
    module: 'habits',
    schemaVersion: HABIT_SCHEMA_VERSION,
    data: habit,
    expectedEnvelopeUpdatedAt:
      params.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
  return {
    habit,
    vaultMeta: result.vaultMeta,
    envelopeUpdatedAt: result.envelope.updatedAt,
  }
}

/**
 * Reads the latest encrypted Habit record and toggles only the specified dateKey,
 * preserving every other completed date and enforcing repository-level envelope CAS.
 */
export async function toggleHabitDate(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  habitId: string
  dateKey: string
  targetCompleted?: boolean
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<{
  habit: HabitItem
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
  previousCompleted: boolean
  nextCompleted: boolean
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  assertValidDateKey(params.dateKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)

  if (expectedGeneration !== undefined) {
    const meta = await params.repository.getVaultMetadata()
    if (!meta || meta.activeGeneration !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
  }

  const record = await params.repository.getDecryptedRecordById<HabitItem>(
    params.vaultKey,
    params.habitId
  )
  if (!record || record.metadata.module !== 'habits') {
    throw new Error('Không tìm thấy thói quen cần cập nhật.')
  }
  validateHabitItem(record.data)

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
      'Thói quen này đã được thay đổi ở nơi khác. Hãy tải lại trạng thái mới nhất.'
    )
  }

  const previousCompleted = record.data.completedDates.includes(params.dateKey)
  const nextCompleted =
    typeof params.targetCompleted === 'boolean'
      ? params.targetCompleted
      : !previousCompleted

  const completedDates = nextCompleted
    ? [...new Set([...record.data.completedDates, params.dateKey])].sort()
    : record.data.completedDates.filter((date) => date !== params.dateKey)

  const habit: HabitItem = {
    ...record.data,
    completedDates,
    updatedAt: nextMonotonicIsoTimestamp(record.data.updatedAt),
  }
  validateHabitItem(habit)

  const result = await params.repository.updateEncryptedRecord<HabitItem>(
    params.vaultKey,
    {
      id: habit.id,
      module: 'habits',
      schemaVersion: HABIT_SCHEMA_VERSION,
      data: habit,
      expectedEnvelopeUpdatedAt:
        params.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
      ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
    }
  )

  return {
    habit,
    vaultMeta: result.vaultMeta,
    envelopeUpdatedAt: result.envelope.updatedAt,
    previousCompleted,
    nextCompleted,
  }
}

export async function deleteHabit(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  return params.repository.deleteRecord(params.id, {
    expectedModule: 'habits',
    ...(params.expectedEnvelopeUpdatedAt !== undefined
      ? { expectedEnvelopeUpdatedAt: params.expectedEnvelopeUpdatedAt }
      : {}),
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
}

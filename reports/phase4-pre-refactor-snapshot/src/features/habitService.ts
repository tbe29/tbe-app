/** Thói quen và lịch sử được mã hóa bằng VaultKey trong IndexedDB. */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import { EncryptedRepository } from '../services/storage/encryptedRepository'
import { validateHabitItem } from '../services/validation/validators'
import type { HabitItem, VaultMetadata } from '../types/models'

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

export async function listHabits(params: { vaultKey: CryptoKey | null | undefined; repository: EncryptedRepository }): Promise<HabitItem[]> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<HabitItem>(params.vaultKey, 'habits')
  const habits: HabitItem[] = []
  for (const record of records) {
    validateHabitItem(record.data)
    if (record.data.id !== record.metadata.id) throw new Error('Phát hiện sai lệch ID thói quen.')
    habits.push(record.data)
  }
  return habits.sort((a, b) => a.title.localeCompare(b.title, 'vi'))
}

export async function createHabit(params: { vaultKey: CryptoKey | null | undefined; repository: EncryptedRepository; input: HabitInput }): Promise<{ habit: HabitItem; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const now = new Date().toISOString()
  const habit: HabitItem = { id: generateHabitId(), ...normalizeInput(params.input), completedDates: [], createdAt: now, updatedAt: now }
  validateHabitItem(habit)
  const result = await params.repository.createEncryptedRecord<HabitItem>(params.vaultKey, { id: habit.id, module: 'habits', schemaVersion: HABIT_SCHEMA_VERSION, data: habit })
  return { habit, vaultMeta: result.vaultMeta }
}

export async function updateHabit(params: { vaultKey: CryptoKey | null | undefined; repository: EncryptedRepository; habit: HabitItem; input?: HabitInput; completedDates?: string[] }): Promise<{ habit: HabitItem; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<HabitItem>(params.vaultKey, params.habit.id)
  if (!record || record.metadata.module !== 'habits') throw new Error('Không tìm thấy thói quen cần cập nhật.')
  validateHabitItem(record.data)
  const habit: HabitItem = {
    ...record.data,
    ...(params.input ? normalizeInput(params.input) : {}),
    ...(params.completedDates ? { completedDates: [...new Set(params.completedDates)].sort() } : {}),
    updatedAt: new Date().toISOString(),
  }
  validateHabitItem(habit)
  const result = await params.repository.updateEncryptedRecord<HabitItem>(params.vaultKey, { id: habit.id, module: 'habits', schemaVersion: HABIT_SCHEMA_VERSION, data: habit })
  return { habit, vaultMeta: result.vaultMeta }
}

export async function deleteHabit(params: { vaultKey: CryptoKey | null | undefined; repository: EncryptedRepository; id: string }): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<HabitItem>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'habits') throw new Error('Không tìm thấy thói quen cần xóa.')
  validateHabitItem(record.data)
  return params.repository.deleteRecord(params.id)
}

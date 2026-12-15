/** Việc cần làm được mã hóa bằng VaultKey và lưu trong IndexedDB của MyLife. */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import { EncryptedRepository } from '../services/storage/encryptedRepository'
import { validateTaskItem } from '../services/validation/validators'
import type { TaskItem, VaultMetadata } from '../types/models'

export const TASK_SCHEMA_VERSION = 1

export interface TaskInput {
  title: string
  notes?: string
  dueDate?: string
}

export function generateTaskId(): string {
  if (typeof window === 'undefined' || !window.crypto?.randomUUID) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ tạo ID an toàn.')
  }
  return `tsk_${window.crypto.randomUUID()}`
}

function normalizeTaskInput(input: TaskInput): Pick<TaskItem, 'title' | 'notes' | 'dueDate'> {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) throw new Error('Tiêu đề công việc không được để trống.')
  const notes = typeof input.notes === 'string' ? input.notes.trim() : ''
  const dueDate = typeof input.dueDate === 'string' ? input.dueDate.trim() : ''
  return {
    title,
    ...(notes ? { notes } : {}),
    ...(dueDate ? { dueDate } : {}),
  }
}

export function sortTasks(tasks: TaskItem[]): TaskItem[] {
  return [...tasks].sort((a, b) => {
    if (a.completed !== b.completed) return Number(a.completed) - Number(b.completed)
    if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
      return a.dueDate.localeCompare(b.dueDate)
    }
    if (a.dueDate && !b.dueDate) return -1
    if (!a.dueDate && b.dueDate) return 1
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

export async function listTasks(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
}): Promise<TaskItem[]> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<TaskItem>(
    params.vaultKey,
    'tasks'
  )
  const tasks: TaskItem[] = []
  for (const item of records) {
    validateTaskItem(item.data)
    if (item.data.id !== item.metadata.id) {
      throw new Error('Phát hiện sai lệch ID trong danh sách công việc.')
    }
    tasks.push(item.data)
  }
  return sortTasks(tasks)
}

export async function createTask(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
  input: TaskInput
}): Promise<{ task: TaskItem; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const now = new Date().toISOString()
  const task: TaskItem = {
    id: generateTaskId(),
    ...normalizeTaskInput(params.input),
    completed: false,
    createdAt: now,
    updatedAt: now,
  }
  validateTaskItem(task)
  const result = await params.repository.createEncryptedRecord<TaskItem>(
    params.vaultKey,
    { id: task.id, module: 'tasks', schemaVersion: TASK_SCHEMA_VERSION, data: task }
  )
  return { task, vaultMeta: result.vaultMeta }
}

export async function updateTask(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
  id: string
  input: TaskInput
  completed: boolean
}): Promise<{ task: TaskItem; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<TaskItem>(
    params.vaultKey,
    params.id
  )
  if (!record || record.metadata.module !== 'tasks') {
    throw new Error('Không tìm thấy công việc cần cập nhật.')
  }
  validateTaskItem(record.data)
  const task: TaskItem = {
    id: record.data.id,
    ...normalizeTaskInput(params.input),
    completed: params.completed,
    createdAt: record.data.createdAt,
    updatedAt: new Date().toISOString(),
  }
  validateTaskItem(task)
  const result = await params.repository.updateEncryptedRecord<TaskItem>(
    params.vaultKey,
    { id: task.id, module: 'tasks', schemaVersion: TASK_SCHEMA_VERSION, data: task }
  )
  return { task, vaultMeta: result.vaultMeta }
}

export async function deleteTask(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
  id: string
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<TaskItem>(
    params.vaultKey,
    params.id
  )
  if (!record || record.metadata.module !== 'tasks') {
    throw new Error('Không tìm thấy công việc cần xóa.')
  }
  validateTaskItem(record.data)
  return params.repository.deleteRecord(params.id)
}

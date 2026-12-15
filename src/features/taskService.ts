/** Việc cần làm được mã hóa bằng VaultKey và lưu trong IndexedDB của MyLife. */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import type { VaultRepository } from '../services/storage/vaultRepository'
import { validateTaskItem } from '../services/validation/validators'
import type { TaskItem, VaultMetadata } from '../types/models'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from './mutationGuard'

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

export async function listTasksWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<{
  tasks: TaskItem[]
  envelopeUpdatedAtById: Record<string, string>
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<TaskItem>(
    params.vaultKey,
    'tasks'
  )
  const tasks: TaskItem[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}
  for (const item of records) {
    validateTaskItem(item.data)
    if (item.data.id !== item.metadata.id) {
      throw new Error('Phát hiện sai lệch ID trong danh sách công việc.')
    }
    tasks.push(item.data)
    envelopeUpdatedAtById[item.data.id] = item.metadata.updatedAt
  }
  return {
    tasks: sortTasks(tasks),
    envelopeUpdatedAtById,
  }
}

export async function listTasks(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<TaskItem[]> {
  const result = await listTasksWithEnvelopeMeta(params)
  return result.tasks
}

export async function createTask(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  input: TaskInput
  expectedGeneration: number
}): Promise<{
  task: TaskItem
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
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
    {
      id: task.id,
      module: 'tasks',
      schemaVersion: TASK_SCHEMA_VERSION,
      data: task,
      ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
    }
  )
  return {
    task,
    vaultMeta: result.vaultMeta,
    envelopeUpdatedAt: result.envelope.updatedAt,
  }
}

export async function updateTask(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  input?: TaskInput
  completed: boolean
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<{
  task: TaskItem
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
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
  const record = await params.repository.getDecryptedRecordById<TaskItem>(
    params.vaultKey,
    params.id
  )
  if (!record || record.metadata.module !== 'tasks') {
    throw new Error('Không tìm thấy công việc cần cập nhật.')
  }
  validateTaskItem(record.data)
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
      'Công việc này đã được thay đổi ở nơi khác. Hãy tải lại trạng thái mới nhất.'
    )
  }
  const nextInput = params.input ?? {
    title: record.data.title,
    notes: record.data.notes,
    dueDate: record.data.dueDate,
  }
  const task: TaskItem = {
    id: record.data.id,
    ...normalizeTaskInput(nextInput),
    completed: params.completed,
    createdAt: record.data.createdAt,
    updatedAt: nextMonotonicIsoTimestamp(record.data.updatedAt),
  }
  validateTaskItem(task)
  const result = await params.repository.updateEncryptedRecord<TaskItem>(
    params.vaultKey,
    {
      id: task.id,
      module: 'tasks',
      schemaVersion: TASK_SCHEMA_VERSION,
      data: task,
      expectedEnvelopeUpdatedAt:
        params.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
      ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
    }
  )
  return {
    task,
    vaultMeta: result.vaultMeta,
    envelopeUpdatedAt: result.envelope.updatedAt,
  }
}

export async function deleteTask(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  return params.repository.deleteRecord(params.id, {
    expectedModule: 'tasks',
    ...(params.expectedEnvelopeUpdatedAt !== undefined
      ? { expectedEnvelopeUpdatedAt: params.expectedEnvelopeUpdatedAt }
      : {}),
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
}

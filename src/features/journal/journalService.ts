/**
 * MyLife – Personal OS | Encrypted Journal Service (Milestone 0.6)
 *
 * Quản lý các thao tác Tạo, Xem, Liệt kê, Sửa và Xóa mục nhật ký văn bản:
 * - Mã hóa hoàn toàn bằng VaultKey thông qua EncryptedRepository hiện có.
 * - Tuyệt đối không lưu nội dung vào localStorage/sessionStorage hay ghi ra console.
 * - Sắp xếp danh sách theo ngày cập nhật (updatedAt) mới nhất trước.
 */

import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import { validateJournalEntry } from '../../services/validation/validators'
import type { JournalEntry, VaultMetadata } from '../../types/models'
import { MutationConflictError } from '../mutationGuard'

export const JOURNAL_SCHEMA_VERSION = 1

export interface CreateJournalEntryInput {
  title?: string
  content: string
}

export interface UpdateJournalEntryInput {
  id: string
  title?: string
  content: string
}

/**
 * Sinh ID duy nhất cho mục nhật ký bằng CSPRNG của trình duyệt.
 */
export function generateJournalEntryId(): string {
  if (
    typeof window !== 'undefined' &&
    window.crypto &&
    typeof window.crypto.randomUUID === 'function'
  ) {
    return `jrn_${window.crypto.randomUUID()}`
  }

  const randomBytes = new Uint8Array(16)
  window.crypto.getRandomValues(randomBytes)
  const hex = Array.from(randomBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return `jrn_${hex}`
}

/**
 * Chuẩn hóa tiêu đề tùy chọn: cắt khoảng trắng hai đầu; nếu rỗng thì trả về undefined.
 */
export function normalizeOptionalTitle(rawTitle?: string): string | undefined {
  if (typeof rawTitle !== 'string') {
    return undefined
  }
  const trimmed = rawTitle.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/**
 * Sắp xếp danh sách mục nhật ký theo ngày cập nhật (updatedAt) mới nhất trước.
 * Nếu hai mục có cùng updatedAt, ưu tiên createdAt mới hơn rồi đến id.
 */
export function sortJournalEntriesNewestFirst(
  entries: JournalEntry[]
): JournalEntry[] {
  return [...entries].sort((a, b) => {
    const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    if (!Number.isNaN(timeDiff) && timeDiff !== 0) {
      return timeDiff
    }
    if (b.updatedAt !== a.updatedAt) {
      return b.updatedAt.localeCompare(a.updatedAt)
    }
    if (b.createdAt !== a.createdAt) {
      return b.createdAt.localeCompare(a.createdAt)
    }
    return b.id.localeCompare(a.id)
  })
}

/**
 * Tạo một mục nhật ký văn bản mới, mã hóa bằng VaultKey và lưu vào IndexedDB.
 */
export async function createJournalEntry(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  input: CreateJournalEntryInput
  expectedGeneration?: number
}): Promise<{ entry: JournalEntry; vaultMeta: VaultMetadata; envelopeUpdatedAt: string }> {
  assertValidUnlockedVaultKey(params.vaultKey)

  const content =
    typeof params.input.content === 'string' ? params.input.content.trim() : ''
  if (content.length === 0) {
    throw new Error('Nội dung nhật ký không được để trống.')
  }

  const title = normalizeOptionalTitle(params.input.title)
  const nowIso = new Date().toISOString()
  const id = generateJournalEntryId()

  const newEntry: JournalEntry = {
    id,
    ...(title !== undefined ? { title } : {}),
    content,
    createdAt: nowIso,
    updatedAt: nowIso,
  }

  validateJournalEntry(newEntry)

  const result = await params.repository.createEncryptedRecord<JournalEntry>(
    params.vaultKey,
    {
      id: newEntry.id,
      module: 'journal',
      schemaVersion: JOURNAL_SCHEMA_VERSION,
      data: newEntry,
      ...(params.expectedGeneration !== undefined
        ? { expectedGeneration: params.expectedGeneration }
        : {}),
    }
  )

  return {
    entry: newEntry,
    vaultMeta: result.vaultMeta,
    envelopeUpdatedAt: result.envelope.updatedAt,
  }
}

export interface JournalListResult {
  entries: JournalEntry[]
  envelopeUpdatedAtById: Record<string, string>
}

export async function listJournalEntriesWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<JournalListResult> {
  assertValidUnlockedVaultKey(params.vaultKey)

  const records = await params.repository.listDecryptedRecords<JournalEntry>(
    params.vaultKey,
    'journal'
  )

  const validatedEntries: JournalEntry[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}
  for (const item of records) {
    validateJournalEntry(item.data)
    if (item.data.id !== item.metadata.id) {
      throw new Error('Phát hiện sai lệch ID trong bản ghi nhật ký.')
    }
    validatedEntries.push(item.data)
    envelopeUpdatedAtById[item.data.id] = item.metadata.updatedAt
  }

  return {
    entries: sortJournalEntriesNewestFirst(validatedEntries),
    envelopeUpdatedAtById,
  }
}

/**
 * Liệt kê toàn bộ mục nhật ký đã giải mã thuộc activeGeneration,
 * sắp xếp theo updatedAt mới nhất trước.
 */
export async function listJournalEntries(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<JournalEntry[]> {
  const result = await listJournalEntriesWithEnvelopeMeta(params)
  return result.entries
}

/**
 * Đọc và giải mã một mục nhật ký theo ID.
 */
export async function getJournalEntryById(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
}): Promise<JournalEntry | null> {
  assertValidUnlockedVaultKey(params.vaultKey)

  const record = await params.repository.getDecryptedRecordById<JournalEntry>(
    params.vaultKey,
    params.id
  )
  if (!record) {
    return null
  }
  if (record.metadata.module !== 'journal') {
    throw new Error('Bản ghi được yêu cầu không thuộc phân hệ Nhật ký.')
  }
  validateJournalEntry(record.data)
  return record.data
}

/**
 * Cập nhật tiêu đề và nội dung của một mục nhật ký hiện có.
 * Bảo toàn id và createdAt ban đầu; cập nhật updatedAt mới.
 */
export async function updateJournalEntry(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  input: UpdateJournalEntryInput
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration?: number
}): Promise<{ entry: JournalEntry; vaultMeta: VaultMetadata; envelopeUpdatedAt: string }> {
  assertValidUnlockedVaultKey(params.vaultKey)

  if (typeof params.input.id !== 'string' || params.input.id.trim().length === 0) {
    throw new Error('ID mục nhật ký cần cập nhật không hợp lệ.')
  }

  const content =
    typeof params.input.content === 'string' ? params.input.content.trim() : ''
  if (content.length === 0) {
    throw new Error('Nội dung nhật ký không được để trống.')
  }

  if (params.expectedGeneration !== undefined) {
    const meta = await params.repository.getVaultMetadata()
    if (!meta || meta.activeGeneration !== params.expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
  }

  const record = await params.repository.getDecryptedRecordById<JournalEntry>(
    params.vaultKey,
    params.input.id
  )
  if (!record || record.metadata.module !== 'journal') {
    throw new Error('Không tìm thấy mục nhật ký cần cập nhật.')
  }
  validateJournalEntry(record.data)

  if (
    params.expectedGeneration !== undefined &&
    record.metadata.generation !== params.expectedGeneration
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
      'Mục nhật ký này đã được thay đổi ở nơi khác. Hãy tải lại trạng thái mới nhất.'
    )
  }
  const existing = record.data

  const title = normalizeOptionalTitle(params.input.title)
  const prevUpdatedMs = Date.parse(existing.updatedAt)
  const nowMs = Date.now()
  // Đảm bảo updatedAt luôn lớn hơn hoặc tiến về phía trước một cách nhất quán
  const nextUpdatedIso = new Date(
    !Number.isNaN(prevUpdatedMs) && nowMs <= prevUpdatedMs
      ? prevUpdatedMs + 1
      : nowMs
  ).toISOString()

  const updatedEntry: JournalEntry = {
    id: existing.id,
    ...(title !== undefined ? { title } : {}),
    content,
    createdAt: existing.createdAt,
    updatedAt: nextUpdatedIso,
  }

  validateJournalEntry(updatedEntry)

  const result = await params.repository.updateEncryptedRecord<JournalEntry>(
    params.vaultKey,
    {
      id: updatedEntry.id,
      module: 'journal',
      schemaVersion: JOURNAL_SCHEMA_VERSION,
      data: updatedEntry,
      expectedEnvelopeUpdatedAt:
        params.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
      ...(params.expectedGeneration !== undefined
        ? { expectedGeneration: params.expectedGeneration }
        : {}),
    }
  )

  return {
    entry: updatedEntry,
    vaultMeta: result.vaultMeta,
    envelopeUpdatedAt: result.envelope.updatedAt,
  }
}

/**
 * Xóa một mục nhật ký theo ID (yêu cầu Vault đang mở khóa).
 */
export async function deleteJournalEntry(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration?: number
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)

  if (
    params.expectedEnvelopeUpdatedAt !== undefined ||
    params.expectedGeneration !== undefined
  ) {
    return params.repository.deleteRecord(params.id, {
      expectedModule: 'journal',
      ...(params.expectedEnvelopeUpdatedAt !== undefined
        ? { expectedEnvelopeUpdatedAt: params.expectedEnvelopeUpdatedAt }
        : {}),
      ...(params.expectedGeneration !== undefined
        ? { expectedGeneration: params.expectedGeneration }
        : {}),
    })
  }

  const existing = await getJournalEntryById({
    vaultKey: params.vaultKey,
    repository: params.repository,
    id: params.id,
  })
  if (!existing) {
    throw new Error('Không tìm thấy mục nhật ký cần xóa.')
  }

  return params.repository.deleteRecord(params.id, { expectedModule: 'journal' })
}


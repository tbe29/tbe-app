/**
 * MyLife – Personal OS | Encrypted Journal Service (Milestone 0.6)
 *
 * Quản lý các thao tác Tạo, Xem, Liệt kê, Sửa và Xóa mục nhật ký văn bản:
 * - Mã hóa hoàn toàn bằng VaultKey thông qua EncryptedRepository hiện có.
 * - Tuyệt đối không lưu nội dung vào localStorage/sessionStorage hay ghi ra console.
 * - Sắp xếp danh sách theo ngày cập nhật (updatedAt) mới nhất trước.
 */

import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import { EncryptedRepository } from '../../services/storage/encryptedRepository'
import { validateJournalEntry } from '../../services/validation/validators'
import type { JournalEntry, VaultMetadata } from '../../types/models'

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
  repository: EncryptedRepository
  input: CreateJournalEntryInput
}): Promise<{ entry: JournalEntry; vaultMeta: VaultMetadata }> {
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
    }
  )

  return {
    entry: newEntry,
    vaultMeta: result.vaultMeta,
  }
}

/**
 * Liệt kê toàn bộ mục nhật ký đã giải mã thuộc activeGeneration,
 * sắp xếp theo updatedAt mới nhất trước.
 */
export async function listJournalEntries(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
}): Promise<JournalEntry[]> {
  assertValidUnlockedVaultKey(params.vaultKey)

  const records = await params.repository.listDecryptedRecords<JournalEntry>(
    params.vaultKey,
    'journal'
  )

  const validatedEntries: JournalEntry[] = []
  for (const item of records) {
    validateJournalEntry(item.data)
    if (item.data.id !== item.metadata.id) {
      throw new Error('Phát hiện sai lệch ID trong bản ghi nhật ký.')
    }
    validatedEntries.push(item.data)
  }

  return sortJournalEntriesNewestFirst(validatedEntries)
}

/**
 * Đọc và giải mã một mục nhật ký theo ID.
 */
export async function getJournalEntryById(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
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
  repository: EncryptedRepository
  input: UpdateJournalEntryInput
}): Promise<{ entry: JournalEntry; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)

  if (typeof params.input.id !== 'string' || params.input.id.trim().length === 0) {
    throw new Error('ID mục nhật ký cần cập nhật không hợp lệ.')
  }

  const content =
    typeof params.input.content === 'string' ? params.input.content.trim() : ''
  if (content.length === 0) {
    throw new Error('Nội dung nhật ký không được để trống.')
  }

  const existing = await getJournalEntryById({
    vaultKey: params.vaultKey,
    repository: params.repository,
    id: params.input.id,
  })

  if (!existing) {
    throw new Error('Không tìm thấy mục nhật ký cần cập nhật.')
  }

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
    }
  )

  return {
    entry: updatedEntry,
    vaultMeta: result.vaultMeta,
  }
}

/**
 * Xóa một mục nhật ký theo ID (yêu cầu Vault đang mở khóa).
 */
export async function deleteJournalEntry(params: {
  vaultKey: CryptoKey | null | undefined
  repository: EncryptedRepository
  id: string
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)

  const existing = await getJournalEntryById({
    vaultKey: params.vaultKey,
    repository: params.repository,
    id: params.id,
  })
  if (!existing) {
    throw new Error('Không tìm thấy mục nhật ký cần xóa.')
  }

  return params.repository.deleteRecord(params.id)
}


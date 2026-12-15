/** Ghi chú học tập được mã hóa bằng VaultKey và lưu trong IndexedDB. */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import type { VaultRepository } from '../services/storage/vaultRepository'
import { validateStudyNote } from '../services/validation/validators'
import type { StudyNote, VaultMetadata } from '../types/models'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from './mutationGuard'

export const STUDY_NOTE_SCHEMA_VERSION = 1
export interface StudyNoteInput { title: string; subject?: string; content: string }

function normalizeInput(input: StudyNoteInput): Pick<StudyNote, 'title' | 'subject' | 'content'> {
  const title = input.title.trim()
  const subject = input.subject?.trim() ?? ''
  const content = input.content.trim()
  if (!title) throw new Error('Tiêu đề ghi chú không được để trống.')
  if (!content) throw new Error('Nội dung ghi chú không được để trống.')
  return { title, ...(subject ? { subject } : {}), content }
}

function generateId(): string {
  if (typeof window === 'undefined' || !window.crypto?.randomUUID) throw new Error('Trình duyệt hiện tại không hỗ trợ tạo ID an toàn.')
  return `std_${window.crypto.randomUUID()}`
}

export interface StudyNoteListResult {
  notes: StudyNote[]
  envelopeUpdatedAtById: Record<string, string>
}

export async function listStudyNotesWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<StudyNoteListResult> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<StudyNote>(params.vaultKey, 'study_notes')
  const notes: StudyNote[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}
  for (const record of records) {
    validateStudyNote(record.data)
    if (record.data.id !== record.metadata.id) throw new Error('Phát hiện sai lệch ID ghi chú học tập.')
    notes.push(record.data)
    envelopeUpdatedAtById[record.data.id] = record.metadata.updatedAt
  }
  return {
    notes: notes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    envelopeUpdatedAtById,
  }
}

export async function listStudyNotes(params: { vaultKey: CryptoKey | null | undefined; repository: VaultRepository }): Promise<StudyNote[]> {
  const result = await listStudyNotesWithEnvelopeMeta(params)
  return result.notes
}

export async function createStudyNote(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  input: StudyNoteInput
  expectedGeneration: number
}): Promise<{ note: StudyNote; vaultMeta: VaultMetadata; envelopeUpdatedAt: string }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  const now = new Date().toISOString()
  const note: StudyNote = { id: generateId(), ...normalizeInput(params.input), createdAt: now, updatedAt: now }
  validateStudyNote(note)
  const result = await params.repository.createEncryptedRecord<StudyNote>(params.vaultKey, {
    id: note.id,
    module: 'study_notes',
    schemaVersion: STUDY_NOTE_SCHEMA_VERSION,
    data: note,
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
  return { note, vaultMeta: result.vaultMeta, envelopeUpdatedAt: result.envelope.updatedAt }
}

export async function updateStudyNote(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  input: StudyNoteInput
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<{ note: StudyNote; vaultMeta: VaultMetadata; envelopeUpdatedAt: string }> {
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
  const record = await params.repository.getDecryptedRecordById<StudyNote>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'study_notes') throw new Error('Không tìm thấy ghi chú cần cập nhật.')
  validateStudyNote(record.data)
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
      'Ghi chú này đã được thay đổi ở nơi khác. Hãy tải lại trạng thái mới nhất.'
    )
  }
  const note: StudyNote = {
    id: record.data.id,
    ...normalizeInput(params.input),
    createdAt: record.data.createdAt,
    updatedAt: nextMonotonicIsoTimestamp(record.data.updatedAt),
  }
  validateStudyNote(note)
  const result = await params.repository.updateEncryptedRecord<StudyNote>(params.vaultKey, {
    id: note.id,
    module: 'study_notes',
    schemaVersion: STUDY_NOTE_SCHEMA_VERSION,
    data: note,
    expectedEnvelopeUpdatedAt:
      params.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
  return { note, vaultMeta: result.vaultMeta, envelopeUpdatedAt: result.envelope.updatedAt }
}

export async function deleteStudyNote(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  return params.repository.deleteRecord(params.id, {
    expectedModule: 'study_notes',
    ...(params.expectedEnvelopeUpdatedAt !== undefined
      ? { expectedEnvelopeUpdatedAt: params.expectedEnvelopeUpdatedAt }
      : {}),
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
}

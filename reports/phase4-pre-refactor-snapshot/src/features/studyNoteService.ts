/** Ghi chú học tập được mã hóa bằng VaultKey và lưu trong IndexedDB. */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import { EncryptedRepository } from '../services/storage/encryptedRepository'
import { validateStudyNote } from '../services/validation/validators'
import type { StudyNote, VaultMetadata } from '../types/models'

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

export async function listStudyNotes(params: { vaultKey: CryptoKey | null | undefined; repository: EncryptedRepository }): Promise<StudyNote[]> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<StudyNote>(params.vaultKey, 'study_notes')
  const notes: StudyNote[] = []
  for (const record of records) {
    validateStudyNote(record.data)
    if (record.data.id !== record.metadata.id) throw new Error('Phát hiện sai lệch ID ghi chú học tập.')
    notes.push(record.data)
  }
  return notes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export async function createStudyNote(params: { vaultKey: CryptoKey | null | undefined; repository: EncryptedRepository; input: StudyNoteInput }): Promise<{ note: StudyNote; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const now = new Date().toISOString()
  const note: StudyNote = { id: generateId(), ...normalizeInput(params.input), createdAt: now, updatedAt: now }
  validateStudyNote(note)
  const result = await params.repository.createEncryptedRecord<StudyNote>(params.vaultKey, { id: note.id, module: 'study_notes', schemaVersion: STUDY_NOTE_SCHEMA_VERSION, data: note })
  return { note, vaultMeta: result.vaultMeta }
}

export async function updateStudyNote(params: { vaultKey: CryptoKey | null | undefined; repository: EncryptedRepository; id: string; input: StudyNoteInput }): Promise<{ note: StudyNote; vaultMeta: VaultMetadata }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<StudyNote>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'study_notes') throw new Error('Không tìm thấy ghi chú cần cập nhật.')
  validateStudyNote(record.data)
  const note: StudyNote = { id: record.data.id, ...normalizeInput(params.input), createdAt: record.data.createdAt, updatedAt: new Date().toISOString() }
  validateStudyNote(note)
  const result = await params.repository.updateEncryptedRecord<StudyNote>(params.vaultKey, { id: note.id, module: 'study_notes', schemaVersion: STUDY_NOTE_SCHEMA_VERSION, data: note })
  return { note, vaultMeta: result.vaultMeta }
}

export async function deleteStudyNote(params: { vaultKey: CryptoKey | null | undefined; repository: EncryptedRepository; id: string }): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<StudyNote>(params.vaultKey, params.id)
  if (!record || record.metadata.module !== 'study_notes') throw new Error('Không tìm thấy ghi chú cần xóa.')
  validateStudyNote(record.data)
  return params.repository.deleteRecord(params.id)
}

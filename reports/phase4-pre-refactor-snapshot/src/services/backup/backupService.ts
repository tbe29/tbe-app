/**
 * MyLife – Personal OS | Encrypted Backup & Restore Service (Milestone 0.5)
 *
 * Nguyên tắc bảo mật và an toàn dữ liệu:
 * - Chỉ cho phép xuất và khôi phục khi Vault hiện tại đang mở khóa (có VaultKey hợp lệ).
 * - Dùng mật khẩu sao lưu riêng với deriveBackupKey() (phân tách miền 'backup') và salt 16 byte riêng.
 * - Giới hạn tối đa 10 MB cho file xuất/nhập và tối đa 10.000 bản ghi.
 * - Đưa metadata quan trọng (version, createdAt, sourceGeneration, sourceRevision, recordCount)
 *   vào cả AAD của AES-GCM và bên trong dữ liệu được mã hóa; đối chiếu khớp 100% khi giải mã.
 * - Mọi kiểm tra định dạng, mật mã, schema nghiệp vụ và trùng lặp ID đều hoàn tất trong RAM
 *   trước khi mở một giao dịch readwrite duy nhất để ghi sang generation mới (activeGeneration + 1).
 */

import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  fromArrayBuffer,
  toArrayBuffer,
  utf8ToBytes,
  wipeArrayBuffer,
  wipeBuffer,
} from '../../utils/encoding'
import {
  decryptRecord,
  deriveBackupKey,
  encryptRecord,
  GCM_MIN_CIPHERTEXT_BYTE_LENGTH,
  GCM_TAG_BIT_LENGTH,
  generateIv,
  generateSalt,
  IV_BYTE_LENGTH,
  PBKDF2_ITERATIONS,
  SALT_BYTE_LENGTH,
  type EncryptedRecordEnvelope,
  type RecordMetadata,
} from '../encryption/cryptoService'
import { EncryptedRepository } from '../storage/encryptedRepository'
import {
  isValidModuleKey,
  validateRecordPayloadByModule,
} from '../validation/validators'
import type { ModuleKey, VaultMetadata } from '../../types/models'

export const MAX_BACKUP_FILE_BYTES = 10 * 1024 * 1024 // 10 MB (10.485.760 bytes)
export const MAX_BACKUP_RECORDS = 10_000
export const BACKUP_FORMAT_NAME = 'MyLife-Personal-OS-Backup'
export const BACKUP_FORMAT_VERSION = 1
export const BACKUP_SCHEMA_VERSION = 1
export const MIN_BACKUP_PASSWORD_LENGTH = 8

const BACKUP_AAD_CONTEXT = 'MYLIFE_BACKUP_MANIFEST_AAD_V1'

export interface BackupManifest {
  format: typeof BACKUP_FORMAT_NAME
  backupFormatVersion: typeof BACKUP_FORMAT_VERSION
  schemaVersion: typeof BACKUP_SCHEMA_VERSION
  createdAt: string
  sourceGeneration: number
  sourceRevision: number
  recordCount: number
  kdfIterations: number
  kdfSalt: string
  iv: string
}

export interface MyLifeBackupFile {
  manifest: BackupManifest
  ciphertext: string
}

export interface BackupRecordItem {
  id: string
  module: ModuleKey
  schemaVersion: number
  createdAt: string
  updatedAt: string
  data: unknown
}

interface InnerBackupPayload {
  format: typeof BACKUP_FORMAT_NAME
  backupFormatVersion: typeof BACKUP_FORMAT_VERSION
  schemaVersion: typeof BACKUP_SCHEMA_VERSION
  createdAt: string
  sourceGeneration: number
  sourceRevision: number
  recordCount: number
  records: BackupRecordItem[]
}

export interface ExportBackupResult {
  fileName: string
  jsonString: string
  blob: Blob
  byteLength: number
  manifest: BackupManifest
  updatedVaultMeta: VaultMetadata
}

export interface PreparedBackupRestore {
  manifest: BackupManifest
  byteLength: number
  records: BackupRecordItem[]
}

function assertSubtleCrypto(): SubtleCrypto {
  if (
    typeof window === 'undefined' ||
    !window.crypto ||
    !window.crypto.subtle
  ) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ Web Crypto API.')
  }
  return window.crypto.subtle
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function assertOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  contextName: string
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      throw new Error(
        `${contextName} chứa trường không được phép: "${key}".`
      )
    }
  }
}

export function assertValidUnlockedVaultKey(
  vaultKey: CryptoKey | null | undefined
): asserts vaultKey is CryptoKey {
  if (
    !(vaultKey instanceof CryptoKey) ||
    vaultKey.algorithm.name !== 'AES-GCM'
  ) {
    throw new Error(
      'Thao tác Sao lưu & Khôi phục chỉ được phép khi Vault đang mở khóa.'
    )
  }
}

export function validateBackupPasswordInput(
  password: string,
  confirmPassword?: string
): { valid: boolean; errorMessage: string | null } {
  if (typeof password !== 'string' || password.trim().length === 0) {
    return {
      valid: false,
      errorMessage: 'Mật khẩu sao lưu không được để trống.',
    }
  }
  if (password.length < MIN_BACKUP_PASSWORD_LENGTH) {
    return {
      valid: false,
      errorMessage: `Mật khẩu sao lưu phải có ít nhất ${MIN_BACKUP_PASSWORD_LENGTH} ký tự.`,
    }
  }
  if (confirmPassword !== undefined && password !== confirmPassword) {
    return {
      valid: false,
      errorMessage: 'Mật khẩu xác nhận không khớp.',
    }
  }
  return { valid: true, errorMessage: null }
}

export function validateBackupFileSize(byteLength: number): void {
  if (
    typeof byteLength !== 'number' ||
    !Number.isSafeInteger(byteLength) ||
    byteLength <= 0
  ) {
    throw new Error('Kích thước tệp sao lưu không hợp lệ hoặc tệp rỗng.')
  }
  if (byteLength > MAX_BACKUP_FILE_BYTES) {
    throw new Error(
      `Kích thước tệp sao lưu vượt quá giới hạn cho phép (tối đa 10 MB).`
    )
  }
}

export function validateBackupRecordCount(count: number): void {
  if (!isNonNegativeSafeInteger(count)) {
    throw new Error('Số lượng bản ghi trong bản sao lưu không hợp lệ.')
  }
  if (count > MAX_BACKUP_RECORDS) {
    throw new Error(
      `Số lượng bản ghi vượt quá giới hạn cho phép (tối đa ${MAX_BACKUP_RECORDS} bản ghi).`
    )
  }
}

export function validateBackupManifest(
  manifest: unknown
): asserts manifest is BackupManifest {
  if (!isPlainObject(manifest)) {
    throw new Error('Manifest của tệp sao lưu không đúng định dạng đối tượng.')
  }

  const allowedKeys = new Set([
    'format',
    'backupFormatVersion',
    'schemaVersion',
    'createdAt',
    'sourceGeneration',
    'sourceRevision',
    'recordCount',
    'kdfIterations',
    'kdfSalt',
    'iv',
  ])
  assertOnlyAllowedKeys(manifest, allowedKeys, 'BackupManifest')

  if (manifest.format !== BACKUP_FORMAT_NAME) {
    throw new Error('Định dạng tệp sao lưu không phải của MyLife – Personal OS.')
  }
  if (manifest.backupFormatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(
      `Phiên bản định dạng tệp sao lưu (${String(manifest.backupFormatVersion)}) không được hỗ trợ.`
    )
  }
  if (manifest.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new Error(
      `Phiên bản schema dữ liệu sao lưu (${String(manifest.schemaVersion)}) không được hỗ trợ.`
    )
  }
  if (!isNonEmptyString(manifest.createdAt)) {
    throw new Error('Manifest thiếu thời điểm tạo (createdAt) hợp lệ.')
  }
  if (!isPositiveSafeInteger(manifest.sourceGeneration)) {
    throw new Error('Manifest có sourceGeneration không hợp lệ.')
  }
  if (!isNonNegativeSafeInteger(manifest.sourceRevision)) {
    throw new Error('Manifest có sourceRevision không hợp lệ.')
  }

  validateBackupRecordCount(manifest.recordCount as number)

  if (manifest.kdfIterations !== PBKDF2_ITERATIONS) {
    throw new Error('Thông số kdfIterations trong tệp sao lưu không được hỗ trợ.')
  }
  if (!isNonEmptyString(manifest.kdfSalt) || !isNonEmptyString(manifest.iv)) {
    throw new Error('Manifest thiếu thông số muối (kdfSalt) hoặc IV hợp lệ.')
  }
}

export function validateBackupFileStructure(
  parsed: unknown
): asserts parsed is MyLifeBackupFile {
  if (!isPlainObject(parsed)) {
    throw new Error('Nội dung tệp sao lưu không phải là đối tượng JSON hợp lệ.')
  }
  const allowedKeys = new Set(['manifest', 'ciphertext'])
  assertOnlyAllowedKeys(parsed, allowedKeys, 'MyLifeBackupFile')

  validateBackupManifest(parsed.manifest)

  if (!isNonEmptyString(parsed.ciphertext)) {
    throw new Error('Tệp sao lưu thiếu dữ liệu mã hóa (ciphertext) hợp lệ.')
  }
}

export function buildCanonicalBackupAadBytes(
  manifest: BackupManifest
): Uint8Array {
  validateBackupManifest(manifest)
  const canonicalObject = {
    aadContext: BACKUP_AAD_CONTEXT,
    format: manifest.format,
    backupFormatVersion: manifest.backupFormatVersion,
    schemaVersion: manifest.schemaVersion,
    createdAt: manifest.createdAt,
    sourceGeneration: manifest.sourceGeneration,
    sourceRevision: manifest.sourceRevision,
    recordCount: manifest.recordCount,
    kdfIterations: manifest.kdfIterations,
    kdfSalt: manifest.kdfSalt,
    iv: manifest.iv,
  }
  return utf8ToBytes(JSON.stringify(canonicalObject))
}

function validateAndNormalizeBackupRecords(
  rawRecords: unknown,
  expectedCount: number
): BackupRecordItem[] {
  if (!Array.isArray(rawRecords)) {
    throw new Error('Danh sách bản ghi bên trong tệp sao lưu không hợp lệ.')
  }
  validateBackupRecordCount(rawRecords.length)

  if (rawRecords.length !== expectedCount) {
    throw new Error(
      'Số lượng bản ghi thực tế sau giải mã không khớp với recordCount trong manifest.'
    )
  }

  const seenIds = new Set<string>()
  const validatedRecords: BackupRecordItem[] = []

  for (const item of rawRecords) {
    if (!isPlainObject(item)) {
      throw new Error('Một bản ghi trong gói sao lưu không đúng định dạng đối tượng.')
    }
    const allowedItemKeys = new Set([
      'id',
      'module',
      'schemaVersion',
      'createdAt',
      'updatedAt',
      'data',
    ])
    assertOnlyAllowedKeys(item, allowedItemKeys, 'BackupRecordItem')

    if (!isNonEmptyString(item.id)) {
      throw new Error('Bản ghi trong tệp sao lưu thiếu trường id hợp lệ.')
    }
    if (seenIds.has(item.id)) {
      throw new Error(
        `Phát hiện ID bản ghi bị trùng lặp trong tệp sao lưu: "${item.id}".`
      )
    }
    seenIds.add(item.id)

    if (!isValidModuleKey(item.module)) {
      throw new Error(
        `Bản ghi "${item.id}" có module không hợp lệ: "${String(item.module)}".`
      )
    }
    if (item.schemaVersion !== BACKUP_SCHEMA_VERSION) {
      throw new Error(
        `Bản ghi "${item.id}" có schemaVersion (${String(item.schemaVersion)}) không được hỗ trợ.`
      )
    }
    if (!isNonEmptyString(item.createdAt) || !isNonEmptyString(item.updatedAt)) {
      throw new Error(
        `Bản ghi "${item.id}" thiếu mốc thời gian createdAt/updatedAt hợp lệ.`
      )
    }

    // Kiểm tra dữ liệu nghiệp vụ bằng runtime validator đã có
    validateRecordPayloadByModule(item.module, item.id, item.data)

    validatedRecords.push({
      id: item.id,
      module: item.module,
      schemaVersion: item.schemaVersion,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      data: item.data,
    })
  }

  return validatedRecords
}

function buildBackupFileName(isoTimestamp: string): string {
  const datePart = isoTimestamp.slice(0, 10)
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(datePart)
    ? datePart
    : new Date().toISOString().slice(0, 10)
  return `mylife-backup-${safeDate}.mylife.json`
}

/**
 * Đóng gói và mã hóa một danh sách BackupRecordItem bằng BackupKey và AES-GCM.
 */
export async function encryptBackupBundle(params: {
  backupPassword: string
  createdAt: string
  sourceGeneration: number
  sourceRevision: number
  records: BackupRecordItem[]
}): Promise<{
  backupFile: MyLifeBackupFile
  jsonString: string
  byteLength: number
}> {
  const subtle = assertSubtleCrypto()

  const passCheck = validateBackupPasswordInput(params.backupPassword)
  if (!passCheck.valid) {
    throw new Error(passCheck.errorMessage ?? 'Mật khẩu sao lưu không hợp lệ.')
  }

  validateBackupRecordCount(params.records.length)
  const validatedRecords = validateAndNormalizeBackupRecords(
    params.records,
    params.records.length
  )

  let saltBytes: Uint8Array | null = null
  let ivBytes: Uint8Array | null = null
  let aadBytes: Uint8Array | null = null
  let plaintextBytes: Uint8Array | null = null
  let ivBuffer: ArrayBuffer | null = null
  let aadBuffer: ArrayBuffer | null = null
  let plaintextBuffer: ArrayBuffer | null = null
  let encryptedBuffer: ArrayBuffer | null = null
  let ciphertextBytes: Uint8Array | null = null
  let jsonBytes: Uint8Array | null = null

  try {
    saltBytes = generateSalt()
    ivBytes = generateIv()

    const manifest: BackupManifest = {
      format: BACKUP_FORMAT_NAME,
      backupFormatVersion: BACKUP_FORMAT_VERSION,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      createdAt: params.createdAt,
      sourceGeneration: params.sourceGeneration,
      sourceRevision: params.sourceRevision,
      recordCount: validatedRecords.length,
      kdfIterations: PBKDF2_ITERATIONS,
      kdfSalt: bytesToBase64(saltBytes),
      iv: bytesToBase64(ivBytes),
    }

    validateBackupManifest(manifest)

    const innerPayload: InnerBackupPayload = {
      format: manifest.format,
      backupFormatVersion: manifest.backupFormatVersion,
      schemaVersion: manifest.schemaVersion,
      createdAt: manifest.createdAt,
      sourceGeneration: manifest.sourceGeneration,
      sourceRevision: manifest.sourceRevision,
      recordCount: manifest.recordCount,
      records: validatedRecords,
    }

    aadBytes = buildCanonicalBackupAadBytes(manifest)
    plaintextBytes = utf8ToBytes(JSON.stringify(innerPayload))

    ivBuffer = toArrayBuffer(ivBytes)
    aadBuffer = toArrayBuffer(aadBytes)
    plaintextBuffer = toArrayBuffer(plaintextBytes)

    const backupKey = await deriveBackupKey(
      params.backupPassword,
      saltBytes,
      PBKDF2_ITERATIONS
    )

    encryptedBuffer = await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: ivBuffer,
        additionalData: aadBuffer,
        tagLength: GCM_TAG_BIT_LENGTH,
      },
      backupKey,
      plaintextBuffer
    )

    ciphertextBytes = fromArrayBuffer(encryptedBuffer)

    const backupFile: MyLifeBackupFile = {
      manifest,
      ciphertext: bytesToBase64(ciphertextBytes),
    }

    const jsonString = JSON.stringify(backupFile, null, 2)
    jsonBytes = utf8ToBytes(jsonString)
    const byteLength = jsonBytes.byteLength

    validateBackupFileSize(byteLength)

    return {
      backupFile,
      jsonString,
      byteLength,
    }
  } finally {
    wipeBuffer(saltBytes)
    wipeBuffer(ivBytes)
    wipeBuffer(aadBytes)
    wipeBuffer(plaintextBytes)
    wipeBuffer(ciphertextBytes)
    wipeBuffer(jsonBytes)
    wipeArrayBuffer(ivBuffer)
    wipeArrayBuffer(aadBuffer)
    wipeArrayBuffer(plaintextBuffer)
    wipeArrayBuffer(encryptedBuffer)
  }
}

/**
 * Xuất bản sao lưu từ cơ sở dữ liệu hiện tại:
 * 1. Đọc snapshot nhất quán (VaultMetadata + envelopes của activeGeneration) trong 1 readonly transaction.
 * 2. Kiểm tra số lượng bản ghi, giải mã từng bản ghi bằng VaultKey trong RAM và kiểm tra validator nghiệp vụ.
 * 3. Mã hóa gói sao lưu bằng BackupKey riêng qua AES-GCM kèm Manifest AAD.
 * 4. Sinh Blob .mylife.json, kiểm tra giới hạn 10 MB và cập nhật lastBackedUpRevision = sourceRevision.
 */
export async function exportEncryptedBackup(params: {
  vaultKey: CryptoKey
  repository: EncryptedRepository
  backupPassword: string
  confirmBackupPassword?: string
  onBeforeMarkExported?: () => Promise<void>
}): Promise<ExportBackupResult> {
  assertValidUnlockedVaultKey(params.vaultKey)

  const passValidation = validateBackupPasswordInput(
    params.backupPassword,
    params.confirmBackupPassword
  )
  if (!passValidation.valid) {
    throw new Error(
      passValidation.errorMessage ?? 'Mật khẩu sao lưu không hợp lệ.'
    )
  }

  // 1. Lấy snapshot nhất quán trong một readonly transaction
  const snapshot = await params.repository.getConsistentBackupSnapshot()
  validateBackupRecordCount(snapshot.envelopes.length)

  // 2. Giải mã từng bản ghi bằng VaultKey trong RAM và kiểm tra validator nghiệp vụ
  const decryptedItems: BackupRecordItem[] = []
  const seenIds = new Set<string>()

  for (const envelope of snapshot.envelopes) {
    if (seenIds.has(envelope.id)) {
      throw new Error(
        `Phát hiện ID bản ghi trùng lặp khi xuất sao lưu: "${envelope.id}".`
      )
    }
    seenIds.add(envelope.id)

    const decrypted = await decryptRecord<unknown>(params.vaultKey, envelope)
    if (!isValidModuleKey(decrypted.metadata.module)) {
      throw new Error(
        `Bản ghi "${envelope.id}" có module không hợp lệ: "${decrypted.metadata.module}".`
      )
    }

    validateRecordPayloadByModule(
      decrypted.metadata.module,
      decrypted.metadata.id,
      decrypted.data
    )

    decryptedItems.push({
      id: decrypted.metadata.id,
      module: decrypted.metadata.module,
      schemaVersion: decrypted.metadata.schemaVersion,
      createdAt: decrypted.metadata.createdAt,
      updatedAt: decrypted.metadata.updatedAt,
      data: decrypted.data,
    })
  }

  const createdAt = new Date().toISOString()

  // 3. Mã hóa gói sao lưu bằng BackupKey và kiểm tra kích thước <= 10 MB
  const { backupFile, jsonString, byteLength } = await encryptBackupBundle({
    backupPassword: params.backupPassword,
    createdAt,
    sourceGeneration: snapshot.activeGeneration,
    sourceRevision: snapshot.currentRevision,
    records: decryptedItems,
  })

  const blob = new Blob([jsonString], {
    type: 'application/json;charset=utf-8',
  })
  validateBackupFileSize(blob.size)

  // Hook phục vụ kiểm thử trường hợp dữ liệu thay đổi trong lúc đang tạo file sao lưu
  if (params.onBeforeMarkExported) {
    await params.onBeforeMarkExported()
  }

  // 4. Cập nhật lastBackedUpRevision đúng bằng sourceRevision của snapshot đã chụp
  const updatedVaultMeta = await params.repository.markBackupExported(
    snapshot.currentRevision,
    createdAt
  )

  return {
    fileName: buildBackupFileName(createdAt),
    jsonString,
    blob,
    byteLength,
    manifest: backupFile.manifest,
    updatedVaultMeta,
  }
}

/**
 * Kích hoạt tải xuống tệp .mylife.json trên trình duyệt khi người dùng bấm nút.
 */
export function triggerBackupFileDownload(blob: Blob, fileName: string): void {
  validateBackupFileSize(blob.size)
  const url = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = fileName.endsWith('.mylife.json')
      ? fileName
      : `${fileName}.mylife.json`
    anchor.rel = 'noopener'
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
  } finally {
    window.setTimeout(() => {
      URL.revokeObjectURL(url)
    }, 1000)
  }
}

/**
 * Kiểm tra kích thước chuỗi JSON, phân tích cấu trúc, dẫn xuất BackupKey,
 * xác thực AES-GCM + Manifest AAD và xác thực toàn bộ bản ghi trong RAM trước khi khôi phục.
 */
export async function prepareBackupRestoreFromText(
  rawJsonText: string,
  backupPassword: string
): Promise<PreparedBackupRestore> {
  const subtle = assertSubtleCrypto()

  if (typeof rawJsonText !== 'string' || rawJsonText.trim().length === 0) {
    throw new Error('Nội dung tệp sao lưu trống hoặc không hợp lệ.')
  }
  if (typeof backupPassword !== 'string' || backupPassword.trim().length === 0) {
    throw new Error('Vui lòng nhập mật khẩu sao lưu để giải mã tệp.')
  }

  let rawUtf8Bytes: Uint8Array | null = null
  let saltBytes: Uint8Array | null = null
  let ivBytes: Uint8Array | null = null
  let ciphertextBytes: Uint8Array | null = null
  let aadBytes: Uint8Array | null = null
  let ivBuffer: ArrayBuffer | null = null
  let aadBuffer: ArrayBuffer | null = null
  let ciphertextBuffer: ArrayBuffer | null = null
  let decryptedBuffer: ArrayBuffer | null = null
  let decryptedBytes: Uint8Array | null = null

  try {
    rawUtf8Bytes = utf8ToBytes(rawJsonText)
    const byteLength = rawUtf8Bytes.byteLength
    validateBackupFileSize(byteLength)

    let parsedOuter: unknown
    try {
      parsedOuter = JSON.parse(rawJsonText)
    } catch {
      throw new Error('Tệp sao lưu không phải là định dạng JSON hợp lệ.')
    }

    validateBackupFileStructure(parsedOuter)
    const { manifest, ciphertext } = parsedOuter

    saltBytes = base64ToBytes(manifest.kdfSalt)
    ivBytes = base64ToBytes(manifest.iv)
    ciphertextBytes = base64ToBytes(ciphertext)

    if (saltBytes.byteLength !== SALT_BYTE_LENGTH) {
      throw new Error('Muối mật mã (kdfSalt) trong tệp sao lưu có độ dài không hợp lệ.')
    }
    if (ivBytes.byteLength !== IV_BYTE_LENGTH) {
      throw new Error('Vector khởi tạo (IV) trong tệp sao lưu có độ dài không hợp lệ.')
    }
    if (ciphertextBytes.byteLength < GCM_MIN_CIPHERTEXT_BYTE_LENGTH) {
      throw new Error('Dữ liệu mã hóa trong tệp sao lưu bị thiếu hoặc bị cắt cụt.')
    }

    aadBytes = buildCanonicalBackupAadBytes(manifest)
    ivBuffer = toArrayBuffer(ivBytes)
    aadBuffer = toArrayBuffer(aadBytes)
    ciphertextBuffer = toArrayBuffer(ciphertextBytes)

    const backupKey = await deriveBackupKey(
      backupPassword,
      saltBytes,
      manifest.kdfIterations
    )

    try {
      decryptedBuffer = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: ivBuffer,
          additionalData: aadBuffer,
          tagLength: GCM_TAG_BIT_LENGTH,
        },
        backupKey,
        ciphertextBuffer
      )
    } catch {
      throw new Error(
        'Không thể giải mã tệp sao lưu: Mật khẩu sao lưu không đúng hoặc tệp đã bị sửa đổi.'
      )
    }

    decryptedBytes = fromArrayBuffer(decryptedBuffer)
    const innerJsonText = bytesToUtf8(decryptedBytes)

    let parsedInner: unknown
    try {
      parsedInner = JSON.parse(innerJsonText)
    } catch {
      throw new Error('Nội dung bên trong gói sao lưu không phải là JSON hợp lệ.')
    }

    if (!isPlainObject(parsedInner)) {
      throw new Error('Cấu trúc dữ liệu bên trong gói sao lưu không hợp lệ.')
    }

    const allowedInnerKeys = new Set([
      'format',
      'backupFormatVersion',
      'schemaVersion',
      'createdAt',
      'sourceGeneration',
      'sourceRevision',
      'recordCount',
      'records',
    ])
    assertOnlyAllowedKeys(parsedInner, allowedInnerKeys, 'InnerBackupPayload')

    // Kiểm tra đối chiếu metadata ngoài (manifest) khớp chính xác với nội dung đã giải mã
    if (
      parsedInner.format !== manifest.format ||
      parsedInner.backupFormatVersion !== manifest.backupFormatVersion ||
      parsedInner.schemaVersion !== manifest.schemaVersion ||
      parsedInner.createdAt !== manifest.createdAt ||
      parsedInner.sourceGeneration !== manifest.sourceGeneration ||
      parsedInner.sourceRevision !== manifest.sourceRevision ||
      parsedInner.recordCount !== manifest.recordCount
    ) {
      throw new Error(
        'Phát hiện sai lệch metadata giữa manifest bên ngoài và nội dung đã giải mã bên trong.'
      )
    }

    const validatedRecords = validateAndNormalizeBackupRecords(
      parsedInner.records,
      manifest.recordCount
    )

    return {
      manifest,
      byteLength,
      records: validatedRecords,
    }
  } finally {
    wipeBuffer(rawUtf8Bytes)
    wipeBuffer(saltBytes)
    wipeBuffer(ivBytes)
    wipeBuffer(ciphertextBytes)
    wipeBuffer(aadBytes)
    wipeBuffer(decryptedBytes)
    wipeArrayBuffer(ivBuffer)
    wipeArrayBuffer(aadBuffer)
    wipeArrayBuffer(ciphertextBuffer)
    wipeArrayBuffer(decryptedBuffer)
  }
}

/**
 * Kiểm tra kích thước File/Blob trước khi đọc text và chuẩn bị dữ liệu khôi phục trong RAM.
 */
export async function prepareBackupRestoreFromFile(
  file: Blob,
  backupPassword: string
): Promise<PreparedBackupRestore> {
  if (!(file instanceof Blob)) {
    throw new Error('Tệp sao lưu được chọn không hợp lệ.')
  }
  // Kiểm tra kích thước file ngay trước khi gọi file.text() và JSON.parse()
  validateBackupFileSize(file.size)
  const rawText = await file.text()
  return prepareBackupRestoreFromText(rawText, backupPassword)
}

/**
 * Thực thi khôi phục sau khi người dùng đã xem thông tin và xác nhận:
 * 1. Kiểm tra lại toàn bộ bản ghi, schema nghiệp vụ và không trùng ID.
 * 2. Đọc VaultMetadata hiện tại để xác định nextGeneration = activeGeneration + 1.
 * 3. Mã hóa lại từng bản ghi bằng VaultKey hiện tại với generation mới trong RAM.
 * 4. Ghi nguyên tử vào IndexedDB qua một readwrite transaction duy nhất.
 */
export async function executePreparedRestore(params: {
  vaultKey: CryptoKey
  repository: EncryptedRepository
  preparedBackup: PreparedBackupRestore
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)

  const { manifest, records } = params.preparedBackup
  validateBackupManifest(manifest)
  const validatedRecords = validateAndNormalizeBackupRecords(
    records,
    manifest.recordCount
  )

  const currentMeta = await params.repository.getVaultMetadata()
  if (!currentMeta) {
    throw new Error('Vault hiện tại chưa được khởi tạo.')
  }

  const expectedCurrentGeneration = currentMeta.activeGeneration
  const expectedCurrentRevision = currentMeta.currentRevision
  const nextGeneration = expectedCurrentGeneration + 1

  const reEncryptedEnvelopes: EncryptedRecordEnvelope[] = []
  for (const item of validatedRecords) {
    const metadata: RecordMetadata = {
      id: item.id,
      module: item.module,
      schemaVersion: item.schemaVersion,
      generation: nextGeneration,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }

    const envelope = await encryptRecord(
      params.vaultKey,
      metadata,
      item.data
    )
    reEncryptedEnvelopes.push(envelope)
  }

  return params.repository.commitGenerationRestore({
    expectedCurrentGeneration,
    expectedCurrentRevision,
    nextGeneration,
    envelopes: reEncryptedEnvelopes,
  })
}


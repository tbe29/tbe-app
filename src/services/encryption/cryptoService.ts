/**
 * MyLife – Personal OS | Web Crypto API Encryption Service (Milestone 0.2)
 *
 * Lưu ý kỹ thuật về bộ nhớ:
 * Dịch vụ này gọi wipeBuffer() và wipeArrayBuffer() trong các khối finally để ghi đè
 * các bộ đệm nhị phân trung gian (mật khẩu, dữ liệu rõ, salt, IV, AAD). Đây là biện pháp
 * giảm thời gian tồn tại của buffer trong RAM, không thể xóa các chuỗi bất biến (string)
 * và không bảo đảm xóa tuyệt đối mọi bản sao do runtime JavaScript quản lý.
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

export const SALT_BYTE_LENGTH = 16
export const IV_BYTE_LENGTH = 12
export const GCM_TAG_BIT_LENGTH = 128
export const GCM_MIN_CIPHERTEXT_BYTE_LENGTH = 16
export const PBKDF2_ITERATIONS = 600_000
export const MIN_SAFE_PBKDF2_ITERATIONS = 100_000
export const MAX_SAFE_PBKDF2_ITERATIONS = 1_000_000
export const AES_KEY_BIT_LENGTH = 256

export type KeyPurpose = 'vault' | 'backup'

const KDF_DOMAIN_PREFIX: Record<KeyPurpose, string> = {
  vault: 'MYLIFE_KDF_DOMAIN_V1:vault:',
  backup: 'MYLIFE_KDF_DOMAIN_V1:backup:',
}

const CANARY_AAD_CONTEXT = 'MYLIFE_VAULT_CANARY_AAD_V1'
const CANARY_EXPECTED_PURPOSE = 'MYLIFE_VAULT_VERIFIED_V1'

export interface RecordMetadata {
  id: string
  module: string
  schemaVersion: number
  generation: number
  createdAt: string
  updatedAt: string
}

export interface EncryptedRecordEnvelope extends RecordMetadata {
  iv: string
  ciphertext: string
}

interface InnerEncryptedPayload<T> extends RecordMetadata {
  data: T
}

export interface VaultCanaryBundle {
  version: 1
  kdfIterations: number
  kdfSalt: string
  canaryIv: string
  canaryCiphertext: string
}

interface CanaryInnerPayload {
  version: 1
  purpose: string
  createdAt: string
}

function assertWebCryptoAvailable(): SubtleCrypto {
  if (
    typeof window === 'undefined' ||
    !window.crypto ||
    !window.crypto.subtle ||
    typeof window.crypto.getRandomValues !== 'function'
  ) {
    throw new Error(
      'Trình duyệt hiện tại không hỗ trợ Web Crypto API (yêu cầu HTTPS hoặc localhost).'
    )
  }
  return window.crypto.subtle
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Kiểm tra tính hợp lệ của các trường siêu dữ liệu bản ghi.
 */
export function validateRecordMetadata(meta: unknown): asserts meta is RecordMetadata {
  if (!isPlainObject(meta)) {
    throw new Error('Siêu dữ liệu bản ghi không đúng cấu trúc đối tượng.')
  }
  if (!isNonEmptyString(meta.id)) {
    throw new Error('Trường id của bản ghi không hợp lệ.')
  }
  if (!isNonEmptyString(meta.module)) {
    throw new Error('Trường module của bản ghi không hợp lệ.')
  }
  if (!isPositiveSafeInteger(meta.schemaVersion)) {
    throw new Error('Trường schemaVersion phải là số nguyên dương.')
  }
  if (!isPositiveSafeInteger(meta.generation)) {
    throw new Error('Trường generation phải là số nguyên dương.')
  }
  if (!isNonEmptyString(meta.createdAt)) {
    throw new Error('Trường createdAt của bản ghi không hợp lệ.')
  }
  if (!isNonEmptyString(meta.updatedAt)) {
    throw new Error('Trường updatedAt của bản ghi không hợp lệ.')
  }
}

/**
 * Kiểm tra cấu trúc vỏ ngoài của bản ghi mã hóa trước khi giải mã.
 */
export function validateEncryptedEnvelope(
  envelope: unknown
): asserts envelope is EncryptedRecordEnvelope {
  validateRecordMetadata(envelope)
  const candidate = envelope as unknown as Record<string, unknown>
  if (!isNonEmptyString(candidate.iv)) {
    throw new Error('Vỏ bản ghi thiếu vector khởi tạo (iv) hợp lệ.')
  }
  if (!isNonEmptyString(candidate.ciphertext)) {
    throw new Error('Vỏ bản ghi thiếu dữ liệu mã hóa (ciphertext) hợp lệ.')
  }
}

/**
 * Chuẩn hóa siêu dữ liệu theo thứ tự trường cố định để tạo AAD ổn định cho AES-GCM.
 */
export function buildCanonicalRecordAadBytes(meta: RecordMetadata): Uint8Array {
  validateRecordMetadata(meta)
  const canonicalObject = {
    aadVersion: 1,
    id: meta.id,
    module: meta.module,
    schemaVersion: meta.schemaVersion,
    generation: meta.generation,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  }
  return utf8ToBytes(JSON.stringify(canonicalObject))
}

/**
 * Sinh muối ngẫu nhiên 16 byte bằng CSPRNG của trình duyệt.
 */
export function generateSalt(): Uint8Array {
  assertWebCryptoAvailable()
  const salt = new Uint8Array(SALT_BYTE_LENGTH)
  window.crypto.getRandomValues(salt)
  return salt
}

/**
 * Sinh vector khởi tạo (IV) ngẫu nhiên 12 byte cho AES-GCM.
 */
export function generateIv(): Uint8Array {
  assertWebCryptoAvailable()
  const iv = new Uint8Array(IV_BYTE_LENGTH)
  window.crypto.getRandomValues(iv)
  return iv
}

/**
 * Hàm nền tảng dẫn xuất khóa AES-GCM 256-bit bằng PBKDF2 + HMAC-SHA-256.
 * Áp dụng phân tách miền mật mã (domain separation) theo purpose ('vault' | 'backup')
 * để đảm bảo hai mục đích không bao giờ sinh ra cùng một khóa.
 */
export async function deriveAesGcmKey(
  passphrase: string,
  saltBytes: Uint8Array,
  purpose: KeyPurpose,
  iterations: number = PBKDF2_ITERATIONS
): Promise<CryptoKey> {
  const subtle = assertWebCryptoAvailable()

  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('Mật khẩu dẫn xuất khóa không được để trống.')
  }
  if (!(saltBytes instanceof Uint8Array) || saltBytes.byteLength !== SALT_BYTE_LENGTH) {
    throw new Error(`Muối mật mã (salt) phải có độ dài đúng ${SALT_BYTE_LENGTH} byte.`)
  }
  if (purpose !== 'vault' && purpose !== 'backup') {
    throw new Error('Mục đích dẫn xuất khóa (purpose) không hợp lệ.')
  }
  if (
    !isPositiveSafeInteger(iterations) ||
    iterations < MIN_SAFE_PBKDF2_ITERATIONS ||
    iterations > MAX_SAFE_PBKDF2_ITERATIONS
  ) {
    throw new Error('Số vòng lặp PBKDF2 nằm ngoài giới hạn an toàn cho phép.')
  }

  let passphraseBytes: Uint8Array | null = null
  let passphraseBuffer: ArrayBuffer | null = null
  let domainPrefixBytes: Uint8Array | null = null
  let domainSaltBytes: Uint8Array | null = null
  let domainSaltBuffer: ArrayBuffer | null = null

  try {
    passphraseBytes = utf8ToBytes(passphrase)
    passphraseBuffer = toArrayBuffer(passphraseBytes)

    domainPrefixBytes = utf8ToBytes(KDF_DOMAIN_PREFIX[purpose])
    domainSaltBytes = new Uint8Array(
      domainPrefixBytes.byteLength + saltBytes.byteLength
    )
    domainSaltBytes.set(domainPrefixBytes, 0)
    domainSaltBytes.set(saltBytes, domainPrefixBytes.byteLength)
    domainSaltBuffer = toArrayBuffer(domainSaltBytes)

    const baseKey = await subtle.importKey(
      'raw',
      passphraseBuffer,
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    )

    return await subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: domainSaltBuffer,
        iterations,
        hash: 'SHA-256',
      },
      baseKey,
      {
        name: 'AES-GCM',
        length: AES_KEY_BIT_LENGTH,
      },
      false,
      ['encrypt', 'decrypt']
    )
  } catch {
    throw new Error('Không thể dẫn xuất khóa bảo mật từ thông tin đã cung cấp.')
  } finally {
    wipeBuffer(passphraseBytes)
    wipeArrayBuffer(passphraseBuffer)
    wipeBuffer(domainPrefixBytes)
    wipeBuffer(domainSaltBytes)
    wipeArrayBuffer(domainSaltBuffer)
  }
}

/**
 * Dẫn xuất khóa cơ sở dữ liệu cục bộ (VaultKey) với miền mật mã 'vault'.
 */
export async function deriveVaultKey(
  passphrase: string,
  vaultSaltBytes: Uint8Array,
  iterations: number = PBKDF2_ITERATIONS
): Promise<CryptoKey> {
  return deriveAesGcmKey(passphrase, vaultSaltBytes, 'vault', iterations)
}

/**
 * Dẫn xuất khóa sao lưu độc lập (BackupKey) với miền mật mã 'backup'.
 */
export async function deriveBackupKey(
  backupPassword: string,
  backupSaltBytes: Uint8Array,
  iterations: number = PBKDF2_ITERATIONS
): Promise<CryptoKey> {
  return deriveAesGcmKey(backupPassword, backupSaltBytes, 'backup', iterations)
}

/**
 * Mã hóa một bản ghi có cấu trúc JSON bằng AES-GCM 256-bit kèm xác thực AAD.
 */
export async function encryptRecord<T>(
  key: CryptoKey,
  metadata: RecordMetadata,
  data: T
): Promise<EncryptedRecordEnvelope> {
  const subtle = assertWebCryptoAvailable()
  if (!(key instanceof CryptoKey) || key.algorithm.name !== 'AES-GCM') {
    throw new Error('Khóa mã hóa không phải là khóa AES-GCM hợp lệ.')
  }
  validateRecordMetadata(metadata)
  if (data === undefined) {
    throw new Error('Dữ liệu cần mã hóa không được là undefined.')
  }

  let ivBytes: Uint8Array | null = null
  let aadBytes: Uint8Array | null = null
  let plaintextBytes: Uint8Array | null = null
  let ivBuffer: ArrayBuffer | null = null
  let aadBuffer: ArrayBuffer | null = null
  let plaintextBuffer: ArrayBuffer | null = null
  let encryptedBuffer: ArrayBuffer | null = null
  let ciphertextBytes: Uint8Array | null = null

  try {
    ivBytes = generateIv()
    aadBytes = buildCanonicalRecordAadBytes(metadata)

    const innerPayload: InnerEncryptedPayload<T> = {
      id: metadata.id,
      module: metadata.module,
      schemaVersion: metadata.schemaVersion,
      generation: metadata.generation,
      createdAt: metadata.createdAt,
      updatedAt: metadata.updatedAt,
      data,
    }

    const serialized = JSON.stringify(innerPayload)
    if (typeof serialized !== 'string') {
      throw new Error('Không thể tuần tự hóa dữ liệu bản ghi sang JSON.')
    }

    plaintextBytes = utf8ToBytes(serialized)
    ivBuffer = toArrayBuffer(ivBytes)
    aadBuffer = toArrayBuffer(aadBytes)
    plaintextBuffer = toArrayBuffer(plaintextBytes)

    encryptedBuffer = await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: ivBuffer,
        additionalData: aadBuffer,
        tagLength: GCM_TAG_BIT_LENGTH,
      },
      key,
      plaintextBuffer
    )

    ciphertextBytes = fromArrayBuffer(encryptedBuffer)

    return {
      id: metadata.id,
      module: metadata.module,
      schemaVersion: metadata.schemaVersion,
      generation: metadata.generation,
      createdAt: metadata.createdAt,
      updatedAt: metadata.updatedAt,
      iv: bytesToBase64(ivBytes),
      ciphertext: bytesToBase64(ciphertextBytes),
    }
  } catch {
    throw new Error('Quá trình mã hóa bản ghi thất bại.')
  } finally {
    wipeBuffer(ivBytes)
    wipeBuffer(aadBytes)
    wipeBuffer(plaintextBytes)
    wipeBuffer(ciphertextBytes)
    wipeArrayBuffer(ivBuffer)
    wipeArrayBuffer(aadBuffer)
    wipeArrayBuffer(plaintextBuffer)
    wipeArrayBuffer(encryptedBuffer)
  }
}

/**
 * Giải mã và xác thực đa lớp một EncryptedRecordEnvelope:
 * 1. Kiểm tra định dạng envelope và độ dài IV/ciphertext.
 * 2. Xác thực mật mã AES-GCM cùng AAD của vỏ ngoài.
 * 3. Kiểm tra đối chiếu Inner-Outer Binding giữa dữ liệu bên trong JSON và vỏ ngoài.
 */
export async function decryptRecord<T>(
  key: CryptoKey,
  envelope: unknown
): Promise<{ metadata: RecordMetadata; data: T }> {
  const subtle = assertWebCryptoAvailable()
  if (!(key instanceof CryptoKey) || key.algorithm.name !== 'AES-GCM') {
    throw new Error('Khóa giải mã không phải là khóa AES-GCM hợp lệ.')
  }

  validateEncryptedEnvelope(envelope)

  let ivBytes: Uint8Array | null = null
  let ciphertextBytes: Uint8Array | null = null
  let aadBytes: Uint8Array | null = null
  let ivBuffer: ArrayBuffer | null = null
  let aadBuffer: ArrayBuffer | null = null
  let ciphertextBuffer: ArrayBuffer | null = null
  let decryptedBuffer: ArrayBuffer | null = null
  let decryptedBytes: Uint8Array | null = null

  try {
    ivBytes = base64ToBytes(envelope.iv)
    ciphertextBytes = base64ToBytes(envelope.ciphertext)

    if (ivBytes.byteLength !== IV_BYTE_LENGTH) {
      throw new Error('Vector khởi tạo (IV) của bản ghi có độ dài không hợp lệ.')
    }

    if (ciphertextBytes.byteLength < GCM_MIN_CIPHERTEXT_BYTE_LENGTH) {
      throw new Error(
        'Dữ liệu mã hóa (ciphertext) ngắn hơn độ dài thẻ xác thực tối thiểu.'
      )
    }

    aadBytes = buildCanonicalRecordAadBytes(envelope)
    ivBuffer = toArrayBuffer(ivBytes)
    aadBuffer = toArrayBuffer(aadBytes)
    ciphertextBuffer = toArrayBuffer(ciphertextBytes)

    try {
      decryptedBuffer = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: ivBuffer,
          additionalData: aadBuffer,
          tagLength: GCM_TAG_BIT_LENGTH,
        },
        key,
        ciphertextBuffer
      )
    } catch {
      throw new Error(
        'Giải mã thất bại: Sai khóa bảo mật hoặc bản ghi/siêu dữ liệu đã bị sửa đổi.'
      )
    }

    decryptedBytes = fromArrayBuffer(decryptedBuffer)

    const jsonText = bytesToUtf8(decryptedBytes)
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonText)
    } catch {
      throw new Error('Nội dung sau giải mã không phải là JSON hợp lệ.')
    }

    if (!isPlainObject(parsed) || !('data' in parsed)) {
      throw new Error('Cấu trúc dữ liệu bên trong bản ghi không hợp lệ.')
    }

    // Đối chiếu Inner-Outer Binding: siêu dữ liệu bên trong phải khớp tuyệt đối với vỏ ngoài
    if (
      parsed.id !== envelope.id ||
      parsed.module !== envelope.module ||
      parsed.schemaVersion !== envelope.schemaVersion ||
      parsed.generation !== envelope.generation ||
      parsed.createdAt !== envelope.createdAt ||
      parsed.updatedAt !== envelope.updatedAt
    ) {
      throw new Error(
        'Phát hiện sai lệch siêu dữ liệu giữa vỏ bản ghi và nội dung bên trong.'
      )
    }

    return {
      metadata: {
        id: envelope.id,
        module: envelope.module,
        schemaVersion: envelope.schemaVersion,
        generation: envelope.generation,
        createdAt: envelope.createdAt,
        updatedAt: envelope.updatedAt,
      },
      data: parsed.data as T,
    }
  } finally {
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
 * Tạo gói Vault Canary để xác thực mật khẩu bằng mã hóa mà không lưu mật khẩu hay mã băm mật khẩu.
 */
export async function createVaultCanary(
  passphrase: string
): Promise<{ canary: VaultCanaryBundle; key: CryptoKey }> {
  const subtle = assertWebCryptoAvailable()

  let saltBytes: Uint8Array | null = null
  let ivBytes: Uint8Array | null = null
  let aadBytes: Uint8Array | null = null
  let plaintextBytes: Uint8Array | null = null
  let ivBuffer: ArrayBuffer | null = null
  let aadBuffer: ArrayBuffer | null = null
  let plaintextBuffer: ArrayBuffer | null = null
  let encryptedBuffer: ArrayBuffer | null = null
  let ciphertextBytes: Uint8Array | null = null

  try {
    saltBytes = generateSalt()
    ivBytes = generateIv()
    aadBytes = utf8ToBytes(CANARY_AAD_CONTEXT)

    const innerPayload: CanaryInnerPayload = {
      version: 1,
      purpose: CANARY_EXPECTED_PURPOSE,
      createdAt: new Date().toISOString(),
    }
    plaintextBytes = utf8ToBytes(JSON.stringify(innerPayload))

    ivBuffer = toArrayBuffer(ivBytes)
    aadBuffer = toArrayBuffer(aadBytes)
    plaintextBuffer = toArrayBuffer(plaintextBytes)

    const key = await deriveVaultKey(passphrase, saltBytes, PBKDF2_ITERATIONS)
    encryptedBuffer = await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: ivBuffer,
        additionalData: aadBuffer,
        tagLength: GCM_TAG_BIT_LENGTH,
      },
      key,
      plaintextBuffer
    )

    ciphertextBytes = fromArrayBuffer(encryptedBuffer)

    return {
      key,
      canary: {
        version: 1,
        kdfIterations: PBKDF2_ITERATIONS,
        kdfSalt: bytesToBase64(saltBytes),
        canaryIv: bytesToBase64(ivBytes),
        canaryCiphertext: bytesToBase64(ciphertextBytes),
      },
    }
  } finally {
    wipeBuffer(saltBytes)
    wipeBuffer(ivBytes)
    wipeBuffer(aadBytes)
    wipeBuffer(plaintextBytes)
    wipeBuffer(ciphertextBytes)
    wipeArrayBuffer(ivBuffer)
    wipeArrayBuffer(aadBuffer)
    wipeArrayBuffer(plaintextBuffer)
    wipeArrayBuffer(encryptedBuffer)
  }
}

/**
 * Kiểm tra mật khẩu người dùng nhập dựa trên Vault Canary.
 * Kiểm tra chặt chẽ kdfIterations === PBKDF2_ITERATIONS trước khi dẫn xuất khóa.
 */
export async function verifyVaultCanary(
  passphrase: string,
  canary: unknown
): Promise<{ verified: boolean; key: CryptoKey | null }> {
  const subtle = assertWebCryptoAvailable()

  if (!isPlainObject(canary)) {
    throw new Error('Dữ liệu Vault Canary không đúng định dạng.')
  }
  if (
    canary.version !== 1 ||
    !isPositiveSafeInteger(canary.kdfIterations) ||
    !isNonEmptyString(canary.kdfSalt) ||
    !isNonEmptyString(canary.canaryIv) ||
    !isNonEmptyString(canary.canaryCiphertext)
  ) {
    throw new Error('Cấu trúc Vault Canary thiếu trường bắt buộc hoặc sai phiên bản.')
  }

  // Chặn đứng dữ liệu Canary yêu cầu số vòng lặp tùy ý trước khi gọi PBKDF2
  if (canary.kdfIterations !== PBKDF2_ITERATIONS) {
    throw new Error(
      `Số vòng lặp KDF trong Vault Canary không được hỗ trợ (yêu cầu đúng ${PBKDF2_ITERATIONS}).`
    )
  }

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
    saltBytes = base64ToBytes(canary.kdfSalt)
    ivBytes = base64ToBytes(canary.canaryIv)
    ciphertextBytes = base64ToBytes(canary.canaryCiphertext)
    aadBytes = utf8ToBytes(CANARY_AAD_CONTEXT)

    if (
      saltBytes.byteLength !== SALT_BYTE_LENGTH ||
      ivBytes.byteLength !== IV_BYTE_LENGTH ||
      ciphertextBytes.byteLength < GCM_MIN_CIPHERTEXT_BYTE_LENGTH
    ) {
      throw new Error('Thông số nhị phân trong Vault Canary không hợp lệ.')
    }

    ivBuffer = toArrayBuffer(ivBytes)
    aadBuffer = toArrayBuffer(aadBytes)
    ciphertextBuffer = toArrayBuffer(ciphertextBytes)

    const candidateKey = await deriveVaultKey(
      passphrase,
      saltBytes,
      canary.kdfIterations
    )

    try {
      decryptedBuffer = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: ivBuffer,
          additionalData: aadBuffer,
          tagLength: GCM_TAG_BIT_LENGTH,
        },
        candidateKey,
        ciphertextBuffer
      )
    } catch {
      return { verified: false, key: null }
    }

    decryptedBytes = fromArrayBuffer(decryptedBuffer)

    const parsed: unknown = JSON.parse(bytesToUtf8(decryptedBytes))
    if (
      !isPlainObject(parsed) ||
      parsed.version !== 1 ||
      parsed.purpose !== CANARY_EXPECTED_PURPOSE
    ) {
      return { verified: false, key: null }
    }

    return { verified: true, key: candidateKey }
  } finally {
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


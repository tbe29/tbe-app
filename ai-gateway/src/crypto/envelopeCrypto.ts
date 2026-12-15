import type { EncryptedEnvelope, GatewayEnv } from '../types.ts'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export const AES_GCM_IV_BYTES = 12
export const AES_GCM_TAG_MIN_BYTES = 16

export class CloudCryptoError extends Error {
  readonly code:
    | 'CRYPTO_KEY_NOT_FOUND'
    | 'CRYPTO_INVALID_IV'
    | 'CRYPTO_INVALID_ENVELOPE'
    | 'CRYPTO_DECRYPT_FAILED'

  constructor(
    code:
      | 'CRYPTO_KEY_NOT_FOUND'
      | 'CRYPTO_INVALID_IV'
      | 'CRYPTO_INVALID_ENVELOPE'
      | 'CRYPTO_DECRYPT_FAILED',
    message: string
  ) {
    super(message)
    this.name = 'CloudCryptoError'
    this.code = code
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

export function base64ToBytes(value: string): Uint8Array {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CloudCryptoError('CRYPTO_INVALID_ENVELOPE', 'Chuỗi base64 rỗng hoặc không hợp lệ.')
  }
  try {
    const binary = atob(value)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i)
    }
    return out
  } catch {
    throw new CloudCryptoError('CRYPTO_INVALID_ENVELOPE', 'Không thể giải mã chuỗi base64.')
  }
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

export function buildCloudRecordAad(params: {
  keyVersion: number
  userId: string
  table: string
  recordId: string
}): Uint8Array {
  if (
    !Number.isSafeInteger(params.keyVersion) ||
    params.keyVersion < 1 ||
    !params.userId.trim() ||
    !params.table.trim() ||
    !params.recordId.trim()
  ) {
    throw new CloudCryptoError('CRYPTO_INVALID_ENVELOPE', 'Tham số AAD không hợp lệ.')
  }
  return textEncoder.encode(
    `v1|${params.keyVersion}|${params.userId}|${params.table}|${params.recordId}`
  )
}

export function resolveKekKeyring(
  env: Record<string, unknown> &
    Pick<
      GatewayEnv,
      'CLOUD_DATA_KEK_V1' | 'CLOUD_DATA_KEK_V2' | 'CLOUD_DATA_KEK_V3' | 'CLOUD_DATA_KEYRING_JSON' | 'ACTIVE_KEK_VERSION'
    >
): {
  activeVersion: number
  keysByVersion: Map<number, string>
} {
  const keysByVersion = new Map<number, string>()

  if (typeof env.CLOUD_DATA_KEYRING_JSON === 'string' && env.CLOUD_DATA_KEYRING_JSON.trim().length > 0) {
    let parsed: unknown
    try {
      parsed = JSON.parse(env.CLOUD_DATA_KEYRING_JSON)
    } catch {
      throw new CloudCryptoError('CRYPTO_KEY_NOT_FOUND', 'CLOUD_DATA_KEYRING_JSON không phải JSON hợp lệ.')
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new CloudCryptoError('CRYPTO_KEY_NOT_FOUND', 'CLOUD_DATA_KEYRING_JSON phải là object.')
    }
    for (const [verStr, keyVal] of Object.entries(parsed)) {
      const ver = Number(verStr)
      if (Number.isSafeInteger(ver) && ver >= 1 && typeof keyVal === 'string' && keyVal.trim().length > 0) {
        keysByVersion.set(ver, keyVal.trim())
      }
    }
  }

  for (const [envKey, envVal] of Object.entries(env)) {
    const match = /^CLOUD_DATA_KEK_V(\d+)$/.exec(envKey)
    if (!match) continue
    const ver = Number(match[1])
    if (Number.isSafeInteger(ver) && ver >= 1 && typeof envVal === 'string' && envVal.trim().length > 0) {
      keysByVersion.set(ver, envVal.trim())
    }
  }

  const activeVersion = Number(env.ACTIVE_KEK_VERSION ?? '1')
  if (!Number.isSafeInteger(activeVersion) || !keysByVersion.has(activeVersion)) {
    throw new CloudCryptoError(
      'CRYPTO_KEY_NOT_FOUND',
      'Thiếu CLOUD_DATA_KEK hợp lệ cho phiên bản khóa đang kích hoạt.'
    )
  }
  return { activeVersion, keysByVersion }
}

async function deriveRecordAesKey(params: {
  kekBase64: string
  keyVersion: number
  userId: string
  table: string
  recordId: string
}): Promise<CryptoKey> {
  const kekBytes = base64ToBytes(params.kekBase64)
  if (kekBytes.byteLength < 32) {
    throw new CloudCryptoError('CRYPTO_KEY_NOT_FOUND', 'CLOUD_DATA_KEK phải có tối thiểu 256-bit.')
  }
  const masterHkdfKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(kekBytes),
    'HKDF',
    false,
    ['deriveKey']
  )
  const salt = textEncoder.encode(params.userId)
  const info = textEncoder.encode(
    `mylife-d1-v1:kv${params.keyVersion}:${params.table}:${params.recordId}`
  )
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(info),
    },
    masterHkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

export async function encryptCloudJson(params: {
  keyring: Map<number, string>
  keyVersion: number
  userId: string
  table: string
  recordId: string
  payload: unknown
}): Promise<EncryptedEnvelope> {
  const kekBase64 = params.keyring.get(params.keyVersion)
  if (!kekBase64) {
    throw new CloudCryptoError(
      'CRYPTO_KEY_NOT_FOUND',
      `Không tìm thấy CLOUD_DATA_KEK phiên bản ${params.keyVersion}.`
    )
  }

  const aesKey = await deriveRecordAesKey({
    kekBase64,
    keyVersion: params.keyVersion,
    userId: params.userId,
    table: params.table,
    recordId: params.recordId,
  })
  const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES))
  const aad = buildCloudRecordAad({
    keyVersion: params.keyVersion,
    userId: params.userId,
    table: params.table,
    recordId: params.recordId,
  })
  const plaintext = textEncoder.encode(JSON.stringify(params.payload))
  const encryptedBuffer = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    aesKey,
    toArrayBuffer(plaintext)
  )

  return {
    keyVersion: params.keyVersion,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
  }
}

export async function decryptCloudJson<T>(params: {
  keyring: Map<number, string>
  envelope: EncryptedEnvelope
  userId: string
  table: string
  recordId: string
}): Promise<T> {
  const { envelope } = params
  if (!Number.isSafeInteger(envelope.keyVersion) || envelope.keyVersion < 1) {
    throw new CloudCryptoError('CRYPTO_KEY_NOT_FOUND', 'Phiên bản khóa không hợp lệ.')
  }
  const kekBase64 = params.keyring.get(envelope.keyVersion)
  if (!kekBase64) {
    throw new CloudCryptoError(
      'CRYPTO_KEY_NOT_FOUND',
      `Phiên bản khóa ${envelope.keyVersion} không tồn tại trong keyring.`
    )
  }

  const iv = base64ToBytes(envelope.iv)
  if (iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new CloudCryptoError('CRYPTO_INVALID_IV', 'IV phải có đúng 12 byte cho AES-GCM.')
  }

  const ciphertext = base64ToBytes(envelope.ciphertext)
  if (ciphertext.byteLength < AES_GCM_TAG_MIN_BYTES) {
    throw new CloudCryptoError('CRYPTO_INVALID_ENVELOPE', 'Ciphertext quá ngắn hoặc bị hỏng.')
  }

  const aesKey = await deriveRecordAesKey({
    kekBase64,
    keyVersion: envelope.keyVersion,
    userId: params.userId,
    table: params.table,
    recordId: params.recordId,
  })
  const aad = buildCloudRecordAad({
    keyVersion: envelope.keyVersion,
    userId: params.userId,
    table: params.table,
    recordId: params.recordId,
  })

  let decrypted: ArrayBuffer
  try {
    decrypted = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
        tagLength: 128,
      },
      aesKey,
      toArrayBuffer(ciphertext)
    )
  } catch {
    throw new CloudCryptoError(
      'CRYPTO_DECRYPT_FAILED',
      'Giải mã dữ liệu Cloud thất bại (sai khóa, sai AAD hoặc ciphertext bị thay đổi).'
    )
  }

  try {
    return JSON.parse(textDecoder.decode(new Uint8Array(decrypted))) as T
  } catch {
    throw new CloudCryptoError('CRYPTO_DECRYPT_FAILED', 'Payload giải mã không phải JSON hợp lệ.')
  }
}

export async function reEncryptCloudEnvelope<T>(params: {
  keyring: Map<number, string>
  envelope: EncryptedEnvelope
  targetKeyVersion: number
  userId: string
  table: string
  recordId: string
}): Promise<EncryptedEnvelope> {
  const data = await decryptCloudJson<T>({
    keyring: params.keyring,
    envelope: params.envelope,
    userId: params.userId,
    table: params.table,
    recordId: params.recordId,
  })
  return encryptCloudJson({
    keyring: params.keyring,
    keyVersion: params.targetKeyVersion,
    userId: params.userId,
    table: params.table,
    recordId: params.recordId,
    payload: data,
  })
}

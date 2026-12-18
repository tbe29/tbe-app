import { base64ToBytes, bytesToBase64, toArrayBuffer } from '../crypto/envelopeCrypto.ts'
import type { AuthenticatedContext, GatewayEnv, JwtClaims } from '../types.ts'
import {
  formatDefaultLocalOwnerPrincipal,
  OWNER_PRINCIPAL_PATTERN,
  resolveConfiguredGatewayOwnerPrincipal,
  validateOwnerPrincipalId,
} from './ownerPrincipal.ts'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export const TIMESTAMP_SKEW_SECONDS = 60
export const DEFAULT_JWT_TTL_SECONDS = 900
export const NONCE_TTL_SECONDS = 120
export const JWT_ISSUER = 'mylife-ai-gateway'
export const JWT_AUDIENCE = 'mylife-pwa'

export class DeviceAuthError extends Error {
  readonly status: number
  readonly code: string
  readonly auditReason?: string

  constructor(status: number, code: string, message: string, auditReason?: string) {
    super(message)
    this.name = 'DeviceAuthError'
    this.status = status
    this.code = code
    this.auditReason = auditReason
  }
}

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  return base64ToBytes(padded)
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(textEncoder.encode(text)))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export function buildAuthChallengeMessage(params: {
  deviceId: string
  timestamp: number
  nonce: string
}): string {
  return `AUTH:${params.deviceId}:${params.timestamp}:${params.nonce}`
}

export function buildPopSignatureMessage(params: {
  method: string
  path: string
  bodyHashHex: string
  timestamp: number
  nonce: string
}): string {
  return `${params.method.toUpperCase()}\n${params.path}\n${params.bodyHashHex}\n${params.timestamp}\n${params.nonce}`
}

export async function importEcdsaPublicKey(spkiBase64: string): Promise<CryptoKey> {
  try {
    const spkiBytes = base64ToBytes(spkiBase64)
    return await crypto.subtle.importKey(
      'spki',
      toArrayBuffer(spkiBytes),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    )
  } catch {
    throw new DeviceAuthError(400, 'INVALID_PUBLIC_KEY', 'Khóa công khai ECDSA P-256 không hợp lệ.')
  }
}

export async function verifyEcdsaSignature(params: {
  publicKeySpki: string
  message: string
  signatureBase64: string
}): Promise<boolean> {
  try {
    const key = await importEcdsaPublicKey(params.publicKeySpki)
    const sigBytes = base64ToBytes(params.signatureBase64)
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      toArrayBuffer(sigBytes),
      toArrayBuffer(textEncoder.encode(params.message))
    )
  } catch {
    return false
  }
}

async function importJwtHmacKey(secret: string): Promise<CryptoKey> {
  if (typeof secret !== 'string' || secret.trim().length < 16) {
    throw new DeviceAuthError(500, 'GATEWAY_MISCONFIGURED', 'Thiếu GATEWAY_JWT_SECRET hợp lệ.')
  }
  return crypto.subtle.importKey(
    'raw',
    toArrayBuffer(textEncoder.encode(secret.trim())),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

export async function signShortLivedJwt(params: {
  secret: string
  userId: string
  deviceId: string
  ownerPrincipalId?: string
  tokenVersion: number
  nowSeconds: number
  ttlSeconds?: number
}): Promise<{ token: string; expiresAt: number }> {
  const ttl = params.ttlSeconds ?? DEFAULT_JWT_TTL_SECONDS
  const header = toBase64Url(textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })))
  const exp = params.nowSeconds + ttl
  const claims: JwtClaims = {
    iss: JWT_ISSUER,
    aud: JWT_AUDIENCE,
    sub: params.userId,
    dev: params.deviceId,
    own: params.ownerPrincipalId ?? formatDefaultLocalOwnerPrincipal(params.userId),
    ver: params.tokenVersion,
    jti: crypto.randomUUID(),
    iat: params.nowSeconds,
    exp,
  }
  const payload = toBase64Url(textEncoder.encode(JSON.stringify(claims)))
  const signingInput = `${header}.${payload}`
  const hmacKey = await importJwtHmacKey(params.secret)
  const signature = await crypto.subtle.sign(
    'HMAC',
    hmacKey,
    toArrayBuffer(textEncoder.encode(signingInput))
  )
  return {
    token: `${signingInput}.${toBase64Url(new Uint8Array(signature))}`,
    expiresAt: exp,
  }
}

export async function verifyShortLivedJwt(params: {
  secret: string
  token: string
  nowSeconds: number
}): Promise<JwtClaims> {
  const parts = params.token.split('.')
  if (parts.length !== 3) {
    throw new DeviceAuthError(401, 'INVALID_JWT', 'Token xác thực không đúng định dạng.')
  }
  const [headerB64, payloadB64, sigB64] = parts
  let headerObj: { alg?: unknown; typ?: unknown }
  try {
    headerObj = JSON.parse(textDecoder.decode(fromBase64Url(headerB64))) as {
      alg?: unknown
      typ?: unknown
    }
  } catch {
    throw new DeviceAuthError(401, 'INVALID_JWT', 'Header JWT không hợp lệ.')
  }
  if (headerObj.alg !== 'HS256' || headerObj.typ !== 'JWT') {
    throw new DeviceAuthError(401, 'INVALID_JWT', 'Thuật toán hoặc định dạng JWT không được hỗ trợ.')
  }

  const hmacKey = await importJwtHmacKey(params.secret)
  let sigValid: boolean
  try {
    const sigBytes = fromBase64Url(sigB64)
    sigValid = await crypto.subtle.verify(
      'HMAC',
      hmacKey,
      toArrayBuffer(sigBytes),
      toArrayBuffer(textEncoder.encode(`${headerB64}.${payloadB64}`))
    )
  } catch {
    sigValid = false
  }
  if (!sigValid) {
    throw new DeviceAuthError(401, 'INVALID_JWT', 'Chữ ký JWT không hợp lệ.')
  }

  let claims: Partial<JwtClaims>
  try {
    claims = JSON.parse(textDecoder.decode(fromBase64Url(payloadB64))) as Partial<JwtClaims>
  } catch {
    throw new DeviceAuthError(401, 'INVALID_JWT', 'Payload JWT không hợp lệ.')
  }

  if (
    claims.iss !== JWT_ISSUER ||
    claims.aud !== JWT_AUDIENCE ||
    typeof claims.sub !== 'string' ||
    typeof claims.dev !== 'string' ||
    (claims.own !== undefined &&
      (typeof claims.own !== 'string' || !OWNER_PRINCIPAL_PATTERN.test(claims.own))) ||
    typeof claims.ver !== 'number' ||
    typeof claims.exp !== 'number' ||
    typeof claims.iat !== 'number'
  ) {
    throw new DeviceAuthError(401, 'INVALID_JWT', 'JWT thiếu thông tin hoặc sai issuer/audience.')
  }

  if (claims.exp <= params.nowSeconds) {
    throw new DeviceAuthError(401, 'JWT_EXPIRED', 'Phiên JWT đã hết hạn. Vui lòng xác thực lại.')
  }
  return claims as JwtClaims
}

export async function createPairingCodeInDb(params: {
  db: D1Database
  env?: GatewayEnv
  userId: string
  ownerPrincipalId?: string
  label: string
  rawCode: string
  nowMs: number
  ttlSeconds?: number
}): Promise<{ codeHash: string; ownerPrincipalId: string; expiresAt: string }> {
  const configured = resolveConfiguredGatewayOwnerPrincipal(params.env)
  let resolvedOwner: string
  if (configured) {
    if (params.ownerPrincipalId && validateOwnerPrincipalId(params.ownerPrincipalId) !== configured) {
      throw new DeviceAuthError(
        403,
        'OWNER_PRINCIPAL_MISMATCH',
        'ownerPrincipalId không khớp GATEWAY_OWNER_PRINCIPAL_ID phía server.'
      )
    }
    resolvedOwner = configured
  } else if (params.ownerPrincipalId) {
    resolvedOwner = validateOwnerPrincipalId(params.ownerPrincipalId)
  } else {
    resolvedOwner = formatDefaultLocalOwnerPrincipal(params.userId)
  }

  const codeHash = await sha256Hex(params.rawCode)
  const createdAt = new Date(params.nowMs).toISOString()
  const expiresAt = new Date(params.nowMs + (params.ttlSeconds ?? 300) * 1000).toISOString()
  await params.db
    .prepare(
      `INSERT INTO pairing_codes (code_hash, user_id, owner_principal_id, label, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?)`
    )
    .bind(codeHash, params.userId, resolvedOwner, params.label, expiresAt, createdAt)
    .run()
  return { codeHash, ownerPrincipalId: resolvedOwner, expiresAt }
}

export async function pairDeviceWithCode(params: {
  db: D1Database
  env?: GatewayEnv
  pairingCode: string
  deviceLabel: string
  publicKeySpki: string
  nowMs: number
}): Promise<{ deviceId: string; userId: string; ownerPrincipalId: string; createdAt: string }> {
  await importEcdsaPublicKey(params.publicKeySpki)
  const configured = resolveConfiguredGatewayOwnerPrincipal(params.env)
  const codeHash = await sha256Hex(params.pairingCode)
  const row = await params.db
    .prepare(
      `SELECT code_hash, user_id, owner_principal_id, expires_at, used_at
       FROM pairing_codes
       WHERE code_hash = ?`
    )
    .bind(codeHash)
    .first<{
      code_hash: string
      user_id: string
      owner_principal_id: string
      expires_at: string
      used_at: string | null
    }>()

  if (!row || !constantTimeEqualHex(row.code_hash, codeHash)) {
    throw new DeviceAuthError(401, 'PAIRING_FAILED', 'Mã ghép nối không hợp lệ hoặc đã hết hạn.', 'INVALID_PAIRING_CODE')
  }
  if (row.used_at !== null) {
    throw new DeviceAuthError(401, 'PAIRING_FAILED', 'Mã ghép nối không hợp lệ hoặc đã hết hạn.', 'PAIRING_CODE_USED')
  }
  if (Date.parse(row.expires_at) <= params.nowMs) {
    throw new DeviceAuthError(401, 'PAIRING_FAILED', 'Mã ghép nối không hợp lệ hoặc đã hết hạn.', 'PAIRING_CODE_EXPIRED')
  }

  let effectiveOwner: string
  if (configured) {
    if (row.owner_principal_id && row.owner_principal_id !== configured) {
      throw new DeviceAuthError(
        403,
        'OWNER_PRINCIPAL_MISMATCH',
        'Mã ghép nối thuộc chủ sở hữu khác với cấu hình Gateway.',
        'OWNER_PRINCIPAL_MISMATCH'
      )
    }
    effectiveOwner = configured
  } else {
    effectiveOwner = row.owner_principal_id
      ? validateOwnerPrincipalId(row.owner_principal_id)
      : formatDefaultLocalOwnerPrincipal(row.user_id)
  }

  const nowIso = new Date(params.nowMs).toISOString()
  const consumeResult = await params.db
    .prepare(
      `UPDATE pairing_codes
       SET used_at = ?
       WHERE code_hash = ? AND used_at IS NULL`
    )
    .bind(nowIso, codeHash)
    .run()
  if ((consumeResult.meta?.changes ?? 0) !== 1) {
    throw new DeviceAuthError(401, 'PAIRING_FAILED', 'Mã ghép nối không hợp lệ hoặc đã hết hạn.', 'PAIRING_CODE_CONCURRENT_USED')
  }

  const deviceId = `dev_${crypto.randomUUID()}`
  await params.db.batch([
    params.db
      .prepare(
        `INSERT INTO users (user_id, owner_principal_id, status, created_at, updated_at)
         VALUES (?, ?, 'active', ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           owner_principal_id = CASE
             WHEN users.owner_principal_id = '' THEN excluded.owner_principal_id
             ELSE users.owner_principal_id
           END,
           updated_at = excluded.updated_at`
      )
      .bind(row.user_id, effectiveOwner, nowIso, nowIso),
    params.db
      .prepare(
        `INSERT INTO devices (
           device_id, user_id, owner_principal_id, label, public_key_spki,
           status, token_version, created_at, last_seen_at, revoked_at
         ) VALUES (?, ?, ?, ?, ?, 'active', 1, ?, ?, NULL)`
      )
      .bind(deviceId, row.user_id, effectiveOwner, params.deviceLabel, params.publicKeySpki, nowIso, nowIso),
  ])

  return { deviceId, userId: row.user_id, ownerPrincipalId: effectiveOwner, createdAt: nowIso }
}

async function consumeNonceAndValidateTimestamp(params: {
  db: D1Database
  deviceId: string
  timestampSeconds: number
  nonce: string
  nowMs: number
}): Promise<void> {
  const nowSeconds = Math.floor(params.nowMs / 1000)
  if (
    !Number.isSafeInteger(params.timestampSeconds) ||
    Math.abs(nowSeconds - params.timestampSeconds) > TIMESTAMP_SKEW_SECONDS
  ) {
    throw new DeviceAuthError(401, 'TIMESTAMP_OUT_OF_WINDOW', 'Timestamp request đã quá hạn hoặc lệch đồng hồ.')
  }
  if (typeof params.nonce !== 'string' || params.nonce.trim().length < 16 || params.nonce.length > 128) {
    throw new DeviceAuthError(400, 'INVALID_NONCE', 'Nonce chống replay không hợp lệ.')
  }

  const nowIso = new Date(params.nowMs).toISOString()
  const expiresIso = new Date(params.nowMs + NONCE_TTL_SECONDS * 1000).toISOString()

  try {
    await params.db
      .prepare(`DELETE FROM auth_nonces WHERE device_id = ? AND expires_at <= ?`)
      .bind(params.deviceId, nowIso)
      .run()
    await params.db
      .prepare(
        `INSERT INTO auth_nonces (device_id, nonce, expires_at, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .bind(params.deviceId, params.nonce, expiresIso, nowIso)
      .run()
  } catch {
    throw new DeviceAuthError(401, 'REPLAY_DETECTED', 'Phát hiện nonce bị dùng lại (replay request).')
  }
}

export async function issueDeviceSessionJwt(params: {
  db: D1Database
  env: GatewayEnv
  deviceId: string
  timestamp: number
  nonce: string
  signature: string
  nowMs: number
  ttlSeconds?: number
}): Promise<{ accessToken: string; expiresAt: number; userId: string }> {
  const device = await params.db
    .prepare(
      `SELECT device_id, user_id, owner_principal_id, public_key_spki, status, token_version
       FROM devices
       WHERE device_id = ?`
    )
    .bind(params.deviceId)
    .first<{
      device_id: string
      user_id: string
      owner_principal_id: string
      public_key_spki: string
      status: 'active' | 'revoked'
      token_version: number
    }>()

  if (!device) {
    throw new DeviceAuthError(401, 'DEVICE_NOT_FOUND', 'Thiết bị chưa được đăng ký.')
  }
  if (device.status === 'revoked') {
    throw new DeviceAuthError(401, 'DEVICE_REVOKED', 'Thiết bị đã bị thu hồi quyền truy cập.')
  }

  const configured = resolveConfiguredGatewayOwnerPrincipal(params.env)
  const effectiveOwner = device.owner_principal_id
    ? validateOwnerPrincipalId(device.owner_principal_id)
    : configured ?? formatDefaultLocalOwnerPrincipal(device.user_id)
  if (configured && effectiveOwner !== configured) {
    throw new DeviceAuthError(
      403,
      'OWNER_PRINCIPAL_MISMATCH',
      'Thiết bị không thuộc chủ sở hữu được cấu hình trên Gateway.'
    )
  }

  const message = buildAuthChallengeMessage({
    deviceId: params.deviceId,
    timestamp: params.timestamp,
    nonce: params.nonce,
  })
  const validSig = await verifyEcdsaSignature({
    publicKeySpki: device.public_key_spki,
    message,
    signatureBase64: params.signature,
  })
  if (!validSig) {
    throw new DeviceAuthError(401, 'INVALID_SIGNATURE', 'Chữ ký thiết bị không hợp lệ.')
  }

  await consumeNonceAndValidateTimestamp({
    db: params.db,
    deviceId: params.deviceId,
    timestampSeconds: params.timestamp,
    nonce: params.nonce,
    nowMs: params.nowMs,
  })

  const { token, expiresAt } = await signShortLivedJwt({
    secret: params.env.GATEWAY_JWT_SECRET ?? '',
    userId: device.user_id,
    deviceId: device.device_id,
    ownerPrincipalId: effectiveOwner,
    tokenVersion: device.token_version,
    nowSeconds: Math.floor(params.nowMs / 1000),
    ttlSeconds: params.ttlSeconds,
  })

  await params.db
    .prepare(`UPDATE devices SET last_seen_at = ? WHERE device_id = ?`)
    .bind(new Date(params.nowMs).toISOString(), device.device_id)
    .run()

  return { accessToken: token, expiresAt, userId: device.user_id }
}

export async function authenticatePopRequest(params: {
  request: Request
  bodyText: string
  pathWithQuery: string
  db: D1Database
  env: GatewayEnv
  nowMs: number
}): Promise<AuthenticatedContext> {
  const authHeader = params.request.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) {
    throw new DeviceAuthError(401, 'MISSING_BEARER_TOKEN', 'Thiếu Bearer JWT.')
  }
  const token = authHeader.slice('Bearer '.length).trim()
  const claims = await verifyShortLivedJwt({
    secret: params.env.GATEWAY_JWT_SECRET ?? '',
    token,
    nowSeconds: Math.floor(params.nowMs / 1000),
  })

  const headerDeviceId = params.request.headers.get('X-Device-Id')?.trim() ?? ''
  const timestampHeader = params.request.headers.get('X-Timestamp')?.trim() ?? ''
  const nonce = params.request.headers.get('X-Nonce')?.trim() ?? ''
  const popSignature = params.request.headers.get('X-Device-Signature')?.trim() ?? ''

  if (!headerDeviceId || headerDeviceId !== claims.dev) {
    throw new DeviceAuthError(401, 'DEVICE_MISMATCH', 'Device ID không khớp với JWT.')
  }
  if (!/^\d{1,12}$/.test(timestampHeader)) {
    throw new DeviceAuthError(401, 'TIMESTAMP_OUT_OF_WINDOW', 'Header X-Timestamp không hợp lệ.')
  }
  const timestampSeconds = Number(timestampHeader)
  if (!popSignature) {
    throw new DeviceAuthError(401, 'MISSING_POP_SIGNATURE', 'Thiếu chữ ký Proof-of-Possession.')
  }

  const device = await params.db
    .prepare(
      `SELECT device_id, user_id, owner_principal_id, public_key_spki, status, token_version
       FROM devices
       WHERE device_id = ?`
    )
    .bind(claims.dev)
    .first<{
      device_id: string
      user_id: string
      owner_principal_id: string
      public_key_spki: string
      status: 'active' | 'revoked'
      token_version: number
    }>()

  if (!device || device.user_id !== claims.sub) {
    throw new DeviceAuthError(401, 'DEVICE_NOT_FOUND', 'Thiết bị không hợp lệ.')
  }
  if (device.status === 'revoked' || device.token_version !== claims.ver) {
    throw new DeviceAuthError(401, 'DEVICE_REVOKED', 'Phiên hoặc thiết bị đã bị thu hồi.')
  }

  const configured = resolveConfiguredGatewayOwnerPrincipal(params.env)
  const effectiveOwner = device.owner_principal_id
    ? validateOwnerPrincipalId(device.owner_principal_id)
    : configured ?? formatDefaultLocalOwnerPrincipal(device.user_id)
  if (configured && effectiveOwner !== configured) {
    throw new DeviceAuthError(
      403,
      'OWNER_PRINCIPAL_MISMATCH',
      'Thiết bị không thuộc chủ sở hữu được cấu hình trên Gateway.'
    )
  }
  if (claims.own !== undefined && claims.own !== effectiveOwner) {
    throw new DeviceAuthError(401, 'OWNER_PRINCIPAL_MISMATCH', 'Định danh chủ sở hữu trong JWT không khớp thiết bị.')
  }

  const bodyHashHex = await sha256Hex(params.bodyText)
  const popMessage = buildPopSignatureMessage({
    method: params.request.method,
    path: params.pathWithQuery,
    bodyHashHex,
    timestamp: timestampSeconds,
    nonce,
  })

  const validSig = await verifyEcdsaSignature({
    publicKeySpki: device.public_key_spki,
    message: popMessage,
    signatureBase64: popSignature,
  })
  if (!validSig) {
    throw new DeviceAuthError(401, 'INVALID_SIGNATURE', 'Chữ ký Proof-of-Possession không hợp lệ.')
  }

  await consumeNonceAndValidateTimestamp({
    db: params.db,
    deviceId: device.device_id,
    timestampSeconds,
    nonce,
    nowMs: params.nowMs,
  })

  return {
    userId: device.user_id,
    deviceId: device.device_id,
    ownerPrincipalId: effectiveOwner,
    tokenVersion: device.token_version,
  }
}

export async function revokeDeviceInDb(params: {
  db: D1Database
  userId: string
  targetDeviceId: string
  nowMs: number
}): Promise<{ revoked: boolean }> {
  const nowIso = new Date(params.nowMs).toISOString()
  const result = await params.db
    .prepare(
      `UPDATE devices
       SET status = 'revoked',
           token_version = token_version + 1,
           revoked_at = ?
       WHERE device_id = ? AND user_id = ?`
    )
    .bind(nowIso, params.targetDeviceId, params.userId)
    .run()
  return { revoked: (result.meta?.changes ?? 0) === 1 }
}

/**
 * Helper dành riêng cho client/test harness (sinh cặp khóa ECDSA P-256 non-extractable).
 */
export async function generateNonExtractableDeviceKeyPair(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify']
  )) as CryptoKeyPair
}

export async function exportPublicKeySpkiBase64(publicKey: CryptoKey): Promise<string> {
  const spki = (await crypto.subtle.exportKey('spki', publicKey)) as ArrayBuffer
  return bytesToBase64(new Uint8Array(spki))
}

export async function signWithDevicePrivateKey(
  privateKey: CryptoKey,
  message: string
): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    toArrayBuffer(textEncoder.encode(message))
  )
  return bytesToBase64(new Uint8Array(sig))
}

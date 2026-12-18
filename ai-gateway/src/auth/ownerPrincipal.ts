/**
 * MyLife WS1 (M-1): Server-Verified Owner Principal Identity Boundary
 *
 * Resolves the authoritative billing/accounting principal exclusively from
 * server-side configuration or persisted server-verified records — NEVER from
 * client-controlled fields (device_id, publicKeySpki, request body userId).
 *
 * Modes:
 * 1. Personal Single-Owner Gateway (`GATEWAY_OWNER_PRINCIPAL_ID` set in server env):
 *    Every workspace/user_id on this Gateway shares one authoritative owner_principal_id.
 * 2. Server-Verified Multi-Principal Mode (e.g. future Cloudflare Access / Google OAuth `sub`
 *    bound at server pairing time, or isolated local synthetic tests):
 *    Workspaces issued under the same verified `owner_principal_id` share one budget envelope,
 *    while independent owners remain isolated.
 * 3. Non-test environments without `GATEWAY_OWNER_PRINCIPAL_ID`: FAIL CLOSED.
 */

import type { GatewayEnv } from '../types.ts'

export const OWNER_PRINCIPAL_PATTERN = /^[A-Za-z0-9:_-]{4,128}$/

export class OwnerPrincipalError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'OwnerPrincipalError'
    this.status = status
    this.code = code
  }
}

export function validateOwnerPrincipalId(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new OwnerPrincipalError(
      403,
      'OWNER_PRINCIPAL_INVALID',
      'Định danh chủ sở hữu phía server (owner_principal_id) không hợp lệ (fail closed).'
    )
  }
  const clean = raw.trim()
  if (!OWNER_PRINCIPAL_PATTERN.test(clean)) {
    throw new OwnerPrincipalError(
      403,
      'OWNER_PRINCIPAL_INVALID',
      'Định danh chủ sở hữu phía server không đúng định dạng an toàn (4..128 ký tự [A-Za-z0-9:_-]).'
    )
  }
  return clean
}

export function resolveConfiguredGatewayOwnerPrincipal(env?: GatewayEnv): string | null {
  const raw = env?.GATEWAY_OWNER_PRINCIPAL_ID
  if (raw === undefined || raw === null || raw === '') {
    if (env && env.ENVIRONMENT !== 'local_synthetic_test') {
      throw new OwnerPrincipalError(
        500,
        'OWNER_PRINCIPAL_REQUIRED',
        'Thiếu GATEWAY_OWNER_PRINCIPAL_ID phía server ngoài môi trường local_synthetic_test (fail closed).'
      )
    }
    return null
  }
  return validateOwnerPrincipalId(raw)
}

export function formatDefaultLocalOwnerPrincipal(userId: string): string {
  const cleanUser = userId.trim().replace(/[^A-Za-z0-9:_-]/g, '_')
  const candidate = `user:${cleanUser || 'unknown'}`.slice(0, 128)
  return candidate.length >= 4 ? candidate : `user:${candidate}0000`.slice(0, 128)
}

export async function lookupStoredOwnerPrincipalForUser(params: {
  db: D1Database
  userId: string
}): Promise<string | null> {
  const userRow = await params.db
    .prepare(
      `SELECT owner_principal_id
       FROM users
       WHERE user_id = ? AND owner_principal_id != ''
       LIMIT 1`
    )
    .bind(params.userId)
    .first<{ owner_principal_id: string }>()
  if (userRow?.owner_principal_id) {
    return validateOwnerPrincipalId(userRow.owner_principal_id)
  }

  const deviceRow = await params.db
    .prepare(
      `SELECT owner_principal_id
       FROM devices
       WHERE user_id = ? AND owner_principal_id != ''
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .bind(params.userId)
    .first<{ owner_principal_id: string }>()
  if (deviceRow?.owner_principal_id) {
    return validateOwnerPrincipalId(deviceRow.owner_principal_id)
  }

  const pairRow = await params.db
    .prepare(
      `SELECT owner_principal_id
       FROM pairing_codes
       WHERE user_id = ? AND owner_principal_id != ''
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .bind(params.userId)
    .first<{ owner_principal_id: string }>()
  if (pairRow?.owner_principal_id) {
    return validateOwnerPrincipalId(pairRow.owner_principal_id)
  }

  return null
}

export async function resolveEffectiveOwnerPrincipalForUser(params: {
  db: D1Database
  env?: GatewayEnv
  userId: string
  explicitOwnerPrincipalId?: string | null
}): Promise<string> {
  const configured = resolveConfiguredGatewayOwnerPrincipal(params.env)
  const explicit =
    params.explicitOwnerPrincipalId !== undefined &&
    params.explicitOwnerPrincipalId !== null &&
    params.explicitOwnerPrincipalId !== ''
      ? validateOwnerPrincipalId(params.explicitOwnerPrincipalId)
      : null

  const stored = await lookupStoredOwnerPrincipalForUser({
    db: params.db,
    userId: params.userId,
  })

  if (configured) {
    if (explicit && explicit !== configured) {
      throw new OwnerPrincipalError(
        403,
        'OWNER_PRINCIPAL_MISMATCH',
        'Định danh chủ sở hữu yêu cầu không khớp GATEWAY_OWNER_PRINCIPAL_ID (fail closed).'
      )
    }
    if (stored && stored !== configured) {
      throw new OwnerPrincipalError(
        403,
        'OWNER_PRINCIPAL_MISMATCH',
        'Định danh chủ sở hữu lưu trong D1 không khớp GATEWAY_OWNER_PRINCIPAL_ID (fail closed).'
      )
    }
    return configured
  }

  if (explicit) {
    if (stored && stored !== explicit) {
      throw new OwnerPrincipalError(
        403,
        'OWNER_PRINCIPAL_MISMATCH',
        'Định danh chủ sở hữu không khớp hồ sơ đã liên kết trong D1 (fail closed).'
      )
    }
    return explicit
  }

  return stored ?? formatDefaultLocalOwnerPrincipal(params.userId)
}

export function buildOwnerEmergencyStateKey(ownerPrincipalId: string): string {
  return `owner:${ownerPrincipalId}`
}

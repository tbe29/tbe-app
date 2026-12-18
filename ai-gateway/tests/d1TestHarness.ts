import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getPlatformProxy } from 'wrangler'
import {
  buildAuthChallengeMessage,
  buildPopSignatureMessage,
  createPairingCodeInDb,
  exportPublicKeySpkiBase64,
  generateNonExtractableDeviceKeyPair,
  sha256Hex,
  signWithDevicePrivateKey,
} from '../src/auth/deviceAuth.ts'
import type { GatewayEnv } from '../src/types.ts'

export interface LocalD1Context {
  db: D1Database
  env: GatewayEnv
  dispose: () => Promise<void>
  resetTables: () => Promise<void>
}

export function createTestEnv(db: D1Database, overrides?: Partial<GatewayEnv>): GatewayEnv {
  return {
    DB: db,
    ENVIRONMENT: 'local_synthetic_test',
    ALLOW_TEST_FAULTS: 'true',
    AI_DATA_MODE: 'synthetic_only',
    AI_PROVIDER_MODE: 'mock',
    ACTIVE_KEK_VERSION: '1',
    GATEWAY_JWT_SECRET: 'test-jwt-secret-key-minimum-32-characters-long',
    CLOUD_DATA_KEK_V1: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    CLOUD_DATA_KEK_V2: 'ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA=',
    PAIRING_ADMIN_SECRET: 'local-synthetic-admin-secret',
    ...overrides,
  }
}

export async function createIsolatedMiniflareD1(): Promise<LocalD1Context> {
  const gatewayRoot = path.resolve(import.meta.dirname, '..')
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mylife-ai1-d1-'))
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: path.join(gatewayRoot, 'wrangler.jsonc'),
    persist: { path: persistDir },
  })
  const db = proxy.env.DB
  const migrationsDir = path.join(gatewayRoot, 'migrations')
  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  for (const file of migrationFiles) {
    const migrationSql = fs.readFileSync(path.join(migrationsDir, file), 'utf8')
    const statements = migrationSql
      .replace(/^--.*$/gm, '')
      .split(/;\s*(?:\r?\n|$)/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

    for (const stmt of statements) {
      await db.prepare(stmt).run()
    }
  }

  const resetTables = async () => {
    const tables = [
      'security_audit_logs',
      'action_logs',
      'budget_reservations',
      'owner_budget_day_counters',
      'owner_budget_month_counters',
      'budget_day_counters',
      'budget_month_counters',
      'sync_tombstones',
      'sync_metadata',
      'calendar_projections',
      'calendar_connections',
      'study_note_opt_ins',
      'quest_workspace',
      'progress_snapshots',
      'ai_memories',
      'context_profiles',
      'data_permission_grants',
      'job_attempts',
      'job_queue',
      'usage_ledger',
      'budget_policies',
      'agent_state',
      'synthetic_contexts',
      'rate_limits',
      'auth_nonces',
      'devices',
      'pairing_codes',
      'users',
    ]
    for (const table of tables) {
      await db.prepare(`DELETE FROM ${table}`).run()
    }
  }

  return {
    db,
    env: createTestEnv(db),
    resetTables,
    dispose: async () => {
      await proxy.dispose()
      fs.rmSync(persistDir, { recursive: true, force: true })
    },
  }
}

export interface TestDeviceClient {
  userId: string
  deviceId: string
  keyPair: CryptoKeyPair
  publicKeySpki: string
  accessToken: string
  pairAndAuthenticate: (handler: { fetch: (req: Request, env: GatewayEnv) => Promise<Response> }, env: GatewayEnv, nowMs: number) => Promise<void>
  signedRequest: (params: {
    method: string
    path: string
    body?: unknown
    nowMs: number
    nonce?: string
    tokenOverride?: string
    signatureOverride?: string
    deviceIdOverride?: string
  }) => Promise<Request>
}

export async function enrollAndAuthenticateTestDevice(params: {
  db: D1Database
  env: GatewayEnv
  handler: { fetch: (req: Request, env: GatewayEnv) => Promise<Response> }
  userId: string
  ownerPrincipalId?: string
  label: string
  nowMs: number
}): Promise<TestDeviceClient> {
  const keyPair = await generateNonExtractableDeviceKeyPair()
  const publicKeySpki = await exportPublicKeySpkiBase64(keyPair.publicKey)
  const rawCode = `pair-${crypto.randomUUID()}`

  await createPairingCodeInDb({
    db: params.db,
    env: params.env,
    userId: params.userId,
    ownerPrincipalId: params.ownerPrincipalId,
    label: params.label,
    rawCode,
    nowMs: params.nowMs,
  })

  const pairRes = await params.handler.fetch(
    new Request('https://gateway.local/v1/devices/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairingCode: rawCode,
        deviceLabel: params.label,
        publicKeySpki,
      }),
    }),
    params.env
  )
  const pairJson = (await pairRes.json()) as { ok: boolean; deviceId: string }
  if (!pairRes.ok || !pairJson.deviceId) {
    throw new Error(`Device pair failed in test setup: ${JSON.stringify(pairJson)}`)
  }

  const client: TestDeviceClient = {
    userId: params.userId,
    deviceId: pairJson.deviceId,
    keyPair,
    publicKeySpki,
    accessToken: '',
    async pairAndAuthenticate(handler, env, nowMs) {
      const ts = Math.floor(nowMs / 1000)
      const nonce = crypto.randomUUID()
      const msg = buildAuthChallengeMessage({
        deviceId: client.deviceId,
        timestamp: ts,
        nonce,
      })
      const signature = await signWithDevicePrivateKey(client.keyPair.privateKey, msg)
      const authRes = await handler.fetch(
        new Request('https://gateway.local/v1/auth/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: client.deviceId,
            timestamp: ts,
            nonce,
            signature,
          }),
        }),
        env
      )
      const authJson = (await authRes.json()) as { ok: boolean; accessToken: string }
      if (!authRes.ok || !authJson.accessToken) {
        throw new Error(`Auth failed in test setup: ${JSON.stringify(authJson)}`)
      }
      client.accessToken = authJson.accessToken
    },
    async signedRequest(reqParams) {
      const bodyText =
        reqParams.body === undefined
          ? ''
          : typeof reqParams.body === 'string'
            ? reqParams.body
            : JSON.stringify(reqParams.body)
      const ts = Math.floor(reqParams.nowMs / 1000)
      const nonce = reqParams.nonce ?? crypto.randomUUID()
      const bodyHashHex = await sha256Hex(bodyText)
      const popMessage = buildPopSignatureMessage({
        method: reqParams.method,
        path: reqParams.path,
        bodyHashHex,
        timestamp: ts,
        nonce,
      })
      const sig =
        reqParams.signatureOverride ??
        (await signWithDevicePrivateKey(client.keyPair.privateKey, popMessage))

      const headers = new Headers({
        Authorization: `Bearer ${reqParams.tokenOverride ?? client.accessToken}`,
        'X-Device-Id': reqParams.deviceIdOverride ?? client.deviceId,
        'X-Timestamp': String(ts),
        'X-Nonce': nonce,
        'X-Device-Signature': sig,
      })
      if (bodyText) {
        headers.set('Content-Type', 'application/json')
      }

      return new Request(`https://gateway.local${reqParams.path}`, {
        method: reqParams.method,
        headers,
        body: reqParams.method === 'GET' || reqParams.method === 'HEAD' ? undefined : bodyText,
      })
    },
  }

  await client.pairAndAuthenticate(params.handler, params.env, params.nowMs)
  return client
}

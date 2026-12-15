import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  buildAuthChallengeMessage,
  createPairingCodeInDb,
  exportPublicKeySpkiBase64,
  generateNonExtractableDeviceKeyPair,
  signShortLivedJwt,
  signWithDevicePrivateKey,
} from '../src/auth/deviceAuth.ts'
import { createGatewayHandler } from '../src/index.ts'
import {
  createIsolatedMiniflareD1,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

describe('Phase AI-1: Device Auth, Gateway Schema, Cross-User Isolation & Rate Limiting (Local D1)', () => {
  let d1: LocalD1Context
  let currentNowMs = Date.parse('2026-12-12T01:00:00.000Z')
  const handler = createGatewayHandler({ nowMs: () => currentNowMs })

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    currentNowMs = Date.parse('2026-12-12T01:00:00.000Z')
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  it('serves /health and verifies DB migrations created all required tables', async () => {
    const res = await handler.fetch(new Request('https://gateway.local/health'), d1.env)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      aiDataMode: string
      aiProviderMode: string
      paidApiLocked: boolean
    }
    expect(body.ok).toBe(true)
    expect(body.aiDataMode).toBe('synthetic_only')
    expect(body.aiProviderMode).toBe('mock')
    expect(body.paidApiLocked).toBe(true)

    const tables = await d1.db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
      .all<{ name: string }>()
    const names = (tables.results ?? []).map((r) => r.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'pairing_codes',
        'devices',
        'auth_nonces',
        'rate_limits',
        'synthetic_contexts',
        'agent_state',
        'budget_policies',
        'usage_ledger',
        'job_queue',
        'action_logs',
        'security_audit_logs',
      ])
    )
  })

  it('enrolls device with non-extractable P-256 key, authenticates PoP requests, and blocks expired/reused pairing codes', async () => {
    const keyPair = await generateNonExtractableDeviceKeyPair()
    expect(keyPair.privateKey.extractable).toBe(false)
    const publicKeySpki = await exportPublicKeySpkiBase64(keyPair.publicKey)

    // Expired pairing code
    await createPairingCodeInDb({
      db: d1.db,
      userId: 'user_1',
      label: 'Expired Device',
      rawCode: 'expired-code-123',
      nowMs: currentNowMs - 400_000,
      ttlSeconds: 60,
    })
    const expiredRes = await handler.fetch(
      new Request('https://gateway.local/v1/devices/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairingCode: 'expired-code-123',
          deviceLabel: 'Expired',
          publicKeySpki,
        }),
      }),
      d1.env
    )
    expect(expiredRes.status).toBe(401)
    expect(((await expiredRes.json()) as { code: string }).code).toBe('PAIRING_FAILED')

    // Valid pairing code used once, then rejected on reuse
    await createPairingCodeInDb({
      db: d1.db,
      userId: 'user_1',
      label: 'iPhone Test',
      rawCode: 'valid-once-123',
      nowMs: currentNowMs,
      ttlSeconds: 300,
    })
    const pairOk = await handler.fetch(
      new Request('https://gateway.local/v1/devices/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairingCode: 'valid-once-123',
          deviceLabel: 'iPhone Test',
          publicKeySpki,
        }),
      }),
      d1.env
    )
    expect(pairOk.status).toBe(201)

    const pairReuse = await handler.fetch(
      new Request('https://gateway.local/v1/devices/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairingCode: 'valid-once-123',
          deviceLabel: 'iPhone Test 2',
          publicKeySpki,
        }),
      }),
      d1.env
    )
    expect(pairReuse.status).toBe(401)
    expect(((await pairReuse.json()) as { code: string }).code).toBe('PAIRING_FAILED')
  })

  it('rejects expired JWT, wrong signature, replay request, reused nonce, and revoked devices', async () => {
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'user_1',
      label: 'iPhone Sandbox',
      nowMs: currentNowMs,
    })

    // 1. Reused nonce at /v1/auth/session
    const authTs = Math.floor(currentNowMs / 1000)
    const reusedAuthNonce = `auth-nonce-${crypto.randomUUID()}`
    const authSig = await signWithDevicePrivateKey(
      client.keyPair.privateKey,
      buildAuthChallengeMessage({
        deviceId: client.deviceId,
        timestamp: authTs,
        nonce: reusedAuthNonce,
      })
    )
    const authFirst = await handler.fetch(
      new Request('https://gateway.local/v1/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: client.deviceId,
          timestamp: authTs,
          nonce: reusedAuthNonce,
          signature: authSig,
        }),
      }),
      d1.env
    )
    expect(authFirst.status).toBe(200)

    const authReplay = await handler.fetch(
      new Request('https://gateway.local/v1/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: client.deviceId,
          timestamp: authTs,
          nonce: reusedAuthNonce,
          signature: authSig,
        }),
      }),
      d1.env
    )
    expect(authReplay.status).toBe(401)
    expect(((await authReplay.json()) as { code: string }).code).toBe('REPLAY_DETECTED')

    // 2. Expired JWT
    const expiredJwt = await signShortLivedJwt({
      secret: d1.env.GATEWAY_JWT_SECRET!,
      userId: client.userId,
      deviceId: client.deviceId,
      tokenVersion: 1,
      nowSeconds: Math.floor(currentNowMs / 1000) - 1000,
      ttlSeconds: 60,
    })
    const expiredJwtReq = await client.signedRequest({
      method: 'GET',
      path: '/v1/usage/summary',
      nowMs: currentNowMs,
      tokenOverride: expiredJwt.token,
    })
    const expiredJwtRes = await handler.fetch(expiredJwtReq, d1.env)
    expect(expiredJwtRes.status).toBe(401)
    expect(((await expiredJwtRes.json()) as { code: string }).code).toBe('JWT_EXPIRED')

    // 3. Wrong PoP signature
    const wrongSigReq = await client.signedRequest({
      method: 'GET',
      path: '/v1/usage/summary',
      nowMs: currentNowMs,
      signatureOverride: Buffer.from('bad-signature').toString('base64'),
    })
    const wrongSigRes = await handler.fetch(wrongSigReq, d1.env)
    expect(wrongSigRes.status).toBe(401)
    expect(((await wrongSigRes.json()) as { code: string }).code).toBe('INVALID_SIGNATURE')

    // 4. Replay PoP request (same nonce)
    const popNonce = `pop-nonce-${crypto.randomUUID()}`
    const firstReq = await client.signedRequest({
      method: 'GET',
      path: '/v1/usage/summary',
      nowMs: currentNowMs,
      nonce: popNonce,
    })
    const firstRes = await handler.fetch(firstReq, d1.env)
    expect(firstRes.status).toBe(200)

    const replayReq = await client.signedRequest({
      method: 'GET',
      path: '/v1/usage/summary',
      nowMs: currentNowMs,
      nonce: popNonce,
    })
    const replayRes = await handler.fetch(replayReq, d1.env)
    expect(replayRes.status).toBe(401)
    expect(((await replayRes.json()) as { code: string }).code).toBe('REPLAY_DETECTED')

    // 5. Device revocation immediately blocks previously valid JWT
    const revokeReq = await client.signedRequest({
      method: 'POST',
      path: '/v1/devices/revoke',
      body: { targetDeviceId: client.deviceId },
      nowMs: currentNowMs,
    })
    const revokeRes = await handler.fetch(revokeReq, d1.env)
    expect(revokeRes.status).toBe(200)

    const afterRevokeReq = await client.signedRequest({
      method: 'GET',
      path: '/v1/usage/summary',
      nowMs: currentNowMs,
    })
    const afterRevokeRes = await handler.fetch(afterRevokeReq, d1.env)
    expect(afterRevokeRes.status).toBe(401)
    expect(((await afterRevokeRes.json()) as { code: string }).code).toBe('DEVICE_REVOKED')
  })

  it('enforces cross-user isolation, synthetic data isolation, schema validation, and blocks Finance/Journal endpoints', async () => {
    const userA = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'user_A',
      label: 'Device A',
      nowMs: currentNowMs,
    })
    const userB = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'user_B',
      label: 'Device B',
      nowMs: currentNowMs,
    })

    // User A creates a synthetic job
    const jobRes = await handler.fetch(
      await userA.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'job-isolation-check-1',
          jobType: 'daily_quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Create one synthetic quest',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(jobRes.status).toBe(201)
    const createdJobId = ((await jobRes.json()) as { job: { jobId: string } }).job.jobId

    // User B cannot fetch User A's job
    const crossFetch = await handler.fetch(
      await userB.signedRequest({
        method: 'GET',
        path: `/v1/jobs/${createdJobId}`,
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(crossFetch.status).toBe(404)

    // User B cannot revoke User A's device
    const crossRevoke = await handler.fetch(
      await userB.signedRequest({
        method: 'POST',
        path: '/v1/devices/revoke',
        body: { targetDeviceId: userA.deviceId },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(crossRevoke.status).toBe(404)

    // Finance and Journal endpoints are forbidden
    const finRes = await handler.fetch(new Request('https://gateway.local/v1/finance/sync'), d1.env)
    expect(finRes.status).toBe(403)
    const jrnRes = await handler.fetch(new Request('https://gateway.local/v1/journal/list'), d1.env)
    expect(jrnRes.status).toBe(403)

    // Reject missing synthetic: true
    const nonSyntheticRes = await handler.fetch(
      await userA.signedRequest({
        method: 'POST',
        path: '/v1/synthetic/context',
        body: {
          timezone: 'Asia/Ho_Chi_Minh',
          focusGoals: ['Real Vault Goal'],
          studySubjects: [],
          tftFocusAreas: [],
          availableMinutesToday: 60,
          sourceVersion: 1,
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(nonSyntheticRes.status).toBe(400)
    expect(((await nonSyntheticRes.json()) as { code: string }).code).toBe('SYNTHETIC_REQUIRED')

    // Reject forbidden Vault/Finance/Journal fields
    const forbiddenFieldRes = await handler.fetch(
      await userA.signedRequest({
        method: 'POST',
        path: '/v1/synthetic/context',
        body: {
          synthetic: true,
          timezone: 'Asia/Ho_Chi_Minh',
          focusGoals: ['Test'],
          studySubjects: [],
          tftFocusAreas: [],
          availableMinutesToday: 60,
          sourceVersion: 1,
          livingOpeningBalance: 500000,
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(forbiddenFieldRes.status).toBe(400)
    expect(((await forbiddenFieldRes.json()) as { code: string }).code).toBe('FORBIDDEN_SENSITIVE_FIELD')
  })

  it('enforces per-IP rate limiting on pairing endpoint', async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = await handler.fetch(
        new Request('https://gateway.local/v1/devices/pair', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '192.0.2.99',
          },
          body: JSON.stringify({ pairingCode: 'nope', deviceLabel: 'x', publicKeySpki: 'invalid' }),
        }),
        d1.env
      )
      expect(res.status).toBe(400)
    }
    const blocked = await handler.fetch(
      new Request('https://gateway.local/v1/devices/pair', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '192.0.2.99',
        },
        body: JSON.stringify({ pairingCode: 'nope', deviceLabel: 'x', publicKeySpki: 'invalid' }),
      }),
      d1.env
    )
    expect(blocked.status).toBe(429)
    expect(((await blocked.json()) as { code: string }).code).toBe('RATE_LIMIT_EXCEEDED')
  })
})

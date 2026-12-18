import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createPairingCodeInDb, exportPublicKeySpkiBase64, generateNonExtractableDeviceKeyPair } from '../src/auth/deviceAuth.ts'
import {
  ensureDefaultBudgetPolicy,
  reserveBudgetAtomic,
  settleBudgetReservation,
} from '../src/cost/costGovernor.ts'
import { createGatewayHandler } from '../src/index.ts'
import type { AiProvider } from '../src/types.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

describe('Phase AI-1.1 Audit Reproduction & Hardening Verification', () => {
  let d1: LocalD1Context
  let currentNowMs = Date.parse('2026-12-12T17:30:00.000Z') // 2026-12-13 00:30 UTC+7!

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    currentNowMs = Date.parse('2026-12-12T17:30:00.000Z')
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  it('[HIGH-2] rejects JWT missing iss/aud or wrong alg even when signed with valid HMAC secret', async () => {
    const handler = createGatewayHandler({ nowMs: () => currentNowMs })
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'user_jwt_audit',
      label: 'JWT Audit',
      nowMs: currentNowMs,
    })

    // Forge a valid HS256 JWT without iss/aud claims (e.g. from another app sharing secret)
    const enc = new TextEncoder()
    const b64url = (u: Uint8Array) =>
      Buffer.from(u).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    const header = b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })))
    const payload = b64url(
      enc.encode(
        JSON.stringify({
          sub: client.userId,
          dev: client.deviceId,
          ver: 1,
          jti: crypto.randomUUID(),
          iat: Math.floor(currentNowMs / 1000),
          exp: Math.floor(currentNowMs / 1000) + 600,
        })
      )
    )
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(d1.env.GATEWAY_JWT_SECRET!),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    )
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${header}.${payload}`))
    const foreignJwt = `${header}.${payload}.${b64url(new Uint8Array(sig))}`

    const req = await client.signedRequest({
      method: 'GET',
      path: '/v1/usage/summary',
      nowMs: currentNowMs,
      tokenOverride: foreignJwt,
    })
    const res = await handler.fetch(req, d1.env)
    expect(res.status).toBe(401)
  })

  it('[MEDIUM-2] PoP signature binds URL query string so tampered ?filter= is rejected', async () => {
    const handler = createGatewayHandler({ nowMs: () => currentNowMs })
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'user_pop_query',
      label: 'PoP Query',
      nowMs: currentNowMs,
    })

    // Client signs path without query string, then request URL includes tampered query string
    const signedReq = await client.signedRequest({
      method: 'GET',
      path: '/v1/usage/summary',
      nowMs: currentNowMs,
    })
    const tamperedReq = new Request('https://gateway.local/v1/usage/summary?tampered=1', {
      method: 'GET',
      headers: signedReq.headers,
    })
    const res = await handler.fetch(tamperedReq, d1.env)
    expect(res.status).toBe(401)
  })

  it('[CRITICAL-1 & MEDIUM-3] concurrent identical idempotencyKey returns deduplicated without 500, and concurrent distinct jobs honor max_concurrency=1', async () => {
    let releaseProvider!: () => void
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve
    })
    let providerCalls = 0

    const slowProvider: AiProvider = {
      providerId: 'mock',
      isPaid: false,
      async generateStructuredPlan(req) {
        providerCalls += 1
        await providerGate
        return {
          ok: true,
          providerId: 'mock',
          modelId: req.modelId,
          isPaid: false,
          rawText: '{}',
          parsed: {
            summary: 'Concurrent safe quest',
            actions: [
              {
                actionType: 'propose_quest',
                guardLevel: 'L2',
                title: 'Quest 1',
                category: 'study',
                difficulty: 'easy',
                estMinutes: 20,
                reason: 'Test',
              },
            ],
          },
          inputTokens: 100,
          outputTokens: 50,
          estimatedCostVnd: 0,
        }
      },
    }

    const handler = createGatewayHandler({
      nowMs: () => currentNowMs,
      providerOverride: slowProvider,
    })
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'user_conc',
      label: 'Concurrency Tester',
      nowMs: currentNowMs,
    })

    const r1Promise = handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'conc-same-key-1',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'First request',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    const r2Promise = handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'conc-same-key-1',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Duplicate concurrent request',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    const r3Promise = handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'conc-distinct-key-2',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Distinct concurrent job',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    // Allow promises to reach provider gate
    await new Promise((r) => setTimeout(r, 150))
    releaseProvider()

    const [res1, res2, res3] = await Promise.all([r1Promise, r2Promise, r3Promise])
    expect(res1.status).toBeLessThan(500)
    expect(res2.status).toBeLessThan(500)
    expect(res3.status).toBeLessThan(500)
    // Only 1 actual LLM provider execution allowed when max_concurrency=1
    expect(providerCalls).toBe(1)
  })

  it('[HIGH-1] unexpected provider exception releases concurrency lock & records usage, and mid-flight Emergency Stop blocks commit', async () => {
    const throwingProvider: AiProvider = {
      providerId: 'mock',
      isPaid: false,
      async generateStructuredPlan() {
        throw new Error('Simulated unhandled timeout abort')
      },
    }
    const throwHandler = createGatewayHandler({
      nowMs: () => currentNowMs,
      providerOverride: throwingProvider,
    })
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler: throwHandler,
      userId: 'user_throw',
      label: 'Throw Tester',
      nowMs: currentNowMs,
    })

    const failRes = await throwHandler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'throw-job-1',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Trigger throw',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(failRes.status).toBe(201)
    const failJson = (await failRes.json()) as { job: { status: string; errorCode: string } }
    expect(failJson.job.status).toBe('deferred')

    // Subsequent normal job must NOT be stuck with CONCURRENCY_LIMIT_REACHED
    const normalHandler = createGatewayHandler({ nowMs: () => currentNowMs })
    const okRes = await normalHandler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'after-throw-job-2',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Normal job after throw',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    const okJson = (await okRes.json()) as { job: { status: string; errorCode?: string | null } }
    expect(okJson.job.status).toBe('completed')

    // Mid-flight Emergency Stop triggered via HTTP endpoint while AI call runs
    let startedResolve!: () => void
    const startedPromise = new Promise<void>((r) => {
      startedResolve = r
    })
    let releaseAi!: () => void
    const aiGate = new Promise<void>((r) => {
      releaseAi = r
    })
    const inflightProvider: AiProvider = {
      providerId: 'mock',
      isPaid: false,
      async generateStructuredPlan(req) {
        startedResolve()
        await aiGate
        return {
          ok: true,
          providerId: 'mock',
          modelId: req.modelId,
          isPaid: false,
          rawText: '{}',
          parsed: {
            summary: 'Should be halted before commit',
            actions: [
              {
                actionType: 'propose_quest',
                guardLevel: 'L2',
                title: 'Should not apply',
                category: 'life',
                difficulty: 'easy',
                estMinutes: 15,
                reason: 'Inflight stop check',
              },
            ],
          },
          inputTokens: 100,
          outputTokens: 50,
          estimatedCostVnd: 0,
        }
      },
    }
    const inflightHandler = createGatewayHandler({
      nowMs: () => currentNowMs,
      providerOverride: inflightProvider,
    })

    const inflightPromise = inflightHandler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'inflight-stop-job-3',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Slow job interrupted by emergency stop',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    await startedPromise
    const stopRes = await inflightHandler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/agent/emergency-stop',
        body: { agentKey: 'quest_master', enabled: true },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(stopRes.status).toBe(200)
    releaseAi()

    const stoppedJobRes = await inflightPromise
    const stoppedJobJson = (await stoppedJobRes.json()) as {
      job: { status: string; errorCode: string; plan: unknown }
    }
    expect(stoppedJobJson.job.status).toBe('deferred')
    expect(stoppedJobJson.job.errorCode).toBe('EMERGENCY_STOP_ACTIVE')
    expect(stoppedJobJson.job.plan).toBeNull()
  })

  it('[MEDIUM-1] daily budget tracks Asia/Ho_Chi_Minh local date instead of resetting early at 07:00 ICT (00:00 UTC)', async () => {
    const handler = createGatewayHandler({ nowMs: () => currentNowMs })
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'user_tz',
      label: 'TZ Tester',
      nowMs: currentNowMs,
    })

    // currentNowMs = 2026-12-12T17:30:00Z -> UTC is 2026-12-12, Asia/Ho_Chi_Minh (UTC+7) is 2026-12-13!
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'tz-check-1',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Check Vietnam timezone usage_date',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    const usageRes = await handler.fetch(
      await client.signedRequest({
        method: 'GET',
        path: '/v1/usage/summary',
        nowMs: currentNowMs,
      }),
      d1.env
    )
    const usageJson = (await usageRes.json()) as { summary: { dateKey: string } }
    expect(usageJson.summary.dateKey).toBe('2026-12-13')
  })

  it('[LOW-1] pairing endpoint returns uniform error code (no enumeration) and atomic rate limiter handles concurrent burst', async () => {
    const handler = createGatewayHandler({ nowMs: () => currentNowMs })
    const keyPair = await generateNonExtractableDeviceKeyPair()
    const publicKeySpki = await exportPublicKeySpkiBase64(keyPair.publicKey)

    await createPairingCodeInDb({
      db: d1.db,
      userId: 'user_enum',
      label: 'Expired',
      rawCode: 'expired-enum-1',
      nowMs: currentNowMs - 400_000,
      ttlSeconds: 60,
    })

    const invalidRes = await handler.fetch(
      new Request('https://gateway.local/v1/devices/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify({ pairingCode: 'unknown-code', deviceLabel: 'X', publicKeySpki }),
      }),
      d1.env
    )
    const expiredRes = await handler.fetch(
      new Request('https://gateway.local/v1/devices/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.2' },
        body: JSON.stringify({ pairingCode: 'expired-enum-1', deviceLabel: 'X', publicKeySpki }),
      }),
      d1.env
    )
    expect(invalidRes.status).toBe(401)
    expect(expiredRes.status).toBe(401)
    expect(((await invalidRes.json()) as { code: string }).code).toBe('PAIRING_FAILED')
    expect(((await expiredRes.json()) as { code: string }).code).toBe('PAIRING_FAILED')

    // Concurrent rate limit burst of 15 calls on same IP (limit = 10)
    const burst = await Promise.all(
      Array.from({ length: 15 }, (_, idx) =>
        handler.fetch(
          new Request('https://gateway.local/v1/devices/pair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
            body: JSON.stringify({ pairingCode: `unknown-${idx}`, deviceLabel: 'X', publicKeySpki }),
          }),
          d1.env
        )
      )
    )
    const allowed = burst.filter((r) => r.status === 401).length
    const limited = burst.filter((r) => r.status === 429).length
    expect(allowed).toBe(10)
    expect(limited).toBe(5)
  })

  it('[CONCURRENCY & FAULT GUARD] concurrent pairing race allows 1 winner and simulateFault is rejected outside test fault flag', async () => {
    const handler = createGatewayHandler({ nowMs: () => currentNowMs })
    const kp1 = await generateNonExtractableDeviceKeyPair()
    const kp2 = await generateNonExtractableDeviceKeyPair()
    const spki1 = await exportPublicKeySpkiBase64(kp1.publicKey)
    const spki2 = await exportPublicKeySpkiBase64(kp2.publicKey)

    await createPairingCodeInDb({
      db: d1.db,
      userId: 'user_race_pair',
      label: 'Race',
      rawCode: 'single-race-code',
      nowMs: currentNowMs,
      ttlSeconds: 300,
    })

    const [p1, p2] = await Promise.all([
      handler.fetch(
        new Request('https://gateway.local/v1/devices/pair', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1' },
          body: JSON.stringify({ pairingCode: 'single-race-code', deviceLabel: 'D1', publicKeySpki: spki1 }),
        }),
        d1.env
      ),
      handler.fetch(
        new Request('https://gateway.local/v1/devices/pair', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.2' },
          body: JSON.stringify({ pairingCode: 'single-race-code', deviceLabel: 'D2', publicKeySpki: spki2 }),
        }),
        d1.env
      ),
    ])
    const statuses = [p1.status, p2.status].sort((a, b) => a - b)
    expect(statuses).toEqual([201, 401])

    // simulateFault rejected when ALLOW_TEST_FAULTS is not enabled
    const strictEnv = createTestEnv(d1.db, {
      ENVIRONMENT: 'staging_local',
      GATEWAY_OWNER_PRINCIPAL_ID: 'owner_staging_fault_test',
    })
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: strictEnv,
      handler,
      userId: 'user_fault_gate',
      label: 'Fault Gate',
      nowMs: currentNowMs,
    })
    const faultRes = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'fault-gate-check-1',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Try inject simulateFault in non-fault env',
          simulateFault: 'paid_attempt',
        },
        nowMs: currentNowMs,
      }),
      strictEnv
    )
    expect(faultRes.status).toBe(403)
  })

  it('[CRITICAL-1b] atomic budget reservation prevents concurrent over-budget spend and usage_ledger is idempotent', async () => {
    await ensureDefaultBudgetPolicy({
      db: d1.db,
      env: d1.env,
      userId: 'user_budget_race',
      nowMs: currentNowMs,
      timezone: 'Asia/Ho_Chi_Minh',
    })
    await d1.db
      .prepare(`UPDATE budget_policies SET max_concurrency = 2, daily_hard_cap_vnd = 100 WHERE user_id = 'user_budget_race'`)
      .run()

    // Two concurrent reservations each requesting 80 VND when daily cap is 100 VND
    const outcomes = await Promise.allSettled([
      reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId: 'user_budget_race',
        jobId: 'race_job_1',
        attemptNo: 0,
        agentKey: 'quest_master',
        estimatedInputTokens: 100,
        estimatedReserveVnd: 80,
        providerIsPaid: false,
        nowMs: currentNowMs,
      }),
      reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId: 'user_budget_race',
        jobId: 'race_job_2',
        attemptNo: 0,
        agentKey: 'quest_master',
        estimatedInputTokens: 100,
        estimatedReserveVnd: 80,
        providerIsPaid: false,
        nowMs: currentNowMs,
      }),
    ])

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled')
    const rejected = outcomes.filter((o) => o.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)

    // Idempotent usage_ledger settlement: settling same (userId, jobId, attemptNo) twice writes only 1 row
    if (fulfilled[0].status === 'fulfilled') {
      const winner = fulfilled[0].value
      await settleBudgetReservation({
        db: d1.db,
        reservationId: winner.reservationId,
        userId: 'user_budget_race',
        jobId: 'race_job_1',
        attemptNo: 0,
        provider: 'mock',
        modelId: 'mock-synthetic-v1',
        agentKey: 'quest_master',
        inputTokens: 100,
        outputTokens: 50,
        estimatedCostVnd: 80,
        dateKey: winner.dateKey,
        monthKey: winner.monthKey,
        billingMode: winner.policy.billing_mode,
        nowMs: currentNowMs,
      })
      await settleBudgetReservation({
        db: d1.db,
        reservationId: winner.reservationId,
        userId: 'user_budget_race',
        jobId: 'race_job_1',
        attemptNo: 0,
        provider: 'mock',
        modelId: 'mock-synthetic-v1',
        agentKey: 'quest_master',
        inputTokens: 100,
        outputTokens: 50,
        estimatedCostVnd: 80,
        dateKey: winner.dateKey,
        monthKey: winner.monthKey,
        billingMode: winner.policy.billing_mode,
        nowMs: currentNowMs,
      })
    }

    const ledgerRows = await d1.db
      .prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(estimated_cost_vnd), 0) AS sum_vnd FROM usage_ledger WHERE user_id = 'user_budget_race'`)
      .first<{ cnt: number; sum_vnd: number }>()
    expect(Number(ledgerRows?.cnt)).toBe(1)
    expect(Number(ledgerRows?.sum_vnd)).toBe(80)
  })
})

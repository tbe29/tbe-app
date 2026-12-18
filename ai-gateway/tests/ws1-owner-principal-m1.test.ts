import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import {
  createPairingCodeInDb,
  exportPublicKeySpkiBase64,
  generateNonExtractableDeviceKeyPair,
  signShortLivedJwt,
} from '../src/auth/deviceAuth.ts'
import { OwnerPrincipalError, resolveConfiguredGatewayOwnerPrincipal } from '../src/auth/ownerPrincipal.ts'
import {
  reconcileAndSettleGatewayUsage,
  type EnforcedCostReservation,
} from '../src/cost/costEnforcement.ts'
import {
  ensureDefaultBudgetPolicy,
  getDateAndMonthInTimezone,
  getUsageSummaryForUser,
  purgeExpiredBudgetCounters,
  reserveBudgetAtomic,
  settleBudgetReservation,
} from '../src/cost/costGovernor.ts'
import { GATEWAY_PRICING_VERSION } from '../src/cost/pricing.ts'
import { createGatewayHandler } from '../src/index.ts'
import { MockAiProvider } from '../src/providers/mockProvider.ts'
import { deleteCloudWorkspacePreservingMonthlyBudget } from '../src/workspace/workspaceStore.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

async function applySqlFile(db: D1Database, filePath: string): Promise<void> {
  const sql = fs.readFileSync(filePath, 'utf8')
  const stmts = sql
    .replace(/^--.*$/gm, '')
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  for (const stmt of stmts) {
    await db.prepare(stmt).run()
  }
}

describe('WS1 — M-1 Server-Verified Owner Principal Identity & Accounting Boundary', () => {
  let d1: LocalD1Context
  let nowMs = 1_765_800_000_000
  const handler = createGatewayHandler({ nowMs: () => nowMs })

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    nowMs = 1_765_800_000_000
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  it('1. Personal Single-Owner Mode: switching user_id, creating another workspace, or deleting workspace CANNOT reset 45k/50k VND, 25/day, 300/month, or concurrency', async () => {
    const ownerEnv = createTestEnv(d1.db, {
      GATEWAY_OWNER_PRINCIPAL_ID: 'owner_personal_mylife_01',
    })

    const ws1 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: ownerEnv,
      handler,
      userId: 'usr_ws_1',
      label: 'iPhone WS1',
      nowMs,
    })
    const ws2 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: ownerEnv,
      handler,
      userId: 'usr_ws_2',
      label: 'Desktop WS2',
      nowMs: nowMs + 100,
    })

    // 1A. Concurrency limit (max_concurrency = 1) applies across workspaces of the same owner
    await ensureDefaultBudgetPolicy({ db: d1.db, env: ownerEnv, userId: 'usr_ws_1', nowMs })
    await ensureDefaultBudgetPolicy({ db: d1.db, env: ownerEnv, userId: 'usr_ws_2', nowMs })
    const concOutcomes = await Promise.allSettled([
      reserveBudgetAtomic({
        db: d1.db,
        env: ownerEnv,
        userId: 'usr_ws_1',
        jobId: 'job_owner_conc_1',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 20,
        estimatedReserveVnd: 100,
        providerIsPaid: false,
        nowMs: nowMs + 200,
      }),
      reserveBudgetAtomic({
        db: d1.db,
        env: ownerEnv,
        userId: 'usr_ws_2',
        jobId: 'job_owner_conc_2',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 20,
        estimatedReserveVnd: 100,
        providerIsPaid: false,
        nowMs: nowMs + 200,
      }),
    ])
    const concWinners = concOutcomes.filter((o) => o.status === 'fulfilled')
    const concBlocked = concOutcomes.filter((o) => o.status === 'rejected')
    expect(concWinners).toHaveLength(1)
    expect(concBlocked).toHaveLength(1)

    // Settle the winning reservation (100 VND)
    if (concWinners[0]?.status === 'fulfilled') {
      const w = concWinners[0].value
      expect(w.ownerPrincipalId).toBe('owner_personal_mylife_01')
      const winnerRow = (await d1.db
        .prepare(`SELECT user_id, job_id FROM budget_reservations WHERE reservation_id = ?`)
        .bind(w.reservationId)
        .first<{ user_id: string; job_id: string }>())!
      await settleBudgetReservation({
        db: d1.db,
        reservationId: w.reservationId,
        userId: winnerRow.user_id,
        ownerPrincipalId: w.ownerPrincipalId,
        jobId: winnerRow.job_id,
        attemptNo: 0,
        provider: 'mock',
        modelId: 'mock-synthetic-v1',
        agentKey: 'study_agent',
        inputTokens: 20,
        outputTokens: 10,
        estimatedCostVnd: 100,
        dateKey: w.dateKey,
        monthKey: w.monthKey,
        billingMode: w.policy.billing_mode,
        nowMs: nowMs + 300,
      })
    }

    // 1B. Seed 44,850 VND in ws1 (total owner spend = 44,950 VND) -> ws2 requesting 100 VND (> 45,000 stop) MUST block!
    const { monthKey } = getDateAndMonthInTimezone(nowMs)
    await d1.db
      .prepare(
        `INSERT INTO usage_ledger (
           usage_id, user_id, owner_principal_id, job_id, attempt_no, provider, model_id, agent_key,
           input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
         ) VALUES ('usg_ws1_44850', 'usr_ws_1', 'owner_personal_mylife_01', 'job_ws1_big', 0, 'mock', 'mock-synthetic-v1', 'study_agent', 10, 10, 44850, ?, ?, 'mock_free', ?)`
      )
      .bind(`${monthKey}-01`, monthKey, new Date(nowMs - 86_400_000).toISOString())
      .run()

    await expect(
      reserveBudgetAtomic({
        db: d1.db,
        env: ownerEnv,
        userId: 'usr_ws_2',
        jobId: 'job_ws2_over_owner_45k',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 20,
        estimatedReserveVnd: 100,
        providerIsPaid: false,
        nowMs: nowMs + 400,
      })
    ).rejects.toMatchObject({ code: 'INTERNAL_EMERGENCY_STOP_VND' })

    // 1C. Delete ws1 & ws2, then enroll brand-new usr_ws_3 with fresh keypair -> retained 44,950 VND & 2 calls STILL enforced!
    const del1 = await handler.fetch(
      await ws1.signedRequest({ method: 'POST', path: '/v1/workspace/delete', body: { confirm: true }, nowMs: nowMs + 500 }),
      ownerEnv
    )
    expect(del1.status).toBe(200)
    const del2 = await handler.fetch(
      await ws2.signedRequest({ method: 'POST', path: '/v1/workspace/delete', body: { confirm: true }, nowMs: nowMs + 600 }),
      ownerEnv
    )
    expect(del2.status).toBe(200)

    const ws3 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: ownerEnv,
      handler,
      userId: 'usr_ws_3_brand_new',
      label: 'Brand New WS3',
      nowMs: nowMs + 700,
    })

    const ws3Summary = await getUsageSummaryForUser({
      db: d1.db,
      env: ownerEnv,
      userId: ws3.userId,
      nowMs: nowMs + 800,
    })
    expect(ws3Summary.monthlyEstimatedVnd).toBe(44_950)
    expect(ws3Summary.totalCallsThisMonth).toBe(2)

    // With MAX_JOBS_PER_MONTH='2', brand-new ws3 MUST be blocked immediately by MONTHLY_JOB_LIMIT_REACHED!
    const tightMonthOwnerEnv = createTestEnv(d1.db, {
      GATEWAY_OWNER_PRINCIPAL_ID: 'owner_personal_mylife_01',
      MAX_JOBS_PER_MONTH: '2',
    })
    const ws3JobRes = await handler.fetch(
      await ws3.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'ws3-month-blocked',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Must be blocked across user_id switch',
        },
        nowMs: nowMs + 900,
      }),
      tightMonthOwnerEnv
    )
    const ws3JobJson = (await ws3JobRes.json()) as { job: { status: string; errorCode?: string } }
    expect(ws3JobJson.job.status).toBe('deferred')
    expect(ws3JobJson.job.errorCode).toBe('MONTHLY_JOB_LIMIT_REACHED')

    // Expired owner counters are cleaned cleanly by purgeExpiredBudgetCounters
    const purged = await purgeExpiredBudgetCounters({
      db: d1.db,
      nowMs: Date.parse('2027-02-01T00:00:00.000Z'),
    })
    expect(purged).toBeGreaterThanOrEqual(1)
  })

  it('2. Multi-Principal Server-Verified Mode (OAuth/CF-Access sub): same owner shares limits across user_ids while independent owner stays isolated', async () => {
    const ownerA1 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_alpha_1',
      ownerPrincipalId: 'google:sub_owner_alpha',
      label: 'Alpha WS1',
      nowMs,
    })
    const ownerA2 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_alpha_2',
      ownerPrincipalId: 'google:sub_owner_alpha',
      label: 'Alpha WS2',
      nowMs: nowMs + 100,
    })
    const ownerB1 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_beta_1',
      ownerPrincipalId: 'google:sub_owner_beta',
      label: 'Beta WS1',
      nowMs: nowMs + 200,
    })

    // Owner Alpha runs 25 daily jobs across usr_alpha_1 (15) + usr_alpha_2 (10)
    const { dateKey, monthKey } = getDateAndMonthInTimezone(nowMs)
    for (let i = 1; i <= 15; i += 1) {
      await d1.db
        .prepare(
          `INSERT INTO usage_ledger (
             usage_id, user_id, owner_principal_id, job_id, attempt_no, provider, model_id, agent_key,
             input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
           ) VALUES (?, 'usr_alpha_1', 'google:sub_owner_alpha', ?, 0, 'mock', 'mock-synthetic-v1', 'study_agent', 10, 10, 0, ?, ?, 'mock_free', ?)`
        )
        .bind(`usg_a1_${i}`, `job_a1_${i}`, dateKey, monthKey, new Date(nowMs + i).toISOString())
        .run()
    }
    for (let i = 1; i <= 10; i += 1) {
      await d1.db
        .prepare(
          `INSERT INTO usage_ledger (
             usage_id, user_id, owner_principal_id, job_id, attempt_no, provider, model_id, agent_key,
             input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
           ) VALUES (?, 'usr_alpha_2', 'google:sub_owner_alpha', ?, 0, 'mock', 'mock-synthetic-v1', 'study_agent', 10, 10, 0, ?, ?, 'mock_free', ?)`
        )
        .bind(`usg_a2_${i}`, `job_a2_${i}`, dateKey, monthKey, new Date(nowMs + 100 + i).toISOString())
        .run()
    }

    // Delete usr_alpha_1 -> 15 daily calls retained under google:sub_owner_alpha + 10 active in usr_alpha_2 = 25!
    await handler.fetch(
      await ownerA1.signedRequest({ method: 'POST', path: '/v1/workspace/delete', body: { confirm: true }, nowMs: nowMs + 300 }),
      d1.env
    )

    // 26th job on usr_alpha_2 MUST block with DAILY_JOB_LIMIT_REACHED
    const a2Res = await handler.fetch(
      await ownerA2.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'alpha-day-26',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Blocked at 25/day across Alpha workspaces',
        },
        nowMs: nowMs + 400,
      }),
      d1.env
    )
    expect(((await a2Res.json()) as { job: { errorCode: string } }).job.errorCode).toBe('DAILY_JOB_LIMIT_REACHED')

    // Meanwhile independent Owner Beta (google:sub_owner_beta) is NOT blocked by Owner Alpha!
    const b1Res = await handler.fetch(
      await ownerB1.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'beta-day-1',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Independent Owner Beta succeeds cleanly',
        },
        nowMs: nowMs + 500,
      }),
      d1.env
    )
    expect(((await b1Res.json()) as { job: { status: string } }).job.status).toBe('completed')
  })

  it('3. Owner-Wide Emergency Stop survives workspace switch & deletion; fail-closed on missing/invalid/mismatched principal', async () => {
    // 3A. Non-test environment without GATEWAY_OWNER_PRINCIPAL_ID MUST fail closed
    expect(() =>
      resolveConfiguredGatewayOwnerPrincipal(createTestEnv(d1.db, { ENVIRONMENT: 'production', GATEWAY_OWNER_PRINCIPAL_ID: undefined }))
    ).toThrowError(OwnerPrincipalError)
    expect(() =>
      resolveConfiguredGatewayOwnerPrincipal(createTestEnv(d1.db, { GATEWAY_OWNER_PRINCIPAL_ID: 'bad owner!' }))
    ).toThrowError(OwnerPrincipalError)

    // 3B. Settlement violation (> 500 VND) on ws1 locks Emergency Stop across ws2 even after deleting ws1
    const ownerEnv = createTestEnv(d1.db, { GATEWAY_OWNER_PRINCIPAL_ID: 'owner_emg_test_01' })
    const ws1 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: ownerEnv,
      handler,
      userId: 'usr_emg_ws1',
      label: 'EMG WS1',
      nowMs,
    })
    const ws2 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: ownerEnv,
      handler,
      userId: 'usr_emg_ws2',
      label: 'EMG WS2',
      nowMs: nowMs + 100,
    })
    const policy = await ensureDefaultBudgetPolicy({ db: d1.db, env: ownerEnv, userId: 'usr_emg_ws1', nowMs })
    const res1 = await reserveBudgetAtomic({
      db: d1.db,
      env: ownerEnv,
      userId: 'usr_emg_ws1',
      jobId: 'job_emg_viol',
      attemptNo: 0,
      agentKey: 'study_agent',
      estimatedInputTokens: 50,
      estimatedReserveVnd: 100,
      providerIsPaid: false,
      nowMs: nowMs + 200,
    })
    const enRes: EnforcedCostReservation = {
      provider: {
        providerId: 'gemini_free_synthetic',
        isPaid: true,
        generateStructuredPlan: async () => {
          throw new Error('offline')
        },
      },
      fallbackMock: new MockAiProvider(),
      modelId: 'gemini-2.5-flash',
      pricingVersion: GATEWAY_PRICING_VERSION,
      policy,
      reservationId: res1.reservationId,
      ownerPrincipalId: res1.ownerPrincipalId,
      dateKey: res1.dateKey,
      monthKey: res1.monthKey,
      isBillableRoute: true,
      serverVerifiedFreeTier: false,
      estimatedReserveVnd: 100,
      maxCostPerRequestVnd: 500,
      fxVndPerUsd: 25_000,
    }
    const settled = await reconcileAndSettleGatewayUsage({
      db: d1.db,
      env: ownerEnv,
      reservation: enRes,
      userId: 'usr_emg_ws1',
      jobId: 'job_emg_viol',
      attemptNo: 0,
      agentKey: 'study_agent',
      usedProviderId: 'gemini_free_synthetic',
      usedModelId: 'gemini-2.5-flash',
      aiResult: { inputTokens: 2_000_000, outputTokens: 0 }, // 15,000 VND > 500
      fallbackInputTokens: 50,
      nowMs: nowMs + 300,
    })
    expect(settled.emergencyStopTriggered).toBe(true)

    // Delete ws1 -> ws2 MUST STILL be blocked by owner-wide Emergency Stop!
    await deleteCloudWorkspacePreservingMonthlyBudget({ db: d1.db, env: ownerEnv, userId: ws1.userId, nowMs: nowMs + 400 })
    const ws2BlockedRes = await handler.fetch(
      await ws2.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'ws2-blocked-by-owner-emg',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Must remain blocked by owner emergency stop',
        },
        nowMs: nowMs + 500,
      }),
      ownerEnv
    )
    expect(((await ws2BlockedRes.json()) as { job: { errorCode: string } }).job.errorCode).toBe('EMERGENCY_STOP_ACTIVE')

    // 3C. Forged JWT `own` claim mismatch rejected with 401 OWNER_PRINCIPAL_MISMATCH
    const forgedJwt = await signShortLivedJwt({
      secret: ownerEnv.GATEWAY_JWT_SECRET!,
      userId: ws2.userId,
      deviceId: ws2.deviceId,
      ownerPrincipalId: 'owner_forged_other',
      tokenVersion: 1,
      nowSeconds: Math.floor((nowMs + 600) / 1000),
    })
    const forgedRes = await handler.fetch(
      await ws2.signedRequest({
        method: 'GET',
        path: '/v1/usage/summary',
        tokenOverride: forgedJwt.token,
        nowMs: nowMs + 600,
      }),
      ownerEnv
    )
    expect(forgedRes.status).toBe(401)
    expect(((await forgedRes.json()) as { code: string }).code).toBe('OWNER_PRINCIPAL_MISMATCH')

    // 3D. Pairing code from Owner X rejected by Gateway pinned to Owner Y
    await createPairingCodeInDb({
      db: d1.db,
      userId: 'usr_cross_owner',
      ownerPrincipalId: 'owner_other_x',
      label: 'Cross Owner',
      rawCode: 'pair-cross-owner-code',
      nowMs: nowMs + 700,
    })
    const kp = await generateNonExtractableDeviceKeyPair()
    const spki = await exportPublicKeySpkiBase64(kp.publicKey)
    const crossPairRes = await handler.fetch(
      new Request('https://gateway.local/v1/devices/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairingCode: 'pair-cross-owner-code',
          deviceLabel: 'Cross',
          publicKeySpki: spki,
        }),
      }),
      ownerEnv
    )
    expect(crossPairRes.status).toBe(403)
    expect(((await crossPairRes.json()) as { code: string }).code).toBe('OWNER_PRINCIPAL_MISMATCH')
  })

  it('4. Migrates smoothly from 0001..0005 to 0006 without losing pre-existing usage_ledger or budget_month_counters', async () => {
    const gatewayRoot = path.resolve(import.meta.dirname, '..')
    const migrationsDir = path.join(gatewayRoot, 'migrations')
    const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mylife-mig0006-'))
    const proxy = await getPlatformProxy<{ DB: D1Database }>({
      configPath: path.join(gatewayRoot, 'wrangler.jsonc'),
      persist: { path: persistDir },
    })

    try {
      const db = proxy.env.DB
      for (const f of [
        '0001_ai_gateway_init.sql',
        '0002_security_and_budget_hardening.sql',
        '0003_cloud_workspace_v2.sql',
        '0004_background_agent_platform.sql',
        '0005_budget_day_retention.sql',
      ]) {
        await applySqlFile(db, path.join(migrationsDir, f))
      }

      const { dateKey, monthKey } = getDateAndMonthInTimezone(nowMs)
      await db
        .prepare(
          `INSERT INTO usage_ledger (
             usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
             input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
           ) VALUES ('usg_pre0006', 'usr_legacy_0006', 'job_pre0006', 0, 'mock', 'mock-synthetic-v1', 'study_agent', 10, 10, 400, ?, ?, 'mock_free', ?)`
        )
        .bind(dateKey, monthKey, new Date(nowMs).toISOString())
        .run()

      // Apply 0006 on populated pre-0006 database
      await applySqlFile(db, path.join(migrationsDir, '0006_owner_principal_accounting.sql'))

      const migEnv = createTestEnv(db, { GATEWAY_OWNER_PRINCIPAL_ID: 'owner_migrated_01' })
      const summary = await getUsageSummaryForUser({
        db,
        env: migEnv,
        userId: 'usr_legacy_0006',
        nowMs: nowMs + 100,
      })
      // Legacy usage_ledger row (owner_principal_id = '') MUST remain accounted for after 0006 migration!
      expect(summary.monthlyEstimatedVnd).toBe(400)
      expect(summary.totalCallsThisMonth).toBe(1)
    } finally {
      await proxy.dispose()
      fs.rmSync(persistDir, { recursive: true, force: true })
    }
  })
})

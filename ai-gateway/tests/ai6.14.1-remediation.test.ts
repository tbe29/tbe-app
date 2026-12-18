import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { claimNextDueJob, computeInputHash, enqueueJob } from '../src/agent/jobQueueStore.ts'
import { createOrRetrySyntheticJob } from '../src/agent/jobRunner.ts'
import { executeClaimedJob } from '../src/agent/orchestrator.ts'
import {
  computeWorstCaseGatewayReservationVnd,
  parseValidatedFxVndPerUsd,
  prepareAndReserveGatewayExecution,
} from '../src/cost/costEnforcement.ts'
import {
  CostGovernorError,
  getDateAndMonthInTimezone,
  purgeExpiredBudgetCounters,
  reserveBudgetAtomic,
  resolveConservativeRequestLimits,
} from '../src/cost/costGovernor.ts'
import { preflightSandboxModelPricing } from '../src/cost/pricing.ts'
import { createGatewayHandler } from '../src/index.ts'
import { classifySandboxProviderConfiguration, resolveAiProvider } from '../src/providers/aiProvider.ts'
import { GeminiFreeSyntheticProvider } from '../src/providers/geminiProvider.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

describe('AI-6.14.1 Remediation Regression Suite (Gateway: HIGH-1, HIGH-2, MEDIUM-1)', () => {
  let d1: LocalD1Context
  let nowMs = 1_765_800_000_000
  const handler = createGatewayHandler({ nowMs: () => nowMs })

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    nowMs = 1_765_800_000_000
    await d1.resetTables()
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    if (d1) await d1.dispose()
  })

  it('HIGH-1: synthetic/mock execute locally without API keys or network, while gemini_free_synthetic & globalThis.fetch are hard-blocked when GEMINI_LIVE_ENABLED=false', async () => {
    let outboundFetchAttempts = 0
    vi.stubGlobal('fetch', async () => {
      outboundFetchAttempts += 1
      throw new Error('Real network access MUST NEVER occur in synthetic mode')
    })

    // 1. Legitimate mock and synthetic modes succeed locally with zero API key & zero network calls
    for (const mode of ['mock', 'synthetic'] as const) {
      const safeEnv = createTestEnv(d1.db, {
        AI_PROVIDER_MODE: mode,
        GEMINI_LIVE_ENABLED: 'false',
        GEMINI_API_KEY: '',
        GEMINI_MODEL_ID: '',
      })
      const inspect = classifySandboxProviderConfiguration(safeEnv)
      expect(inspect.valid).toBe(true)
      expect(inspect.liveEnabled).toBe(false)
      expect(resolveAiProvider(safeEnv).primary.providerId).toBe('mock')

      const job = await createOrRetrySyntheticJob({
        db: d1.db,
        env: safeEnv,
        userId: 'usr_high1_ok',
        idempotencyKey: `high1-${mode}`,
        jobType: 'study_drill',
        agentKey: 'study_agent',
        priority: 'P2',
        instruction: 'Local deterministic synthetic check',
        nowMs,
      })
      expect(job.status).toBe('completed')
      expect(job.estimatedCostVnd).toBe(0)
    }
    expect(outboundFetchAttempts).toBe(0)

    // 2. Lowest execution layer: GeminiFreeSyntheticProvider without explicit mock fetcher ALWAYS blocks
    const uninjectedProvider = new GeminiFreeSyntheticProvider({
      apiKey: 'AIzaSyFakeKeyNoNetwork12345',
      modelId: 'gemini-2.5-flash-lite',
    })
    const directBlocked = await uninjectedProvider.generateStructuredPlan({
      userId: 'usr_high1_ok',
      jobId: 'j_direct',
      agentKey: 'study_agent',
      modelId: 'gemini-2.5-flash-lite',
      maxOutputTokens: 300,
      syntheticContext: {
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: ['Study'],
        studySubjects: ['TS'],
        tftFocusAreas: [],
        availableMinutesToday: null,
        sourceVersion: 1,
      },
      instruction: 'Must block uninjected fetch',
    })
    expect(directBlocked.ok).toBe(false)
    expect(directBlocked.errorCode).toBe('GEMINI_LIVE_DISABLED_IN_SANDBOX')

    // Even passing globalThis.fetch explicitly with liveEnabled=false MUST fail closed
    const globalFetchPassed = new GeminiFreeSyntheticProvider({
      apiKey: 'AIzaSyFakeKeyNoNetwork12345',
      modelId: 'gemini-2.5-flash-lite',
      fetcher: globalThis.fetch,
      liveEnabled: false,
    })
    const explicitGlobalBlocked = await globalFetchPassed.generateStructuredPlan({
      userId: 'usr_high1_ok',
      jobId: 'j_global',
      agentKey: 'study_agent',
      modelId: 'gemini-2.5-flash-lite',
      maxOutputTokens: 300,
      syntheticContext: {
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: ['Study'],
        studySubjects: ['TS'],
        tftFocusAreas: [],
        availableMinutesToday: null,
        sourceVersion: 1,
      },
      instruction: 'Must block globalThis.fetch transport',
    })
    expect(explicitGlobalBlocked.ok).toBe(false)
    expect(explicitGlobalBlocked.errorCode).toBe('GEMINI_LIVE_DISABLED_IN_SANDBOX')
    expect(outboundFetchAttempts).toBe(0)

    // 3. Gateway config, HTTP /v1/jobs, & Orchestrator block gemini_free_synthetic when GEMINI_LIVE_ENABLED=false
    const geminiFreeEnv = createTestEnv(d1.db, {
      AI_DATA_MODE: 'synthetic_only',
      AI_PROVIDER_MODE: 'gemini_free_synthetic',
      GEMINI_LIVE_ENABLED: 'false',
      GEMINI_API_KEY: 'AIzaSyFakeKeyNoNetwork12345',
      GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
      AI_ALLOW_SYNTHETIC_FALLBACK: 'true',
    })
    const freeCfg = classifySandboxProviderConfiguration(geminiFreeEnv)
    expect(freeCfg.valid).toBe(false)
    expect(freeCfg.liveEnabled).toBe(false)
    expect(freeCfg.diagnosticCode).toBe('LIVE_DISABLED')
    expect(freeCfg.blockReasonCode).toBe('GEMINI_LIVE_DISABLED_IN_SANDBOX')
    expect(() => resolveAiProvider(geminiFreeEnv)).toThrowError(CostGovernorError)

    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_high1_http',
      label: 'HIGH-1 HTTP',
      nowMs,
    })
    const httpRes = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'high1-http-blocked',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Must not reach fetch',
        },
        nowMs,
      }),
      geminiFreeEnv
    )
    expect(httpRes.status).toBe(201)
    const httpJson = (await httpRes.json()) as {
      job: { status: string; errorCode?: string; diagnosticCode?: string; fallbackUsed?: boolean }
    }
    expect(httpJson.job.status).toBe('deferred')
    expect(httpJson.job.errorCode).toBe('GEMINI_LIVE_DISABLED_IN_SANDBOX')
    expect(httpJson.job.diagnosticCode).toBe('LIVE_DISABLED')
    expect(httpJson.job.fallbackUsed).toBe(false)
    expect(outboundFetchAttempts).toBe(0)

    // 4. Invalid / contradictory combinations fail closed
    for (const badOverrides of [
      { AI_PROVIDER_MODE: 'mock', GEMINI_LIVE_ENABLED: 'true' },
      { AI_PROVIDER_MODE: 'gemini_live_enabled', GEMINI_LIVE_ENABLED: 'false' },
      { AI_PROVIDER_MODE: 'gemini_paid', GEMINI_LIVE_ENABLED: 'false' },
      { AI_PROVIDER_MODE: 'gemini_free_synthetic', GEMINI_API_KEY: 'placeholder', GEMINI_MODEL_ID: 'gemini-2.5-flash-lite' },
      { AI_PROVIDER_MODE: 'gemini_free_synthetic', GEMINI_API_KEY: 'AIzaSyFakeKeyNoNetwork12345', GEMINI_MODEL_ID: 'gemini-ultra-expensive' },
      { AI_DATA_MODE: 'personal_paid_blocked', AI_PROVIDER_MODE: 'mock' },
    ]) {
      const badEnv = createTestEnv(d1.db, badOverrides)
      expect(classifySandboxProviderConfiguration(badEnv).valid).toBe(false)
      expect(() => resolveAiProvider(badEnv)).toThrowError(CostGovernorError)
    }

    // 5. Verified pricing + explicit billing gate at reservation layer
    expect(() =>
      computeWorstCaseGatewayReservationVnd({
        providerId: 'gemini_free_synthetic',
        modelId: 'gemini-2.5-flash-lite',
        isPaid: false,
        serverVerifiedFreeTier: true,
        estimatedInputTokens: 100,
        maxOutputTokens: 100,
        fxVndPerUsd: null,
        requireVerifiedPricing: true,
      })
    ).toThrowError(CostGovernorError)

    // Even when billing_mode='free_synthetic_only', missing GEMINI_BILLING_VERIFIED='true' MUST NOT trust free-tier
    // (never inferred from !== 'false'); treats route as billable and rejects with PAID_API_LOCKED!
    await expect(
      prepareAndReserveGatewayExecution({
        db: d1.db,
        env: createTestEnv(d1.db, {
          GEMINI_BILLING_VERIFIED: undefined,
          GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
          GEMINI_FX_VND_PER_USD: '25000',
        }),
        userId: 'usr_high1_http',
        jobId: 'j_no_billing_optin',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 100,
        providerOverride: new GeminiFreeSyntheticProvider({
          apiKey: 'AIzaSyFakeKeyNoNetwork12345',
          modelId: 'gemini-2.5-flash-lite',
          fetcher: async () => new Response('{}', { status: 200 }),
        }),
        nowMs,
      })
    ).rejects.toMatchObject({ code: 'PAID_API_LOCKED' })

    // And non-local-override Gemini call without GEMINI_BILLING_VERIFIED='true' is hard-blocked BEFORE execution
    await expect(
      prepareAndReserveGatewayExecution({
        db: d1.db,
        env: createTestEnv(d1.db, {
          ENVIRONMENT: 'sandbox_staging',
          GEMINI_BILLING_VERIFIED: undefined,
          GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
        }),
        userId: 'usr_high1_http',
        jobId: 'j_no_billing_optin_2',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 100,
        providerOverride: new GeminiFreeSyntheticProvider({
          apiKey: 'AIzaSyFakeKeyNoNetwork12345',
          modelId: 'gemini-2.5-flash-lite',
          fetcher: async () => new Response('{}', { status: 200 }),
        }),
        nowMs,
      })
    ).rejects.toMatchObject({ code: 'FAIL_CLOSED_BILLING_UNKNOWN' })
  })

  it('HIGH-2A & HIGH-2B: clamps D1/env caps to 50k/45k/500/25/300 and rejects NaN, Infinity, negative, and malformed numeric inputs', async () => {
    // Env limits strictly bounded at 500 VND/req and 300 jobs/month
    expect(resolveConservativeRequestLimits(createTestEnv(d1.db))).toEqual({
      maxCostPerRequestVnd: 500,
      maxJobsPerMonth: 300,
    })
    for (const badEnv of [
      { MAX_COST_PER_REQUEST_VND: '501' },
      { MAX_COST_PER_REQUEST_VND: '1600' },
      { MAX_COST_PER_REQUEST_VND: '0' },
      { MAX_COST_PER_REQUEST_VND: '-10' },
      { MAX_COST_PER_REQUEST_VND: 'NaN' },
      { MAX_COST_PER_REQUEST_VND: 'Infinity' },
      { MAX_COST_PER_REQUEST_VND: '100.5' },
      { MAX_COST_PER_REQUEST_VND: '100abc' },
      { MAX_JOBS_PER_MONTH: '301' },
      { MAX_JOBS_PER_MONTH: '1000' },
      { MAX_JOBS_PER_MONTH: '0' },
      { MAX_JOBS_PER_MONTH: '-1' },
      { MAX_JOBS_PER_MONTH: 'NaN' },
      { MAX_JOBS_PER_MONTH: 'Infinity' },
      { MAX_JOBS_PER_MONTH: '50px' },
    ]) {
      expect(() => resolveConservativeRequestLimits(createTestEnv(d1.db, badEnv))).toThrowError(CostGovernorError)
    }

    for (const badFx of ['NaN', 'Infinity', '-Infinity', '-25000', '0', '25000vnd']) {
      expect(() =>
        parseValidatedFxVndPerUsd(createTestEnv(d1.db, { GEMINI_FX_VND_PER_USD: badFx }))
      ).toThrowError(CostGovernorError)
    }

    // Seed D1 user policy and tamper with inflated caps
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_high2_ab',
      label: 'HIGH-2AB',
      nowMs,
    })
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'seed-high2',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Seed policy row',
        },
        nowMs,
      }),
      d1.env
    )

    await d1.db
      .prepare(
        `UPDATE budget_policies
         SET monthly_hard_cap_vnd = 9999999,
             internal_stop_vnd = 9999999,
             daily_hard_cap_vnd = 9999999,
             max_jobs_per_day = 999,
             paid_api_locked = 0
         WHERE user_id = 'usr_high2_ab'`
      )
      .run()

    // Put 49,900 VND into usage_ledger for current nowMs month/date -> reserve 200 VND (under 500/req, under 300/month) MUST STILL be blocked by clamped 45k/50k caps!
    const { dateKey: currentDateKey, monthKey: currentMonthKey } = getDateAndMonthInTimezone(nowMs)
    await d1.db
      .prepare(
        `INSERT INTO usage_ledger (
           usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
           input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
         ) VALUES ('usg_49900', 'usr_high2_ab', 'job_t', 0, 'mock', 'mock-synthetic-v1', 'study_agent', 1, 1, 49900, ?, ?, 'mock_free', ?)`
      )
      .bind(currentDateKey, currentMonthKey, new Date(nowMs).toISOString())
      .run()

    await expect(
      reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId: 'usr_high2_ab',
        jobId: 'job_over_clamped_cap',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 100,
        estimatedReserveVnd: 200,
        providerIsPaid: false,
        nowMs: nowMs + 1000,
      })
    ).rejects.toMatchObject({ code: 'INTERNAL_EMERGENCY_STOP_VND' })

    // Invalid numeric parameters (NaN, Infinity, -Infinity, negative) fail closed
    for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -500]) {
      await expect(
        reserveBudgetAtomic({
          db: d1.db,
          env: d1.env,
          userId: 'usr_high2_ab',
          jobId: `bad_tok_${String(badNum)}`,
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: badNum,
          estimatedReserveVnd: 0,
          providerIsPaid: false,
          nowMs: nowMs + 2000,
        })
      ).rejects.toMatchObject({ code: 'INVALID_USAGE_TOKENS' })

      await expect(
        reserveBudgetAtomic({
          db: d1.db,
          env: d1.env,
          userId: 'usr_high2_ab',
          jobId: `bad_res_${String(badNum)}`,
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 10,
          estimatedReserveVnd: badNum,
          providerIsPaid: false,
          nowMs: nowMs + 2000,
        })
      ).rejects.toMatchObject({ code: 'INVALID_COST_INPUT' })

      expect(() =>
        computeWorstCaseGatewayReservationVnd({
          providerId: 'mock',
          modelId: 'mock-synthetic-v1',
          isPaid: false,
          serverVerifiedFreeTier: false,
          estimatedInputTokens: badNum,
          maxOutputTokens: 100,
          fxVndPerUsd: null,
        })
      ).toThrowError(CostGovernorError)

      expect(
        preflightSandboxModelPricing({
          providerId: 'mock',
          modelId: 'mock-synthetic-v1',
          fxVndPerUsd: null,
          estimatedInputTokens: 10,
          maxOutputTokens: badNum,
          isPaid: false,
          requireVerifiedPricing: false,
        })
      ).toMatchObject({ ok: false, code: 'INVALID_USAGE_TOKENS' })
    }

    // Corrupted negative D1 policy value fails closed cleanly
    await d1.db
      .prepare(`UPDATE budget_policies SET monthly_hard_cap_vnd = -50 WHERE user_id = 'usr_high2_ab'`)
      .run()
    await expect(
      reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId: 'usr_high2_ab',
        jobId: 'job_neg_policy',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 10,
        estimatedReserveVnd: 0,
        providerIsPaid: false,
        nowMs: nowMs + 3000,
      })
    ).rejects.toMatchObject({ code: 'FAIL_CLOSED_POLICY_INVALID' })
  })

  it('HIGH-2C: workspace deletion & recreation NEVER reset monthly jobs, daily jobs, daily cost, or monthly 50k cap', async () => {
    const client1 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_high2_del',
      label: 'Delete Counter Test 1',
      nowMs,
    })

    // Seed 24 jobs today (just below 25/day) + 1st delete -> run 25th -> 2nd delete -> 26th MUST be blocked by DAILY_JOB_LIMIT_REACHED!
    await handler.fetch(
      await client1.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'del-day-1',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Real job #1',
        },
        nowMs,
      }),
      d1.env
    )

    // Delete workspace #1 with 1 call recorded
    const del1 = await handler.fetch(
      await client1.signedRequest({
        method: 'POST',
        path: '/v1/workspace/delete',
        body: { confirm: true },
        nowMs: nowMs + 1000,
      }),
      d1.env
    )
    expect(del1.status).toBe(200)

    const client2 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_high2_del',
      label: 'Delete Counter Test 2',
      nowMs: nowMs + 2000,
    })

    // With MAX_JOBS_PER_MONTH='2', run job #2 cleanly, delete workspace #2, recreate, and job #3 MUST be blocked by MONTHLY_JOB_LIMIT_REACHED!
    const tightMonthlyEnv = createTestEnv(d1.db, { MAX_JOBS_PER_MONTH: '2' })
    const job2Res = await handler.fetch(
      await client2.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'del-month-2',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Real job #2',
        },
        nowMs: nowMs + 3000,
      }),
      tightMonthlyEnv
    )
    expect(job2Res.status).toBe(201)
    expect(((await job2Res.json()) as { job: { status: string } }).job.status).toBe('completed')

    await handler.fetch(
      await client2.signedRequest({
        method: 'POST',
        path: '/v1/workspace/delete',
        body: { confirm: true },
        nowMs: nowMs + 4000,
      }),
      d1.env
    )

    const client3 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_high2_del',
      label: 'Delete Counter Test 3',
      nowMs: nowMs + 5000,
    })

    const job3Res = await handler.fetch(
      await client3.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'del-month-3',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Must be blocked after delete+recreate at 2/month',
        },
        nowMs: nowMs + 6000,
      }),
      tightMonthlyEnv
    )
    const job3Json = (await job3Res.json()) as { job: { status: string; errorCode?: string } }
    expect(job3Json.job.status).toBe('deferred')
    expect(job3Json.job.errorCode).toBe('MONTHLY_JOB_LIMIT_REACHED')

    // Now test DAILY job counter survival: retained_calls in budget_day_counters is already 2;
    // simulate 23 more calls today in usage_ledger (= 25 total today), delete workspace, recreate, and 26th call MUST hit DAILY_JOB_LIMIT_REACHED!
    const { dateKey: delDateKey, monthKey: delMonthKey } = getDateAndMonthInTimezone(nowMs)
    for (let i = 3; i <= 25; i += 1) {
      await d1.db
        .prepare(
          `INSERT INTO usage_ledger (
             usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
             input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
           ) VALUES (?, 'usr_high2_del', ?, 0, 'mock', 'mock-synthetic-v1', 'study_agent', 10, 10, 0, ?, ?, 'mock_free', ?)`
        )
        .bind(`usg_day_${i}`, `job_day_${i}`, delDateKey, delMonthKey, new Date(nowMs).toISOString())
        .run()
    }
    await handler.fetch(
      await client3.signedRequest({
        method: 'POST',
        path: '/v1/workspace/delete',
        body: { confirm: true },
        nowMs: nowMs + 7000,
      }),
      d1.env
    )
    const client4 = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_high2_del',
      label: 'Delete Counter Test 4',
      nowMs: nowMs + 8000,
    })

    // Under default MAX_JOBS_PER_MONTH=300, daily cap (25/day) MUST still block 26th job on same day!
    const day26Res = await handler.fetch(
      await client4.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'del-day-26',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: '26th daily job after delete MUST block',
        },
        nowMs: nowMs + 9000,
      }),
      d1.env
    )
    const day26Json = (await day26Res.json()) as { job: { status: string; errorCode?: string } }
    expect(day26Json.job.status).toBe('deferred')
    expect(day26Json.job.errorCode).toBe('DAILY_JOB_LIMIT_REACHED')

    const purged = await purgeExpiredBudgetCounters({
      db: d1.db,
      nowMs: Date.parse('2027-02-01T00:00:00.000Z'),
    })
    expect(purged).toBe(1)
  })

  it('MEDIUM-1: simulateFault cannot bypass gemini_live_prepared or disabled modes while legitimate mock fault tests still work', async () => {
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_med1',
      label: 'MEDIUM-1 Tester',
      nowMs,
    })

    // 1. gemini_live_prepared + simulateFault MUST fail closed with GEMINI_LIVE_PREPARED_NOT_EXECUTABLE (never run MockAiProvider!)
    const preparedEnv = createTestEnv(d1.db, {
      ENVIRONMENT: 'local_synthetic_test',
      ALLOW_TEST_FAULTS: 'true',
      AI_DATA_MODE: 'synthetic_only',
      AI_PROVIDER_MODE: 'gemini_live_prepared',
      GEMINI_LIVE_ENABLED: 'false',
      GEMINI_API_KEY: 'AIzaSyPreparedValid123456',
      GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
    })
    const prepFault = await createOrRetrySyntheticJob({
      db: d1.db,
      env: preparedEnv,
      userId: 'usr_med1',
      idempotencyKey: 'med1-prep-fault',
      jobType: 'study_drill',
      agentKey: 'study_agent',
      priority: 'P2',
      instruction: 'Try simulateFault in gemini_live_prepared',
      simulateFault: 'provider_failure',
      nowMs,
    })
    expect(prepFault.status).toBe('deferred')
    expect(prepFault.errorCode).toBe('GEMINI_LIVE_PREPARED_NOT_EXECUTABLE')

    // 2. HTTP /v1/jobs with gemini_live_prepared + simulateFault also blocks cleanly
    const httpPrep = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'med1-http-prep',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Try HTTP fault in prepared',
          simulateFault: 'paid_attempt',
        },
        nowMs: nowMs + 1000,
      }),
      preparedEnv
    )
    expect(((await httpPrep.json()) as { job: { errorCode: string } }).job.errorCode).toBe(
      'GEMINI_LIVE_PREPARED_NOT_EXECUTABLE'
    )

    // 3. Unsupported combinations fail closed: gemini_free_synthetic, gemini_live_enabled, non-test fault flag
    const freeFault = await createOrRetrySyntheticJob({
      db: d1.db,
      env: createTestEnv(d1.db, {
        AI_PROVIDER_MODE: 'gemini_free_synthetic',
        GEMINI_LIVE_ENABLED: 'false',
        GEMINI_API_KEY: 'AIzaSyPreparedValid123456',
        GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
      }),
      userId: 'usr_med1',
      idempotencyKey: 'med1-free-fault',
      jobType: 'study_drill',
      agentKey: 'study_agent',
      priority: 'P2',
      instruction: 'Try fault on gemini_free_synthetic',
      simulateFault: 'provider_failure',
      nowMs: nowMs + 2000,
    })
    expect(freeFault.errorCode).toBe('GEMINI_LIVE_DISABLED_IN_SANDBOX')

    const noFlagFault = await createOrRetrySyntheticJob({
      db: d1.db,
      env: createTestEnv(d1.db, {
        AI_PROVIDER_MODE: 'mock',
        ALLOW_TEST_FAULTS: 'false',
      }),
      userId: 'usr_med1',
      idempotencyKey: 'med1-no-flag',
      jobType: 'study_drill',
      agentKey: 'study_agent',
      priority: 'P2',
      instruction: 'Try fault without ALLOW_TEST_FAULTS',
      simulateFault: 'provider_failure',
      nowMs: nowMs + 3000,
    })
    expect(noFlagFault.errorCode).toBe('FAULT_SIMULATION_DISABLED')

    // 4. Legitimate synthetic/mock fault-injection works when mode is mock/synthetic & ALLOW_TEST_FAULTS=true
    const legitMockFault = await createOrRetrySyntheticJob({
      db: d1.db,
      env: createTestEnv(d1.db, { AI_PROVIDER_MODE: 'synthetic', ALLOW_TEST_FAULTS: 'true' }),
      userId: 'usr_med1',
      idempotencyKey: 'med1-legit-synthetic',
      jobType: 'study_drill',
      agentKey: 'study_agent',
      priority: 'P2',
      instruction: 'Legit mock fault in synthetic mode',
      simulateFault: 'provider_failure',
      nowMs: nowMs + 4000,
    })
    expect(legitMockFault.status).toBe('deferred')
    expect(legitMockFault.errorCode).toBe('MOCK_PROVIDER_UNAVAILABLE')

    // Orchestrator path respects GEMINI_LIVE_DISABLED_IN_SANDBOX without falling back
    await d1.db
      .prepare(`INSERT OR IGNORE INTO users (user_id, status, created_at) VALUES ('usr_med1', 'active', '2026-12-15T00:00:00.000Z')`)
      .run()
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions',
        body: { grants: [{ scopeKey: 'goals', granted: true, allowSendToGemini: true }] },
        nowMs: nowMs + 4500,
      }),
      d1.env
    )
    const h = await computeInputHash({ k: 'med1-orch-prep' })
    await enqueueJob({
      db: d1.db,
      env: preparedEnv,
      userId: 'usr_med1',
      idempotencyKey: 'med1-orch-prep',
      correlationId: 'corr_med1_orch',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P2',
      scope: 'goals',
      inputHash: h,
      inputPayload: { instruction: 'Orch prepared fault', simulateFault: 'provider_failure' },
      nowMs: nowMs + 5000,
    })
    const claimed = (await claimNextDueJob({ db: d1.db, workerId: 'w_med1', nowMs: nowMs + 5000 }))!
    const orchRes = await executeClaimedJob({
      db: d1.db,
      env: preparedEnv,
      job: claimed,
      workerId: 'w_med1',
      nowMs: nowMs + 5000,
    })
    expect(orchRes.finalStatus).toBe('deferred')
    expect(orchRes.errorCode).toBe('GEMINI_LIVE_PREPARED_NOT_EXECUTABLE')
    expect(orchRes.providerCalled).toBe(false)
  })
})

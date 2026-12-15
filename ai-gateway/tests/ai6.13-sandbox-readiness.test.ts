import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { claimNextDueJob, computeInputHash, enqueueJob } from '../src/agent/jobQueueStore.ts'
import { createOrRetrySyntheticJob } from '../src/agent/jobRunner.ts'
import { executeClaimedJob } from '../src/agent/orchestrator.ts'
import { CRON_ADAPTIVE_DISPATCH, runCronDispatchTick } from '../src/agent/scheduler.ts'
import { CostGovernorError, reserveBudgetAtomic } from '../src/cost/costGovernor.ts'
import { preflightSandboxModelPricing } from '../src/cost/pricing.ts'
import { createGatewayHandler } from '../src/index.ts'
import { classifySandboxProviderConfiguration, resolveAiProvider } from '../src/providers/aiProvider.ts'
import { GeminiFreeSyntheticProvider, validateSyntheticOnlySandboxRequest } from '../src/providers/geminiProvider.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

describe('AI-6.13 Controlled Gemini Sandbox Preparation & Hardening (Gateway)', () => {
  let d1: LocalD1Context
  let currentNowMs = 1_765_800_000_000
  const handler = createGatewayHandler({ nowMs: () => currentNowMs })

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    currentNowMs = 1_765_800_000_000
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  it('Config & Flags: distinguishes mock/synthetic/prepared/live_disabled and fails closed on missing, placeholder, conflicting, or live flags', async () => {
    const defInspect = classifySandboxProviderConfiguration(createTestEnv(d1.db))
    expect(defInspect.valid).toBe(true)
    expect(defInspect.normalizedMode).toBe('mock')
    expect(defInspect.liveEnabled).toBe(false)

    const synthInspect = classifySandboxProviderConfiguration(
      createTestEnv(d1.db, { AI_PROVIDER_MODE: 'synthetic' })
    )
    expect(synthInspect.valid).toBe(true)
    expect(synthInspect.normalizedMode).toBe('synthetic')
    expect(synthInspect.liveEnabled).toBe(false)

    // Prepared mode is valid structurally for offline preflight ONLY when key+allowlisted model exist, yet CANNOT execute live!
    const preparedCfg = createTestEnv(d1.db, {
      AI_PROVIDER_MODE: 'gemini_live_prepared',
      GEMINI_API_KEY: 'AIzaTestPreparedValidKey12345',
      GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
    })
    const prepInspect = classifySandboxProviderConfiguration(preparedCfg)
    expect(prepInspect.normalizedMode).toBe('gemini_live_prepared')
    expect(prepInspect.preparedWithoutNetwork).toBe(true)
    expect(prepInspect.liveEnabled).toBe(false)
    expect(prepInspect.diagnosticCode).toBe('LIVE_DISABLED')
    expect(() => resolveAiProvider(preparedCfg)).toThrowError(CostGovernorError)

    // Placeholder API key rejected as unconfigured/invalid
    const placeholderInspect = classifySandboxProviderConfiguration(
      createTestEnv(d1.db, {
        AI_PROVIDER_MODE: 'gemini_free_synthetic',
        GEMINI_API_KEY: 'REPLACE_IN_FUTURE_SANDBOX_ONLY_DO_NOT_COMMIT',
        GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
      })
    )
    expect(placeholderInspect.valid).toBe(false)
    expect(placeholderInspect.diagnosticCode).toBe('PROVIDER_CONFIG_INVALID')

    // Conflicting/live env flags NEVER enable live mode
    const liveConflict = classifySandboxProviderConfiguration(
      createTestEnv(d1.db, {
        AI_PROVIDER_MODE: 'mock',
        GEMINI_LIVE_ENABLED: 'true',
      })
    )
    expect(liveConflict.valid).toBe(false)
    expect(liveConflict.liveEnabled).toBe(false)
    expect(liveConflict.diagnosticCode).toBe('LIVE_DISABLED')

    const liveModeCfg = createTestEnv(d1.db, {
      AI_PROVIDER_MODE: 'gemini_live_enabled',
      GEMINI_API_KEY: 'AIzaTestKeyNeverActivate1234',
      GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
    })
    expect(() => resolveAiProvider(liveModeCfg)).toThrowError(CostGovernorError)

    // /health accurately reports live disabled and pricing verification status
    const healthRes = await handler.fetch(new Request('http://localhost/health'), preparedCfg)
    expect(healthRes.status).toBe(200)
    const healthJson = (await healthRes.json()) as {
      geminiLiveEnabled: boolean
      geminiPrepared: boolean
      pricingVerificationStatus: string
      diagnosticCode: string
      paidApiLocked: boolean
    }
    expect(healthJson.geminiLiveEnabled).toBe(false)
    expect(healthJson.geminiPrepared).toBe(true)
    expect(healthJson.pricingVerificationStatus).toBe('pricing_unverified')
    expect(healthJson.diagnosticCode).toBe('LIVE_DISABLED')
    expect(healthJson.paidApiLocked).toBe(true)
  })

  it('Pricing & Cost Governor: marks Gemini pricing_unverified, enforces per-request VND ceiling & monthly job cap, and rejects billable preflight without verified pricing/FX', async () => {
    const preflightUnverified = preflightSandboxModelPricing({
      providerId: 'gemini_live_prepared',
      modelId: 'gemini-2.5-flash-lite',
      fxVndPerUsd: 25_000,
      estimatedInputTokens: 1000,
      maxOutputTokens: 500,
      isPaid: true,
      requireVerifiedPricing: true,
    })
    expect(preflightUnverified).toMatchObject({
      ok: false,
      code: 'PRICING_UNVERIFIED',
      pricingVerificationStatus: 'pricing_unverified',
    })

    // Per-request cost ceiling enforced (e.g. MAX_COST_PER_REQUEST_VND = 100 -> 200 VND reserve rejected)
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_ai613_cost',
      label: 'Cost Tester',
      nowMs: currentNowMs,
    })
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'seed-policy-1',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Seed budget policy',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    const tightEnv = createTestEnv(d1.db, {
      MAX_COST_PER_REQUEST_VND: '100',
      MAX_JOBS_PER_MONTH: '2',
    })

    await expect(
      reserveBudgetAtomic({
        db: d1.db,
        env: tightEnv,
        userId: 'usr_ai613_cost',
        jobId: 'job_over_per_req',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 100,
        estimatedReserveVnd: 150,
        providerIsPaid: false,
        nowMs: currentNowMs,
      })
    ).rejects.toMatchObject({ code: 'PER_REQUEST_COST_LIMIT_EXCEEDED' })

    // Add 2nd job row in usage_ledger for this month -> 3rd job hits MONTHLY_JOB_LIMIT_REACHED
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'seed-policy-2',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Second job hits 2/month',
        },
        nowMs: currentNowMs,
      }),
      tightEnv
    )

    const monthlyCapRes = await createOrRetrySyntheticJob({
      db: d1.db,
      env: tightEnv,
      userId: 'usr_ai613_cost',
      idempotencyKey: 'job-over-monthly-cap',
      jobType: 'study_drill',
      agentKey: 'study_agent',
      priority: 'P2',
      instruction: 'Should block at monthly job cap',
      nowMs: currentNowMs,
    })
    expect(monthlyCapRes.status).toBe('deferred')
    expect(monthlyCapRes.errorCode).toBe('MONTHLY_JOB_LIMIT_REACHED')
    expect(monthlyCapRes.diagnosticCode).toBe('COST_LIMIT_BLOCKED')
  })

  it('Secret Scrubbing & Synthetic Isolation: scrubs OAuth/API keys in job_queue errors and blocks real/Vault/Finance/Journal data BEFORE provider call', async () => {
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_ai613_iso',
      label: 'Isolation Tester',
      nowMs: currentNowMs,
    })

    const secretApiKey = 'AIzaSyTopSecretSandboxKey9988'
    const oauthToken = 'ya29.a0TopSecretOAuthBearerTokenXYZ'
    const secretEnv = createTestEnv(d1.db, { GEMINI_API_KEY: secretApiKey })

    // 1. Unexpected throw with secret + OAuth token in jobRunner -> job_queue.error_message MUST be redacted
    const throwingProvider = {
      providerId: 'mock' as const,
      isPaid: false,
      async generateStructuredPlan() {
        throw new Error(`HTTP 500 x-goog-api-key=${secretApiKey} Authorization: Bearer ${oauthToken}`)
      },
    }
    const errJob = await createOrRetrySyntheticJob({
      db: d1.db,
      env: secretEnv,
      userId: 'usr_ai613_iso',
      idempotencyKey: 'scrub-throw-job',
      jobType: 'study_drill',
      agentKey: 'study_agent',
      priority: 'P2',
      instruction: 'Trigger throw scrubbing check',
      providerOverride: throwingProvider,
      nowMs: currentNowMs,
    })
    expect(errJob.status).toBe('deferred')
    const row = await d1.db
      .prepare(`SELECT error_message FROM job_queue WHERE job_id = ?`)
      .bind(errJob.jobId)
      .first<{ error_message: string }>()
    expect(row?.error_message).not.toContain(secretApiKey)
    expect(row?.error_message).not.toContain(oauthToken)
    expect(row?.error_message).toContain('[REDACTED]')

    // 2. GeminiFreeSyntheticProvider & validateSyntheticOnlySandboxRequest reject non-synthetic & sensitive markers
    const isoBad = validateSyntheticOnlySandboxRequest({
      userId: 'u',
      jobId: 'j',
      agentKey: 'study_agent',
      modelId: 'gemini-2.5-flash-lite',
      maxOutputTokens: 300,
      syntheticContext: {
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: ['Check livingWallet'],
        studySubjects: [],
        tftFocusAreas: [],
        availableMinutesToday: null,
        sourceVersion: 1,
      },
      instruction: 'Use vaultKey from indexeddb',
    })
    expect(isoBad).toMatchObject({ ok: false, code: 'SANDBOX_ISOLATION_VIOLATION' })

    let fetchCount = 0
    const geminiSandbox = new GeminiFreeSyntheticProvider({
      apiKey: secretApiKey,
      modelId: 'gemini-2.5-flash-lite',
      fetcher: async () => {
        fetchCount += 1
        return new Response('{}', { status: 200 })
      },
    })
    const blockedRes = await geminiSandbox.generateStructuredPlan({
      userId: 'u',
      jobId: 'j',
      agentKey: 'study_agent',
      modelId: 'gemini-2.5-flash-lite',
      maxOutputTokens: 300,
      syntheticContext: {
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: [`Leak ${oauthToken}`],
        studySubjects: [],
        tftFocusAreas: [],
        availableMinutesToday: null,
        sourceVersion: 1,
      },
      instruction: 'Normal instruction',
    })
    expect(blockedRes.ok).toBe(false)
    expect(blockedRes.errorCode).toBe('SANDBOX_ISOLATION_VIOLATION')
    expect(fetchCount).toBe(0)

    // 3. Emergency Stop fail-closed across /v1/jobs/enqueue, jobRunner retry, orchestrator & cron scheduler!
    const stopEnv = createTestEnv(d1.db, { EMERGENCY_STOP: 'true' })
    const enqBlocked = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs/enqueue',
        body: {
          synthetic: true,
          idempotencyKey: 'blocked-by-stop-enqueue',
          jobType: 'study_drill',
          agentKey: 'study_agent',
          priority: 'P2',
          instruction: 'Cannot queue under emergency stop',
        },
        nowMs: currentNowMs,
      }),
      stopEnv
    )
    expect(enqBlocked.status).toBe(503)
    const enqBlockedJson = (await enqBlocked.json()) as { code: string }
    expect(enqBlockedJson.code).toBe('EMERGENCY_STOP_ACTIVE')

    // Indeterminate / malformed EMERGENCY_STOP fails CLOSED too!
    const ambiguousStopEnv = createTestEnv(d1.db, { EMERGENCY_STOP: 'corrupted_unknown' })
    const cronBlocked = await runCronDispatchTick({
      cron: CRON_ADAPTIVE_DISPATCH,
      scheduledTimeMs: currentNowMs,
      env: ambiguousStopEnv,
      nowMs: currentNowMs,
    })
    expect(cronBlocked.claimedJobs).toBe(0)
    expect(cronBlocked.enqueuedScheduledJobs).toBe(0)

    // Retry on deferred job is also blocked cleanly while emergency stop active
    const retryWhileStopped = await createOrRetrySyntheticJob({
      db: d1.db,
      env: stopEnv,
      userId: 'usr_ai613_iso',
      idempotencyKey: 'scrub-throw-job',
      jobType: 'study_drill',
      agentKey: 'study_agent',
      priority: 'P2',
      instruction: 'Trigger throw scrubbing check',
      nowMs: currentNowMs + 60_000,
    })
    expect(retryWhileStopped.status).toBe('deferred')
    expect(retryWhileStopped.errorCode).toBe('EMERGENCY_STOP_ACTIVE')
    expect(retryWhileStopped.retryCount).toBe(0)
    expect(retryWhileStopped.executionAttribution?.liveConnectivityTested).toBe(false)

    // Orchestrator execution blocks queued pre-stop job cleanly with EMERGENCY_STOP_ACTIVE
    const hPre = await computeInputHash({ k: 'pre-stop-orch' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_ai613_iso',
      idempotencyKey: 'pre-stop-orch-1',
      correlationId: 'corr_prestop',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P2',
      scope: 'goals',
      inputHash: hPre,
      inputPayload: { instruction: 'Pre-stop job' },
      nowMs: currentNowMs,
    })
    const claimed = (await claimNextDueJob({ db: d1.db, workerId: 'w_stop', nowMs: currentNowMs }))!
    const orchStop = await executeClaimedJob({
      db: d1.db,
      env: stopEnv,
      job: claimed,
      workerId: 'w_stop',
      nowMs: currentNowMs,
    })
    expect(orchStop.finalStatus).toBe('deferred')
    expect(orchStop.errorCode).toBe('EMERGENCY_STOP_ACTIVE')
    expect(orchStop.diagnosticCode).toBe('EMERGENCY_STOP_ACTIVE')
    expect(orchStop.providerCalled).toBe(false)
    expect(orchStop.executionAttribution?.liveConnectivityTested).toBe(false)
  })
})

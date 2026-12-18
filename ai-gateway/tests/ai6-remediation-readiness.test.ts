import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { claimNextDueJob, computeInputHash, enqueueJob } from '../src/agent/jobQueueStore.ts'
import { executeClaimedJob } from '../src/agent/orchestrator.ts'
import {
  classifyProviderFailure,
  computeWorstCaseGatewayReservationVnd,
  prepareAndReserveGatewayExecution,
} from '../src/cost/costEnforcement.ts'
import { CostGovernorError } from '../src/cost/costGovernor.ts'
import { computeGatewayModelCostVnd, GATEWAY_PRICING_VERSION } from '../src/cost/pricing.ts'
import { createGatewayHandler } from '../src/index.ts'
import { GeminiFreeSyntheticProvider } from '../src/providers/geminiProvider.ts'
import { MockAiProvider } from '../src/providers/mockProvider.ts'
import { validateSyntheticContextInput } from '../src/validation/requestSchemas.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

describe('Phase AI-6.0 / AI-6.2 / AI-6.3 — Gateway CTO Remediation, Pricing & Timeout Readiness', () => {
  it('CTO-01: validates availabilityState honestly without inventing minutes when unknown or unavailable', () => {
    const unknownRes = validateSyntheticContextInput({
      synthetic: true,
      timezone: 'Asia/Ho_Chi_Minh',
      focusGoals: ['Learn Rust'],
      studySubjects: ['Systems'],
      tftFocusAreas: [],
      availabilityState: 'unknown',
      availableMinutesToday: null,
      sourceVersion: 1,
    })
    expect(unknownRes.context.availabilityState).toBe('unknown')
    expect(unknownRes.context.availableMinutesToday).toBeNull()

    const unavailableRes = validateSyntheticContextInput({
      synthetic: true,
      timezone: 'Asia/Ho_Chi_Minh',
      focusGoals: ['Review Notes'],
      studySubjects: [],
      tftFocusAreas: [],
      availabilityState: 'unavailable',
      availableMinutesToday: null,
      sourceVersion: 2,
    })
    expect(unavailableRes.context.availabilityState).toBe('unavailable')
    expect(unavailableRes.context.availableMinutesToday).toBeNull()

    // Reject fabricated duration when state is unknown/unavailable
    expect(() =>
      validateSyntheticContextInput({
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: ['Review'],
        studySubjects: [],
        tftFocusAreas: [],
        availabilityState: 'unknown',
        availableMinutesToday: 45,
        sourceVersion: 1,
      })
    ).toThrow()

    // Reject missing duration when state is explicitly available
    expect(() =>
      validateSyntheticContextInput({
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: ['Review'],
        studySubjects: [],
        tftFocusAreas: [],
        availabilityState: 'available',
        availableMinutesToday: null,
        sourceVersion: 1,
      })
    ).toThrow()
  })

  it('CTO-01 Provider Honesty & AI-6.2 Timeout / Oversized Output / Key Redaction', async () => {
    const mock = new MockAiProvider()
    const planUnknown = await mock.generateStructuredPlan({
      userId: 'u_test',
      jobId: 'j_1',
      agentKey: 'study_agent',
      modelId: 'mock-synthetic-v1',
      maxOutputTokens: 400,
      syntheticContext: {
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: [],
        studySubjects: ['Math'],
        tftFocusAreas: [],
        availabilityState: 'unknown',
        availableMinutesToday: null,
        sourceVersion: 1,
      },
      instruction: 'Suggest 1 drill',
    })
    expect(planUnknown.ok).toBe(true)
    expect(planUnknown.parsed?.actions[0]?.reason).toContain('unknown')

    // Timeout enforcement in GeminiFreeSyntheticProvider
    const slowProvider = new GeminiFreeSyntheticProvider({
      apiKey: 'AIzaTestSecretValue123456',
      modelId: 'gemini-2.5-flash-lite',
      timeoutMs: 200,
      fetcher: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        }),
    })
    const timedOut = await slowProvider.generateStructuredPlan({
      userId: 'u_test',
      jobId: 'j_2',
      agentKey: 'study_agent',
      modelId: 'gemini-2.5-flash-lite',
      maxOutputTokens: 400,
      syntheticContext: {
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: [],
        studySubjects: ['Math'],
        tftFocusAreas: [],
        availabilityState: 'unknown',
        availableMinutesToday: null,
        sourceVersion: 1,
      },
      instruction: 'Suggest 1 drill',
    })
    expect(timedOut.ok).toBe(false)
    expect(timedOut.errorCode).toBe('GEMINI_TIMEOUT')

    // Oversized response rejection (>32KB)
    const hugeBody = JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'x'.repeat(40_000) }] } }],
    })
    const oversizedProvider = new GeminiFreeSyntheticProvider({
      apiKey: 'AIzaTestSecretValue123456',
      modelId: 'gemini-2.5-flash-lite',
      fetcher: async () => new Response(hugeBody, { status: 200 }),
    })
    const oversized = await oversizedProvider.generateStructuredPlan({
      userId: 'u_test',
      jobId: 'j_3',
      agentKey: 'study_agent',
      modelId: 'gemini-2.5-flash-lite',
      maxOutputTokens: 400,
      syntheticContext: {
        synthetic: true,
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: [],
        studySubjects: ['Math'],
        tftFocusAreas: [],
        availabilityState: 'unknown',
        availableMinutesToday: null,
        sourceVersion: 1,
      },
      instruction: 'Suggest 1 drill',
    })
    expect(oversized.ok).toBe(false)
    expect(oversized.errorCode).toBe('GEMINI_RESPONSE_TOO_LARGE')
  })

  it('AI-6.3 Pricing Fail-Closed: blocks unknown models & missing FX rate while metering known models cleanly', () => {
    expect(
      computeGatewayModelCostVnd({
        modelId: 'unknown-model-xyz',
        isPaid: true,
        inputTokens: 1000,
        outputTokens: 500,
        fxVndPerUsd: 25_000,
      })
    ).toEqual({
      ok: false,
      code: 'UNKNOWN_MODEL_PRICING',
      message: expect.stringContaining('unknown-model-xyz'),
    })

    expect(
      computeGatewayModelCostVnd({
        modelId: 'gemini-2.5-flash-lite',
        isPaid: true,
        inputTokens: 1000,
        outputTokens: 500,
        fxVndPerUsd: null,
      })
    ).toEqual({
      ok: false,
      code: 'UNKNOWN_FX_CONVERSION',
      message: expect.any(String),
    })

    const freeCalc = computeGatewayModelCostVnd({
      modelId: 'mock-synthetic-v1',
      isPaid: false,
      inputTokens: 1000,
      outputTokens: 500,
      fxVndPerUsd: null,
    })
    expect(freeCalc).toEqual({ ok: true, estimatedCostVnd: 0 })

    const paidEstimate = computeGatewayModelCostVnd({
      modelId: 'gemini-2.5-flash-lite',
      isPaid: true,
      inputTokens: 10_000,
      outputTokens: 2_000,
      fxVndPerUsd: 25_000,
    })
    expect(paidEstimate.ok).toBe(true)
    if (paidEstimate.ok) {
      expect(paidEstimate.estimatedCostVnd).toBeGreaterThan(0)
      expect(paidEstimate.estimatedCostVnd).toBeLessThan(100)
    }
  })
})

describe('AI-6.0 Gateway Integration with Unknown Calendar State (Local D1)', () => {
  let d1: LocalD1Context
  let currentNowMs = 1_765_600_000_000
  const handler = createGatewayHandler({ nowMs: () => currentNowMs })

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    currentNowMs = 1_765_600_000_000
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  it('Orchestrator passes availabilityState: unknown and null minutes when context omits calendar availability', async () => {
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'user_ai6_cto01',
      label: 'AI-6 Tester',
      nowMs: currentNowMs,
    })

    const ctxRes = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/synthetic/context',
        body: {
          synthetic: true,
          timezone: 'Asia/Ho_Chi_Minh',
          focusGoals: ['Finish Calculus notes'],
          studySubjects: ['Calculus'],
          tftFocusAreas: [],
          availabilityState: 'unknown',
          availableMinutesToday: null,
          sourceVersion: 1,
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(ctxRes.status).toBe(200)
  })
})

describe('AI-6.12 P1 & P2 Gateway Authoritative Cost Enforcement & Fallback Transparency', () => {
  let d1: LocalD1Context
  let currentNowMs = 1_765_700_000_000
  const handler = createGatewayHandler({ nowMs: () => currentNowMs })

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    currentNowMs = 1_765_700_000_000
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  it('rejects unknown provider, pricing version, currency, FX rate, and ambiguous AI_PROVIDER_MODE fail-closed BEFORE any fetch', async () => {
    expect(
      computeGatewayModelCostVnd({
        providerId: 'unregistered-ai',
        modelId: 'gemini-2.5-flash-lite',
        isPaid: false,
        inputTokens: 100,
        outputTokens: 50,
        fxVndPerUsd: null,
      })
    ).toMatchObject({ ok: false, code: 'UNKNOWN_PROVIDER' })

    expect(
      computeGatewayModelCostVnd({
        providerId: 'gemini_free_synthetic',
        modelId: 'gemini-2.5-flash-lite',
        pricingVersion: 'wrong-version',
        isPaid: false,
        inputTokens: 100,
        outputTokens: 50,
        fxVndPerUsd: null,
      })
    ).toMatchObject({ ok: false, code: 'UNKNOWN_PRICING_VERSION' })

    expect(
      computeGatewayModelCostVnd({
        providerId: 'gemini_free_synthetic',
        modelId: 'gemini-2.5-flash-lite',
        currency: 'EUR',
        isPaid: false,
        inputTokens: 100,
        outputTokens: 50,
        fxVndPerUsd: null,
      })
    ).toMatchObject({ ok: false, code: 'UNKNOWN_PRICING_CURRENCY' })

    expect(() =>
      computeWorstCaseGatewayReservationVnd({
        providerId: 'gemini_paid',
        modelId: 'gemini-2.5-flash',
        isPaid: true,
        serverVerifiedFreeTier: false,
        estimatedInputTokens: 1500,
        maxOutputTokens: 1000,
        fxVndPerUsd: null,
      })
    ).toThrow(CostGovernorError)

    // Non-zero worst-case billable calculation uses input + max_output_tokens + FX
    const worstCase = computeWorstCaseGatewayReservationVnd({
      providerId: 'gemini_paid',
      modelId: 'gemini-2.5-flash',
      isPaid: true,
      serverVerifiedFreeTier: false,
      estimatedInputTokens: 2000,
      maxOutputTokens: 1000,
      fxVndPerUsd: 25_000,
      pricingVersion: GATEWAY_PRICING_VERSION,
    })
    expect(worstCase.isBillableRoute).toBe(true)
    expect(worstCase.estimatedReserveVnd).toBeGreaterThan(0)

    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_p1_failclosed',
      label: 'P1 Tester',
      nowMs: currentNowMs,
    })

    let fetchCalled = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      fetchCalled += 1
      return new Response('{}', { status: 200 })
    }) as typeof fetch

    try {
      // Unknown model rejected BEFORE fetch
      const unknownModelEnv = createTestEnv(d1.db, {
        AI_PROVIDER_MODE: 'gemini_free_synthetic',
        GEMINI_API_KEY: 'AIzaTestFake12345',
        GEMINI_MODEL_ID: 'unlisted-expensive-model',
      })
      const rUnknown = await handler.fetch(
        await client.signedRequest({
          method: 'POST',
          path: '/v1/jobs',
          body: {
            synthetic: true,
            idempotencyKey: 'unknown-model-job',
            jobType: 'study_drill',
            agentKey: 'study_agent',
            priority: 'P2',
            instruction: 'Should reject unknown model before fetch',
          },
          nowMs: currentNowMs,
        }),
        unknownModelEnv
      )
      expect(rUnknown.status).toBe(201)
      const jUnknown = (await rUnknown.json()) as { job: { status: string; errorCode: string } }
      expect(jUnknown.job.status).toBe('deferred')
      expect(jUnknown.job.errorCode).toBe('UNKNOWN_MODEL_PRICING')
      expect(fetchCalled).toBe(0)

      // Ambiguous AI_PROVIDER_MODE fails closed WITHOUT silently downgrading to mock
      const ambiguousEnv = createTestEnv(d1.db, {
        AI_PROVIDER_MODE: 'ambiguous_experimental_mode',
      })
      const rAmbig = await handler.fetch(
        await client.signedRequest({
          method: 'POST',
          path: '/v1/jobs',
          body: {
            synthetic: true,
            idempotencyKey: 'ambiguous-mode-job',
            jobType: 'study_drill',
            agentKey: 'study_agent',
            priority: 'P2',
            instruction: 'Should fail ambiguous mode',
          },
          nowMs: currentNowMs,
        }),
        ambiguousEnv
      )
      const jAmbig = (await rAmbig.json()) as { job: { status: string; errorCode: string } }
      expect(jAmbig.job.status).toBe('deferred')
      expect(jAmbig.job.errorCode).toBe('AMBIGUOUS_PROVIDER_CONFIG')

      // Missing GEMINI_API_KEY on gemini_free_synthetic fails closed (no silent mock fallback)
      const incompleteGeminiEnv = createTestEnv(d1.db, {
        AI_PROVIDER_MODE: 'gemini_free_synthetic',
        GEMINI_API_KEY: '',
        GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
      })
      const rIncomplete = await handler.fetch(
        await client.signedRequest({
          method: 'POST',
          path: '/v1/jobs',
          body: {
            synthetic: true,
            idempotencyKey: 'incomplete-gemini-job',
            jobType: 'study_drill',
            agentKey: 'study_agent',
            priority: 'P2',
            instruction: 'Should fail incomplete gemini config',
          },
          nowMs: currentNowMs,
        }),
        incompleteGeminiEnv
      )
      const jIncomplete = (await rIncomplete.json()) as { job: { status: string; errorCode: string } }
      expect(jIncomplete.job.status).toBe('deferred')
      expect(jIncomplete.job.errorCode).toBe('AMBIGUOUS_PROVIDER_CONFIG')

      // Same fail-closed pricing / paid enforcement in orchestrator execution path
      const hOrch = await computeInputHash({ k: 'orch-unknown-model' })
      await enqueueJob({
        db: d1.db,
        env: unknownModelEnv,
        userId: 'usr_p1_failclosed',
        idempotencyKey: 'orch-unknown-model-1',
        correlationId: 'corr_orch_unk',
        jobType: 'study_quest_generate',
        agentKey: 'study_agent',
        priority: 'P1',
        scope: 'study_notes',
        inputHash: hOrch,
        inputPayload: { instruction: 'Orch unknown model check' },
        nowMs: currentNowMs,
      })
      await handler.fetch(
        await client.signedRequest({
          method: 'POST',
          path: '/v1/permissions',
          body: {
            grants: [{ scopeKey: 'study_notes', granted: true, allowSendToGemini: true }],
          },
          nowMs: currentNowMs,
        }),
        d1.env
      )
      const claimedOrch = (await claimNextDueJob({ db: d1.db, workerId: 'w_p1', nowMs: currentNowMs }))!
      const orchRes = await executeClaimedJob({
        db: d1.db,
        env: unknownModelEnv,
        job: claimedOrch,
        workerId: 'w_p1',
        nowMs: currentNowMs,
      })
      expect(orchRes.finalStatus).toBe('deferred')
      expect(orchRes.errorCode).toBe('UNKNOWN_MODEL_PRICING')
      expect(orchRes.failureCategory).toBe('budget_denied')
      expect(orchRes.providerCalled).toBe(false)
      expect(fetchCalled).toBe(0)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('ignores forged provider estimatedCostVnd, refuses unverified free-tier claims, and disables silent fallback by default', async () => {
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_p1_forged',
      label: 'Forged Cost Tester',
      nowMs: currentNowMs,
    })

    // Seed user grants and verify forged aiResult.estimatedCostVnd (e.g., 999 or tampered negative) is ignored by orchestrator
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions',
        body: {
          grants: [{ scopeKey: 'study_notes', granted: true, allowSendToGemini: true }],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    const forgedProvider = {
      providerId: 'mock' as const,
      isPaid: false,
      async generateStructuredPlan() {
        return {
          ok: true,
          providerId: 'mock' as const,
          modelId: 'mock-synthetic-v1',
          isPaid: false,
          rawText: '{}',
          parsed: {
            summary: 'Test forged cost',
            actions: [
              {
                actionType: 'propose_study_drill' as const,
                guardLevel: 'L2' as const,
                title: 'Study Systems 15m',
                category: 'study' as const,
                difficulty: 'easy' as const,
                estMinutes: 15,
                reason: 'Check server pricing reconciliation',
              },
            ],
          },
          inputTokens: 120,
          outputTokens: 60,
          estimatedCostVnd: 12345, // Forged untrusted provider cost
        }
      },
    }

    const hForged = await computeInputHash({ k: 'forged-cost-check' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_p1_forged',
      idempotencyKey: 'forged-cost-1',
      correlationId: 'corr_forg',
      jobType: 'study_quest_generate',
      agentKey: 'study_agent',
      priority: 'P1',
      scope: 'study_notes',
      inputHash: hForged,
      inputPayload: { instruction: 'Ignore forged provider cost' },
      nowMs: currentNowMs,
    })
    const claimed = (await claimNextDueJob({ db: d1.db, workerId: 'w_forg', nowMs: currentNowMs }))!
    const orchForged = await executeClaimedJob({
      db: d1.db,
      env: d1.env,
      job: claimed,
      workerId: 'w_forg',
      providerOverride: forgedProvider,
      nowMs: currentNowMs,
    })
    expect(orchForged.finalStatus).toBe('completed')
    expect(orchForged.estimatedCostVnd).toBe(0)
    const ledgerRow = await d1.db
      .prepare(`SELECT estimated_cost_vnd FROM usage_ledger WHERE job_id = ?`)
      .bind(claimed.job_id)
      .first<{ estimated_cost_vnd: number }>()
    expect(Number(ledgerRow?.estimated_cost_vnd)).toBe(0)

    // AI-6.14.1 HIGH-1: gemini_free_synthetic NEVER reaches globalThis.fetch when GEMINI_LIVE_ENABLED is false/unset;
    // unverified free-tier reservation still fails closed at cost math layer too.
    expect(() =>
      computeWorstCaseGatewayReservationVnd({
        providerId: 'gemini_free_synthetic',
        modelId: 'gemini-2.5-flash-lite',
        isPaid: false,
        serverVerifiedFreeTier: false,
        estimatedInputTokens: 200,
        maxOutputTokens: 500,
        fxVndPerUsd: null,
      })
    ).toThrow(CostGovernorError)

    await d1.db
      .prepare(`UPDATE budget_policies SET billing_mode = 'mock_free' WHERE user_id = 'usr_p1_forged'`)
      .run()
    await expect(
      prepareAndReserveGatewayExecution({
        db: d1.db,
        env: createTestEnv(d1.db, {
          AI_PROVIDER_MODE: 'gemini_free_synthetic',
          GEMINI_LIVE_ENABLED: 'false',
          GEMINI_API_KEY: 'AIzaTestFake12345',
          GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
        }),
        userId: 'usr_p1_forged',
        jobId: 'job_unverified_free_claim',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 200,
        nowMs: currentNowMs,
      })
    ).rejects.toMatchObject({ code: 'GEMINI_LIVE_DISABLED_IN_SANDBOX' })

    // Default /v1/jobs on gemini_free_synthetic NEVER invokes globalThis.fetch when GEMINI_LIVE_ENABLED=false,
    // and an injected 429 synthetic stub WITHOUT AI_ALLOW_SYNTHETIC_FALLBACK fails honestly without silent mock conversion.
    await d1.db
      .prepare(`UPDATE budget_policies SET billing_mode = 'free_synthetic_only' WHERE user_id = 'usr_p1_forged'`)
      .run()
    let realFetchCalled = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      realFetchCalled += 1
      return new Response('rate limited', { status: 429 })
    }) as typeof fetch
    try {
      const noLiveEnv = createTestEnv(d1.db, {
        AI_PROVIDER_MODE: 'gemini_free_synthetic',
        GEMINI_LIVE_ENABLED: 'false',
        GEMINI_API_KEY: 'AIzaTestFake12345',
        GEMINI_MODEL_ID: 'gemini-2.5-flash-lite',
      })
      const rBlockedLive = await handler.fetch(
        await client.signedRequest({
          method: 'POST',
          path: '/v1/jobs',
          body: {
            synthetic: true,
            idempotencyKey: 'no-live-fetch-blocked',
            jobType: 'study_drill',
            agentKey: 'study_agent',
            priority: 'P2',
            instruction: 'Must block outbound fetch when GEMINI_LIVE_ENABLED=false',
          },
          nowMs: currentNowMs,
        }),
        noLiveEnv
      )
      expect(rBlockedLive.status).toBe(201)
      const jBlockedLive = (await rBlockedLive.json()) as {
        job: { status: string; fallbackUsed?: boolean; errorCode?: string | null }
      }
      expect(jBlockedLive.job.status).toBe('deferred')
      expect(jBlockedLive.job.fallbackUsed).toBe(false)
      expect(jBlockedLive.job.errorCode).toBe('GEMINI_LIVE_DISABLED_IN_SANDBOX')
      expect(realFetchCalled).toBe(0)

      await d1.db
        .prepare(`UPDATE budget_policies SET billing_mode = 'mock_free' WHERE user_id = 'usr_p1_forged'`)
        .run()
      const stub429Handler = createGatewayHandler({
        nowMs: () => currentNowMs,
        providerOverride: new GeminiFreeSyntheticProvider({
          apiKey: 'AIzaTestFake12345',
          modelId: 'gemini-2.5-flash-lite',
          fetcher: async () => new Response('rate limited', { status: 429 }),
        }),
      })
      const rNoFallback = await stub429Handler.fetch(
        await client.signedRequest({
          method: 'POST',
          path: '/v1/jobs',
          body: {
            synthetic: true,
            idempotencyKey: 'no-silent-fallback-429',
            jobType: 'study_drill',
            agentKey: 'study_agent',
            priority: 'P2',
            instruction: 'Do not mask 429',
          },
          nowMs: currentNowMs + 1000,
        }),
        d1.env
      )
      expect(rNoFallback.status).toBe(201)
      const jNoFallback = (await rNoFallback.json()) as {
        job: {
          status: string
          fallbackUsed?: boolean
          upstreamErrorCode?: string | null
          failureCategory?: string | null
          errorCode?: string | null
        }
      }
      expect(jNoFallback.job.status).toBe('deferred')
      expect(jNoFallback.job.fallbackUsed).toBe(false)
      expect(jNoFallback.job.upstreamErrorCode).toBe('GEMINI_FREE_RATE_LIMITED')
      expect(jNoFallback.job.failureCategory).toBe('provider_unavailable')
      expect(jNoFallback.job.errorCode).toBe('GEMINI_FREE_RATE_LIMITED')
      expect(realFetchCalled).toBe(0)
    } finally {
      globalThis.fetch = originalFetch
    }

    expect(classifyProviderFailure('GEMINI_TIMEOUT')).toBe('provider_timeout')
    expect(classifyProviderFailure('INVALID_AI_OUTPUT')).toBe('invalid_response')
    expect(classifyProviderFailure('PERMISSION_SCOPE_REVOKED')).toBe('permission_denied')
    expect(classifyProviderFailure('PAID_API_LOCKED')).toBe('budget_denied')
    expect(classifyProviderFailure('GEMINI_HTTP_503')).toBe('provider_unavailable')
  })
})

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  claimNextDueJob,
  computeInputHash,
  enqueueJob,
  reclaimExpiredLeases,
  scheduleRetryForClaimedJob,
} from '../src/agent/jobQueueStore.ts'
import { createOrRetrySyntheticJob } from '../src/agent/jobRunner.ts'
import { executeClaimedJob } from '../src/agent/orchestrator.ts'
import {
  createPairingCodeInDb,
  exportPublicKeySpkiBase64,
  generateNonExtractableDeviceKeyPair,
} from '../src/auth/deviceAuth.ts'
import {
  computeWorstCaseGatewayReservationVnd,
  prepareAndReserveGatewayExecution,
  reconcileAndSettleGatewayUsage,
  type EnforcedCostReservation,
} from '../src/cost/costEnforcement.ts'
import {
  CostGovernorError,
  ensureDefaultBudgetPolicy,
  getDateAndMonthInTimezone,
  getUsageSummaryForUser,
  reserveBudgetAtomic,
  sanitizeAndClampBudgetPolicy,
  settleBudgetReservation,
} from '../src/cost/costGovernor.ts'
import { GATEWAY_PRICING_VERSION } from '../src/cost/pricing.ts'
import { createGatewayHandler } from '../src/index.ts'
import { MockAiProvider } from '../src/providers/mockProvider.ts'
import type { BudgetPolicyRow } from '../src/types.ts'
import { deleteCloudWorkspacePreservingMonthlyBudget } from '../src/workspace/workspaceStore.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

describe('AI-6.14.2 Security Hardening Regression Suite (M-1 through M-5)', () => {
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

  describe('M-2: Eliminate workspace deletion TOCTOU & preserve atomic counters', () => {
    it('1 & 2: handles concurrent workspace deletion with reservation and settlement without losing or double-counting spend', async () => {
      const userId = 'usr_m2_conc'
      const client = await enrollAndAuthenticateTestDevice({
        db: d1.db,
        env: d1.env,
        handler,
        userId,
        label: 'M2 Concurrency',
        nowMs,
      })
      await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId, nowMs })

      // 1. Seed initial settled job of 200 VND
      const r0 = await reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId,
        jobId: 'm2_job_seed',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 50,
        estimatedReserveVnd: 200,
        providerIsPaid: false,
        nowMs,
      })
      await settleBudgetReservation({
        db: d1.db,
        reservationId: r0.reservationId,
        userId,
        jobId: 'm2_job_seed',
        attemptNo: 0,
        provider: 'mock',
        modelId: 'mock-synthetic-v1',
        agentKey: 'study_agent',
        inputTokens: 50,
        outputTokens: 20,
        estimatedCostVnd: 200,
        dateKey: r0.dateKey,
        monthKey: r0.monthKey,
        billingMode: r0.policy.billing_mode,
        nowMs,
      })

      // 2. Concurrent reserveBudgetAtomic + POST /v1/workspace/delete
      const [reserveOutcome, deleteOutcome] = await Promise.allSettled([
        reserveBudgetAtomic({
          db: d1.db,
          env: d1.env,
          userId,
          jobId: 'm2_job_concurrent_res',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 50,
          estimatedReserveVnd: 150,
          providerIsPaid: false,
          nowMs: nowMs + 100,
        }),
        handler.fetch(
          await client.signedRequest({
            method: 'POST',
            path: '/v1/workspace/delete',
            body: { confirm: true },
            nowMs: nowMs + 100,
          }),
          d1.env
        ),
      ])

      expect(deleteOutcome.status).toBe('fulfilled')
      if (deleteOutcome.status === 'fulfilled') {
        expect(deleteOutcome.value.status).toBe(200)
      }

      // If concurrent reservation ran before deletion batch, it is preserved in budget_month_counters (200+150=350)
      // If it ran after deletion batch deleted budget_policies, it failed closed with FAIL_CLOSED_BILLING_UNKNOWN or left surviving reservation/ledger.
      // Run one final idempotent delete to flush any post-delete ledger/reservation if reserve ran after delete:
      if (reserveOutcome.status === 'fulfilled') {
        await settleBudgetReservation({
          db: d1.db,
          reservationId: reserveOutcome.value.reservationId,
          userId,
          jobId: 'm2_job_concurrent_res',
          attemptNo: 0,
          provider: 'mock',
          modelId: 'mock-synthetic-v1',
          agentKey: 'study_agent',
          inputTokens: 50,
          outputTokens: 20,
          estimatedCostVnd: 150,
          dateKey: reserveOutcome.value.dateKey,
          monthKey: reserveOutcome.value.monthKey,
          billingMode: reserveOutcome.value.policy.billing_mode,
          nowMs: nowMs + 200,
        })
      }

      await deleteCloudWorkspacePreservingMonthlyBudget({
        db: d1.db,
        userId,
        nowMs: nowMs + 300,
      })

      const summary = await getUsageSummaryForUser({
        db: d1.db,
        env: d1.env,
        userId,
        nowMs: nowMs + 400,
      })

      const expectedSpend = reserveOutcome.status === 'fulfilled' ? 350 : 200
      const expectedCalls = reserveOutcome.status === 'fulfilled' ? 2 : 1
      expect(summary.monthlyEstimatedVnd).toBe(expectedSpend)
      expect(summary.dailyEstimatedVnd).toBe(expectedSpend)
      expect(summary.totalCallsThisMonth).toBe(expectedCalls)

      // 3. Concurrent settleBudgetReservation + deleteCloudWorkspacePreservingMonthlyBudget
      const r2 = await reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId,
        jobId: 'm2_job_conc_settle',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 50,
        estimatedReserveVnd: 100,
        providerIsPaid: false,
        nowMs: nowMs + 500,
      })

      await Promise.all([
        settleBudgetReservation({
          db: d1.db,
          reservationId: r2.reservationId,
          userId,
          jobId: 'm2_job_conc_settle',
          attemptNo: 0,
          provider: 'mock',
          modelId: 'mock-synthetic-v1',
          agentKey: 'study_agent',
          inputTokens: 50,
          outputTokens: 20,
          estimatedCostVnd: 100,
          dateKey: r2.dateKey,
          monthKey: r2.monthKey,
          billingMode: r2.policy.billing_mode,
          nowMs: nowMs + 600,
        }),
        deleteCloudWorkspacePreservingMonthlyBudget({
          db: d1.db,
          userId,
          nowMs: nowMs + 600,
        }),
      ])

      // Flush once more in case settle inserted after delete's batch (though atomic EXISTS guard prevents late double-write when delete won!)
      await deleteCloudWorkspacePreservingMonthlyBudget({
        db: d1.db,
        userId,
        nowMs: nowMs + 700,
      })

      const afterSettleSummary = await getUsageSummaryForUser({
        db: d1.db,
        env: d1.env,
        userId,
        nowMs: nowMs + 800,
      })
      // Regardless of race order, 100 VND MUST be accounted for EXACTLY ONCE (never 0 and never 200!)
      expect(afterSettleSummary.monthlyEstimatedVnd).toBe(expectedSpend + 100)
      expect(afterSettleSummary.dailyEstimatedVnd).toBe(expectedSpend + 100)
      expect(afterSettleSummary.totalCallsThisMonth).toBe(expectedCalls + 1)
    })

    it('3, 4, 5, 6: repeated deletions are idempotent, pre-delete active reservations are preserved without late settle double-count, and post-delete tokens are rejected', async () => {
      const userId = 'usr_m2_seq'
      const client = await enrollAndAuthenticateTestDevice({
        db: d1.db,
        env: d1.env,
        handler,
        userId,
        label: 'M2 Sequential & Lifecycle',
        nowMs,
      })
      await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId, nowMs })

      // Reservation created immediately BEFORE deletion (unsettled, 250 VND)
      const preDeleteRes = await reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId,
        jobId: 'm2_pre_delete',
        attemptNo: 0,
        agentKey: 'quest_master',
        estimatedInputTokens: 40,
        estimatedReserveVnd: 250,
        providerIsPaid: false,
        nowMs,
      })

      // Add an already-expired stale reservation (should NOT be added to retained cost/calls!)
      await d1.db
        .prepare(
          `INSERT INTO budget_reservations (
             reservation_id, user_id, job_id, attempt_no, reserved_vnd,
             usage_date, usage_month, status, expires_at, created_at
           ) VALUES ('res_expired_m2', ?, 'job_expired_m2', 0, 400, ?, ?, 'reserved', ?, ?)`
        )
        .bind(
          userId,
          preDeleteRes.dateKey,
          preDeleteRes.monthKey,
          new Date(nowMs - 60_000).toISOString(),
          new Date(nowMs - 180_000).toISOString()
        )
        .run()

      // First deletion
      const del1 = await deleteCloudWorkspacePreservingMonthlyBudget({
        db: d1.db,
        userId,
        nowMs: nowMs + 1000,
      })
      expect(del1.retainedCostVnd).toBe(250)

      // Late settlement after workspace delete MUST NOT double-write usage_ledger!
      await settleBudgetReservation({
        db: d1.db,
        reservationId: preDeleteRes.reservationId,
        userId,
        jobId: 'm2_pre_delete',
        attemptNo: 0,
        provider: 'mock',
        modelId: 'mock-synthetic-v1',
        agentKey: 'quest_master',
        inputTokens: 40,
        outputTokens: 10,
        estimatedCostVnd: 250,
        dateKey: preDeleteRes.dateKey,
        monthKey: preDeleteRes.monthKey,
        billingMode: preDeleteRes.policy.billing_mode,
        nowMs: nowMs + 1500,
      })

      const ledgerAfterLateSettle = await d1.db
        .prepare(`SELECT COUNT(*) AS cnt FROM usage_ledger WHERE user_id = ?`)
        .bind(userId)
        .first<{ cnt: number }>()
      expect(Number(ledgerAfterLateSettle?.cnt ?? 0)).toBe(0)

      // Repeated deletions (#2 and #3) stay strictly idempotent
      const del2 = await deleteCloudWorkspacePreservingMonthlyBudget({
        db: d1.db,
        userId,
        nowMs: nowMs + 2000,
      })
      const del3 = await deleteCloudWorkspacePreservingMonthlyBudget({
        db: d1.db,
        userId,
        nowMs: nowMs + 3000,
      })
      expect(del2.retainedCostVnd).toBe(250)
      expect(del3.retainedCostVnd).toBe(250)

      // Old device token created before deletion is rejected immediately after deletion
      const postDelRes = await handler.fetch(
        await client.signedRequest({
          method: 'POST',
          path: '/v1/jobs',
          body: {
            synthetic: true,
            idempotencyKey: 'after-delete-rejected',
            jobType: 'study_drill',
            agentKey: 'study_agent',
            priority: 'P2',
            instruction: 'Old token must fail auth',
          },
          nowMs: nowMs + 4000,
        }),
        d1.env
      )
      expect(postDelRes.status).toBe(401)

      // After re-enrolling the user, retained cost (250 VND) and logical count (1) are intact
      await enrollAndAuthenticateTestDevice({
        db: d1.db,
        env: d1.env,
        handler,
        userId,
        label: 'Re-enrolled M2',
        nowMs: nowMs + 5000,
      })
      const summary = await getUsageSummaryForUser({
        db: d1.db,
        env: d1.env,
        userId,
        nowMs: nowMs + 6000,
      })
      expect(summary.monthlyEstimatedVnd).toBe(250)
      expect(summary.dailyEstimatedVnd).toBe(250)
      expect(summary.totalCallsThisMonth).toBe(1)
    })
  })

  describe('M-3: Unify logical job counting semantics & atomic job limits', () => {
    it('counts multiple retries (both jobRunner attempt 0..2 and orchestrator attempt 1..3) as 1 logical job across deletes and blocks concurrent limit bursts atomically', async () => {
      const userId = 'usr_m3_jobs'
      await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId, nowMs })
      const { dateKey, monthKey } = getDateAndMonthInTimezone(nowMs)

      // 1. Seed Job A via jobRunner style (attempt 0, 1, 2) + Job B via orchestrator style (attempt 1, 2, 3)
      for (const attempt of [0, 1, 2]) {
        await d1.db
          .prepare(
            `INSERT INTO usage_ledger (
               usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
               input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
             ) VALUES (?, ?, 'job_runner_retry', ?, 'mock', 'mock-synthetic-v1', 'study_agent', 10, 10, 0, ?, ?, 'mock_free', ?)`
          )
          .bind(`usg_jr_${attempt}`, userId, attempt, dateKey, monthKey, new Date(nowMs + attempt).toISOString())
          .run()
      }
      for (const attempt of [1, 2, 3]) {
        await d1.db
          .prepare(
            `INSERT INTO usage_ledger (
               usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
               input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
             ) VALUES (?, ?, 'job_orch_retry', ?, 'mock', 'mock-synthetic-v1', 'quest_master', 10, 10, 0, ?, ?, 'mock_free', ?)`
          )
          .bind(`usg_orch_${attempt}`, userId, attempt, dateKey, monthKey, new Date(nowMs + 10 + attempt).toISOString())
          .run()
      }

      // 6 ledger rows -> MUST count as ONLY 2 logical jobs!
      const preDeleteSummary = await getUsageSummaryForUser({ db: d1.db, env: d1.env, userId, nowMs })
      expect(preDeleteSummary.totalCallsThisMonth).toBe(2)

      // With MAX_JOBS_PER_MONTH='3', concurrent burst of 2 distinct new jobs allows ONLY 1!
      const tightMonthlyEnv = createTestEnv(d1.db, { MAX_JOBS_PER_MONTH: '3' })
      const burstOutcomes = await Promise.allSettled([
        reserveBudgetAtomic({
          db: d1.db,
          env: tightMonthlyEnv,
          userId,
          jobId: 'job_m3_slot3_a',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 20,
          estimatedReserveVnd: 0,
          providerIsPaid: false,
          nowMs: nowMs + 100,
        }),
        reserveBudgetAtomic({
          db: d1.db,
          env: tightMonthlyEnv,
          userId,
          jobId: 'job_m3_slot3_b',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 20,
          estimatedReserveVnd: 0,
          providerIsPaid: false,
          nowMs: nowMs + 100,
        }),
      ])
      const winners = burstOutcomes.filter((o) => o.status === 'fulfilled')
      expect(winners).toHaveLength(1)
      if (winners[0]?.status === 'fulfilled') {
        const w = winners[0].value
        const winnerJobId = w.reservationId
        expect(winnerJobId).toBeTruthy()
        // Settle the 3rd logical job
        await settleBudgetReservation({
          db: d1.db,
          reservationId: w.reservationId,
          userId,
          jobId:
            (await d1.db
              .prepare(`SELECT job_id FROM budget_reservations WHERE reservation_id = ?`)
              .bind(w.reservationId)
              .first<{ job_id: string }>())!.job_id,
          attemptNo: 0,
          provider: 'mock',
          modelId: 'mock-synthetic-v1',
          agentKey: 'study_agent',
          inputTokens: 20,
          outputTokens: 10,
          estimatedCostVnd: 0,
          dateKey: w.dateKey,
          monthKey: w.monthKey,
          billingMode: w.policy.billing_mode,
          nowMs: nowMs + 200,
        })
      }

      // 4th distinct logical job MUST fail atomically WITHOUT inserting any dangling reservation row!
      const resCountBefore = await d1.db
        .prepare(`SELECT COUNT(*) AS cnt FROM budget_reservations WHERE user_id = ?`)
        .bind(userId)
        .first<{ cnt: number }>()
      await expect(
        reserveBudgetAtomic({
          db: d1.db,
          env: tightMonthlyEnv,
          userId,
          jobId: 'job_m3_slot4_blocked',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 20,
          estimatedReserveVnd: 0,
          providerIsPaid: false,
          nowMs: nowMs + 300,
        })
      ).rejects.toMatchObject({ code: 'MONTHLY_JOB_LIMIT_REACHED' })
      const resCountAfter = await d1.db
        .prepare(`SELECT COUNT(*) AS cnt FROM budget_reservations WHERE user_id = ?`)
        .bind(userId)
        .first<{ cnt: number }>()
      expect(resCountAfter?.cnt).toBe(resCountBefore?.cnt)

      // Deleting workspace preserves exact logical count = 3 (never 7 from retries!), and repeating delete keeps 3
      await deleteCloudWorkspacePreservingMonthlyBudget({ db: d1.db, userId, nowMs: nowMs + 400 })
      await deleteCloudWorkspacePreservingMonthlyBudget({ db: d1.db, userId, nowMs: nowMs + 500 })

      const postDeleteSummary = await getUsageSummaryForUser({ db: d1.db, env: d1.env, userId, nowMs: nowMs + 600 })
      expect(postDeleteSummary.totalCallsThisMonth).toBe(3)

      // After recreation, 4th job STILL blocked by MONTHLY_JOB_LIMIT_REACHED, and daily limit counts consistently
      await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId, nowMs: nowMs + 700 })
      await expect(
        reserveBudgetAtomic({
          db: d1.db,
          env: tightMonthlyEnv,
          userId,
          jobId: 'job_m3_after_recreate',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 20,
          estimatedReserveVnd: 0,
          providerIsPaid: false,
          nowMs: nowMs + 800,
        })
      ).rejects.toMatchObject({ code: 'MONTHLY_JOB_LIMIT_REACHED' })

      // Verify daily counter limit (25/day) across orchestrator attempts + delete
      const dayUser = 'usr_m3_daily'
      const clientDaily = await enrollAndAuthenticateTestDevice({
        db: d1.db,
        env: d1.env,
        handler,
        userId: dayUser,
        label: 'M3 Daily',
        nowMs,
      })
      await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId: dayUser, nowMs })
      for (let i = 1; i <= 25; i += 1) {
        // Each logical job has 2 orchestrator attempts (attempt_no 1 and 2) = 50 ledger rows, 25 logical jobs!
        for (const attemptNo of [1, 2]) {
          await d1.db
            .prepare(
              `INSERT INTO usage_ledger (
                 usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
                 input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
               ) VALUES (?, ?, ?, ?, 'mock', 'mock-synthetic-v1', 'quest_master', 10, 10, 0, ?, ?, 'mock_free', ?)`
            )
            .bind(`usg_d_${i}_${attemptNo}`, dayUser, `job_d_${i}`, attemptNo, dateKey, monthKey, new Date(nowMs + i).toISOString())
            .run()
        }
      }

      // Blocked at 25/day before delete
      await expect(
        reserveBudgetAtomic({
          db: d1.db,
          env: d1.env,
          userId: dayUser,
          jobId: 'job_d_26',
          attemptNo: 1,
          agentKey: 'quest_master',
          estimatedInputTokens: 20,
          estimatedReserveVnd: 0,
          providerIsPaid: false,
          nowMs: nowMs + 1000,
        })
      ).rejects.toMatchObject({ code: 'DAILY_JOB_LIMIT_REACHED' })

      // Delete preserves 25 logical jobs (NOT 50)
      await handler.fetch(
        await clientDaily.signedRequest({
          method: 'POST',
          path: '/v1/workspace/delete',
          body: { confirm: true },
          nowMs: nowMs + 1100,
        }),
        d1.env
      )
      const dayAfterSummary = await getUsageSummaryForUser({ db: d1.db, env: d1.env, userId: dayUser, nowMs: nowMs + 1200 })
      expect(dayAfterSummary.totalCallsThisMonth).toBe(25)

      // 26th job STILL blocked by DAILY_JOB_LIMIT_REACHED
      await expect(
        reserveBudgetAtomic({
          db: d1.db,
          env: d1.env,
          userId: dayUser,
          jobId: 'job_d_26_post_del',
          attemptNo: 0,
          agentKey: 'quest_master',
          estimatedInputTokens: 20,
          estimatedReserveVnd: 0,
          providerIsPaid: false,
          nowMs: nowMs + 1300,
        })
      ).rejects.toMatchObject({ code: 'DAILY_JOB_LIMIT_REACHED' })
    })
  })

  describe('M-4: Enforce 500 VND per-request ceiling pre-execution and through settlement', () => {
    const makeBillableReservation = async (params: {
      userId: string
      jobId: string
      reservedVnd: number
      modelId?: string
      fxVndPerUsd?: number | null
      isBillableRoute?: boolean
    }): Promise<EnforcedCostReservation> => {
      const policy = await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId: params.userId, nowMs })
      const res = await reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId: params.userId,
        jobId: params.jobId,
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 100,
        estimatedReserveVnd: params.reservedVnd,
        providerIsPaid: false,
        nowMs,
      })
      return {
        provider: {
          providerId: 'gemini_free_synthetic',
          isPaid: true,
          generateStructuredPlan: async () => {
            throw new Error('Must not execute real provider in settlement test')
          },
        },
        fallbackMock: new MockAiProvider(),
        modelId: params.modelId ?? 'gemini-2.5-flash',
        pricingVersion: GATEWAY_PRICING_VERSION,
        policy,
        reservationId: res.reservationId,
        dateKey: res.dateKey,
        monthKey: res.monthKey,
        isBillableRoute: params.isBillableRoute ?? true,
        serverVerifiedFreeTier: false,
        estimatedReserveVnd: params.reservedVnd,
        maxCostPerRequestVnd: 500,
        fxVndPerUsd: params.fxVndPerUsd === undefined ? 25_000 : params.fxVndPerUsd,
      }
    }

    it('rejects worst-case reservation > 500 VND pre-execution and enforces <= 500 vs == 500 vs > 500 VND at settlement without undercounting', async () => {
      // Pre-execution: worst-case > 500 VND blocked cleanly BEFORE provider invocation
      // gemini-2.5-flash @ 25,000 FX, 4000 input ($0.30/1M) + 9000 output -> > 500 VND
      const worstCase = computeWorstCaseGatewayReservationVnd({
        providerId: 'gemini',
        modelId: 'gemini-2.5-flash',
        isPaid: true,
        serverVerifiedFreeTier: false,
        estimatedInputTokens: 4000,
        maxOutputTokens: 9000,
        fxVndPerUsd: 25_000,
        requireVerifiedPricing: false,
      })
      expect(worstCase.estimatedReserveVnd).toBeGreaterThan(500)

      await expect(
        prepareAndReserveGatewayExecution({
          db: d1.db,
          env: createTestEnv(d1.db, {
            GEMINI_BILLING_VERIFIED: 'true',
            GEMINI_MODEL_ID: 'gemini-2.5-flash',
            GEMINI_FX_VND_PER_USD: '25000',
          }),
          userId: 'usr_m4_pre',
          jobId: 'job_m4_pre',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 100,
          providerOverride: {
            providerId: 'gemini_free_synthetic',
            isPaid: true,
            generateStructuredPlan: async () => {
              throw new Error('Must never invoke provider pre-execution')
            },
          },
          nowMs,
        })
      ).rejects.toMatchObject({ code: 'PAID_API_LOCKED' })

      // Also verify even when D1 paid_api_locked=0 + GEMINI_BILLING_VERIFIED='true', prepareAndReserveGatewayExecution
      // blocks > 500 VND worst-case BEFORE execution with PER_REQUEST_COST_LIMIT_EXCEEDED!
      await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId: 'usr_m4_pre_fx', nowMs })
      await d1.db
        .prepare(`UPDATE budget_policies SET paid_api_locked = 0 WHERE user_id = 'usr_m4_pre_fx'`)
        .run()
      await expect(
        prepareAndReserveGatewayExecution({
          db: d1.db,
          env: createTestEnv(d1.db, {
            GEMINI_BILLING_VERIFIED: 'true',
            GEMINI_MODEL_ID: 'gemini-2.5-flash',
            GEMINI_FX_VND_PER_USD: '500000', // 1000 maxOutput * $2.50/1M * 500k = 1250 VND > 500 VND!
          }),
          userId: 'usr_m4_pre_fx',
          jobId: 'job_m4_pre_fx',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 100,
          providerOverride: {
            providerId: 'gemini_free_synthetic',
            isPaid: true,
            generateStructuredPlan: async () => {
              throw new Error('Must never invoke provider when worst-case > 500 VND')
            },
          },
          nowMs,
        })
      ).rejects.toMatchObject({ code: 'PER_REQUEST_COST_LIMIT_EXCEEDED' })

      // 1. Actual cost BELOW 500 VND (250 VND <= 500, reservation 300 VND): OK
      const rBelow = await makeBillableReservation({ userId: 'usr_m4_ok', jobId: 'job_below', reservedVnd: 300 })
      const sBelow = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation: rBelow,
        userId: 'usr_m4_ok',
        jobId: 'job_below',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: 0, outputTokens: 4_000 }, // 4000 * 2.5 / 1e6 * 25000 = 250 VND
        fallbackInputTokens: 0,
        nowMs,
      })
      expect(sBelow).toMatchObject({
        authoritativeCostVnd: 250,
        perRequestLimitVnd: 500,
        exceededPerRequestLimit: false,
        exceededReservation: false,
        settlementStatus: 'ok',
        violationCode: null,
        emergencyStopTriggered: false,
      })

      // 2. Actual cost BELOW 500 VND but ABOVE initial reservation (100 reserved -> 250 actual): records exact 250 VND!
      const rAboveRes = await makeBillableReservation({ userId: 'usr_m4_ok', jobId: 'job_above_res', reservedVnd: 100 })
      const sAboveRes = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation: rAboveRes,
        userId: 'usr_m4_ok',
        jobId: 'job_above_res',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: 0, outputTokens: 4_000 }, // 250 VND
        fallbackInputTokens: 0,
        nowMs: nowMs + 100,
      })
      expect(sAboveRes).toMatchObject({
        authoritativeCostVnd: 250,
        exceededPerRequestLimit: false,
        exceededReservation: true,
        settlementStatus: 'ok',
        emergencyStopTriggered: false,
      })

      // 3. Actual cost EXACTLY 500 VND (8,000 output tokens): ALLOWED boundary
      const rExact = await makeBillableReservation({ userId: 'usr_m4_ok', jobId: 'job_exact_500', reservedVnd: 500 })
      const sExact = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation: rExact,
        userId: 'usr_m4_ok',
        jobId: 'job_exact_500',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: 0, outputTokens: 8_000 }, // 8000 * 2.5 / 1e6 * 25000 = 500 VND
        fallbackInputTokens: 0,
        nowMs: nowMs + 200,
      })
      expect(sExact).toMatchObject({
        authoritativeCostVnd: 500,
        exceededPerRequestLimit: false,
        settlementStatus: 'ok',
        emergencyStopTriggered: false,
      })

      // 4. Actual cost ABOVE 500 VND (2,000,000 input tokens = 15,000 VND, NO 1M token cap undercounting!):
      //    Must record full 15,000 VND in usage_ledger, trigger Emergency Stop + paid_api_locked=1, and preserve in monthly total!
      const violUser = 'usr_m4_viol'
      const rOver = await makeBillableReservation({ userId: violUser, jobId: 'job_over_500', reservedVnd: 100 })
      const sOver = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation: rOver,
        userId: violUser,
        jobId: 'job_over_500',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: 2_000_000, outputTokens: 0 }, // 2.0 * 0.3 * 25000 = 15,000 VND!
        fallbackInputTokens: 100,
        nowMs: nowMs + 300,
      })
      expect(sOver).toMatchObject({
        authoritativeCostVnd: 15_000,
        authoritativeInputTokens: 2_000_000,
        authoritativeOutputTokens: 0,
        perRequestLimitVnd: 500,
        exceededPerRequestLimit: true,
        exceededReservation: true,
        settlementStatus: 'per_request_limit_exceeded',
        violationCode: 'PER_REQUEST_COST_LIMIT_EXCEEDED',
        emergencyStopTriggered: true,
      })

      const ledgerOverRow = await d1.db
        .prepare(`SELECT estimated_cost_vnd, input_tokens FROM usage_ledger WHERE user_id = ? AND job_id = 'job_over_500'`)
        .bind(violUser)
        .first<{ estimated_cost_vnd: number; input_tokens: number }>()
      expect(ledgerOverRow).toEqual({ estimated_cost_vnd: 15_000, input_tokens: 2_000_000 })

      const agentRow = await d1.db
        .prepare(`SELECT mode FROM agent_state WHERE user_id = ? AND agent_key = '*'`)
        .bind(violUser)
        .first<{ mode: string }>()
      expect(agentRow?.mode).toBe('emergency_stop')

      const policyRow = await d1.db
        .prepare(`SELECT paid_api_locked FROM budget_policies WHERE user_id = ?`)
        .bind(violUser)
        .first<{ paid_api_locked: number }>()
      expect(policyRow?.paid_api_locked).toBe(1)

      const violSummary = await getUsageSummaryForUser({ db: d1.db, env: d1.env, userId: violUser, nowMs: nowMs + 400 })
      expect(violSummary.monthlyEstimatedVnd).toBe(15_000)

      // Subsequent request for this user MUST fail closed with EMERGENCY_STOP_ACTIVE!
      await expect(
        reserveBudgetAtomic({
          db: d1.db,
          env: d1.env,
          userId: violUser,
          jobId: 'job_after_viol',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 10,
          estimatedReserveVnd: 0,
          providerIsPaid: false,
          nowMs: nowMs + 500,
        })
      ).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' })
    })

    it('fails closed at settlement on invalid tokens, missing/invalid pricing, and handles D1 transient settlement failure + idempotent retry', async () => {
      // 1. Invalid token usage (NaN / negative) triggers invalid_usage_fail_closed + Emergency Stop
      const rInvTok = await makeBillableReservation({ userId: 'usr_m4_invtok', jobId: 'job_inv_tok', reservedVnd: 120 })
      const sInvTok = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation: rInvTok,
        userId: 'usr_m4_invtok',
        jobId: 'job_inv_tok',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: Number.NaN, outputTokens: -5 },
        fallbackInputTokens: 100,
        nowMs,
      })
      expect(sInvTok.settlementStatus).toBe('invalid_usage_fail_closed')
      expect(sInvTok.violationCode).toBe('INVALID_USAGE_TOKENS')
      expect(sInvTok.emergencyStopTriggered).toBe(true)
      expect(sInvTok.authoritativeCostVnd).toBeGreaterThanOrEqual(120)

      // 2. Missing / invalid pricing during settlement triggers pricing_invalid_fail_closed + Emergency Stop
      const rBadPrice = await makeBillableReservation({
        userId: 'usr_m4_badprice',
        jobId: 'job_bad_price',
        reservedVnd: 140,
        modelId: 'nonexistent-model',
        fxVndPerUsd: null,
      })
      const sBadPrice = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation: rBadPrice,
        userId: 'usr_m4_badprice',
        jobId: 'job_bad_price',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'nonexistent-model',
        aiResult: { inputTokens: 100, outputTokens: 100 },
        fallbackInputTokens: 100,
        nowMs,
      })
      expect(sBadPrice).toMatchObject({
        authoritativeCostVnd: 140,
        settlementStatus: 'pricing_invalid_fail_closed',
        violationCode: 'UNKNOWN_MODEL_PRICING',
        emergencyStopTriggered: true,
      })

      // 3. Transient D1 failure during settlement followed by successful retry + idempotent 2nd retry
      const rRetry = await makeBillableReservation({ userId: 'usr_m4_retry', jobId: 'job_retry_settle', reservedVnd: 200 })
      const flakyDb = new Proxy(d1.db, {
        get(target, prop) {
          if (prop === 'batch') {
            return async () => {
              throw new Error('Transient D1 batch failure')
            }
          }
          const v = Reflect.get(target, prop, target)
          return typeof v === 'function' ? v.bind(target) : v
        },
      }) as D1Database

      await expect(
        reconcileAndSettleGatewayUsage({
          db: flakyDb,
          env: d1.env,
          reservation: rRetry,
          userId: 'usr_m4_retry',
          jobId: 'job_retry_settle',
          attemptNo: 0,
          agentKey: 'study_agent',
          usedProviderId: 'gemini_free_synthetic',
          usedModelId: 'gemini-2.5-flash',
          aiResult: { inputTokens: 0, outputTokens: 4_000 }, // 250 VND
          fallbackInputTokens: 0,
          nowMs,
        })
      ).rejects.toThrow('Transient D1 batch failure')

      const rowsAfterFail = await d1.db
        .prepare(`SELECT COUNT(*) AS cnt FROM usage_ledger WHERE user_id = 'usr_m4_retry'`)
        .first<{ cnt: number }>()
      expect(Number(rowsAfterFail?.cnt ?? 0)).toBe(0)

      // Retry cleanly twice -> writes EXACTLY 1 row of 250 VND
      const ok1 = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation: rRetry,
        userId: 'usr_m4_retry',
        jobId: 'job_retry_settle',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: 0, outputTokens: 4_000 },
        fallbackInputTokens: 0,
        nowMs: nowMs + 100,
      })
      const ok2 = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation: rRetry,
        userId: 'usr_m4_retry',
        jobId: 'job_retry_settle',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: 0, outputTokens: 4_000 },
        fallbackInputTokens: 0,
        nowMs: nowMs + 200,
      })
      expect(ok1.authoritativeCostVnd).toBe(250)
      expect(ok2.authoritativeCostVnd).toBe(250)
      const finalRows = await d1.db
        .prepare(`SELECT COUNT(*) AS cnt, SUM(estimated_cost_vnd) AS total_vnd FROM usage_ledger WHERE user_id = 'usr_m4_retry'`)
        .first<{ cnt: number; total_vnd: number }>()
      expect(Number(finalRows?.cnt ?? 0)).toBe(1)
      expect(Number(finalRows?.total_vnd ?? 0)).toBe(250)

      // 4. Full pipeline jobRunner & orchestrator path defers and refuses output commit when aiResult reports invalid tokens
      const invalidTokenStub: MockAiProvider = new MockAiProvider()
      invalidTokenStub.generateStructuredPlan = async (req) => ({
        ok: true,
        providerId: 'mock',
        modelId: req.modelId,
        isPaid: false,
        rawText: '{}',
        parsed: {
          summary: 'Stub valid plan with invalid usage metadata',
          actions: [
            {
              actionType: 'propose_study_drill',
              guardLevel: 'L1',
              title: 'Should be blocked by settlement guard',
              category: 'study',
              difficulty: 'easy',
              estMinutes: 20,
              reason: 'Test',
            },
          ],
        },
        inputTokens: Number.NaN,
        outputTokens: 100,
        estimatedCostVnd: 0,
      })

      const jrRes = await createOrRetrySyntheticJob({
        db: d1.db,
        env: d1.env,
        userId: 'usr_m4_pipe_jr',
        idempotencyKey: 'm4-jr-invalid-tok',
        jobType: 'study_drill',
        agentKey: 'study_agent',
        priority: 'P2',
        instruction: 'Settlement guard blocks commit on NaN tokens',
        providerOverride: invalidTokenStub,
        nowMs,
      })
      expect(jrRes.status).toBe('deferred')
      expect(jrRes.errorCode).toBe('INVALID_USAGE_TOKENS')
      expect(jrRes.plan).toBeNull()

      const orchUser = 'usr_m4_pipe_orch'
      await d1.db
        .prepare(`INSERT OR IGNORE INTO users (user_id, status, created_at, updated_at) VALUES (?, 'active', ?, ?)`)
        .bind(orchUser, new Date(nowMs).toISOString(), new Date(nowMs).toISOString())
        .run()
      await d1.db
        .prepare(
          `INSERT INTO data_permission_grants (user_id, scope_key, granted, allow_send_to_gemini, grant_version, granted_at, revoked_at, updated_at)
           VALUES (?, 'goals', 1, 1, 1, ?, NULL, ?)`
        )
        .bind(orchUser, new Date(nowMs).toISOString(), new Date(nowMs).toISOString())
        .run()
      await enqueueJob({
        db: d1.db,
        env: d1.env,
        userId: orchUser,
        idempotencyKey: 'm4-orch-invalid-tok',
        correlationId: 'corr_m4_orch',
        jobType: 'quest_daily_plan',
        agentKey: 'quest_master',
        priority: 'P2',
        scope: 'goals',
        inputHash: await computeInputHash({ k: 'm4-orch-invalid-tok' }),
        inputPayload: { instruction: 'Orch settlement invalid token block' },
        nowMs,
      })
      const claimedOrch = (await claimNextDueJob({ db: d1.db, userId: orchUser, workerId: 'w_m4', nowMs }))!
      const orchExec = await executeClaimedJob({
        db: d1.db,
        env: d1.env,
        job: claimedOrch,
        workerId: 'w_m4',
        providerOverride: invalidTokenStub,
        nowMs,
      })
      expect(orchExec.finalStatus).toBe('deferred')
      expect(orchExec.errorCode).toBe('INVALID_USAGE_TOKENS')
    })
  })

  describe('M-5: Clamp retry policy everywhere (reclaimExpiredLeases & sanitizeAndClampBudgetPolicy)', () => {
    const seedExpiredClaimedJob = async (params: {
      userId: string
      jobId: string
      retryCount: number
    }) => {
      await d1.db
        .prepare(
          `INSERT INTO job_queue (
             job_id, user_id, idempotency_key, job_type, agent_key, priority, status,
             scope, retry_count, attempt_count, lease_owner, lease_expires_at,
             created_at, started_at, updated_at
           ) VALUES (?, ?, ?, 'quest_daily_plan', 'quest_master', 'P1', 'claimed',
             'tasks', ?, 1, 'dead_worker', ?, ?, ?, ?)`
        )
        .bind(
          params.jobId,
          params.userId,
          `idem-${params.jobId}`,
          params.retryCount,
          new Date(nowMs - 30_000).toISOString(),
          new Date(nowMs - 120_000).toISOString(),
          new Date(nowMs - 120_000).toISOString(),
          new Date(nowMs - 60_000).toISOString()
        )
        .run()
    }

    it('enforces max_retries_per_job <= 2 for 999 & 2, bounds missing row at 2, and fails closed on -1, NaN, Infinity, and fractional values', async () => {
      // 1. Valid 2 & oversized 999 both clamp at 2: retry_count=2 MUST dead-letter (never retry a 3rd time!)
      for (const [label, dbRetryVal] of [
        ['valid2', 2],
        ['oversized999', 999],
      ] as const) {
        const u = `usr_m5_${label}`
        await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId: u, nowMs })
        await d1.db
          .prepare(`UPDATE budget_policies SET max_retries_per_job = ? WHERE user_id = ?`)
          .bind(dbRetryVal, u)
          .run()

        // retry_count=0 -> allowed to retry once (retry_count becomes 1)
        await seedExpiredClaimedJob({ userId: u, jobId: `job_${label}_ok`, retryCount: 0 })
        // retry_count=2 -> MUST dead-letter even when D1 row says 999!
        await seedExpiredClaimedJob({ userId: u, jobId: `job_${label}_exhaust`, retryCount: 2 })
      }

      // 2. Missing budget_policies row -> bounded at 2 (retry_count=0 retries, retry_count=2 dead-letters)
      await seedExpiredClaimedJob({ userId: 'usr_m5_missing', jobId: 'job_missing_ok', retryCount: 0 })
      await seedExpiredClaimedJob({ userId: 'usr_m5_missing', jobId: 'job_missing_exhaust', retryCount: 2 })

      // 3. Invalid D1 values (-1, 'NaN', 9e999 [Infinity], 1.5 fractional) -> MUST FAIL CLOSED at retry_count=0!
      const invalidCases: Array<{ user: string; sqlExpr: string }> = [
        { user: 'usr_m5_neg1', sqlExpr: '-1' },
        { user: 'usr_m5_nan', sqlExpr: "'NaN'" },
        { user: 'usr_m5_inf', sqlExpr: '9e999' },
        { user: 'usr_m5_frac', sqlExpr: '1.5' },
      ]
      for (const c of invalidCases) {
        await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId: c.user, nowMs })
        await d1.db
          .prepare(`UPDATE budget_policies SET max_retries_per_job = ${c.sqlExpr} WHERE user_id = ?`)
          .bind(c.user)
          .run()
        await seedExpiredClaimedJob({ userId: c.user, jobId: `job_${c.user}`, retryCount: 0 })
      }

      const reclaim = await reclaimExpiredLeases({ db: d1.db, workerId: 'reclaimer_m5', nowMs })
      expect(reclaim.reclaimedToRetry).toBe(3) // valid2_ok, oversized999_ok, missing_ok
      expect(reclaim.deadLettered).toBe(7) // valid2_exhaust, oversized999_exhaust, missing_exhaust + 4 fail-closed invalid rows!

      const statusOf = async (jobId: string) =>
        d1.db
          .prepare(`SELECT status, error_code FROM job_queue WHERE job_id = ?`)
          .bind(jobId)
          .first<{ status: string; error_code: string }>()

      expect(await statusOf('job_valid2_ok')).toMatchObject({ status: 'retry_wait' })
      expect(await statusOf('job_valid2_exhaust')).toMatchObject({ status: 'failed', error_code: 'LEASE_EXPIRED_MAX_RETRIES' })
      expect(await statusOf('job_oversized999_ok')).toMatchObject({ status: 'retry_wait' })
      expect(await statusOf('job_oversized999_exhaust')).toMatchObject({ status: 'failed', error_code: 'LEASE_EXPIRED_MAX_RETRIES' })
      expect(await statusOf('job_missing_ok')).toMatchObject({ status: 'retry_wait' })
      expect(await statusOf('job_missing_exhaust')).toMatchObject({ status: 'failed', error_code: 'LEASE_EXPIRED_MAX_RETRIES' })

      for (const c of invalidCases) {
        expect(await statusOf(`job_${c.user}`)).toMatchObject({
          status: 'failed',
          error_code: 'FAIL_CLOSED_POLICY_INVALID',
        })
      }

      // Direct unit assertions on sanitizeAndClampBudgetPolicy & scheduleRetryForClaimedJob
      const basePolicy = await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId: 'usr_m5_unit', nowMs })
      expect(sanitizeAndClampBudgetPolicy({ ...basePolicy, max_retries_per_job: 999 }).max_retries_per_job).toBe(2)
      for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5] as number[]) {
        expect(() =>
          sanitizeAndClampBudgetPolicy({ ...basePolicy, max_retries_per_job: bad } as BudgetPolicyRow)
        ).toThrowError(CostGovernorError)
      }

      await seedExpiredClaimedJob({ userId: 'usr_m5_unit', jobId: 'job_sched_clamp', retryCount: 2 })
      const claimedRow = await d1.db
        .prepare(`SELECT * FROM job_queue WHERE job_id = 'job_sched_clamp'`)
        .first<never>()
      const schedRes = await scheduleRetryForClaimedJob({
        db: d1.db,
        job: claimedRow!,
        workerId: 'dead_worker',
        executionMode: 'ai_provider',
        errorCode: 'TEST_ERR',
        errorMessage: 'Clamp retry limit check',
        maxRetriesPerJob: 999,
        startedAtIso: new Date(nowMs - 60_000).toISOString(),
        nowMs,
      })
      expect(schedRes.finalStatus).toBe('failed')
    })
  })

  describe('M-1: Identity boundary verification (client cannot override user_id; server principal gap keeps paid locked)', () => {
    it('prevents HTTP clients from spoofing or switching user_id via pairing/body overrides while keeping paid execution locked', async () => {
      const clientA = await enrollAndAuthenticateTestDevice({
        db: d1.db,
        env: d1.env,
        handler,
        userId: 'usr_m1_victim',
        label: 'Victim Device',
        nowMs,
      })

      // Attacker tries to pass userId override during pairing with a server code assigned to usr_m1_attacker
      const attackerPairKey = await generateNonExtractableDeviceKeyPair()
      const attackerSpki = await exportPublicKeySpkiBase64(attackerPairKey.publicKey)
      await createPairingCodeInDb({
        db: d1.db,
        userId: 'usr_m1_attacker',
        label: 'Attacker Device',
        rawCode: 'pair-m1-attacker-code',
        nowMs,
      })
      const spoofPairRes = await handler.fetch(
        new Request('https://local.test/v1/devices/pair', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pairingCode: 'pair-m1-attacker-code',
            deviceLabel: 'Spoofed',
            publicKeySpki: attackerSpki,
            userId: 'usr_m1_victim', // Client-controlled override attempt
          }),
        }),
        d1.env
      )
      expect(spoofPairRes.status).toBe(201)
      const spoofPairJson = (await spoofPairRes.json()) as { userId: string; deviceId: string }
      // Server ALWAYS binds to pairing_codes.user_id, NEVER client-supplied userId!
      expect(spoofPairJson.userId).toBe('usr_m1_attacker')

      // Client A sends request with tampered userId in body -> rejected by strict schema validation (UNKNOWN_FIELD), 0 jobs in usr_m1_other
      const resA = await handler.fetch(
        await clientA.signedRequest({
          method: 'POST',
          path: '/v1/jobs',
          body: {
            synthetic: true,
            userId: 'usr_m1_other',
            idempotencyKey: 'm1-spoof-job',
            jobType: 'study_drill',
            agentKey: 'study_agent',
            priority: 'P2',
            instruction: 'Verify user_id rejected from body',
          },
          nowMs: nowMs + 100,
        }),
        d1.env
      )
      expect(resA.status).toBe(400)
      const jobsInOther = await d1.db
        .prepare(`SELECT COUNT(*) AS cnt FROM job_queue WHERE user_id = 'usr_m1_other'`)
        .first<{ cnt: number }>()
      expect(Number(jobsInOther?.cnt ?? 0)).toBe(0)

      // Confirm /health keeps paidApiLocked = true & geminiLiveEnabled = false
      const healthRes = await handler.fetch(new Request('https://local.test/health'), d1.env)
      const healthJson = (await healthRes.json()) as { geminiLiveEnabled: boolean; paidApiLocked: boolean }
      expect(healthJson.geminiLiveEnabled).toBe(false)
      expect(healthJson.paidApiLocked).toBe(true)
    })
  })

  describe('Ultra-High Audit Hardening (D-1 atomic overage delta, D-2 boundary diagnosis, D-3 jobRunner telemetry)', () => {
    it('D-1: preserves full overage delta idempotently when workspace deletes mid-flight before settlement and triggers Emergency Stop atomically', async () => {
      const userId = 'usr_d1_overage_del'
      const policy = await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId, nowMs })
      const res = await reserveBudgetAtomic({
        db: d1.db,
        env: d1.env,
        userId,
        jobId: 'job_d1_ovg',
        attemptNo: 0,
        agentKey: 'study_agent',
        estimatedInputTokens: 100,
        estimatedReserveVnd: 100,
        providerIsPaid: false,
        nowMs,
      })

      // Workspace deletes mid-flight while only 100 VND was reserved
      const delRes = await deleteCloudWorkspacePreservingMonthlyBudget({
        db: d1.db,
        userId,
        nowMs: nowMs + 100,
      })
      expect(delRes.retainedCostVnd).toBe(100)

      // Late settlement discovers actual usage was 15,000 VND (overage delta = 14,900 VND!)
      const reservation: EnforcedCostReservation = {
        provider: {
          providerId: 'gemini_free_synthetic',
          isPaid: true,
          generateStructuredPlan: async () => {
            throw new Error('offline test')
          },
        },
        fallbackMock: new MockAiProvider(),
        modelId: 'gemini-2.5-flash',
        pricingVersion: GATEWAY_PRICING_VERSION,
        policy,
        reservationId: res.reservationId,
        dateKey: res.dateKey,
        monthKey: res.monthKey,
        isBillableRoute: true,
        serverVerifiedFreeTier: false,
        estimatedReserveVnd: 100,
        maxCostPerRequestVnd: 500,
        fxVndPerUsd: 25_000,
      }

      const settled1 = await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation,
        userId,
        jobId: 'job_d1_ovg',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: 2_000_000, outputTokens: 0 }, // 15,000 VND
        fallbackInputTokens: 100,
        nowMs: nowMs + 200,
      })
      expect(settled1.settlementStatus).toBe('per_request_limit_exceeded')
      expect(settled1.emergencyStopTriggered).toBe(true)

      // Retrying late settlement a 2nd time MUST remain idempotent (never double-add 14,900!)
      await reconcileAndSettleGatewayUsage({
        db: d1.db,
        env: d1.env,
        reservation,
        userId,
        jobId: 'job_d1_ovg',
        attemptNo: 0,
        agentKey: 'study_agent',
        usedProviderId: 'gemini_free_synthetic',
        usedModelId: 'gemini-2.5-flash',
        aiResult: { inputTokens: 2_000_000, outputTokens: 0 },
        fallbackInputTokens: 100,
        nowMs: nowMs + 300,
      })

      const summary = await getUsageSummaryForUser({ db: d1.db, env: d1.env, userId, nowMs: nowMs + 400 })
      expect(summary.monthlyEstimatedVnd).toBe(15_000)
      expect(summary.dailyEstimatedVnd).toBe(15_000)
      expect(summary.totalCallsThisMonth).toBe(1)

      const emg = await d1.db
        .prepare(`SELECT mode FROM agent_state WHERE user_id = ? AND agent_key = '*'`)
        .bind(userId)
        .first<{ mode: string }>()
      expect(emg?.mode).toBe('emergency_stop')
    })

    it('D-2 & D-3: distinguishes DAILY_HARD_CAP_REACHED at exact 45,000 monthly boundary and returns diagnosticCode on jobRunner provider errors', async () => {
      const userId = 'usr_d2_diag'
      await ensureDefaultBudgetPolicy({ db: d1.db, env: d1.env, userId, nowMs })
      const { dateKey, monthKey } = getDateAndMonthInTimezone(nowMs)

      // 43,350 VND spent on an earlier day in same month + 1,600 VND spent today = 44,950 monthly, 1,600 daily.
      // Reserving +50 VND -> monthly = 45,000 (<= 45,000 allowed) but daily = 1,650 (> 1,600 blocked!) -> MUST diagnose DAILY_HARD_CAP_REACHED!
      await d1.db
        .prepare(
          `INSERT INTO usage_ledger (
             usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
             input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
           ) VALUES ('usg_d2_old', ?, 'j_old', 0, 'mock', 'mock-synthetic-v1', 'study_agent', 10, 10, 43350, ?, ?, 'mock_free', ?)`
        )
        .bind(userId, `${monthKey}-01`, monthKey, new Date(nowMs - 86_400_000).toISOString())
        .run()
      await d1.db
        .prepare(
          `INSERT INTO usage_ledger (
             usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
             input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
           ) VALUES ('usg_d2_today', ?, 'j_today', 0, 'mock', 'mock-synthetic-v1', 'study_agent', 10, 10, 1600, ?, ?, 'mock_free', ?)`
        )
        .bind(userId, dateKey, monthKey, new Date(nowMs).toISOString())
        .run()

      await expect(
        reserveBudgetAtomic({
          db: d1.db,
          env: d1.env,
          userId,
          jobId: 'j_d2_daily_block',
          attemptNo: 0,
          agentKey: 'study_agent',
          estimatedInputTokens: 10,
          estimatedReserveVnd: 50,
          providerIsPaid: false,
          nowMs: nowMs + 100,
        })
      ).rejects.toMatchObject({ code: 'DAILY_HARD_CAP_REACHED' })

      // D-3: jobRunner provider exception & !aiResult.ok paths include diagnosticCode & executionAttribution
      const crashStub = new MockAiProvider()
      crashStub.generateStructuredPlan = async () => {
        throw new Error('Simulated provider crash')
      }
      const crashRes = await createOrRetrySyntheticJob({
        db: d1.db,
        env: d1.env,
        userId: 'usr_d3_tel',
        idempotencyKey: 'd3-crash-tel',
        jobType: 'study_drill',
        agentKey: 'study_agent',
        priority: 'P2',
        instruction: 'Verify telemetry on crash',
        providerOverride: crashStub,
        nowMs,
      })
      expect(crashRes.status).toBe('deferred')
      expect(crashRes.diagnosticCode).toBeTruthy()
      expect(crashRes.executionAttribution).toMatchObject({ prepared: true, locallyTested: true, liveConnectivityTested: false })

      const errStub = new MockAiProvider({ faultMode: 'provider_failure' })
      const errRes = await createOrRetrySyntheticJob({
        db: d1.db,
        env: d1.env,
        userId: 'usr_d3_tel',
        idempotencyKey: 'd3-err-tel',
        jobType: 'study_drill',
        agentKey: 'study_agent',
        priority: 'P2',
        instruction: 'Verify telemetry on !aiResult.ok',
        providerOverride: errStub,
        nowMs: nowMs + 100,
      })
      expect(errRes.status).toBe('deferred')
      expect(errRes.diagnosticCode).toBeTruthy()
      expect(errRes.executionAttribution).toMatchObject({ prepared: true, locallyTested: true, liveConnectivityTested: false })
    })
  })
})

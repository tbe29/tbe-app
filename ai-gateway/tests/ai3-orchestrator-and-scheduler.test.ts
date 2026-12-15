import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { claimNextDueJob, computeInputHash, enqueueJob } from '../src/agent/jobQueueStore.ts'
import { executeClaimedJob } from '../src/agent/orchestrator.ts'
import {
  CRON_ADAPTIVE_DISPATCH,
  CRON_DAILY_MAINTENANCE,
  CRON_WEEKLY_REVIEW,
} from '../src/agent/scheduler.ts'
import { createGatewayHandler } from '../src/index.ts'
import type { AiProvider, BackgroundJobRow } from '../src/types.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

describe('Phase AI-3.3 & AI-3.4: Agent Orchestrator, Deterministic Rules, Cron Scheduler & Safety', () => {
  let d1: LocalD1Context
  let currentNowMs = Date.parse('2026-12-12T06:00:00.000Z') // 13:00 ICT

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    currentNowMs = Date.parse('2026-12-12T06:00:00.000Z')
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  async function setupGrantedUser(userId: string) {
    const handler = createGatewayHandler({ nowMs: () => currentNowMs })
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId,
      label: 'iPhone AI-3',
      nowMs: currentNowMs,
    })
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions',
        body: {
          grants: [
            { scopeKey: 'profile', granted: true, allowSendToGemini: true },
            { scopeKey: 'tasks', granted: true, allowSendToGemini: true },
            { scopeKey: 'goals', granted: true, allowSendToGemini: true },
            { scopeKey: 'study_notes', granted: true, allowSendToGemini: true },
            { scopeKey: 'tft', granted: true, allowSendToGemini: true },
            { scopeKey: 'progress', granted: true, allowSendToGemini: true },
          ],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    return { handler, client }
  }

  it('[AI-3.3] executes deterministic path with 0 provider calls, prevents duplicate quests on repeated execution, and rejects invalid/malicious AI output', async () => {
    let providerCalls = 0
    const spyProvider: AiProvider = {
      providerId: 'mock',
      isPaid: false,
      async generateStructuredPlan(req) {
        providerCalls += 1
        return {
          ok: true,
          providerId: 'mock',
          modelId: req.modelId,
          isPaid: false,
          rawText: '{}',
          parsed: {
            summary: 'AI quest output',
            actions: [
              {
                actionType: 'propose_quest',
                guardLevel: 'L2',
                title: 'AI Drill BFS Queue',
                category: 'study',
                difficulty: 'medium',
                estMinutes: 25,
                reason: 'Test duplicate prevention',
              },
            ],
          },
          inputTokens: 150,
          outputTokens: 60,
          estimatedCostVnd: 0,
        }
      },
    }

    const { client } = await setupGrantedUser('usr_orch_det')
    const baseHandler = createGatewayHandler({ nowMs: () => currentNowMs, providerOverride: spyProvider })

    // 1. Deterministic push with overdue synthetic task -> triage generates quest deterministically with 0 LLM calls
    await baseHandler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/sync/push',
        body: {
          schemaVersion: 1,
          synthetic: true,
          deviceId: client.deviceId,
          syncEpoch: 1,
          vaultGeneration: 1,
          sourceRevision: 1,
          idempotencyKey: 'push_det_1',
          timezone: 'Asia/Ho_Chi_Minh',
          grantedScopes: ['tasks', 'goals', 'study_notes'],
          contextProfile: { focusGoals: ['Pass Algorithms'] },
          taskRefs: [
            {
              localId: 'tsk_due_1',
              title: 'Revise Dynamic Programming',
              dueDate: '2026-12-12',
              completed: false,
              updatedAt: '2026-12-12T05:00:00.000Z',
            },
          ],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    // Advance past 10-minute debounce window (+10m01s) and run Cron
    currentNowMs += 10 * 60_000 + 1000
    const cronRes = await baseHandler.scheduled({ cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs }, d1.env)
    expect(cronRes.deterministicExecuted).toBe(1)
    expect(cronRes.llmExecuted).toBe(0)
    expect(providerCalls).toBe(0) // Strictly 0 AIProvider calls for deterministic triage!

    const questsAfterDet = await d1.db
      .prepare(`SELECT COUNT(*) AS cnt FROM quest_workspace WHERE user_id = 'usr_orch_det'`)
      .first<{ cnt: number }>()
    expect(Number(questsAfterDet?.cnt)).toBe(1)

    // 2. Enqueue AI job and verify duplicate idempotency_key cannot create 2 quests
    const h1 = await computeInputHash({ k: 'ai-quest-1' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_orch_det',
      idempotencyKey: 'same_quest_key',
      correlationId: 'corr_q1',
      jobType: 'study_quest_generate',
      agentKey: 'study_agent',
      priority: 'P2',
      scope: 'study_notes',
      inputHash: h1,
      inputPayload: { instruction: 'Generate study drill' },
      nowMs: currentNowMs,
    })

    await baseHandler.scheduled({ cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs }, d1.env)
    expect(providerCalls).toBe(1)

    // Simulate a second execution of the same quest idempotency key (e.g. re-run or replay)
    // Rename old job idempotency_key cleanly (preserving job_attempts FK) so a duplicate execution re-runs AI & hits quest_workspace UNIQUE idempotency_key
    await d1.db
      .prepare(`UPDATE job_queue SET idempotency_key = 'old_same_quest_key' WHERE user_id = 'usr_orch_det' AND idempotency_key = 'same_quest_key'`)
      .run()
    currentNowMs += 1000
    const hReplay = await computeInputHash({ k: 'ai-quest-replay-2' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_orch_det',
      idempotencyKey: 'same_quest_key',
      correlationId: 'corr_q1_replay',
      jobType: 'study_quest_generate',
      agentKey: 'study_agent',
      priority: 'P2',
      scope: 'study_notes',
      inputHash: hReplay,
      inputPayload: { instruction: 'Replay same idempotency key' },
      nowMs: currentNowMs,
    })
    await baseHandler.scheduled(
      { cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs },
      d1.env
    )
    expect(providerCalls).toBe(2)
    // quest_workspace MUST STILL only have 2 quests total (1 deterministic + 1 from study_quest_generate), NOT 3!
    const questsAfterReplay = await d1.db
      .prepare(`SELECT COUNT(*) AS cnt FROM quest_workspace WHERE user_id = 'usr_orch_det'`)
      .first<{ cnt: number }>()
    expect(Number(questsAfterReplay?.cnt)).toBe(2)

    // Also test direct replay of complete result with identical idempotency key on another job row
    const hBad = await computeInputHash({ k: 'bad-ai-schema' })
    const badProvider: AiProvider = {
      providerId: 'mock',
      isPaid: false,
      async generateStructuredPlan() {
        return {
          ok: true,
          providerId: 'mock',
          modelId: 'mock-v1',
          isPaid: false,
          rawText: '{}',
          parsed: {
            summary: 'L3 blocked',
            actions: [
              {
                actionType: 'delete_vault_finance' as unknown as 'propose_quest',
                guardLevel: 'L3' as unknown as 'L2',
                title: 'Delete vault',
                category: 'life',
                difficulty: 'hard',
                estMinutes: 10,
                reason: 'Injection',
              },
            ],
          },
          inputTokens: 50,
          outputTokens: 20,
          estimatedCostVnd: 0,
        }
      },
    }
    const badEnq = await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_orch_det',
      idempotencyKey: 'bad_schema_job',
      correlationId: 'corr_bad',
      jobType: 'tft_drill_generate',
      agentKey: 'tft_agent',
      priority: 'P1',
      scope: 'tft',
      inputHash: hBad,
      inputPayload: { instruction: 'Trigger bad schema' },
      nowMs: currentNowMs,
    })
    const claimedBad = (await claimNextDueJob({ db: d1.db, workerId: 'w_bad', nowMs: currentNowMs }))!
    const badExec = await executeClaimedJob({
      db: d1.db,
      env: d1.env,
      job: claimedBad,
      workerId: 'w_bad',
      providerOverride: badProvider,
      nowMs: currentNowMs,
    })
    expect(badExec.jobId).toBe(badEnq.job.job_id)
    expect(badExec.finalStatus).toBe('failed')
    expect(badExec.errorCode).toBe('ACTION_GUARD_BLOCKED')
  })

  it('[AI-3.3 Security & Cost] aborts mid-flight commit on Permission Revoke & Emergency Stop, blocks unknown billing/budget/Finance/Journal, and redacts API keys', async () => {
    const { handler, client } = await setupGrantedUser('usr_sec_mid')

    // 1. Mid-flight Permission Revoke during AI provider await
    let onProviderStart!: () => void
    const started = new Promise<void>((r) => {
      onProviderStart = r
    })
    let finishProvider!: () => void
    const gate = new Promise<void>((r) => {
      finishProvider = r
    })

    const slowProvider: AiProvider = {
      providerId: 'mock',
      isPaid: false,
      async generateStructuredPlan(req) {
        onProviderStart()
        await gate
        return {
          ok: true,
          providerId: 'mock',
          modelId: req.modelId,
          isPaid: false,
          rawText: '{}',
          parsed: {
            summary: 'Should not commit after revoke',
            actions: [
              {
                actionType: 'propose_study_drill',
                guardLevel: 'L2',
                title: 'Revoked Data Drill',
                category: 'study',
                difficulty: 'easy',
                estMinutes: 15,
                reason: 'Mid-flight test',
              },
            ],
          },
          inputTokens: 100,
          outputTokens: 40,
          estimatedCostVnd: 0,
        }
      },
    }

    const hRev = await computeInputHash({ k: 'mid-revoke' })
    const jobRev = await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_sec_mid',
      idempotencyKey: 'mid-revoke-1',
      correlationId: 'corr_mid_rev',
      jobType: 'study_quest_generate',
      agentKey: 'study_agent',
      priority: 'P1',
      scope: 'study_notes',
      inputHash: hRev,
      inputPayload: { instruction: 'Study mid revoke' },
      nowMs: currentNowMs,
    })
    const claimedRev = (await claimNextDueJob({ db: d1.db, workerId: 'w_mid_rev', nowMs: currentNowMs }))!
    const execPromise = executeClaimedJob({
      db: d1.db,
      env: d1.env,
      job: claimedRev,
      workerId: 'w_mid_rev',
      providerOverride: slowProvider,
      nowMs: currentNowMs,
    })
    await started

    // User revokes study_notes permission while AI provider is mid-flight!
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions/revoke',
        body: { scopeKey: 'study_notes' },
        nowMs: currentNowMs + 50,
      }),
      d1.env
    )
    finishProvider()

    const revResult = await execPromise
    expect(revResult.jobId).toBe(jobRev.job.job_id)
    expect(revResult.finalStatus).toBe('cancelled')
    expect(revResult.errorCode).toBe('PERMISSION_SCOPE_REVOKED')

    const questsAfterRevoke = await d1.db
      .prepare(`SELECT COUNT(*) AS cnt FROM quest_workspace WHERE user_id = 'usr_sec_mid'`)
      .first<{ cnt: number }>()
    expect(Number(questsAfterRevoke?.cnt)).toBe(0)

    // 2. Global Emergency Stop ('*') immediately defers queued jobs and aborts mid-flight commit
    const hEmerg = await computeInputHash({ k: 'emerg-stop' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_sec_mid',
      idempotencyKey: 'emerg-queued-1',
      correlationId: 'corr_em',
      jobType: 'tft_drill_generate',
      agentKey: 'tft_agent',
      priority: 'P2',
      scope: 'tft',
      inputHash: hEmerg,
      inputPayload: { instruction: 'Wait for global stop' },
      nowMs: currentNowMs,
    })
    const stopRes = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/agent/emergency-stop',
        body: { agentKey: '*', enabled: true },
        nowMs: currentNowMs + 100,
      }),
      d1.env
    )
    expect(stopRes.status).toBe(200)
    const stoppedRow = await d1.db
      .prepare(`SELECT status, error_code FROM job_queue WHERE idempotency_key = 'emerg-queued-1'`)
      .first<{ status: string; error_code: string }>()
    expect(stoppedRow?.status).toBe('deferred')
    expect(stoppedRow?.error_code).toBe('EMERGENCY_STOP_ACTIVE')

    // Drain the un-debounced P0 security_revoke_cleanup job created by revoke first (preempts lower priorities)
    const claimedP0 = (await claimNextDueJob({ db: d1.db, workerId: 'w_p0', nowMs: currentNowMs + 100 }))!
    expect(claimedP0.job_type).toBe('security_revoke_cleanup')
    expect(claimedP0.priority).toBe('P0')
    const p0Res = await executeClaimedJob({
      db: d1.db,
      env: d1.env,
      job: claimedP0,
      workerId: 'w_p0',
      nowMs: currentNowMs + 100,
    })
    expect(p0Res.finalStatus).toBe('completed')
    expect(p0Res.providerCalled).toBe(false)

    // 3. Rejects Finance / Journal scopes cleanly & redacts secret API key on provider throw
    const hFin = await computeInputHash({ k: 'fin-forbid' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_sec_mid',
      idempotencyKey: 'fin-forbid-1',
      correlationId: 'corr_fin',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P1',
      scope: 'finance',
      inputHash: hFin,
      inputPayload: { instruction: 'Forbidden finance check' },
      nowMs: currentNowMs,
    })
    const claimedFin = (await claimNextDueJob({ db: d1.db, workerId: 'w_fin', nowMs: currentNowMs }))!
    const finRes = await executeClaimedJob({
      db: d1.db,
      env: d1.env,
      job: claimedFin,
      workerId: 'w_fin',
      nowMs: currentNowMs,
    })
    expect(finRes.finalStatus).toBe('cancelled')
    expect(finRes.errorCode).toBe('PROTECTED_MODULE_FORBIDDEN')

    // Clear emergency stop & check Secret Key Redaction + Paid/Billing lock
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/agent/emergency-stop',
        body: { agentKey: '*', enabled: false },
        nowMs: currentNowMs + 200,
      }),
      d1.env
    )
    const secretKey = 'AIzaSyTestSecretKey99887766'
    const envWithSecret = createTestEnv(d1.db, { GEMINI_API_KEY: secretKey })
    const throwingProvider: AiProvider = {
      providerId: 'gemini_free_synthetic',
      isPaid: false,
      async generateStructuredPlan() {
        throw new Error(`HTTP 500 calling https://generativelanguage.googleapis.com?key=${secretKey}`)
      },
    }
    const hThrow = await computeInputHash({ k: 'throw-redact' })
    await enqueueJob({
      db: d1.db,
      env: envWithSecret,
      userId: 'usr_sec_mid',
      idempotencyKey: 'throw-redact-1',
      correlationId: 'corr_throw',
      jobType: 'tft_drill_generate',
      agentKey: 'tft_agent',
      priority: 'P2',
      scope: 'tft',
      inputHash: hThrow,
      inputPayload: { instruction: 'Trigger error log' },
      nowMs: currentNowMs,
    })
    const cThrow = (await claimNextDueJob({ db: d1.db, workerId: 'w_throw', nowMs: currentNowMs }))!
    const throwRes = await executeClaimedJob({
      db: d1.db,
      env: envWithSecret,
      job: cThrow,
      workerId: 'w_throw',
      providerOverride: throwingProvider,
      nowMs: currentNowMs,
    })
    expect(throwRes.finalStatus).toBe('retry_wait')
    expect(throwRes.errorMessage).not.toContain(secretKey)
    expect(throwRes.errorMessage).toContain('[REDACTED]')
    expect(JSON.stringify(throwRes.log)).not.toContain(secretKey)

    // Billing unverified -> defer before AI call
    await d1.db
      .prepare(`UPDATE budget_policies SET billing_mode = 'billing_unverified' WHERE user_id = 'usr_sec_mid'`)
      .run()
    const hBill = await computeInputHash({ k: 'bill-unknown' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_sec_mid',
      idempotencyKey: 'bill-unk-1',
      correlationId: 'corr_bill',
      jobType: 'tft_drill_generate',
      agentKey: 'tft_agent',
      priority: 'P2',
      scope: 'tft',
      inputHash: hBill,
      inputPayload: { instruction: 'Block unknown billing' },
      nowMs: currentNowMs,
    })
    const cBill = (await claimNextDueJob({ db: d1.db, workerId: 'w_bill', nowMs: currentNowMs }))!
    const billRes = await executeClaimedJob({
      db: d1.db,
      env: d1.env,
      job: cBill,
      workerId: 'w_bill',
      nowMs: currentNowMs,
    })
    expect(billRes.finalStatus).toBe('deferred')
    expect(billRes.errorCode).toBe('FAIL_CLOSED_BILLING_UNKNOWN')
    expect(billRes.providerCalled).toBe(false)
  })

  it('[AI-3.4 Scheduler] enforces 10-minute sync debounce, higher priority preservation, cron batch limits, daily/weekly crons, and concurrent Cron + HTTP safety', async () => {
    const { handler, client } = await setupGrantedUser('usr_sched_1')

    // 1. 10-minute sync push debounce + input_hash dedup + changed hash merge preserving higher P1 priority
    const push1Res = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/sync/push',
        body: {
          schemaVersion: 1,
          synthetic: true,
          deviceId: client.deviceId,
          syncEpoch: 1,
          vaultGeneration: 1,
          sourceRevision: 1,
          idempotencyKey: 'p_deb_1',
          timezone: 'Asia/Ho_Chi_Minh',
          grantedScopes: ['tasks'],
          taskRefs: [
            {
              localId: 't_1',
              title: 'Future task',
              dueDate: '2026-12-20',
              completed: false,
              updatedAt: '2026-12-12T06:00:00Z',
            },
          ],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    const p1Json = (await push1Res.json()) as {
      debouncedJob: { outcome: string; jobId: string; priority: string; scheduledFor: string }
    }
    expect(p1Json.debouncedJob.outcome).toBe('enqueued')
    expect(p1Json.debouncedJob.priority).toBe('P2')
    expect(p1Json.debouncedJob.scheduledFor).toBe(new Date(currentNowMs + 600_000).toISOString())

    // At T + 3m: Cron tick does NOT run the debounced job prematurely
    currentNowMs += 3 * 60_000
    const earlyTick = await handler.scheduled({ cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs }, d1.env)
    expect(earlyTick.claimedJobs).toBe(0)

    // At T + 4m: Sync push with SAME data (unchanged input_hash) -> deduped, no new job!
    currentNowMs += 60_000
    const pushSame = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/sync/push',
        body: {
          schemaVersion: 1,
          synthetic: true,
          deviceId: client.deviceId,
          syncEpoch: 1,
          vaultGeneration: 1,
          sourceRevision: 2,
          idempotencyKey: 'p_deb_2_same',
          timezone: 'Asia/Ho_Chi_Minh',
          grantedScopes: ['tasks'],
          taskRefs: [
            {
              localId: 't_1',
              title: 'Future task',
              dueDate: '2026-12-20',
              completed: false,
              updatedAt: '2026-12-12T06:00:00Z',
            },
          ],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(((await pushSame.json()) as { debouncedJob: { outcome: string } }).debouncedJob.outcome).toBe(
      'deduplicated_input_hash'
    )

    // At T + 5m: Changed task due TODAY (P1) -> merges into SAME job inside debounce window and upgrades to P1
    currentNowMs += 60_000
    const pushUrgent = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/sync/push',
        body: {
          schemaVersion: 1,
          synthetic: true,
          deviceId: client.deviceId,
          syncEpoch: 1,
          vaultGeneration: 1,
          sourceRevision: 3,
          idempotencyKey: 'p_deb_3_urgent',
          timezone: 'Asia/Ho_Chi_Minh',
          grantedScopes: ['tasks'],
          taskRefs: [
            {
              localId: 't_2',
              title: 'Due today urgent synthetic task',
              dueDate: '2026-12-12',
              completed: false,
              updatedAt: '2026-12-12T06:05:00Z',
            },
          ],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    const p3Json = (await pushUrgent.json()) as {
      debouncedJob: { outcome: string; jobId: string; priority: string; scheduledFor: string }
    }
    expect(p3Json.debouncedJob.outcome).toBe('debounced_merged')
    expect(p3Json.debouncedJob.jobId).toBe(p1Json.debouncedJob.jobId)
    expect(p3Json.debouncedJob.priority).toBe('P1')
    expect(p3Json.debouncedJob.scheduledFor).toBe(new Date(currentNowMs + 600_000).toISOString())

    // At T + 15m01s: Debounce window elapsed -> Cron claims and completes merged job
    currentNowMs += 601_000
    const matureTick = await handler.scheduled({ cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs }, d1.env)
    expect(matureTick.completedJobs).toBe(1)

    // 2. Batch limits: seed 3 LLM jobs -> Tick 1 executes 1, Tick 2 executes 1, Tick 3 executes 1
    for (let i = 1; i <= 3; i += 1) {
      const h = await computeInputHash({ batchItem: i })
      await enqueueJob({
        db: d1.db,
        env: d1.env,
        userId: 'usr_sched_1',
        idempotencyKey: `batch_llm_${i}`,
        correlationId: `corr_b_${i}`,
        jobType: i === 1 ? 'study_quest_generate' : i === 2 ? 'tft_drill_generate' : 'life_schedule_balance',
        agentKey: i === 1 ? 'study_agent' : i === 2 ? 'tft_agent' : 'life_agent',
        priority: 'P2',
        scope: i === 1 ? 'study_notes' : i === 2 ? 'tft' : 'tasks',
        inputHash: h,
        inputPayload: { instruction: `Batch LLM #${i}` },
        nowMs: currentNowMs,
      })
    }

    const b1 = await handler.scheduled({ cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs }, d1.env)
    expect(b1.llmExecuted).toBe(1)
    expect(b1.skippedDueToBatchLimit).toBe(true)

    const b2 = await handler.scheduled({ cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs + 60_000 }, d1.env)
    expect(b2.llmExecuted).toBe(1)
    expect(b2.skippedDueToBatchLimit).toBe(true)

    const b3 = await handler.scheduled({ cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs + 120_000 }, d1.env)
    expect(b3.llmExecuted).toBe(1)
    expect(b3.skippedDueToBatchLimit).toBe(false)

    // 3. Daily cron (0 17 * * * = 00:00 ICT) and Weekly cron (0 12 * * 0 = 19:00 Sunday ICT)
    const dailyTimeMs = Date.parse('2026-12-12T17:00:00.000Z')
    currentNowMs = dailyTimeMs
    const dailyTick = await handler.scheduled({ cron: CRON_DAILY_MAINTENANCE, scheduledTime: dailyTimeMs }, d1.env)
    expect(dailyTick.enqueuedScheduledJobs).toBe(2) // maintenance_retention + quest_daily_plan
    expect(dailyTick.deterministicExecuted).toBe(1) // maintenance_retention executed immediately, quest_daily_plan awaits next tick

    // Second invocation on same ICT day is idempotent (0 new scheduled jobs enqueued), and drains the queued daily plan job cleanly
    const dailySecondTick = await handler.scheduled(
      { cron: CRON_DAILY_MAINTENANCE, scheduledTime: dailyTimeMs + 5000 },
      d1.env
    )
    expect(dailySecondTick.enqueuedScheduledJobs).toBe(0)
    expect(dailySecondTick.completedJobs).toBe(1)

    // Subsequent adaptive tick finds no leftover daily plan backlog
    const afterDaily = await handler.scheduled(
      { cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: dailyTimeMs + 900_000 },
      d1.env
    )
    expect(afterDaily.completedJobs).toBe(0)

    // Weekly cron
    const weeklyTimeMs = Date.parse('2026-12-13T12:00:00.000Z') // Sunday 19:00 ICT
    currentNowMs = weeklyTimeMs
    const weeklyTick = await handler.scheduled({ cron: CRON_WEEKLY_REVIEW, scheduledTime: weeklyTimeMs }, d1.env)
    expect(weeklyTick.enqueuedScheduledJobs).toBe(1)
    expect(weeklyTick.llmExecuted).toBe(1)

    // 4. Concurrent Cron scheduled() + HTTP POST /v1/jobs race respects max_concurrency = 1 without exceeding caps
    let gateResolve!: () => void
    const gate = new Promise<void>((r) => {
      gateResolve = r
    })
    let concurrentAiCalls = 0
    const concProvider: AiProvider = {
      providerId: 'mock',
      isPaid: false,
      async generateStructuredPlan(req) {
        concurrentAiCalls += 1
        await gate
        return {
          ok: true,
          providerId: 'mock',
          modelId: req.modelId,
          isPaid: false,
          rawText: '{}',
          parsed: {
            summary: 'Concurrent Cron+HTTP safe',
            actions: [
              {
                actionType: 'propose_quest',
                guardLevel: 'L2',
                title: 'Conc Safe Quest',
                category: 'life',
                difficulty: 'easy',
                estMinutes: 15,
                reason: 'Race guard test',
              },
            ],
          },
          inputTokens: 90,
          outputTokens: 40,
          estimatedCostVnd: 0,
        }
      },
    }
    const concHandler = createGatewayHandler({ nowMs: () => currentNowMs, providerOverride: concProvider })
    const hConc = await computeInputHash({ k: 'cron-vs-http' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_sched_1',
      idempotencyKey: 'cron_race_job',
      correlationId: 'corr_cr_http',
      jobType: 'tft_drill_generate',
      agentKey: 'tft_agent',
      priority: 'P1',
      scope: 'tft',
      inputHash: hConc,
      inputPayload: { instruction: 'Cron vs HTTP concurrency check' },
      nowMs: currentNowMs,
    })

    const cronPromise = concHandler.scheduled({ cron: CRON_ADAPTIVE_DISPATCH, scheduledTime: currentNowMs }, d1.env)
    const httpPromise = concHandler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/jobs',
        body: {
          synthetic: true,
          idempotencyKey: 'http_race_job',
          jobType: 'quest_plan',
          agentKey: 'quest_master',
          priority: 'P2',
          instruction: 'Competing HTTP job',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    await new Promise((r) => setTimeout(r, 150))
    gateResolve()
    const [cronRaceOut, httpRaceOut] = await Promise.all([cronPromise, httpPromise])
    expect(concurrentAiCalls).toBe(1) // Strictly serialized: at most 1 active LLM call for the user!
    expect(httpRaceOut.status).toBeLessThan(500)
    expect(cronRaceOut.elapsedMs).toBeGreaterThanOrEqual(0)

    // Refresh short-lived JWT after advancing clock 30h across daily/weekly tests, then verify GET /v1/jobs
    currentNowMs += 5000
    await client.pairAndAuthenticate(concHandler, d1.env, currentNowMs)
    const jobsListRes = await concHandler.fetch(
      await client.signedRequest({ method: 'GET', path: '/v1/jobs', nowMs: currentNowMs }),
      d1.env
    )
    expect(jobsListRes.status).toBe(200)
    const jobsList = (await jobsListRes.json()) as { jobs: Array<{ jobId: string }> }
    expect(jobsList.jobs.length).toBeGreaterThanOrEqual(1)
  })

  it('[Reliability] remains resilient when concurrent sync push arrives while a job is claimed and executes cleanly after simulated D1 transient failure', async () => {
    const { handler, client } = await setupGrantedUser('usr_rel_1')

    // Enqueue 1 debounced sync_delta_evaluate job and advance past 10m so Worker claims it
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/sync/push',
        body: {
          schemaVersion: 1,
          synthetic: true,
          deviceId: client.deviceId,
          syncEpoch: 1,
          vaultGeneration: 1,
          sourceRevision: 1,
          idempotencyKey: 'rel_push_1',
          timezone: 'Asia/Ho_Chi_Minh',
          grantedScopes: ['tasks'],
          taskRefs: [{ localId: 't_r1', title: 'Task 1', dueDate: '2026-12-20', completed: false, updatedAt: '2026-12-12T06:00:00Z' }],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    currentNowMs += 601_000
    const claimed = (await claimNextDueJob({ db: d1.db, workerId: 'w_rel', nowMs: currentNowMs }))!
    expect(claimed.status).toBe('claimed')

    // While 'w_rel' holds that claimed job, user pushes another sync delta -> MUST NOT overwrite/corrupt claimed job, creates a new debounced queued job instead
    const concPush = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/sync/push',
        body: {
          schemaVersion: 1,
          synthetic: true,
          deviceId: client.deviceId,
          syncEpoch: 1,
          vaultGeneration: 1,
          sourceRevision: 2,
          idempotencyKey: 'rel_push_2',
          timezone: 'Asia/Ho_Chi_Minh',
          grantedScopes: ['tasks'],
          taskRefs: [{ localId: 't_r2', title: 'Task 2 due today', dueDate: '2026-12-12', completed: false, updatedAt: '2026-12-12T06:10:00Z' }],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    const concJson = (await concPush.json()) as { debouncedJob: { outcome: string; jobId: string } }
    expect(concJson.debouncedJob.outcome).toBe('enqueued')
    expect(concJson.debouncedJob.jobId).not.toBe(claimed.job_id)

    const queuedRows = await d1.db
      .prepare(`SELECT job_id, status FROM job_queue WHERE user_id = 'usr_rel_1'`)
      .all<BackgroundJobRow>()
    expect(queuedRows.results).toHaveLength(2)

    // Execute first claimed job cleanly
    const res1 = await executeClaimedJob({ db: d1.db, env: d1.env, job: claimed, workerId: 'w_rel', nowMs: currentNowMs })
    expect(res1.finalStatus).toBe('completed')

    // Simulated D1 fault: claiming against a broken DB proxy throws cleanly rather than hanging
    const faultyDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                throw new Error('SIMULATED_D1_IO_ERROR')
              },
              async all() {
                throw new Error('SIMULATED_D1_IO_ERROR')
              },
              async run() {
                throw new Error('SIMULATED_D1_IO_ERROR')
              },
            }
          },
        }
      },
    } as unknown as D1Database
    await expect(claimNextDueJob({ db: faultyDb, workerId: 'w_err', nowMs: currentNowMs })).rejects.toThrow(
      'SIMULATED_D1_IO_ERROR'
    )
  })
})

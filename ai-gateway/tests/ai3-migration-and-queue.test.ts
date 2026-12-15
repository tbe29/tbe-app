import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import {
  cancelJobById,
  claimNextDueJob,
  completeClaimedJob,
  computeInputHash,
  enqueueJob,
  getJobAttemptsForJob,
  markExpiredJobs,
  reclaimExpiredLeases,
  renewJobLease,
  scheduleRetryForClaimedJob,
  settleClaimedJobTerminalOrDefer,
} from '../src/agent/jobQueueStore.ts'
import { encryptCloudJson, resolveKekKeyring } from '../src/crypto/envelopeCrypto.ts'
import type { BackgroundJobRow } from '../src/types.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  type LocalD1Context,
} from './d1TestHarness.ts'

async function applySqlFile(db: D1Database, filePath: string): Promise<void> {
  const migrationSql = fs.readFileSync(filePath, 'utf8')
  const statements = migrationSql
    .replace(/^--.*$/gm, '')
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  for (const stmt of statements) {
    await db.prepare(stmt).run()
  }
}

describe('Phase AI-3.1 & AI-3.2: Migration 0004 Compatibility & Atomic Job Queue Store', () => {
  let d1: LocalD1Context
  let currentNowMs = Date.parse('2026-12-12T04:00:00.000Z')

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    currentNowMs = Date.parse('2026-12-12T04:00:00.000Z')
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  it('[AI-3.1] migrates 0001->0003->0004 continuously while preserving legacy job history and mapping triggered/failed_dlq', async () => {
    const gatewayRoot = path.resolve(import.meta.dirname, '..')
    const migrationsDir = path.join(gatewayRoot, 'migrations')
    const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mylife-ai3-mig-'))
    const proxy = await getPlatformProxy<{ DB: D1Database }>({
      configPath: path.join(gatewayRoot, 'wrangler.jsonc'),
      persist: { path: persistDir },
    })

    try {
      const db = proxy.env.DB
      await applySqlFile(db, path.join(migrationsDir, '0001_ai_gateway_init.sql'))
      await applySqlFile(db, path.join(migrationsDir, '0002_security_and_budget_hardening.sql'))
      await applySqlFile(db, path.join(migrationsDir, '0003_cloud_workspace_v2.sql'))

      const testEnv = createTestEnv(db)
      const keyring = resolveKekKeyring(testEnv)
      const encLegacy = await encryptCloudJson({
        keyring: keyring.keysByVersion,
        keyVersion: keyring.activeVersion,
        userId: 'usr_mig_1',
        table: 'job_queue',
        recordId: 'job_old_completed',
        payload: { summary: 'Legacy output', actions: [] },
      })

      // Seed historical pre-0004 jobs across legacy statuses: triggered, failed_dlq, completed
      await db
        .prepare(
          `INSERT INTO job_queue (
             job_id, user_id, idempotency_key, job_type, agent_key, priority, status,
             scope, retry_count, next_run_at, created_at
           ) VALUES
             ('job_old_trig', 'usr_mig_1', 'k_trig', 'quest_plan', 'quest_master', 'P1', 'triggered', 'synthetic', 0, NULL, '2026-12-10T01:00:00.000Z'),
             ('job_old_dlq', 'usr_mig_1', 'k_dlq', 'daily_plan', 'life_agent', 'P2', 'failed_dlq', 'synthetic', 2, NULL, '2026-12-10T02:00:00.000Z')`
        )
        .run()

      await db
        .prepare(
          `INSERT INTO job_queue (
             job_id, user_id, idempotency_key, job_type, agent_key, priority, status,
             scope, key_version, iv, enc_output, retry_count, created_at, completed_at
           ) VALUES (
             'job_old_completed', 'usr_mig_1', 'k_done', 'study_quest', 'study_agent', 'P2', 'completed',
             'study_notes', ?, ?, ?, 0, '2026-12-10T03:00:00.000Z', '2026-12-10T03:00:05.000Z'
           )`
        )
        .bind(encLegacy.keyVersion, encLegacy.iv, encLegacy.ciphertext)
        .run()

      // Apply 0004 on top of populated 0001..0003 DB
      await applySqlFile(db, path.join(migrationsDir, '0004_background_agent_platform.sql'))

      const rows = await db
        .prepare(`SELECT * FROM job_queue WHERE user_id = 'usr_mig_1' ORDER BY created_at ASC`)
        .all<BackgroundJobRow>()
      expect(rows.results).toHaveLength(3)

      const trigRow = rows.results!.find((r) => r.job_id === 'job_old_trig')!
      const dlqRow = rows.results!.find((r) => r.job_id === 'job_old_dlq')!
      const doneRow = rows.results!.find((r) => r.job_id === 'job_old_completed')!

      expect(trigRow.status).toBe('queued')
      expect(trigRow.priority).toBe('P1')
      expect(trigRow.attempt_count).toBe(0)
      expect(trigRow.scheduled_for).toBe('2026-12-10T01:00:00.000Z')

      expect(dlqRow.status).toBe('failed')
      expect(dlqRow.attempt_count).toBe(2)

      expect(doneRow.status).toBe('completed')
      expect(doneRow.enc_output).toBe(encLegacy.ciphertext)

      // Verify job_attempts table exists and accepts rows linked by FK
      const tableCheck = await db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'job_attempts'`)
        .first<{ name: string }>()
      expect(tableCheck?.name).toBe('job_attempts')
    } finally {
      await proxy.dispose()
      fs.rmSync(persistDir, { recursive: true, force: true })
    }
  })

  it('[AI-3.2] enforces single-winner concurrent claim race, lease renewal, expired lease recovery, and stale-worker protection', async () => {
    const hash = await computeInputHash({ k: 'race-test' })
    const enq = await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_q_race',
      idempotencyKey: 'race-job-1',
      correlationId: 'corr_race_1',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P1',
      scope: 'tasks',
      inputHash: hash,
      inputPayload: { instruction: 'Race claim test' },
      debounceSeconds: 0,
      nowMs: currentNowMs,
    })
    expect(enq.outcome).toBe('enqueued')

    // Duplicate enqueue by idempotency_key OR unchanged input_hash returns existing without inserting
    const dupIdem = await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_q_race',
      idempotencyKey: 'race-job-1',
      correlationId: 'corr_race_dup',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P1',
      scope: 'tasks',
      inputHash: hash,
      inputPayload: { instruction: 'Dup' },
      nowMs: currentNowMs,
    })
    expect(dupIdem.outcome).toBe('deduplicated_idempotency')

    const dupHash = await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_q_race',
      idempotencyKey: 'race-job-diff-key',
      correlationId: 'corr_race_hash',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P1',
      scope: 'tasks',
      inputHash: hash,
      inputPayload: { instruction: 'Unchanged hash' },
      nowMs: currentNowMs,
    })
    expect(dupHash.outcome).toBe('deduplicated_input_hash')
    expect(dupHash.job.job_id).toBe(enq.job.job_id)

    // 2 Workers race simultaneously with Promise.all -> ONLY 1 wins claim!
    const [claimA, claimB] = await Promise.all([
      claimNextDueJob({ db: d1.db, workerId: 'worker_A', leaseTtlMs: 90_000, nowMs: currentNowMs }),
      claimNextDueJob({ db: d1.db, workerId: 'worker_B', leaseTtlMs: 90_000, nowMs: currentNowMs }),
    ])
    const winners = [claimA, claimB].filter(Boolean)
    expect(winners).toHaveLength(1)
    const winner = winners[0]!
    const staleWorkerId = winner.lease_owner === 'worker_A' ? 'worker_B' : 'worker_A'
    expect(winner.status).toBe('claimed')
    expect(winner.attempt_count).toBe(1)

    // Renewal succeeds ONLY for active lease owner
    expect(
      await renewJobLease({
        db: d1.db,
        jobId: winner.job_id,
        workerId: winner.lease_owner!,
        nowMs: currentNowMs + 30_000,
      })
    ).toBe(true)
    expect(
      await renewJobLease({
        db: d1.db,
        jobId: winner.job_id,
        workerId: staleWorkerId,
        nowMs: currentNowMs + 30_000,
      })
    ).toBe(false)

    // Simulate Worker crash holding an active budget_reservation past lease expiration (now + 125s > 30s+90s)
    await d1.db
      .prepare(
        `INSERT INTO budget_reservations (
           reservation_id, user_id, job_id, attempt_no, reserved_vnd,
           usage_date, usage_month, status, expires_at, created_at
         ) VALUES ('res_crash_1', 'usr_q_race', ?, 1, 0, '2026-12-12', '2026-12', 'reserved', '2026-12-12T04:05:00.000Z', '2026-12-12T04:00:00.000Z')`
      )
      .bind(winner.job_id)
      .run()

    const recoveryMs = currentNowMs + 125_000
    const reclaim = await reclaimExpiredLeases({
      db: d1.db,
      workerId: 'reclaimer_1',
      nowMs: recoveryMs,
    })
    expect(reclaim.reclaimedToRetry).toBe(1)

    // Verify reservation released + lease_expired attempt logged
    const resStatus = await d1.db
      .prepare(`SELECT status FROM budget_reservations WHERE reservation_id = 'res_crash_1'`)
      .first<{ status: string }>()
    expect(resStatus?.status).toBe('released')

    const attemptsAfterCrash = await getJobAttemptsForJob({
      db: d1.db,
      userId: 'usr_q_race',
      jobId: winner.job_id,
    })
    expect(attemptsAfterCrash).toHaveLength(1)
    expect(attemptsAfterCrash[0].outcome).toBe('lease_expired')

    // Worker C claims recovered job cleanly (attempt_count = 2)
    const recoveredClaim = await claimNextDueJob({
      db: d1.db,
      workerId: 'worker_C',
      nowMs: recoveryMs,
    })
    expect(recoveredClaim?.job_id).toBe(winner.job_id)
    expect(recoveredClaim?.attempt_count).toBe(2)

    // Stale original worker waking up CANNOT overwrite Worker C's claim!
    const staleOverwrite = await completeClaimedJob({
      db: d1.db,
      env: d1.env,
      job: winner,
      workerId: winner.lease_owner!,
      executionMode: 'ai_provider',
      outputPayload: { hacked: true },
      startedAtIso: new Date(currentNowMs).toISOString(),
      nowMs: recoveryMs + 500,
    })
    expect(staleOverwrite.transitioned).toBe(false)

    // Worker C completes cleanly
    const cleanComplete = await completeClaimedJob({
      db: d1.db,
      env: d1.env,
      job: recoveredClaim!,
      workerId: 'worker_C',
      executionMode: 'ai_provider',
      outputPayload: { summary: 'Recovered ok', actions: [] },
      startedAtIso: new Date(recoveryMs).toISOString(),
      nowMs: recoveryMs + 600,
    })
    expect(cleanComplete.transitioned).toBe(true)
  })

  it('[AI-3.2] handles exponential retry backoff (15m -> 60m), DLQ failed state, cancellation, and deadline expiry', async () => {
    const retryHash = await computeInputHash({ k: 'retry-seq' })
    const enq = await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_q_retry',
      idempotencyKey: 'retry-seq-1',
      correlationId: 'corr_retry',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P2',
      scope: 'tasks',
      inputHash: retryHash,
      inputPayload: { instruction: 'Retry backoff test' },
      nowMs: currentNowMs,
    })

    // Attempt 1 fails -> retry_wait +15m
    const c1 = (await claimNextDueJob({ db: d1.db, workerId: 'w1', nowMs: currentNowMs }))!
    const r1 = await scheduleRetryForClaimedJob({
      db: d1.db,
      job: c1,
      workerId: 'w1',
      executionMode: 'ai_provider',
      errorCode: 'MOCK_429',
      errorMessage: 'Transient 429',
      maxRetriesPerJob: 2,
      startedAtIso: new Date(currentNowMs).toISOString(),
      nowMs: currentNowMs,
    })
    expect(r1.finalStatus).toBe('retry_wait')
    expect(r1.nextAttemptAt).toBe(new Date(currentNowMs + 15 * 60_000).toISOString())

    // Before 15m -> cannot claim!
    expect(await claimNextDueJob({ db: d1.db, workerId: 'w1', nowMs: currentNowMs + 14 * 60_000 })).toBeNull()

    // At +15m -> Attempt 2 fails -> retry_wait +60m
    const t2 = currentNowMs + 15 * 60_000
    const c2 = (await claimNextDueJob({ db: d1.db, workerId: 'w2', nowMs: t2 }))!
    const r2 = await scheduleRetryForClaimedJob({
      db: d1.db,
      job: c2,
      workerId: 'w2',
      executionMode: 'ai_provider',
      errorCode: 'MOCK_503',
      errorMessage: 'Transient 503',
      maxRetriesPerJob: 2,
      startedAtIso: new Date(t2).toISOString(),
      nowMs: t2,
    })
    expect(r2.finalStatus).toBe('retry_wait')
    expect(r2.nextAttemptAt).toBe(new Date(t2 + 60 * 60_000).toISOString())

    // At +75m -> Attempt 3 fails -> DLQ status = 'failed' (MAX_RETRIES_EXCEEDED)
    const t3 = t2 + 60 * 60_000
    const c3 = (await claimNextDueJob({ db: d1.db, workerId: 'w3', nowMs: t3 }))!
    const r3 = await scheduleRetryForClaimedJob({
      db: d1.db,
      job: c3,
      workerId: 'w3',
      executionMode: 'ai_provider',
      errorCode: 'MOCK_503',
      errorMessage: 'Still failing',
      maxRetriesPerJob: 2,
      startedAtIso: new Date(t3).toISOString(),
      nowMs: t3,
    })
    expect(r3.finalStatus).toBe('failed')

    const attempts = await getJobAttemptsForJob({
      db: d1.db,
      userId: 'usr_q_retry',
      jobId: enq.job.job_id,
    })
    expect(attempts.map((a) => a.outcome)).toEqual(['retry_wait', 'retry_wait', 'failed'])

    // Cancel & Expire verification
    const cancelHash = await computeInputHash({ k: 'cancel-job' })
    const toCancel = await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_q_retry',
      idempotencyKey: 'cancel-1',
      correlationId: 'corr_can',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P2',
      scope: 'tasks',
      inputHash: cancelHash,
      inputPayload: { instruction: 'Cancel me' },
      nowMs: currentNowMs,
    })
    const cancelRes = await cancelJobById({
      db: d1.db,
      userId: 'usr_q_retry',
      jobId: toCancel.job.job_id,
      reason: 'user_cancelled',
      nowMs: currentNowMs + 1000,
    })
    expect(cancelRes.cancelled).toBe(true)

    const expireHash = await computeInputHash({ k: 'expire-job' })
    const toExpire = await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_q_retry',
      idempotencyKey: 'expire-1',
      correlationId: 'corr_exp',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P3',
      scope: 'tasks',
      inputHash: expireHash,
      inputPayload: { instruction: 'Expire me' },
      deadlineAt: new Date(currentNowMs + 60_000).toISOString(),
      nowMs: currentNowMs,
    })
    const expCount = await markExpiredJobs({ db: d1.db, nowMs: currentNowMs + 61_000 })
    expect(expCount).toBe(1)

    const expRow = await d1.db
      .prepare(`SELECT status, error_code FROM job_queue WHERE job_id = ?`)
      .bind(toExpire.job.job_id)
      .first<{ status: string; error_code: string }>()
    expect(expRow?.status).toBe('expired')
    expect(expRow?.error_code).toBe('DEADLINE_EXPIRED')

    // Confirm deferred transition helper also works cleanly
    const deferHash = await computeInputHash({ k: 'defer-job' })
    await enqueueJob({
      db: d1.db,
      env: d1.env,
      userId: 'usr_q_retry',
      idempotencyKey: 'defer-1',
      correlationId: 'corr_def',
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P2',
      scope: 'tasks',
      inputHash: deferHash,
      inputPayload: { instruction: 'Defer me' },
      nowMs: currentNowMs,
    })
    const cDef = (await claimNextDueJob({ db: d1.db, workerId: 'w_def', nowMs: currentNowMs }))!
    const defSettle = await settleClaimedJobTerminalOrDefer({
      db: d1.db,
      job: cDef,
      workerId: 'w_def',
      targetStatus: 'deferred',
      executionMode: 'system',
      errorCode: 'TEST_DEFER',
      errorMessage: 'Deferred in test',
      startedAtIso: new Date(currentNowMs).toISOString(),
      nowMs: currentNowMs + 50,
    })
    expect(defSettle.transitioned).toBe(true)
  })
})

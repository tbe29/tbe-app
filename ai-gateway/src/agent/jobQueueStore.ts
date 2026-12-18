import {
  assertAgentStateAllowsExecution,
  IMMUTABLE_MAX_RETRIES_PER_JOB,
  resolveValidatedMaxRetriesFromPolicyRow,
  validateAndClampRetryLimit,
} from '../cost/costGovernor.ts'
import { decryptCloudJson, encryptCloudJson, resolveKekKeyring } from '../crypto/envelopeCrypto.ts'
import type {
  AgentKey,
  AiPlanOutput,
  BackgroundJobRow,
  BudgetPolicyRow,
  GatewayEnv,
  JobAttemptExecutionMode,
  JobAttemptOutcome,
  JobAttemptRow,
  JobPriority,
  JobStatus,
} from '../types.ts'

export const DEFAULT_LEASE_TTL_MS = 90_000
export const DEFAULT_DEBOUNCE_SECONDS = 600
export const DEFAULT_MAX_RETRIES = IMMUTABLE_MAX_RETRIES_PER_JOB
export const RETRY_BACKOFF_MINUTES = [15, 60] as const
export const JOB_ATTEMPT_TTL_DAYS = 30
export const JOB_RECORD_TTL_DAYS = 30

const PRIORITY_RANK: Record<JobPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
}

export function higherJobPriority(a: JobPriority, b: JobPriority): JobPriority {
  return PRIORITY_RANK[a] <= PRIORITY_RANK[b] ? a : b
}

function stableSortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortJson)
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = stableSortJson((value as Record<string, unknown>)[key])
    }
    return sorted
  }
  return value
}

export async function computeInputHash(payload: unknown): Promise<string> {
  const canonical = JSON.stringify(stableSortJson(payload))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export function computeRetryBackoffMs(retryNumber: number, jitterMs = 0): number {
  const idx = Math.max(0, Math.min(RETRY_BACKOFF_MINUTES.length - 1, retryNumber - 1))
  const baseMinutes = RETRY_BACKOFF_MINUTES[idx] ?? 60
  return baseMinutes * 60_000 + Math.max(0, jitterMs)
}

export interface EnqueueJobParams {
  db: D1Database
  env: GatewayEnv
  userId: string
  idempotencyKey: string
  correlationId: string
  jobType: string
  agentKey: AgentKey | 'system'
  priority: JobPriority
  scope: string
  inputHash: string
  inputPayload: Record<string, unknown>
  debounceSeconds?: number
  deadlineAt?: string | null
  baseProjectionRev?: number
  vaultGeneration?: number
  allowHashDedup?: boolean
  nowMs: number
}

export type EnqueueOutcome = 'enqueued' | 'deduplicated_idempotency' | 'deduplicated_input_hash' | 'debounced_merged'

export async function enqueueJob(params: EnqueueJobParams): Promise<{
  outcome: EnqueueOutcome
  job: BackgroundJobRow
}> {
  if (params.priority !== 'P0' && params.env.EMERGENCY_STOP !== undefined && params.env.EMERGENCY_STOP !== '') {
    const clean = String(params.env.EMERGENCY_STOP).trim().toLowerCase()
    if (clean !== 'false') {
      await assertAgentStateAllowsExecution({
        db: params.db,
        env: params.env,
        userId: params.userId,
        agentKey: params.agentKey === 'system' ? '*' : params.agentKey,
        nowMs: params.nowMs,
      })
    }
  }
  const nowIso = new Date(params.nowMs).toISOString()

  // 1. Exact idempotencyKey check
  const existingByIdem = await params.db
    .prepare(`SELECT * FROM job_queue WHERE user_id = ? AND idempotency_key = ?`)
    .bind(params.userId, params.idempotencyKey)
    .first<BackgroundJobRow>()
  if (existingByIdem) {
    return { outcome: 'deduplicated_idempotency', job: existingByIdem }
  }

  // 2. Dedup by unchanged input_hash (unless explicitly disabled)
  if (params.allowHashDedup !== false) {
    const existingByHash = await params.db
      .prepare(
        `SELECT * FROM job_queue
         WHERE user_id = ?
           AND job_type = ?
           AND input_hash = ?
           AND status IN ('queued', 'triggered', 'claimed', 'retry_wait', 'completed')
           AND (deadline_at IS NULL OR deadline_at > ?)
         ORDER BY created_at DESC
         LIMIT 1`
      )
      .bind(params.userId, params.jobType, params.inputHash, nowIso)
      .first<BackgroundJobRow>()

    if (existingByHash) {
      return { outcome: 'deduplicated_input_hash', job: existingByHash }
    }
  }

  const effectiveDebounceSeconds =
    params.priority === 'P0' ? 0 : Math.max(0, params.debounceSeconds ?? 0)
  const scheduledForIso = new Date(params.nowMs + effectiveDebounceSeconds * 1000).toISOString()
  const debounceUntilIso = effectiveDebounceSeconds > 0 ? scheduledForIso : null
  const keyring = resolveKekKeyring(params.env)

  // 3. Adaptive Debounce Coalesce: merge changed delta inside open 10-minute debounce window without losing higher priority
  if (effectiveDebounceSeconds > 0) {
    const pendingDebounced = await params.db
      .prepare(
        `SELECT * FROM job_queue
         WHERE user_id = ?
           AND job_type = ?
           AND status = 'queued'
           AND debounce_until IS NOT NULL
           AND debounce_until > ?
         ORDER BY created_at DESC
         LIMIT 1`
      )
      .bind(params.userId, params.jobType, nowIso)
      .first<BackgroundJobRow>()

    if (pendingDebounced) {
      const mergedPriority = higherJobPriority(pendingDebounced.priority, params.priority)
      const encMergedInput = await encryptCloudJson({
        keyring: keyring.keysByVersion,
        keyVersion: keyring.activeVersion,
        userId: params.userId,
        table: 'job_queue',
        recordId: pendingDebounced.job_id,
        payload: params.inputPayload,
      })

      const mergedRow = await params.db
        .prepare(
          `UPDATE job_queue
           SET priority = ?,
               scope = ?,
               input_hash = ?,
               correlation_id = ?,
               key_version = ?,
               iv = ?,
               enc_input = ?,
               scheduled_for = ?,
               debounce_until = ?,
               base_projection_rev = MAX(base_projection_rev, ?),
               vault_generation = MAX(vault_generation, ?),
               deadline_at = COALESCE(?, deadline_at),
               updated_at = ?
           WHERE job_id = ?
             AND user_id = ?
             AND status = 'queued'
           RETURNING *`
        )
        .bind(
          mergedPriority,
          params.scope,
          params.inputHash,
          params.correlationId,
          encMergedInput.keyVersion,
          encMergedInput.iv,
          encMergedInput.ciphertext,
          scheduledForIso,
          debounceUntilIso,
          params.baseProjectionRev ?? 0,
          params.vaultGeneration ?? 1,
          params.deadlineAt ?? null,
          nowIso,
          pendingDebounced.job_id,
          params.userId
        )
        .first<BackgroundJobRow>()

      if (mergedRow) {
        return { outcome: 'debounced_merged', job: mergedRow }
      }
      // If pendingDebounced transitioned to 'claimed' concurrently, fall through and enqueue a fresh job cleanly.
    }
  }

  // 4. Insert new queued job
  const jobId = `job_${crypto.randomUUID()}`
  const encInput = await encryptCloudJson({
    keyring: keyring.keysByVersion,
    keyVersion: keyring.activeVersion,
    userId: params.userId,
    table: 'job_queue',
    recordId: jobId,
    payload: params.inputPayload,
  })
  const expiresIso = new Date(params.nowMs + JOB_RECORD_TTL_DAYS * 86_400_000).toISOString()

  try {
    const inserted = await params.db
      .prepare(
        `INSERT INTO job_queue (
           job_id, user_id, idempotency_key, job_type, agent_key, priority, status,
           scope, key_version, iv, enc_input, retry_count, created_at,
           base_projection_rev, vault_generation, expires_at,
           correlation_id, input_hash, lease_owner, lease_expires_at,
           attempt_count, next_attempt_at, scheduled_for, debounce_until,
           deadline_at, cancelled_reason, last_heartbeat_at, updated_at
         ) VALUES (
           ?, ?, ?, ?, ?, ?, 'queued',
           ?, ?, ?, ?, 0, ?,
           ?, ?, ?,
           ?, ?, NULL, NULL,
           0, NULL, ?, ?,
           ?, NULL, NULL, ?
         )
         RETURNING *`
      )
      .bind(
        jobId,
        params.userId,
        params.idempotencyKey,
        params.jobType,
        params.agentKey,
        params.priority,
        params.scope,
        encInput.keyVersion,
        encInput.iv,
        encInput.ciphertext,
        nowIso,
        params.baseProjectionRev ?? 0,
        params.vaultGeneration ?? 1,
        expiresIso,
        params.correlationId,
        params.inputHash,
        scheduledForIso,
        debounceUntilIso,
        params.deadlineAt ?? null,
        nowIso
      )
      .first<BackgroundJobRow>()

    if (inserted) {
      return { outcome: 'enqueued', job: inserted }
    }
  } catch (err) {
    const raceExisting = await params.db
      .prepare(`SELECT * FROM job_queue WHERE user_id = ? AND idempotency_key = ?`)
      .bind(params.userId, params.idempotencyKey)
      .first<BackgroundJobRow>()
    if (raceExisting) {
      return { outcome: 'deduplicated_idempotency', job: raceExisting }
    }
    throw err
  }

  throw new Error('Không thể lưu job mới vào job_queue.')
}

export async function recordJobAttempt(params: {
  db: D1Database
  jobId: string
  userId: string
  attemptNo: number
  correlationId: string
  workerId: string
  executionMode: JobAttemptExecutionMode
  provider?: string | null
  modelId?: string | null
  outcome: JobAttemptOutcome
  errorCode?: string | null
  startedAtIso: string
  finishedAtMs: number
}): Promise<void> {
  const finishedAtIso = new Date(params.finishedAtMs).toISOString()
  const startedMs = Date.parse(params.startedAtIso)
  const durationMs = Number.isFinite(startedMs) ? Math.max(0, params.finishedAtMs - startedMs) : 0
  const expiresAtIso = new Date(params.finishedAtMs + JOB_ATTEMPT_TTL_DAYS * 86_400_000).toISOString()

  await params.db
    .prepare(
      `INSERT INTO job_attempts (
         attempt_id, job_id, user_id, attempt_no, correlation_id, worker_id,
         execution_mode, provider, model_id, outcome, error_code,
         duration_ms, started_at, finished_at, expires_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id, attempt_no) DO NOTHING`
    )
    .bind(
      `att_${crypto.randomUUID()}`,
      params.jobId,
      params.userId,
      params.attemptNo,
      params.correlationId,
      params.workerId,
      params.executionMode,
      params.provider ?? null,
      params.modelId ?? null,
      params.outcome,
      params.errorCode ?? null,
      durationMs,
      params.startedAtIso,
      finishedAtIso,
      expiresAtIso
    )
    .run()
}

export async function markExpiredJobs(params: {
  db: D1Database
  userId?: string
  nowMs: number
}): Promise<number> {
  const nowIso = new Date(params.nowMs).toISOString()
  const res = params.userId
    ? await params.db
        .prepare(
          `UPDATE job_queue
           SET status = 'expired',
               error_code = 'DEADLINE_EXPIRED',
               error_message = 'Job đã quá deadline trước khi xử lý.',
               lease_owner = NULL,
               lease_expires_at = NULL,
               completed_at = ?,
               updated_at = ?
           WHERE user_id = ?
             AND status IN ('queued', 'triggered', 'retry_wait', 'deferred')
             AND deadline_at IS NOT NULL
             AND deadline_at <= ?`
        )
        .bind(nowIso, nowIso, params.userId, nowIso)
        .run()
    : await params.db
        .prepare(
          `UPDATE job_queue
           SET status = 'expired',
               error_code = 'DEADLINE_EXPIRED',
               error_message = 'Job đã quá deadline trước khi xử lý.',
               lease_owner = NULL,
               lease_expires_at = NULL,
               completed_at = ?,
               updated_at = ?
           WHERE status IN ('queued', 'triggered', 'retry_wait', 'deferred')
             AND deadline_at IS NOT NULL
             AND deadline_at <= ?`
        )
        .bind(nowIso, nowIso, nowIso)
        .run()
  return Number(res.meta?.changes ?? 0)
}

export async function reclaimExpiredLeases(params: {
  db: D1Database
  userId?: string
  workerId: string
  nowMs: number
}): Promise<{ reclaimedToRetry: number; deadLettered: number }> {
  const nowIso = new Date(params.nowMs).toISOString()
  const staleRows = params.userId
    ? await params.db
        .prepare(
          `SELECT * FROM job_queue
           WHERE user_id = ?
             AND status = 'claimed'
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= ?`
        )
        .bind(params.userId, nowIso)
        .all<BackgroundJobRow>()
    : await params.db
        .prepare(
          `SELECT * FROM job_queue
           WHERE status = 'claimed'
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= ?`
        )
        .bind(nowIso)
        .all<BackgroundJobRow>()

  let reclaimedToRetry = 0
  let deadLettered = 0

  for (const row of staleRows.results ?? []) {
    const policyRow = await params.db
      .prepare(`SELECT * FROM budget_policies WHERE user_id = ?`)
      .bind(row.user_id)
      .first<BudgetPolicyRow>()

    let maxRetries: number
    let policyInvalid = false
    try {
      maxRetries = resolveValidatedMaxRetriesFromPolicyRow(policyRow, { allowDefaultWhenMissing: true })
    } catch {
      // Fail closed on corrupted/invalid policy: do not allow any retries
      policyInvalid = true
      maxRetries = 0
    }

    // Release any stuck budget reservation tied to this crashed attempt
    await params.db
      .prepare(
        `UPDATE budget_reservations
         SET status = 'released'
         WHERE user_id = ? AND job_id = ? AND status = 'reserved'`
      )
      .bind(row.user_id, row.job_id)
      .run()

    const exhausted = policyInvalid || row.retry_count >= maxRetries
    if (exhausted) {
      const deadLetterCode = policyInvalid ? 'FAIL_CLOSED_POLICY_INVALID' : 'LEASE_EXPIRED_MAX_RETRIES'
      const deadLetterMsg = policyInvalid
        ? 'Chính sách retry trong D1 không hợp lệ; dừng job an toàn (fail closed).'
        : 'Worker hết hạn lease và vượt quá số lần thử lại.'
      const dlqRes = await params.db
        .prepare(
          `UPDATE job_queue
           SET status = 'failed',
               lease_owner = NULL,
               lease_expires_at = NULL,
               error_code = ?,
               error_message = ?,
               completed_at = ?,
               updated_at = ?
           WHERE job_id = ?
             AND status = 'claimed'
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= ?`
        )
        .bind(deadLetterCode, deadLetterMsg, nowIso, nowIso, row.job_id, nowIso)
        .run()
      if ((dlqRes.meta?.changes ?? 0) === 1) {
        deadLettered += 1
        await recordJobAttempt({
          db: params.db,
          jobId: row.job_id,
          userId: row.user_id,
          attemptNo: Math.max(1, row.attempt_count),
          correlationId: row.correlation_id,
          workerId: row.lease_owner ?? params.workerId,
          executionMode: 'system',
          outcome: 'lease_expired',
          errorCode: deadLetterCode,
          startedAtIso: row.started_at ?? row.updated_at ?? nowIso,
          finishedAtMs: params.nowMs,
        })
      }
    } else {
      const nextRetry = row.retry_count + 1
      const recoverRes = await params.db
        .prepare(
          `UPDATE job_queue
           SET status = 'retry_wait',
               retry_count = ?,
               next_attempt_at = ?,
               next_run_at = ?,
               lease_owner = NULL,
               lease_expires_at = NULL,
               error_code = 'WORKER_LEASE_EXPIRED',
               error_message = 'Worker giữ lease không phản hồi; job được phục hồi để thử lại.',
               updated_at = ?
           WHERE job_id = ?
             AND status = 'claimed'
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= ?`
        )
        .bind(nextRetry, nowIso, nowIso, nowIso, row.job_id, nowIso)
        .run()
      if ((recoverRes.meta?.changes ?? 0) === 1) {
        reclaimedToRetry += 1
        await recordJobAttempt({
          db: params.db,
          jobId: row.job_id,
          userId: row.user_id,
          attemptNo: Math.max(1, row.attempt_count),
          correlationId: row.correlation_id,
          workerId: row.lease_owner ?? params.workerId,
          executionMode: 'system',
          outcome: 'lease_expired',
          errorCode: 'WORKER_LEASE_EXPIRED',
          startedAtIso: row.started_at ?? row.updated_at ?? nowIso,
          finishedAtMs: params.nowMs,
        })
      }
    }
  }

  return { reclaimedToRetry, deadLettered }
}

export async function claimNextDueJob(params: {
  db: D1Database
  workerId: string
  leaseTtlMs?: number
  userId?: string
  allowedJobTypes?: readonly string[]
  excludeJobTypes?: readonly string[]
  excludePriorities?: readonly JobPriority[]
  excludeJobIds?: readonly string[]
  nowMs: number
}): Promise<BackgroundJobRow | null> {
  const nowIso = new Date(params.nowMs).toISOString()
  const leaseExpiresIso = new Date(params.nowMs + (params.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS)).toISOString()

  const whereClauses: string[] = [
    `(
      (status IN ('queued', 'triggered') AND (scheduled_for = '' OR scheduled_for <= ?))
      OR (status = 'retry_wait' AND COALESCE(next_attempt_at, next_run_at, scheduled_for) <= ?)
      OR (status = 'claimed' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
    )`,
    `(deadline_at IS NULL OR deadline_at > ?)`,
  ]
  const selectBindings: unknown[] = [nowIso, nowIso, nowIso, nowIso]

  if (params.userId) {
    whereClauses.push(`user_id = ?`)
    selectBindings.push(params.userId)
  }
  if (params.allowedJobTypes && params.allowedJobTypes.length > 0) {
    whereClauses.push(`job_type IN (${params.allowedJobTypes.map(() => '?').join(', ')})`)
    selectBindings.push(...params.allowedJobTypes)
  }
  if (params.excludeJobTypes && params.excludeJobTypes.length > 0) {
    whereClauses.push(`job_type NOT IN (${params.excludeJobTypes.map(() => '?').join(', ')})`)
    selectBindings.push(...params.excludeJobTypes)
  }
  if (params.excludePriorities && params.excludePriorities.length > 0) {
    whereClauses.push(`priority NOT IN (${params.excludePriorities.map(() => '?').join(', ')})`)
    selectBindings.push(...params.excludePriorities)
  }
  if (params.excludeJobIds && params.excludeJobIds.length > 0) {
    whereClauses.push(`job_id NOT IN (${params.excludeJobIds.map(() => '?').join(', ')})`)
    selectBindings.push(...params.excludeJobIds)
  }

  const sql = `
    UPDATE job_queue
    SET status = 'claimed',
        lease_owner = ?,
        lease_expires_at = ?,
        attempt_count = attempt_count + 1,
        started_at = COALESCE(started_at, ?),
        last_heartbeat_at = ?,
        updated_at = ?
    WHERE job_id = (
      SELECT job_id
      FROM job_queue
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY
        CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END ASC,
        COALESCE(NULLIF(scheduled_for, ''), next_attempt_at, next_run_at, created_at) ASC,
        created_at ASC
      LIMIT 1
    )
    AND (
      status IN ('queued', 'triggered', 'retry_wait')
      OR (status = 'claimed' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
    )
    RETURNING *
  `

  const row = await params.db
    .prepare(sql)
    .bind(params.workerId, leaseExpiresIso, nowIso, nowIso, nowIso, ...selectBindings, nowIso)
    .first<BackgroundJobRow>()

  return row ?? null
}

export async function renewJobLease(params: {
  db: D1Database
  jobId: string
  workerId: string
  leaseTtlMs?: number
  nowMs: number
}): Promise<boolean> {
  const nowIso = new Date(params.nowMs).toISOString()
  const leaseExpiresIso = new Date(params.nowMs + (params.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS)).toISOString()
  const res = await params.db
    .prepare(
      `UPDATE job_queue
       SET lease_expires_at = ?, last_heartbeat_at = ?, updated_at = ?
       WHERE job_id = ? AND status = 'claimed' AND lease_owner = ?`
    )
    .bind(leaseExpiresIso, nowIso, nowIso, params.jobId, params.workerId)
    .run()
  return Number(res.meta?.changes ?? 0) === 1
}

export async function completeClaimedJob(params: {
  db: D1Database
  env: GatewayEnv
  job: BackgroundJobRow
  workerId: string
  executionMode: JobAttemptExecutionMode
  provider?: string | null
  modelId?: string | null
  outputPayload: Record<string, unknown>
  startedAtIso: string
  nowMs: number
}): Promise<{ transitioned: boolean }> {
  const nowIso = new Date(params.nowMs).toISOString()
  const keyring = resolveKekKeyring(params.env)
  const encOutput = await encryptCloudJson({
    keyring: keyring.keysByVersion,
    keyVersion: keyring.activeVersion,
    userId: params.job.user_id,
    table: 'job_queue',
    recordId: params.job.job_id,
    payload: params.outputPayload,
  })

  const res = await params.db
    .prepare(
      `UPDATE job_queue
       SET status = 'completed',
           model_id = COALESCE(?, model_id),
           key_version = ?,
           iv = ?,
           enc_output = ?,
           lease_owner = NULL,
           lease_expires_at = NULL,
           error_code = NULL,
           error_message = NULL,
           completed_at = ?,
           updated_at = ?
       WHERE job_id = ?
         AND status = 'claimed'
         AND lease_owner = ?`
    )
    .bind(
      params.modelId ?? null,
      encOutput.keyVersion,
      encOutput.iv,
      encOutput.ciphertext,
      nowIso,
      nowIso,
      params.job.job_id,
      params.workerId
    )
    .run()

  if (Number(res.meta?.changes ?? 0) !== 1) {
    return { transitioned: false }
  }

  await recordJobAttempt({
    db: params.db,
    jobId: params.job.job_id,
    userId: params.job.user_id,
    attemptNo: Math.max(1, params.job.attempt_count),
    correlationId: params.job.correlation_id,
    workerId: params.workerId,
    executionMode: params.executionMode,
    provider: params.provider ?? null,
    modelId: params.modelId ?? null,
    outcome: 'completed',
    startedAtIso: params.startedAtIso,
    finishedAtMs: params.nowMs,
  })

  return { transitioned: true }
}

export async function scheduleRetryForClaimedJob(params: {
  db: D1Database
  job: BackgroundJobRow
  workerId: string
  executionMode: JobAttemptExecutionMode
  provider?: string | null
  modelId?: string | null
  errorCode: string
  errorMessage: string
  maxRetriesPerJob?: number
  jitterMs?: number
  startedAtIso: string
  nowMs: number
}): Promise<{ transitioned: boolean; finalStatus: 'retry_wait' | 'failed'; nextAttemptAt: string | null }> {
  const nowIso = new Date(params.nowMs).toISOString()
  let maxRetries: number
  try {
    maxRetries = validateAndClampRetryLimit(params.maxRetriesPerJob)
  } catch {
    maxRetries = 0
  }
  const nextRetry = params.job.retry_count + 1

  if (nextRetry > maxRetries) {
    const res = await params.db
      .prepare(
        `UPDATE job_queue
         SET status = 'failed',
             retry_count = ?,
             lease_owner = NULL,
             lease_expires_at = NULL,
             error_code = 'MAX_RETRIES_EXCEEDED',
             error_message = ?,
             completed_at = ?,
             updated_at = ?
         WHERE job_id = ? AND status = 'claimed' AND lease_owner = ?`
      )
      .bind(
        nextRetry,
        `${params.errorCode}: ${params.errorMessage}`.slice(0, 240),
        nowIso,
        nowIso,
        params.job.job_id,
        params.workerId
      )
      .run()

    if (Number(res.meta?.changes ?? 0) === 1) {
      await recordJobAttempt({
        db: params.db,
        jobId: params.job.job_id,
        userId: params.job.user_id,
        attemptNo: Math.max(1, params.job.attempt_count),
        correlationId: params.job.correlation_id,
        workerId: params.workerId,
        executionMode: params.executionMode,
        provider: params.provider ?? null,
        modelId: params.modelId ?? null,
        outcome: 'failed',
        errorCode: 'MAX_RETRIES_EXCEEDED',
        startedAtIso: params.startedAtIso,
        finishedAtMs: params.nowMs,
      })
      return { transitioned: true, finalStatus: 'failed', nextAttemptAt: null }
    }
    return { transitioned: false, finalStatus: 'failed', nextAttemptAt: null }
  }

  const backoffMs = computeRetryBackoffMs(nextRetry, params.jitterMs ?? 0)
  const nextAttemptIso = new Date(params.nowMs + backoffMs).toISOString()
  const res = await params.db
    .prepare(
      `UPDATE job_queue
       SET status = 'retry_wait',
           retry_count = ?,
           next_attempt_at = ?,
           next_run_at = ?,
           lease_owner = NULL,
           lease_expires_at = NULL,
           error_code = ?,
           error_message = ?,
           updated_at = ?
       WHERE job_id = ? AND status = 'claimed' AND lease_owner = ?`
    )
    .bind(
      nextRetry,
      nextAttemptIso,
      nextAttemptIso,
      params.errorCode,
      params.errorMessage.slice(0, 240),
      nowIso,
      params.job.job_id,
      params.workerId
    )
    .run()

  if (Number(res.meta?.changes ?? 0) === 1) {
    await recordJobAttempt({
      db: params.db,
      jobId: params.job.job_id,
      userId: params.job.user_id,
      attemptNo: Math.max(1, params.job.attempt_count),
      correlationId: params.job.correlation_id,
      workerId: params.workerId,
      executionMode: params.executionMode,
      provider: params.provider ?? null,
      modelId: params.modelId ?? null,
      outcome: 'retry_wait',
      errorCode: params.errorCode,
      startedAtIso: params.startedAtIso,
      finishedAtMs: params.nowMs,
    })
    return { transitioned: true, finalStatus: 'retry_wait', nextAttemptAt: nextAttemptIso }
  }

  return { transitioned: false, finalStatus: 'retry_wait', nextAttemptAt: nextAttemptIso }
}

export async function settleClaimedJobTerminalOrDefer(params: {
  db: D1Database
  job: BackgroundJobRow
  workerId: string
  targetStatus: 'deferred' | 'failed' | 'cancelled' | 'expired'
  executionMode: JobAttemptExecutionMode
  provider?: string | null
  modelId?: string | null
  errorCode: string
  errorMessage: string
  cancelledReason?: string | null
  nextAttemptAt?: string | null
  startedAtIso: string
  nowMs: number
}): Promise<{ transitioned: boolean }> {
  const nowIso = new Date(params.nowMs).toISOString()
  const isTerminal =
    params.targetStatus === 'failed' ||
    params.targetStatus === 'cancelled' ||
    params.targetStatus === 'expired'

  const res = await params.db
    .prepare(
      `UPDATE job_queue
       SET status = ?,
           lease_owner = NULL,
           lease_expires_at = NULL,
           next_attempt_at = ?,
           next_run_at = ?,
           error_code = ?,
           error_message = ?,
           cancelled_reason = COALESCE(?, cancelled_reason),
           completed_at = CASE WHEN ? = 1 THEN ? ELSE completed_at END,
           updated_at = ?
       WHERE job_id = ? AND status = 'claimed' AND lease_owner = ?`
    )
    .bind(
      params.targetStatus,
      params.nextAttemptAt ?? null,
      params.nextAttemptAt ?? null,
      params.errorCode,
      params.errorMessage.slice(0, 240),
      params.cancelledReason ?? null,
      isTerminal ? 1 : 0,
      nowIso,
      nowIso,
      params.job.job_id,
      params.workerId
    )
    .run()

  if (Number(res.meta?.changes ?? 0) !== 1) {
    return { transitioned: false }
  }

  await recordJobAttempt({
    db: params.db,
    jobId: params.job.job_id,
    userId: params.job.user_id,
    attemptNo: Math.max(1, params.job.attempt_count),
    correlationId: params.job.correlation_id,
    workerId: params.workerId,
    executionMode: params.executionMode,
    provider: params.provider ?? null,
    modelId: params.modelId ?? null,
    outcome: params.targetStatus,
    errorCode: params.errorCode,
    startedAtIso: params.startedAtIso,
    finishedAtMs: params.nowMs,
  })

  return { transitioned: true }
}

export async function cancelJobById(params: {
  db: D1Database
  userId: string
  jobId: string
  reason: 'user_cancelled' | 'scope_revoked' | 'emergency_stop'
  nowMs: number
}): Promise<{ cancelled: boolean; previousStatus?: JobStatus }> {
  const existing = await params.db
    .prepare(`SELECT status FROM job_queue WHERE job_id = ? AND user_id = ?`)
    .bind(params.jobId, params.userId)
    .first<{ status: JobStatus }>()
  if (!existing) {
    return { cancelled: false }
  }

  const nowIso = new Date(params.nowMs).toISOString()

  if (
    existing.status === 'queued' ||
    existing.status === 'triggered' ||
    existing.status === 'retry_wait' ||
    existing.status === 'deferred' ||
    existing.status === 'idle'
  ) {
    const res = await params.db
      .prepare(
        `UPDATE job_queue
         SET status = 'cancelled',
             cancelled_reason = ?,
             error_code = 'JOB_CANCELLED',
             error_message = ?,
             lease_owner = NULL,
             lease_expires_at = NULL,
             completed_at = ?,
             updated_at = ?
         WHERE job_id = ?
           AND user_id = ?
           AND status IN ('queued', 'triggered', 'retry_wait', 'deferred', 'idle')`
      )
      .bind(
        params.reason,
        `Job bị hủy (${params.reason}).`,
        nowIso,
        nowIso,
        params.jobId,
        params.userId
      )
      .run()
    return {
      cancelled: Number(res.meta?.changes ?? 0) === 1,
      previousStatus: existing.status,
    }
  }

  if (
    existing.status === 'claimed' ||
    existing.status === 'validating' ||
    existing.status === 'gathering' ||
    existing.status === 'gathering_context' ||
    existing.status === 'planning' ||
    existing.status === 'executing'
  ) {
    // Flag in-flight job so Worker's Mid-Flight Guard aborts commit cleanly and marks cancelled
    const res = await params.db
      .prepare(
        `UPDATE job_queue
         SET cancelled_reason = ?,
             updated_at = ?
         WHERE job_id = ? AND user_id = ?`
      )
      .bind(params.reason, nowIso, params.jobId, params.userId)
      .run()
    return {
      cancelled: Number(res.meta?.changes ?? 0) === 1,
      previousStatus: existing.status,
    }
  }

  return { cancelled: false, previousStatus: existing.status }
}

export async function requeueDeferredJobs(params: {
  db: D1Database
  userId?: string
  nowMs: number
}): Promise<number> {
  const nowIso = new Date(params.nowMs).toISOString()
  // Exclude PERMISSION_SCOPE_REVOKED and BUDGET/EMERGENCY_STOP if still stopped; Orchestrator/Scheduler re-validates after wake.
  const baseSql = `
    UPDATE job_queue
    SET status = 'queued',
        scheduled_for = ?,
        error_code = NULL,
        error_message = NULL,
        updated_at = ?
    WHERE status = 'deferred'
      AND (cancelled_reason IS NULL)
      AND COALESCE(error_code, '') != 'PERMISSION_SCOPE_REVOKED'
      AND (deadline_at IS NULL OR deadline_at > ?)
      AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
      AND NOT EXISTS (
        SELECT 1 FROM agent_state ast
        WHERE ast.user_id = job_queue.user_id
          AND ast.agent_key IN ('*', job_queue.agent_key)
          AND ast.mode IN ('emergency_stop', 'paused', 'safe_mode')
      )
      ${params.userId ? 'AND user_id = ?' : ''}
  `
  const stmt = params.db.prepare(baseSql)
  const res = params.userId
    ? await stmt.bind(nowIso, nowIso, nowIso, nowIso, params.userId).run()
    : await stmt.bind(nowIso, nowIso, nowIso, nowIso).run()
  return Number(res.meta?.changes ?? 0)
}

export async function getJobAttemptsForJob(params: {
  db: D1Database
  userId: string
  jobId: string
}): Promise<JobAttemptRow[]> {
  const res = await params.db
    .prepare(
      `SELECT * FROM job_attempts
       WHERE job_id = ? AND user_id = ?
       ORDER BY attempt_no ASC`
    )
    .bind(params.jobId, params.userId)
    .all<JobAttemptRow>()
  return res.results ?? []
}

export async function listBackgroundJobsForUser(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  status?: JobStatus
  limit?: number
}): Promise<
  Array<{
    jobId: string
    jobType: string
    agentKey: string
    priority: JobPriority
    status: JobStatus
    scope: string
    attemptCount: number
    retryCount: number
    scheduledFor: string
    debounceUntil: string | null
    nextAttemptAt: string | null
    deadlineAt: string | null
    cancelledReason: string | null
    errorCode: string | null
    errorMessage: string | null
    createdAt: string
    updatedAt: string
    completedAt: string | null
    output?: AiPlanOutput | Record<string, unknown> | null
  }>
> {
  const limit = Math.min(50, Math.max(1, params.limit ?? 20))
  const rows = params.status
    ? await params.db
        .prepare(
          `SELECT * FROM job_queue
           WHERE user_id = ? AND status = ?
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .bind(params.userId, params.status, limit)
        .all<BackgroundJobRow>()
    : await params.db
        .prepare(
          `SELECT * FROM job_queue
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .bind(params.userId, limit)
        .all<BackgroundJobRow>()

  const keyring = resolveKekKeyring(params.env)
  const items = []
  for (const row of rows.results ?? []) {
    let output: AiPlanOutput | Record<string, unknown> | null = null
    if (row.status === 'completed' && row.key_version && row.iv && row.enc_output) {
      output = await decryptCloudJson<AiPlanOutput | Record<string, unknown>>({
        keyring: keyring.keysByVersion,
        envelope: {
          keyVersion: row.key_version,
          iv: row.iv,
          ciphertext: row.enc_output,
        },
        userId: params.userId,
        table: 'job_queue',
        recordId: row.job_id,
      })
    }
    items.push({
      jobId: row.job_id,
      jobType: row.job_type,
      agentKey: row.agent_key,
      priority: row.priority,
      status: row.status,
      scope: row.scope,
      attemptCount: row.attempt_count,
      retryCount: row.retry_count,
      scheduledFor: row.scheduled_for,
      debounceUntil: row.debounce_until,
      nextAttemptAt: row.next_attempt_at,
      deadlineAt: row.deadline_at,
      cancelledReason: row.cancelled_reason,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      output,
    })
  }
  return items
}

export async function purgeExpiredJobHistory(params: {
  db: D1Database
  nowMs: number
  batchLimit?: number
}): Promise<{ attemptsDeleted: number; noncesDeleted: number; reservationsDeleted: number }> {
  const nowIso = new Date(params.nowMs).toISOString()
  const limit = Math.min(500, Math.max(10, params.batchLimit ?? 500))

  const att = await params.db
    .prepare(
      `DELETE FROM job_attempts
       WHERE attempt_id IN (
         SELECT attempt_id FROM job_attempts WHERE expires_at <= ? LIMIT ?
       )`
    )
    .bind(nowIso, limit)
    .run()

  const nonces = await params.db
    .prepare(
      `DELETE FROM auth_nonces
       WHERE rowid IN (
         SELECT rowid FROM auth_nonces WHERE expires_at <= ? LIMIT ?
       )`
    )
    .bind(nowIso, limit)
    .run()

  const resv = await params.db
    .prepare(
      `DELETE FROM budget_reservations
       WHERE reservation_id IN (
         SELECT reservation_id FROM budget_reservations
         WHERE status IN ('settled', 'released') AND expires_at <= ?
         LIMIT ?
       )`
    )
    .bind(nowIso, limit)
    .run()

  return {
    attemptsDeleted: Number(att.meta?.changes ?? 0),
    noncesDeleted: Number(nonces.meta?.changes ?? 0),
    reservationsDeleted: Number(resv.meta?.changes ?? 0),
  }
}

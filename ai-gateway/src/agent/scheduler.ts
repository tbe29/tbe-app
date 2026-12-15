import { CostGovernorError, assertAgentStateAllowsExecution, getDateAndMonthInTimezone } from '../cost/costGovernor.ts'
import type { AiProvider, GatewayEnv, JobPriority } from '../types.ts'
import type { PushSyncEnvelopePayload } from '../workspace/workspaceStore.ts'
import { DETERMINISTIC_ONLY_JOB_TYPES } from './deterministicRules.ts'
import {
  claimNextDueJob,
  computeInputHash,
  DEFAULT_DEBOUNCE_SECONDS,
  enqueueJob,
  markExpiredJobs,
  reclaimExpiredLeases,
  requeueDeferredJobs,
  type EnqueueOutcome,
} from './jobQueueStore.ts'
import { executeClaimedJob, type RedactedStructuredLog } from './orchestrator.ts'

export const CRON_ADAPTIVE_DISPATCH = '*/15 * * * *'
export const CRON_DAILY_MAINTENANCE = '0 17 * * *'
export const CRON_WEEKLY_REVIEW = '0 12 * * 0'

export const MAX_DETERMINISTIC_JOBS_PER_CRON = 2
export const MAX_LLM_JOBS_PER_CRON = 1

export interface CronScheduleMetadata {
  cron: string
  utcDescription: string
  ictDescription: string
}

export const SUPPORTED_CRON_SCHEDULES: readonly CronScheduleMetadata[] = [
  {
    cron: CRON_ADAPTIVE_DISPATCH,
    utcDescription: 'Every 15 minutes UTC (:00, :15, :30, :45)',
    ictDescription: 'Mỗi 15 phút Asia/Ho_Chi_Minh (UTC+7)',
  },
  {
    cron: CRON_DAILY_MAINTENANCE,
    utcDescription: 'Daily at 17:00 UTC',
    ictDescription: 'Hàng ngày lúc 00:00 Asia/Ho_Chi_Minh (nửa đêm ICT)',
  },
  {
    cron: CRON_WEEKLY_REVIEW,
    utcDescription: 'Every Sunday at 12:00 UTC',
    ictDescription: 'Chủ Nhật hàng tuần lúc 19:00 Asia/Ho_Chi_Minh (ICT)',
  },
]

export interface CronDispatchResult {
  cron: string
  workerId: string
  expiredCount: number
  reclaimedToRetry: number
  deadLettered: number
  requeuedDeferred: number
  enqueuedScheduledJobs: number
  claimedJobs: number
  deterministicExecuted: number
  llmExecuted: number
  completedJobs: number
  deferredJobs: number
  retryWaitJobs: number
  failedJobs: number
  cancelledJobs: number
  skippedDueToBatchLimit: boolean
  elapsedMs: number
  logs: RedactedStructuredLog[]
}

export async function enqueueSyncDeltaAfterPush(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  envelope: PushSyncEnvelopePayload
  nowMs: number
}): Promise<{ outcome: EnqueueOutcome; jobId: string; scheduledFor: string; priority: JobPriority }> {
  const { dateKey } = getDateAndMonthInTimezone(params.nowMs, params.envelope.timezone)
  const openUrgentTask = (params.envelope.taskRefs ?? []).some(
    (t) => !t.completed && typeof t.dueDate === 'string' && t.dueDate <= dateKey
  )
  const priority: JobPriority = openUrgentTask ? 'P1' : 'P2'

  // Hash ONLY non-forbidden granted workspace delta fields
  const grantedSet = new Set(params.envelope.grantedScopes.map((s) => s.toLowerCase()))
  const hashBasis = {
    grantedScopes: Array.from(grantedSet).sort(),
    contextProfile: {
      focusGoals: grantedSet.has('goals') ? (params.envelope.contextProfile?.focusGoals ?? []) : [],
      studySubjects: grantedSet.has('study_notes') ? (params.envelope.contextProfile?.studySubjects ?? []) : [],
      tftFocusAreas: grantedSet.has('tft') ? (params.envelope.contextProfile?.tftFocusAreas ?? []) : [],
    },
    taskRefs: grantedSet.has('tasks') ? (params.envelope.taskRefs ?? []) : [],
    studyNotesMeta: grantedSet.has('study_notes')
      ? (params.envelope.studyNotes ?? []).map((n) => ({
          noteId: n.noteId,
          contentOptIn: n.contentOptIn,
          sourceUpdatedAt: n.sourceUpdatedAt,
        }))
      : [],
    progressDate: grantedSet.has('progress') ? params.envelope.progressSnapshot?.snapshotDate ?? null : null,
  }
  const inputHash = await computeInputHash(hashBasis)

  const res = await enqueueJob({
    db: params.db,
    env: params.env,
    userId: params.userId,
    idempotencyKey: `sync_delta:${params.envelope.idempotencyKey}`,
    correlationId: `corr_sync_${params.envelope.sourceRevision}`,
    jobType: 'sync_delta_evaluate',
    agentKey: 'quest_master',
    priority,
    scope: Array.from(grantedSet).join(',') || 'synthetic',
    inputHash,
    inputPayload: {
      trigger: 'sync_push',
      sourceRevision: params.envelope.sourceRevision,
    },
    debounceSeconds: DEFAULT_DEBOUNCE_SECONDS,
    baseProjectionRev: params.envelope.sourceRevision,
    vaultGeneration: params.envelope.vaultGeneration,
    nowMs: params.nowMs,
  })

  return {
    outcome: res.outcome,
    jobId: res.job.job_id,
    scheduledFor: res.job.scheduled_for,
    priority: res.job.priority,
  }
}

export async function enqueueSecurityRevokeCleanupJob(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  scopeKey: string
  nowMs: number
}): Promise<{ jobId: string }> {
  const inputHash = await computeInputHash({
    action: 'security_revoke_cleanup',
    userId: params.userId,
    scopeKey: params.scopeKey,
    ts: params.nowMs,
  })
  const res = await enqueueJob({
    db: params.db,
    env: params.env,
    userId: params.userId,
    idempotencyKey: `sec_revoke:${params.scopeKey}:${params.nowMs}:${crypto.randomUUID().slice(0, 8)}`,
    correlationId: `corr_revoke_${params.scopeKey}`,
    jobType: 'security_revoke_cleanup',
    agentKey: 'quest_master',
    priority: 'P0',
    scope: 'system',
    inputHash,
    inputPayload: {
      revokedScope: params.scopeKey,
      deterministicOnly: true,
    },
    debounceSeconds: 0,
    allowHashDedup: false,
    nowMs: params.nowMs,
  })
  return { jobId: res.job.job_id }
}

async function enqueueDailyScheduledJobs(params: {
  db: D1Database
  env: GatewayEnv
  scheduledTimeMs: number
  nowMs: number
}): Promise<number> {
  const { dateKey } = getDateAndMonthInTimezone(params.scheduledTimeMs, 'Asia/Ho_Chi_Minh')
  let enqueuedCount = 0

  // Enqueue 1 P3 deterministic maintenance_retention job for the day (idempotent per ICT day)
  const maintHash = await computeInputHash({ kind: 'maintenance_retention', dateKey })
  const maintRes = await enqueueJob({
    db: params.db,
    env: params.env,
    userId: 'system_maintenance',
    idempotencyKey: `maint_${dateKey}`,
    correlationId: `corr_maint_${dateKey}`,
    jobType: 'maintenance_retention',
    agentKey: 'quest_master',
    priority: 'P3',
    scope: 'system',
    inputHash: maintHash,
    inputPayload: { dateKey, deterministicOnly: true },
    debounceSeconds: 0,
    nowMs: params.nowMs,
  })
  if (maintRes.outcome === 'enqueued') enqueuedCount += 1

  // Enqueue quest_daily_plan for active users with tasks/goals permission granted (bounded batch <= 25 users)
  const activeUsers = await params.db
    .prepare(
      `SELECT DISTINCT u.user_id
       FROM users u
       INNER JOIN data_permission_grants dpg
         ON dpg.user_id = u.user_id
       WHERE u.status = 'active'
         AND dpg.scope_key IN ('tasks', 'goals')
         AND dpg.granted = 1
         AND dpg.revoked_at IS NULL
       LIMIT 25`
    )
    .all<{ user_id: string }>()

  const endOfIctDayMs = Date.parse(`${dateKey}T16:59:59.000Z`) + 86_400_000
  const deadlineIso = new Date(
    Math.max(params.nowMs + 12 * 3_600_000, Number.isFinite(endOfIctDayMs) ? endOfIctDayMs : params.nowMs + 86_400_000)
  ).toISOString()

  for (const row of activeUsers.results ?? []) {
    const hash = await computeInputHash({ kind: 'quest_daily_plan', userId: row.user_id, dateKey })
    const res = await enqueueJob({
      db: params.db,
      env: params.env,
      userId: row.user_id,
      idempotencyKey: `daily_plan:${dateKey}`,
      correlationId: `corr_daily_${dateKey}`,
      jobType: 'quest_daily_plan',
      agentKey: 'quest_master',
      priority: 'P2',
      scope: 'tasks,goals',
      inputHash: hash,
      inputPayload: {
        instruction: `Lập kế hoạch Quest ngắn gọn cho ngày ${dateKey}`,
        dateKey,
      },
      debounceSeconds: 0,
      deadlineAt: deadlineIso,
      nowMs: params.nowMs,
    })
    if (res.outcome === 'enqueued') enqueuedCount += 1
  }

  return enqueuedCount
}

async function enqueueWeeklyScheduledJobs(params: {
  db: D1Database
  env: GatewayEnv
  scheduledTimeMs: number
  nowMs: number
}): Promise<number> {
  const { dateKey } = getDateAndMonthInTimezone(params.scheduledTimeMs, 'Asia/Ho_Chi_Minh')
  let enqueuedCount = 0

  const activeUsers = await params.db
    .prepare(
      `SELECT DISTINCT u.user_id
       FROM users u
       INNER JOIN data_permission_grants dpg
         ON dpg.user_id = u.user_id
       WHERE u.status = 'active'
         AND dpg.scope_key = 'progress'
         AND dpg.granted = 1
         AND dpg.revoked_at IS NULL
       LIMIT 25`
    )
    .all<{ user_id: string }>()

  for (const row of activeUsers.results ?? []) {
    const hash = await computeInputHash({ kind: 'weekly_review_digest', userId: row.user_id, dateKey })
    const res = await enqueueJob({
      db: params.db,
      env: params.env,
      userId: row.user_id,
      idempotencyKey: `weekly_review:${dateKey}`,
      correlationId: `corr_weekly_${dateKey}`,
      jobType: 'weekly_review_digest',
      agentKey: 'review_agent',
      priority: 'P3',
      scope: 'progress',
      inputHash: hash,
      inputPayload: {
        instruction: `Tổng kết tiến độ tuần kết thúc ngày ${dateKey}`,
        weekEndDateKey: dateKey,
      },
      debounceSeconds: 0,
      nowMs: params.nowMs,
    })
    if (res.outcome === 'enqueued') enqueuedCount += 1
  }

  return enqueuedCount
}

export async function runCronDispatchTick(params: {
  cron: string
  scheduledTimeMs: number
  env: GatewayEnv
  nowMs?: number
  maxWallMs?: number
  providerOverride?: AiProvider
}): Promise<CronDispatchResult> {
  const startWallMs = Date.now()
  const nowMs = params.nowMs ?? params.scheduledTimeMs
  const maxWallMs = params.maxWallMs ?? 1500
  const workerId = `cron_${crypto.randomUUID()}`

  // Global environment Emergency Stop blocks ALL cron dispatch immediately (fail closed)
  try {
    await assertAgentStateAllowsExecution({
      db: params.env.DB,
      env: params.env,
      userId: '__global__',
      agentKey: '*',
      nowMs,
    })
  } catch (err) {
    if (err instanceof CostGovernorError && err.code === 'EMERGENCY_STOP_ACTIVE') {
      return {
        cron: params.cron,
        workerId,
        expiredCount: 0,
        reclaimedToRetry: 0,
        deadLettered: 0,
        requeuedDeferred: 0,
        enqueuedScheduledJobs: 0,
        claimedJobs: 0,
        deterministicExecuted: 0,
        llmExecuted: 0,
        completedJobs: 0,
        deferredJobs: 0,
        retryWaitJobs: 0,
        failedJobs: 0,
        cancelledJobs: 0,
        skippedDueToBatchLimit: false,
        elapsedMs: Math.max(0, Date.now() - startWallMs),
        logs: [],
      }
    }
  }

  let enqueuedScheduledJobs = 0
  if (params.cron === CRON_DAILY_MAINTENANCE) {
    enqueuedScheduledJobs += await enqueueDailyScheduledJobs({
      db: params.env.DB,
      env: params.env,
      scheduledTimeMs: params.scheduledTimeMs,
      nowMs,
    })
  } else if (params.cron === CRON_WEEKLY_REVIEW) {
    enqueuedScheduledJobs += await enqueueWeeklyScheduledJobs({
      db: params.env.DB,
      env: params.env,
      scheduledTimeMs: params.scheduledTimeMs,
      nowMs,
    })
  }

  // Step 1: Deadline expiry, stalled lease recovery, and waking recovered deferred jobs
  const expiredCount = await markExpiredJobs({ db: params.env.DB, nowMs })
  const reclaimRes = await reclaimExpiredLeases({ db: params.env.DB, workerId, nowMs })
  const requeuedDeferred = await requeueDeferredJobs({ db: params.env.DB, nowMs })

  // Step 2: Deterministic-first claim loop obeying strict Workers Free limits:
  // <= 2 deterministic jobs OR <= 1 LLM job per cron invocation.
  const excludeJobIds: string[] = []
  const logs: RedactedStructuredLog[] = []

  let claimedJobs = 0
  let deterministicExecuted = 0
  let llmExecuted = 0
  let completedJobs = 0
  let deferredJobs = 0
  let retryWaitJobs = 0
  let failedJobs = 0
  let cancelledJobs = 0
  let skippedDueToBatchLimit = false

  // Phase A: Claim deterministic-only jobs first (up to MAX_DETERMINISTIC_JOBS_PER_CRON = 2)
  while (deterministicExecuted < MAX_DETERMINISTIC_JOBS_PER_CRON && Date.now() - startWallMs < maxWallMs) {
    const detJob = await claimNextDueJob({
      db: params.env.DB,
      workerId,
      allowedJobTypes: DETERMINISTIC_ONLY_JOB_TYPES,
      excludeJobIds,
      nowMs,
    })
    if (!detJob) break

    claimedJobs += 1
    deterministicExecuted += 1
    excludeJobIds.push(detJob.job_id)

    const execRes = await executeClaimedJob({
      db: params.env.DB,
      env: params.env,
      job: detJob,
      workerId,
      providerOverride: params.providerOverride,
      nowMs,
    })
    logs.push(execRes.log)

    if (execRes.finalStatus === 'completed') completedJobs += 1
    else if (execRes.finalStatus === 'deferred') deferredJobs += 1
    else if (execRes.finalStatus === 'retry_wait') retryWaitJobs += 1
    else if (execRes.finalStatus === 'failed') failedJobs += 1
    else if (execRes.finalStatus === 'cancelled') cancelledJobs += 1
  }

  // Phase B: Only if 0 deterministic jobs executed in this tick, allow up to MAX_LLM_JOBS_PER_CRON = 1 LLM job
  if (deterministicExecuted === 0 && Date.now() - startWallMs < maxWallMs) {
    const llmJob = await claimNextDueJob({
      db: params.env.DB,
      workerId,
      excludeJobTypes: DETERMINISTIC_ONLY_JOB_TYPES,
      excludeJobIds,
      nowMs,
    })

    if (llmJob) {
      claimedJobs += 1
      excludeJobIds.push(llmJob.job_id)

      const execRes = await executeClaimedJob({
        db: params.env.DB,
        env: params.env,
        job: llmJob,
        workerId,
        providerOverride: params.providerOverride,
        nowMs,
      })
      logs.push(execRes.log)
      if (execRes.providerCalled) {
        llmExecuted += 1
      } else {
        deterministicExecuted += 1
      }

      if (execRes.finalStatus === 'completed') completedJobs += 1
      else if (execRes.finalStatus === 'deferred') deferredJobs += 1
      else if (execRes.finalStatus === 'retry_wait') retryWaitJobs += 1
      else if (execRes.finalStatus === 'failed') failedJobs += 1
      else if (execRes.finalStatus === 'cancelled') cancelledJobs += 1
    }
  }

  // Check if more due jobs remain in D1 for the next cron tick
  const nowIso = new Date(nowMs).toISOString()
  const remainingDueRow = await params.env.DB
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM job_queue
       WHERE (
         (status IN ('queued', 'triggered') AND (scheduled_for = '' OR scheduled_for <= ?))
         OR (status = 'retry_wait' AND COALESCE(next_attempt_at, next_run_at, scheduled_for) <= ?)
       )
       AND (deadline_at IS NULL OR deadline_at > ?)`
    )
    .bind(nowIso, nowIso, nowIso)
    .first<{ cnt: number }>()
  if (Number(remainingDueRow?.cnt ?? 0) > 0) {
    skippedDueToBatchLimit = true
  }

  return {
    cron: params.cron,
    workerId,
    expiredCount,
    reclaimedToRetry: reclaimRes.reclaimedToRetry,
    deadLettered: reclaimRes.deadLettered,
    requeuedDeferred,
    enqueuedScheduledJobs,
    claimedJobs,
    deterministicExecuted,
    llmExecuted,
    completedJobs,
    deferredJobs,
    retryWaitJobs,
    failedJobs,
    cancelledJobs,
    skippedDueToBatchLimit,
    elapsedMs: Math.max(0, Date.now() - startWallMs),
    logs,
  }
}

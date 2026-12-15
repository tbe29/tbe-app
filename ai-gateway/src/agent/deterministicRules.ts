import { purgeExpiredBudgetCounters } from '../cost/costGovernor.ts'
import type {
  AgentKey,
  AiPlanOutput,
  AiStructuredAction,
  BackgroundJobRow,
  JobPriority,
  WorkspaceScopeKey,
} from '../types.ts'
import type { AgentScopedAiContext } from '../workspace/aiContextBuilder.ts'
import { WorkspaceAccessError } from '../workspace/workspaceStore.ts'
import { purgeExpiredJobHistory } from './jobQueueStore.ts'

export type ModelClass = 'none' | 'flash_lite' | 'flash' | 'reasoning'

export interface JobRoutingSpec {
  agentKey: AgentKey
  requiredScopes: WorkspaceScopeKey[]
  requireAllScopes?: boolean
  deterministicOnly: boolean
  defaultModelClass: ModelClass
  supportsGemini: boolean
}

export const JOB_ROUTING_TABLE: Record<string, JobRoutingSpec> = {
  security_revoke_cleanup: {
    agentKey: 'quest_master',
    requiredScopes: [],
    deterministicOnly: true,
    defaultModelClass: 'none',
    supportsGemini: false,
  },
  maintenance_retention: {
    agentKey: 'quest_master',
    requiredScopes: [],
    deterministicOnly: true,
    defaultModelClass: 'none',
    supportsGemini: false,
  },
  sync_delta_evaluate: {
    agentKey: 'quest_master',
    requiredScopes: [],
    deterministicOnly: true,
    defaultModelClass: 'none',
    supportsGemini: false,
  },
  quest_daily_plan: {
    agentKey: 'quest_master',
    requiredScopes: ['tasks', 'goals'],
    requireAllScopes: false,
    deterministicOnly: false,
    defaultModelClass: 'flash_lite',
    supportsGemini: true,
  },
  study_quest_generate: {
    agentKey: 'study_agent',
    requiredScopes: ['study_notes'],
    requireAllScopes: true,
    deterministicOnly: false,
    defaultModelClass: 'flash',
    supportsGemini: true,
  },
  tft_drill_generate: {
    agentKey: 'tft_agent',
    requiredScopes: ['tft'],
    requireAllScopes: true,
    deterministicOnly: false,
    defaultModelClass: 'flash_lite',
    supportsGemini: true,
  },
  life_schedule_balance: {
    agentKey: 'life_agent',
    requiredScopes: ['tasks', 'goals'],
    requireAllScopes: false,
    deterministicOnly: false,
    defaultModelClass: 'flash_lite',
    supportsGemini: true,
  },
  weekly_review_digest: {
    agentKey: 'review_agent',
    requiredScopes: ['progress'],
    requireAllScopes: true,
    deterministicOnly: false,
    defaultModelClass: 'reasoning',
    supportsGemini: true,
  },
}

export const DETERMINISTIC_ONLY_JOB_TYPES: readonly string[] = Object.entries(JOB_ROUTING_TABLE)
  .filter(([, spec]) => spec.deterministicOnly)
  .map(([jobType]) => jobType)

export function getRequiredScopesForJob(job: Pick<BackgroundJobRow, 'job_type' | 'scope'>): {
  scopes: WorkspaceScopeKey[]
  requireAll: boolean
} {
  const rawScopes = job.scope
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0 && s !== 'synthetic' && s !== 'system')

  for (const s of rawScopes) {
    if (s === 'finance' || s === 'journal') {
      throw new WorkspaceAccessError(
        403,
        'PROTECTED_MODULE_FORBIDDEN',
        `Phạm vi "${s}" bị cấm tuyệt đối trên AI Gateway.`
      )
    }
  }

  const spec = JOB_ROUTING_TABLE[job.job_type]
  if (rawScopes.length > 0) {
    return {
      scopes: rawScopes as WorkspaceScopeKey[],
      requireAll: spec?.requireAllScopes ?? true,
    }
  }

  return {
    scopes: spec?.requiredScopes ?? [],
    requireAll: spec?.requireAllScopes ?? false,
  }
}

export function resolveModelRoute(params: {
  jobType: string
  priority: JobPriority
  budgetRatio: number
}): {
  routeToProvider: boolean
  modelClass: ModelClass
  throttleReason?: string
} {
  const spec = JOB_ROUTING_TABLE[params.jobType]
  if (spec?.deterministicOnly || params.priority === 'P0') {
    return { routeToProvider: false, modelClass: 'none' }
  }

  // Budget >= 85% internal stop: deterministic-only mode for all LLM jobs
  if (params.budgetRatio >= 0.85) {
    return {
      routeToProvider: false,
      modelClass: 'none',
      throttleReason: 'BUDGET_THROTTLED_HIGH_USAGE',
    }
  }

  // Budget 50%..85%: defer P3 weekly digest; downgrade P2 to flash_lite
  if (params.budgetRatio >= 0.5) {
    if (params.priority === 'P3') {
      return {
        routeToProvider: false,
        modelClass: 'none',
        throttleReason: 'BUDGET_THROTTLED_LOW_PRIORITY',
      }
    }
    return {
      routeToProvider: true,
      modelClass: 'flash_lite',
    }
  }

  return {
    routeToProvider: true,
    modelClass: spec?.defaultModelClass ?? 'flash_lite',
  }
}

export type DeterministicRuleOutcome =
  | {
      decision: 'complete_no_op'
      reasonCode: string
      summary: string
      followUpEnqueued?: boolean
    }
  | {
      decision: 'complete_with_plan'
      reasonCode: string
      plan: AiPlanOutput
    }
  | {
      decision: 'defer'
      reasonCode: string
      message: string
    }
  | {
      decision: 'needs_ai_provider'
      reasonCode: string
    }

export async function runSystemMaintenanceRetention(params: {
  db: D1Database
  nowMs: number
}): Promise<{
  budgetCountersDeleted: number
  attemptsDeleted: number
  noncesDeleted: number
  reservationsDeleted: number
  tombstonesDeleted: number
  expiredCalendarDeleted: number
  expiredMemoriesDeleted: number
}> {
  const nowIso = new Date(params.nowMs).toISOString()
  const budgetCountersDeleted = await purgeExpiredBudgetCounters({ db: params.db, nowMs: params.nowMs })
  const history = await purgeExpiredJobHistory({ db: params.db, nowMs: params.nowMs, batchLimit: 500 })

  const tomb = await params.db
    .prepare(
      `DELETE FROM sync_tombstones
       WHERE rowid IN (SELECT rowid FROM sync_tombstones WHERE expires_at <= ? LIMIT 500)`
    )
    .bind(nowIso)
    .run()

  const cal = await params.db
    .prepare(
      `DELETE FROM calendar_projections
       WHERE projection_id IN (SELECT projection_id FROM calendar_projections WHERE expires_at <= ? LIMIT 500)`
    )
    .bind(nowIso)
    .run()

  const mem = await params.db
    .prepare(
      `DELETE FROM ai_memories
       WHERE memory_id IN (SELECT memory_id FROM ai_memories WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT 500)`
    )
    .bind(nowIso)
    .run()

  return {
    budgetCountersDeleted,
    ...history,
    tombstonesDeleted: Number(tomb.meta?.changes ?? 0),
    expiredCalendarDeleted: Number(cal.meta?.changes ?? 0),
    expiredMemoriesDeleted: Number(mem.meta?.changes ?? 0),
  }
}

export async function runSecurityRevokeCleanup(params: {
  db: D1Database
  userId: string
  revokedScope?: string
  nowMs: number
}): Promise<{ cleanedPendingQuests: number; cancelledJobs: number }> {
  const nowIso = new Date(params.nowMs).toISOString()

  // Reject un-synced pending quests created under revoked category/scope if applicable
  let cleanedPendingQuests = 0
  if (params.revokedScope === 'study_notes' || params.revokedScope === 'tft' || params.revokedScope === 'goals') {
    const category =
      params.revokedScope === 'study_notes'
        ? 'study'
        : params.revokedScope === 'tft'
          ? 'tft'
          : null
    if (category) {
      const qRes = await params.db
        .prepare(
          `UPDATE quest_workspace
           SET status = 'rejected', sync_status = 'rejected_deleted_locally', updated_at = ?
           WHERE user_id = ? AND category = ? AND sync_status = 'pending_pull'`
        )
        .bind(nowIso, params.userId, category)
        .run()
      cleanedPendingQuests = Number(qRes.meta?.changes ?? 0)
    }
  }

  const cancelled = await params.db
    .prepare(
      `UPDATE job_queue
       SET status = 'cancelled',
           cancelled_reason = 'scope_revoked',
           error_code = 'PERMISSION_SCOPE_REVOKED',
           error_message = 'Đã thu hồi quyền và dọn job nền liên quan.',
           completed_at = ?,
           updated_at = ?
       WHERE user_id = ?
         AND job_type != 'security_revoke_cleanup'
         AND (? IS NULL OR scope = ? OR (',' || scope || ',') LIKE '%,' || ? || ',%')
         AND status IN ('queued', 'triggered', 'retry_wait', 'deferred')`
    )
    .bind(
      nowIso,
      nowIso,
      params.userId,
      params.revokedScope ?? null,
      params.revokedScope ?? null,
      params.revokedScope ?? null
    )
    .run()

  return {
    cleanedPendingQuests,
    cancelledJobs: Number(cancelled.meta?.changes ?? 0),
  }
}

export async function evaluateDeterministicRules(params: {
  db: D1Database
  job: BackgroundJobRow
  context: AgentScopedAiContext
  inputPayload: Record<string, unknown>
  nowMs: number
}): Promise<DeterministicRuleOutcome> {
  const { job, context, inputPayload } = params

  // 1. Security cleanup runs 100% deterministically (0 LLM tokens)
  if (job.job_type === 'security_revoke_cleanup') {
    const revokedScope = typeof inputPayload.revokedScope === 'string' ? inputPayload.revokedScope : undefined
    const cleanup = await runSecurityRevokeCleanup({
      db: params.db,
      userId: job.user_id,
      revokedScope,
      nowMs: params.nowMs,
    })
    return {
      decision: 'complete_no_op',
      reasonCode: 'DETERMINISTIC_SECURITY_CLEANUP',
      summary: `Dọn quyền bảo mật hoàn tất (cancelled=${cleanup.cancelledJobs}, quests=${cleanup.cleanedPendingQuests}).`,
    }
  }

  // 2. Maintenance & TTL retention cleanup runs 100% deterministically (0 LLM tokens)
  if (job.job_type === 'maintenance_retention') {
    const cleaned = await runSystemMaintenanceRetention({ db: params.db, nowMs: params.nowMs })
    return {
      decision: 'complete_no_op',
      reasonCode: 'DETERMINISTIC_MAINTENANCE_CLEANUP',
      summary: `Dọn TTL hoàn tất (nonces=${cleaned.noncesDeleted}, attempts=${cleaned.attemptsDeleted}, counters=${cleaned.budgetCountersDeleted}).`,
    }
  }

  // 3. Check duplicate completed input_hash (excluding self) -> 0-token no-op
  if (job.input_hash && !job.input_hash.startsWith('legacy_')) {
    const prevSameHash = await params.db
      .prepare(
        `SELECT job_id FROM job_queue
         WHERE user_id = ?
           AND job_type = ?
           AND input_hash = ?
           AND status = 'completed'
           AND job_id != ?
         LIMIT 1`
      )
      .bind(job.user_id, job.job_type, job.input_hash, job.job_id)
      .first<{ job_id: string }>()
    if (prevSameHash) {
      return {
        decision: 'complete_no_op',
        reasonCode: 'INPUT_HASH_UNCHANGED',
        summary: 'Dữ liệu đầu vào không đổi so với lần hoàn tất gần nhất (0 token).',
      }
    }
  }

  // 4. Anti-spam cap: if user already has >= 5 pending/active AI quests, defer P2/P3 quest jobs without calling LLM
  const questCreatingTypes = new Set([
    'quest_daily_plan',
    'study_quest_generate',
    'tft_drill_generate',
    'life_schedule_balance',
  ])
  if (questCreatingTypes.has(job.job_type) && (job.priority === 'P2' || job.priority === 'P3')) {
    const activeQuestCountRow = await params.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM quest_workspace
         WHERE user_id = ? AND status IN ('proposed', 'active') AND sync_status = 'pending_pull'`
      )
      .bind(job.user_id)
      .first<{ cnt: number }>()
    if (Number(activeQuestCountRow?.cnt ?? 0) >= 5) {
      return {
        decision: 'defer',
        reasonCode: 'QUEST_BACKLOG_FULL',
        message: 'Đã có >= 5 đề xuất Quest chờ xử lý; hoãn sinh thêm để tránh làm phiền.',
      }
    }
  }

  // 5. sync_delta_evaluate is purely rule-based (0 Gemini tokens)
  if (job.job_type === 'sync_delta_evaluate') {
    const openTasks = (context.taskRefs ?? []).filter((t) => !t.completed)
    const todayIsoPrefix = new Date(params.nowMs).toISOString().slice(0, 10)
    const urgentTasks = openTasks.filter((t) => t.dueDate && t.dueDate <= todayIsoPrefix)

    if (urgentTasks.length > 0) {
      const actions: AiStructuredAction[] = urgentTasks.slice(0, 2).map((task) => ({
        actionType: 'propose_quest',
        guardLevel: 'L1',
        title: `Ưu tiên hoàn thành hôm nay: ${task.title}`.slice(0, 120),
        category: 'life',
        difficulty: 'medium',
        estMinutes: 30,
        reason: `Rule Engine phát hiện việc đến hạn (${task.dueDate}) sau sync push.`,
      }))
      return {
        decision: 'complete_with_plan',
        reasonCode: 'DETERMINISTIC_URGENT_TASK_TRIAGE',
        plan: {
          summary: `Deterministic triage đánh dấu ${actions.length} việc đến hạn hôm nay (0 LLM token).`,
          actions,
        },
      }
    }

    return {
      decision: 'complete_no_op',
      reasonCode: 'DETERMINISTIC_DELTA_EVALUATED',
      summary: 'Đánh giá delta sau sync hoàn tất bằng Rule Engine (không cần gọi Gemini).',
    }
  }

  // 6. Explicit deterministic-only request flag (for P0/P1 testing or deterministic fallback)
  if (inputPayload.deterministicOnly === true) {
    const category: 'study' | 'tft' | 'life' =
      job.agent_key === 'study_agent' ? 'study' : job.agent_key === 'tft_agent' ? 'tft' : 'life'
    const focusLabel =
      context.focusGoals?.[0] ??
      context.studySubjects?.[0] ??
      context.tftFocusAreas?.[0] ??
      'Kế hoạch cá nhân hôm nay'
    return {
      decision: 'complete_with_plan',
      reasonCode: 'DETERMINISTIC_RULE_FALLBACK',
      plan: {
        summary: `Đề xuất xác định (0 token) cho ${job.agent_key}: ${focusLabel}`,
        actions: [
          {
            actionType: category === 'study' ? 'propose_study_drill' : 'propose_quest',
            guardLevel: 'L1',
            title: `Bước tiếp theo (Rule Engine): ${focusLabel}`.slice(0, 120),
            category,
            difficulty: 'easy',
            estMinutes: 20,
            reason: 'Tạo bởi Deterministic Rule Engine không tiêu thụ token AI.',
          },
        ],
      },
    }
  }

  return {
    decision: 'needs_ai_provider',
    reasonCode: 'AI_REASONING_REQUIRED',
  }
}

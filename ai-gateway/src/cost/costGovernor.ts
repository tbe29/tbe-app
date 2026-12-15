import type { AgentKey, BudgetPolicyRow, GatewayEnv } from '../types.ts'

export const DEFAULT_USER_TIMEZONE = 'Asia/Ho_Chi_Minh'
export const DEFAULT_MAX_COST_PER_REQUEST_VND = 500
export const DEFAULT_MAX_JOBS_PER_MONTH = 300
const RESERVATION_TTL_MS = 120_000

export function resolveConservativeRequestLimits(env: GatewayEnv): {
  maxCostPerRequestVnd: number
  maxJobsPerMonth: number
} {
  let maxCostPerRequestVnd = DEFAULT_MAX_COST_PER_REQUEST_VND
  if (env.MAX_COST_PER_REQUEST_VND !== undefined && env.MAX_COST_PER_REQUEST_VND !== '') {
    const parsed = Number(String(env.MAX_COST_PER_REQUEST_VND).trim())
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1_600) {
      throw new CostGovernorError(
        403,
        'PROVIDER_CONFIG_INVALID',
        'MAX_COST_PER_REQUEST_VND không hợp lệ (chỉ chấp nhận 1..1600 VND).'
      )
    }
    maxCostPerRequestVnd = Math.floor(parsed)
  }

  let maxJobsPerMonth = DEFAULT_MAX_JOBS_PER_MONTH
  if (env.MAX_JOBS_PER_MONTH !== undefined && env.MAX_JOBS_PER_MONTH !== '') {
    const parsed = Number(String(env.MAX_JOBS_PER_MONTH).trim())
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1_000) {
      throw new CostGovernorError(
        403,
        'PROVIDER_CONFIG_INVALID',
        'MAX_JOBS_PER_MONTH không hợp lệ (chỉ chấp nhận 1..1000).'
      )
    }
    maxJobsPerMonth = Math.floor(parsed)
  }

  return { maxCostPerRequestVnd, maxJobsPerMonth }
}

export class CostGovernorError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'CostGovernorError'
    this.status = status
    this.code = code
  }
}

export function resolveSafeTimezone(timeZone?: string | null): string {
  const candidate = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : DEFAULT_USER_TIMEZONE
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(0)
    return candidate
  } catch {
    return DEFAULT_USER_TIMEZONE
  }
}

export function getDateAndMonthInTimezone(
  nowMs: number,
  timeZone?: string | null
): { dateKey: string; monthKey: string; timeZone: string } {
  const safeTz = resolveSafeTimezone(timeZone)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs))
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  const dateKey = `${year}-${month}-${day}`
  return {
    dateKey,
    monthKey: dateKey.slice(0, 7),
    timeZone: safeTz,
  }
}

export async function ensureDefaultBudgetPolicy(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  nowMs: number
  timezone?: string
}): Promise<BudgetPolicyRow> {
  const existing = await params.db
    .prepare(`SELECT * FROM budget_policies WHERE user_id = ?`)
    .bind(params.userId)
    .first<BudgetPolicyRow>()
  if (existing) {
    return existing
  }

  const aiDataMode = params.env.AI_DATA_MODE === 'synthetic_only' ? 'synthetic_only' : 'personal_paid_blocked'
  const billingMode =
    params.env.AI_PROVIDER_MODE === 'gemini_free_synthetic'
      ? 'free_synthetic_only'
      : 'mock_free'
  const safeTz = resolveSafeTimezone(params.timezone)
  const nowIso = new Date(params.nowMs).toISOString()

  await params.db
    .prepare(
      `INSERT INTO budget_policies (
         user_id, ai_data_mode, billing_mode, paid_api_locked,
         monthly_hard_cap_vnd, internal_stop_vnd, daily_hard_cap_vnd,
         max_tokens_per_call, max_output_tokens, max_jobs_per_day,
         max_retries_per_job, max_concurrency, timezone, updated_at
       ) VALUES (?, ?, ?, 1, 50000, 45000, 1600, 4000, 1000, 25, 2, 1, ?, ?)
       ON CONFLICT(user_id) DO NOTHING`
    )
    .bind(params.userId, aiDataMode, billingMode, safeTz, nowIso)
    .run()

  const inserted = await params.db
    .prepare(`SELECT * FROM budget_policies WHERE user_id = ?`)
    .bind(params.userId)
    .first<BudgetPolicyRow>()
  if (!inserted) {
    throw new CostGovernorError(500, 'FAIL_CLOSED_POLICY_MISSING', 'Không thể khởi tạo chính sách ngân sách.')
  }
  return inserted
}

export async function assertAgentStateAllowsExecution(params: {
  db: D1Database
  env?: GatewayEnv
  userId: string
  agentKey: AgentKey | '*'
  nowMs: number
}): Promise<void> {
  if (params.env?.EMERGENCY_STOP !== undefined && params.env.EMERGENCY_STOP !== '') {
    const clean = String(params.env.EMERGENCY_STOP).trim().toLowerCase()
    if (clean === 'true') {
      throw new CostGovernorError(503, 'EMERGENCY_STOP_ACTIVE', 'Emergency Stop môi trường đang bật; từ chối chạy AI.')
    }
    if (clean !== 'false') {
      throw new CostGovernorError(
        503,
        'EMERGENCY_STOP_ACTIVE',
        'Trạng thái EMERGENCY_STOP không xác định; áp dụng fail-closed chặn chạy AI.'
      )
    }
  }

  let allRows: Array<{ agent_key: string; mode: string; circuit_open_until: string | null }>
  try {
    const rows = await params.db
      .prepare(
        `SELECT agent_key, mode, circuit_open_until
         FROM agent_state
         WHERE user_id = ? AND agent_key IN ('*', ?)`
      )
      .bind(params.userId, params.agentKey)
      .all<{ agent_key: string; mode: string; circuit_open_until: string | null }>()
    allRows = rows.results ?? []
  } catch {
    throw new CostGovernorError(
      503,
      'EMERGENCY_STOP_ACTIVE',
      'Không thể xác minh trạng thái Emergency Stop; áp dụng fail-closed chặn chạy AI.'
    )
  }

  const globalRow = allRows.find((r) => r.agent_key === '*')
  const agentRow = allRows.find((r) => r.agent_key === params.agentKey)

  for (const stateRow of [globalRow, agentRow]) {
    if (!stateRow) continue
    if (stateRow.mode === 'emergency_stop') {
      throw new CostGovernorError(503, 'EMERGENCY_STOP_ACTIVE', 'Emergency Stop đang bật; từ chối chạy AI.')
    }
    if (stateRow.mode === 'paused' || stateRow.mode === 'safe_mode') {
      throw new CostGovernorError(503, 'AGENT_PAUSED', `Agent đang ở chế độ ${stateRow.mode}.`)
    }
    if (
      stateRow.mode !== 'active' &&
      stateRow.mode !== 'paused' &&
      stateRow.mode !== 'safe_mode' &&
      stateRow.mode !== 'emergency_stop'
    ) {
      throw new CostGovernorError(
        503,
        'EMERGENCY_STOP_ACTIVE',
        `Trạng thái agent "${stateRow.mode}" không xác định (fail closed).`
      )
    }
    if (stateRow.circuit_open_until && Date.parse(stateRow.circuit_open_until) > params.nowMs) {
      throw new CostGovernorError(503, 'CIRCUIT_BREAKER_OPEN', 'Circuit breaker đang mở tạm thời do lỗi liên tiếp.')
    }
  }
}

export async function reserveBudgetAtomic(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  jobId: string
  attemptNo: number
  agentKey: AgentKey
  estimatedInputTokens: number
  estimatedReserveVnd?: number
  providerIsPaid: boolean
  nowMs: number
}): Promise<{ policy: BudgetPolicyRow; reservationId: string; dateKey: string; monthKey: string }> {
  if (params.env.AI_DATA_MODE !== 'synthetic_only') {
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_DATA_MODE',
      'AI Gateway fail-closed: AI_DATA_MODE phải là synthetic_only ở Phase AI-1.'
    )
  }

  const policy = await params.db
    .prepare(`SELECT * FROM budget_policies WHERE user_id = ?`)
    .bind(params.userId)
    .first<BudgetPolicyRow>()

  if (!policy) {
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_BILLING_UNKNOWN',
      'Không xác định được chính sách ngân sách (fail closed).'
    )
  }

  if (policy.ai_data_mode !== 'synthetic_only') {
    throw new CostGovernorError(403, 'FAIL_CLOSED_DATA_MODE', 'Chế độ dữ liệu không hợp lệ.')
  }

  if (policy.billing_mode === 'billing_unverified') {
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_BILLING_UNKNOWN',
      'Trạng thái billing chưa được xác minh; dừng mọi tác vụ AI.'
    )
  }

  if (policy.paid_api_locked === 1 && params.providerIsPaid) {
    throw new CostGovernorError(
      403,
      'PAID_API_LOCKED',
      'Paid API bị khóa cứng ở Phase AI-1; cấm gọi provider trả phí.'
    )
  }

  if (params.providerIsPaid) {
    throw new CostGovernorError(403, 'PAID_API_FORBIDDEN', 'Không cho phép gọi Paid API.')
  }

  await assertAgentStateAllowsExecution({
    db: params.db,
    env: params.env,
    userId: params.userId,
    agentKey: params.agentKey,
    nowMs: params.nowMs,
  })

  if (params.estimatedInputTokens > policy.max_tokens_per_call) {
    throw new CostGovernorError(
      400,
      'TOKEN_LIMIT_EXCEEDED',
      `Input ước tính (${params.estimatedInputTokens}) vượt trần ${policy.max_tokens_per_call} tokens/call.`
    )
  }

  const { maxCostPerRequestVnd, maxJobsPerMonth } = resolveConservativeRequestLimits(params.env)
  const { dateKey, monthKey } = getDateAndMonthInTimezone(params.nowMs, policy.timezone)
  const nowIso = new Date(params.nowMs).toISOString()
  const expiresIso = new Date(params.nowMs + RESERVATION_TTL_MS).toISOString()
  const reserveVnd = Math.max(0, params.estimatedReserveVnd ?? 0)
  if (reserveVnd > maxCostPerRequestVnd) {
    throw new CostGovernorError(
      429,
      'PER_REQUEST_COST_LIMIT_EXCEEDED',
      `Chi phí dự kiến mỗi request (${reserveVnd} VND) vượt trần ${maxCostPerRequestVnd} VND.`
    )
  }
  const reservationId = `res_${crypto.randomUUID()}`

  // Expire stale reservations from crashed processes first
  await params.db
    .prepare(
      `UPDATE budget_reservations
       SET status = 'released'
       WHERE user_id = ? AND status = 'reserved' AND expires_at <= ?`
    )
    .bind(params.userId, nowIso)
    .run()

  // Single atomic SQLite statement prevents concurrent Promise.all over-budget & concurrency race
  const insertRes = await params.db
    .prepare(
      `INSERT INTO budget_reservations (
         reservation_id, user_id, job_id, attempt_no, reserved_vnd,
         usage_date, usage_month, status, expires_at, created_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?
       WHERE
         (
           SELECT COUNT(*)
           FROM budget_reservations br
           WHERE br.user_id = ? AND br.status = 'reserved' AND br.expires_at > ?
         ) < ?
         AND
         (
           SELECT COUNT(*)
           FROM job_queue jq
           WHERE jq.user_id = ? AND jq.job_id != ?
             AND (
               jq.status IN ('validating', 'gathering', 'gathering_context', 'planning', 'executing', 'verifying')
               OR (jq.status = 'claimed' AND (jq.lease_expires_at IS NULL OR jq.lease_expires_at > ?))
             )
         ) < ?
         AND
         (
           (SELECT COALESCE(SUM(ul.estimated_cost_vnd), 0) FROM usage_ledger ul WHERE ul.user_id = ? AND ul.usage_month = ?)
           +
           (SELECT COALESCE(SUM(br2.reserved_vnd), 0) FROM budget_reservations br2 WHERE br2.user_id = ? AND br2.usage_month = ? AND br2.status = 'reserved' AND br2.expires_at > ?)
           +
           COALESCE((SELECT bmc.retained_cost_vnd FROM budget_month_counters bmc WHERE bmc.user_id = ? AND bmc.usage_month = ? AND bmc.expires_at > ?), 0)
           + ?
         ) <= ?
         AND
         (
           (SELECT COALESCE(SUM(ul.estimated_cost_vnd), 0) FROM usage_ledger ul WHERE ul.user_id = ? AND ul.usage_month = ?)
           +
           (SELECT COALESCE(SUM(br2.reserved_vnd), 0) FROM budget_reservations br2 WHERE br2.user_id = ? AND br2.usage_month = ? AND br2.status = 'reserved' AND br2.expires_at > ?)
           +
           COALESCE((SELECT bmc2.retained_cost_vnd FROM budget_month_counters bmc2 WHERE bmc2.user_id = ? AND bmc2.usage_month = ? AND bmc2.expires_at > ?), 0)
           + ?
         ) <= ?
         AND
         (
           (SELECT COALESCE(SUM(ul.estimated_cost_vnd), 0) FROM usage_ledger ul WHERE ul.user_id = ? AND ul.usage_date = ?)
           +
           (SELECT COALESCE(SUM(br2.reserved_vnd), 0) FROM budget_reservations br2 WHERE br2.user_id = ? AND br2.usage_date = ? AND br2.status = 'reserved' AND br2.expires_at > ?)
           + ?
         ) <= ?`
    )
    .bind(
      reservationId,
      params.userId,
      params.jobId,
      params.attemptNo,
      reserveVnd,
      dateKey,
      monthKey,
      expiresIso,
      nowIso,
      // Active reservation concurrency < max_concurrency
      params.userId,
      nowIso,
      policy.max_concurrency,
      // Active inflight job_queue rows < max_concurrency
      params.userId,
      params.jobId,
      nowIso,
      policy.max_concurrency,
      // Monthly internal stop
      params.userId,
      monthKey,
      params.userId,
      monthKey,
      nowIso,
      params.userId,
      monthKey,
      nowIso,
      reserveVnd,
      reserveVnd > 0 ? policy.internal_stop_vnd : policy.internal_stop_vnd - 1,
      // Monthly hard cap
      params.userId,
      monthKey,
      params.userId,
      monthKey,
      nowIso,
      params.userId,
      monthKey,
      nowIso,
      reserveVnd,
      reserveVnd > 0 ? policy.monthly_hard_cap_vnd : policy.monthly_hard_cap_vnd - 1,
      // Daily hard cap
      params.userId,
      dateKey,
      params.userId,
      dateKey,
      nowIso,
      reserveVnd,
      reserveVnd > 0 ? policy.daily_hard_cap_vnd : policy.daily_hard_cap_vnd - 1
    )
    .run()

  if ((insertRes.meta?.changes ?? 0) !== 1) {
    // Diagnose exact blocking condition cleanly
    const activeResRow = await params.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM budget_reservations
         WHERE user_id = ? AND status = 'reserved' AND expires_at > ?`
      )
      .bind(params.userId, nowIso)
      .first<{ cnt: number }>()
    const inflightRow = await params.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM job_queue
         WHERE user_id = ? AND job_id != ?
           AND (
             status IN ('validating', 'gathering', 'gathering_context', 'planning', 'executing', 'verifying')
             OR (status = 'claimed' AND (lease_expires_at IS NULL OR lease_expires_at > ?))
           )`
      )
      .bind(params.userId, params.jobId, nowIso)
      .first<{ cnt: number }>()

    if (
      Number(activeResRow?.cnt ?? 0) >= policy.max_concurrency ||
      Number(inflightRow?.cnt ?? 0) >= policy.max_concurrency
    ) {
      throw new CostGovernorError(
        429,
        'CONCURRENCY_LIMIT_REACHED',
        `Vượt giới hạn đồng thời (${policy.max_concurrency} job).`
      )
    }

    const monthTotals = await params.db
      .prepare(
        `SELECT
           (SELECT COALESCE(SUM(estimated_cost_vnd), 0) FROM usage_ledger WHERE user_id = ? AND usage_month = ?)
           + (SELECT COALESCE(SUM(reserved_vnd), 0) FROM budget_reservations WHERE user_id = ? AND usage_month = ? AND status = 'reserved' AND expires_at > ?)
           + COALESCE((SELECT retained_cost_vnd FROM budget_month_counters WHERE user_id = ? AND usage_month = ? AND expires_at > ?), 0)
           AS total_vnd`
      )
      .bind(params.userId, monthKey, params.userId, monthKey, nowIso, params.userId, monthKey, nowIso)
      .first<{ total_vnd: number }>()
    const monthTotal = Number(monthTotals?.total_vnd ?? 0)
    if (monthTotal + reserveVnd >= policy.internal_stop_vnd) {
      throw new CostGovernorError(
        429,
        'INTERNAL_EMERGENCY_STOP_VND',
        `Đã chạm ngưỡng dừng nội bộ (${monthTotal}/${policy.internal_stop_vnd} VND/tháng).`
      )
    }
    if (monthTotal + reserveVnd >= policy.monthly_hard_cap_vnd) {
      throw new CostGovernorError(
        429,
        'MONTHLY_HARD_CAP_REACHED',
        `Đã chạm giới hạn cứng tháng (${policy.monthly_hard_cap_vnd} VND).`
      )
    }

    throw new CostGovernorError(
      429,
      'DAILY_HARD_CAP_REACHED',
      `Đã chạm giới hạn chi tiêu ngày (${policy.daily_hard_cap_vnd} VND/ngày).`
    )
  }

  // Check daily jobs count (excluding current job)
  const dailyJobsCountRow = await params.db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM usage_ledger
       WHERE user_id = ? AND usage_date = ? AND attempt_no = 0 AND job_id != ?`
    )
    .bind(params.userId, dateKey, params.jobId)
    .first<{ cnt: number }>()
  if (Number(dailyJobsCountRow?.cnt ?? 0) >= policy.max_jobs_per_day) {
    await releaseBudgetReservation({ db: params.db, reservationId })
    throw new CostGovernorError(
      429,
      'DAILY_JOB_LIMIT_REACHED',
      `Đã đạt tối đa ${policy.max_jobs_per_day} AI jobs trong ngày.`
    )
  }

  // Check monthly jobs count (excluding current job)
  const monthlyJobsCountRow = await params.db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM usage_ledger
       WHERE user_id = ? AND usage_month = ? AND attempt_no = 0 AND job_id != ?`
    )
    .bind(params.userId, monthKey, params.jobId)
    .first<{ cnt: number }>()
  if (Number(monthlyJobsCountRow?.cnt ?? 0) >= maxJobsPerMonth) {
    await releaseBudgetReservation({ db: params.db, reservationId })
    throw new CostGovernorError(
      429,
      'MONTHLY_JOB_LIMIT_REACHED',
      `Đã đạt tối đa ${maxJobsPerMonth} AI jobs trong tháng.`
    )
  }

  return { policy, reservationId, dateKey, monthKey }
}

export async function settleBudgetReservation(params: {
  db: D1Database
  reservationId: string
  userId: string
  jobId: string
  attemptNo: number
  provider: string
  modelId: string
  agentKey: AgentKey
  inputTokens: number
  outputTokens: number
  estimatedCostVnd: number
  dateKey: string
  monthKey: string
  billingMode: string
  nowMs: number
}): Promise<void> {
  const nowIso = new Date(params.nowMs).toISOString()
  await params.db
    .prepare(
      `INSERT INTO usage_ledger (
         usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
         input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, job_id, attempt_no) WHERE job_id IS NOT NULL DO NOTHING`
    )
    .bind(
      `usg_${crypto.randomUUID()}`,
      params.userId,
      params.jobId,
      params.attemptNo,
      params.provider,
      params.modelId,
      params.agentKey,
      params.inputTokens,
      params.outputTokens,
      params.estimatedCostVnd,
      params.dateKey,
      params.monthKey,
      params.billingMode,
      nowIso
    )
    .run()

  await params.db
    .prepare(`UPDATE budget_reservations SET status = 'settled' WHERE reservation_id = ?`)
    .bind(params.reservationId)
    .run()
}

export async function releaseBudgetReservation(params: {
  db: D1Database
  reservationId: string
}): Promise<void> {
  await params.db
    .prepare(`UPDATE budget_reservations SET status = 'released' WHERE reservation_id = ? AND status = 'reserved'`)
    .bind(params.reservationId)
    .run()
}

export async function getUsageSummaryForUser(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  nowMs: number
}): Promise<{
  monthKey: string
  dateKey: string
  timeZone: string
  monthlyEstimatedVnd: number
  dailyEstimatedVnd: number
  actualOutOfPocketVnd: number
  totalCallsThisMonth: number
  byAgentAndModel: Array<{
    agentKey: string
    provider: string
    modelId: string
    calls: number
    inputTokens: number
    outputTokens: number
    estimatedCostVnd: number
  }>
}> {
  const policy = await ensureDefaultBudgetPolicy({
    db: params.db,
    env: params.env,
    userId: params.userId,
    nowMs: params.nowMs,
  })
  const { dateKey, monthKey, timeZone } = getDateAndMonthInTimezone(params.nowMs, policy.timezone)
  const nowIso = new Date(params.nowMs).toISOString()
  const totals = await params.db
    .prepare(
      `SELECT
         COALESCE(SUM(estimated_cost_vnd), 0) AS monthly_vnd,
         COALESCE(SUM(CASE WHEN usage_date = ? THEN estimated_cost_vnd ELSE 0 END), 0) AS daily_vnd,
         COUNT(*) AS calls
       FROM usage_ledger
       WHERE user_id = ? AND usage_month = ?`
    )
    .bind(dateKey, params.userId, monthKey)
    .first<{ monthly_vnd: number; daily_vnd: number; calls: number }>()

  const retainedRow = await params.db
    .prepare(
      `SELECT COALESCE(retained_cost_vnd, 0) AS retained_vnd, COALESCE(retained_calls, 0) AS retained_calls
       FROM budget_month_counters
       WHERE user_id = ? AND usage_month = ? AND expires_at > ?`
    )
    .bind(params.userId, monthKey, nowIso)
    .first<{ retained_vnd: number; retained_calls: number }>()

  const breakdown = await params.db
    .prepare(
      `SELECT
         agent_key,
         provider,
         model_id,
         COUNT(*) AS calls,
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(estimated_cost_vnd), 0) AS estimated_cost_vnd
       FROM usage_ledger
       WHERE user_id = ? AND usage_month = ?
       GROUP BY agent_key, provider, model_id`
    )
    .bind(params.userId, monthKey)
    .all<{
      agent_key: string
      provider: string
      model_id: string
      calls: number
      input_tokens: number
      output_tokens: number
      estimated_cost_vnd: number
    }>()

  return {
    monthKey,
    dateKey,
    timeZone,
    monthlyEstimatedVnd: Number(totals?.monthly_vnd ?? 0) + Number(retainedRow?.retained_vnd ?? 0),
    dailyEstimatedVnd: Number(totals?.daily_vnd ?? 0),
    actualOutOfPocketVnd: 0,
    totalCallsThisMonth: Number(totals?.calls ?? 0) + Number(retainedRow?.retained_calls ?? 0),
    byAgentAndModel: (breakdown.results ?? []).map((row) => ({
      agentKey: row.agent_key,
      provider: row.provider,
      modelId: row.model_id,
      calls: Number(row.calls),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      estimatedCostVnd: Number(row.estimated_cost_vnd),
    })),
  }
}

export async function purgeExpiredBudgetCounters(params: {
  db: D1Database
  nowMs: number
}): Promise<number> {
  const res = await params.db
    .prepare(`DELETE FROM budget_month_counters WHERE expires_at <= ?`)
    .bind(new Date(params.nowMs).toISOString())
    .run()
  return Number(res.meta?.changes ?? 0)
}

import {
  buildOwnerEmergencyStateKey,
  formatDefaultLocalOwnerPrincipal,
  OwnerPrincipalError,
  resolveEffectiveOwnerPrincipalForUser,
} from '../auth/ownerPrincipal.ts'
import type { AgentKey, BudgetPolicyRow, GatewayEnv } from '../types.ts'

export const DEFAULT_USER_TIMEZONE = 'Asia/Ho_Chi_Minh'
export const DEFAULT_MAX_COST_PER_REQUEST_VND = 500
export const DEFAULT_MAX_JOBS_PER_MONTH = 300
export const IMMUTABLE_MONTHLY_HARD_CAP_VND = 50_000
export const IMMUTABLE_INTERNAL_STOP_VND = 45_000
export const IMMUTABLE_DAILY_HARD_CAP_VND = 1_600
export const IMMUTABLE_MAX_JOBS_PER_DAY = 25
export const IMMUTABLE_MAX_TOKENS_PER_CALL = 4_000
export const IMMUTABLE_MAX_OUTPUT_TOKENS = 1_000
export const IMMUTABLE_MAX_RETRIES_PER_JOB = 2
export const IMMUTABLE_MAX_CONCURRENCY = 1
const RESERVATION_TTL_MS = 120_000

function parseStrictPositiveIntCap(
  raw: unknown,
  defaultValue: number,
  ceiling: number,
  fieldLabel: string
): number {
  if (raw === undefined || raw === null || raw === '') {
    return defaultValue
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > ceiling) {
      throw new CostGovernorError(
        403,
        'PROVIDER_CONFIG_INVALID',
        `${fieldLabel} không hợp lệ (chỉ chấp nhận số nguyên 1..${ceiling}).`
      )
    }
    return raw
  }
  if (typeof raw !== 'string') {
    throw new CostGovernorError(
      403,
      'PROVIDER_CONFIG_INVALID',
      `${fieldLabel} không hợp lệ (chỉ chấp nhận số nguyên 1..${ceiling}).`
    )
  }
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new CostGovernorError(
      403,
      'PROVIDER_CONFIG_INVALID',
      `${fieldLabel} không hợp lệ (chỉ chấp nhận số nguyên 1..${ceiling}).`
    )
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > ceiling) {
    throw new CostGovernorError(
      403,
      'PROVIDER_CONFIG_INVALID',
      `${fieldLabel} không hợp lệ (chỉ chấp nhận 1..${ceiling}).`
    )
  }
  return parsed
}

export function resolveConservativeRequestLimits(env: GatewayEnv): {
  maxCostPerRequestVnd: number
  maxJobsPerMonth: number
} {
  const maxCostPerRequestVnd = parseStrictPositiveIntCap(
    env.MAX_COST_PER_REQUEST_VND,
    DEFAULT_MAX_COST_PER_REQUEST_VND,
    DEFAULT_MAX_COST_PER_REQUEST_VND,
    'MAX_COST_PER_REQUEST_VND'
  )
  const maxJobsPerMonth = parseStrictPositiveIntCap(
    env.MAX_JOBS_PER_MONTH,
    DEFAULT_MAX_JOBS_PER_MONTH,
    DEFAULT_MAX_JOBS_PER_MONTH,
    'MAX_JOBS_PER_MONTH'
  )

  return { maxCostPerRequestVnd, maxJobsPerMonth }
}

export function sanitizeAndClampBudgetPolicy(policy: BudgetPolicyRow): BudgetPolicyRow {
  const requireFiniteNonNeg = (val: unknown, name: string, minVal = 0): number => {
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < minVal) {
      throw new CostGovernorError(
        403,
        'FAIL_CLOSED_POLICY_INVALID',
        `Trường chính sách ngân sách "${name}" không hợp lệ hoặc bị hỏng (fail closed).`
      )
    }
    return val
  }

  const monthlyHardCapVnd = Math.min(
    requireFiniteNonNeg(policy.monthly_hard_cap_vnd, 'monthly_hard_cap_vnd'),
    IMMUTABLE_MONTHLY_HARD_CAP_VND
  )
  const internalStopVnd = Math.min(
    requireFiniteNonNeg(policy.internal_stop_vnd, 'internal_stop_vnd'),
    IMMUTABLE_INTERNAL_STOP_VND,
    monthlyHardCapVnd
  )
  const dailyHardCapVnd = Math.min(
    requireFiniteNonNeg(policy.daily_hard_cap_vnd, 'daily_hard_cap_vnd'),
    IMMUTABLE_DAILY_HARD_CAP_VND,
    monthlyHardCapVnd
  )
  const maxTokensPerCall = Math.min(
    requireFiniteNonNeg(policy.max_tokens_per_call, 'max_tokens_per_call', 1),
    IMMUTABLE_MAX_TOKENS_PER_CALL
  )
  const maxOutputTokens = Math.min(
    requireFiniteNonNeg(policy.max_output_tokens, 'max_output_tokens', 1),
    IMMUTABLE_MAX_OUTPUT_TOKENS
  )
  const maxJobsPerDay = Math.min(
    requireFiniteNonNeg(policy.max_jobs_per_day, 'max_jobs_per_day'),
    IMMUTABLE_MAX_JOBS_PER_DAY
  )
  const maxRetriesPerJob = Math.min(
    requireFiniteNonNeg(policy.max_retries_per_job, 'max_retries_per_job'),
    IMMUTABLE_MAX_RETRIES_PER_JOB
  )
  const maxConcurrency = Math.min(
    requireFiniteNonNeg(policy.max_concurrency, 'max_concurrency', 1),
    IMMUTABLE_MAX_CONCURRENCY
  )

  return {
    ...policy,
    monthly_hard_cap_vnd: monthlyHardCapVnd,
    internal_stop_vnd: internalStopVnd,
    daily_hard_cap_vnd: dailyHardCapVnd,
    max_tokens_per_call: maxTokensPerCall,
    max_output_tokens: maxOutputTokens,
    max_jobs_per_day: maxJobsPerDay,
    max_retries_per_job: maxRetriesPerJob,
    max_concurrency: maxConcurrency,
  }
}

export function validateAndClampRetryLimit(raw: unknown): number {
  if (raw === undefined || raw === null) {
    return IMMUTABLE_MAX_RETRIES_PER_JOB
  }
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_POLICY_INVALID',
      'Trường chính sách ngân sách "max_retries_per_job" không hợp lệ (fail closed).'
    )
  }
  return Math.min(raw, IMMUTABLE_MAX_RETRIES_PER_JOB)
}

export function resolveValidatedMaxRetriesFromPolicyRow(
  policyRow: BudgetPolicyRow | null | undefined,
  options?: { allowDefaultWhenMissing?: boolean }
): number {
  if (!policyRow) {
    if (options?.allowDefaultWhenMissing !== false) {
      return IMMUTABLE_MAX_RETRIES_PER_JOB
    }
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_POLICY_MISSING',
      'Thiếu chính sách ngân sách để xác minh số lần retry (fail closed).'
    )
  }
  return sanitizeAndClampBudgetPolicy(policyRow).max_retries_per_job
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
    return sanitizeAndClampBudgetPolicy(existing)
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
  return sanitizeAndClampBudgetPolicy(inserted)
}

export async function assertAgentStateAllowsExecution(params: {
  db: D1Database
  env?: GatewayEnv
  userId: string
  ownerPrincipalId?: string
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

  let ownerStateKey: string
  try {
    const resolvedOwner = await resolveEffectiveOwnerPrincipalForUser({
      db: params.db,
      env: params.env,
      userId: params.userId,
      explicitOwnerPrincipalId: params.ownerPrincipalId,
    })
    ownerStateKey = buildOwnerEmergencyStateKey(resolvedOwner)
  } catch (err) {
    if (err instanceof OwnerPrincipalError) {
      throw err
    }
    throw new CostGovernorError(
      503,
      'EMERGENCY_STOP_ACTIVE',
      'Không thể xác minh định danh chủ sở hữu khi kiểm tra Emergency Stop (fail closed).'
    )
  }

  let allRows: Array<{ agent_key: string; mode: string; circuit_open_until: string | null }>
  try {
    const rows = await params.db
      .prepare(
        `SELECT agent_key, mode, circuit_open_until
         FROM agent_state
         WHERE user_id IN (?, ?) AND agent_key IN ('*', ?)`
      )
      .bind(params.userId, ownerStateKey, params.agentKey)
      .all<{ agent_key: string; mode: string; circuit_open_until: string | null }>()
    allRows = rows.results ?? []
  } catch {
    throw new CostGovernorError(
      503,
      'EMERGENCY_STOP_ACTIVE',
      'Không thể xác minh trạng thái Emergency Stop; áp dụng fail-closed chặn chạy AI.'
    )
  }

  for (const stateRow of allRows) {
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
  ownerPrincipalId?: string
  jobId: string
  attemptNo: number
  agentKey: AgentKey
  estimatedInputTokens: number
  estimatedReserveVnd?: number
  providerIsPaid: boolean
  nowMs: number
}): Promise<{
  policy: BudgetPolicyRow
  reservationId: string
  ownerPrincipalId: string
  dateKey: string
  monthKey: string
}> {
  if (params.env.AI_DATA_MODE !== 'synthetic_only') {
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_DATA_MODE',
      'AI Gateway fail-closed: AI_DATA_MODE phải là synthetic_only ở Phase AI-1.'
    )
  }

  const rawPolicy = await params.db
    .prepare(`SELECT * FROM budget_policies WHERE user_id = ?`)
    .bind(params.userId)
    .first<BudgetPolicyRow>()

  if (!rawPolicy) {
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_BILLING_UNKNOWN',
      'Không xác định được chính sách ngân sách (fail closed).'
    )
  }

  const policy = sanitizeAndClampBudgetPolicy(rawPolicy)

  if (
    typeof params.nowMs !== 'number' ||
    !Number.isFinite(params.nowMs) ||
    params.nowMs < 0
  ) {
    throw new CostGovernorError(400, 'INVALID_COST_INPUT', 'Timestamp hệ thống không hợp lệ.')
  }
  if (
    typeof params.attemptNo !== 'number' ||
    !Number.isSafeInteger(params.attemptNo) ||
    params.attemptNo < 0
  ) {
    throw new CostGovernorError(400, 'INVALID_COST_INPUT', 'attemptNo không hợp lệ.')
  }
  if (
    typeof params.estimatedInputTokens !== 'number' ||
    !Number.isFinite(params.estimatedInputTokens) ||
    params.estimatedInputTokens < 0
  ) {
    throw new CostGovernorError(400, 'INVALID_USAGE_TOKENS', 'estimatedInputTokens không hợp lệ (fail closed).')
  }
  if (params.estimatedReserveVnd !== undefined) {
    if (
      typeof params.estimatedReserveVnd !== 'number' ||
      !Number.isSafeInteger(params.estimatedReserveVnd) ||
      params.estimatedReserveVnd < 0
    ) {
      throw new CostGovernorError(400, 'INVALID_COST_INPUT', 'estimatedReserveVnd không hợp lệ (fail closed).')
    }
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
  const reserveVnd = params.estimatedReserveVnd ?? 0
  if (reserveVnd > maxCostPerRequestVnd) {
    throw new CostGovernorError(
      429,
      'PER_REQUEST_COST_LIMIT_EXCEEDED',
      `Chi phí dự kiến mỗi request (${reserveVnd} VND) vượt trần ${maxCostPerRequestVnd} VND.`
    )
  }
  const reservationId = `res_${crypto.randomUUID()}`

  // Resolve authoritative server-verified owner principal BEFORE releasing/reserving
  const ownerPrincipalId = await resolveEffectiveOwnerPrincipalForUser({
    db: params.db,
    env: params.env,
    userId: params.userId,
    explicitOwnerPrincipalId: params.ownerPrincipalId,
  })

  // Expire stale reservations from crashed processes first (across owner principal)
  await params.db
    .prepare(
      `UPDATE budget_reservations
       SET status = 'released'
       WHERE (owner_principal_id = ? OR (owner_principal_id = '' AND user_id = ?))
         AND status = 'reserved'
         AND expires_at <= ?`
    )
    .bind(ownerPrincipalId, params.userId, nowIso)
    .run()

  // Single atomic SQLite statement prevents concurrent Promise.all over-budget, cross-workspace bypass, & concurrency race
  const insertRes = await params.db
    .prepare(
      `INSERT INTO budget_reservations (
         reservation_id, user_id, owner_principal_id, job_id, attempt_no, reserved_vnd,
         usage_date, usage_month, status, expires_at, created_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?
       WHERE
         (
           SELECT COUNT(*)
           FROM budget_reservations br
           WHERE (br.owner_principal_id = ? OR (br.owner_principal_id = '' AND br.user_id = ?))
             AND br.status = 'reserved'
             AND br.expires_at > ?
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
           (SELECT COALESCE(SUM(ul.estimated_cost_vnd), 0)
            FROM usage_ledger ul
            WHERE (ul.owner_principal_id = ? OR (ul.owner_principal_id = '' AND ul.user_id = ?))
              AND ul.usage_month = ?)
           +
           (SELECT COALESCE(SUM(br2.reserved_vnd), 0)
            FROM budget_reservations br2
            WHERE (br2.owner_principal_id = ? OR (br2.owner_principal_id = '' AND br2.user_id = ?))
              AND br2.usage_month = ?
              AND br2.status = 'reserved'
              AND br2.expires_at > ?)
           +
           COALESCE(
             (SELECT obm.retained_cost_vnd FROM owner_budget_month_counters obm WHERE obm.owner_principal_id = ? AND obm.usage_month = ? AND obm.expires_at > ?),
             (SELECT bmc.retained_cost_vnd FROM budget_month_counters bmc WHERE bmc.user_id = ? AND bmc.usage_month = ? AND bmc.expires_at > ?),
             0
           )
           + ?
         ) <= ?
         AND
         (
           (SELECT COALESCE(SUM(ul.estimated_cost_vnd), 0)
            FROM usage_ledger ul
            WHERE (ul.owner_principal_id = ? OR (ul.owner_principal_id = '' AND ul.user_id = ?))
              AND ul.usage_month = ?)
           +
           (SELECT COALESCE(SUM(br2.reserved_vnd), 0)
            FROM budget_reservations br2
            WHERE (br2.owner_principal_id = ? OR (br2.owner_principal_id = '' AND br2.user_id = ?))
              AND br2.usage_month = ?
              AND br2.status = 'reserved'
              AND br2.expires_at > ?)
           +
           COALESCE(
             (SELECT obm2.retained_cost_vnd FROM owner_budget_month_counters obm2 WHERE obm2.owner_principal_id = ? AND obm2.usage_month = ? AND obm2.expires_at > ?),
             (SELECT bmc2.retained_cost_vnd FROM budget_month_counters bmc2 WHERE bmc2.user_id = ? AND bmc2.usage_month = ? AND bmc2.expires_at > ?),
             0
           )
           + ?
         ) <= ?
         AND
         (
           (SELECT COALESCE(SUM(ul.estimated_cost_vnd), 0)
            FROM usage_ledger ul
            WHERE (ul.owner_principal_id = ? OR (ul.owner_principal_id = '' AND ul.user_id = ?))
              AND ul.usage_date = ?)
           +
           (SELECT COALESCE(SUM(br2.reserved_vnd), 0)
            FROM budget_reservations br2
            WHERE (br2.owner_principal_id = ? OR (br2.owner_principal_id = '' AND br2.user_id = ?))
              AND br2.usage_date = ?
              AND br2.status = 'reserved'
              AND br2.expires_at > ?)
           +
           COALESCE(
             (SELECT obd.retained_cost_vnd FROM owner_budget_day_counters obd WHERE obd.owner_principal_id = ? AND obd.usage_date = ? AND obd.expires_at > ?),
             (SELECT bdc.retained_cost_vnd FROM budget_day_counters bdc WHERE bdc.user_id = ? AND bdc.usage_date = ? AND bdc.expires_at > ?),
             0
           )
           + ?
         ) <= ?
         AND
         (
           (SELECT COUNT(DISTINCT COALESCE(ul_d.job_id, ul_d.usage_id))
            FROM usage_ledger ul_d
            WHERE (ul_d.owner_principal_id = ? OR (ul_d.owner_principal_id = '' AND ul_d.user_id = ?))
              AND ul_d.usage_date = ?
              AND (ul_d.job_id IS NULL OR ul_d.job_id != ?))
           +
           COALESCE(
             (SELECT obd_c.retained_calls FROM owner_budget_day_counters obd_c WHERE obd_c.owner_principal_id = ? AND obd_c.usage_date = ? AND obd_c.expires_at > ?),
             (SELECT bdc_c.retained_calls FROM budget_day_counters bdc_c WHERE bdc_c.user_id = ? AND bdc_c.usage_date = ? AND bdc_c.expires_at > ?),
             0
           )
         ) < ?
         AND
         (
           (SELECT COUNT(DISTINCT COALESCE(ul_m.job_id, ul_m.usage_id))
            FROM usage_ledger ul_m
            WHERE (ul_m.owner_principal_id = ? OR (ul_m.owner_principal_id = '' AND ul_m.user_id = ?))
              AND ul_m.usage_month = ?
              AND (ul_m.job_id IS NULL OR ul_m.job_id != ?))
           +
           COALESCE(
             (SELECT obm_c.retained_calls FROM owner_budget_month_counters obm_c WHERE obm_c.owner_principal_id = ? AND obm_c.usage_month = ? AND obm_c.expires_at > ?),
             (SELECT bmc_c.retained_calls FROM budget_month_counters bmc_c WHERE bmc_c.user_id = ? AND bmc_c.usage_month = ? AND bmc_c.expires_at > ?),
             0
           )
         ) < ?`
    )
    .bind(
      reservationId,
      params.userId,
      ownerPrincipalId,
      params.jobId,
      params.attemptNo,
      reserveVnd,
      dateKey,
      monthKey,
      expiresIso,
      nowIso,
      // Active reservation concurrency across owner < max_concurrency
      ownerPrincipalId,
      params.userId,
      nowIso,
      policy.max_concurrency,
      // Active inflight job_queue rows < max_concurrency
      params.userId,
      params.jobId,
      nowIso,
      policy.max_concurrency,
      // Monthly internal stop (owner-scoped)
      ownerPrincipalId,
      params.userId,
      monthKey,
      ownerPrincipalId,
      params.userId,
      monthKey,
      nowIso,
      ownerPrincipalId,
      monthKey,
      nowIso,
      params.userId,
      monthKey,
      nowIso,
      reserveVnd,
      reserveVnd > 0 ? policy.internal_stop_vnd : policy.internal_stop_vnd - 1,
      // Monthly hard cap (owner-scoped)
      ownerPrincipalId,
      params.userId,
      monthKey,
      ownerPrincipalId,
      params.userId,
      monthKey,
      nowIso,
      ownerPrincipalId,
      monthKey,
      nowIso,
      params.userId,
      monthKey,
      nowIso,
      reserveVnd,
      reserveVnd > 0 ? policy.monthly_hard_cap_vnd : policy.monthly_hard_cap_vnd - 1,
      // Daily hard cap (owner-scoped + retained counters across workspace delete)
      ownerPrincipalId,
      params.userId,
      dateKey,
      ownerPrincipalId,
      params.userId,
      dateKey,
      nowIso,
      ownerPrincipalId,
      dateKey,
      nowIso,
      params.userId,
      dateKey,
      nowIso,
      reserveVnd,
      reserveVnd > 0 ? policy.daily_hard_cap_vnd : policy.daily_hard_cap_vnd - 1,
      // Daily logical jobs limit (owner-scoped < max_jobs_per_day)
      ownerPrincipalId,
      params.userId,
      dateKey,
      params.jobId,
      ownerPrincipalId,
      dateKey,
      nowIso,
      params.userId,
      dateKey,
      nowIso,
      policy.max_jobs_per_day,
      // Monthly logical jobs limit (owner-scoped < maxJobsPerMonth)
      ownerPrincipalId,
      params.userId,
      monthKey,
      params.jobId,
      ownerPrincipalId,
      monthKey,
      nowIso,
      params.userId,
      monthKey,
      nowIso,
      maxJobsPerMonth
    )
    .run()

  if ((insertRes.meta?.changes ?? 0) !== 1) {
    // Diagnose exact blocking condition cleanly (owner-scoped)
    const activeResRow = await params.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM budget_reservations
         WHERE (owner_principal_id = ? OR (owner_principal_id = '' AND user_id = ?))
           AND status = 'reserved' AND expires_at > ?`
      )
      .bind(ownerPrincipalId, params.userId, nowIso)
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
           (SELECT COALESCE(SUM(estimated_cost_vnd), 0)
            FROM usage_ledger
            WHERE (owner_principal_id = ? OR (owner_principal_id = '' AND user_id = ?))
              AND usage_month = ?)
           + (SELECT COALESCE(SUM(reserved_vnd), 0)
              FROM budget_reservations
              WHERE (owner_principal_id = ? OR (owner_principal_id = '' AND user_id = ?))
                AND usage_month = ? AND status = 'reserved' AND expires_at > ?)
           + COALESCE(
               (SELECT retained_cost_vnd FROM owner_budget_month_counters WHERE owner_principal_id = ? AND usage_month = ? AND expires_at > ?),
               (SELECT retained_cost_vnd FROM budget_month_counters WHERE user_id = ? AND usage_month = ? AND expires_at > ?),
               0
             )
           AS total_vnd`
      )
      .bind(
        ownerPrincipalId,
        params.userId,
        monthKey,
        ownerPrincipalId,
        params.userId,
        monthKey,
        nowIso,
        ownerPrincipalId,
        monthKey,
        nowIso,
        params.userId,
        monthKey,
        nowIso
      )
      .first<{ total_vnd: number }>()
    const monthTotal = Number(monthTotals?.total_vnd ?? 0)
    const exceedsInternalStop =
      reserveVnd > 0
        ? monthTotal + reserveVnd > policy.internal_stop_vnd
        : monthTotal >= policy.internal_stop_vnd
    if (exceedsInternalStop) {
      throw new CostGovernorError(
        429,
        'INTERNAL_EMERGENCY_STOP_VND',
        `Đã chạm ngưỡng dừng nội bộ (${monthTotal}/${policy.internal_stop_vnd} VND/tháng).`
      )
    }
    const exceedsMonthlyHardCap =
      reserveVnd > 0
        ? monthTotal + reserveVnd > policy.monthly_hard_cap_vnd
        : monthTotal >= policy.monthly_hard_cap_vnd
    if (exceedsMonthlyHardCap) {
      throw new CostGovernorError(
        429,
        'MONTHLY_HARD_CAP_REACHED',
        `Đã chạm giới hạn cứng tháng (${policy.monthly_hard_cap_vnd} VND).`
      )
    }

    const dailyJobsCountRow = await params.db
      .prepare(
        `SELECT
           (SELECT COUNT(DISTINCT COALESCE(job_id, usage_id))
            FROM usage_ledger
            WHERE (owner_principal_id = ? OR (owner_principal_id = '' AND user_id = ?))
              AND usage_date = ? AND (job_id IS NULL OR job_id != ?))
           + COALESCE(
               (SELECT retained_calls FROM owner_budget_day_counters WHERE owner_principal_id = ? AND usage_date = ? AND expires_at > ?),
               (SELECT retained_calls FROM budget_day_counters WHERE user_id = ? AND usage_date = ? AND expires_at > ?),
               0
             ) AS cnt`
      )
      .bind(
        ownerPrincipalId,
        params.userId,
        dateKey,
        params.jobId,
        ownerPrincipalId,
        dateKey,
        nowIso,
        params.userId,
        dateKey,
        nowIso
      )
      .first<{ cnt: number }>()
    if (Number(dailyJobsCountRow?.cnt ?? 0) >= policy.max_jobs_per_day) {
      throw new CostGovernorError(
        429,
        'DAILY_JOB_LIMIT_REACHED',
        `Đã đạt tối đa ${policy.max_jobs_per_day} AI jobs trong ngày.`
      )
    }

    const monthlyJobsCountRow = await params.db
      .prepare(
        `SELECT
           (SELECT COUNT(DISTINCT COALESCE(job_id, usage_id))
            FROM usage_ledger
            WHERE (owner_principal_id = ? OR (owner_principal_id = '' AND user_id = ?))
              AND usage_month = ? AND (job_id IS NULL OR job_id != ?))
           + COALESCE(
               (SELECT retained_calls FROM owner_budget_month_counters WHERE owner_principal_id = ? AND usage_month = ? AND expires_at > ?),
               (SELECT retained_calls FROM budget_month_counters WHERE user_id = ? AND usage_month = ? AND expires_at > ?),
               0
             ) AS cnt`
      )
      .bind(
        ownerPrincipalId,
        params.userId,
        monthKey,
        params.jobId,
        ownerPrincipalId,
        monthKey,
        nowIso,
        params.userId,
        monthKey,
        nowIso
      )
      .first<{ cnt: number }>()
    if (Number(monthlyJobsCountRow?.cnt ?? 0) >= maxJobsPerMonth) {
      throw new CostGovernorError(
        429,
        'MONTHLY_JOB_LIMIT_REACHED',
        `Đã đạt tối đa ${maxJobsPerMonth} AI jobs trong tháng.`
      )
    }

    throw new CostGovernorError(
      429,
      'DAILY_HARD_CAP_REACHED',
      `Đã chạm giới hạn chi tiêu ngày (${policy.daily_hard_cap_vnd} VND/ngày).`
    )
  }

  return { policy, reservationId, ownerPrincipalId, dateKey, monthKey }
}

export async function settleBudgetReservation(params: {
  db: D1Database
  reservationId: string
  userId: string
  ownerPrincipalId?: string
  jobId: string
  attemptNo: number
  provider: string
  modelId: string
  agentKey: AgentKey
  inputTokens: number
  outputTokens: number
  estimatedCostVnd: number
  reservedVnd?: number
  dateKey: string
  monthKey: string
  billingMode: string
  violationGuard?: {
    violationCode: string
    reasonMsg: string
  } | null
  nowMs: number
}): Promise<void> {
  const nowIso = new Date(params.nowMs).toISOString()
  const resolvedOwner = params.ownerPrincipalId?.trim() || formatDefaultLocalOwnerPrincipal(params.userId)
  const ownerStateKey = buildOwnerEmergencyStateKey(resolvedOwner)
  const overageDeltaVnd =
    params.reservedVnd !== undefined && Number.isFinite(params.reservedVnd)
      ? Math.max(0, Math.ceil(params.estimatedCostVnd) - Math.max(0, Math.floor(params.reservedVnd)))
      : 0

  const stmts: D1PreparedStatement[] = [
    params.db
      .prepare(
        `INSERT INTO usage_ledger (
           usage_id, user_id, owner_principal_id, job_id, attempt_no, provider, model_id, agent_key,
           input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
         )
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1
           FROM budget_reservations br
           WHERE br.reservation_id = ? AND br.user_id = ?
         )
         ON CONFLICT(user_id, job_id, attempt_no) WHERE job_id IS NOT NULL DO NOTHING`
      )
      .bind(
        `usg_${crypto.randomUUID()}`,
        params.userId,
        resolvedOwner,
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
        nowIso,
        params.reservationId,
        params.userId
      ),
  ]

  // If workspace deletion ran mid-flight and already folded reservedVnd into retained counters,
  // fold any positive overage delta (actualCost - reservedVnd) into both owner & user retained counters
  // atomically and idempotently (keyed by deterministic audit_id).
  if (overageDeltaVnd > 0) {
    const overageAuditId = `ovg:${params.userId}:${params.jobId}:${params.attemptNo}`
    stmts.push(
      params.db
        .prepare(
          `INSERT INTO owner_budget_month_counters (
             owner_principal_id, usage_month, retained_cost_vnd, retained_calls, expires_at, updated_at
           )
           SELECT
             ?, ?, ?, 0,
             strftime('%Y-%m-08T00:00:00.000Z', date(? || '-01', '+1 month')),
             ?
           WHERE NOT EXISTS (
             SELECT 1 FROM budget_reservations br WHERE br.reservation_id = ? AND br.user_id = ?
           )
             AND NOT EXISTS (
               SELECT 1 FROM usage_ledger ul WHERE ul.user_id = ? AND ul.job_id = ? AND ul.attempt_no = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM security_audit_logs sal WHERE sal.audit_id = ?
             )
           ON CONFLICT(owner_principal_id, usage_month) DO UPDATE SET
             retained_cost_vnd = CASE
               WHEN owner_budget_month_counters.expires_at <= excluded.updated_at THEN excluded.retained_cost_vnd
               ELSE owner_budget_month_counters.retained_cost_vnd + excluded.retained_cost_vnd
             END,
             expires_at = excluded.expires_at,
             updated_at = excluded.updated_at`
        )
        .bind(
          resolvedOwner,
          params.monthKey,
          overageDeltaVnd,
          params.monthKey,
          nowIso,
          params.reservationId,
          params.userId,
          params.userId,
          params.jobId,
          params.attemptNo,
          overageAuditId
        ),
      params.db
        .prepare(
          `INSERT INTO owner_budget_day_counters (
             owner_principal_id, usage_date, retained_cost_vnd, retained_calls, expires_at, updated_at
           )
           SELECT
             ?, ?, ?, 0,
             strftime('%Y-%m-%dT00:00:00.000Z', date(?, '+7 days')),
             ?
           WHERE NOT EXISTS (
             SELECT 1 FROM budget_reservations br WHERE br.reservation_id = ? AND br.user_id = ?
           )
             AND NOT EXISTS (
               SELECT 1 FROM usage_ledger ul WHERE ul.user_id = ? AND ul.job_id = ? AND ul.attempt_no = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM security_audit_logs sal WHERE sal.audit_id = ?
             )
           ON CONFLICT(owner_principal_id, usage_date) DO UPDATE SET
             retained_cost_vnd = CASE
               WHEN owner_budget_day_counters.expires_at <= excluded.updated_at THEN excluded.retained_cost_vnd
               ELSE owner_budget_day_counters.retained_cost_vnd + excluded.retained_cost_vnd
             END,
             expires_at = excluded.expires_at,
             updated_at = excluded.updated_at`
        )
        .bind(
          resolvedOwner,
          params.dateKey,
          overageDeltaVnd,
          params.dateKey,
          nowIso,
          params.reservationId,
          params.userId,
          params.userId,
          params.jobId,
          params.attemptNo,
          overageAuditId
        ),
      params.db
        .prepare(
          `INSERT INTO budget_month_counters (
             user_id, usage_month, retained_cost_vnd, retained_calls, expires_at, updated_at
           )
           SELECT
             ?, ?, ?, 0,
             strftime('%Y-%m-08T00:00:00.000Z', date(? || '-01', '+1 month')),
             ?
           WHERE NOT EXISTS (
             SELECT 1 FROM budget_reservations br WHERE br.reservation_id = ? AND br.user_id = ?
           )
             AND NOT EXISTS (
               SELECT 1 FROM usage_ledger ul WHERE ul.user_id = ? AND ul.job_id = ? AND ul.attempt_no = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM security_audit_logs sal WHERE sal.audit_id = ?
             )
           ON CONFLICT(user_id, usage_month) DO UPDATE SET
             retained_cost_vnd = CASE
               WHEN budget_month_counters.expires_at <= excluded.updated_at THEN excluded.retained_cost_vnd
               ELSE budget_month_counters.retained_cost_vnd + excluded.retained_cost_vnd
             END,
             expires_at = excluded.expires_at,
             updated_at = excluded.updated_at`
        )
        .bind(
          params.userId,
          params.monthKey,
          overageDeltaVnd,
          params.monthKey,
          nowIso,
          params.reservationId,
          params.userId,
          params.userId,
          params.jobId,
          params.attemptNo,
          overageAuditId
        ),
      params.db
        .prepare(
          `INSERT INTO budget_day_counters (
             user_id, usage_date, retained_cost_vnd, retained_calls, expires_at, updated_at
           )
           SELECT
             ?, ?, ?, 0,
             strftime('%Y-%m-%dT00:00:00.000Z', date(?, '+7 days')),
             ?
           WHERE NOT EXISTS (
             SELECT 1 FROM budget_reservations br WHERE br.reservation_id = ? AND br.user_id = ?
           )
             AND NOT EXISTS (
               SELECT 1 FROM usage_ledger ul WHERE ul.user_id = ? AND ul.job_id = ? AND ul.attempt_no = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM security_audit_logs sal WHERE sal.audit_id = ?
             )
           ON CONFLICT(user_id, usage_date) DO UPDATE SET
             retained_cost_vnd = CASE
               WHEN budget_day_counters.expires_at <= excluded.updated_at THEN excluded.retained_cost_vnd
               ELSE budget_day_counters.retained_cost_vnd + excluded.retained_cost_vnd
             END,
             expires_at = excluded.expires_at,
             updated_at = excluded.updated_at`
        )
        .bind(
          params.userId,
          params.dateKey,
          overageDeltaVnd,
          params.dateKey,
          nowIso,
          params.reservationId,
          params.userId,
          params.userId,
          params.jobId,
          params.attemptNo,
          overageAuditId
        ),
      params.db
        .prepare(
          `INSERT OR IGNORE INTO security_audit_logs (
             audit_id, user_id, device_id, event_type, outcome, reason_code, created_at
           )
           SELECT ?, ?, NULL, 'settlement_overage_retained', 'allow', ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM budget_reservations br WHERE br.reservation_id = ? AND br.user_id = ?
           )
             AND NOT EXISTS (
               SELECT 1 FROM usage_ledger ul WHERE ul.user_id = ? AND ul.job_id = ? AND ul.attempt_no = ?
             )`
        )
        .bind(
          overageAuditId,
          params.userId,
          `OVERAGE_RETAINED_${overageDeltaVnd}`,
          nowIso,
          params.reservationId,
          params.userId,
          params.userId,
          params.jobId,
          params.attemptNo
        )
    )
  }

  stmts.push(
    params.db
      .prepare(
        `UPDATE budget_reservations
         SET status = 'settled'
         WHERE reservation_id = ? AND user_id = ? AND status = 'reserved'`
      )
      .bind(params.reservationId, params.userId)
  )

  if (params.violationGuard) {
    const safeReason = params.violationGuard.reasonMsg.slice(0, 240)
    stmts.push(
      params.db
        .prepare(
          `INSERT INTO agent_state (user_id, agent_key, mode, last_error, updated_at)
           VALUES (?, '*', 'emergency_stop', ?, ?)
           ON CONFLICT(user_id, agent_key) DO UPDATE SET
             mode = 'emergency_stop',
             last_error = excluded.last_error,
             updated_at = excluded.updated_at`
        )
        .bind(params.userId, safeReason, nowIso),
      params.db
        .prepare(
          `INSERT INTO agent_state (user_id, agent_key, mode, last_error, updated_at)
           VALUES (?, '*', 'emergency_stop', ?, ?)
           ON CONFLICT(user_id, agent_key) DO UPDATE SET
             mode = 'emergency_stop',
             last_error = excluded.last_error,
             updated_at = excluded.updated_at`
        )
        .bind(ownerStateKey, safeReason, nowIso),
      params.db
        .prepare(
          `UPDATE budget_policies
           SET paid_api_locked = 1,
               updated_at = ?
           WHERE user_id = ?`
        )
        .bind(nowIso, params.userId),
      params.db
        .prepare(
          `INSERT INTO security_audit_logs (audit_id, user_id, device_id, event_type, outcome, reason_code, created_at)
           VALUES (?, ?, NULL, 'settlement_guard_violation', 'deny', ?, ?)`
        )
        .bind(`aud_${crypto.randomUUID()}`, params.userId, params.violationGuard.violationCode, nowIso)
    )
  }

  await params.db.batch(stmts)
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
  const ownerPrincipalId = await resolveEffectiveOwnerPrincipalForUser({
    db: params.db,
    env: params.env,
    userId: params.userId,
  })
  const { dateKey, monthKey, timeZone } = getDateAndMonthInTimezone(params.nowMs, policy.timezone)
  const nowIso = new Date(params.nowMs).toISOString()
  const totals = await params.db
    .prepare(
      `SELECT
         COALESCE(SUM(estimated_cost_vnd), 0) AS monthly_vnd,
         COALESCE(SUM(CASE WHEN usage_date = ? THEN estimated_cost_vnd ELSE 0 END), 0) AS daily_vnd,
         COUNT(DISTINCT COALESCE(job_id, usage_id)) AS calls
       FROM usage_ledger
       WHERE (owner_principal_id = ? OR (owner_principal_id = '' AND user_id = ?))
         AND usage_month = ?`
    )
    .bind(dateKey, ownerPrincipalId, params.userId, monthKey)
    .first<{ monthly_vnd: number; daily_vnd: number; calls: number }>()

  const retainedRow = await params.db
    .prepare(
      `SELECT
         COALESCE(
           (SELECT retained_cost_vnd FROM owner_budget_month_counters WHERE owner_principal_id = ? AND usage_month = ? AND expires_at > ?),
           (SELECT retained_cost_vnd FROM budget_month_counters WHERE user_id = ? AND usage_month = ? AND expires_at > ?),
           0
         ) AS retained_vnd,
         COALESCE(
           (SELECT retained_calls FROM owner_budget_month_counters WHERE owner_principal_id = ? AND usage_month = ? AND expires_at > ?),
           (SELECT retained_calls FROM budget_month_counters WHERE user_id = ? AND usage_month = ? AND expires_at > ?),
           0
         ) AS retained_calls`
    )
    .bind(
      ownerPrincipalId,
      monthKey,
      nowIso,
      params.userId,
      monthKey,
      nowIso,
      ownerPrincipalId,
      monthKey,
      nowIso,
      params.userId,
      monthKey,
      nowIso
    )
    .first<{ retained_vnd: number; retained_calls: number }>()

  const retainedDayRow = await params.db
    .prepare(
      `SELECT
         COALESCE(
           (SELECT retained_cost_vnd FROM owner_budget_day_counters WHERE owner_principal_id = ? AND usage_date = ? AND expires_at > ?),
           (SELECT retained_cost_vnd FROM budget_day_counters WHERE user_id = ? AND usage_date = ? AND expires_at > ?),
           0
         ) AS retained_vnd`
    )
    .bind(ownerPrincipalId, dateKey, nowIso, params.userId, dateKey, nowIso)
    .first<{ retained_vnd: number }>()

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
       WHERE (owner_principal_id = ? OR (owner_principal_id = '' AND user_id = ?))
         AND usage_month = ?
       GROUP BY agent_key, provider, model_id`
    )
    .bind(ownerPrincipalId, params.userId, monthKey)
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
    dailyEstimatedVnd: Number(totals?.daily_vnd ?? 0) + Number(retainedDayRow?.retained_vnd ?? 0),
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
  const cutoffIso = new Date(params.nowMs).toISOString()
  const monthRes = await params.db
    .prepare(`DELETE FROM budget_month_counters WHERE expires_at <= ?`)
    .bind(cutoffIso)
    .run()
  await params.db
    .prepare(`DELETE FROM budget_day_counters WHERE expires_at <= ?`)
    .bind(cutoffIso)
    .run()
  const ownerMonthRes = await params.db
    .prepare(`DELETE FROM owner_budget_month_counters WHERE expires_at <= ?`)
    .bind(cutoffIso)
    .run()
  await params.db
    .prepare(`DELETE FROM owner_budget_day_counters WHERE expires_at <= ?`)
    .bind(cutoffIso)
    .run()
  return Math.max(Number(monthRes.meta?.changes ?? 0), Number(ownerMonthRes.meta?.changes ?? 0))
}

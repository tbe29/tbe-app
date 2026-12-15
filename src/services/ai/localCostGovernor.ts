/**
 * MyLife — Phase AI-6.3: Local Cost Governance & Emergency Control
 *
 * Fail-closed VND budget enforcement (`<= 50,000 VND/month`, target `0 VND`):
 * - Monthly hard cap 50,000 VND, internal stop 45,000 VND, strong warning 40,000 VND, warning 30,000 VND.
 * - Unknown pricing, unverified billing, unknown FX rate, locked paid provider, Emergency Stop,
 *   or active kill switch MUST block execution fail-closed.
 * - Atomic in-process reservations prevent concurrent Promise.all budget overshoot.
 */

import { AiPipelineError } from './aiContracts'
import { getGeminiModelCapability } from './geminiAdapter'

export const AI_MONTHLY_HARD_CAP_VND = 50_000
export const AI_INTERNAL_STOP_VND = 45_000
export const AI_STRONG_WARNING_VND = 40_000
export const AI_WARNING_VND = 30_000
export const AI_DEFAULT_DAILY_HARD_CAP_VND = 1_600
export const AI_DEFAULT_MAX_COST_PER_REQUEST_VND = 500
export const AI_DEFAULT_MAX_JOBS_PER_DAY = 25
export const AI_DEFAULT_MAX_JOBS_PER_MONTH = 300
export const AI_DEFAULT_MAX_TOKENS_PER_CALL = 4_000
export const AI_DEFAULT_MAX_OUTPUT_TOKENS = 1_000

export type BudgetThresholdStage =
  | 'normal'
  | 'warning'
  | 'strong_warning'
  | 'internal_stop'
  | 'hard_cap_blocked'

export interface LocalBudgetPolicyState {
  monthlyHardCapVnd: number
  internalStopVnd: number
  dailyHardCapVnd: number
  maxCostPerRequestVnd: number
  maxJobsPerDay: number
  maxJobsPerMonth: number
  maxTokensPerCall: number
  maxOutputTokens: number
  paidProviderLocked: boolean
  billingVerified: boolean
  emergencyStop: boolean
  providerKillSwitch: boolean
  fxVndPerUsd: number | null
}

export interface LocalUsageLedgerEntry {
  usageKey: string
  correlationId: string
  attemptNo: number
  monthKey: string
  dateKey: string
  providerId: string
  modelId: string
  isPaid: boolean
  inputTokens: number
  outputTokens: number
  estimatedCostVnd: number
  createdAt: string
}

export interface ActiveReservation {
  reservationId: string
  correlationId: string
  monthKey: string
  dateKey: string
  reservedVnd: number
  createdAtMs: number
}

export type LocalBudgetAuthorityMode = 'local_ux_estimate_only' | 'server_gateway_d1'

export interface CostStatusSummary {
  monthKey: string
  dateKey: string
  budgetAuthority: LocalBudgetAuthorityMode
  authoritativeServerConnected: false
  paidAuthorizationBlockedReason: string
  monthlySpentVnd: number
  monthlyReservedVnd: number
  localEstimatedSpentVnd: number
  localEstimatedReservedVnd: number
  dailySpentVnd: number
  dailyCallsCount: number
  monthlyCallsCount: number
  actualOutOfPocketVnd: number
  thresholdStage: BudgetThresholdStage
  pricingVerificationStatus: 'pricing_unverified' | 'verified'
  monthlyHardCapVnd: number
  internalStopVnd: number
  dailyHardCapVnd: number
  maxCostPerRequestVnd: number
  maxJobsPerDay: number
  maxJobsPerMonth: number
  paidProviderLocked: boolean
  emergencyStop: boolean
  providerKillSwitch: boolean
}

export function classifyBudgetStage(spentVnd: number): BudgetThresholdStage {
  if (spentVnd >= AI_MONTHLY_HARD_CAP_VND) return 'hard_cap_blocked'
  if (spentVnd >= AI_INTERNAL_STOP_VND) return 'internal_stop'
  if (spentVnd >= AI_STRONG_WARNING_VND) return 'strong_warning'
  if (spentVnd >= AI_WARNING_VND) return 'warning'
  return 'normal'
}

export function getDefaultLocalBudgetPolicy(): LocalBudgetPolicyState {
  return {
    monthlyHardCapVnd: AI_MONTHLY_HARD_CAP_VND,
    internalStopVnd: AI_INTERNAL_STOP_VND,
    dailyHardCapVnd: AI_DEFAULT_DAILY_HARD_CAP_VND,
    maxCostPerRequestVnd: AI_DEFAULT_MAX_COST_PER_REQUEST_VND,
    maxJobsPerDay: AI_DEFAULT_MAX_JOBS_PER_DAY,
    maxJobsPerMonth: AI_DEFAULT_MAX_JOBS_PER_MONTH,
    maxTokensPerCall: AI_DEFAULT_MAX_TOKENS_PER_CALL,
    maxOutputTokens: AI_DEFAULT_MAX_OUTPUT_TOKENS,
    paidProviderLocked: true,
    billingVerified: false,
    emergencyStop: false,
    providerKillSwitch: false,
    fxVndPerUsd: null,
  }
}

export function computeFailClosedCostVnd(params: {
  modelId: string
  isPaid: boolean
  inputTokens: number
  outputTokens: number
  fxVndPerUsd: number | null
}): number {
  if (!params.isPaid) {
    return 0
  }
  const capability = getGeminiModelCapability(params.modelId)
  if (
    !capability ||
    !capability.pricingKnown ||
    capability.paidInputUsdPer1MTokens === null ||
    capability.paidOutputUsdPer1MTokens === null
  ) {
    throw new AiPipelineError({
      code: 'UNKNOWN_MODEL_PRICING',
      category: 'budget_blocked',
      message: `Không rõ đơn giá cho model "${params.modelId}" (fail closed).`,
    })
  }
  if (
    typeof params.fxVndPerUsd !== 'number' ||
    !Number.isFinite(params.fxVndPerUsd) ||
    params.fxVndPerUsd <= 0
  ) {
    throw new AiPipelineError({
      code: 'UNKNOWN_FX_CONVERSION',
      category: 'budget_blocked',
      message: 'Thiếu tỷ giá USD/VND xác thực cho model trả phí (fail closed).',
    })
  }

  const usd =
    (Math.max(0, params.inputTokens) * capability.paidInputUsdPer1MTokens +
      Math.max(0, params.outputTokens) * capability.paidOutputUsdPer1MTokens) /
    1_000_000
  return Math.ceil(usd * params.fxVndPerUsd)
}

export class LocalCostGovernor {
  private policy: LocalBudgetPolicyState
  private ledger: LocalUsageLedgerEntry[]
  private reservations = new Map<string, ActiveReservation>()

  constructor(initial?: {
    policy?: Partial<LocalBudgetPolicyState>
    ledger?: LocalUsageLedgerEntry[]
  }) {
    this.policy = { ...getDefaultLocalBudgetPolicy(), ...(initial?.policy ?? {}) }
    this.ledger = [...(initial?.ledger ?? [])]
  }

  getPolicy(): LocalBudgetPolicyState {
    return { ...this.policy }
  }

  updatePolicy(patch: Partial<LocalBudgetPolicyState>): LocalBudgetPolicyState {
    this.policy = {
      ...this.policy,
      ...patch,
      // Hard safety ceiling: monthlyHardCapVnd can never exceed 50,000 VND
      monthlyHardCapVnd: Math.min(
        AI_MONTHLY_HARD_CAP_VND,
        Math.max(0, Math.floor(patch.monthlyHardCapVnd ?? this.policy.monthlyHardCapVnd))
      ),
      internalStopVnd: Math.min(
        AI_INTERNAL_STOP_VND,
        Math.max(0, Math.floor(patch.internalStopVnd ?? this.policy.internalStopVnd))
      ),
    }
    return this.getPolicy()
  }

  getLedger(): LocalUsageLedgerEntry[] {
    return this.ledger.map((e) => ({ ...e }))
  }

  getSummary(nowIso = new Date().toISOString()): CostStatusSummary {
    const dateKey = nowIso.slice(0, 10)
    const monthKey = dateKey.slice(0, 7)

    const monthlyEntries = this.ledger.filter((e) => e.monthKey === monthKey)
    const monthlySpentVnd = monthlyEntries.reduce((sum, e) => sum + e.estimatedCostVnd, 0)
    const dailyEntries = this.ledger.filter((e) => e.dateKey === dateKey)
    const dailySpentVnd = dailyEntries.reduce((sum, e) => sum + e.estimatedCostVnd, 0)
    const monthlyReservedVnd = Array.from(this.reservations.values())
      .filter((r) => r.monthKey === monthKey)
      .reduce((sum, r) => sum + r.reservedVnd, 0)

    return {
      monthKey,
      dateKey,
      budgetAuthority: 'local_ux_estimate_only',
      authoritativeServerConnected: false,
      paidAuthorizationBlockedReason: 'PAID_REQUIRES_SERVER_GATEWAY_D1_AUTHORITY',
      monthlySpentVnd,
      monthlyReservedVnd,
      localEstimatedSpentVnd: monthlySpentVnd,
      localEstimatedReservedVnd: monthlyReservedVnd,
      dailySpentVnd,
      dailyCallsCount: dailyEntries.length,
      monthlyCallsCount: monthlyEntries.length,
      actualOutOfPocketVnd: 0,
      thresholdStage: classifyBudgetStage(monthlySpentVnd + monthlyReservedVnd),
      pricingVerificationStatus: 'pricing_unverified',
      monthlyHardCapVnd: this.policy.monthlyHardCapVnd,
      internalStopVnd: this.policy.internalStopVnd,
      dailyHardCapVnd: this.policy.dailyHardCapVnd,
      maxCostPerRequestVnd: this.policy.maxCostPerRequestVnd,
      maxJobsPerDay: this.policy.maxJobsPerDay,
      maxJobsPerMonth: this.policy.maxJobsPerMonth,
      paidProviderLocked: this.policy.paidProviderLocked,
      emergencyStop: this.policy.emergencyStop,
      providerKillSwitch: this.policy.providerKillSwitch,
    }
  }

  /**
   * LocalCostGovernor is single-device UX estimation only.
   * Client pipelines MUST reject any attempt to authorize paid API execution from localStorage alone.
   */
  assertLocalOnlyAuthorityPermitsExecution(params: {
    isPaid: boolean
    correlationId: string
  }): void {
    if (params.isPaid) {
      throw new AiPipelineError({
        code: 'SERVER_GATEWAY_AUTHORITY_REQUIRED',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message:
          'Ngân sách cục bộ chỉ là ước lượng UX trên 1 thiết bị; không thể cấp quyền gọi API trả phí nếu thiếu Gateway D1 server authority.',
      })
    }
  }

  reserve(params: {
    correlationId: string
    modelId: string
    isPaid: boolean
    estimatedInputTokens: number
    maxOutputTokens: number
    nowIso?: string
  }): ActiveReservation {
    const nowIso = params.nowIso ?? new Date().toISOString()
    const dateKey = nowIso.slice(0, 10)
    const monthKey = dateKey.slice(0, 7)

    if (this.policy.emergencyStop) {
      throw new AiPipelineError({
        code: 'EMERGENCY_STOP_ACTIVE',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message: 'Emergency Stop đang bật; chặn toàn bộ lượt gọi AI.',
      })
    }
    if (this.policy.providerKillSwitch) {
      throw new AiPipelineError({
        code: 'PROVIDER_KILL_SWITCH_ACTIVE',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message: 'Công tắc ngắt Provider (Kill Switch) đang bật.',
      })
    }
    if (params.isPaid) {
      if (this.policy.paidProviderLocked) {
        throw new AiPipelineError({
          code: 'PAID_API_LOCKED',
          category: 'budget_blocked',
          correlationId: params.correlationId,
          message: 'Paid Provider đang bị khóa cứng để đảm bảo chi phí 0 VND.',
        })
      }
      if (!this.policy.billingVerified) {
        throw new AiPipelineError({
          code: 'FAIL_CLOSED_BILLING_UNKNOWN',
          category: 'budget_blocked',
          correlationId: params.correlationId,
          message: 'Trạng thái billing chưa xác minh (fail closed).',
        })
      }
    }

    if (params.estimatedInputTokens > this.policy.maxTokensPerCall) {
      throw new AiPipelineError({
        code: 'TOKEN_LIMIT_EXCEEDED',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message: `Ước lượng ${params.estimatedInputTokens} tokens vượt giới hạn ${this.policy.maxTokensPerCall}/lần gọi.`,
      })
    }

    const worstCaseVnd = computeFailClosedCostVnd({
      modelId: params.modelId,
      isPaid: params.isPaid,
      inputTokens: params.estimatedInputTokens,
      outputTokens: Math.min(this.policy.maxOutputTokens, params.maxOutputTokens),
      fxVndPerUsd: this.policy.fxVndPerUsd,
    })

    if (worstCaseVnd > this.policy.maxCostPerRequestVnd) {
      throw new AiPipelineError({
        code: 'PER_REQUEST_COST_LIMIT_EXCEEDED',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message: `Chi phí tối đa 1 request (${worstCaseVnd} VND) vượt trần ${this.policy.maxCostPerRequestVnd} VND.`,
      })
    }

    const summary = this.getSummary(nowIso)
    if (summary.dailyCallsCount + this.reservations.size >= this.policy.maxJobsPerDay) {
      throw new AiPipelineError({
        code: 'DAILY_JOB_LIMIT_REACHED',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message: `Đã đạt giới hạn ${this.policy.maxJobsPerDay} lượt AI/ngày.`,
      })
    }
    if (summary.monthlyCallsCount + this.reservations.size >= this.policy.maxJobsPerMonth) {
      throw new AiPipelineError({
        code: 'MONTHLY_JOB_LIMIT_REACHED',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message: `Đã đạt giới hạn ${this.policy.maxJobsPerMonth} lượt AI/tháng.`,
      })
    }

    const projectedMonthly = summary.monthlySpentVnd + summary.monthlyReservedVnd + worstCaseVnd
    if (projectedMonthly >= this.policy.internalStopVnd && worstCaseVnd > 0) {
      throw new AiPipelineError({
        code:
          projectedMonthly >= this.policy.monthlyHardCapVnd
            ? 'MONTHLY_HARD_CAP_REACHED'
            : 'INTERNAL_STOP_THRESHOLD_REACHED',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message: `Ngân sách dự kiến (${projectedMonthly} VND) chạm ngưỡng dừng bảo vệ.`,
      })
    }

    const dailyReservedVnd = Array.from(this.reservations.values())
      .filter((r) => r.dateKey === dateKey)
      .reduce((sum, r) => sum + r.reservedVnd, 0)
    if (summary.dailySpentVnd + dailyReservedVnd + worstCaseVnd > this.policy.dailyHardCapVnd && worstCaseVnd > 0) {
      throw new AiPipelineError({
        code: 'DAILY_HARD_CAP_REACHED',
        category: 'budget_blocked',
        correlationId: params.correlationId,
        message: `Vượt hạn mức ngày ${this.policy.dailyHardCapVnd} VND.`,
      })
    }

    const reservation: ActiveReservation = {
      reservationId: `res_${params.correlationId}_${this.reservations.size + 1}`,
      correlationId: params.correlationId,
      monthKey,
      dateKey,
      reservedVnd: worstCaseVnd,
      createdAtMs: Date.now(),
    }
    this.reservations.set(reservation.reservationId, reservation)
    return { ...reservation }
  }

  settle(params: {
    reservationId: string
    correlationId: string
    attemptNo: number
    providerId: string
    modelId: string
    isPaid: boolean
    inputTokens: number
    outputTokens: number
    nowIso?: string
  }): LocalUsageLedgerEntry {
    const existingRes = this.reservations.get(params.reservationId)
    if (existingRes) {
      this.reservations.delete(params.reservationId)
    }

    const usageKey = `${params.correlationId}:${params.attemptNo}`
    const duplicate = this.ledger.find((entry) => entry.usageKey === usageKey)
    if (duplicate) {
      return { ...duplicate }
    }

    const nowIso = params.nowIso ?? new Date().toISOString()
    const estimatedCostVnd = computeFailClosedCostVnd({
      modelId: params.modelId,
      isPaid: params.isPaid,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      fxVndPerUsd: this.policy.fxVndPerUsd,
    })

    const entry: LocalUsageLedgerEntry = {
      usageKey,
      correlationId: params.correlationId,
      attemptNo: params.attemptNo,
      monthKey: nowIso.slice(0, 7),
      dateKey: nowIso.slice(0, 10),
      providerId: params.providerId,
      modelId: params.modelId,
      isPaid: params.isPaid,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      estimatedCostVnd,
      createdAt: nowIso,
    }
    this.ledger.push(entry)
    return { ...entry }
  }

  release(reservationId: string): boolean {
    return this.reservations.delete(reservationId)
  }
}

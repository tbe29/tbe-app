import { classifySandboxProviderConfiguration, resolveAiProvider } from '../providers/aiProvider.ts'
import { MockAiProvider, type MockFaultMode } from '../providers/mockProvider.ts'
import type {
  AgentKey,
  AiGenerateResult,
  AiProvider,
  BudgetPolicyRow,
  GatewayEnv,
  ProviderFailureCategory,
  SandboxDiagnosticCode,
  SandboxExecutionStageAttribution,
} from '../types.ts'
import {
  CostGovernorError,
  DEFAULT_MAX_COST_PER_REQUEST_VND,
  ensureDefaultBudgetPolicy,
  releaseBudgetReservation,
  reserveBudgetAtomic,
  resolveConservativeRequestLimits,
  settleBudgetReservation,
} from './costGovernor.ts'
import {
  computeGatewayModelCostVnd,
  GATEWAY_PRICING_VERSION,
  preflightSandboxModelPricing,
  SUPPORTED_PRICING_CURRENCY,
} from './pricing.ts'

export interface EnforcedProviderResolution {
  provider: AiProvider
  fallbackMock: MockAiProvider
  modelId: string
  providerMode: 'mock' | 'gemini_free_synthetic'
}

export interface EnforcedCostReservation {
  provider: AiProvider
  fallbackMock: MockAiProvider
  modelId: string
  pricingVersion: string
  policy: BudgetPolicyRow
  reservationId: string
  ownerPrincipalId?: string
  dateKey: string
  monthKey: string
  isBillableRoute: boolean
  serverVerifiedFreeTier: boolean
  estimatedReserveVnd: number
  maxCostPerRequestVnd?: number
  fxVndPerUsd: number | null
}

export type GatewaySettlementStatus =
  | 'ok'
  | 'per_request_limit_exceeded'
  | 'invalid_usage_fail_closed'
  | 'pricing_invalid_fail_closed'

export interface GatewaySettlementResult {
  authoritativeCostVnd: number
  authoritativeInputTokens: number
  authoritativeOutputTokens: number
  perRequestLimitVnd: number
  exceededPerRequestLimit: boolean
  exceededReservation: boolean
  settlementStatus: GatewaySettlementStatus
  violationCode: string | null
  emergencyStopTriggered: boolean
}

export function parseValidatedFxVndPerUsd(env: GatewayEnv): number | null {
  const raw = env.GEMINI_FX_VND_PER_USD
  if (raw === undefined || raw === null || raw === '') {
    return null
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) {
      throw new CostGovernorError(
        403,
        'UNKNOWN_FX_CONVERSION',
        'GEMINI_FX_VND_PER_USD không hợp lệ hoặc <= 0 (fail closed).'
      )
    }
    return raw
  }
  if (typeof raw !== 'string') {
    throw new CostGovernorError(
      403,
      'UNKNOWN_FX_CONVERSION',
      'GEMINI_FX_VND_PER_USD không hợp lệ (fail closed).'
    )
  }
  const trimmed = raw.trim()
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new CostGovernorError(
      403,
      'UNKNOWN_FX_CONVERSION',
      'GEMINI_FX_VND_PER_USD không hợp lệ (fail closed).'
    )
  }
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num <= 0) {
    throw new CostGovernorError(
      403,
      'UNKNOWN_FX_CONVERSION',
      'GEMINI_FX_VND_PER_USD không hợp lệ hoặc <= 0 (fail closed).'
    )
  }
  return num
}

export function computeWorstCaseGatewayReservationVnd(params: {
  providerId: string
  modelId: string
  isPaid: boolean
  serverVerifiedFreeTier: boolean
  estimatedInputTokens: number
  maxOutputTokens: number
  fxVndPerUsd: number | null
  pricingVersion?: string
  currency?: string
  requireVerifiedPricing?: boolean
}): { estimatedReserveVnd: number; isBillableRoute: boolean } {
  if (
    typeof params.estimatedInputTokens !== 'number' ||
    !Number.isFinite(params.estimatedInputTokens) ||
    params.estimatedInputTokens < 0 ||
    typeof params.maxOutputTokens !== 'number' ||
    !Number.isFinite(params.maxOutputTokens) ||
    params.maxOutputTokens < 0
  ) {
    throw new CostGovernorError(
      400,
      'INVALID_USAGE_TOKENS',
      'Thông số token ước tính không hợp lệ (fail closed).'
    )
  }

  const safeInputTokens = Math.ceil(params.estimatedInputTokens)
  const safeMaxOutputTokens = Math.ceil(params.maxOutputTokens)
  const isMockFree = params.providerId === 'mock' && !params.isPaid
  const isBillableRoute = params.isPaid || (!params.serverVerifiedFreeTier && !isMockFree)

  // Always verify provider/model/pricingVersion/currency membership fail-closed BEFORE any provider call
  const preCheck = preflightSandboxModelPricing({
    providerId: params.providerId,
    modelId: params.modelId,
    pricingVersion: params.pricingVersion,
    currency: params.currency ?? SUPPORTED_PRICING_CURRENCY,
    isPaid: isBillableRoute,
    estimatedInputTokens: safeInputTokens,
    maxOutputTokens: safeMaxOutputTokens,
    fxVndPerUsd: params.fxVndPerUsd,
    requireVerifiedPricing: params.requireVerifiedPricing === true,
  })
  if (!preCheck.ok) {
    throw new CostGovernorError(403, preCheck.code, preCheck.message)
  }

  if (!isBillableRoute) {
    return { estimatedReserveVnd: 0, isBillableRoute: false }
  }

  const totalTokens = safeInputTokens + safeMaxOutputTokens
  return {
    estimatedReserveVnd: totalTokens > 0 ? Math.max(1, preCheck.estimatedCostVnd) : 0,
    isBillableRoute: true,
  }
}

export function toSandboxDiagnosticCode(errorCode: string | null | undefined): SandboxDiagnosticCode {
  const code = (errorCode ?? '').toUpperCase()
  if (code.includes('EMERGENCY_STOP')) return 'EMERGENCY_STOP_ACTIVE'
  if (code.includes('PRICING_UNVERIFIED')) return 'PRICING_UNVERIFIED'
  if (code.includes('LIVE') || code === 'PAID_API_LOCKED' || code === 'GEMINI_LIVE_PREPARED_NOT_EXECUTABLE') {
    return 'LIVE_DISABLED'
  }
  if (code.includes('PERMISSION') || code === 'PROTECTED_MODULE_FORBIDDEN') return 'PERMISSION_BLOCKED'
  if (
    code.includes('CAP_REACHED') ||
    code.includes('LIMIT_REACHED') ||
    code.includes('LIMIT_EXCEEDED') ||
    code.includes('COST_PREFLIGHT')
  ) {
    return 'COST_LIMIT_BLOCKED'
  }
  if (
    code.includes('UNKNOWN_') ||
    code.includes('PROVIDER_MODEL_MISMATCH') ||
    code.includes('AMBIGUOUS_PROVIDER') ||
    code.includes('PROVIDER_CONFIG_INVALID') ||
    code.includes('BILLING')
  ) {
    return 'PROVIDER_CONFIG_INVALID'
  }
  if (code.includes('SYNTHETIC')) return 'SYNTHETIC_ONLY'
  return 'UPSTREAM_NOT_TESTED'
}

export function buildSandboxExecutionAttribution(params: {
  prepared?: boolean
  locallyTested?: boolean
  syntheticExecution?: boolean
}): SandboxExecutionStageAttribution {
  return {
    prepared: params.prepared ?? true,
    locallyTested: params.locallyTested ?? true,
    syntheticExecution: params.syntheticExecution ?? true,
    liveConnectivityTested: false,
    billingVerified: false,
  }
}

export function classifyProviderFailure(errorCode: string | null | undefined): ProviderFailureCategory {
  const code = (errorCode ?? '').toUpperCase()
  if (code.includes('TIMEOUT')) {
    return 'provider_timeout'
  }
  if (
    code === 'INVALID_AI_OUTPUT' ||
    code === 'ACTION_GUARD_BLOCKED' ||
    code === 'GEMINI_RESPONSE_TOO_LARGE' ||
    code === 'EMPTY_PROVIDER_RESPONSE'
  ) {
    return 'invalid_response'
  }
  if (
    code.includes('PERMISSION') ||
    code === 'SYNTHETIC_REQUIRED' ||
    code === 'PROTECTED_MODULE_FORBIDDEN'
  ) {
    return 'permission_denied'
  }
  if (
    code.includes('CAP_REACHED') ||
    code.includes('LIMIT_REACHED') ||
    code.includes('BUDGET') ||
    code.includes('PAID_API') ||
    code.includes('EMERGENCY_STOP') ||
    code.includes('UNKNOWN_MODEL') ||
    code.includes('UNKNOWN_PRICING') ||
    code.includes('UNKNOWN_FX') ||
    code.includes('UNKNOWN_PROVIDER') ||
    code.includes('PROVIDER_MODEL_MISMATCH') ||
    code.includes('BILLING') ||
    code.includes('AMBIGUOUS_PROVIDER')
  ) {
    return 'budget_denied'
  }
  return 'provider_unavailable'
}

export function isSyntheticFallbackExplicitlyPermitted(params: {
  env: GatewayEnv
  provider: AiProvider
  hasProviderOverride: boolean
}): boolean {
  return (
    params.env.ENVIRONMENT === 'local_synthetic_test' &&
    params.env.AI_DATA_MODE === 'synthetic_only' &&
    params.env.AI_ALLOW_SYNTHETIC_FALLBACK === 'true' &&
    params.provider.providerId === 'gemini_free_synthetic' &&
    !params.hasProviderOverride
  )
}

export async function prepareAndReserveGatewayExecution(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  jobId: string
  attemptNo: number
  agentKey: AgentKey
  estimatedInputTokens: number
  simulateFault?: MockFaultMode
  providerOverride?: AiProvider
  nowMs: number
}): Promise<EnforcedCostReservation> {
  const cfgInspection = classifySandboxProviderConfiguration(params.env)
  const { maxCostPerRequestVnd } = resolveConservativeRequestLimits(params.env)

  const pricingVersion =
    typeof params.env.GEMINI_PRICING_VERSION === 'string' && params.env.GEMINI_PRICING_VERSION.trim()
      ? params.env.GEMINI_PRICING_VERSION.trim()
      : GATEWAY_PRICING_VERSION
  const fxVndPerUsd = parseValidatedFxVndPerUsd(params.env)

  let resolved: ReturnType<typeof resolveAiProvider>
  if (params.providerOverride || params.simulateFault) {
    const fallbackMock = new MockAiProvider()
    if (
      params.simulateFault &&
      (params.env.ENVIRONMENT !== 'local_synthetic_test' || params.env.ALLOW_TEST_FAULTS !== 'true')
    ) {
      throw new CostGovernorError(
        403,
        'FAULT_SIMULATION_DISABLED',
        'Không cho phép simulateFault ngoài môi trường kiểm thử nội bộ (ALLOW_TEST_FAULTS=true).'
      )
    }
    if (!cfgInspection.valid) {
      throw new CostGovernorError(
        403,
        cfgInspection.blockReasonCode ?? 'PROVIDER_CONFIG_INVALID',
        cfgInspection.blockReasonMessage ?? 'Cấu hình provider không hợp lệ hoặc bị khóa (fail closed).'
      )
    }
    if (params.env.GEMINI_LIVE_ENABLED === 'true' || cfgInspection.normalizedMode === 'gemini_live_enabled') {
      throw new CostGovernorError(
        403,
        'GEMINI_LIVE_DISABLED_IN_SANDBOX',
        'GEMINI_LIVE_ENABLED luôn tắt trong AI-6.13 (fail closed).'
      )
    }
    const provider = params.providerOverride ?? new MockAiProvider({ faultMode: params.simulateFault })
    const modelId =
      provider.providerId === 'mock'
        ? 'mock-synthetic-v1'
        : typeof params.env.GEMINI_MODEL_ID === 'string' && params.env.GEMINI_MODEL_ID.trim()
          ? params.env.GEMINI_MODEL_ID.trim()
          : 'gemini-2.5-flash-lite'
    resolved = {
      primary: provider,
      fallbackMock,
      configuredModelId: modelId,
      providerMode: provider.providerId === 'mock' ? 'mock' : 'gemini_free_synthetic',
    }
  } else {
    resolved = resolveAiProvider(params.env)
  }

  const provider = resolved.primary
  const modelId =
    provider.providerId === 'mock' ? 'mock-synthetic-v1' : resolved.configuredModelId
  const hasLocalTestOverride =
    Boolean(params.providerOverride) && params.env.ENVIRONMENT === 'local_synthetic_test'

  if (!hasLocalTestOverride && provider.providerId !== 'mock' && params.env.GEMINI_BILLING_VERIFIED !== 'true') {
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_BILLING_UNKNOWN',
      'Trạng thái billing chưa được xác minh tường minh (GEMINI_BILLING_VERIFIED phải là "true").'
    )
  }

  const policy = await ensureDefaultBudgetPolicy({
    db: params.db,
    env: params.env,
    userId: params.userId,
    nowMs: params.nowMs,
  })

  if (policy.paid_api_locked === 1 && provider.isPaid) {
    throw new CostGovernorError(
      403,
      'PAID_API_LOCKED',
      'Paid API bị khóa cứng; cấm gọi provider trả phí.'
    )
  }

  // Strictly verify free-tier claim server-side: never trust providerId alone
  // In-memory local test `providerOverride` with `mock_free` + locked paid API is treated as free only when `paid_api_locked === 1`;
  // external Gemini routes require explicit `billing_mode === 'free_synthetic_only'` AND explicit `GEMINI_BILLING_VERIFIED === 'true'`.
  const billingPermitsFreeSynthetic =
    (policy.billing_mode === 'free_synthetic_only' && params.env.GEMINI_BILLING_VERIFIED === 'true') ||
    (policy.billing_mode === 'mock_free' && hasLocalTestOverride)
  const serverVerifiedFreeTier =
    provider.providerId === 'gemini_free_synthetic' &&
    !provider.isPaid &&
    billingPermitsFreeSynthetic &&
    policy.paid_api_locked === 1 &&
    policy.ai_data_mode === 'synthetic_only' &&
    params.env.AI_DATA_MODE === 'synthetic_only' &&
    params.env.GEMINI_BILLING_TIER !== 'paid'

  const { estimatedReserveVnd, isBillableRoute } = computeWorstCaseGatewayReservationVnd({
    providerId: provider.providerId,
    modelId,
    isPaid: provider.isPaid,
    serverVerifiedFreeTier,
    estimatedInputTokens: params.estimatedInputTokens,
    maxOutputTokens: policy.max_output_tokens,
    fxVndPerUsd,
    pricingVersion,
    currency: SUPPORTED_PRICING_CURRENCY,
    requireVerifiedPricing: !hasLocalTestOverride,
  })

  if (
    !Number.isSafeInteger(estimatedReserveVnd) ||
    estimatedReserveVnd < 0 ||
    estimatedReserveVnd > maxCostPerRequestVnd
  ) {
    throw new CostGovernorError(
      429,
      'PER_REQUEST_COST_LIMIT_EXCEEDED',
      `Dự toán chi phí tối đa (${estimatedReserveVnd} VND) vượt trần ${maxCostPerRequestVnd} VND/request (fail closed).`
    )
  }

  const reservation = await reserveBudgetAtomic({
    db: params.db,
    env: params.env,
    userId: params.userId,
    jobId: params.jobId,
    attemptNo: params.attemptNo,
    agentKey: params.agentKey,
    estimatedInputTokens: params.estimatedInputTokens,
    estimatedReserveVnd,
    providerIsPaid: provider.isPaid || isBillableRoute,
    nowMs: params.nowMs,
  })

  return {
    provider,
    fallbackMock: resolved.fallbackMock,
    modelId,
    pricingVersion,
    policy: reservation.policy,
    reservationId: reservation.reservationId,
    ownerPrincipalId: reservation.ownerPrincipalId,
    dateKey: reservation.dateKey,
    monthKey: reservation.monthKey,
    isBillableRoute,
    serverVerifiedFreeTier,
    estimatedReserveVnd,
    maxCostPerRequestVnd,
    fxVndPerUsd,
  }
}

export async function reconcileAndSettleGatewayUsage(params: {
  db: D1Database
  env?: GatewayEnv
  reservation: EnforcedCostReservation
  userId: string
  jobId: string
  attemptNo: number
  agentKey: AgentKey
  usedProviderId: string
  usedModelId: string
  aiResult?: Pick<AiGenerateResult, 'inputTokens' | 'outputTokens'> | null
  fallbackInputTokens: number
  nowMs: number
}): Promise<GatewaySettlementResult> {
  const { maxCostPerRequestVnd: envCap } = params.env
    ? resolveConservativeRequestLimits(params.env)
    : { maxCostPerRequestVnd: DEFAULT_MAX_COST_PER_REQUEST_VND }
  const perRequestLimitVnd = Math.min(
    DEFAULT_MAX_COST_PER_REQUEST_VND,
    envCap,
    params.reservation.maxCostPerRequestVnd ?? DEFAULT_MAX_COST_PER_REQUEST_VND
  )

  const hasValidFallbackIn =
    typeof params.fallbackInputTokens === 'number' &&
    Number.isFinite(params.fallbackInputTokens) &&
    params.fallbackInputTokens >= 0
  const fallbackInCeil = hasValidFallbackIn ? Math.ceil(params.fallbackInputTokens) : 0

  let safeIn: number
  let safeOut: number
  let invalidUsageTokens = false

  if (params.aiResult !== null && params.aiResult !== undefined) {
    const rawIn = params.aiResult.inputTokens
    const rawOut = params.aiResult.outputTokens
    const inOk = typeof rawIn === 'number' && Number.isFinite(rawIn) && rawIn >= 0
    const outOk = typeof rawOut === 'number' && Number.isFinite(rawOut) && rawOut >= 0
    if (!inOk || !outOk) {
      invalidUsageTokens = true
      safeIn = inOk ? Math.ceil(rawIn) : Math.max(fallbackInCeil, params.reservation.policy.max_tokens_per_call)
      safeOut = outOk ? Math.ceil(rawOut) : params.reservation.policy.max_output_tokens
    } else {
      // Never cap or undercount reported actual token usage
      safeIn = Math.ceil(rawIn)
      safeOut = Math.ceil(rawOut)
    }
  } else {
    invalidUsageTokens = !hasValidFallbackIn
    safeIn = fallbackInCeil
    safeOut = 0
  }

  // Server-authoritative cost calculation: ignores untrusted aiResult.estimatedCostVnd completely
  const isMockSettlement = params.usedProviderId === 'mock' && params.usedModelId === 'mock-synthetic-v1'
  const calc = computeGatewayModelCostVnd({
    providerId: isMockSettlement ? 'mock' : params.reservation.provider.providerId,
    modelId: isMockSettlement ? 'mock-synthetic-v1' : params.reservation.modelId,
    pricingVersion: params.reservation.pricingVersion,
    currency: SUPPORTED_PRICING_CURRENCY,
    isPaid: isMockSettlement ? false : params.reservation.isBillableRoute,
    inputTokens: safeIn,
    outputTokens: safeOut,
    fxVndPerUsd: params.reservation.fxVndPerUsd,
  })

  let authoritativeCostVnd: number
  let settlementStatus: GatewaySettlementStatus
  let violationCode: string | null = null

  if (invalidUsageTokens) {
    authoritativeCostVnd = calc.ok
      ? Math.max(calc.estimatedCostVnd, params.reservation.estimatedReserveVnd)
      : params.reservation.estimatedReserveVnd
    settlementStatus = 'invalid_usage_fail_closed'
    violationCode = 'INVALID_USAGE_TOKENS'
  } else if (!calc.ok) {
    authoritativeCostVnd = params.reservation.estimatedReserveVnd
    settlementStatus = 'pricing_invalid_fail_closed'
    violationCode = calc.code
  } else if (calc.estimatedCostVnd > perRequestLimitVnd) {
    // Record full actual authoritative cost — NEVER cap or substitute smaller estimated reservation
    authoritativeCostVnd = calc.estimatedCostVnd
    settlementStatus = 'per_request_limit_exceeded'
    violationCode = 'PER_REQUEST_COST_LIMIT_EXCEEDED'
  } else {
    authoritativeCostVnd = calc.estimatedCostVnd
    settlementStatus = 'ok'
  }

  const exceededPerRequestLimit = authoritativeCostVnd > perRequestLimitVnd
  const exceededReservation = authoritativeCostVnd > params.reservation.estimatedReserveVnd
  const emergencyStopTriggered = settlementStatus !== 'ok' && Boolean(violationCode)
  const violationGuard =
    emergencyStopTriggered && violationCode
      ? {
          violationCode,
          reasonMsg: `Settlement guard [${violationCode}]: cost=${authoritativeCostVnd} VND (cap=${perRequestLimitVnd}, reserved=${params.reservation.estimatedReserveVnd})`,
        }
      : null

  // Single atomic D1 batch: settle usage_ledger + preserve mid-flight overage delta + mark settled + engage Emergency Stop & paid lock
  await settleBudgetReservation({
    db: params.db,
    reservationId: params.reservation.reservationId,
    userId: params.userId,
    ownerPrincipalId: params.reservation.ownerPrincipalId,
    jobId: params.jobId,
    attemptNo: params.attemptNo,
    provider: params.usedProviderId,
    modelId: isMockSettlement ? 'mock-synthetic-v1' : params.reservation.modelId,
    agentKey: params.agentKey,
    inputTokens: safeIn,
    outputTokens: safeOut,
    estimatedCostVnd: authoritativeCostVnd,
    reservedVnd: params.reservation.estimatedReserveVnd,
    dateKey: params.reservation.dateKey,
    monthKey: params.reservation.monthKey,
    billingMode: params.reservation.policy.billing_mode,
    violationGuard,
    nowMs: params.nowMs,
  })
  await releaseBudgetReservation({
    db: params.db,
    reservationId: params.reservation.reservationId,
  })

  return {
    authoritativeCostVnd,
    authoritativeInputTokens: safeIn,
    authoritativeOutputTokens: safeOut,
    perRequestLimitVnd,
    exceededPerRequestLimit,
    exceededReservation,
    settlementStatus,
    violationCode,
    emergencyStopTriggered,
  }
}

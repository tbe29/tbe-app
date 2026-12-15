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
  dateKey: string
  monthKey: string
  isBillableRoute: boolean
  serverVerifiedFreeTier: boolean
  estimatedReserveVnd: number
  fxVndPerUsd: number | null
}

export function parseValidatedFxVndPerUsd(env: GatewayEnv): number | null {
  const raw = env.GEMINI_FX_VND_PER_USD
  if (raw === undefined || raw === null || raw === '') {
    return null
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim())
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
  const isMockFree = params.providerId === 'mock' && !params.isPaid
  const isBillableRoute = params.isPaid || (!params.serverVerifiedFreeTier && !isMockFree)

  // Always verify provider/model/pricingVersion/currency membership fail-closed BEFORE any provider call
  const preCheck = preflightSandboxModelPricing({
    providerId: params.providerId,
    modelId: params.modelId,
    pricingVersion: params.pricingVersion,
    currency: params.currency ?? SUPPORTED_PRICING_CURRENCY,
    isPaid: isBillableRoute,
    estimatedInputTokens: Math.max(0, Math.floor(params.estimatedInputTokens)),
    maxOutputTokens: Math.max(0, Math.floor(params.maxOutputTokens)),
    fxVndPerUsd: params.fxVndPerUsd,
    requireVerifiedPricing: params.requireVerifiedPricing === true,
  })
  if (!preCheck.ok) {
    throw new CostGovernorError(403, preCheck.code, preCheck.message)
  }

  if (!isBillableRoute) {
    return { estimatedReserveVnd: 0, isBillableRoute: false }
  }

  const totalTokens = Math.max(0, params.estimatedInputTokens) + Math.max(0, params.maxOutputTokens)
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
  resolveConservativeRequestLimits(params.env)

  const pricingVersion =
    typeof params.env.GEMINI_PRICING_VERSION === 'string' && params.env.GEMINI_PRICING_VERSION.trim()
      ? params.env.GEMINI_PRICING_VERSION.trim()
      : GATEWAY_PRICING_VERSION
  const fxVndPerUsd = parseValidatedFxVndPerUsd(params.env)

  let resolved: ReturnType<typeof resolveAiProvider>
  if (params.providerOverride || params.simulateFault) {
    const fallbackMock = new MockAiProvider()
    if (!cfgInspection.valid && cfgInspection.normalizedMode === 'invalid') {
      throw new CostGovernorError(
        403,
        cfgInspection.blockReasonCode ?? 'AMBIGUOUS_PROVIDER_CONFIG',
        cfgInspection.blockReasonMessage ?? 'Cấu hình provider không hợp lệ (fail closed).'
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

  if (provider.providerId !== 'mock' && params.env.GEMINI_BILLING_VERIFIED === 'false') {
    throw new CostGovernorError(
      403,
      'FAIL_CLOSED_BILLING_UNKNOWN',
      'Trạng thái billing bị đánh dấu chưa xác minh cho provider ngoài (fail closed).'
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
  // real external Gemini routes require explicit `billing_mode === 'free_synthetic_only'`.
  const billingPermitsFreeSynthetic =
    policy.billing_mode === 'free_synthetic_only' ||
    (policy.billing_mode === 'mock_free' &&
      Boolean(params.providerOverride) &&
      params.env.ENVIRONMENT === 'local_synthetic_test')
  const serverVerifiedFreeTier =
    provider.providerId === 'gemini_free_synthetic' &&
    !provider.isPaid &&
    billingPermitsFreeSynthetic &&
    policy.paid_api_locked === 1 &&
    policy.ai_data_mode === 'synthetic_only' &&
    params.env.AI_DATA_MODE === 'synthetic_only' &&
    params.env.GEMINI_BILLING_VERIFIED !== 'false' &&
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
  })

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
    dateKey: reservation.dateKey,
    monthKey: reservation.monthKey,
    isBillableRoute,
    serverVerifiedFreeTier,
    estimatedReserveVnd,
    fxVndPerUsd,
  }
}

export async function reconcileAndSettleGatewayUsage(params: {
  db: D1Database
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
}): Promise<{ authoritativeCostVnd: number; authoritativeInputTokens: number; authoritativeOutputTokens: number }> {
  const safeIn =
    params.aiResult &&
    typeof params.aiResult.inputTokens === 'number' &&
    Number.isFinite(params.aiResult.inputTokens) &&
    params.aiResult.inputTokens >= 0
      ? Math.min(1_000_000, Math.floor(params.aiResult.inputTokens))
      : Math.max(0, Math.floor(params.fallbackInputTokens))

  const safeOut =
    params.aiResult &&
    typeof params.aiResult.outputTokens === 'number' &&
    Number.isFinite(params.aiResult.outputTokens) &&
    params.aiResult.outputTokens >= 0
      ? Math.min(1_000_000, Math.floor(params.aiResult.outputTokens))
      : 0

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

  const authoritativeCostVnd = calc.ok ? calc.estimatedCostVnd : params.reservation.estimatedReserveVnd

  await settleBudgetReservation({
    db: params.db,
    reservationId: params.reservation.reservationId,
    userId: params.userId,
    jobId: params.jobId,
    attemptNo: params.attemptNo,
    provider: params.usedProviderId,
    modelId: isMockSettlement ? 'mock-synthetic-v1' : params.reservation.modelId,
    agentKey: params.agentKey,
    inputTokens: safeIn,
    outputTokens: safeOut,
    estimatedCostVnd: authoritativeCostVnd,
    dateKey: params.reservation.dateKey,
    monthKey: params.reservation.monthKey,
    billingMode: params.reservation.policy.billing_mode,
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
  }
}

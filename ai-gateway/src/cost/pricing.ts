export const GATEWAY_PRICING_VERSION = '2026-12-v1' as const
export const SUPPORTED_PRICING_CURRENCY = 'USD' as const

export type PricingVerificationStatus = 'verified' | 'pricing_unverified'

export interface GatewayModelPriceEntry {
  readonly modelId: string
  readonly providerKind: 'mock' | 'gemini'
  readonly pricingVersion: string
  readonly currency: typeof SUPPORTED_PRICING_CURRENCY
  readonly pricingKnown: boolean
  readonly pricingVerified: boolean
  readonly pricingSource: string
  readonly inputUsdPer1MTokens: number | null
  readonly outputUsdPer1MTokens: number | null
}

export const ALLOWED_GEMINI_SANDBOX_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
] as const

export const GATEWAY_MODEL_PRICING: Readonly<Record<string, GatewayModelPriceEntry>> = {
  'mock-synthetic-v1': {
    modelId: 'mock-synthetic-v1',
    providerKind: 'mock',
    pricingVersion: GATEWAY_PRICING_VERSION,
    currency: SUPPORTED_PRICING_CURRENCY,
    pricingKnown: true,
    pricingVerified: true,
    pricingSource: 'synthetic_mock_zero_vnd',
    inputUsdPer1MTokens: 0,
    outputUsdPer1MTokens: 0,
  },
  'gemini-2.5-flash-lite': {
    modelId: 'gemini-2.5-flash-lite',
    providerKind: 'gemini',
    pricingVersion: GATEWAY_PRICING_VERSION,
    currency: SUPPORTED_PRICING_CURRENCY,
    pricingKnown: true,
    pricingVerified: false,
    pricingSource: 'static_snapshot_unverified_2026_12',
    inputUsdPer1MTokens: 0.1,
    outputUsdPer1MTokens: 0.4,
  },
  'gemini-2.5-flash': {
    modelId: 'gemini-2.5-flash',
    providerKind: 'gemini',
    pricingVersion: GATEWAY_PRICING_VERSION,
    currency: SUPPORTED_PRICING_CURRENCY,
    pricingKnown: true,
    pricingVerified: false,
    pricingSource: 'static_snapshot_unverified_2026_12',
    inputUsdPer1MTokens: 0.3,
    outputUsdPer1MTokens: 2.5,
  },
}

const KNOWN_GATEWAY_PROVIDERS: Readonly<Record<string, 'mock' | 'gemini'>> = {
  mock: 'mock',
  synthetic: 'mock',
  gemini: 'gemini',
  gemini_free_synthetic: 'gemini',
  gemini_live_prepared: 'gemini',
  gemini_live_enabled: 'gemini',
  gemini_paid: 'gemini',
}

export function getModelPricingVerificationStatus(modelId: string): PricingVerificationStatus {
  const entry = GATEWAY_MODEL_PRICING[modelId]
  return entry?.pricingVerified === true ? 'verified' : 'pricing_unverified'
}

export function computeGatewayModelCostVnd(params: {
  modelId: string
  isPaid: boolean
  inputTokens: number
  outputTokens: number
  fxVndPerUsd: number | null
  providerId?: string
  pricingVersion?: string
  currency?: string
  requireVerifiedPricing?: boolean
}): { ok: true; estimatedCostVnd: number } | { ok: false; code: string; message: string } {
  if (params.pricingVersion !== undefined && params.pricingVersion !== GATEWAY_PRICING_VERSION) {
    return {
      ok: false,
      code: 'UNKNOWN_PRICING_VERSION',
      message: `Phiên bản bảng giá "${params.pricingVersion}" không hợp lệ (fail closed).`,
    }
  }

  if (params.currency !== undefined && params.currency !== SUPPORTED_PRICING_CURRENCY) {
    return {
      ok: false,
      code: 'UNKNOWN_PRICING_CURRENCY',
      message: `Đơn vị tiền tệ "${params.currency}" không được hỗ trợ (fail closed).`,
    }
  }

  let expectedProviderKind: 'mock' | 'gemini' | null = null
  if (params.providerId !== undefined) {
    expectedProviderKind = KNOWN_GATEWAY_PROVIDERS[params.providerId] ?? null
    if (!expectedProviderKind) {
      return {
        ok: false,
        code: 'UNKNOWN_PROVIDER',
        message: `Provider "${params.providerId}" không được đăng ký (fail closed).`,
      }
    }
  }

  const entry = GATEWAY_MODEL_PRICING[params.modelId]
  if (
    !entry ||
    !entry.pricingKnown ||
    entry.pricingVersion !== GATEWAY_PRICING_VERSION ||
    entry.currency !== SUPPORTED_PRICING_CURRENCY ||
    entry.inputUsdPer1MTokens === null ||
    entry.outputUsdPer1MTokens === null
  ) {
    return {
      ok: false,
      code: 'UNKNOWN_MODEL_PRICING',
      message: `Không có đơn giá xác thực cho model "${params.modelId}" (fail closed).`,
    }
  }

  if (expectedProviderKind && entry.providerKind !== expectedProviderKind) {
    return {
      ok: false,
      code: 'PROVIDER_MODEL_MISMATCH',
      message: `Model "${params.modelId}" không thuộc provider "${params.providerId}" (fail closed).`,
    }
  }

  if (params.requireVerifiedPricing && !entry.pricingVerified) {
    return {
      ok: false,
      code: 'PRICING_UNVERIFIED',
      message: `Đơn giá cho model "${params.modelId}" đang ở trạng thái pricing_unverified; chặn kích hoạt live mode (fail closed).`,
    }
  }

  if (
    typeof params.inputTokens !== 'number' ||
    !Number.isFinite(params.inputTokens) ||
    params.inputTokens < 0 ||
    typeof params.outputTokens !== 'number' ||
    !Number.isFinite(params.outputTokens) ||
    params.outputTokens < 0
  ) {
    return {
      ok: false,
      code: 'INVALID_USAGE_TOKENS',
      message: 'Metadata số lượng token không hợp lệ (fail closed).',
    }
  }

  if (!params.isPaid) {
    return { ok: true, estimatedCostVnd: 0 }
  }

  if (
    typeof params.fxVndPerUsd !== 'number' ||
    !Number.isFinite(params.fxVndPerUsd) ||
    params.fxVndPerUsd <= 0
  ) {
    return {
      ok: false,
      code: 'UNKNOWN_FX_CONVERSION',
      message: 'Thiếu tỷ giá quy đổi USD/VND xác thực (fail closed).',
    }
  }

  const usd =
    (params.inputTokens * entry.inputUsdPer1MTokens +
      params.outputTokens * entry.outputUsdPer1MTokens) /
    1_000_000
  const estimatedCostVnd = Math.ceil(usd * params.fxVndPerUsd)
  if ((params.inputTokens > 0 || params.outputTokens > 0) && estimatedCostVnd <= 0) {
    return {
      ok: false,
      code: 'COST_PREFLIGHT_ZERO_DISALLOWED',
      message: 'Không cho phép chi phí mặc định bằng 0 VND cho request trả phí.',
    }
  }
  return { ok: true, estimatedCostVnd }
}

export function preflightSandboxModelPricing(params: {
  providerId: string
  modelId: string
  pricingVersion?: string
  currency?: string
  fxVndPerUsd: number | null
  estimatedInputTokens: number
  maxOutputTokens: number
  isPaid: boolean
  requireVerifiedPricing: boolean
}):
  | {
      ok: true
      estimatedCostVnd: number
      pricingVerificationStatus: PricingVerificationStatus
      pricingSource: string
    }
  | { ok: false; code: string; message: string; pricingVerificationStatus: PricingVerificationStatus } {
  const entry = GATEWAY_MODEL_PRICING[params.modelId]
  const verificationStatus = getModelPricingVerificationStatus(params.modelId)
  if (
    typeof params.maxOutputTokens !== 'number' ||
    !Number.isFinite(params.maxOutputTokens) ||
    params.maxOutputTokens < 0
  ) {
    return {
      ok: false,
      code: 'INVALID_USAGE_TOKENS',
      message: 'maxOutputTokens không hợp lệ (fail closed).',
      pricingVerificationStatus: verificationStatus,
    }
  }
  const calc = computeGatewayModelCostVnd({
    providerId: params.providerId,
    modelId: params.modelId,
    pricingVersion: params.pricingVersion,
    currency: params.currency ?? SUPPORTED_PRICING_CURRENCY,
    isPaid: params.isPaid,
    inputTokens: params.estimatedInputTokens,
    outputTokens: params.maxOutputTokens,
    fxVndPerUsd: params.fxVndPerUsd,
    requireVerifiedPricing: params.requireVerifiedPricing,
  })
  if (!calc.ok) {
    return {
      ok: false,
      code: calc.code,
      message: calc.message,
      pricingVerificationStatus: verificationStatus,
    }
  }
  return {
    ok: true,
    estimatedCostVnd: calc.estimatedCostVnd,
    pricingVerificationStatus: verificationStatus,
    pricingSource: entry?.pricingSource ?? 'unknown',
  }
}

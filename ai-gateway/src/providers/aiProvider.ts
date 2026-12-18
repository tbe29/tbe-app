import { CostGovernorError } from '../cost/costGovernor.ts'
import { ALLOWED_GEMINI_SANDBOX_MODELS } from '../cost/pricing.ts'
import type { AiProvider, GatewayEnv, SandboxDiagnosticCode } from '../types.ts'
import { MockAiProvider } from './mockProvider.ts'

export type SandboxProviderStateMode =
  | 'mock'
  | 'synthetic'
  | 'gemini_free_synthetic'
  | 'gemini_live_prepared'
  | 'gemini_live_enabled'

export interface SandboxProviderConfigInspection {
  readonly valid: boolean
  readonly configuredMode: string
  readonly normalizedMode: SandboxProviderStateMode | 'invalid'
  readonly liveEnabled: false
  readonly diagnosticCode: SandboxDiagnosticCode
  readonly blockReasonCode: string | null
  readonly blockReasonMessage: string | null
  readonly configuredModelId: string
  readonly hasServerApiKey: boolean
  readonly preparedWithoutNetwork: boolean
}

const PLACEHOLDER_KEY_PATTERNS = [
  /^replace/i,
  /^your_/i,
  /^placeholder/i,
  /^example/i,
  /^changeme/i,
  /^<.*>$/,
  /^todo/i,
]

export function isPlaceholderOrInvalidApiKey(rawKey: unknown): boolean {
  if (typeof rawKey !== 'string') return true
  const trimmed = rawKey.trim()
  if (trimmed.length < 12) return true
  return PLACEHOLDER_KEY_PATTERNS.some((p) => p.test(trimmed))
}

export function classifySandboxProviderConfiguration(env: GatewayEnv): SandboxProviderConfigInspection {
  const rawMode = typeof env.AI_PROVIDER_MODE === 'string' ? env.AI_PROVIDER_MODE.trim() : ''
  const effectiveMode = rawMode === '' ? 'mock' : rawMode
  const rawLiveFlag =
    typeof env.GEMINI_LIVE_ENABLED === 'string' ? env.GEMINI_LIVE_ENABLED.trim().toLowerCase() : ''
  const rawModel = typeof env.GEMINI_MODEL_ID === 'string' ? env.GEMINI_MODEL_ID.trim() : ''
  const hasServerApiKey = !isPlaceholderOrInvalidApiKey(env.GEMINI_API_KEY)

  // Live mode is ALWAYS strictly disabled in AI-6.13 regardless of env flags
  if (rawLiveFlag !== '' && rawLiveFlag !== 'false') {
    const isTrue = rawLiveFlag === 'true'
    return {
      valid: false,
      configuredMode: effectiveMode,
      normalizedMode: isTrue ? 'gemini_live_enabled' : 'invalid',
      liveEnabled: false,
      diagnosticCode: isTrue ? 'LIVE_DISABLED' : 'PROVIDER_CONFIG_INVALID',
      blockReasonCode: isTrue ? 'GEMINI_LIVE_DISABLED_IN_SANDBOX' : 'AMBIGUOUS_PROVIDER_CONFIG',
      blockReasonMessage: isTrue
        ? 'GEMINI_LIVE_ENABLED bị khóa false trong AI-6.13; cấm bật kết nối live.'
        : `Giá trị GEMINI_LIVE_ENABLED="${String(env.GEMINI_LIVE_ENABLED)}" không hợp lệ (fail closed).`,
      configuredModelId: rawModel || 'unconfigured',
      hasServerApiKey,
      preparedWithoutNetwork: false,
    }
  }

  if (env.AI_DATA_MODE !== 'synthetic_only') {
    return {
      valid: false,
      configuredMode: effectiveMode,
      normalizedMode: 'invalid',
      liveEnabled: false,
      diagnosticCode: 'PROVIDER_CONFIG_INVALID',
      blockReasonCode: 'FAIL_CLOSED_DATA_MODE',
      blockReasonMessage: 'AI_DATA_MODE bắt buộc phải là synthetic_only.',
      configuredModelId: rawModel || 'unconfigured',
      hasServerApiKey,
      preparedWithoutNetwork: false,
    }
  }

  if (effectiveMode === 'mock' || effectiveMode === 'synthetic') {
    return {
      valid: true,
      configuredMode: effectiveMode,
      normalizedMode: effectiveMode,
      liveEnabled: false,
      diagnosticCode: 'SANDBOX_READY',
      blockReasonCode: null,
      blockReasonMessage: null,
      configuredModelId: 'mock-synthetic-v1',
      hasServerApiKey,
      preparedWithoutNetwork: false,
    }
  }

  if (effectiveMode === 'gemini_paid' || effectiveMode === 'gemini_live_enabled') {
    return {
      valid: false,
      configuredMode: effectiveMode,
      normalizedMode: effectiveMode === 'gemini_live_enabled' ? 'gemini_live_enabled' : 'invalid',
      liveEnabled: false,
      diagnosticCode: 'LIVE_DISABLED',
      blockReasonCode: effectiveMode === 'gemini_paid' ? 'PAID_API_LOCKED' : 'GEMINI_LIVE_DISABLED_IN_SANDBOX',
      blockReasonMessage:
        effectiveMode === 'gemini_paid'
          ? 'Gemini Paid API bị khóa cứng ở giai đoạn hiện tại (0 VND).'
          : 'Chế độ gemini_live_enabled luôn bị tắt trong AI-6.13 (fail closed).',
      configuredModelId: rawModel || 'unconfigured',
      hasServerApiKey,
      preparedWithoutNetwork: false,
    }
  }

  if (effectiveMode === 'gemini_free_synthetic' || effectiveMode === 'gemini_live_prepared') {
    if (!hasServerApiKey || !rawModel) {
      return {
        valid: false,
        configuredMode: effectiveMode,
        normalizedMode: 'invalid',
        liveEnabled: false,
        diagnosticCode: 'PROVIDER_CONFIG_INVALID',
        blockReasonCode: 'AMBIGUOUS_PROVIDER_CONFIG',
        blockReasonMessage: `Thiếu hoặc sai định dạng GEMINI_API_KEY / GEMINI_MODEL_ID cho chế độ ${effectiveMode} (fail closed).`,
        configuredModelId: rawModel || 'unconfigured',
        hasServerApiKey,
        preparedWithoutNetwork: false,
      }
    }

    if (!ALLOWED_GEMINI_SANDBOX_MODELS.includes(rawModel as (typeof ALLOWED_GEMINI_SANDBOX_MODELS)[number])) {
      return {
        valid: false,
        configuredMode: effectiveMode,
        normalizedMode: 'invalid',
        liveEnabled: false,
        diagnosticCode: 'PROVIDER_CONFIG_INVALID',
        blockReasonCode: 'UNKNOWN_MODEL_PRICING',
        blockReasonMessage: `Model "${rawModel}" không nằm trong Gemini sandbox allowlist.`,
        configuredModelId: rawModel,
        hasServerApiKey,
        preparedWithoutNetwork: false,
      }
    }

    // AI-6.14.1 HIGH-1: When GEMINI_LIVE_ENABLED is locked false, NEITHER gemini_free_synthetic
    // NOR gemini_live_prepared is valid for real-network provider resolution.
    return {
      valid: false,
      configuredMode: effectiveMode,
      normalizedMode: effectiveMode,
      liveEnabled: false,
      diagnosticCode: 'LIVE_DISABLED',
      blockReasonCode:
        effectiveMode === 'gemini_live_prepared'
          ? 'GEMINI_LIVE_PREPARED_NOT_EXECUTABLE'
          : 'GEMINI_LIVE_DISABLED_IN_SANDBOX',
      blockReasonMessage:
        effectiveMode === 'gemini_live_prepared'
          ? 'Cấu hình gemini_live_prepared chỉ đánh dấu sẵn sàng kiểm tra offline, không cho phép gọi mạng.'
          : 'GEMINI_LIVE_ENABLED=false: chế độ gemini_free_synthetic bị chặn gọi mạng thật (chỉ dùng mock/synthetic cục bộ).',
      configuredModelId: rawModel,
      hasServerApiKey,
      preparedWithoutNetwork: true,
    }
  }

  return {
    valid: false,
    configuredMode: effectiveMode,
    normalizedMode: 'invalid',
    liveEnabled: false,
    diagnosticCode: 'PROVIDER_CONFIG_INVALID',
    blockReasonCode: 'AMBIGUOUS_PROVIDER_CONFIG',
    blockReasonMessage: `AI_PROVIDER_MODE "${effectiveMode}" không hợp lệ hoặc mơ hồ (fail closed).`,
    configuredModelId: rawModel || 'unconfigured',
    hasServerApiKey,
    preparedWithoutNetwork: false,
  }
}

export function resolveAiProvider(env: GatewayEnv): {
  primary: AiProvider
  fallbackMock: MockAiProvider
  configuredModelId: string
  providerMode: 'mock' | 'synthetic' | 'gemini_free_synthetic'
} {
  const fallbackMock = new MockAiProvider()
  const inspection = classifySandboxProviderConfiguration(env)

  if (!inspection.valid) {
    const httpStatus = inspection.blockReasonCode === 'FAIL_CLOSED_DATA_MODE' ? 403 : 403
    throw new CostGovernorError(
      httpStatus,
      inspection.blockReasonCode ?? 'PROVIDER_CONFIG_INVALID',
      inspection.blockReasonMessage ?? 'Cấu hình provider bị chặn (fail closed).'
    )
  }

  if (inspection.normalizedMode === 'mock' || inspection.normalizedMode === 'synthetic') {
    return {
      primary: fallbackMock,
      fallbackMock,
      configuredModelId: 'mock-synthetic-v1',
      providerMode: inspection.normalizedMode,
    }
  }

  throw new CostGovernorError(
    403,
    inspection.blockReasonCode ?? 'GEMINI_LIVE_DISABLED_IN_SANDBOX',
    inspection.blockReasonMessage ?? 'Gemini Live và kết nối mạng ngoài đang bị khóa cứng (fail closed).'
  )
}

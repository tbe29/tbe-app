/**
 * MyLife — Phase AI-6.1: Unified AI Integration Contracts & Error Classification
 *
 * Canonical request/response schemas, permission tiers, honest provider status,
 * correlation/idempotency tracking, and error normalization shared across PWA modules.
 */

export const AI_CONTRACT_SCHEMA_VERSION = 1 as const
export const AI_GEMINI_LIVE_ENABLED = false as const
export const AI_GEMINI_LIVE_PREPARED = true as const

export type SandboxDiagnosticCode =
  | 'SANDBOX_READY'
  | 'LIVE_DISABLED'
  | 'SYNTHETIC_ONLY'
  | 'PRICING_UNVERIFIED'
  | 'PROVIDER_CONFIG_INVALID'
  | 'COST_LIMIT_BLOCKED'
  | 'PERMISSION_BLOCKED'
  | 'EMERGENCY_STOP_ACTIVE'
  | 'UPSTREAM_NOT_TESTED'

export interface SandboxExecutionStageAttribution {
  readonly prepared: boolean
  readonly locallyTested: boolean
  readonly syntheticExecution: boolean
  readonly liveConnectivityTested: false
  readonly billingVerified: boolean
}

export function toClientSandboxDiagnosticCode(rawCode?: string | null): SandboxDiagnosticCode {
  const code = (rawCode ?? '').toUpperCase()
  if (code.includes('EMERGENCY_STOP')) return 'EMERGENCY_STOP_ACTIVE'
  if (code.includes('PRICING_UNVERIFIED')) return 'PRICING_UNVERIFIED'
  if (code.includes('LIVE') || code.includes('NETWORK_DISABLED') || code === 'PAID_API_LOCKED') {
    return 'LIVE_DISABLED'
  }
  if (code.includes('PERMISSION') || code.includes('PROTECTED_MODULE') || code.includes('ISOLATION')) {
    return 'PERMISSION_BLOCKED'
  }
  if (
    code.includes('CAP_REACHED') ||
    code.includes('LIMIT_REACHED') ||
    code.includes('LIMIT_EXCEEDED') ||
    code.includes('UNKNOWN_FX') ||
    code.includes('UNKNOWN_MODEL') ||
    code.includes('BILLING') ||
    code.includes('SERVER_GATEWAY_AUTHORITY')
  ) {
    return 'COST_LIMIT_BLOCKED'
  }
  if (code.includes('CONFIG') || code.includes('MISSING')) return 'PROVIDER_CONFIG_INVALID'
  if (code.includes('SYNTHETIC')) return 'SYNTHETIC_ONLY'
  return 'UPSTREAM_NOT_TESTED'
}

export type AiPermissionScope =
  | 'profile'
  | 'calendar'
  | 'tasks'
  | 'goals'
  | 'habits'
  | 'study_notes'
  | 'tft'
  | 'progress'
  | 'memory'

export const ALLOWED_AI_PERMISSION_SCOPES: readonly AiPermissionScope[] = [
  'profile',
  'calendar',
  'tasks',
  'goals',
  'habits',
  'study_notes',
  'tft',
  'progress',
  'memory',
] as const

export const PERMANENTLY_LOCKED_PRIVATE_MODULES = ['finance', 'journal'] as const

export type AiPermissionLevel =
  | 'L1_AUTONOMOUS'
  | 'L2_CONTROLLED'
  | 'L3_EXPLICIT_APPROVAL'

export type AiProviderKind = 'deterministic_engine' | 'mock_provider' | 'gemini_api'

export type AiProviderRuntimeStatus =
  | 'deterministic_engine'
  | 'mock_provider'
  | 'gemini_configured_inactive'
  | 'gemini_active'
  | 'provider_unavailable'

export type AiAvailabilityState = 'available' | 'unavailable' | 'unknown'

export type AiErrorCategory =
  | 'retryable'
  | 'rate_limited'
  | 'timeout'
  | 'cancelled'
  | 'non_retryable'
  | 'permission_denied'
  | 'budget_blocked'
  | 'safety_blocked'

export class AiPipelineError extends Error {
  readonly code: string
  readonly category: AiErrorCategory
  readonly correlationId?: string

  constructor(params: {
    code: string
    category: AiErrorCategory
    message: string
    correlationId?: string
  }) {
    super(params.message)
    this.name = 'AiPipelineError'
    this.code = params.code
    this.category = params.category
    this.correlationId = params.correlationId
  }
}

export interface AiStructuredActionProposal {
  actionType: 'propose_quest' | 'propose_study_drill' | 'propose_review_summary'
  guardLevel: 'L1' | 'L2'
  title: string
  description: string
  category: 'study' | 'tft' | 'life'
  difficulty: 'easy' | 'normal' | 'hard'
  estMinutes: number
  acceptanceCriteria: string[]
  reason: string
  evidenceSummary: string[]
}

export interface AiValidatedPlanPayload {
  schemaVersion: typeof AI_CONTRACT_SCHEMA_VERSION
  summary: string
  calendarHonestyNote: string
  actions: AiStructuredActionProposal[]
}

export interface AiRequestEnvelope {
  schemaVersion: typeof AI_CONTRACT_SCHEMA_VERSION
  correlationId: string
  idempotencyKey: string
  agentKey: 'quest_master' | 'study_agent' | 'tft_agent' | 'life_agent' | 'review_agent'
  permissionEpoch: number
  expectedVaultGeneration: number
  deadlineMs: number
  maxContextBytes: number
  maxOutputTokens: number
  grantedScopes: AiPermissionScope[]
  availabilityState: AiAvailabilityState
  availableMinutesToday: number | null
  instruction: string
}

export interface AiResponseEnvelope {
  schemaVersion: typeof AI_CONTRACT_SCHEMA_VERSION
  correlationId: string
  idempotencyKey: string
  providerStatus: AiProviderRuntimeStatus
  providerId: AiProviderKind
  modelId: string
  isPaid: boolean
  estimatedCostVnd: number
  inputTokens: number
  outputTokens: number
  fallbackUsed: boolean
  diagnosticCode?: SandboxDiagnosticCode
  executionAttribution?: SandboxExecutionStageAttribution
  payload: AiValidatedPlanPayload
  completedAt: string
}

export interface AiAuditLogEntry {
  auditId: string
  correlationId: string
  timestamp: string
  level: AiPermissionLevel
  action: string
  outcome: 'allowed' | 'blocked' | 'deferred' | 'failed' | 'completed'
  providerStatus: AiProviderRuntimeStatus
  reasonCode: string
  detail: string
}

export function createCorrelationId(prefix = 'ai'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

export function isRetryableAiErrorCategory(category: AiErrorCategory): boolean {
  return category === 'retryable' || category === 'rate_limited' || category === 'timeout'
}

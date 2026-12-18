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

export type AiDataMode = 'synthetic_only' | 'personal_paid_blocked'
export type AiProviderMode =
  | 'mock'
  | 'synthetic'
  | 'gemini_free_synthetic'
  | 'gemini_live_prepared'
  | 'gemini_live_enabled'
export type BillingMode = 'mock_free' | 'free_synthetic_only' | 'billing_unverified'
export type AgentKey = 'quest_master' | 'study_agent' | 'tft_agent' | 'life_agent' | 'review_agent'
export type EmergencyStopTarget = AgentKey | '*'
export type AgentMode = 'active' | 'paused' | 'safe_mode' | 'emergency_stop'
export type JobPriority = 'P0' | 'P1' | 'P2' | 'P3'
export type JobStatus =
  | 'idle'
  | 'triggered'
  | 'queued'
  | 'claimed'
  | 'validating'
  | 'gathering'
  | 'gathering_context'
  | 'planning'
  | 'executing'
  | 'verifying'
  | 'completed'
  | 'deferred'
  | 'retry_wait'
  | 'failed'
  | 'failed_dlq'
  | 'cancelled'
  | 'expired'

export type BackgroundJobType =
  | 'security_revoke_cleanup'
  | 'sync_delta_evaluate'
  | 'quest_daily_plan'
  | 'study_quest_generate'
  | 'tft_drill_generate'
  | 'life_schedule_balance'
  | 'weekly_review_digest'
  | 'maintenance_retention'

export type JobAttemptExecutionMode = 'deterministic' | 'ai_provider' | 'system' | 'synthetic_fallback'

export type ProviderFailureCategory =
  | 'provider_unavailable'
  | 'provider_timeout'
  | 'invalid_response'
  | 'permission_denied'
  | 'budget_denied'

export type JobAttemptOutcome =
  | 'completed'
  | 'deferred'
  | 'retry_wait'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'lease_expired'

export interface BackgroundJobRow {
  job_id: string
  user_id: string
  idempotency_key: string
  job_type: string
  agent_key: string
  priority: JobPriority
  status: JobStatus
  scope: string
  model_id: string | null
  key_version: number | null
  iv: string | null
  enc_input: string | null
  enc_output: string | null
  retry_count: number
  next_run_at: string | null
  error_code: string | null
  error_message: string | null
  created_at: string
  started_at: string | null
  completed_at: string | null
  base_projection_rev: number
  vault_generation: number
  expires_at: string | null
  correlation_id: string
  input_hash: string
  lease_owner: string | null
  lease_expires_at: string | null
  attempt_count: number
  next_attempt_at: string | null
  scheduled_for: string
  debounce_until: string | null
  deadline_at: string | null
  cancelled_reason: string | null
  last_heartbeat_at: string | null
  updated_at: string
}

export interface JobAttemptRow {
  attempt_id: string
  job_id: string
  user_id: string
  attempt_no: number
  correlation_id: string
  worker_id: string
  execution_mode: JobAttemptExecutionMode
  provider: string | null
  model_id: string | null
  outcome: JobAttemptOutcome
  error_code: string | null
  duration_ms: number
  started_at: string
  finished_at: string
  expires_at: string
}

export interface GatewayEnv {
  DB: D1Database
  ENVIRONMENT?: string
  ALLOW_TEST_FAULTS?: string
  AI_DATA_MODE?: string
  AI_PROVIDER_MODE?: string
  ACTIVE_KEK_VERSION?: string
  CLOUD_DATA_KEYRING_JSON?: string
  GATEWAY_JWT_SECRET?: string
  CLOUD_DATA_KEK_V1?: string
  CLOUD_DATA_KEK_V2?: string
  CLOUD_DATA_KEK_V3?: string
  PAIRING_ADMIN_SECRET?: string
  GEMINI_API_KEY?: string
  GEMINI_MODEL_ID?: string
  GEMINI_FX_VND_PER_USD?: string
  GEMINI_PRICING_VERSION?: string
  GEMINI_BILLING_VERIFIED?: string
  GEMINI_LIVE_ENABLED?: string
  EMERGENCY_STOP?: string
  MAX_COST_PER_REQUEST_VND?: string
  MAX_JOBS_PER_MONTH?: string
  PRICING_VERIFICATION_MODE?: string
  AI_ALLOW_SYNTHETIC_FALLBACK?: string
  GATEWAY_OWNER_PRINCIPAL_ID?: string
  [key: string]: unknown
}

export type WorkspaceScopeKey =
  | 'profile'
  | 'calendar'
  | 'tasks'
  | 'goals'
  | 'habits'
  | 'study_notes'
  | 'tft'
  | 'progress'
  | 'memory'

export interface JwtClaims {
  iss: string
  aud: string
  sub: string
  dev: string
  own?: string
  ver: number
  jti: string
  iat: number
  exp: number
}

export interface AuthenticatedContext {
  userId: string
  deviceId: string
  ownerPrincipalId: string
  tokenVersion: number
}

export interface EncryptedEnvelope {
  keyVersion: number
  iv: string
  ciphertext: string
}

export type AvailabilityState = 'available' | 'unavailable' | 'unknown'

export interface SyntheticContextInput {
  synthetic: true
  timezone: string
  focusGoals: string[]
  studySubjects: string[]
  tftFocusAreas: string[]
  availabilityState?: AvailabilityState
  availableMinutesToday: number | null
  sourceVersion: number
}

export interface BudgetPolicyRow {
  user_id: string
  ai_data_mode: AiDataMode
  billing_mode: BillingMode
  paid_api_locked: number
  monthly_hard_cap_vnd: number
  internal_stop_vnd: number
  daily_hard_cap_vnd: number
  max_tokens_per_call: number
  max_output_tokens: number
  max_jobs_per_day: number
  max_retries_per_job: number
  max_concurrency: number
  timezone: string
  updated_at: string
}

export interface AiStructuredAction {
  actionType: 'propose_quest' | 'propose_study_drill' | 'propose_review_summary'
  guardLevel: 'L1' | 'L2'
  title: string
  category: 'study' | 'tft' | 'life'
  difficulty: 'easy' | 'medium' | 'hard'
  estMinutes: number
  reason: string
}

export interface AiPlanOutput {
  summary: string
  actions: AiStructuredAction[]
}

export interface AiGenerateRequest {
  userId: string
  jobId: string
  agentKey: AgentKey
  modelId: string
  maxOutputTokens: number
  syntheticContext: SyntheticContextInput
  instruction: string
}

export interface AiGenerateResult {
  ok: boolean
  providerId: 'mock' | 'gemini_free_synthetic'
  modelId: string
  isPaid: boolean
  rawText: string
  parsed: AiPlanOutput | null
  inputTokens: number
  outputTokens: number
  estimatedCostVnd: number
  errorCode?: string
  errorMessage?: string
}

export interface AiProvider {
  readonly providerId: 'mock' | 'gemini_free_synthetic'
  readonly isPaid: boolean
  generateStructuredPlan(request: AiGenerateRequest): Promise<AiGenerateResult>
}

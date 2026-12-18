import {
  assertAgentStateAllowsExecution,
  CostGovernorError,
  ensureDefaultBudgetPolicy,
  getUsageSummaryForUser,
} from '../cost/costGovernor.ts'
import {
  buildSandboxExecutionAttribution,
  classifyProviderFailure,
  prepareAndReserveGatewayExecution,
  reconcileAndSettleGatewayUsage,
  toSandboxDiagnosticCode,
  type EnforcedCostReservation,
} from '../cost/costEnforcement.ts'
import { decryptCloudJson, encryptCloudJson, resolveKekKeyring } from '../crypto/envelopeCrypto.ts'
import { validateSyntheticOnlySandboxRequest } from '../providers/geminiProvider.ts'
import { type MockFaultMode } from '../providers/mockProvider.ts'
import type {
  AgentKey,
  AiGenerateResult,
  AiPlanOutput,
  AiProvider,
  BackgroundJobRow,
  GatewayEnv,
  JobStatus,
  ProviderFailureCategory,
  SandboxDiagnosticCode,
  SandboxExecutionStageAttribution,
  SyntheticContextInput,
  WorkspaceScopeKey,
} from '../types.ts'
import { validateAiPlanOutputWithActionGuard } from '../validation/requestSchemas.ts'
import {
  assertContextContainsNoFinanceOrJournal,
  buildAgentScopedAiContext,
  type AgentScopedAiContext,
} from '../workspace/aiContextBuilder.ts'
import {
  createCloudQuestProposal,
  getActiveGrantedScopes,
  WorkspaceAccessError,
} from '../workspace/workspaceStore.ts'
import {
  evaluateDeterministicRules,
  getRequiredScopesForJob,
  resolveModelRoute,
} from './deterministicRules.ts'
import {
  completeClaimedJob,
  scheduleRetryForClaimedJob,
  settleClaimedJobTerminalOrDefer,
} from './jobQueueStore.ts'

export interface RedactedStructuredLog {
  timestamp: string
  correlationId: string
  jobId: string
  jobType: string
  agentKey: string
  workerId: string
  executionMode: 'deterministic' | 'ai_provider' | 'system'
  outcome: JobStatus | 'lease_lost'
  errorCode?: string | null
  durationMs: number
  createdQuestsCount: number
}

export interface OrchestratorExecutionResult {
  jobId: string
  finalStatus: JobStatus
  executionMode: 'deterministic' | 'ai_provider' | 'system'
  providerCalled: boolean
  fallbackUsed?: boolean
  fallbackReasonCode?: string | null
  upstreamErrorCode?: string | null
  failureCategory?: ProviderFailureCategory | null
  diagnosticCode?: SandboxDiagnosticCode
  executionAttribution?: SandboxExecutionStageAttribution
  providerId?: string
  modelId?: string
  pricingVersion?: string
  reservedVnd?: number
  estimatedCostVnd?: number
  createdQuestsCount: number
  errorCode?: string | null
  errorMessage?: string | null
  log: RedactedStructuredLog
}

export function sanitizeTextForLog(input: string, env?: GatewayEnv): string {
  let out = input
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/ya29\.[0-9A-Za-z._-]+/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key["':\s]+)[^\s"',}]+/gi, '$1[REDACTED]')
  if (env?.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0) {
    out = out.split(env.GEMINI_API_KEY.trim()).join('[REDACTED]')
  }
  return out.slice(0, 200)
}

async function writeOrchestratorActionLog(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  jobId: string
  agentSource: string
  actionType: string
  guardLevel: 'L1' | 'L2' | 'L3'
  status: 'applied' | 'pending_confirm' | 'rejected' | 'blocked' | 'failed_validation' | 'deferred'
  detail: Record<string, unknown>
  nowMs: number
}): Promise<void> {
  const keyring = resolveKekKeyring(params.env)
  const actionId = `act_${crypto.randomUUID()}`
  const enc = await encryptCloudJson({
    keyring: keyring.keysByVersion,
    keyVersion: keyring.activeVersion,
    userId: params.userId,
    table: 'action_logs',
    recordId: actionId,
    payload: params.detail,
  })
  const expiresIso = new Date(params.nowMs + 90 * 86_400_000).toISOString()
  await params.db
    .prepare(
      `INSERT INTO action_logs (
         action_id, user_id, job_id, agent_source, action_type,
         guard_level, status, key_version, iv, enc_detail, reversible, created_at, expires_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    )
    .bind(
      actionId,
      params.userId,
      params.jobId,
      params.agentSource,
      params.actionType,
      params.guardLevel,
      params.status,
      enc.keyVersion,
      enc.iv,
      enc.ciphertext,
      new Date(params.nowMs).toISOString(),
      expiresIso
    )
    .run()
}

async function recordAgentFailureMetric(params: {
  db: D1Database
  userId: string
  agentKey: string
  errorCode: string
  nowMs: number
}): Promise<void> {
  const nowIso = new Date(params.nowMs).toISOString()
  const existing = await params.db
    .prepare(`SELECT consecutive_failures FROM agent_state WHERE user_id = ? AND agent_key = ?`)
    .bind(params.userId, params.agentKey)
    .first<{ consecutive_failures: number }>()
  const nextFailures = Number(existing?.consecutive_failures ?? 0) + 1
  const circuitUntil = nextFailures >= 3 ? new Date(params.nowMs + 2 * 3_600_000).toISOString() : null

  await params.db
    .prepare(
      `INSERT INTO agent_state (
         user_id, agent_key, mode, last_run_at, last_error, consecutive_failures, circuit_open_until, updated_at
       ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, agent_key) DO UPDATE SET
         last_run_at = excluded.last_run_at,
         last_error = excluded.last_error,
         consecutive_failures = excluded.consecutive_failures,
         circuit_open_until = COALESCE(excluded.circuit_open_until, agent_state.circuit_open_until),
         updated_at = excluded.updated_at`
    )
    .bind(params.userId, params.agentKey, nowIso, params.errorCode, nextFailures, circuitUntil, nowIso)
    .run()
}

async function resetAgentSuccessMetric(params: {
  db: D1Database
  userId: string
  agentKey: string
  nowMs: number
}): Promise<void> {
  const nowIso = new Date(params.nowMs).toISOString()
  await params.db
    .prepare(
      `UPDATE agent_state
       SET last_run_at = ?, last_error = NULL, consecutive_failures = 0, circuit_open_until = NULL, updated_at = ?
       WHERE user_id = ? AND agent_key = ? AND mode = 'active'`
    )
    .bind(nowIso, nowIso, params.userId, params.agentKey)
    .run()
}

async function verifyClaimedLeaseAndNotCancelled(params: {
  db: D1Database
  jobId: string
  workerId: string
}): Promise<{ valid: boolean; cancelledReason: string | null }> {
  const row = await params.db
    .prepare(`SELECT status, lease_owner, cancelled_reason FROM job_queue WHERE job_id = ?`)
    .bind(params.jobId)
    .first<{ status: JobStatus; lease_owner: string | null; cancelled_reason: string | null }>()
  if (!row || row.status !== 'claimed' || row.lease_owner !== params.workerId) {
    return { valid: false, cancelledReason: row?.cancelled_reason ?? null }
  }
  return { valid: true, cancelledReason: row.cancelled_reason }
}

function checkRequiredScopesGranted(params: {
  grants: Map<WorkspaceScopeKey, { allowSendToGemini: boolean }>
  requiredScopes: WorkspaceScopeKey[]
  requireAll: boolean
  requireGeminiSend: boolean
}): { ok: boolean; reasonCode?: string } {
  if (params.requiredScopes.length === 0) {
    if (params.requireGeminiSend) {
      const anyGeminiAllowed = Array.from(params.grants.values()).some((g) => g.allowSendToGemini)
      if (!anyGeminiAllowed) {
        return { ok: false, reasonCode: 'GEMINI_SEND_NOT_ALLOWED' }
      }
    }
    return { ok: true }
  }

  const grantedMatches = params.requiredScopes.filter((s) => params.grants.has(s))
  const hasGrant = params.requireAll
    ? grantedMatches.length === params.requiredScopes.length
    : grantedMatches.length > 0

  if (!hasGrant) {
    return { ok: false, reasonCode: 'PERMISSION_SCOPE_REVOKED' }
  }

  if (params.requireGeminiSend) {
    const geminiMatches = params.requiredScopes.filter((s) => params.grants.get(s)?.allowSendToGemini === true)
    const hasGemini = params.requireAll
      ? geminiMatches.length === params.requiredScopes.length
      : geminiMatches.length > 0
    if (!hasGemini) {
      return { ok: false, reasonCode: 'GEMINI_SEND_NOT_ALLOWED' }
    }
  }

  return { ok: true }
}

function toProviderSyntheticContext(params: {
  agentContext: AgentScopedAiContext
  timezone: string
  sourceVersion: number
}): SyntheticContextInput {
  const wrap = (value: string) => `<untrusted_user_content>${value}</untrusted_user_content>`
  return {
    synthetic: true,
    timezone: params.timezone,
    focusGoals: (params.agentContext.focusGoals ?? []).map(wrap),
    studySubjects: (params.agentContext.studySubjects ?? []).map(wrap),
    tftFocusAreas: (params.agentContext.tftFocusAreas ?? []).map(wrap),
    availabilityState: 'unknown',
    availableMinutesToday: null,
    sourceVersion: Math.max(1, params.sourceVersion),
  }
}

async function persistPlanQuestsIdempotently(params: {
  db: D1Database
  env: GatewayEnv
  job: BackgroundJobRow
  plan: AiPlanOutput
  nowMs: number
}): Promise<number> {
  const syncRow = await params.db
    .prepare(
      `SELECT MAX(vault_generation) AS max_gen
       FROM sync_metadata
       WHERE user_id = ?`
    )
    .bind(params.job.user_id)
    .first<{ max_gen: number | null }>()
  const vaultGen = Math.max(params.job.vault_generation, Number(syncRow?.max_gen ?? 1))

  let createdOrExistingCount = 0
  for (let i = 0; i < params.plan.actions.length; i += 1) {
    const action = params.plan.actions[i]
    const questIdemKey = `${params.job.idempotency_key}:act:${i}`
    const res = await createCloudQuestProposal({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      idempotencyKey: questIdemKey,
      sourceJobId: params.job.job_id,
      agentSource: params.job.agent_key,
      actionKind: 'create_quest',
      guardLevel: action.guardLevel,
      category: action.category,
      difficulty: action.difficulty,
      estMinutes: action.estMinutes,
      vaultGeneration: vaultGen,
      title: action.title,
      notes: params.plan.summary,
      reason: action.reason,
      nowMs: params.nowMs,
    })
    if (!res.deduplicated) {
      createdOrExistingCount += 1
    }
  }
  return createdOrExistingCount
}

export async function executeClaimedJob(params: {
  db: D1Database
  env: GatewayEnv
  job: BackgroundJobRow
  workerId: string
  providerOverride?: AiProvider
  nowMs: number
}): Promise<OrchestratorExecutionResult> {
  const startMs = params.nowMs
  const startedAtIso = new Date(startMs).toISOString()
  const agentKey = params.job.agent_key as AgentKey
  const isSecurityCleanup = params.job.job_type === 'security_revoke_cleanup'

  const finishResult = (
    finalStatus: JobStatus | 'lease_lost',
    executionMode: 'deterministic' | 'ai_provider' | 'system',
    extra?: {
      providerCalled?: boolean
      fallbackUsed?: boolean
      fallbackReasonCode?: string | null
      upstreamErrorCode?: string | null
      failureCategory?: ProviderFailureCategory | null
      providerId?: string
      modelId?: string
      pricingVersion?: string
      reservedVnd?: number
      estimatedCostVnd?: number
      createdQuestsCount?: number
      errorCode?: string | null
      errorMessage?: string | null
    }
  ): OrchestratorExecutionResult => {
    const safeErrorCode = extra?.errorCode ?? null
    const log: RedactedStructuredLog = {
      timestamp: startedAtIso,
      correlationId: params.job.correlation_id,
      jobId: params.job.job_id,
      jobType: params.job.job_type,
      agentKey: params.job.agent_key,
      workerId: params.workerId,
      executionMode,
      outcome: finalStatus,
      ...(safeErrorCode ? { errorCode: safeErrorCode } : {}),
      durationMs: Math.max(0, Date.now() - startMs),
      createdQuestsCount: extra?.createdQuestsCount ?? 0,
    }
    return {
      jobId: params.job.job_id,
      finalStatus: finalStatus === 'lease_lost' ? 'claimed' : finalStatus,
      executionMode,
      providerCalled: extra?.providerCalled ?? false,
      fallbackUsed: extra?.fallbackUsed ?? false,
      fallbackReasonCode: extra?.fallbackReasonCode ?? null,
      upstreamErrorCode: extra?.upstreamErrorCode ?? null,
      failureCategory: extra?.failureCategory ?? (safeErrorCode ? classifyProviderFailure(safeErrorCode) : null),
      diagnosticCode:
        finalStatus === 'completed'
          ? 'SANDBOX_READY'
          : safeErrorCode
            ? toSandboxDiagnosticCode(safeErrorCode)
            : 'UPSTREAM_NOT_TESTED',
      executionAttribution: buildSandboxExecutionAttribution({
        prepared: true,
        locallyTested: true,
        syntheticExecution: true,
      }),
      ...(extra?.providerId ? { providerId: extra.providerId } : {}),
      ...(extra?.modelId ? { modelId: extra.modelId } : {}),
      ...(extra?.pricingVersion ? { pricingVersion: extra.pricingVersion } : {}),
      ...(typeof extra?.reservedVnd === 'number' ? { reservedVnd: extra.reservedVnd } : {}),
      ...(typeof extra?.estimatedCostVnd === 'number' ? { estimatedCostVnd: extra.estimatedCostVnd } : {}),
      createdQuestsCount: extra?.createdQuestsCount ?? 0,
      errorCode: safeErrorCode,
      errorMessage: extra?.errorMessage ?? null,
      log,
    }
  }

  // Verify lease is valid and not pre-cancelled or expired
  const leaseState = await verifyClaimedLeaseAndNotCancelled({
    db: params.db,
    jobId: params.job.job_id,
    workerId: params.workerId,
  })
  if (!leaseState.valid) {
    return finishResult('lease_lost', 'system', { errorCode: 'LEASE_LOST' })
  }
  if (leaseState.cancelledReason) {
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'cancelled',
      executionMode: 'system',
      errorCode: 'JOB_CANCELLED',
      errorMessage: `Job bị hủy trước khi chạy (${leaseState.cancelledReason}).`,
      cancelledReason: leaseState.cancelledReason,
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('cancelled', 'system', { errorCode: 'JOB_CANCELLED' })
  }
  if (params.job.deadline_at && params.job.deadline_at <= startedAtIso) {
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'expired',
      executionMode: 'system',
      errorCode: 'DEADLINE_EXPIRED',
      errorMessage: 'Job đã quá deadline trước khi xử lý.',
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('expired', 'system', { errorCode: 'DEADLINE_EXPIRED' })
  }

  // Check Forbidden Finance/Journal scopes unconditionally BEFORE Emergency Stop
  let scopeSpec: { scopes: WorkspaceScopeKey[]; requireAll: boolean }
  try {
    scopeSpec = getRequiredScopesForJob(params.job)
  } catch (err) {
    const code = err instanceof WorkspaceAccessError ? err.code : 'PROTECTED_MODULE_FORBIDDEN'
    const msg = sanitizeTextForLog(err instanceof Error ? err.message : 'Phạm vi bị cấm.', params.env)
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'cancelled',
      executionMode: 'system',
      errorCode: code,
      errorMessage: msg,
      cancelledReason: 'scope_revoked',
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('cancelled', 'system', { errorCode: code, errorMessage: msg })
  }

  // 1. Check Emergency Stop / Agent state (always enforced except security cleanup P0)
  if (!isSecurityCleanup) {
    try {
      await assertAgentStateAllowsExecution({
        db: params.db,
        env: params.env,
        userId: params.job.user_id,
        agentKey,
        nowMs: params.nowMs,
      })
    } catch (err) {
      const code = err instanceof CostGovernorError ? err.code : 'EMERGENCY_STOP_ACTIVE'
      const msg = sanitizeTextForLog(err instanceof Error ? err.message : 'Emergency Stop đang bật.', params.env)
      await settleClaimedJobTerminalOrDefer({
        db: params.db,
        job: params.job,
        workerId: params.workerId,
        targetStatus: 'deferred',
        executionMode: 'system',
        errorCode: code,
        errorMessage: msg,
        startedAtIso,
        nowMs: params.nowMs,
      })
      return finishResult('deferred', 'system', { errorCode: code, errorMessage: msg })
    }
  }

  // 2. Check Permission grants for required scopes

  const grants = await getActiveGrantedScopes({ db: params.db, userId: params.job.user_id })
  const permPreCheck = checkRequiredScopesGranted({
    grants,
    requiredScopes: scopeSpec.scopes,
    requireAll: scopeSpec.requireAll,
    requireGeminiSend: false,
  })
  if (!permPreCheck.ok) {
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'cancelled',
      executionMode: 'system',
      errorCode: 'PERMISSION_SCOPE_REVOKED',
      errorMessage: 'Quyền truy cập phạm vi dữ liệu chưa được cấp hoặc đã bị thu hồi.',
      cancelledReason: 'scope_revoked',
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('cancelled', 'system', { errorCode: 'PERMISSION_SCOPE_REVOKED' })
  }

  // 3. Budget policy & spend check
  const policy = await ensureDefaultBudgetPolicy({
    db: params.db,
    env: params.env,
    userId: params.job.user_id,
    nowMs: params.nowMs,
  })
  const usageSummary = await getUsageSummaryForUser({
    db: params.db,
    env: params.env,
    userId: params.job.user_id,
    nowMs: params.nowMs,
  })
  const budgetRatio =
    policy.internal_stop_vnd > 0 ? usageSummary.monthlyEstimatedVnd / policy.internal_stop_vnd : 1

  // Decrypt job input payload
  const keyring = resolveKekKeyring(params.env)
  let inputPayload: Record<string, unknown> = {}
  if (params.job.key_version && params.job.iv && params.job.enc_input) {
    inputPayload = await decryptCloudJson<Record<string, unknown>>({
      keyring: keyring.keysByVersion,
      envelope: {
        keyVersion: params.job.key_version,
        iv: params.job.iv,
        ciphertext: params.job.enc_input,
      },
      userId: params.job.user_id,
      table: 'job_queue',
      recordId: params.job.job_id,
    })
  }

  // 4. Gather context via permission-aware AI Context Builder
  const agentContext = await buildAgentScopedAiContext({
    db: params.db,
    env: params.env,
    userId: params.job.user_id,
    agentKey,
  })
  assertContextContainsNoFinanceOrJournal(agentContext)

  // 5. Run Deterministic Rules FIRST (0 tokens whenever solvable!)
  const detOutcome = await evaluateDeterministicRules({
    db: params.db,
    job: params.job,
    context: agentContext,
    inputPayload,
    nowMs: params.nowMs,
  })

  if (detOutcome.decision === 'defer') {
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'deferred',
      executionMode: 'deterministic',
      errorCode: detOutcome.reasonCode,
      errorMessage: detOutcome.message,
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('deferred', 'deterministic', {
      errorCode: detOutcome.reasonCode,
      errorMessage: detOutcome.message,
    })
  }

  if (detOutcome.decision === 'complete_no_op') {
    const midLease = await verifyClaimedLeaseAndNotCancelled({
      db: params.db,
      jobId: params.job.job_id,
      workerId: params.workerId,
    })
    if (!midLease.valid) {
      return finishResult('lease_lost', 'deterministic', { errorCode: 'LEASE_LOST' })
    }
    if (midLease.cancelledReason) {
      await settleClaimedJobTerminalOrDefer({
        db: params.db,
        job: params.job,
        workerId: params.workerId,
        targetStatus: 'cancelled',
        executionMode: 'deterministic',
        errorCode: 'JOB_CANCELLED',
        errorMessage: 'Job bị hủy giữa chừng.',
        cancelledReason: midLease.cancelledReason,
        startedAtIso,
        nowMs: params.nowMs,
      })
      return finishResult('cancelled', 'deterministic', { errorCode: 'JOB_CANCELLED' })
    }

    await completeClaimedJob({
      db: params.db,
      env: params.env,
      job: params.job,
      workerId: params.workerId,
      executionMode: isSecurityCleanup || params.job.job_type === 'maintenance_retention' ? 'system' : 'deterministic',
      outputPayload: {
        noOp: true,
        reasonCode: detOutcome.reasonCode,
        summary: detOutcome.summary,
        actions: [],
      },
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('completed', 'deterministic', {
      errorCode: detOutcome.reasonCode,
    })
  }

  if (detOutcome.decision === 'complete_with_plan') {
    const guardCheck = validateAiPlanOutputWithActionGuard(detOutcome.plan)
    if (!guardCheck.valid || !guardCheck.plan) {
      await settleClaimedJobTerminalOrDefer({
        db: params.db,
        job: params.job,
        workerId: params.workerId,
        targetStatus: 'failed',
        executionMode: 'deterministic',
        errorCode: 'DETERMINISTIC_OUTPUT_INVALID',
        errorMessage: guardCheck.blockedReason ?? 'Deterministic plan không hợp lệ.',
        startedAtIso,
        nowMs: params.nowMs,
      })
      return finishResult('failed', 'deterministic', { errorCode: 'DETERMINISTIC_OUTPUT_INVALID' })
    }

    // Mid-flight check before committing quests
    const midLease = await verifyClaimedLeaseAndNotCancelled({
      db: params.db,
      jobId: params.job.job_id,
      workerId: params.workerId,
    })
    if (!midLease.valid) return finishResult('lease_lost', 'deterministic', { errorCode: 'LEASE_LOST' })
    if (midLease.cancelledReason) {
      await settleClaimedJobTerminalOrDefer({
        db: params.db,
        job: params.job,
        workerId: params.workerId,
        targetStatus: 'cancelled',
        executionMode: 'deterministic',
        errorCode: 'JOB_CANCELLED',
        errorMessage: 'Job bị hủy trước khi ghi kết quả.',
        cancelledReason: midLease.cancelledReason,
        startedAtIso,
        nowMs: params.nowMs,
      })
      return finishResult('cancelled', 'deterministic', { errorCode: 'JOB_CANCELLED' })
    }

    const createdQuestsCount = await persistPlanQuestsIdempotently({
      db: params.db,
      env: params.env,
      job: params.job,
      plan: guardCheck.plan,
      nowMs: params.nowMs,
    })
    await completeClaimedJob({
      db: params.db,
      env: params.env,
      job: params.job,
      workerId: params.workerId,
      executionMode: 'deterministic',
      outputPayload: guardCheck.plan as unknown as Record<string, unknown>,
      startedAtIso,
      nowMs: params.nowMs,
    })
    await writeOrchestratorActionLog({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      agentSource: params.job.agent_key,
      actionType: guardCheck.plan.actions[0].actionType,
      guardLevel: guardCheck.plan.actions[0].guardLevel,
      status: 'applied',
      detail: { summary: guardCheck.plan.summary, count: guardCheck.plan.actions.length, mode: 'deterministic' },
      nowMs: params.nowMs,
    })
    return finishResult('completed', 'deterministic', { createdQuestsCount })
  }

  // 6. Select AI Provider only when Deterministic Rules require LLM reasoning
  const modelRoute = resolveModelRoute({
    jobType: params.job.job_type,
    priority: params.job.priority,
    budgetRatio,
  })
  if (!modelRoute.routeToProvider) {
    const throttleCode = modelRoute.throttleReason ?? 'BUDGET_THROTTLED'
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'deferred',
      executionMode: 'system',
      errorCode: throttleCode,
      errorMessage: 'Tạm hoãn gọi AI Provider do chính sách tiết kiệm ngân sách hoặc chế độ P0.',
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('deferred', 'system', { errorCode: throttleCode })
  }

  // Re-check permissions with allowSendToGemini === true before selecting AI provider
  const latestGrantsForAi = await getActiveGrantedScopes({ db: params.db, userId: params.job.user_id })
  const geminiPermCheck = checkRequiredScopesGranted({
    grants: latestGrantsForAi,
    requiredScopes: scopeSpec.scopes,
    requireAll: scopeSpec.requireAll,
    requireGeminiSend: true,
  })
  if (!geminiPermCheck.ok) {
    const code = geminiPermCheck.reasonCode ?? 'PERMISSION_SCOPE_REVOKED'
    const targetStatus = code === 'PERMISSION_SCOPE_REVOKED' ? 'cancelled' : 'deferred'
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus,
      executionMode: 'system',
      errorCode: code,
      errorMessage: 'Không đủ quyền gửi dữ liệu cho AI Provider.',
      cancelledReason: targetStatus === 'cancelled' ? 'scope_revoked' : null,
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult(targetStatus, 'system', { errorCode: code })
  }

  // 7. Re-check Emergency Stop + Reserve Budget atomically right before calling provider
  try {
    await assertAgentStateAllowsExecution({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      agentKey,
      nowMs: params.nowMs,
    })
  } catch (err) {
    const code = err instanceof CostGovernorError ? err.code : 'EMERGENCY_STOP_ACTIVE'
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'deferred',
      executionMode: 'system',
      errorCode: code,
      errorMessage: 'Emergency Stop ngăn gọi AI Provider.',
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('deferred', 'system', { errorCode: code })
  }

  const faultMode =
    params.env.ENVIRONMENT === 'local_synthetic_test' &&
    params.env.ALLOW_TEST_FAULTS === 'true' &&
    typeof inputPayload.simulateFault === 'string'
      ? (inputPayload.simulateFault as MockFaultMode)
      : undefined

  const instruction =
    typeof inputPayload.instruction === 'string' && inputPayload.instruction.trim()
      ? inputPayload.instruction.trim()
      : `Tạo đề xuất ${params.job.job_type} theo ngữ cảnh được cấp quyền`

  const providerContext = toProviderSyntheticContext({
    agentContext,
    timezone: policy.timezone,
    sourceVersion: Math.max(1, params.job.base_projection_rev),
  })
  const estimatedInputTokens = Math.ceil((instruction.length + JSON.stringify(providerContext).length) / 4)

  let reservation: EnforcedCostReservation
  try {
    reservation = await prepareAndReserveGatewayExecution({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      attemptNo: params.job.attempt_count,
      agentKey,
      estimatedInputTokens,
      simulateFault: faultMode,
      providerOverride: params.providerOverride,
      nowMs: params.nowMs,
    })
  } catch (err) {
    const code = err instanceof CostGovernorError ? err.code : 'COST_GOVERNOR_BLOCKED'
    const msg = sanitizeTextForLog(err instanceof Error ? err.message : 'Bị chặn bởi Cost Governor.', params.env)
    const blockedProviderId =
      params.providerOverride?.providerId ??
      (params.env.AI_PROVIDER_MODE === 'gemini_free_synthetic' ? 'gemini_free_synthetic' : 'mock')
    const blockedModelId =
      blockedProviderId === 'mock'
        ? 'mock-synthetic-v1'
        : typeof params.env.GEMINI_MODEL_ID === 'string' && params.env.GEMINI_MODEL_ID.trim()
          ? params.env.GEMINI_MODEL_ID.trim()
          : 'unconfigured'
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'deferred',
      executionMode: 'ai_provider',
      provider: blockedProviderId,
      modelId: blockedModelId,
      errorCode: code,
      errorMessage: msg,
      startedAtIso,
      nowMs: params.nowMs,
    })
    await writeOrchestratorActionLog({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      agentSource: params.job.agent_key,
      actionType: params.job.job_type,
      guardLevel: 'L1',
      status: 'deferred',
      detail: { code, message: msg },
      nowMs: params.nowMs,
    })
    return finishResult('deferred', 'ai_provider', {
      fallbackUsed: false,
      failureCategory: classifyProviderFailure(code),
      providerId: blockedProviderId,
      modelId: blockedModelId,
      errorCode: code,
      errorMessage: msg,
    })
  }

  const provider = reservation.provider
  const modelId = reservation.modelId

  const isolationCheck = validateSyntheticOnlySandboxRequest({
    userId: params.job.user_id,
    jobId: params.job.job_id,
    agentKey,
    modelId,
    maxOutputTokens: reservation.policy.max_output_tokens,
    syntheticContext: providerContext,
    instruction,
  })
  if (!isolationCheck.ok) {
    await reconcileAndSettleGatewayUsage({
      db: params.db,
      env: params.env,
      reservation,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      attemptNo: params.job.attempt_count,
      agentKey,
      usedProviderId: provider.providerId,
      usedModelId: modelId,
      aiResult: null,
      fallbackInputTokens: 0,
      nowMs: params.nowMs,
    })
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'cancelled',
      executionMode: 'ai_provider',
      provider: provider.providerId,
      modelId,
      errorCode: isolationCheck.code,
      errorMessage: isolationCheck.message,
      cancelledReason: 'scope_revoked',
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult('cancelled', 'ai_provider', {
      providerCalled: false,
      fallbackUsed: false,
      failureCategory: 'permission_denied',
      providerId: provider.providerId,
      modelId,
      errorCode: isolationCheck.code,
      errorMessage: isolationCheck.message,
    })
  }

  let aiResult: AiGenerateResult
  try {
    aiResult = await provider.generateStructuredPlan({
      userId: params.job.user_id,
      jobId: params.job.job_id,
      agentKey,
      modelId,
      maxOutputTokens: reservation.policy.max_output_tokens,
      syntheticContext: providerContext,
      instruction,
    })
  } catch (err) {
    const safeMsg = sanitizeTextForLog(
      err instanceof Error ? err.message : 'Provider timeout/exception',
      params.env
    )
    const settled = await reconcileAndSettleGatewayUsage({
      db: params.db,
      env: params.env,
      reservation,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      attemptNo: params.job.attempt_count,
      agentKey,
      usedProviderId: provider.providerId,
      usedModelId: modelId,
      aiResult: null,
      fallbackInputTokens: estimatedInputTokens,
      nowMs: params.nowMs,
    })
    await recordAgentFailureMetric({
      db: params.db,
      userId: params.job.user_id,
      agentKey: params.job.agent_key,
      errorCode: 'PROVIDER_EXCEPTION',
      nowMs: params.nowMs,
    })

    const retryRes = await scheduleRetryForClaimedJob({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      executionMode: 'ai_provider',
      provider: provider.providerId,
      modelId,
      errorCode: 'PROVIDER_EXCEPTION',
      errorMessage: safeMsg,
      maxRetriesPerJob: reservation.policy.max_retries_per_job,
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult(retryRes.finalStatus, 'ai_provider', {
      providerCalled: true,
      fallbackUsed: false,
      upstreamErrorCode: 'PROVIDER_EXCEPTION',
      failureCategory: 'provider_unavailable',
      providerId: provider.providerId,
      modelId,
      pricingVersion: reservation.pricingVersion,
      reservedVnd: reservation.estimatedReserveVnd,
      estimatedCostVnd: settled.authoritativeCostVnd,
      errorCode: retryRes.finalStatus === 'failed' ? 'MAX_RETRIES_EXCEEDED' : 'PROVIDER_EXCEPTION',
      errorMessage: safeMsg,
    })
  }

  const settledUsage = await reconcileAndSettleGatewayUsage({
    db: params.db,
    env: params.env,
    reservation,
    userId: params.job.user_id,
    jobId: params.job.job_id,
    attemptNo: params.job.attempt_count,
    agentKey,
    usedProviderId: aiResult.providerId,
    usedModelId: aiResult.modelId,
    aiResult,
    fallbackInputTokens: estimatedInputTokens,
    nowMs: params.nowMs,
  })

  if (settledUsage.violationCode) {
    const code = settledUsage.violationCode
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'deferred',
      executionMode: 'ai_provider',
      provider: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: code,
      errorMessage: 'Giới hạn chi phí mỗi request hoặc dữ liệu quyết toán không hợp lệ; đã kích hoạt Emergency Stop.',
      startedAtIso,
      nowMs: params.nowMs,
    })
    await writeOrchestratorActionLog({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      agentSource: params.job.agent_key,
      actionType: params.job.job_type,
      guardLevel: 'L1',
      status: 'blocked',
      detail: {
        code,
        authoritativeCostVnd: settledUsage.authoritativeCostVnd,
        perRequestLimitVnd: settledUsage.perRequestLimitVnd,
      },
      nowMs: params.nowMs,
    })
    return finishResult('deferred', 'ai_provider', {
      providerCalled: true,
      failureCategory: 'budget_denied',
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      pricingVersion: reservation.pricingVersion,
      reservedVnd: reservation.estimatedReserveVnd,
      estimatedCostVnd: settledUsage.authoritativeCostVnd,
      errorCode: code,
    })
  }

  // 8. Mid-Flight Commit Gate: re-check Lease, Cancel, Emergency Stop, and Permissions before ANY commit
  const midLease = await verifyClaimedLeaseAndNotCancelled({
    db: params.db,
    jobId: params.job.job_id,
    workerId: params.workerId,
  })
  if (!midLease.valid) {
    return finishResult('lease_lost', 'ai_provider', {
      providerCalled: true,
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: 'LEASE_LOST',
    })
  }
  if (midLease.cancelledReason) {
    const cancelErrorCode =
      midLease.cancelledReason === 'scope_revoked' ? 'PERMISSION_SCOPE_REVOKED' : 'JOB_CANCELLED'
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'cancelled',
      executionMode: 'ai_provider',
      provider: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: cancelErrorCode,
      errorMessage: 'Job bị hủy hoặc thu hồi quyền trong khi AI đang xử lý; kết quả không được ghi.',
      cancelledReason: midLease.cancelledReason,
      startedAtIso,
      nowMs: params.nowMs,
    })
    await writeOrchestratorActionLog({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      agentSource: params.job.agent_key,
      actionType: params.job.job_type,
      guardLevel: 'L1',
      status: 'blocked',
      detail: { code: cancelErrorCode, cancelledReason: midLease.cancelledReason, abortedMidFlight: true },
      nowMs: params.nowMs,
    })
    return finishResult('cancelled', 'ai_provider', {
      providerCalled: true,
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: cancelErrorCode,
    })
  }

  try {
    await assertAgentStateAllowsExecution({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      agentKey,
      nowMs: params.nowMs,
    })
  } catch (err) {
    const code = err instanceof CostGovernorError ? err.code : 'EMERGENCY_STOP_ACTIVE'
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'deferred',
      executionMode: 'ai_provider',
      provider: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: code,
      errorMessage: 'Emergency Stop được kích hoạt giữa chừng; không ghi kết quả AI.',
      startedAtIso,
      nowMs: params.nowMs,
    })
    await writeOrchestratorActionLog({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      agentSource: params.job.agent_key,
      actionType: params.job.job_type,
      guardLevel: 'L1',
      status: 'blocked',
      detail: { code, abortedMidFlight: true },
      nowMs: params.nowMs,
    })
    return finishResult('deferred', 'ai_provider', {
      providerCalled: true,
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: code,
    })
  }

  const midFlightGrants = await getActiveGrantedScopes({ db: params.db, userId: params.job.user_id })
  const midPermCheck = checkRequiredScopesGranted({
    grants: midFlightGrants,
    requiredScopes: scopeSpec.scopes,
    requireAll: scopeSpec.requireAll,
    requireGeminiSend: true,
  })
  if (!midPermCheck.ok) {
    const code = midPermCheck.reasonCode ?? 'PERMISSION_SCOPE_REVOKED'
    const targetStatus = code === 'PERMISSION_SCOPE_REVOKED' ? 'cancelled' : 'deferred'
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus,
      executionMode: 'ai_provider',
      provider: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: code,
      errorMessage: 'Quyền dữ liệu bị thu hồi giữa chừng; hủy ghi kết quả AI.',
      cancelledReason: targetStatus === 'cancelled' ? 'scope_revoked' : null,
      startedAtIso,
      nowMs: params.nowMs,
    })
    await writeOrchestratorActionLog({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      agentSource: params.job.agent_key,
      actionType: params.job.job_type,
      guardLevel: 'L1',
      status: 'blocked',
      detail: { code, revokedMidFlight: true },
      nowMs: params.nowMs,
    })
    return finishResult(targetStatus, 'ai_provider', {
      providerCalled: true,
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: code,
    })
  }

  if (!aiResult.ok) {
    const safeErrCode = aiResult.errorCode ?? 'PROVIDER_ERROR'
    const safeErrMsg = sanitizeTextForLog(aiResult.errorMessage ?? 'Provider error', params.env)
    await recordAgentFailureMetric({
      db: params.db,
      userId: params.job.user_id,
      agentKey: params.job.agent_key,
      errorCode: safeErrCode,
      nowMs: params.nowMs,
    })
    const retryRes = await scheduleRetryForClaimedJob({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      executionMode: 'ai_provider',
      provider: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: safeErrCode,
      errorMessage: safeErrMsg,
      maxRetriesPerJob: reservation.policy.max_retries_per_job,
      startedAtIso,
      nowMs: params.nowMs,
    })
    return finishResult(retryRes.finalStatus, 'ai_provider', {
      providerCalled: true,
      fallbackUsed: false,
      upstreamErrorCode: safeErrCode,
      failureCategory: classifyProviderFailure(safeErrCode),
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      pricingVersion: reservation.pricingVersion,
      reservedVnd: reservation.estimatedReserveVnd,
      estimatedCostVnd: settledUsage.authoritativeCostVnd,
      errorCode: retryRes.finalStatus === 'failed' ? 'MAX_RETRIES_EXCEEDED' : safeErrCode,
      errorMessage: safeErrMsg,
    })
  }

  const guardCheck = validateAiPlanOutputWithActionGuard(aiResult.parsed)
  if (!guardCheck.valid || !guardCheck.plan) {
    const blockedCode = guardCheck.blockedReason?.includes('Action Guard')
      ? 'ACTION_GUARD_BLOCKED'
      : 'INVALID_AI_OUTPUT'
    const reasonMsg = sanitizeTextForLog(guardCheck.blockedReason ?? 'AI output không hợp lệ.', params.env)
    await settleClaimedJobTerminalOrDefer({
      db: params.db,
      job: params.job,
      workerId: params.workerId,
      targetStatus: 'failed',
      executionMode: 'ai_provider',
      provider: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: blockedCode,
      errorMessage: reasonMsg,
      startedAtIso,
      nowMs: params.nowMs,
    })
    await writeOrchestratorActionLog({
      db: params.db,
      env: params.env,
      userId: params.job.user_id,
      jobId: params.job.job_id,
      agentSource: params.job.agent_key,
      actionType: params.job.job_type,
      guardLevel: 'L3',
      status: blockedCode === 'ACTION_GUARD_BLOCKED' ? 'blocked' : 'failed_validation',
      detail: { reason: reasonMsg },
      nowMs: params.nowMs,
    })
    return finishResult('failed', 'ai_provider', {
      providerCalled: true,
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: blockedCode,
      errorMessage: reasonMsg,
    })
  }

  // 9. Save results with idempotency & finalize state
  const createdQuestsCount = await persistPlanQuestsIdempotently({
    db: params.db,
    env: params.env,
    job: params.job,
    plan: guardCheck.plan,
    nowMs: params.nowMs,
  })
  await resetAgentSuccessMetric({
    db: params.db,
    userId: params.job.user_id,
    agentKey: params.job.agent_key,
    nowMs: params.nowMs,
  })

  const completed = await completeClaimedJob({
    db: params.db,
    env: params.env,
    job: params.job,
    workerId: params.workerId,
    executionMode: 'ai_provider',
    provider: aiResult.providerId,
    modelId: aiResult.modelId,
    outputPayload: guardCheck.plan as unknown as Record<string, unknown>,
    startedAtIso,
    nowMs: params.nowMs,
  })

  if (!completed.transitioned) {
    return finishResult('lease_lost', 'ai_provider', {
      providerCalled: true,
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      errorCode: 'LEASE_LOST',
    })
  }

  await writeOrchestratorActionLog({
    db: params.db,
    env: params.env,
    userId: params.job.user_id,
    jobId: params.job.job_id,
    agentSource: params.job.agent_key,
    actionType: guardCheck.plan.actions[0].actionType,
    guardLevel: guardCheck.plan.actions[0].guardLevel,
    status: 'applied',
    detail: { summary: guardCheck.plan.summary, count: guardCheck.plan.actions.length, mode: 'ai_provider' },
    nowMs: params.nowMs,
  })

  return finishResult('completed', 'ai_provider', {
    providerCalled: true,
    fallbackUsed: false,
    providerId: aiResult.providerId,
    modelId: aiResult.modelId,
    pricingVersion: reservation.pricingVersion,
    reservedVnd: reservation.estimatedReserveVnd,
    estimatedCostVnd: settledUsage.authoritativeCostVnd,
    createdQuestsCount,
  })
}

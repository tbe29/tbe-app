import {
  assertAgentStateAllowsExecution,
  CostGovernorError,
  ensureDefaultBudgetPolicy,
} from '../cost/costGovernor.ts'
import {
  buildSandboxExecutionAttribution,
  classifyProviderFailure,
  isSyntheticFallbackExplicitlyPermitted,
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
  GatewayEnv,
  JobPriority,
  JobStatus,
  ProviderFailureCategory,
  SandboxDiagnosticCode,
  SandboxExecutionStageAttribution,
  SyntheticContextInput,
} from '../types.ts'
import { sanitizeTextForLog } from './orchestrator.ts'
import { validateAiPlanOutputWithActionGuard } from '../validation/requestSchemas.ts'

export interface CreateAndRunJobParams {
  db: D1Database
  env: GatewayEnv
  userId: string
  idempotencyKey: string
  jobType: string
  agentKey: AgentKey
  priority: JobPriority
  instruction: string
  simulateFault?: MockFaultMode
  providerOverride?: AiProvider
  nowMs: number
}

export interface JobExecutionSummary {
  jobId: string
  deduplicated: boolean
  status: JobStatus
  retryCount: number
  executionMode?: 'mock_synthetic' | 'ai_provider' | 'synthetic_fallback'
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
  errorCode?: string | null
  errorMessage?: string | null
  plan?: AiPlanOutput | null
}

async function loadLatestSyntheticContext(params: {
  db: D1Database
  keyring: Map<number, string>
  userId: string
}): Promise<SyntheticContextInput> {
  const row = await params.db
    .prepare(
      `SELECT context_id, key_version, iv, enc_profile
       FROM synthetic_contexts
       WHERE user_id = ?
       ORDER BY updated_at DESC
       LIMIT 1`
    )
    .bind(params.userId)
    .first<{ context_id: string; key_version: number; iv: string; enc_profile: string }>()

  if (!row) {
    return {
      synthetic: true,
      timezone: 'Asia/Ho_Chi_Minh',
      focusGoals: ['Hoàn thành bài kiểm thử synthetic AI-1'],
      studySubjects: ['TypeScript & Security'],
      tftFocusAreas: ['Economy management'],
      availabilityState: 'unknown',
      availableMinutesToday: null,
      sourceVersion: 1,
    }
  }

  return decryptCloudJson<SyntheticContextInput>({
    keyring: params.keyring,
    envelope: { keyVersion: row.key_version, iv: row.iv, ciphertext: row.enc_profile },
    userId: params.userId,
    table: 'synthetic_contexts',
    recordId: row.context_id,
  })
}

async function writeActionLog(params: {
  db: D1Database
  keyring: Map<number, string>
  keyVersion: number
  userId: string
  jobId: string
  agentSource: string
  actionType: string
  guardLevel: 'L1' | 'L2' | 'L3'
  status: 'applied' | 'pending_confirm' | 'rejected' | 'blocked' | 'failed_validation' | 'deferred'
  detail: Record<string, unknown>
  nowMs: number
}): Promise<void> {
  const actionId = `act_${crypto.randomUUID()}`
  const enc = await encryptCloudJson({
    keyring: params.keyring,
    keyVersion: params.keyVersion,
    userId: params.userId,
    table: 'action_logs',
    recordId: actionId,
    payload: params.detail,
  })
  await params.db
    .prepare(
      `INSERT INTO action_logs (
         action_id, user_id, job_id, agent_source, action_type,
         guard_level, status, key_version, iv, enc_detail, reversible, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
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
      new Date(params.nowMs).toISOString()
    )
    .run()
}

async function readDeduplicatedJobSummary(params: {
  db: D1Database
  keyring: Map<number, string>
  userId: string
  idempotencyKey: string
}): Promise<JobExecutionSummary | null> {
  const existing = await params.db
    .prepare(
      `SELECT job_id, status, retry_count, model_id, key_version, iv, enc_output, error_code, error_message
       FROM job_queue
       WHERE user_id = ? AND idempotency_key = ?`
    )
    .bind(params.userId, params.idempotencyKey)
    .first<{
      job_id: string
      status: JobStatus
      retry_count: number
      model_id: string | null
      key_version: number | null
      iv: string | null
      enc_output: string | null
      error_code: string | null
      error_message: string | null
    }>()
  if (!existing) return null

  let plan: AiPlanOutput | null = null
  if (existing.status === 'completed' && existing.key_version && existing.iv && existing.enc_output) {
    plan = await decryptCloudJson<AiPlanOutput>({
      keyring: params.keyring,
      envelope: {
        keyVersion: existing.key_version,
        iv: existing.iv,
        ciphertext: existing.enc_output,
      },
      userId: params.userId,
      table: 'job_queue',
      recordId: existing.job_id,
    })
  }

  return {
    jobId: existing.job_id,
    deduplicated: true,
    status: existing.status,
    retryCount: existing.retry_count,
    modelId: existing.model_id ?? undefined,
    errorCode: existing.error_code,
    errorMessage: existing.error_message,
    plan,
  }
}

export async function createOrRetrySyntheticJob(params: CreateAndRunJobParams): Promise<JobExecutionSummary> {
  const keyringInfo = resolveKekKeyring(params.env)
  const initialPolicy = await ensureDefaultBudgetPolicy({
    db: params.db,
    env: params.env,
    userId: params.userId,
    nowMs: params.nowMs,
  })

  const existing = await params.db
    .prepare(
      `SELECT job_id, status, retry_count, model_id, key_version, iv, enc_output, error_code, error_message
       FROM job_queue
       WHERE user_id = ? AND idempotency_key = ?`
    )
    .bind(params.userId, params.idempotencyKey)
    .first<{
      job_id: string
      status: JobStatus
      retry_count: number
      model_id: string | null
      key_version: number | null
      iv: string | null
      enc_output: string | null
      error_code: string | null
      error_message: string | null
    }>()

  if (existing && existing.status !== 'deferred') {
    const dedup = await readDeduplicatedJobSummary({
      db: params.db,
      keyring: keyringInfo.keysByVersion,
      userId: params.userId,
      idempotencyKey: params.idempotencyKey,
    })
    if (dedup) return dedup
  }

  const nowIso = new Date(params.nowMs).toISOString()
  let jobId: string
  let currentRetryCount = 0

  if (existing && existing.status === 'deferred') {
    jobId = existing.job_id
    try {
      await assertAgentStateAllowsExecution({
        db: params.db,
        env: params.env,
        userId: params.userId,
        agentKey: params.agentKey,
        nowMs: params.nowMs,
      })
    } catch (err) {
      const code = err instanceof CostGovernorError ? err.code : 'EMERGENCY_STOP_ACTIVE'
      const message = sanitizeTextForLog(
        err instanceof Error ? err.message : 'Emergency Stop đang bật; chặn retry.',
        params.env
      )
      return {
        jobId,
        deduplicated: false,
        status: 'deferred',
        retryCount: existing.retry_count,
        executionMode: params.env.AI_PROVIDER_MODE === 'gemini_free_synthetic' ? 'ai_provider' : 'mock_synthetic',
        fallbackUsed: false,
        fallbackReasonCode: null,
        upstreamErrorCode: null,
        failureCategory: classifyProviderFailure(code),
        diagnosticCode: toSandboxDiagnosticCode(code),
        executionAttribution: buildSandboxExecutionAttribution({ prepared: true, locallyTested: true }),
        errorCode: code,
        errorMessage: message,
        plan: null,
      }
    }
    currentRetryCount = existing.retry_count + 1
    if (currentRetryCount > initialPolicy.max_retries_per_job) {
      await params.db
        .prepare(
          `UPDATE job_queue
           SET status = 'failed_dlq', retry_count = ?, error_code = 'MAX_RETRIES_EXCEEDED',
               error_message = 'Vượt quá số lần thử lại cho phép.', completed_at = ?
           WHERE job_id = ? AND status = 'deferred'`
        )
        .bind(currentRetryCount, nowIso, jobId)
        .run()
      return {
        jobId,
        deduplicated: false,
        status: 'failed_dlq',
        retryCount: currentRetryCount,
        errorCode: 'MAX_RETRIES_EXCEEDED',
        errorMessage: 'Vượt quá số lần thử lại cho phép.',
        plan: null,
      }
    }

    const claimRetry = await params.db
      .prepare(
        `UPDATE job_queue
         SET status = 'triggered', retry_count = ?, started_at = ?
         WHERE job_id = ? AND status = 'deferred'`
      )
      .bind(currentRetryCount, nowIso, jobId)
      .run()
    if ((claimRetry.meta?.changes ?? 0) !== 1) {
      const dedup = await readDeduplicatedJobSummary({
        db: params.db,
        keyring: keyringInfo.keysByVersion,
        userId: params.userId,
        idempotencyKey: params.idempotencyKey,
      })
      if (dedup) return dedup
    }
  } else {
    jobId = `job_${crypto.randomUUID()}`
    const encInput = await encryptCloudJson({
      keyring: keyringInfo.keysByVersion,
      keyVersion: keyringInfo.activeVersion,
      userId: params.userId,
      table: 'job_queue',
      recordId: jobId,
      payload: { instruction: params.instruction, jobType: params.jobType },
    })

    try {
      await params.db
        .prepare(
          `INSERT INTO job_queue (
             job_id, user_id, idempotency_key, job_type, agent_key, priority, status,
             scope, key_version, iv, enc_input, retry_count, created_at, started_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'triggered', 'synthetic', ?, ?, ?, 0, ?, ?)`
        )
        .bind(
          jobId,
          params.userId,
          params.idempotencyKey,
          params.jobType,
          params.agentKey,
          params.priority,
          encInput.keyVersion,
          encInput.iv,
          encInput.ciphertext,
          nowIso,
          nowIso
        )
        .run()
    } catch {
      // Concurrent identical idempotencyKey race: return deduplicated existing job cleanly
      const dedup = await readDeduplicatedJobSummary({
        db: params.db,
        keyring: keyringInfo.keysByVersion,
        userId: params.userId,
        idempotencyKey: params.idempotencyKey,
      })
      if (dedup) return dedup
      throw new Error('Không thể tạo job mới.')
    }
  }

  const syntheticContext = await loadLatestSyntheticContext({
    db: params.db,
    keyring: keyringInfo.keysByVersion,
    userId: params.userId,
  })
  const estimatedInputTokens = Math.ceil((params.instruction.length + JSON.stringify(syntheticContext).length) / 4)

  let reservation: EnforcedCostReservation
  try {
    reservation = await prepareAndReserveGatewayExecution({
      db: params.db,
      env: params.env,
      userId: params.userId,
      jobId,
      attemptNo: currentRetryCount,
      agentKey: params.agentKey,
      estimatedInputTokens,
      simulateFault: params.simulateFault,
      providerOverride: params.providerOverride,
      nowMs: params.nowMs,
    })
  } catch (err) {
    const code = err instanceof CostGovernorError ? err.code : 'COST_GOVERNOR_BLOCKED'
    const message = err instanceof Error ? err.message : 'Bị chặn bởi Cost Governor.'
    await params.db
      .prepare(`UPDATE job_queue SET status = 'deferred', error_code = ?, error_message = ? WHERE job_id = ?`)
      .bind(code, message, jobId)
      .run()
    await writeActionLog({
      db: params.db,
      keyring: keyringInfo.keysByVersion,
      keyVersion: keyringInfo.activeVersion,
      userId: params.userId,
      jobId,
      agentSource: params.agentKey,
      actionType: params.jobType,
      guardLevel: 'L1',
      status: 'deferred',
      detail: { code, message },
      nowMs: params.nowMs,
    })
    return {
      jobId,
      deduplicated: false,
      status: 'deferred',
      retryCount: currentRetryCount,
      executionMode: params.env.AI_PROVIDER_MODE === 'mock' || !params.env.AI_PROVIDER_MODE ? 'mock_synthetic' : 'ai_provider',
      fallbackUsed: false,
      fallbackReasonCode: null,
      upstreamErrorCode: null,
      failureCategory: classifyProviderFailure(code),
      diagnosticCode: toSandboxDiagnosticCode(code),
      executionAttribution: buildSandboxExecutionAttribution({ prepared: true, locallyTested: true }),
      errorCode: code,
      errorMessage: sanitizeTextForLog(message, params.env),
      plan: null,
    }
  }

  const provider = reservation.provider
  const modelId = reservation.modelId

  const isolationCheck = validateSyntheticOnlySandboxRequest({
    userId: params.userId,
    jobId,
    agentKey: params.agentKey,
    modelId,
    maxOutputTokens: reservation.policy.max_output_tokens,
    syntheticContext,
    instruction: params.instruction,
  })
  if (!isolationCheck.ok) {
    await reconcileAndSettleGatewayUsage({
      db: params.db,
      env: params.env,
      reservation,
      userId: params.userId,
      jobId,
      attemptNo: currentRetryCount,
      agentKey: params.agentKey,
      usedProviderId: provider.providerId,
      usedModelId: modelId,
      aiResult: null,
      fallbackInputTokens: 0,
      nowMs: params.nowMs,
    })
    await params.db
      .prepare(`UPDATE job_queue SET status = 'cancelled', error_code = ?, error_message = ? WHERE job_id = ?`)
      .bind(isolationCheck.code, isolationCheck.message, jobId)
      .run()
    return {
      jobId,
      deduplicated: false,
      status: 'cancelled',
      retryCount: currentRetryCount,
      executionMode: provider.providerId === 'mock' ? 'mock_synthetic' : 'ai_provider',
      fallbackUsed: false,
      fallbackReasonCode: null,
      upstreamErrorCode: isolationCheck.code,
      failureCategory: 'permission_denied',
      diagnosticCode: toSandboxDiagnosticCode(isolationCheck.code),
      executionAttribution: buildSandboxExecutionAttribution({ prepared: true, locallyTested: true }),
      providerId: provider.providerId,
      modelId,
      errorCode: isolationCheck.code,
      errorMessage: isolationCheck.message,
      plan: null,
    }
  }

  await params.db
    .prepare(`UPDATE job_queue SET status = 'planning', model_id = ? WHERE job_id = ?`)
    .bind(modelId, jobId)
    .run()

  let aiResult: AiGenerateResult
  let fallbackUsed = false
  let fallbackReasonCode: string | null = null
  let upstreamErrorCode: string | null = null
  const baseExecutionMode = provider.providerId === 'mock' ? 'mock_synthetic' : 'ai_provider'

  try {
    aiResult = await provider.generateStructuredPlan({
      userId: params.userId,
      jobId,
      agentKey: params.agentKey,
      modelId,
      maxOutputTokens: reservation.policy.max_output_tokens,
      syntheticContext,
      instruction: params.instruction,
    })

    if (!aiResult.ok) {
      upstreamErrorCode = aiResult.errorCode ?? 'PROVIDER_ERROR'
      const allowFallback = isSyntheticFallbackExplicitlyPermitted({
        env: params.env,
        provider,
        hasProviderOverride: Boolean(params.providerOverride),
      })
      if (allowFallback) {
        fallbackUsed = true
        fallbackReasonCode = upstreamErrorCode
        aiResult = await reservation.fallbackMock.generateStructuredPlan({
          userId: params.userId,
          jobId,
          agentKey: params.agentKey,
          modelId: 'mock-synthetic-v1',
          maxOutputTokens: reservation.policy.max_output_tokens,
          syntheticContext,
          instruction: params.instruction,
        })
      }
    }
  } catch (err) {
    // Unexpected provider/timeout crash: record usage atomically via server pricing, release reservation, never wedge queue
    const errMsg = sanitizeTextForLog(err instanceof Error ? err.message : 'Unexpected provider error', params.env)
    const settled = await reconcileAndSettleGatewayUsage({
      db: params.db,
      env: params.env,
      reservation,
      userId: params.userId,
      jobId,
      attemptNo: currentRetryCount,
      agentKey: params.agentKey,
      usedProviderId: provider.providerId,
      usedModelId: modelId,
      aiResult: null,
      fallbackInputTokens: estimatedInputTokens,
      nowMs: params.nowMs,
    })
    const nextRunIso = new Date(params.nowMs + 15 * 60 * 1000).toISOString()
    await params.db
      .prepare(
        `UPDATE job_queue
         SET status = 'deferred', next_run_at = ?, error_code = 'PROVIDER_EXCEPTION', error_message = ?
         WHERE job_id = ?`
      )
      .bind(nextRunIso, errMsg, jobId)
      .run()
    return {
      jobId,
      deduplicated: false,
      status: 'deferred',
      retryCount: currentRetryCount,
      executionMode: baseExecutionMode,
      fallbackUsed: false,
      fallbackReasonCode: null,
      upstreamErrorCode: 'PROVIDER_EXCEPTION',
      failureCategory: 'provider_unavailable',
      diagnosticCode: toSandboxDiagnosticCode('PROVIDER_EXCEPTION'),
      executionAttribution: buildSandboxExecutionAttribution({ prepared: true, locallyTested: true }),
      providerId: provider.providerId,
      modelId,
      pricingVersion: reservation.pricingVersion,
      reservedVnd: reservation.estimatedReserveVnd,
      estimatedCostVnd: settled.authoritativeCostVnd,
      errorCode: 'PROVIDER_EXCEPTION',
      errorMessage: 'Provider gặp sự cố ngoài dự kiến; job đã được hoãn an toàn.',
      plan: null,
    }
  }

  const executionMode = fallbackUsed ? 'synthetic_fallback' : baseExecutionMode
  const settledUsage = await reconcileAndSettleGatewayUsage({
    db: params.db,
    env: params.env,
    reservation,
    userId: params.userId,
    jobId,
    attemptNo: currentRetryCount,
    agentKey: params.agentKey,
    usedProviderId: aiResult.providerId,
    usedModelId: aiResult.modelId,
    aiResult,
    fallbackInputTokens: estimatedInputTokens,
    nowMs: params.nowMs,
  })

  if (settledUsage.violationCode) {
    const code = settledUsage.violationCode
    const message = 'Giới hạn chi phí mỗi request hoặc dữ liệu quyết toán không hợp lệ; đã kích hoạt Emergency Stop.'
    await params.db
      .prepare(`UPDATE job_queue SET status = 'deferred', error_code = ?, error_message = ? WHERE job_id = ?`)
      .bind(code, message, jobId)
      .run()
    await writeActionLog({
      db: params.db,
      keyring: keyringInfo.keysByVersion,
      keyVersion: keyringInfo.activeVersion,
      userId: params.userId,
      jobId,
      agentSource: params.agentKey,
      actionType: params.jobType,
      guardLevel: 'L1',
      status: 'deferred',
      detail: {
        code,
        authoritativeCostVnd: settledUsage.authoritativeCostVnd,
        perRequestLimitVnd: settledUsage.perRequestLimitVnd,
      },
      nowMs: params.nowMs,
    })
    return {
      jobId,
      deduplicated: false,
      status: 'deferred',
      retryCount: currentRetryCount,
      executionMode,
      fallbackUsed,
      fallbackReasonCode,
      upstreamErrorCode,
      failureCategory: 'budget_denied',
      diagnosticCode: toSandboxDiagnosticCode(code),
      executionAttribution: buildSandboxExecutionAttribution({ prepared: true, locallyTested: true }),
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      pricingVersion: reservation.pricingVersion,
      reservedVnd: reservation.estimatedReserveVnd,
      estimatedCostVnd: settledUsage.authoritativeCostVnd,
      errorCode: code,
      errorMessage: message,
      plan: null,
    }
  }

  // Mid-flight Emergency Stop check before committing any output or action log
  try {
    await assertAgentStateAllowsExecution({
      db: params.db,
      env: params.env,
      userId: params.userId,
      agentKey: params.agentKey,
      nowMs: params.nowMs,
    })
  } catch (err) {
    const code = err instanceof CostGovernorError ? err.code : 'EMERGENCY_STOP_ACTIVE'
    const message = err instanceof Error ? err.message : 'Emergency Stop được kích hoạt trong khi job đang chạy.'
    await params.db
      .prepare(`UPDATE job_queue SET status = 'deferred', error_code = ?, error_message = ? WHERE job_id = ?`)
      .bind(code, message, jobId)
      .run()
    await writeActionLog({
      db: params.db,
      keyring: keyringInfo.keysByVersion,
      keyVersion: keyringInfo.activeVersion,
      userId: params.userId,
      jobId,
      agentSource: params.agentKey,
      actionType: params.jobType,
      guardLevel: 'L1',
      status: 'blocked',
      detail: { code, message, abortedMidFlight: true },
      nowMs: params.nowMs,
    })
    return {
      jobId,
      deduplicated: false,
      status: 'deferred',
      retryCount: currentRetryCount,
      executionMode,
      fallbackUsed,
      fallbackReasonCode,
      upstreamErrorCode,
      failureCategory: classifyProviderFailure(code),
      diagnosticCode: toSandboxDiagnosticCode(code),
      executionAttribution: buildSandboxExecutionAttribution({ prepared: true, locallyTested: true }),
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      pricingVersion: reservation.pricingVersion,
      reservedVnd: reservation.estimatedReserveVnd,
      estimatedCostVnd: settledUsage.authoritativeCostVnd,
      errorCode: code,
      errorMessage: message,
      plan: null,
    }
  }

  if (!aiResult.ok) {
    const errCode = aiResult.errorCode ?? 'PROVIDER_ERROR'
    const nextRunIso = new Date(params.nowMs + 15 * 60 * 1000).toISOString()
    await params.db
      .prepare(
        `UPDATE job_queue
         SET status = 'deferred', next_run_at = ?, error_code = ?, error_message = ?
         WHERE job_id = ?`
      )
      .bind(nextRunIso, errCode, aiResult.errorMessage ?? 'Provider failed', jobId)
      .run()
    return {
      jobId,
      deduplicated: false,
      status: 'deferred',
      retryCount: currentRetryCount,
      executionMode,
      fallbackUsed: false,
      fallbackReasonCode: null,
      upstreamErrorCode: errCode,
      failureCategory: classifyProviderFailure(errCode),
      diagnosticCode: toSandboxDiagnosticCode(errCode),
      executionAttribution: buildSandboxExecutionAttribution({ prepared: true, locallyTested: true }),
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      pricingVersion: reservation.pricingVersion,
      reservedVnd: reservation.estimatedReserveVnd,
      estimatedCostVnd: settledUsage.authoritativeCostVnd,
      errorCode: errCode,
      errorMessage: aiResult.errorMessage ?? 'Provider failed',
      plan: null,
    }
  }

  const guardCheck = validateAiPlanOutputWithActionGuard(aiResult.parsed)
  if (!guardCheck.valid || !guardCheck.plan) {
    const blockedCode = guardCheck.blockedReason?.includes('Action Guard')
      ? 'ACTION_GUARD_BLOCKED'
      : 'INVALID_AI_OUTPUT'
    await params.db
      .prepare(
        `UPDATE job_queue
         SET status = 'failed_dlq', error_code = ?, error_message = ?, completed_at = ?
         WHERE job_id = ?`
      )
      .bind(blockedCode, guardCheck.blockedReason ?? 'AI output không hợp lệ.', nowIso, jobId)
      .run()
    await writeActionLog({
      db: params.db,
      keyring: keyringInfo.keysByVersion,
      keyVersion: keyringInfo.activeVersion,
      userId: params.userId,
      jobId,
      agentSource: params.agentKey,
      actionType: params.jobType,
      guardLevel: 'L3',
      status: blockedCode === 'ACTION_GUARD_BLOCKED' ? 'blocked' : 'failed_validation',
      detail: { reason: guardCheck.blockedReason ?? 'Invalid schema' },
      nowMs: params.nowMs,
    })
    return {
      jobId,
      deduplicated: false,
      status: 'failed_dlq',
      retryCount: currentRetryCount,
      executionMode,
      fallbackUsed,
      fallbackReasonCode,
      upstreamErrorCode,
      failureCategory: 'invalid_response',
      providerId: aiResult.providerId,
      modelId: aiResult.modelId,
      pricingVersion: reservation.pricingVersion,
      reservedVnd: reservation.estimatedReserveVnd,
      estimatedCostVnd: settledUsage.authoritativeCostVnd,
      errorCode: blockedCode,
      errorMessage: guardCheck.blockedReason ?? 'AI output không hợp lệ.',
      plan: null,
    }
  }

  const encOutput = await encryptCloudJson({
    keyring: keyringInfo.keysByVersion,
    keyVersion: keyringInfo.activeVersion,
    userId: params.userId,
    table: 'job_queue',
    recordId: jobId,
    payload: guardCheck.plan,
  })
  await params.db
    .prepare(
      `UPDATE job_queue
       SET status = 'completed', key_version = ?, iv = ?, enc_output = ?,
           error_code = NULL, error_message = NULL, completed_at = ?
       WHERE job_id = ?`
    )
    .bind(encOutput.keyVersion, encOutput.iv, encOutput.ciphertext, nowIso, jobId)
    .run()

  await writeActionLog({
    db: params.db,
    keyring: keyringInfo.keysByVersion,
    keyVersion: keyringInfo.activeVersion,
    userId: params.userId,
    jobId,
    agentSource: params.agentKey,
    actionType: guardCheck.plan.actions[0].actionType,
    guardLevel: guardCheck.plan.actions[0].guardLevel,
    status: 'applied',
    detail: {
      summary: guardCheck.plan.summary,
      count: guardCheck.plan.actions.length,
      executionMode,
      fallbackUsed,
      fallbackReasonCode,
      upstreamErrorCode,
    },
    nowMs: params.nowMs,
  })

  return {
    jobId,
    deduplicated: false,
    status: 'completed',
    retryCount: currentRetryCount,
    executionMode,
    fallbackUsed,
    fallbackReasonCode,
    upstreamErrorCode,
    failureCategory: null,
    diagnosticCode: 'SANDBOX_READY',
    executionAttribution: buildSandboxExecutionAttribution({
      prepared: true,
      locallyTested: true,
      syntheticExecution: true,
    }),
    providerId: aiResult.providerId,
    modelId: aiResult.modelId,
    pricingVersion: reservation.pricingVersion,
    reservedVnd: reservation.estimatedReserveVnd,
    estimatedCostVnd: settledUsage.authoritativeCostVnd,
    plan: guardCheck.plan,
  }
}

export async function getSyntheticJobById(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  jobId: string
}): Promise<JobExecutionSummary | null> {
  const row = await params.db
    .prepare(
      `SELECT job_id, status, retry_count, model_id, key_version, iv, enc_output, error_code, error_message
       FROM job_queue
       WHERE job_id = ? AND user_id = ?`
    )
    .bind(params.jobId, params.userId)
    .first<{
      job_id: string
      status: JobStatus
      retry_count: number
      model_id: string | null
      key_version: number | null
      iv: string | null
      enc_output: string | null
      error_code: string | null
      error_message: string | null
    }>()

  if (!row) return null

  let plan: AiPlanOutput | null = null
  if (row.status === 'completed' && row.key_version && row.iv && row.enc_output) {
    const keyringInfo = resolveKekKeyring(params.env)
    plan = await decryptCloudJson<AiPlanOutput>({
      keyring: keyringInfo.keysByVersion,
      envelope: {
        keyVersion: row.key_version,
        iv: row.iv,
        ciphertext: row.enc_output,
      },
      userId: params.userId,
      table: 'job_queue',
      recordId: row.job_id,
    })
  }

  return {
    jobId: row.job_id,
    deduplicated: false,
    status: row.status,
    retryCount: row.retry_count,
    modelId: row.model_id ?? undefined,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    plan,
  }
}

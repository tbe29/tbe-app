import {
  cancelJobById,
  computeInputHash,
  enqueueJob,
  getJobAttemptsForJob,
  listBackgroundJobsForUser,
} from './agent/jobQueueStore.ts'
import { createOrRetrySyntheticJob, getSyntheticJobById } from './agent/jobRunner.ts'
import {
  enqueueSecurityRevokeCleanupJob,
  enqueueSyncDeltaAfterPush,
  runCronDispatchTick,
  type CronDispatchResult,
} from './agent/scheduler.ts'
import {
  authenticatePopRequest,
  DeviceAuthError,
  issueDeviceSessionJwt,
  pairDeviceWithCode,
  revokeDeviceInDb,
} from './auth/deviceAuth.ts'
import { buildOwnerEmergencyStateKey, OwnerPrincipalError } from './auth/ownerPrincipal.ts'
import {
  assertAgentStateAllowsExecution,
  CostGovernorError,
  ensureDefaultBudgetPolicy,
  getUsageSummaryForUser,
} from './cost/costGovernor.ts'
import { getModelPricingVerificationStatus } from './cost/pricing.ts'
import { CloudCryptoError, encryptCloudJson, resolveKekKeyring } from './crypto/envelopeCrypto.ts'
import { classifySandboxProviderConfiguration } from './providers/aiProvider.ts'
import {
  handleGeminiAskProxyRequest,
  resolveGeminiAskCorsHeaders,
} from './routes/geminiAskProxy.ts'
import {
  handleTftHistoryProxyRequest,
  resolveTftCorsHeaders,
} from './routes/tftProxy.ts'
import { enforceRateLimit, RateLimitExceededError } from './security/rateLimiter.ts'
import {
  ackWorkspacePullOutcomes,
  createCloudQuestProposal,
  deleteCloudWorkspacePreservingMonthlyBudget,
  pullWorkspaceQuestProposals,
  pushSyncEnvelopeToWorkspace,
  revokePermissionScopeAndPurgeData,
  setWorkspacePermissionGrants,
  validatePushEnvelopeSchema,
  WorkspaceAccessError,
} from './workspace/workspaceStore.ts'
import type { AiProvider, EmergencyStopTarget, GatewayEnv, JobStatus } from './types.ts'
import {
  isPlainObject,
  SchemaValidationError,
  validateCreateJobInput,
  validateSyntheticContextInput,
} from './validation/requestSchemas.ts'

export interface WorkerRuntimeOptions {
  nowMs?: () => number
  providerOverride?: AiProvider
  fetchImpl?: typeof fetch
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  })
}

async function logSecurityEvent(params: {
  db: D1Database
  userId?: string | null
  deviceId?: string | null
  eventType: string
  outcome: 'allow' | 'deny'
  reasonCode: string
  nowMs: number
}): Promise<void> {
  try {
    await params.db
      .prepare(
        `INSERT INTO security_audit_logs (audit_id, user_id, device_id, event_type, outcome, reason_code, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        `aud_${crypto.randomUUID()}`,
        params.userId ?? null,
        params.deviceId ?? null,
        params.eventType,
        params.outcome,
        params.reasonCode,
        new Date(params.nowMs).toISOString()
      )
      .run()
  } catch {
    // Audit write must not crash error responses.
  }
}

function parseJsonSafe(rawText: string): unknown {
  if (!rawText.trim()) return {}
  try {
    return JSON.parse(rawText)
  } catch {
    throw new SchemaValidationError('INVALID_JSON', 'Request body không phải JSON hợp lệ.')
  }
}

const VALID_EMERGENCY_STOP_TARGETS: ReadonlySet<EmergencyStopTarget> = new Set([
  'quest_master',
  'study_agent',
  'tft_agent',
  'life_agent',
  'review_agent',
  '*',
])

export function createGatewayHandler(options?: WorkerRuntimeOptions) {
  return {
    async scheduled(
      controller: { cron: string; scheduledTime?: number },
      env: GatewayEnv,
      ctx?: { waitUntil?: (promise: Promise<unknown>) => void }
    ): Promise<CronDispatchResult> {
      const nowMs = options?.nowMs ? options.nowMs() : Date.now()
      const scheduledTimeMs =
        typeof controller.scheduledTime === 'number' && Number.isFinite(controller.scheduledTime)
          ? controller.scheduledTime
          : nowMs

      const promise = runCronDispatchTick({
        cron: controller.cron,
        scheduledTimeMs,
        env,
        nowMs,
        providerOverride: options?.providerOverride,
      })
      ctx?.waitUntil?.(promise)
      return await promise
    },

    async fetch(request: Request, env: GatewayEnv): Promise<Response> {
      const nowMs = options?.nowMs ? options.nowMs() : Date.now()
      const url = new URL(request.url)
      const path = url.pathname
      const pathWithQuery = `${url.pathname}${url.search}`
      const method = request.method.toUpperCase()
      const clientIp = request.headers.get('CF-Connecting-IP') ?? 'local-dev'

      try {
        if (method === 'GET' && path === '/health') {
          const cfg = classifySandboxProviderConfiguration(env)
          return jsonResponse(
            {
              ok: true,
              service: 'mylife-ai-gateway-local',
              environment: env.ENVIRONMENT ?? 'local_synthetic_test',
              aiDataMode: env.AI_DATA_MODE ?? 'synthetic_only',
              aiProviderMode: cfg.configuredMode,
              normalizedProviderMode: cfg.normalizedMode,
              geminiLiveEnabled: false,
              geminiPrepared: cfg.preparedWithoutNetwork || cfg.normalizedMode === 'gemini_free_synthetic',
              geminiAskProxyAvailable: true,
              geminiAskServerKeyConfigured: cfg.hasServerApiKey,
              pricingVerificationStatus: getModelPricingVerificationStatus(cfg.configuredModelId),
              diagnosticCode: cfg.diagnosticCode,
              paidApiLocked: true,
              timestamp: new Date(nowMs).toISOString(),
            },
            200,
            resolveGeminiAskCorsHeaders(request.headers.get('Origin'))
          )
        }

        if (path.startsWith('/v1/finance') || path.startsWith('/v1/journal')) {
          return jsonResponse(
            {
              ok: false,
              code: 'PROTECTED_MODULE_FORBIDDEN',
              message: 'Finance và Journal không có endpoint trên AI Gateway.',
            },
            403
          )
        }

        if (method === 'OPTIONS' && path === '/v1/tft/history') {
          return new Response(null, {
            status: 204,
            headers: resolveTftCorsHeaders(request.headers.get('Origin')),
          })
        }

        if (method === 'OPTIONS' && path === '/v1/ai/gemini-ask') {
          return new Response(null, {
            status: 204,
            headers: resolveGeminiAskCorsHeaders(request.headers.get('Origin')),
          })
        }

        const bodyText = method === 'GET' || method === 'HEAD' ? '' : await request.text()

        if (method === 'POST' && path === '/v1/tft/history') {
          await enforceRateLimit({
            db: env.DB,
            bucketKey: `tft_proxy:${clientIp}`,
            windowSeconds: 60,
            maxRequests: 12,
            nowMs,
          })
          return await handleTftHistoryProxyRequest(request, bodyText, {
            fetchImpl: options?.fetchImpl,
          })
        }

        if (method === 'POST' && path === '/v1/ai/gemini-ask') {
          await enforceRateLimit({
            db: env.DB,
            bucketKey: `gemini_ask:${clientIp}`,
            windowSeconds: 60,
            maxRequests: 15,
            nowMs,
          })
          return await handleGeminiAskProxyRequest(request, bodyText, env, {
            fetchImpl: options?.fetchImpl,
          })
        }

        if (method === 'POST' && path === '/v1/devices/pair') {
          await enforceRateLimit({
            db: env.DB,
            bucketKey: `pair:${clientIp}`,
            windowSeconds: 60,
            maxRequests: 10,
            nowMs,
          })
          const parsed = parseJsonSafe(bodyText)
          if (
            !isPlainObject(parsed) ||
            typeof parsed.pairingCode !== 'string' ||
            typeof parsed.deviceLabel !== 'string' ||
            typeof parsed.publicKeySpki !== 'string'
          ) {
            throw new SchemaValidationError(
              'INVALID_PAIRING_PAYLOAD',
              'Thiếu pairingCode, deviceLabel hoặc publicKeySpki.'
            )
          }
          if (!parsed.deviceLabel.trim() || parsed.deviceLabel.length > 80) {
            throw new SchemaValidationError('INVALID_PAIRING_PAYLOAD', 'deviceLabel không hợp lệ.')
          }
          const result = await pairDeviceWithCode({
            db: env.DB,
            env,
            pairingCode: parsed.pairingCode.trim(),
            deviceLabel: parsed.deviceLabel.trim(),
            publicKeySpki: parsed.publicKeySpki.trim(),
            nowMs,
          })
          await logSecurityEvent({
            db: env.DB,
            userId: result.userId,
            deviceId: result.deviceId,
            eventType: 'device_pair',
            outcome: 'allow',
            reasonCode: 'PAIRED',
            nowMs,
          })
          return jsonResponse({ ok: true, ...result }, 201)
        }

        if (method === 'POST' && path === '/v1/auth/session') {
          await enforceRateLimit({
            db: env.DB,
            bucketKey: `auth:${clientIp}`,
            windowSeconds: 60,
            maxRequests: 15,
            nowMs,
          })
          const parsed = parseJsonSafe(bodyText)
          if (
            !isPlainObject(parsed) ||
            typeof parsed.deviceId !== 'string' ||
            typeof parsed.timestamp !== 'number' ||
            typeof parsed.nonce !== 'string' ||
            typeof parsed.signature !== 'string'
          ) {
            throw new SchemaValidationError(
              'INVALID_AUTH_PAYLOAD',
              'Thiếu deviceId, timestamp, nonce hoặc signature.'
            )
          }
          const session = await issueDeviceSessionJwt({
            db: env.DB,
            env,
            deviceId: parsed.deviceId.trim(),
            timestamp: parsed.timestamp,
            nonce: parsed.nonce.trim(),
            signature: parsed.signature.trim(),
            nowMs,
          })
          await logSecurityEvent({
            db: env.DB,
            userId: session.userId,
            deviceId: parsed.deviceId.trim(),
            eventType: 'device_auth',
            outcome: 'allow',
            reasonCode: 'SESSION_ISSUED',
            nowMs,
          })
          return jsonResponse({ ok: true, ...session })
        }

        const auth = await authenticatePopRequest({
          request,
          bodyText,
          pathWithQuery,
          db: env.DB,
          env,
          nowMs,
        })

        await enforceRateLimit({
          db: env.DB,
          bucketKey: `api:${auth.deviceId}`,
          windowSeconds: 60,
          maxRequests: 60,
          nowMs,
        })

        if (method === 'POST' && path === '/v1/devices/revoke') {
          const parsed = parseJsonSafe(bodyText)
          if (!isPlainObject(parsed) || typeof parsed.targetDeviceId !== 'string' || !parsed.targetDeviceId.trim()) {
            throw new SchemaValidationError('INVALID_SCHEMA', 'Thiếu targetDeviceId cần thu hồi.')
          }
          const outcome = await revokeDeviceInDb({
            db: env.DB,
            userId: auth.userId,
            targetDeviceId: parsed.targetDeviceId.trim(),
            nowMs,
          })
          await logSecurityEvent({
            db: env.DB,
            userId: auth.userId,
            deviceId: parsed.targetDeviceId.trim(),
            eventType: 'device_revoke',
            outcome: outcome.revoked ? 'allow' : 'deny',
            reasonCode: outcome.revoked ? 'REVOKED' : 'TARGET_NOT_FOUND',
            nowMs,
          })
          return jsonResponse({ ok: outcome.revoked, ...outcome }, outcome.revoked ? 200 : 404)
        }

        if (method === 'POST' && path === '/v1/permissions') {
          const parsed = parseJsonSafe(bodyText)
          if (!isPlainObject(parsed) || !Array.isArray(parsed.grants)) {
            throw new SchemaValidationError('INVALID_SCHEMA', 'Thiếu danh sách grants.')
          }
          const normalizedGrants = parsed.grants.map((item) => {
            if (
              !isPlainObject(item) ||
              typeof item.scopeKey !== 'string' ||
              typeof item.granted !== 'boolean' ||
              typeof item.allowSendToGemini !== 'boolean'
            ) {
              throw new SchemaValidationError('INVALID_SCHEMA', 'Phần tử grant không hợp lệ.')
            }
            return {
              scopeKey: item.scopeKey,
              granted: item.granted,
              allowSendToGemini: item.allowSendToGemini,
            }
          })
          const grants = await setWorkspacePermissionGrants({
            db: env.DB,
            userId: auth.userId,
            grants: normalizedGrants,
            nowMs,
          })
          await logSecurityEvent({
            db: env.DB,
            userId: auth.userId,
            deviceId: auth.deviceId,
            eventType: 'permissions_updated',
            outcome: 'allow',
            reasonCode: 'GRANTS_SAVED',
            nowMs,
          })
          return jsonResponse({ ok: true, grants })
        }

        if (method === 'POST' && path === '/v1/permissions/revoke') {
          const parsed = parseJsonSafe(bodyText)
          if (!isPlainObject(parsed) || typeof parsed.scopeKey !== 'string') {
            throw new SchemaValidationError('INVALID_SCHEMA', 'Thiếu scopeKey cần thu hồi.')
          }
          const noteId = typeof parsed.noteId === 'string' && parsed.noteId.trim() ? parsed.noteId.trim() : undefined
          const outcome = await revokePermissionScopeAndPurgeData({
            db: env.DB,
            userId: auth.userId,
            scopeKey: parsed.scopeKey,
            ...(noteId ? { noteId } : {}),
            nowMs,
          })
          // Immediate P0 cleanup job (never debounced)
          const cleanupJob = await enqueueSecurityRevokeCleanupJob({
            db: env.DB,
            env,
            userId: auth.userId,
            scopeKey: outcome.revokedScope,
            nowMs,
          })
          await logSecurityEvent({
            db: env.DB,
            userId: auth.userId,
            deviceId: auth.deviceId,
            eventType: 'permission_revoked',
            outcome: 'allow',
            reasonCode: `REVOKED_${outcome.revokedScope.toUpperCase()}`,
            nowMs,
          })
          return jsonResponse({ ok: true, ...outcome, cleanupJobId: cleanupJob.jobId })
        }

        if (method === 'POST' && path === '/v1/sync/push') {
          const parsed = parseJsonSafe(bodyText)
          const envelope = validatePushEnvelopeSchema(parsed)
          if (envelope.deviceId !== auth.deviceId) {
            throw new DeviceAuthError(401, 'DEVICE_MISMATCH', 'deviceId trong SyncEnvelope không khớp phiên.')
          }
          const result = await pushSyncEnvelopeToWorkspace({
            db: env.DB,
            env,
            userId: auth.userId,
            deviceId: auth.deviceId,
            envelope,
            nowMs,
          })
          const debouncedJob = await enqueueSyncDeltaAfterPush({
            db: env.DB,
            env,
            userId: auth.userId,
            envelope,
            nowMs,
          })
          return jsonResponse({ ok: true, ...result, debouncedJob })
        }

        if (method === 'GET' && path === '/v1/sync/pull') {
          const sinceParam = url.searchParams.get('sinceSeq') ?? '0'
          const sinceSeq = Number(sinceParam)
          if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
            throw new SchemaValidationError('INVALID_SCHEMA', 'sinceSeq phải là số nguyên >= 0.')
          }
          const pullResult = await pullWorkspaceQuestProposals({
            db: env.DB,
            env,
            userId: auth.userId,
            deviceId: auth.deviceId,
            sinceSeq,
          })
          return jsonResponse({ ok: true, ...pullResult })
        }

        if (method === 'POST' && path === '/v1/sync/ack') {
          const parsed = parseJsonSafe(bodyText)
          if (
            !isPlainObject(parsed) ||
            !Number.isSafeInteger(parsed.appliedCloudSeq) ||
            !Array.isArray(parsed.outcomes)
          ) {
            throw new SchemaValidationError('INVALID_SCHEMA', 'Payload sync ack không hợp lệ.')
          }
          const outcomes = parsed.outcomes.map((item) => {
            if (
              !isPlainObject(item) ||
              typeof item.questId !== 'string' ||
              (item.outcome !== 'synced' &&
                item.outcome !== 'conflict' &&
                item.outcome !== 'rejected_deleted_locally')
            ) {
              throw new SchemaValidationError('INVALID_SCHEMA', 'Outcome sync ack không hợp lệ.')
            }
            return {
              questId: item.questId,
              outcome: item.outcome as 'synced' | 'conflict' | 'rejected_deleted_locally',
              ...(typeof item.localRecordId === 'string' ? { localRecordId: item.localRecordId } : {}),
            }
          })
          const ackRes = await ackWorkspacePullOutcomes({
            db: env.DB,
            userId: auth.userId,
            deviceId: auth.deviceId,
            appliedCloudSeq: Number(parsed.appliedCloudSeq),
            outcomes,
            nowMs,
          })
          return jsonResponse({ ok: true, ...ackRes })
        }

        if (method === 'POST' && path === '/v1/workspace/quests') {
          const parsed = parseJsonSafe(bodyText)
          if (
            !isPlainObject(parsed) ||
            typeof parsed.idempotencyKey !== 'string' ||
            typeof parsed.agentSource !== 'string' ||
            (parsed.actionKind !== 'create_quest' && parsed.actionKind !== 'propose_task_update') ||
            (parsed.guardLevel !== 'L1' && parsed.guardLevel !== 'L2' && parsed.guardLevel !== 'L3') ||
            (parsed.category !== 'study' && parsed.category !== 'tft' && parsed.category !== 'life') ||
            (parsed.difficulty !== 'easy' && parsed.difficulty !== 'medium' && parsed.difficulty !== 'hard') ||
            typeof parsed.estMinutes !== 'number' ||
            typeof parsed.vaultGeneration !== 'number' ||
            !Number.isSafeInteger(parsed.vaultGeneration) ||
            typeof parsed.title !== 'string' ||
            typeof parsed.reason !== 'string'
          ) {
            throw new SchemaValidationError('INVALID_SCHEMA', 'Payload tạo Quest Workspace không hợp lệ.')
          }
          const created = await createCloudQuestProposal({
            db: env.DB,
            env,
            userId: auth.userId,
            idempotencyKey: parsed.idempotencyKey,
            agentSource: parsed.agentSource,
            actionKind: parsed.actionKind,
            guardLevel: parsed.guardLevel,
            category: parsed.category,
            difficulty: parsed.difficulty,
            estMinutes: parsed.estMinutes,
            suggestedDeadline: typeof parsed.suggestedDeadline === 'string' ? parsed.suggestedDeadline : undefined,
            goalRefId: typeof parsed.goalRefId === 'string' ? parsed.goalRefId : undefined,
            targetLocalId: typeof parsed.targetLocalId === 'string' ? parsed.targetLocalId : undefined,
            vaultGeneration: parsed.vaultGeneration,
            baseLocalUpdatedAt: typeof parsed.baseLocalUpdatedAt === 'string' ? parsed.baseLocalUpdatedAt : undefined,
            title: parsed.title,
            notes: typeof parsed.notes === 'string' ? parsed.notes : undefined,
            reason: parsed.reason,
            nowMs,
          })
          return jsonResponse({ ok: true, ...created }, created.deduplicated ? 200 : 201)
        }

        if (method === 'POST' && path === '/v1/workspace/delete') {
          const parsed = parseJsonSafe(bodyText)
          if (!isPlainObject(parsed) || parsed.confirm !== true) {
            throw new SchemaValidationError('CONFIRMATION_REQUIRED', 'Yêu cầu confirm: true khi xóa Cloud Workspace.')
          }
          const deleted = await deleteCloudWorkspacePreservingMonthlyBudget({
            db: env.DB,
            env,
            userId: auth.userId,
            ownerPrincipalId: auth.ownerPrincipalId,
            nowMs,
          })
          await logSecurityEvent({
            db: env.DB,
            userId: auth.userId,
            deviceId: auth.deviceId,
            eventType: 'workspace_deleted',
            outcome: 'allow',
            reasonCode: 'WORKSPACE_PURGED_BUDGET_RETAINED',
            nowMs,
          })
          return jsonResponse({ ok: true, ...deleted })
        }

        if (method === 'POST' && path === '/v1/agent/emergency-stop') {
          const parsed = parseJsonSafe(bodyText)
          if (
            !isPlainObject(parsed) ||
            typeof parsed.agentKey !== 'string' ||
            !VALID_EMERGENCY_STOP_TARGETS.has(parsed.agentKey as EmergencyStopTarget) ||
            typeof parsed.enabled !== 'boolean'
          ) {
            throw new SchemaValidationError('INVALID_SCHEMA', 'Thiếu agentKey hoặc enabled hợp lệ.')
          }
          const nextMode = parsed.enabled ? 'emergency_stop' : 'active'
          const nowIso = new Date(nowMs).toISOString()
          const stopStmts: D1PreparedStatement[] = [
            env.DB
              .prepare(
                `INSERT INTO agent_state (user_id, agent_key, mode, updated_at)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(user_id, agent_key) DO UPDATE SET
                   mode = excluded.mode,
                   updated_at = excluded.updated_at`
              )
              .bind(auth.userId, parsed.agentKey, nextMode, nowIso),
          ]
          if (parsed.agentKey === '*') {
            stopStmts.push(
              env.DB
                .prepare(
                  `INSERT INTO agent_state (user_id, agent_key, mode, updated_at)
                   VALUES (?, '*', ?, ?)
                   ON CONFLICT(user_id, agent_key) DO UPDATE SET
                     mode = excluded.mode,
                     updated_at = excluded.updated_at`
                )
                .bind(buildOwnerEmergencyStateKey(auth.ownerPrincipalId), nextMode, nowIso)
            )
          }
          await env.DB.batch(stopStmts)

          // Immediate effect (never debounced): defer pending non-P0 jobs right away when Emergency Stop turns ON
          if (parsed.enabled) {
            if (parsed.agentKey === '*') {
              await env.DB
                .prepare(
                  `UPDATE job_queue
                   SET status = 'deferred',
                       error_code = 'EMERGENCY_STOP_ACTIVE',
                       error_message = 'Global Emergency Stop đang bật.',
                       updated_at = ?
                   WHERE user_id = ?
                     AND priority != 'P0'
                     AND status IN ('queued', 'triggered', 'retry_wait')`
                )
                .bind(nowIso, auth.userId)
                .run()
            } else {
              await env.DB
                .prepare(
                  `UPDATE job_queue
                   SET status = 'deferred',
                       error_code = 'EMERGENCY_STOP_ACTIVE',
                       error_message = 'Agent Emergency Stop đang bật.',
                       updated_at = ?
                   WHERE user_id = ?
                     AND agent_key = ?
                     AND priority != 'P0'
                     AND status IN ('queued', 'triggered', 'retry_wait')`
                )
                .bind(nowIso, auth.userId, parsed.agentKey)
                .run()
            }
          }

          await logSecurityEvent({
            db: env.DB,
            userId: auth.userId,
            deviceId: auth.deviceId,
            eventType: 'agent_emergency_stop',
            outcome: 'allow',
            reasonCode: parsed.enabled ? 'EMERGENCY_STOP_ENABLED' : 'EMERGENCY_STOP_CLEARED',
            nowMs,
          })
          return jsonResponse({ ok: true, agentKey: parsed.agentKey, mode: nextMode, updatedAt: nowIso })
        }

        if (method === 'POST' && path === '/v1/synthetic/context') {
          const parsed = parseJsonSafe(bodyText)
          const validated = validateSyntheticContextInput(parsed)
          const keyring = resolveKekKeyring(env)
          const contextId = `ctx_${auth.userId}`
          const encrypted = await encryptCloudJson({
            keyring: keyring.keysByVersion,
            keyVersion: keyring.activeVersion,
            userId: auth.userId,
            table: 'synthetic_contexts',
            recordId: contextId,
            payload: validated.context,
          })
          const nowIso = new Date(nowMs).toISOString()

          await env.DB
            .prepare(
              `INSERT INTO synthetic_contexts (
                 context_id, user_id, is_synthetic, key_version, iv, enc_profile, timezone, source_version, updated_at
               ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(context_id) DO UPDATE SET
                 key_version = excluded.key_version,
                 iv = excluded.iv,
                 enc_profile = excluded.enc_profile,
                 timezone = excluded.timezone,
                 source_version = excluded.source_version,
                 updated_at = excluded.updated_at`
            )
            .bind(
              contextId,
              auth.userId,
              encrypted.keyVersion,
              encrypted.iv,
              encrypted.ciphertext,
              validated.context.timezone,
              validated.context.sourceVersion,
              nowIso
            )
            .run()

          if (validated.injectionFlagged) {
            await logSecurityEvent({
              db: env.DB,
              userId: auth.userId,
              deviceId: auth.deviceId,
              eventType: 'prompt_injection_flagged',
              outcome: 'allow',
              reasonCode: 'QUARANTINED_UNTRUSTED_TEXT',
              nowMs,
            })
          }

          return jsonResponse({
            ok: true,
            contextId,
            keyVersion: encrypted.keyVersion,
            injectionFlagged: validated.injectionFlagged,
            updatedAt: nowIso,
          })
        }

        if (method === 'POST' && path === '/v1/jobs') {
          const parsed = parseJsonSafe(bodyText)
          const jobInput = validateCreateJobInput(parsed)
          if (
            jobInput.simulateFault !== undefined &&
            (env.ENVIRONMENT !== 'local_synthetic_test' || env.ALLOW_TEST_FAULTS !== 'true')
          ) {
            return jsonResponse(
              {
                ok: false,
                code: 'FAULT_SIMULATION_DISABLED',
                message: 'Không cho phép simulateFault qua HTTP ngoài chế độ kiểm thử nội bộ.',
              },
              403
            )
          }

          const summary = await createOrRetrySyntheticJob({
            db: env.DB,
            env,
            userId: auth.userId,
            idempotencyKey: jobInput.idempotencyKey,
            jobType: jobInput.jobType,
            agentKey: jobInput.agentKey,
            priority: jobInput.priority,
            instruction: jobInput.instruction,
            simulateFault: jobInput.simulateFault,
            providerOverride: options?.providerOverride,
            nowMs,
          })
          return jsonResponse({ ok: true, job: summary }, summary.deduplicated ? 200 : 201)
        }

        if (method === 'POST' && path === '/v1/jobs/enqueue') {
          const parsed = parseJsonSafe(bodyText)
          const jobInput = validateCreateJobInput(parsed)
          await assertAgentStateAllowsExecution({
            db: env.DB,
            env,
            userId: auth.userId,
            agentKey: jobInput.agentKey,
            nowMs,
          })
          if (
            jobInput.simulateFault !== undefined &&
            (env.ENVIRONMENT !== 'local_synthetic_test' || env.ALLOW_TEST_FAULTS !== 'true')
          ) {
            return jsonResponse(
              {
                ok: false,
                code: 'FAULT_SIMULATION_DISABLED',
                message: 'Không cho phép simulateFault qua HTTP ngoài chế độ kiểm thử nội bộ.',
              },
              403
            )
          }
          const inputHash = await computeInputHash({
            jobType: jobInput.jobType,
            agentKey: jobInput.agentKey,
            instruction: jobInput.instruction,
          })
          const enqueued = await enqueueJob({
            db: env.DB,
            env,
            userId: auth.userId,
            idempotencyKey: jobInput.idempotencyKey,
            correlationId: `corr_http_${crypto.randomUUID().slice(0, 8)}`,
            jobType: jobInput.jobType,
            agentKey: jobInput.agentKey,
            priority: jobInput.priority,
            scope: 'synthetic',
            inputHash,
            inputPayload: {
              instruction: jobInput.instruction,
              jobType: jobInput.jobType,
              ...(jobInput.simulateFault ? { simulateFault: jobInput.simulateFault } : {}),
            },
            debounceSeconds: 0,
            nowMs,
          })
          return jsonResponse(
            {
              ok: true,
              outcome: enqueued.outcome,
              job: {
                jobId: enqueued.job.job_id,
                jobType: enqueued.job.job_type,
                agentKey: enqueued.job.agent_key,
                priority: enqueued.job.priority,
                status: enqueued.job.status,
                scheduledFor: enqueued.job.scheduled_for,
                inputHash: enqueued.job.input_hash,
              },
            },
            enqueued.outcome === 'enqueued' ? 201 : 200
          )
        }

        if (method === 'GET' && path === '/v1/jobs') {
          const statusFilter = url.searchParams.get('status') ?? undefined
          const jobs = await listBackgroundJobsForUser({
            db: env.DB,
            env,
            userId: auth.userId,
            status: statusFilter as JobStatus | undefined,
          })
          return jsonResponse({ ok: true, jobs })
        }

        const cancelMatch = method === 'POST' ? path.match(/^\/v1\/jobs\/([^/]+)\/cancel$/) : null
        if (cancelMatch) {
          const jobId = decodeURIComponent(cancelMatch[1]).trim()
          if (!jobId) {
            throw new SchemaValidationError('INVALID_JOB_ID', 'Thiếu jobId.')
          }
          const cancelRes = await cancelJobById({
            db: env.DB,
            userId: auth.userId,
            jobId,
            reason: 'user_cancelled',
            nowMs,
          })
          if (!cancelRes.cancelled && !cancelRes.previousStatus) {
            return jsonResponse({ ok: false, code: 'JOB_NOT_FOUND', message: 'Không tìm thấy job.' }, 404)
          }
          return jsonResponse({ ok: true, jobId, ...cancelRes })
        }

        if (method === 'GET' && path.startsWith('/v1/jobs/')) {
          const jobId = decodeURIComponent(path.slice('/v1/jobs/'.length)).trim()
          if (!jobId) {
            throw new SchemaValidationError('INVALID_JOB_ID', 'Thiếu jobId.')
          }
          const job = await getSyntheticJobById({
            db: env.DB,
            env,
            userId: auth.userId,
            jobId,
          })
          if (!job) {
            return jsonResponse({ ok: false, code: 'JOB_NOT_FOUND', message: 'Không tìm thấy job.' }, 404)
          }
          const attempts = await getJobAttemptsForJob({
            db: env.DB,
            userId: auth.userId,
            jobId,
          })
          return jsonResponse({ ok: true, job, attempts })
        }

        if (method === 'GET' && path === '/v1/usage/summary') {
          const policy = await ensureDefaultBudgetPolicy({
            db: env.DB,
            env,
            userId: auth.userId,
            nowMs,
          })
          const summary = await getUsageSummaryForUser({
            db: env.DB,
            env,
            userId: auth.userId,
            nowMs,
          })
          return jsonResponse({
            ok: true,
            policy: {
              aiDataMode: policy.ai_data_mode,
              billingMode: policy.billing_mode,
              paidApiLocked: policy.paid_api_locked === 1,
              monthlyHardCapVnd: policy.monthly_hard_cap_vnd,
              internalStopVnd: policy.internal_stop_vnd,
              dailyHardCapVnd: policy.daily_hard_cap_vnd,
              maxTokensPerCall: policy.max_tokens_per_call,
              maxOutputTokens: policy.max_output_tokens,
              maxJobsPerDay: policy.max_jobs_per_day,
              maxRetriesPerJob: policy.max_retries_per_job,
              maxConcurrency: policy.max_concurrency,
              timezone: policy.timezone,
            },
            summary,
          })
        }

        return jsonResponse({ ok: false, code: 'NOT_FOUND', message: 'Endpoint không tồn tại.' }, 404)
      } catch (err) {
        if (err instanceof DeviceAuthError) {
          await logSecurityEvent({
            db: env.DB,
            deviceId: request.headers.get('X-Device-Id'),
            eventType: 'auth_rejected',
            outcome: 'deny',
            reasonCode: err.auditReason ?? err.code,
            nowMs,
          })
          return jsonResponse({ ok: false, code: err.code, message: err.message }, err.status)
        }
        if (err instanceof SchemaValidationError) {
          return jsonResponse({ ok: false, code: err.code, message: err.message }, err.status)
        }
        if (err instanceof RateLimitExceededError) {
          return jsonResponse(
            { ok: false, code: err.code, message: err.message },
            429,
            { 'Retry-After': String(err.retryAfterSeconds) }
          )
        }
        if (err instanceof CostGovernorError) {
          return jsonResponse({ ok: false, code: err.code, message: err.message }, err.status)
        }
        if (err instanceof OwnerPrincipalError) {
          return jsonResponse({ ok: false, code: err.code, message: err.message }, err.status)
        }
        if (err instanceof WorkspaceAccessError) {
          return jsonResponse({ ok: false, code: err.code, message: err.message }, err.status)
        }
        if (err instanceof CloudCryptoError) {
          return jsonResponse({ ok: false, code: err.code, message: err.message }, 500)
        }
        return jsonResponse(
          { ok: false, code: 'INTERNAL_ERROR', message: 'Lỗi nội bộ tại AI Gateway.' },
          500
        )
      }
    },
  }
}

export default createGatewayHandler()

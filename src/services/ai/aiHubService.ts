/**
 * MyLife — Phase AI-6.1 / AI-6.7: Unified Local AI Hub Coordinator
 *
 * Orchestrates the canonical MyLife AI flow without bypassing Vault security or Quest Approval:
 * PWA -> Local Vault -> Permissioned Context Builder + Calendar Projection -> Cost Governor
 * -> Provider Adapter (Deterministic Engine / Mock Sandbox / Fail-Closed Gemini Gate)
 * -> Action Guard -> Quest Proposal Staging (`pending_approval`) -> User Approval -> RPG Projection.
 *
 * Persisted governance store (`mylife_ai_control_v1`) contains ONLY non-sensitive flags,
 * permission booleans, Emergency Stop state, 0 VND mock/deterministic ledger, and redacted audit metadata.
 * NEVER stores Vault keys, personal notes, Finance, Journal, or Gemini API keys.
 */

import { XP_FORMULA_VERSION } from '../../domain/quest'
import { listGoalsWithEnvelopeMeta } from '../../features/goalService'
import { stageQuestProposal } from '../../features/quest/questProposalService'
import {
  runAndStageQuestIntelligencePipeline,
  type QuestIntelligenceStageResult,
} from '../../features/quest/questIntelligencePipeline'
import { listStudyNotesWithEnvelopeMeta } from '../../features/studyNoteService'
import { assertValidUnlockedVaultKey } from '../backup/backupService'
import type { GoogleCalendarEvent, GoogleCalendarSessionStatus } from '../googleCalendarService'
import type { VaultRepository } from '../storage/vaultRepository'
import {
  AI_CONTRACT_SCHEMA_VERSION,
  AiPipelineError,
  createCorrelationId,
  type AiAuditLogEntry,
  type AiResponseEnvelope,
  type AiValidatedPlanPayload,
} from './aiContracts'
import { assertSandboxPayloadIsolated } from './sandboxIsolation'
import {
  loadPersistedAiControlState,
  resolveHonestProviderStatus,
  savePersistedAiControlState,
} from './aiControlStore'
import { AiPermissionManager } from './aiPermissionService'
import { listHabitsWithEnvelopeMeta } from '../../features/habitService'
import { listTasksWithEnvelopeMeta } from '../../features/taskService'
import {
  buildDerivedCalendarProjection,
  toPlannerCalendarContext,
  type DerivedCalendarProjection,
} from './calendarIntelligence'
import {
  createMockGeminiTransport,
  estimateTextTokens,
  GeminiProviderAdapter,
  redactAiSecrets,
  type GeminiTransportFn,
} from './geminiAdapter'
import { LocalCostGovernor } from './localCostGovernor'

export interface UnifiedAiRunParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
  instruction?: string
  calendarSessionStatus?: GoogleCalendarSessionStatus | null
  calendarEvents?: ReadonlyArray<GoogleCalendarEvent>
  calendarLastSyncedAt?: string | null
  maxProposalsToStage?: number
  todayDateKey?: string
  nowIso?: string
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
  mockTransportOverride?: GeminiTransportFn
  persistControlState?: boolean
}

export interface UnifiedAiRunResult {
  correlationId: string
  response: AiResponseEnvelope
  stagedProposalIds: string[]
  deduplicatedCount: number
  quotaBlockedReason: string | null
  calendarProjection: DerivedCalendarProjection
  deterministicPipelineResult?: QuestIntelligenceStageResult
  auditEntry: AiAuditLogEntry
}

export async function runUnifiedAiAssistantPipeline(
  params: UnifiedAiRunParams
): Promise<UnifiedAiRunResult> {
  const correlationId = createCorrelationId('ai_run')
  const nowIso = params.nowIso ?? new Date().toISOString()
  const todayDateKey = params.todayDateKey ?? nowIso.slice(0, 10)
  const shouldPersistState = params.persistControlState !== false

  assertValidUnlockedVaultKey(params.vaultKey)
  if (params.abortSignal?.aborted) {
    throw new AiPipelineError({
      code: 'REQUEST_CANCELLED',
      category: 'cancelled',
      correlationId,
      message: 'Yêu cầu AI đã bị hủy trước khi bắt đầu.',
    })
  }

  const controlState = loadPersistedAiControlState()
  if (controlState.emergencyStopStatus === 'active') {
    throw new AiPipelineError({
      code: 'EMERGENCY_STOP_ACTIVE',
      category: 'budget_blocked',
      correlationId,
      message: 'Emergency Stop đang bật; chặn đọc dữ liệu và thực thi AI.',
    })
  }
  if (controlState.permissionPolicyStatus === 'corrupted_fail_closed') {
    throw new AiPipelineError({
      code: 'PERMISSION_POLICY_INVALID',
      category: 'permission_denied',
      correlationId,
      message: 'Chính sách quyền AI bị thiếu hoặc hỏng; áp dụng fail-closed chặn đọc dữ liệu.',
    })
  }
  if (controlState.emergencyStopStatus === 'unknown_fail_closed' || controlState.budgetPolicy.emergencyStop) {
    throw new AiPipelineError({
      code: 'EMERGENCY_STOP_ACTIVE',
      category: 'budget_blocked',
      correlationId,
      message: 'Emergency Stop đang bật hoặc trạng thái không xác định; chặn đọc dữ liệu và thực thi AI.',
    })
  }
  const permissions = new AiPermissionManager({
    policy: controlState.permissionPolicy,
    auditTrail: controlState.auditTrail,
  })
  const governor = new LocalCostGovernor({
    policy: controlState.budgetPolicy,
    ledger: controlState.usageLedger,
  })

  const capturedPermissionEpoch = permissions.getPolicy().permissionEpoch
  const grantedScopes = permissions.getGrantedScopes()
  if (grantedScopes.length === 0) {
    throw new AiPipelineError({
      code: 'NO_PERMITTED_AI_SCOPES',
      category: 'permission_denied',
      correlationId,
      message: 'Tất cả phạm vi dữ liệu AI đang tắt; không đọc Vault hoặc chạy AI.',
    })
  }
  governor.assertLocalOnlyAuthorityPermitsExecution({ isPaid: false, correlationId })
  const providerStatus = resolveHonestProviderStatus(controlState)
  const modelId =
    controlState.selectedProviderMode === 'mock_provider'
      ? 'gemini-2.5-flash-lite'
      : 'deterministic-quest-engine-v1'

  const calendarProjection = buildDerivedCalendarProjection({
    sessionStatus: params.calendarSessionStatus,
    events: params.calendarEvents,
    lastSyncedAt: params.calendarLastSyncedAt,
    calendarPermissionGranted: permissions.getPolicy().scopes.calendar === true,
    includeTitlesOptIn: permissions.getPolicy().allowCalendarTitles,
    todayDateKey,
    nowIso,
  })

  const commitGuard = () => {
    if (params.abortSignal?.aborted) return false
    if (params.assertSessionActiveBeforeCommit && !params.assertSessionActiveBeforeCommit()) {
      return false
    }
    const latestControl = loadPersistedAiControlState()
    if (latestControl.budgetPolicy.emergencyStop || latestControl.budgetPolicy.providerKillSwitch) {
      return false
    }
    if (latestControl.permissionPolicy.permissionEpoch !== capturedPermissionEpoch) {
      return false
    }
    return true
  }

  const saveAuditAndLedger = (entry: Omit<AiAuditLogEntry, 'auditId' | 'timestamp'>): AiAuditLogEntry => {
    const createdAudit = permissions.recordAudit(entry)
    if (shouldPersistState) {
      savePersistedAiControlState({
        ...controlState,
        permissionPolicy: permissions.getPolicy(),
        budgetPolicy: governor.getPolicy(),
        usageLedger: governor.getLedger(),
        auditTrail: permissions.getAuditTrail(),
      })
    }
    return createdAudit
  }

  // Gather minimal permitted context snippet (strictly zero Finance/Journal + zero disabled scopes)
  const scopeSet = new Set(grantedScopes)
  const focusGoals = scopeSet.has('goals')
    ? (await listGoalsWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository })).goals
        .slice(0, 5)
        .map((g) => g.title)
    : []
  const studySubjects = scopeSet.has('study_notes')
    ? Array.from(
        new Set(
          (
            await listStudyNotesWithEnvelopeMeta({
              vaultKey: params.vaultKey,
              repository: params.repository,
            })
          ).notes
            .slice(0, 10)
            .map((n) => n.subject?.trim() || 'Chung')
        )
      )
    : []
  const openTaskCount = scopeSet.has('tasks')
    ? (await listTasksWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository })).tasks.filter(
        (t) => !t.completed
      ).length
    : 0
  const activeHabitCount = scopeSet.has('habits')
    ? (await listHabitsWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository })).habits.length
    : 0

  const estimatedInTokens = estimateTextTokens(
    JSON.stringify({
      focusGoals,
      studySubjects,
      openTaskCount,
      activeHabitCount,
      instruction: params.instruction ?? '',
    })
  )

  let reservationId: string | null = null
  try {
    permissions.assertCommitPermitted({
      correlationId,
      expectedPermissionEpoch: capturedPermissionEpoch,
      requiredScopes: grantedScopes,
      requireExternalProvider: false,
    })

    const reservation = governor.reserve({
      correlationId,
      modelId,
      isPaid: false,
      estimatedInputTokens: estimatedInTokens,
      maxOutputTokens: governor.getPolicy().maxOutputTokens,
      nowIso,
    })
    reservationId = reservation.reservationId

    if (controlState.selectedProviderMode === 'deterministic_engine') {
      const plannerCtx = toPlannerCalendarContext(calendarProjection)
      const stageResult = await runAndStageQuestIntelligencePipeline({
        vaultKey: params.vaultKey,
        repository: params.repository,
        expectedGeneration: params.expectedGeneration,
        calendarContext: plannerCtx,
        maxProposalsToPlan: Math.max(1, Math.min(3, params.maxProposalsToStage ?? 1)),
        nowIso,
        abortSignal: params.abortSignal,
        assertSessionActiveBeforeCommit: commitGuard,
        allowedScopes: grantedScopes,
        permissionPolicy: permissions.getPolicy(),
      })

      permissions.assertCommitPermitted({
        correlationId,
        expectedPermissionEpoch: capturedPermissionEpoch,
        requiredScopes: grantedScopes,
      })

      governor.settle({
        reservationId: reservation.reservationId,
        correlationId,
        attemptNo: 0,
        providerId: 'deterministic_engine',
        modelId,
        isPaid: false,
        inputTokens: estimatedInTokens,
        outputTokens: 0,
        nowIso,
      })
      reservationId = null

      const validatedPayload: AiValidatedPlanPayload = {
        schemaVersion: AI_CONTRACT_SCHEMA_VERSION,
        summary: stageResult.aiCoach.contextualSummary,
        calendarHonestyNote: stageResult.aiCoach.calendarAvailabilityNote,
        actions: stageResult.stagedItems.map((item) => ({
          actionType: 'propose_quest',
          guardLevel: 'L2',
          title: item.proposal.title,
          description: item.proposal.description,
          category: item.proposal.category,
          difficulty: item.proposal.difficulty === 'epic' ? 'hard' : item.proposal.difficulty,
          estMinutes: item.proposal.estMinutes,
          acceptanceCriteria: item.proposal.acceptanceCriteria.map((c) => c.text),
          reason: item.explanation,
          evidenceSummary: [item.reasoningCode],
        })),
      }

      const auditEntry = saveAuditAndLedger({
        correlationId,
        level: stageResult.stagedItems.length > 0 ? 'L2_CONTROLLED' : 'L1_AUTONOMOUS',
        action: 'ai_hub.run_deterministic_pipeline',
        outcome: 'completed',
        providerStatus,
        reasonCode: stageResult.quotaBlockedReason ?? 'OK',
        detail: `Deterministic engine tạo ${stageResult.stagedItems.length} đề xuất chờ duyệt (0 VND).`,
      })

      return {
        correlationId,
        response: {
          schemaVersion: AI_CONTRACT_SCHEMA_VERSION,
          correlationId,
          idempotencyKey: correlationId,
          providerStatus,
          providerId: 'deterministic_engine',
          modelId,
          isPaid: false,
          estimatedCostVnd: 0,
          inputTokens: estimatedInTokens,
          outputTokens: 0,
          fallbackUsed: false,
          diagnosticCode: 'SANDBOX_READY',
          executionAttribution: {
            prepared: true,
            locallyTested: true,
            syntheticExecution: true,
            liveConnectivityTested: false,
            billingVerified: false,
          },
          payload: validatedPayload,
          completedAt: nowIso,
        },
        stagedProposalIds: stageResult.stagedItems.map((i) => i.proposal.proposalId),
        deduplicatedCount: stageResult.stagedItems.filter((i) => i.deduplicated).length,
        quotaBlockedReason: stageResult.quotaBlockedReason,
        calendarProjection,
        deterministicPipelineResult: stageResult,
        auditEntry,
      }
    }

    // Mock Gemini Contract Provider Mode (Zero Network, Zero VND, Strict Action Guard -> Stage L2 Pending Approval)
    const mockCategory: 'study' | 'tft' | 'life' | null = scopeSet.has('study_notes')
      ? 'study'
      : scopeSet.has('tft')
        ? 'tft'
        : scopeSet.has('goals') || scopeSet.has('habits') || scopeSet.has('tasks') || scopeSet.has('progress')
          ? 'life'
          : null

    if (!mockCategory) {
      throw new AiPipelineError({
        code: 'NO_PERMITTED_ACTION_DOMAIN',
        category: 'permission_denied',
        correlationId,
        message: 'Không có lĩnh vực nào (study_notes, tft, goals, habits, tasks, progress) được cấp quyền.',
      })
    }

    const mockTitle =
      mockCategory === 'study' && studySubjects.length > 0
        ? `Ôn tập nhanh môn ${studySubjects[0]}`.slice(0, 120)
        : mockCategory === 'tft'
          ? 'Luyện tập giữ nhịp kinh tế & roll level TFT 20 phút'
          : 'Hoàn thành phiên tập trung ngắn 20 phút'

    const adapter = new GeminiProviderAdapter({
      networkEnabled: false,
      transport:
        params.mockTransportOverride ??
        createMockGeminiTransport({
          responsePayload: {
            summary:
              focusGoals.length > 0
                ? `Đề xuất giả lập bám sát mục tiêu "${focusGoals[0]}"`
                : 'Đề xuất giả lập an toàn ở chế độ Mock Sandbox',
            calendarHonestyNote: calendarProjection.uncertaintyReason,
            actions: [
              {
                actionType: 'propose_quest',
                guardLevel: 'L2',
                title: mockTitle,
                description: 'Phiên thử nghiệm cấu trúc hợp đồng Gemini không gọi mạng thật.',
                category: mockCategory,
                difficulty: 'normal',
                estMinutes: 20,
                acceptanceCriteria: ['Hoàn thành 20 phút tập trung', 'Ghi 2 ý chính tổng kết'],
                reason: 'Khớp phạm vi dữ liệu đã cấp quyền ở chế độ Mock.',
                evidenceSummary: [
                  `Calendar: ${scopeSet.has('calendar') ? calendarProjection.state : 'restricted'}`,
                  `Scopes: ${grantedScopes.join(', ')}`,
                ],
              },
            ],
          },
        }),
    })

    const progressHints: string[] = []
    if (scopeSet.has('calendar')) {
      progressHints.push(`Calendar state: ${calendarProjection.state}`)
    }
    if (scopeSet.has('tasks')) {
      progressHints.push(`Open tasks count: ${openTaskCount}`)
    }
    if (scopeSet.has('habits')) {
      progressHints.push(`Tracked habits count: ${activeHabitCount}`)
    }
    if (scopeSet.has('progress')) {
      progressHints.push('RPG progress tracking permitted')
    }

    const contextPayloadToSend = {
      timezone: calendarProjection.timezone,
      focusGoals,
      studySubjects,
      tftFocusAreas: scopeSet.has('tft') ? ['Quản lý kinh tế TFT'] : [],
      progressHints,
    }
    assertSandboxPayloadIsolated(contextPayloadToSend, {
      studyNoteContentOptIn: permissions.getPolicy().studyNoteContentOptIn,
      correlationId,
    })

    const adapterOut = await adapter.invokeStructuredPlan({
      correlationId,
      maxOutputTokens: governor.getPolicy().maxOutputTokens,
      abortSignal: params.abortSignal,
      request: {
        modelId,
        maxOutputTokens: governor.getPolicy().maxOutputTokens,
        instruction: params.instruction?.trim() || 'Đề xuất 1 Quest vừa sức phù hợp dữ liệu hiện tại.',
        availabilityState:
          !scopeSet.has('calendar')
            ? 'unknown'
            : calendarProjection.state === 'connected_synced'
              ? 'available'
              : calendarProjection.state === 'unknown'
                ? 'unknown'
                : 'unavailable',
        availableMinutesToday: null,
        contextPayload: contextPayloadToSend,
      },
    })

    if (!commitGuard()) {
      throw new AiPipelineError({
        code: 'COMMIT_GUARD_REJECTED',
        category: 'permission_denied',
        correlationId,
        message: 'Phiên làm việc, Emergency Stop hoặc quyền truy cập đã thay đổi trước khi lưu đề xuất.',
      })
    }

    const stagedIds: string[] = []
    let deduplicatedCount = 0
    for (let i = 0; i < adapterOut.plan.actions.length; i += 1) {
      const action = adapterOut.plan.actions[i]
      const res = await stageQuestProposal({
        vaultKey: params.vaultKey,
        repository: params.repository,
        expectedGeneration: params.expectedGeneration,
        rawProposal: {
          proposalId: `prop_mock_${correlationId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-20)}_${i}`,
          guardLevel: action.guardLevel,
          title: action.title,
          description: action.description,
          category: action.category,
          difficulty: action.difficulty,
          estMinutes: action.estMinutes,
          acceptanceCriteria: action.acceptanceCriteria,
          reason: action.reason,
          source: {
            agentKey: 'quest_master',
            origin: 'ai_generated',
            idempotencyKey: `${correlationId}_${i}`,
          },
          inputVersion: {
            projectionRevision: 1,
            vaultGeneration: params.expectedGeneration,
            inputHash: 'e'.repeat(64),
            formulaVersion: XP_FORMULA_VERSION,
          },
          createdAt: nowIso,
        },
      })
      stagedIds.push(res.proposal.proposalId)
      if (res.deduplicated) deduplicatedCount += 1
    }

    governor.settle({
      reservationId: reservation.reservationId,
      correlationId,
      attemptNo: 0,
      providerId: 'mock_provider',
      modelId,
      isPaid: false,
      inputTokens: adapterOut.inputTokens,
      outputTokens: adapterOut.outputTokens,
      nowIso,
    })
    reservationId = null

    const auditEntry = saveAuditAndLedger({
      correlationId,
      level: 'L2_CONTROLLED',
      action: 'ai_hub.run_mock_gemini_adapter',
      outcome: 'completed',
      providerStatus,
      reasonCode: 'OK_MOCK',
      detail: `Mock adapter đề xuất ${stagedIds.length} Quest chờ người dùng duyệt (0 VND).`,
    })

    return {
      correlationId,
      response: {
        schemaVersion: AI_CONTRACT_SCHEMA_VERSION,
        correlationId,
        idempotencyKey: correlationId,
        providerStatus,
        providerId: 'mock_provider',
        modelId,
        isPaid: false,
        estimatedCostVnd: 0,
        inputTokens: adapterOut.inputTokens,
        outputTokens: adapterOut.outputTokens,
        fallbackUsed: false,
        diagnosticCode: 'SYNTHETIC_ONLY',
        executionAttribution: {
          prepared: true,
          locallyTested: true,
          syntheticExecution: true,
          liveConnectivityTested: false,
          billingVerified: false,
        },
        payload: adapterOut.plan,
        completedAt: nowIso,
      },
      stagedProposalIds: stagedIds,
      deduplicatedCount,
      quotaBlockedReason: null,
      calendarProjection,
      auditEntry,
    }
  } catch (err) {
    if (reservationId) {
      governor.release(reservationId)
    }
    const safeMsg = redactAiSecrets(err instanceof Error ? err.message : 'Lỗi pipeline AI')
    const reasonCode = err instanceof AiPipelineError ? err.code : 'PIPELINE_ABORTED'
    saveAuditAndLedger({
      correlationId,
      level: 'L2_CONTROLLED',
      action: 'ai_hub.run_failed',
      outcome: err instanceof AiPipelineError && err.category === 'budget_blocked' ? 'blocked' : 'failed',
      providerStatus,
      reasonCode,
      detail: safeMsg.slice(0, 180),
    })
    throw err
  }
}

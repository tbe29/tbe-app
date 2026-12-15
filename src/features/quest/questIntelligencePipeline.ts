/**
 * AI-4.6: End-to-End Local Quest Intelligence Pipeline.
 *
 * Connects Vault read-only context -> AI-4.4C Progress Intelligence ->
 * AI-4.4D Recommendations -> AI-4.5 Deterministic Quest Planner ->
 * AI-4.2 `stageQuestProposal` (pending_approval ONLY).
 *
 * Guarantees:
 * - Zero access to `finance`, `journal`, or external Cloud/Gemini APIs.
 * - Zero mutation on preview/mount (`previewQuestIntelligencePipeline`).
 * - Mandatory Generation/Session Guard + AbortSignal check before staging.
 * - Reuses existing `stageQuestProposal` idempotency and 3-pending / 3-daily quotas.
 * - Never auto-accepts, never creates TaskItems, never awards XP, never mutates Goals.
 */

import {
  evaluateAiCoachSummary,
  evaluateProgressIntelligence,
  evaluateRecommendations,
  planDeterministicQuestProposals,
  type AdaptiveDifficultyPolicy,
  type AiCoachBrief,
  type PlannerCalendarContext,
  type ProgressIntelligenceReport,
  type QuestCategory,
  type QuestDifficulty,
  type QuestPlannerResult,
  type QuestProposal,
  type RecommendationEngineResult,
} from '../../domain/quest'
import type { AiPermissionScope } from '../../services/ai/aiContracts'
import {
  AI_CONTROL_STORAGE_KEY,
  resolveEffectivePermittedAiScopes,
} from '../../services/ai/aiControlStore'
import type { AiPermissionPolicy } from '../../services/ai/aiPermissionService'
import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import type { VaultMetadata } from '../../types/models'
import { listGoalsWithEnvelopeMeta } from '../goalService'
import { listHabitsWithEnvelopeMeta } from '../habitService'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
} from '../mutationGuard'
import { listStudyNotesWithEnvelopeMeta } from '../studyNoteService'
import { loadPermittedQuestVaultContext } from './adaptiveDifficultyService'
import {
  QuestQuotaExceededError,
  stageQuestProposal,
} from './questProposalService'

export interface QuestIntelligencePipelineParams {
  readonly vaultKey: CryptoKey | null | undefined
  readonly repository: VaultRepository
  readonly expectedGeneration?: number
  readonly userChosenDifficultyByCategory?: Partial<
    Record<QuestCategory, QuestDifficulty>
  >
  readonly baselineDifficultyByCategory?: Partial<
    Record<QuestCategory, QuestDifficulty>
  >
  readonly lastAdjustmentAtIsoByCategory?: Partial<
    Record<QuestCategory, string | null>
  >
  readonly adaptivePolicy?: Partial<AdaptiveDifficultyPolicy>
  readonly windowDays?: number
  readonly calendarAvailabilityMinutes?: number | null
  readonly calendarContext?: PlannerCalendarContext | null
  readonly maxProposalsToPlan?: number
  readonly maxPendingBacklog?: number
  readonly maxPerDay?: number
  readonly nowIso?: string
  readonly allowedScopes?: ReadonlyArray<AiPermissionScope>
  readonly permissionPolicy?: Partial<AiPermissionPolicy> | null
}

export interface QuestIntelligencePreviewResult {
  readonly activeGeneration: number | null
  readonly progressReport: ProgressIntelligenceReport
  readonly recommendationsResult: RecommendationEngineResult
  readonly plannerResult: QuestPlannerResult
  readonly aiCoach: AiCoachBrief
}

export interface StagedPipelineProposalItem {
  readonly proposal: QuestProposal
  readonly deduplicated: boolean
  readonly sourceRecommendationId: string
  readonly reasoningCode: string
  readonly explanation: string
}

export interface QuestIntelligenceStageResult
  extends QuestIntelligencePreviewResult {
  readonly stagedItems: readonly StagedPipelineProposalItem[]
  readonly quotaBlockedReason: string | null
  readonly vaultMeta: VaultMetadata
}

function assertSessionAndSignal(params: {
  vaultKey: CryptoKey | null | undefined
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}): void {
  if (params.abortSignal?.aborted) {
    throw new MutationConflictError(
      'Phiên làm việc đã bị hủy trước khi hoàn tất tác vụ Quest Intelligence.',
      'GENERATION_MISMATCH'
    )
  }
  assertValidUnlockedVaultKey(params.vaultKey)
  if (
    params.assertSessionActiveBeforeCommit &&
    !params.assertSessionActiveBeforeCommit()
  ) {
    throw new MutationConflictError(
      'Phiên Vault đã khóa hoặc thay đổi, đã chặn thao tác ghi để bảo vệ dữ liệu.',
      'GENERATION_MISMATCH'
    )
  }
}

async function assertGenerationStillCurrent(
  repository: VaultRepository,
  expectedGeneration: number | undefined
): Promise<VaultMetadata | null> {
  const meta = await repository.getVaultMetadata()
  if (expectedGeneration !== undefined) {
    if (!meta || meta.activeGeneration !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
        'GENERATION_MISMATCH'
      )
    }
  }
  return meta
}

async function evaluateFullPipelineInternal(
  params: QuestIntelligencePipelineParams
): Promise<QuestIntelligencePreviewResult> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)

  const permittedScopes = resolveEffectivePermittedAiScopes({
    allowedScopes: params.allowedScopes,
    permissionPolicy: params.permissionPolicy,
  })
  const scopeSet = new Set<AiPermissionScope>(permittedScopes)

  const [questCtx, goalsRes, notesRes, habitsRes] = await Promise.all([
    loadPermittedQuestVaultContext({
      vaultKey: params.vaultKey,
      repository: params.repository,
      expectedGeneration,
      allowedScopes: permittedScopes,
    }),
    scopeSet.has('goals')
      ? listGoalsWithEnvelopeMeta({
          vaultKey: params.vaultKey,
          repository: params.repository,
        })
      : Promise.resolve({ goals: [], envelopeUpdatedAtById: {} }),
    scopeSet.has('study_notes')
      ? listStudyNotesWithEnvelopeMeta({
          vaultKey: params.vaultKey,
          repository: params.repository,
        })
      : Promise.resolve({ notes: [], envelopeUpdatedAtById: {} }),
    scopeSet.has('habits')
      ? listHabitsWithEnvelopeMeta({
          vaultKey: params.vaultKey,
          repository: params.repository,
        })
      : Promise.resolve({ habits: [], envelopeUpdatedAtById: {} }),
  ])

  await assertGenerationStillCurrent(params.repository, expectedGeneration)

  const progressReport = evaluateProgressIntelligence({
    quests: questCtx.quests,
    proposals: questCtx.proposals,
    xpEntries: questCtx.xpEntries,
    rpgProfile: questCtx.rpgProfile,
    openTasks: questCtx.tasks,
    userChosenDifficultyByCategory: params.userChosenDifficultyByCategory,
    baselineDifficultyByCategory: params.baselineDifficultyByCategory,
    lastAdjustmentAtIsoByCategory: params.lastAdjustmentAtIsoByCategory,
    adaptivePolicy: params.adaptivePolicy,
    windowDays: params.windowDays,
    nowIso: params.nowIso,
  })

  const rawRecommendationsResult = evaluateRecommendations({
    progressReport,
    quests: questCtx.quests,
    proposals: questCtx.proposals,
    goals: goalsRes.goals,
    studyNotes: notesRes.notes,
    habits: habitsRes.habits,
    tasks: questCtx.tasks,
    nowIso: params.nowIso ?? progressReport.generatedAt,
  })

  const isRecommendationCategoryAllowed = (category: QuestCategory): boolean => {
    if (scopeSet.size === 0) return false
    if (category === 'study') return scopeSet.has('study_notes')
    if (category === 'tft') return scopeSet.has('tft')
    return scopeSet.has('goals') || scopeSet.has('habits') || scopeSet.has('tasks') || scopeSet.has('progress')
  }

  const filteredRecommendations = rawRecommendationsResult.recommendations.filter((rec) =>
    isRecommendationCategoryAllowed(rec.category)
  )
  const recommendationsResult: RecommendationEngineResult = {
    ...rawRecommendationsResult,
    status: filteredRecommendations.length > 0 ? 'ready' : 'no_grounded_evidence',
    recommendations: filteredRecommendations,
  }

  const hasExplicitOrPersistedPolicy =
    params.allowedScopes !== undefined ||
    params.permissionPolicy !== undefined ||
    (typeof window !== 'undefined' &&
      Boolean(window.localStorage) &&
      window.localStorage.getItem(AI_CONTROL_STORAGE_KEY) !== null)
  const calendarPermitted = hasExplicitOrPersistedPolicy
    ? scopeSet.has('calendar')
    : params.calendarContext?.permissionGranted === true ||
      typeof params.calendarAvailabilityMinutes === 'number'

  const sanitizedCalendarContext: PlannerCalendarContext | null = calendarPermitted
    ? (params.calendarContext ?? null)
    : {
        permissionGranted: false,
        status: 'unknown',
        freeMinutes: null,
      }
  const sanitizedCalendarMinutes = calendarPermitted ? params.calendarAvailabilityMinutes : null

  const plannerResult = planDeterministicQuestProposals({
    progressReport,
    recommendationsResult,
    quests: questCtx.quests,
    proposals: questCtx.proposals,
    rpgProfile: questCtx.rpgProfile,
    vaultGeneration: questCtx.activeGeneration ?? 1,
    calendarAvailabilityMinutes: sanitizedCalendarMinutes,
    calendarContext: sanitizedCalendarContext,
    maxProposalsToPlan: params.maxProposalsToPlan ?? 1,
    maxPendingBacklog: params.maxPendingBacklog,
    maxPerDay: params.maxPerDay,
    nowIso: params.nowIso ?? progressReport.generatedAt,
  })

  const aiCoach = evaluateAiCoachSummary({
    progressReport,
    recommendationsResult,
    plannerResult,
    rpgProfile: questCtx.rpgProfile,
  })

  return {
    activeGeneration: questCtx.activeGeneration,
    progressReport,
    recommendationsResult,
    plannerResult,
    aiCoach,
  }
}

/**
 * Strictly read-only preview of Progress Intelligence, Recommendations, and Planned Proposals.
 * Safe to invoke whenever loading UI; performs ZERO IndexedDB writes.
 */
export async function previewQuestIntelligencePipeline(
  params: QuestIntelligencePipelineParams
): Promise<QuestIntelligencePreviewResult> {
  return evaluateFullPipelineInternal(params)
}

/**
 * Runs the full Quest Intelligence pipeline and stages resulting proposals as `pending_approval`
 * via the existing AI-4.2 `stageQuestProposal()` idempotent service.
 */
export async function runAndStageQuestIntelligencePipeline(
  params: Omit<QuestIntelligencePipelineParams, 'expectedGeneration'> & {
    readonly expectedGeneration: number
    readonly abortSignal?: AbortSignal
    readonly assertSessionActiveBeforeCommit?: () => boolean
  }
): Promise<QuestIntelligenceStageResult> {
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  if (expectedGeneration === undefined) {
    throw new Error(
      'expectedGeneration là bắt buộc để chạy pipeline Quest Intelligence có ghi đề xuất.'
    )
  }

  assertSessionAndSignal({
    vaultKey: params.vaultKey,
    abortSignal: params.abortSignal,
    assertSessionActiveBeforeCommit: params.assertSessionActiveBeforeCommit,
  })

  const preview = await evaluateFullPipelineInternal({
    ...params,
    expectedGeneration,
  })

  const metaBeforeStage = await assertGenerationStillCurrent(
    params.repository,
    expectedGeneration
  )
  if (!metaBeforeStage) {
    throw new MutationConflictError('Không tìm thấy VaultMetadata hợp lệ.')
  }

  if (preview.plannerResult.plannedProposals.length === 0) {
    return {
      ...preview,
      stagedItems: [],
      quotaBlockedReason: null,
      vaultMeta: metaBeforeStage,
    }
  }

  const stagedItems: StagedPipelineProposalItem[] = []
  let latestMeta = metaBeforeStage
  let quotaBlockedReason: string | null = null

  for (const planned of preview.plannerResult.plannedProposals) {
    assertSessionAndSignal({
      vaultKey: params.vaultKey,
      abortSignal: params.abortSignal,
      assertSessionActiveBeforeCommit: params.assertSessionActiveBeforeCommit,
    })

    const rawProposal = {
      proposalId: planned.proposal.proposalId,
      guardLevel: planned.proposal.guardLevel,
      title: planned.proposal.title,
      description: planned.proposal.description,
      category: planned.proposal.category,
      difficulty: planned.proposal.difficulty,
      estMinutes: planned.proposal.estMinutes,
      ...(planned.proposal.suggestedDeadline
        ? { suggestedDeadline: planned.proposal.suggestedDeadline }
        : {}),
      ...(planned.proposal.suggestedTimeWindow
        ? { suggestedTimeWindow: planned.proposal.suggestedTimeWindow }
        : {}),
      ...(planned.proposal.relatedGoalId
        ? { relatedGoalId: planned.proposal.relatedGoalId }
        : {}),
      ...(planned.proposal.relatedTaskId
        ? { relatedTaskId: planned.proposal.relatedTaskId }
        : {}),
      acceptanceCriteria: planned.proposal.acceptanceCriteria.map((c) => c.text),
      reason: planned.proposal.reason,
      source: planned.proposal.source,
      inputVersion: {
        projectionRevision: planned.proposal.inputVersion.projectionRevision,
        vaultGeneration: planned.proposal.inputVersion.vaultGeneration,
        inputHash: planned.proposal.inputVersion.inputHash,
      },
      createdAt: planned.proposal.createdAt,
      ...(planned.proposal.expiresAt
        ? { expiresAt: planned.proposal.expiresAt }
        : {}),
    }

    try {
      const staged = await stageQuestProposal({
        vaultKey: params.vaultKey,
        repository: params.repository,
        rawProposal,
        expectedGeneration,
        nowIso: params.nowIso ?? preview.plannerResult.generatedAt,
        maxPendingBacklog: params.maxPendingBacklog,
        maxPerDay: params.maxPerDay,
      })
      latestMeta = staged.vaultMeta
      stagedItems.push({
        proposal: staged.proposal,
        deduplicated: staged.deduplicated,
        sourceRecommendationId: planned.sourceRecommendationId,
        reasoningCode: planned.reasoningCode,
        explanation: planned.explanation,
      })
    } catch (err) {
      if (err instanceof QuestQuotaExceededError) {
        quotaBlockedReason = err.code
        break
      }
      throw err
    }
  }

  return {
    ...preview,
    stagedItems,
    quotaBlockedReason,
    vaultMeta: latestMeta,
  }
}

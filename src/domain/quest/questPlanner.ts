import { computeNormalizedTitleHash, sha256HexSync } from './hashUtil'
import type { ProgressIntelligenceReport } from './progressIntelligence'
import type {
  QuestCategory,
  QuestDifficulty,
  QuestLifecycleStatus,
  QuestProposal,
  RPGProfile,
  PersistedRPGProfile,
} from './questTypes'
import { buildValidatedQuestProposal } from './questValidation'
import {
  isRecommendationExpired,
  type QuestRecommendation,
  type RecommendationEngineResult,
} from './recommendationEngine'

const DAY_MS = 24 * 60 * 60 * 1000
const REJECTION_COOLDOWN_DAYS = 7
const DEFAULT_MAX_PENDING_BACKLOG = 3
const DEFAULT_MAX_PROPOSALS_PER_DAY = 3
const ACTIVE_STAGED_STATUSES = new Set<string>([
  'generated',
  'pending_approval',
  'edited',
  'deferred',
])

export type QuestPlannerStatus =
  | 'planned'
  | 'skipped_no_actionable_evidence'
  | 'skipped_backlog_full'
  | 'skipped_daily_quota_reached'
  | 'skipped_insufficient_calendar_window'
  | 'blocked_overloaded'

export type CalendarAvailabilityClassification =
  | 'available'
  | 'unavailable'
  | 'unknown'

export type CalendarDataQualityReason =
  | 'valid'
  | 'missing'
  | 'permission_denied'
  | 'stale'
  | 'empty_or_unverified'
  | 'insufficient_window'
  | 'conflicting_or_invalid'

export interface PlannerCalendarContext {
  readonly permissionGranted?: boolean
  readonly status?: CalendarAvailabilityClassification
  readonly freeMinutes?: number | null
  readonly capturedAtIso?: string | null
  readonly calendarEventsCount?: number | null
}

export interface PlannedProposalCandidate {
  readonly proposal: QuestProposal
  readonly sourceRecommendationId: string
  readonly reasoningCode: string
  readonly explanation: string
  readonly calendarAvailabilityStatus: 'verified' | 'unspecified'
  readonly availabilityClassification: CalendarAvailabilityClassification
  readonly durationSemantics:
    | 'verified_calendar_fit'
    | 'effort_scope_only_availability_unspecified'
}

export interface QuestPlannerInput {
  readonly progressReport: ProgressIntelligenceReport
  readonly recommendationsResult: RecommendationEngineResult
  readonly quests?: readonly unknown[]
  readonly proposals?: readonly unknown[]
  readonly rpgProfile?: PersistedRPGProfile | RPGProfile | null
  readonly vaultGeneration?: number
  readonly projectionRevision?: number
  /**
   * Optional legacy scalar for verified free minutes.
   * When omitted or null, availability remains strictly `'unknown'` and
   * the planner NEVER invents a synthetic 30/60/90-minute calendar cap.
   */
  readonly calendarAvailabilityMinutes?: number | null
  /**
   * Optional structured Calendar state supporting permission checks, staleness,
   * unavailable (0/small slot) vs unknown (ungranted/empty/stale).
   */
  readonly calendarContext?: PlannerCalendarContext | null
  readonly maxProposalsToPlan?: number
  readonly maxPendingBacklog?: number
  readonly maxPerDay?: number
  readonly nowIso?: string
}

export interface QuestPlannerResult {
  readonly status: QuestPlannerStatus
  readonly generatedAt: string
  readonly plannedProposals: readonly PlannedProposalCandidate[]
  readonly diagnostics: {
    readonly totalRecommendationsConsidered: number
    readonly skippedExpiredRecommendationsCount: number
    readonly skippedDuplicateCandidatesCount: number
    readonly skippedRejectedCooldownCount: number
    readonly skippedInvalidCandidatesCount: number
    readonly remainingPendingSlots: number
    readonly remainingDailySlots: number
    readonly activeQuestCount: number
    readonly calendarAvailabilityStatus: 'verified' | 'unspecified'
    readonly availabilityClassification: CalendarAvailabilityClassification
    readonly calendarDataReason: CalendarDataQualityReason
    readonly verifiedCalendarFreeMinutes: number | null
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFiniteMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function agentKeyForCategory(category: QuestCategory) {
  if (category === 'study') return 'study_agent' as const
  if (category === 'tft') return 'tft_agent' as const
  return 'life_agent' as const
}

function normalizeCandidateText(
  text: string,
  minLen: number,
  maxLen: number,
  fallbackText: string
): string {
  const clean = text.trim()
  if (clean.length < minLen) {
    return fallbackText.slice(0, maxLen)
  }
  if (clean.length > maxLen) {
    return `${clean.slice(0, maxLen - 3).trimEnd()}...`
  }
  return clean
}

const STALE_CALENDAR_MAX_AGE_MS = 6 * 60 * 60 * 1000

interface ClassifiedCalendarAvailability {
  readonly classification: CalendarAvailabilityClassification
  readonly reason: CalendarDataQualityReason
  readonly verifiedFreeMinutes: number | null
}

function classifyCalendarAvailability(params: {
  calendarContext?: PlannerCalendarContext | null
  calendarAvailabilityMinutes?: number | null
  nowMs: number
}): ClassifiedCalendarAvailability {
  const ctx = params.calendarContext
  const scalar = params.calendarAvailabilityMinutes

  if (ctx) {
    if (ctx.permissionGranted === false) {
      return { classification: 'unknown', reason: 'permission_denied', verifiedFreeMinutes: null }
    }
    if (ctx.capturedAtIso !== undefined && ctx.capturedAtIso !== null) {
      const capMs = parseFiniteMs(ctx.capturedAtIso)
      if (capMs === null || params.nowMs - capMs > STALE_CALENDAR_MAX_AGE_MS) {
        return { classification: 'unknown', reason: 'stale', verifiedFreeMinutes: null }
      }
    }
    if (ctx.status === 'unknown') {
      return { classification: 'unknown', reason: 'missing', verifiedFreeMinutes: null }
    }
    if (ctx.status === 'unavailable') {
      return {
        classification: 'unavailable',
        reason: 'insufficient_window',
        verifiedFreeMinutes:
          typeof ctx.freeMinutes === 'number' && Number.isFinite(ctx.freeMinutes) && ctx.freeMinutes >= 0
            ? Math.floor(ctx.freeMinutes)
            : 0,
      }
    }
    if (
      ctx.calendarEventsCount === 0 &&
      (ctx.freeMinutes === undefined || ctx.freeMinutes === null)
    ) {
      return { classification: 'unknown', reason: 'empty_or_unverified', verifiedFreeMinutes: null }
    }

    const candidateMinutes = ctx.freeMinutes ?? scalar
    if (candidateMinutes === undefined || candidateMinutes === null) {
      return { classification: 'unknown', reason: 'missing', verifiedFreeMinutes: null }
    }
    if (typeof candidateMinutes !== 'number' || !Number.isFinite(candidateMinutes) || candidateMinutes < 0) {
      return { classification: 'unknown', reason: 'conflicting_or_invalid', verifiedFreeMinutes: null }
    }
    if (candidateMinutes < 10) {
      return {
        classification: 'unavailable',
        reason: 'insufficient_window',
        verifiedFreeMinutes: Math.floor(candidateMinutes),
      }
    }
    // Contradiction check: if scalar says something different from explicit ctx.freeMinutes, fail closed to min
    const resolvedMinutes =
      typeof scalar === 'number' && Number.isFinite(scalar) && scalar >= 0
        ? Math.min(Math.floor(candidateMinutes), Math.floor(scalar))
        : Math.floor(candidateMinutes)
    if (resolvedMinutes < 10) {
      return {
        classification: 'unavailable',
        reason: 'insufficient_window',
        verifiedFreeMinutes: resolvedMinutes,
      }
    }
    return {
      classification: 'available',
      reason: 'valid',
      verifiedFreeMinutes: Math.min(240, resolvedMinutes),
    }
  }

  if (scalar === undefined || scalar === null) {
    return { classification: 'unknown', reason: 'missing', verifiedFreeMinutes: null }
  }
  if (typeof scalar !== 'number' || !Number.isFinite(scalar) || scalar < 0) {
    return { classification: 'unknown', reason: 'conflicting_or_invalid', verifiedFreeMinutes: null }
  }
  if (scalar < 10) {
    return {
      classification: 'unavailable',
      reason: 'insufficient_window',
      verifiedFreeMinutes: Math.floor(scalar),
    }
  }
  return {
    classification: 'available',
    reason: 'valid',
    verifiedFreeMinutes: Math.min(240, Math.floor(scalar)),
  }
}

function resolveQuestEffortDuration(params: {
  suggestedEstMinutes: number
  adaptiveMaxMinutes: number
  classifiedCalendar: ClassifiedCalendarAvailability
  isOverloaded: boolean
}): {
  minutes: number
  calendarAvailabilityStatus: 'verified' | 'unspecified'
  availabilityClassification: CalendarAvailabilityClassification
  verifiedCalendarFreeMinutes: number | null
  blockedByShortCalendar: boolean
} {
  if (params.classifiedCalendar.classification === 'unavailable') {
    return {
      minutes: 0,
      calendarAvailabilityStatus: 'verified',
      availabilityClassification: 'unavailable',
      verifiedCalendarFreeMinutes: params.classifiedCalendar.verifiedFreeMinutes,
      blockedByShortCalendar: true,
    }
  }

  const verifiedMinutes = params.classifiedCalendar.verifiedFreeMinutes

  // Sanitize anomalous recommendation effort estimates defensively within valid AI-4.1 bounds [10..240]
  const safeSuggested =
    Number.isFinite(params.suggestedEstMinutes) && params.suggestedEstMinutes > 0
      ? Math.min(240, Math.round(params.suggestedEstMinutes))
      : 20

  // Do NOT fabricate a 30/60/90-minute calendar free-time limit when availability is unknown.
  const effortBounds = [Math.max(15, Math.min(240, params.adaptiveMaxMinutes))]
  if (params.isOverloaded) {
    effortBounds.push(20)
  }
  if (verifiedMinutes !== null) {
    effortBounds.push(Math.min(240, verifiedMinutes))
  }
  const effectiveCap = Math.max(10, Math.min(...effortBounds))

  const clamped = Math.max(10, Math.min(effectiveCap, safeSuggested))

  return {
    minutes: clamped,
    calendarAvailabilityStatus: verifiedMinutes !== null ? 'verified' : 'unspecified',
    availabilityClassification: params.classifiedCalendar.classification,
    verifiedCalendarFreeMinutes: verifiedMinutes,
    blockedByShortCalendar: false,
  }
}

export function planDeterministicQuestProposals(
  input: QuestPlannerInput
): QuestPlannerResult {
  const nowIso = input.nowIso ?? input.progressReport.generatedAt
  const nowMs = parseFiniteMs(nowIso) ?? Date.now()
  const generatedAt = new Date(nowMs).toISOString()
  const dateKey = generatedAt.slice(0, 10)

  const vaultGeneration =
    typeof input.vaultGeneration === 'number' &&
    Number.isSafeInteger(input.vaultGeneration) &&
    input.vaultGeneration >= 1
      ? input.vaultGeneration
      : 1
  const projectionRevision =
    typeof input.projectionRevision === 'number' &&
    Number.isSafeInteger(input.projectionRevision) &&
    input.projectionRevision >= 0
      ? input.projectionRevision
      : 1

  const maxPending = Math.max(
    1,
    Math.min(5, input.maxPendingBacklog ?? DEFAULT_MAX_PENDING_BACKLOG)
  )
  const maxDaily = Math.max(
    1,
    Math.min(5, input.maxPerDay ?? DEFAULT_MAX_PROPOSALS_PER_DAY)
  )
  const maxToPlan = Math.max(
    1,
    Math.min(3, input.maxProposalsToPlan ?? 1)
  )

  const rawQuests = Array.isArray(input.quests) ? input.quests : []
  const rawProposals = Array.isArray(input.proposals) ? input.proposals : []

  // Extract active quests & staged proposals for deduplication and quota enforcement
  const activeTitleHashes = new Set<string>()
  const activeGoalIds = new Set<string>()
  let activeQuestCount = 0

  for (const q of rawQuests) {
    if (!isPlainObject(q)) continue
    if (q.status === 'accepted' || q.status === 'in_progress') {
      activeQuestCount += 1
      if (typeof q.normalizedTitleHash === 'string') {
        activeTitleHashes.add(q.normalizedTitleHash)
      } else if (typeof q.title === 'string' && q.title.trim()) {
        activeTitleHashes.add(computeNormalizedTitleHash(q.title))
      }
      if (typeof q.relatedGoalId === 'string' && q.relatedGoalId.trim()) {
        activeGoalIds.add(q.relatedGoalId.trim())
      }
    }
  }

  let activeStagedCount = 0
  let createdTodayCount = 0
  const recentRejectedHashes = new Set<string>()
  const recentPriorityShiftedCategories = new Set<QuestCategory>()

  for (const p of rawProposals) {
    if (!isPlainObject(p)) continue
    const status = p.status as QuestLifecycleStatus
    if (ACTIVE_STAGED_STATUSES.has(status)) {
      activeStagedCount += 1
      if (typeof p.title === 'string' && p.title.trim()) {
        activeTitleHashes.add(computeNormalizedTitleHash(p.title))
      }
      if (typeof p.relatedGoalId === 'string' && p.relatedGoalId.trim()) {
        activeGoalIds.add(p.relatedGoalId.trim())
      }
    }
    if (typeof p.createdAt === 'string' && p.createdAt.slice(0, 10) === dateKey) {
      createdTodayCount += 1
    }
    if (status === 'rejected') {
      const updatedMs = parseFiniteMs(p.updatedAt ?? p.createdAt)
      const isWithinCooldown =
        updatedMs === null || nowMs - updatedMs <= REJECTION_COOLDOWN_DAYS * DAY_MS
      if (isWithinCooldown && typeof p.title === 'string' && p.title.trim()) {
        recentRejectedHashes.add(computeNormalizedTitleHash(p.title))
      }
      const transitions = Array.isArray(p.transitionHistory) ? p.transitionHistory : []
      const lastRejectReason = [...transitions]
        .reverse()
        .find((t) => isPlainObject(t) && t.to === 'rejected')?.reasonCode
      if (
        lastRejectReason === 'priority_changed' &&
        updatedMs !== null &&
        nowMs - updatedMs <= DAY_MS &&
        typeof p.category === 'string'
      ) {
        recentPriorityShiftedCategories.add(p.category as QuestCategory)
      }
    }
  }

  const remainingPendingSlots = Math.max(0, maxPending - activeStagedCount)
  const remainingDailySlots = Math.max(0, maxDaily - createdTodayCount)

  let skippedExpiredRecommendationsCount = 0
  let skippedDuplicateCandidatesCount = 0
  let skippedRejectedCooldownCount = 0
  let skippedInvalidCandidatesCount = 0

  const classifiedCalendar = classifyCalendarAvailability({
    calendarContext: input.calendarContext,
    calendarAvailabilityMinutes: input.calendarAvailabilityMinutes,
    nowMs,
  })
  const calendarAvailabilityStatus: 'verified' | 'unspecified' =
    classifiedCalendar.verifiedFreeMinutes !== null ? 'verified' : 'unspecified'
  const verifiedCalendarFreeMinutes = classifiedCalendar.verifiedFreeMinutes

  const makeEarlyResult = (status: QuestPlannerStatus): QuestPlannerResult => ({
    status,
    generatedAt,
    plannedProposals: [],
    diagnostics: {
      totalRecommendationsConsidered: input.recommendationsResult.recommendations.length,
      skippedExpiredRecommendationsCount,
      skippedDuplicateCandidatesCount,
      skippedRejectedCooldownCount,
      skippedInvalidCandidatesCount,
      remainingPendingSlots,
      remainingDailySlots,
      activeQuestCount,
      calendarAvailabilityStatus,
      availabilityClassification: classifiedCalendar.classification,
      calendarDataReason: classifiedCalendar.reason,
      verifiedCalendarFreeMinutes,
    },
  })

  if (remainingPendingSlots <= 0) {
    return makeEarlyResult('skipped_backlog_full')
  }
  if (remainingDailySlots <= 0) {
    return makeEarlyResult('skipped_daily_quota_reached')
  }
  if (activeQuestCount >= 4) {
    return makeEarlyResult('blocked_overloaded')
  }
  if (classifiedCalendar.classification === 'unavailable') {
    return makeEarlyResult('skipped_insufficient_calendar_window')
  }

  // Filter expired recommendations & sort deterministically by priority + evidence need
  const validRecs: QuestRecommendation[] = []
  for (const rec of input.recommendationsResult.recommendations) {
    if (isRecommendationExpired(rec, generatedAt)) {
      skippedExpiredRecommendationsCount += 1
      continue
    }
    validRecs.push(rec)
  }

  const priorityRank: Record<QuestRecommendation['priority'], number> = {
    high: 0,
    medium: 1,
    low: 2,
  }
  const orderedRecs = [...validRecs].sort((a, b) => {
    const pDiff = priorityRank[a.priority] - priorityRank[b.priority]
    if (pDiff !== 0) return pDiff
    const aDone = input.progressReport.byCategory[a.category].completedCountInWindow
    const bDone = input.progressReport.byCategory[b.category].completedCountInWindow
    if (aDone !== bDone) return aDone - bDone
    return a.recommendationId.localeCompare(b.recommendationId)
  })

  const slotLimit = Math.min(maxToPlan, remainingPendingSlots, remainingDailySlots)
  const plannedProposals: PlannedProposalCandidate[] = []

  for (const rec of orderedRecs) {
    if (plannedProposals.length >= slotLimit) break

    const adaptive = input.progressReport.byCategory[rec.category].adaptiveRecommendation
    const isOverloaded = adaptive.workloadState === 'overloaded'
    const skillLevel =
      input.rpgProfile?.skills?.[rec.category]?.level ?? 1

    // Choose adaptive difficulty, clamping on overload
    const chosenDifficulty: QuestDifficulty = isOverloaded
      ? 'easy'
      : adaptive.recommendedDifficulty

    const duration = resolveQuestEffortDuration({
      suggestedEstMinutes: rec.suggestedAction.suggestedEstMinutes,
      adaptiveMaxMinutes: adaptive.recommendedMaxMinutes,
      classifiedCalendar,
      isOverloaded,
    })

    if (duration.blockedByShortCalendar) continue

    const cleanTitle = normalizeCandidateText(
      rec.suggestedAction.title,
      10,
      120,
      `Thực hành ${rec.category} trong ${duration.minutes} phút`
    )
    const titleHash = computeNormalizedTitleHash(cleanTitle)

    // Avoid duplicating active Quests, staged Proposals, or matching active goal focus
    if (
      activeTitleHashes.has(titleHash) ||
      (rec.suggestedAction.groundedGoalId &&
        activeGoalIds.has(rec.suggestedAction.groundedGoalId))
    ) {
      skippedDuplicateCandidatesCount += 1
      continue
    }

    // Avoid re-proposing recently rejected titles or immediately after user shifted priority
    if (
      recentRejectedHashes.has(titleHash) ||
      recentPriorityShiftedCategories.has(rec.category)
    ) {
      skippedRejectedCooldownCount += 1
      continue
    }

    const cleanDescription = normalizeCandidateText(
      rec.suggestedAction.description,
      12,
      400,
      'Thực hiện một phiên tập trung vừa sức theo đúng tiêu chí đã xác định.'
    )

    const cleanCriteria = rec.suggestedAction.acceptanceCriteriaHints
      .map((c, idx) =>
        normalizeCandidateText(
          c,
          8,
          160,
          `Hoàn thành tiêu chí số ${idx + 1} có thể tự kiểm chứng`
        )
      )
      .slice(0, 3)
    if (cleanCriteria.length === 0) {
      cleanCriteria.push('Hoàn thành đầy đủ phiên thực hành và ghi chép kết quả ngắn')
    }

    const availabilityNote =
      duration.calendarAvailabilityStatus === 'unspecified'
        ? `Chưa rõ lịch rảnh (availability: unspecified); effort nội bộ ${duration.minutes}p.`
        : `Phù hợp khoảng rảnh ${duration.verifiedCalendarFreeMinutes}p.`

    const reasonText = normalizeCandidateText(
      `${rec.expectedBenefit} Độ khó "${chosenDifficulty}" (Lv.${skillLevel}). ${availabilityNote}`,
      12,
      300,
      'Đề xuất dựa trên dữ liệu tiến độ gần đây.'
    )

    const proposalId = `prop_det_${sha256HexSync(
      `mylife:planner:prop:v1:${dateKey}:${rec.category}:${rec.recommendationId}`
    ).slice(0, 28)}`
    const idempotencyKey = `idem_det_${sha256HexSync(
      `mylife:planner:idem:v1:${dateKey}:${rec.category}:${rec.recommendationId}:${chosenDifficulty}:${duration.minutes}`
    ).slice(0, 28)}`
    const inputHash = sha256HexSync(
      JSON.stringify({
        dateKey,
        recId: rec.recommendationId,
        cat: rec.category,
        diff: chosenDifficulty,
        est: duration.minutes,
        vaultGeneration,
      })
    )

    const rawCandidate = {
      proposalId,
      guardLevel: 'L2' as const,
      title: cleanTitle,
      description: cleanDescription,
      category: rec.category,
      difficulty: chosenDifficulty,
      estMinutes: duration.minutes,
      ...(rec.suggestedAction.groundedGoalId
        ? { relatedGoalId: rec.suggestedAction.groundedGoalId }
        : {}),
      ...(rec.suggestedAction.groundedTaskId
        ? { relatedTaskId: rec.suggestedAction.groundedTaskId }
        : {}),
      acceptanceCriteria: cleanCriteria,
      reason: reasonText,
      source: {
        agentKey: agentKeyForCategory(rec.category),
        origin: 'deterministic_rule' as const,
        idempotencyKey,
      },
      inputVersion: {
        projectionRevision,
        vaultGeneration,
        inputHash,
      },
      createdAt: generatedAt,
      expiresAt: new Date(nowMs + 7 * DAY_MS).toISOString(),
    }

    try {
      const validatedProposal = buildValidatedQuestProposal(rawCandidate, {
        referenceNowIso: generatedAt,
      })
      activeTitleHashes.add(titleHash)
      if (rec.suggestedAction.groundedGoalId) {
        activeGoalIds.add(rec.suggestedAction.groundedGoalId)
      }
      plannedProposals.push({
        proposal: validatedProposal,
        sourceRecommendationId: rec.recommendationId,
        reasoningCode: rec.reasoningCode,
        explanation: reasonText,
        calendarAvailabilityStatus: duration.calendarAvailabilityStatus,
        availabilityClassification: duration.availabilityClassification,
        durationSemantics:
          duration.calendarAvailabilityStatus === 'verified'
            ? 'verified_calendar_fit'
            : 'effort_scope_only_availability_unspecified',
      })
    } catch {
      skippedInvalidCandidatesCount += 1
    }
  }

  return {
    status:
      plannedProposals.length > 0
        ? 'planned'
        : 'skipped_no_actionable_evidence',
    generatedAt,
    plannedProposals,
    diagnostics: {
      totalRecommendationsConsidered: input.recommendationsResult.recommendations.length,
      skippedExpiredRecommendationsCount,
      skippedDuplicateCandidatesCount,
      skippedRejectedCooldownCount,
      skippedInvalidCandidatesCount,
      remainingPendingSlots,
      remainingDailySlots,
      activeQuestCount,
      calendarAvailabilityStatus,
      availabilityClassification: classifiedCalendar.classification,
      calendarDataReason: classifiedCalendar.reason,
      verifiedCalendarFreeMinutes,
    },
  }
}

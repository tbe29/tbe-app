import type {
  QuestCategory,
  QuestDifficulty,
  QuestEffortFeedback,
  SkillProgress,
} from './questTypes'
import { assertNoForbiddenProposalContent } from './questValidation'

export const QUEST_DIFFICULTY_ORDER: readonly QuestDifficulty[] = [
  'easy',
  'normal',
  'hard',
  'epic',
] as const

export const QUEST_CATEGORIES_LIST: readonly QuestCategory[] = [
  'study',
  'tft',
  'life',
] as const

const VALID_CATEGORY_SET = new Set<string>(QUEST_CATEGORIES_LIST)
const VALID_DIFFICULTY_SET = new Set<string>(QUEST_DIFFICULTY_ORDER)
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

export type AdaptiveDirection =
  | 'increase'
  | 'maintain'
  | 'decrease'
  | 'insufficient_data'

export type AdaptiveDominantFactor =
  | 'insufficient_data'
  | 'balanced'
  | 'mastery'
  | 'skill_overload'
  | 'time_scarcity'
  | 'clarity_gap'
  | 'priority_shift'
  | 'relevance_mismatch'
  | 'workload_overload'
  | 'returning_from_break'

export type WorkloadAdjustment =
  | 'none'
  | 'reduce_duration_and_load'
  | 'split_step'

export interface AdaptiveDifficultyPolicy {
  readonly minSamples: number
  readonly emaAlpha: number
  readonly initialEma: number
  readonly lowerThreshold: number
  readonly upperThreshold: number
  readonly cooldownHours: number
  readonly breakDaysThreshold: number
  readonly windowDays: number
  readonly defaultMaxMinutes: number
}

export const DEFAULT_ADAPTIVE_DIFFICULTY_POLICY: AdaptiveDifficultyPolicy = {
  minSamples: 3,
  emaAlpha: 0.25,
  initialEma: 0.65,
  lowerThreshold: 0.42,
  upperThreshold: 0.82,
  cooldownHours: 72,
  breakDaysThreshold: 7,
  windowDays: 14,
  defaultMaxMinutes: 45,
}

export interface AdaptiveSignalCounts {
  readonly completedCount: number
  readonly tooEasyCount: number
  readonly aboutRightCount: number
  readonly tooHardOrCancelledCount: number
  readonly editedDownCount: number
  readonly timeScarcityCount: number
  readonly clarityCount: number
  readonly priorityOrRelevanceShiftCount: number
  readonly neutralRejectionCount: number
  readonly missingFeedbackCount: number
}

export interface AdaptiveDifficultyRecommendation {
  readonly category: QuestCategory
  readonly currentDifficulty: QuestDifficulty
  readonly recommendedDifficulty: QuestDifficulty
  readonly direction: AdaptiveDirection
  readonly confidence: number
  readonly evidenceSampleSize: number
  readonly totalCategoryEvents: number
  readonly relevantSamplesSinceLastChange: number
  readonly emaScore: number
  readonly dominantFactor: AdaptiveDominantFactor
  readonly workloadState: 'normal' | 'overloaded'
  readonly workloadAdjustment: WorkloadAdjustment
  readonly recommendedMaxMinutes: number
  readonly clarityHint?: 'require_concrete_criteria'
  readonly returningFromBreak: boolean
  readonly reEntrySessionsSuggested: number
  readonly cooldownActive: boolean
  readonly cooldownUntilIso: string | null
  readonly lastAdjustmentAtIso: string | null
  readonly lastRelevantEventAtIso: string | null
  readonly ignoredMalformedCount: number
  readonly deduplicatedEventCount: number
  readonly signalCounts: AdaptiveSignalCounts
  readonly explanation: string
  readonly policy: AdaptiveDifficultyPolicy
}

export interface AdaptiveDifficultyInput {
  readonly category: QuestCategory
  readonly quests?: readonly unknown[]
  readonly proposals?: readonly unknown[]
  /**
   * Optional per-category SkillProgress context only.
   * Overall RPG profile level is intentionally excluded and never drives Quest difficulty.
   */
  readonly skillProgress?: SkillProgress | null
  readonly openTasks?: readonly unknown[]
  readonly userChosenDifficulty?: QuestDifficulty
  readonly baselineDifficulty?: QuestDifficulty
  readonly lastAdjustmentAtIso?: string | null
  readonly nowIso?: string
  readonly policy?: Partial<AdaptiveDifficultyPolicy>
}

interface InternalTimelineEvent {
  readonly dedupKey: string
  readonly ts: number
  readonly tsIso: string
  readonly kind:
    | 'completed'
    | 'cancelled_overload'
    | 'too_hard_signal'
    | 'time_scarcity'
    | 'clarity_gap'
    | 'priority_shift'
    | 'relevance_mismatch'
    | 'neutral_reject'
    | 'defer_other'
  readonly difficulty?: QuestDifficulty
  readonly estMinutes: number
  readonly score: number | null
  readonly countsAsRelevantSkillSample: boolean
  readonly isUserInteraction: boolean
  readonly isExecutionInteraction: boolean
  readonly tooHardSignal: boolean
  readonly tooEasySignal: boolean
  readonly aboutRightSignal: boolean
  readonly editedDownSignal: boolean
  readonly missingOptionalFeedback: boolean
  readonly inferredTimeScarcity: boolean
  readonly sourceOrder: number
}

interface SanitizedTaskSummary {
  readonly completed: boolean
  readonly dueDate?: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFiniteTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

export function getDifficultyIndex(difficulty: QuestDifficulty): number {
  return QUEST_DIFFICULTY_ORDER.indexOf(difficulty)
}

export function stepQuestDifficulty(
  current: QuestDifficulty,
  delta: -1 | 0 | 1
): QuestDifficulty {
  const idx = getDifficultyIndex(current)
  const nextIdx = clamp(idx + delta, 0, QUEST_DIFFICULTY_ORDER.length - 1)
  return QUEST_DIFFICULTY_ORDER[nextIdx]
}

export function resolveAdaptivePolicy(
  overrides?: Partial<AdaptiveDifficultyPolicy>
): AdaptiveDifficultyPolicy {
  const merged = {
    ...DEFAULT_ADAPTIVE_DIFFICULTY_POLICY,
    ...overrides,
  }
  if (!Number.isSafeInteger(merged.minSamples) || merged.minSamples < 1) {
    throw new Error('Adaptive policy minSamples phải là số nguyên >= 1.')
  }
  if (!Number.isFinite(merged.emaAlpha) || merged.emaAlpha <= 0 || merged.emaAlpha > 1) {
    throw new Error('Adaptive policy emaAlpha phải nằm trong (0, 1].')
  }
  if (!Number.isFinite(merged.initialEma) || merged.initialEma < 0 || merged.initialEma > 1) {
    throw new Error('Adaptive policy initialEma phải nằm trong [0, 1].')
  }
  if (
    !Number.isFinite(merged.lowerThreshold) ||
    !Number.isFinite(merged.upperThreshold) ||
    merged.lowerThreshold < 0 ||
    merged.upperThreshold > 1 ||
    merged.lowerThreshold >= merged.upperThreshold
  ) {
    throw new Error('Adaptive policy hysteresis thresholds không hợp lệ.')
  }
  if (!Number.isFinite(merged.cooldownHours) || merged.cooldownHours < 0) {
    throw new Error('Adaptive policy cooldownHours phải >= 0.')
  }
  if (!Number.isFinite(merged.breakDaysThreshold) || merged.breakDaysThreshold < 1) {
    throw new Error('Adaptive policy breakDaysThreshold phải >= 1.')
  }
  if (!Number.isFinite(merged.windowDays) || merged.windowDays < 1) {
    throw new Error('Adaptive policy windowDays phải >= 1.')
  }
  if (!Number.isFinite(merged.defaultMaxMinutes) || merged.defaultMaxMinutes < 10) {
    throw new Error('Adaptive policy defaultMaxMinutes phải >= 10.')
  }
  return merged
}

export function computeNextEma(
  prevEma: number,
  observedScore: number,
  alpha: number = DEFAULT_ADAPTIVE_DIFFICULTY_POLICY.emaAlpha
): number {
  const safePrev = clamp(prevEma, 0, 1)
  const safeScore = clamp(observedScore, 0, 1)
  return clamp(alpha * safeScore + (1 - alpha) * safePrev, 0, 1)
}

export function classifyHysteresisZone(
  emaScore: number,
  policy: AdaptiveDifficultyPolicy = DEFAULT_ADAPTIVE_DIFFICULTY_POLICY
): 'increase_eligible' | 'maintain_band' | 'decrease_eligible' {
  if (emaScore >= policy.upperThreshold) {
    return 'increase_eligible'
  }
  if (emaScore <= policy.lowerThreshold) {
    return 'decrease_eligible'
  }
  return 'maintain_band'
}

function hasForbiddenContent(raw: unknown): boolean {
  try {
    assertNoForbiddenProposalContent(raw)
    return false
  } catch {
    return true
  }
}

function isValidEffortFeedback(value: unknown): value is QuestEffortFeedback {
  return value === 'too_easy' || value === 'about_right' || value === 'too_hard'
}

function detectEditedDifficultyDown(
  transitionHistory: unknown,
  currentDifficulty: QuestDifficulty
): boolean {
  if (!Array.isArray(transitionHistory)) return false
  const currentIdx = getDifficultyIndex(currentDifficulty)
  for (const item of transitionHistory) {
    if (!isPlainObject(item) || !isPlainObject(item.metadata)) continue
    const prevDiff = item.metadata.previousDifficulty
    if (typeof prevDiff === 'string' && VALID_DIFFICULTY_SET.has(prevDiff)) {
      if (getDifficultyIndex(prevDiff as QuestDifficulty) > currentIdx) {
        return true
      }
    }
  }
  return false
}

function extractQuestEvent(
  raw: unknown,
  targetCategory: QuestCategory,
  sourceOrder: number
): { event: InternalTimelineEvent | null; ignoredMalformed: boolean; wrongCategory: boolean } {
  if (!isPlainObject(raw) || hasForbiddenContent(raw)) {
    return { event: null, ignoredMalformed: true, wrongCategory: false }
  }
  if (
    typeof raw.id !== 'string' ||
    !raw.id.trim() ||
    typeof raw.category !== 'string' ||
    !VALID_CATEGORY_SET.has(raw.category) ||
    typeof raw.difficulty !== 'string' ||
    !VALID_DIFFICULTY_SET.has(raw.difficulty) ||
    typeof raw.status !== 'string' ||
    typeof raw.estMinutes !== 'number' ||
    !Number.isFinite(raw.estMinutes) ||
    raw.estMinutes <= 0 ||
    raw.estMinutes > 720
  ) {
    return { event: null, ignoredMalformed: true, wrongCategory: false }
  }

  const category = raw.category as QuestCategory
  if (category !== targetCategory) {
    return { event: null, ignoredMalformed: false, wrongCategory: true }
  }

  const difficulty = raw.difficulty as QuestDifficulty
  const status = raw.status

  if (status === 'accepted' || status === 'in_progress') {
    const acceptedTs = parseFiniteTimestampMs(raw.acceptedAt ?? raw.createdAt ?? raw.updatedAt)
    if (acceptedTs === null) {
      return { event: null, ignoredMalformed: true, wrongCategory: false }
    }
    return { event: null, ignoredMalformed: false, wrongCategory: false }
  }

  if (status === 'completed') {
    const tsMs = parseFiniteTimestampMs(raw.completedAt ?? raw.updatedAt)
    if (tsMs === null) {
      return { event: null, ignoredMalformed: true, wrongCategory: false }
    }

    let actualMinutes: number | undefined
    if (raw.actualMinutes !== undefined) {
      if (
        typeof raw.actualMinutes !== 'number' ||
        !Number.isFinite(raw.actualMinutes) ||
        raw.actualMinutes <= 0 ||
        raw.actualMinutes > 1440
      ) {
        return { event: null, ignoredMalformed: true, wrongCategory: false }
      }
      actualMinutes = raw.actualMinutes
    }

    let effortFeedback: QuestEffortFeedback | undefined
    if (raw.effortFeedback !== undefined) {
      if (!isValidEffortFeedback(raw.effortFeedback)) {
        return { event: null, ignoredMalformed: true, wrongCategory: false }
      }
      effortFeedback = raw.effortFeedback
    }

    const editedDown = detectEditedDifficultyDown(raw.transitionHistory, difficulty)
    const missingOptionalFeedback =
      effortFeedback === undefined && actualMinutes === undefined
    const inferredTimeScarcity =
      actualMinutes !== undefined &&
      actualMinutes > raw.estMinutes * 1.5 &&
      effortFeedback !== 'too_hard'

    let score: number
    let tooHardSignal = false
    let tooEasySignal = false
    let aboutRightSignal = false

    if (effortFeedback === 'too_hard') {
      score = 0.2
      tooHardSignal = true
    } else if (editedDown) {
      score = 0.35
      tooHardSignal = true
    } else if (effortFeedback === 'too_easy') {
      score = inferredTimeScarcity ? 0.88 : 1.0
      tooEasySignal = true
    } else if (effortFeedback === 'about_right') {
      score = 0.68
      aboutRightSignal = true
    } else if (actualMinutes !== undefined) {
      if (actualMinutes <= raw.estMinutes * 0.75) {
        score = 0.95
        tooEasySignal = true
      } else if (inferredTimeScarcity) {
        score = 0.72
      } else {
        score = 0.86
      }
    } else {
      // Verified completion with missing optional feedback: conservative positive score,
      // does not synthesize actualMinutes/effortFeedback and preserves stability for small samples.
      score = 0.8
    }

    return {
      event: {
        dedupKey: `quest:${raw.id.trim()}`,
        ts: tsMs,
        tsIso: new Date(tsMs).toISOString(),
        kind: 'completed',
        difficulty,
        estMinutes: raw.estMinutes,
        score,
        countsAsRelevantSkillSample: true,
        isUserInteraction: true,
        isExecutionInteraction: true,
        tooHardSignal,
        tooEasySignal,
        aboutRightSignal,
        editedDownSignal: editedDown,
        missingOptionalFeedback,
        inferredTimeScarcity,
        sourceOrder,
      },
      ignoredMalformed: false,
      wrongCategory: false,
    }
  }

  if (status === 'cancelled') {
    const tsMs = parseFiniteTimestampMs(raw.cancelledAt ?? raw.updatedAt)
    if (tsMs === null) {
      return { event: null, ignoredMalformed: true, wrongCategory: false }
    }
    const hadStarted = parseFiniteTimestampMs(raw.startedAt) !== null
    const transitions = Array.isArray(raw.transitionHistory) ? raw.transitionHistory : []
    const lastCancelReason = [...transitions]
      .reverse()
      .find((t) => isPlainObject(t) && t.to === 'cancelled')?.reasonCode

    if (lastCancelReason === 'priority_changed') {
      return {
        event: {
          dedupKey: `quest:${raw.id.trim()}`,
          ts: tsMs,
          tsIso: new Date(tsMs).toISOString(),
          kind: 'priority_shift',
          difficulty,
          estMinutes: raw.estMinutes,
          score: null,
          countsAsRelevantSkillSample: false,
          isUserInteraction: true,
          isExecutionInteraction: true,
          tooHardSignal: false,
          tooEasySignal: false,
          aboutRightSignal: false,
          editedDownSignal: false,
          missingOptionalFeedback: false,
          inferredTimeScarcity: false,
          sourceOrder,
        },
        ignoredMalformed: false,
        wrongCategory: false,
      }
    }

    if (lastCancelReason === 'no_longer_relevant') {
      return {
        event: {
          dedupKey: `quest:${raw.id.trim()}`,
          ts: tsMs,
          tsIso: new Date(tsMs).toISOString(),
          kind: 'relevance_mismatch',
          difficulty,
          estMinutes: raw.estMinutes,
          score: null,
          countsAsRelevantSkillSample: false,
          isUserInteraction: true,
          isExecutionInteraction: true,
          tooHardSignal: false,
          tooEasySignal: false,
          aboutRightSignal: false,
          editedDownSignal: false,
          missingOptionalFeedback: false,
          inferredTimeScarcity: false,
          sourceOrder,
        },
        ignoredMalformed: false,
        wrongCategory: false,
      }
    }

    if (lastCancelReason === 'not_enough_time') {
      return {
        event: {
          dedupKey: `quest:${raw.id.trim()}`,
          ts: tsMs,
          tsIso: new Date(tsMs).toISOString(),
          kind: 'time_scarcity',
          difficulty,
          estMinutes: raw.estMinutes,
          score: null,
          countsAsRelevantSkillSample: false,
          isUserInteraction: true,
          isExecutionInteraction: true,
          tooHardSignal: false,
          tooEasySignal: false,
          aboutRightSignal: false,
          editedDownSignal: false,
          missingOptionalFeedback: false,
          inferredTimeScarcity: true,
          sourceOrder,
        },
        ignoredMalformed: false,
        wrongCategory: false,
      }
    }

    if (lastCancelReason === 'unclear') {
      return {
        event: {
          dedupKey: `quest:${raw.id.trim()}`,
          ts: tsMs,
          tsIso: new Date(tsMs).toISOString(),
          kind: 'clarity_gap',
          difficulty,
          estMinutes: raw.estMinutes,
          score: null,
          countsAsRelevantSkillSample: false,
          isUserInteraction: true,
          isExecutionInteraction: true,
          tooHardSignal: false,
          tooEasySignal: false,
          aboutRightSignal: false,
          editedDownSignal: false,
          missingOptionalFeedback: false,
          inferredTimeScarcity: false,
          sourceOrder,
        },
        ignoredMalformed: false,
        wrongCategory: false,
      }
    }

    const isOverload =
      hadStarted ||
      lastCancelReason === 'too_difficult' ||
      raw.effortFeedback === 'too_hard'

    return {
      event: {
        dedupKey: `quest:${raw.id.trim()}`,
        ts: tsMs,
        tsIso: new Date(tsMs).toISOString(),
        kind: isOverload ? 'cancelled_overload' : 'defer_other',
        difficulty,
        estMinutes: raw.estMinutes,
        score: isOverload ? 0.2 : null,
        countsAsRelevantSkillSample: isOverload,
        isUserInteraction: true,
        isExecutionInteraction: true,
        tooHardSignal: isOverload,
        tooEasySignal: false,
        aboutRightSignal: false,
        editedDownSignal: false,
        missingOptionalFeedback: raw.effortFeedback === undefined,
        inferredTimeScarcity: false,
        sourceOrder,
      },
      ignoredMalformed: false,
      wrongCategory: false,
    }
  }

  if (status === 'expired') {
    const tsMs = parseFiniteTimestampMs(raw.expiredAt ?? raw.updatedAt)
    if (tsMs === null) {
      return { event: null, ignoredMalformed: true, wrongCategory: false }
    }
    return {
      event: {
        dedupKey: `quest:${raw.id.trim()}`,
        ts: tsMs,
        tsIso: new Date(tsMs).toISOString(),
        kind: 'time_scarcity',
        difficulty,
        estMinutes: raw.estMinutes,
        score: null,
        countsAsRelevantSkillSample: false,
        isUserInteraction: false,
        isExecutionInteraction: false,
        tooHardSignal: false,
        tooEasySignal: false,
        aboutRightSignal: false,
        editedDownSignal: false,
        missingOptionalFeedback: true,
        inferredTimeScarcity: true,
        sourceOrder,
      },
      ignoredMalformed: false,
      wrongCategory: false,
    }
  }

  return { event: null, ignoredMalformed: true, wrongCategory: false }
}

function classifyProposalTransition(params: {
  proposalId: string
  to: unknown
  reasonCode: unknown
  tsMs: number
  difficulty: QuestDifficulty
  estMinutes: number
  sourceOrder: number
}): InternalTimelineEvent | null {
  const { proposalId, to, reasonCode, tsMs, difficulty, estMinutes, sourceOrder } = params
  if (to !== 'rejected' && to !== 'deferred' && to !== 'expired') {
    return null
  }
  const reasonStr = typeof reasonCode === 'string' ? reasonCode.trim() : 'other'
  const dedupKey = `proposal:${proposalId}:${to}:${tsMs}:${reasonStr}`
  const isUserInteraction = to !== 'expired'

  const reasonClassification: Record<
    string,
    {
      kind: InternalTimelineEvent['kind']
      score: number | null
      countsAsRelevantSkillSample: boolean
      tooHardSignal: boolean
      inferredTimeScarcity: boolean
    }
  > = {
    too_difficult: {
      kind: 'too_hard_signal',
      score: 0.2,
      countsAsRelevantSkillSample: true,
      tooHardSignal: true,
      inferredTimeScarcity: false,
    },
    not_enough_time: {
      kind: 'time_scarcity',
      score: null,
      countsAsRelevantSkillSample: false,
      tooHardSignal: false,
      inferredTimeScarcity: true,
    },
    unclear: {
      kind: 'clarity_gap',
      score: null,
      countsAsRelevantSkillSample: false,
      tooHardSignal: false,
      inferredTimeScarcity: false,
    },
    priority_changed: {
      kind: 'priority_shift',
      score: null,
      countsAsRelevantSkillSample: false,
      tooHardSignal: false,
      inferredTimeScarcity: false,
    },
    no_longer_relevant: {
      kind: 'relevance_mismatch',
      score: null,
      countsAsRelevantSkillSample: false,
      tooHardSignal: false,
      inferredTimeScarcity: false,
    },
  }

  const matched =
    reasonClassification[reasonStr] ??
    (to === 'rejected'
      ? {
          kind: 'neutral_reject' as const,
          score: null,
          countsAsRelevantSkillSample: false,
          tooHardSignal: false,
          inferredTimeScarcity: false,
        }
      : {
          kind: 'defer_other' as const,
          score: null,
          countsAsRelevantSkillSample: false,
          tooHardSignal: false,
          inferredTimeScarcity: false,
        })

  return {
    dedupKey,
    ts: tsMs,
    tsIso: new Date(tsMs).toISOString(),
    kind: matched.kind,
    difficulty,
    estMinutes,
    score: matched.score,
    countsAsRelevantSkillSample: matched.countsAsRelevantSkillSample,
    isUserInteraction,
    isExecutionInteraction: false,
    tooHardSignal: matched.tooHardSignal,
    tooEasySignal: false,
    aboutRightSignal: false,
    editedDownSignal: false,
    missingOptionalFeedback: false,
    inferredTimeScarcity: matched.inferredTimeScarcity,
    sourceOrder,
  }
}

function extractProposalEvents(
  raw: unknown,
  targetCategory: QuestCategory,
  startOrder: number
): { events: InternalTimelineEvent[]; ignoredMalformed: boolean } {
  if (!isPlainObject(raw) || hasForbiddenContent(raw)) {
    return { events: [], ignoredMalformed: true }
  }
  if (
    typeof raw.proposalId !== 'string' ||
    !raw.proposalId.trim() ||
    typeof raw.category !== 'string' ||
    !VALID_CATEGORY_SET.has(raw.category) ||
    typeof raw.difficulty !== 'string' ||
    !VALID_DIFFICULTY_SET.has(raw.difficulty) ||
    typeof raw.status !== 'string' ||
    typeof raw.estMinutes !== 'number' ||
    !Number.isFinite(raw.estMinutes) ||
    raw.estMinutes <= 0 ||
    raw.estMinutes > 720
  ) {
    return { events: [], ignoredMalformed: true }
  }

  if ((raw.category as QuestCategory) !== targetCategory) {
    return { events: [], ignoredMalformed: false }
  }

  const proposalId = raw.proposalId.trim()
  const difficulty = raw.difficulty as QuestDifficulty
  const estMinutes = raw.estMinutes
  const events: InternalTimelineEvent[] = []
  let order = startOrder

  if (Array.isArray(raw.transitionHistory) && raw.transitionHistory.length > 0) {
    for (const transition of raw.transitionHistory) {
      if (!isPlainObject(transition)) {
        return { events: [], ignoredMalformed: true }
      }
      const tsMs = parseFiniteTimestampMs(transition.at)
      if (tsMs === null) {
        return { events: [], ignoredMalformed: true }
      }
      const classified = classifyProposalTransition({
        proposalId,
        to: transition.to,
        reasonCode: transition.reasonCode,
        tsMs,
        difficulty,
        estMinutes,
        sourceOrder: order++,
      })
      if (classified) {
        events.push(classified)
      }
    }
    return { events, ignoredMalformed: false }
  }

  if (raw.status === 'rejected' || raw.status === 'deferred' || raw.status === 'expired') {
    const tsMs = parseFiniteTimestampMs(raw.updatedAt ?? raw.createdAt)
    if (tsMs === null) {
      return { events: [], ignoredMalformed: true }
    }
    const classified = classifyProposalTransition({
      proposalId,
      to: raw.status,
      reasonCode: 'other',
      tsMs,
      difficulty,
      estMinutes,
      sourceOrder: order,
    })
    if (classified) events.push(classified)
  }

  return { events, ignoredMalformed: false }
}

function detectWorkloadOverload(params: {
  quests: readonly unknown[]
  targetCategory: QuestCategory
  openTasks: readonly unknown[]
  events: readonly InternalTimelineEvent[]
  nowMs: number
}): 'normal' | 'overloaded' {
  let activeInCategory = 0
  let stalledOrPastDeadlineInCategory = 0

  for (const raw of params.quests) {
    if (!isPlainObject(raw)) continue
    if (raw.category !== params.targetCategory) continue
    if (raw.status !== 'accepted' && raw.status !== 'in_progress') continue
    activeInCategory += 1

    const deadlineMs = parseFiniteTimestampMs(raw.suggestedDeadline)
    const acceptedMs = parseFiniteTimestampMs(raw.acceptedAt ?? raw.createdAt)
    const isPastDeadline = deadlineMs !== null && deadlineMs < params.nowMs
    const isStalledAccepted =
      raw.status === 'accepted' &&
      acceptedMs !== null &&
      params.nowMs - acceptedMs > 5 * DAY_MS

    if (isPastDeadline || isStalledAccepted) {
      stalledOrPastDeadlineInCategory += 1
    }
  }

  const sanitizedTasks: SanitizedTaskSummary[] = []
  for (const rawTask of params.openTasks) {
    if (!isPlainObject(rawTask) || hasForbiddenContent(rawTask)) continue
    if (typeof rawTask.completed !== 'boolean') continue
    sanitizedTasks.push({
      completed: rawTask.completed,
      dueDate: typeof rawTask.dueDate === 'string' ? rawTask.dueDate : undefined,
    })
  }

  const openTaskList = sanitizedTasks.filter((t) => !t.completed)
  const todayDateKey = new Date(params.nowMs).toISOString().slice(0, 10)
  const overdueTaskCount = openTaskList.filter(
    (t) => typeof t.dueDate === 'string' && t.dueDate < todayDateKey
  ).length

  let overloadSignals = 0
  if (activeInCategory >= 4 && stalledOrPastDeadlineInCategory >= 2) {
    overloadSignals += 1
  }
  if (
    openTaskList.length >= 12 ||
    (openTaskList.length >= 3 && overdueTaskCount / openTaskList.length >= 0.4)
  ) {
    overloadSignals += 1
  }

  let longDeferStreak = 0
  for (let i = params.events.length - 1; i >= 0; i -= 1) {
    const ev = params.events[i]
    if (ev.kind === 'defer_other' || (ev.kind === 'time_scarcity' && ev.estMinutes >= 45)) {
      if (ev.estMinutes >= 45) longDeferStreak += 1
      continue
    }
    if (ev.countsAsRelevantSkillSample) break
  }
  if (longDeferStreak >= 3) {
    overloadSignals += 1
  }

  return overloadSignals >= 2 ? 'overloaded' : 'normal'
}

function hasFutureEventAtDifficulty(
  events: readonly InternalTimelineEvent[],
  fromIndex: number,
  expectedDifficulty: QuestDifficulty
): boolean {
  for (let j = fromIndex + 1; j < events.length; j += 1) {
    if (events[j].difficulty === expectedDifficulty) {
      return true
    }
  }
  return false
}

export function evaluateCategoryAdaptiveDifficulty(
  input: AdaptiveDifficultyInput
): AdaptiveDifficultyRecommendation {
  if (!VALID_CATEGORY_SET.has(input.category)) {
    throw new Error(`Category không hợp lệ: "${String(input.category)}".`)
  }
  const policy = resolveAdaptivePolicy(input.policy)
  const nowMs =
    input.nowIso !== undefined
      ? parseFiniteTimestampMs(input.nowIso) ?? Date.now()
      : Date.now()

  const rawQuests = Array.isArray(input.quests) ? input.quests : []
  const rawProposals = Array.isArray(input.proposals) ? input.proposals : []
  const rawTasks = Array.isArray(input.openTasks) ? input.openTasks : []

  let ignoredMalformedCount = 0
  let orderCounter = 0
  const collectedEvents: InternalTimelineEvent[] = []
  let lastObservedCategoryQuestDifficulty: QuestDifficulty | undefined

  for (const rawQuest of rawQuests) {
    const extracted = extractQuestEvent(rawQuest, input.category, orderCounter++)
    if (extracted.ignoredMalformed) {
      ignoredMalformedCount += 1
      continue
    }
    if (
      !extracted.wrongCategory &&
      isPlainObject(rawQuest) &&
      typeof rawQuest.difficulty === 'string' &&
      VALID_DIFFICULTY_SET.has(rawQuest.difficulty)
    ) {
      lastObservedCategoryQuestDifficulty = rawQuest.difficulty as QuestDifficulty
    }
    if (extracted.event) {
      collectedEvents.push(extracted.event)
    }
  }

  for (const rawProposal of rawProposals) {
    const extracted = extractProposalEvents(rawProposal, input.category, orderCounter)
    orderCounter += 10
    if (extracted.ignoredMalformed) {
      ignoredMalformedCount += 1
      continue
    }
    collectedEvents.push(...extracted.events)
  }

  // Deduplicate repeated history records by deterministic event key
  const dedupMap = new Map<string, InternalTimelineEvent>()
  let deduplicatedEventCount = 0
  for (const ev of collectedEvents) {
    if (dedupMap.has(ev.dedupKey)) {
      deduplicatedEventCount += 1
      continue
    }
    dedupMap.set(ev.dedupKey, ev)
  }

  const sortedEvents = [...dedupMap.values()].sort((a, b) =>
    a.ts !== b.ts ? a.ts - b.ts : a.sourceOrder - b.sourceOrder
  )

  const firstObservedEventDifficulty = sortedEvents.find((ev) => ev.difficulty !== undefined)?.difficulty
  const initialDifficulty: QuestDifficulty =
    firstObservedEventDifficulty ??
    input.baselineDifficulty ??
    input.userChosenDifficulty ??
    lastObservedCategoryQuestDifficulty ??
    'normal'

  let stageDifficulty: QuestDifficulty = initialDifficulty
  let ema = policy.initialEma
  let samplesInStage = 0
  let tooHardInStage = 0
  let lastAdjustmentAtMs: number | null = parseFiniteTimestampMs(
    input.lastAdjustmentAtIso ?? null
  )

  let relevantSampleSize = 0
  let lastRelevantEventAtMs: number | null = null
  let lastUserInteractionAtMs: number | null = null

  let completedCount = 0
  let tooEasyCount = 0
  let aboutRightCount = 0
  let tooHardOrCancelledCount = 0
  let editedDownCount = 0
  let timeScarcityCount = 0
  let clarityCount = 0
  let priorityOrRelevanceShiftCount = 0
  let neutralRejectionCount = 0
  let missingFeedbackCount = 0
  let explicitFeedbackSampleCount = 0
  const estMinutesSamples: number[] = []

  const cooldownMs = policy.cooldownHours * HOUR_MS

  for (let i = 0; i < sortedEvents.length; i += 1) {
    const ev = sortedEvents[i]

    if (ev.isUserInteraction) {
      lastUserInteractionAtMs = ev.ts
    }
    if (ev.kind === 'completed') {
      completedCount += 1
      estMinutesSamples.push(ev.estMinutes)
    }
    if (ev.tooEasySignal) tooEasyCount += 1
    if (ev.aboutRightSignal) aboutRightCount += 1
    if (ev.tooHardSignal) tooHardOrCancelledCount += 1
    if (ev.editedDownSignal) editedDownCount += 1
    if (ev.inferredTimeScarcity || ev.kind === 'time_scarcity') timeScarcityCount += 1
    if (ev.kind === 'clarity_gap') clarityCount += 1
    if (ev.kind === 'priority_shift' || ev.kind === 'relevance_mismatch') {
      priorityOrRelevanceShiftCount += 1
    }
    if (ev.kind === 'neutral_reject') {
      neutralRejectionCount += 1
    }
    if (ev.missingOptionalFeedback && ev.kind === 'completed') {
      missingFeedbackCount += 1
    } else if (!ev.missingOptionalFeedback && ev.kind === 'completed') {
      explicitFeedbackSampleCount += 1
    }

    if (!ev.countsAsRelevantSkillSample || ev.score === null) {
      continue
    }

    relevantSampleSize += 1
    lastRelevantEventAtMs = ev.ts
    samplesInStage += 1
    if (ev.tooHardSignal) tooHardInStage += 1
    ema = computeNextEma(ema, ev.score, policy.emaAlpha)

    // Detect whether a prior adaptation already materialized into subsequent events at the stepped difficulty
    const zone = classifyHysteresisZone(ema, policy)
    const cooldownClearedAtEvent =
      lastAdjustmentAtMs === null || ev.ts - lastAdjustmentAtMs >= cooldownMs

    if (samplesInStage >= policy.minSamples && cooldownClearedAtEvent) {
      if (zone === 'increase_eligible') {
        const nextUp = stepQuestDifficulty(stageDifficulty, 1)
        if (
          nextUp !== stageDifficulty &&
          hasFutureEventAtDifficulty(sortedEvents, i, nextUp)
        ) {
          stageDifficulty = nextUp
          lastAdjustmentAtMs = ev.ts
          samplesInStage = 0
          tooHardInStage = 0
          ema = policy.initialEma
        }
      } else if (zone === 'decrease_eligible' && tooHardInStage >= policy.minSamples) {
        const nextDown = stepQuestDifficulty(stageDifficulty, -1)
        if (
          nextDown !== stageDifficulty &&
          hasFutureEventAtDifficulty(sortedEvents, i, nextDown)
        ) {
          stageDifficulty = nextDown
          lastAdjustmentAtMs = ev.ts
          samplesInStage = 0
          tooHardInStage = 0
          ema = policy.initialEma
        }
      }
    }
  }

  const currentDifficulty: QuestDifficulty =
    input.baselineDifficulty ??
    input.userChosenDifficulty ??
    lastObservedCategoryQuestDifficulty ??
    stageDifficulty

  const workloadState = detectWorkloadOverload({
    quests: rawQuests,
    targetCategory: input.category,
    openTasks: rawTasks,
    events: sortedEvents,
    nowMs,
  })

  const lastActivityMs = lastUserInteractionAtMs ?? lastRelevantEventAtMs
  const returningFromBreak =
    lastActivityMs !== null &&
    nowMs - lastActivityMs >= policy.breakDaysThreshold * DAY_MS

  const cooldownUntilMs =
    lastAdjustmentAtMs !== null ? lastAdjustmentAtMs + cooldownMs : null
  const cooldownActive =
    cooldownUntilMs !== null && nowMs < cooldownUntilMs

  const clarityHint: 'require_concrete_criteria' | undefined =
    clarityCount > 0 ? 'require_concrete_criteria' : undefined

  const avgMinutes =
    estMinutesSamples.length > 0
      ? estMinutesSamples.reduce((sum, v) => sum + v, 0) / estMinutesSamples.length
      : policy.defaultMaxMinutes

  let recommendedDifficulty: QuestDifficulty
  let direction: AdaptiveDirection
  let dominantFactor: AdaptiveDominantFactor
  let workloadAdjustment: WorkloadAdjustment = 'none'
  let recommendedMaxMinutes = Math.round(
    clamp(avgMinutes, 15, policy.defaultMaxMinutes)
  )
  let reEntrySessionsSuggested = 0

  if (returningFromBreak) {
    // Preserve skill level and difficulty without punishment; suggest gentle re-entry sessions.
    recommendedDifficulty = currentDifficulty
    direction =
      relevantSampleSize < policy.minSamples ? 'insufficient_data' : 'maintain'
    dominantFactor = 'returning_from_break'
    workloadAdjustment = 'reduce_duration_and_load'
    recommendedMaxMinutes = Math.min(recommendedMaxMinutes, 30)
    reEntrySessionsSuggested = 2
  } else if (relevantSampleSize < policy.minSamples || samplesInStage < policy.minSamples) {
    recommendedDifficulty =
      input.userChosenDifficulty ?? input.baselineDifficulty ?? currentDifficulty
    direction = 'insufficient_data'
    if (timeScarcityCount >= 2) {
      dominantFactor = 'time_scarcity'
      workloadAdjustment = 'reduce_duration_and_load'
      recommendedMaxMinutes = Math.max(15, Math.min(25, Math.round(avgMinutes * 0.65)))
    } else if (clarityCount >= 2) {
      dominantFactor = 'clarity_gap'
    } else if (priorityOrRelevanceShiftCount > 0 || neutralRejectionCount >= 2) {
      dominantFactor =
        priorityOrRelevanceShiftCount > 0 ? 'priority_shift' : 'relevance_mismatch'
    } else {
      dominantFactor = 'insufficient_data'
    }
  } else {
    const zone = classifyHysteresisZone(ema, policy)

    if (workloadState === 'overloaded') {
      dominantFactor = 'workload_overload'
      workloadAdjustment = 'reduce_duration_and_load'
      recommendedMaxMinutes = Math.min(recommendedMaxMinutes, 25)
      if (
        zone === 'decrease_eligible' &&
        tooHardInStage >= policy.minSamples &&
        !cooldownActive
      ) {
        recommendedDifficulty = stepQuestDifficulty(currentDifficulty, -1)
        direction = recommendedDifficulty !== currentDifficulty ? 'decrease' : 'maintain'
      } else {
        recommendedDifficulty = currentDifficulty
        direction = 'maintain'
      }
    } else if (
      zone === 'increase_eligible' &&
      !cooldownActive &&
      timeScarcityCount < 2
    ) {
      const nextUp = stepQuestDifficulty(currentDifficulty, 1)
      recommendedDifficulty = nextUp
      direction = nextUp !== currentDifficulty ? 'increase' : 'maintain'
      dominantFactor = 'mastery'
    } else if (
      zone === 'decrease_eligible' &&
      tooHardInStage >= policy.minSamples &&
      !cooldownActive
    ) {
      const nextDown = stepQuestDifficulty(currentDifficulty, -1)
      recommendedDifficulty = nextDown
      direction = nextDown !== currentDifficulty ? 'decrease' : 'maintain'
      dominantFactor = 'skill_overload'
      workloadAdjustment = 'split_step'
      recommendedMaxMinutes = Math.min(recommendedMaxMinutes, 30)
    } else {
      recommendedDifficulty = currentDifficulty
      direction = 'maintain'
      if (timeScarcityCount > 0 && timeScarcityCount >= tooHardOrCancelledCount) {
        dominantFactor = 'time_scarcity'
        workloadAdjustment = 'reduce_duration_and_load'
        recommendedMaxMinutes = Math.max(15, Math.min(25, Math.round(avgMinutes * 0.65)))
      } else if (clarityCount >= 2) {
        dominantFactor = 'clarity_gap'
      } else if (priorityOrRelevanceShiftCount > 0) {
        dominantFactor = 'priority_shift'
      } else if (neutralRejectionCount > 0 && completedCount === 0) {
        dominantFactor = 'relevance_mismatch'
      } else {
        dominantFactor = 'balanced'
      }
    }
  }

  // Enforce strict single-step invariant
  const finalDelta =
    getDifficultyIndex(recommendedDifficulty) - getDifficultyIndex(currentDifficulty)
  if (Math.abs(finalDelta) > 1) {
    recommendedDifficulty = stepQuestDifficulty(
      currentDifficulty,
      finalDelta > 0 ? 1 : -1
    )
  }

  // Compute explainable confidence score bounded to [0, 1]
  let confidence: number
  if (relevantSampleSize === 0) {
    confidence = 0.15
  } else if (relevantSampleSize < policy.minSamples) {
    confidence = 0.2 + relevantSampleSize * 0.08
  } else {
    const sampleDepthBonus = Math.min(0.2, (relevantSampleSize - policy.minSamples) * 0.04)
    const feedbackRatio =
      completedCount > 0 ? explicitFeedbackSampleCount / completedCount : 0
    const feedbackBonus = feedbackRatio * 0.15
    const shiftPenalty = priorityOrRelevanceShiftCount > 0 ? 0.08 : 0
    const breakPenalty = returningFromBreak ? 0.1 : 0
    confidence = 0.58 + sampleDepthBonus + feedbackBonus - shiftPenalty - breakPenalty
  }
  confidence = roundTo(clamp(confidence, 0.1, 0.95), 2)

  const skillNote =
    input.skillProgress && input.skillProgress.category === input.category
      ? ` Ngữ cảnh kỹ năng ${input.category}: Lv.${input.skillProgress.level}.`
      : ''

  const explanationParts: string[] = [
    `[${input.category.toUpperCase()}] Mẫu hợp lệ: ${relevantSampleSize} (từ đầu chặng: ${samplesInStage}), EMA=${roundTo(ema, 3)}.`,
  ]
  if (returningFromBreak) {
    explanationParts.push(
      `Quay lại sau >= ${policy.breakDaysThreshold} ngày nghỉ: giữ nguyên bậc "${currentDifficulty}" không trừ tiến độ, gợi ý ${reEntrySessionsSuggested} phiên khởi động nhẹ <= ${recommendedMaxMinutes} phút.`
    )
  } else if (direction === 'insufficient_data') {
    explanationParts.push(
      `Chưa đủ ${policy.minSamples} mẫu kỹ năng liên quan nên giữ nguyên "${recommendedDifficulty}".`
    )
  } else if (cooldownActive && cooldownUntilMs !== null) {
    explanationParts.push(
      `Đang trong thời gian cooldown 72 giờ đến ${new Date(cooldownUntilMs).toISOString()}, tạm giữ "${recommendedDifficulty}".`
    )
  } else if (direction === 'increase') {
    explanationParts.push(
      `Hiệu suất vượt ngưỡng hysteresis (${policy.upperThreshold}) sau >= ${policy.minSamples} mẫu ổn định; đề xuất tăng tối đa 1 bậc từ "${currentDifficulty}" lên "${recommendedDifficulty}".`
    )
  } else if (direction === 'decrease') {
    explanationParts.push(
      `Phát hiện quá sức kỹ năng (EMA <= ${policy.lowerThreshold}, ${tooHardInStage} tín hiệu quá khó); đề xuất giảm tối đa 1 bậc từ "${currentDifficulty}" xuống "${recommendedDifficulty}".`
    )
  } else if (dominantFactor === 'time_scarcity') {
    explanationParts.push(
      `Tín hiệu cho thấy thiếu thời gian (${timeScarcityCount} lần) chứ không phải yếu kỹ năng; giữ độ khó "${recommendedDifficulty}" và thu nhỏ thời lượng gợi ý còn <= ${recommendedMaxMinutes} phút.`
    )
  } else if (dominantFactor === 'workload_overload') {
    explanationParts.push(
      `Phát hiện quá tải công việc hiện tại; chặn tăng độ khó và giữ "${recommendedDifficulty}" với thời lượng <= ${recommendedMaxMinutes} phút.`
    )
  } else if (dominantFactor === 'priority_shift') {
    explanationParts.push(
      `Người dùng đang chuyển ưu tiên (${priorityOrRelevanceShiftCount} lần), không coi là thất bại kỹ năng; giữ "${recommendedDifficulty}".`
    )
  } else {
    explanationParts.push(`Độ khó "${recommendedDifficulty}" đang phù hợp trong vùng ổn định.`)
  }
  if (clarityHint) {
    explanationParts.push('Cần tiêu chí hoàn thành rõ ràng và đo được hơn.')
  }

  const recommendation: AdaptiveDifficultyRecommendation = {
    category: input.category,
    currentDifficulty,
    recommendedDifficulty,
    direction,
    confidence,
    evidenceSampleSize: relevantSampleSize,
    totalCategoryEvents: sortedEvents.length,
    relevantSamplesSinceLastChange: samplesInStage,
    emaScore: roundTo(ema, 4),
    dominantFactor,
    workloadState,
    workloadAdjustment,
    recommendedMaxMinutes,
    ...(clarityHint ? { clarityHint } : {}),
    returningFromBreak,
    reEntrySessionsSuggested,
    cooldownActive,
    cooldownUntilIso: cooldownUntilMs !== null ? new Date(cooldownUntilMs).toISOString() : null,
    lastAdjustmentAtIso:
      lastAdjustmentAtMs !== null ? new Date(lastAdjustmentAtMs).toISOString() : null,
    lastRelevantEventAtIso:
      lastRelevantEventAtMs !== null ? new Date(lastRelevantEventAtMs).toISOString() : null,
    ignoredMalformedCount,
    deduplicatedEventCount,
    signalCounts: {
      completedCount,
      tooEasyCount,
      aboutRightCount,
      tooHardOrCancelledCount,
      editedDownCount,
      timeScarcityCount,
      clarityCount,
      priorityOrRelevanceShiftCount,
      neutralRejectionCount,
      missingFeedbackCount,
    },
    explanation: `${explanationParts.join(' ')}${skillNote}`,
    policy,
  }

  validateAdaptiveDifficultyRecommendation(recommendation)
  return recommendation
}

export function evaluateAllCategoriesAdaptiveDifficulty(params: {
  quests?: readonly unknown[]
  proposals?: readonly unknown[]
  skillsByCategory?: Partial<Record<QuestCategory, SkillProgress>> | null
  openTasks?: readonly unknown[]
  userChosenDifficultyByCategory?: Partial<Record<QuestCategory, QuestDifficulty>>
  baselineDifficultyByCategory?: Partial<Record<QuestCategory, QuestDifficulty>>
  lastAdjustmentAtIsoByCategory?: Partial<Record<QuestCategory, string | null>>
  nowIso?: string
  policy?: Partial<AdaptiveDifficultyPolicy>
}): Record<QuestCategory, AdaptiveDifficultyRecommendation> {
  return {
    study: evaluateCategoryAdaptiveDifficulty({
      category: 'study',
      quests: params.quests,
      proposals: params.proposals,
      skillProgress: params.skillsByCategory?.study ?? null,
      openTasks: params.openTasks,
      userChosenDifficulty: params.userChosenDifficultyByCategory?.study,
      baselineDifficulty: params.baselineDifficultyByCategory?.study,
      lastAdjustmentAtIso: params.lastAdjustmentAtIsoByCategory?.study,
      nowIso: params.nowIso,
      policy: params.policy,
    }),
    tft: evaluateCategoryAdaptiveDifficulty({
      category: 'tft',
      quests: params.quests,
      proposals: params.proposals,
      skillProgress: params.skillsByCategory?.tft ?? null,
      openTasks: params.openTasks,
      userChosenDifficulty: params.userChosenDifficultyByCategory?.tft,
      baselineDifficulty: params.baselineDifficultyByCategory?.tft,
      lastAdjustmentAtIso: params.lastAdjustmentAtIsoByCategory?.tft,
      nowIso: params.nowIso,
      policy: params.policy,
    }),
    life: evaluateCategoryAdaptiveDifficulty({
      category: 'life',
      quests: params.quests,
      proposals: params.proposals,
      skillProgress: params.skillsByCategory?.life ?? null,
      openTasks: params.openTasks,
      userChosenDifficulty: params.userChosenDifficultyByCategory?.life,
      baselineDifficulty: params.baselineDifficultyByCategory?.life,
      lastAdjustmentAtIso: params.lastAdjustmentAtIsoByCategory?.life,
      nowIso: params.nowIso,
      policy: params.policy,
    }),
  }
}

export function validateAdaptiveDifficultyRecommendation(
  rec: AdaptiveDifficultyRecommendation
): void {
  assertNoForbiddenProposalContent(rec)
  if (!VALID_CATEGORY_SET.has(rec.category)) {
    throw new Error(`Adaptive recommendation category không hợp lệ: "${String(rec.category)}".`)
  }
  if (
    !VALID_DIFFICULTY_SET.has(rec.currentDifficulty) ||
    !VALID_DIFFICULTY_SET.has(rec.recommendedDifficulty)
  ) {
    throw new Error('Adaptive recommendation difficulty không hợp lệ.')
  }
  const delta =
    getDifficultyIndex(rec.recommendedDifficulty) -
    getDifficultyIndex(rec.currentDifficulty)
  if (Math.abs(delta) > 1) {
    throw new Error(
      `Adaptive recommendation vi phạm giới hạn 1 bậc: ${rec.currentDifficulty} -> ${rec.recommendedDifficulty}.`
    )
  }
  if (!Number.isFinite(rec.confidence) || rec.confidence < 0 || rec.confidence > 1) {
    throw new Error('Adaptive recommendation confidence phải nằm trong [0, 1].')
  }
  if (!Number.isSafeInteger(rec.evidenceSampleSize) || rec.evidenceSampleSize < 0) {
    throw new Error('Adaptive recommendation evidenceSampleSize không hợp lệ.')
  }
  if (!Number.isFinite(rec.recommendedMaxMinutes) || rec.recommendedMaxMinutes < 10) {
    throw new Error('Adaptive recommendation recommendedMaxMinutes không hợp lệ.')
  }
}

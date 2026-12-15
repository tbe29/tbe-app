import {
  evaluateCategoryAdaptiveDifficulty,
  QUEST_CATEGORIES_LIST,
  QUEST_DIFFICULTY_ORDER,
  type AdaptiveDifficultyPolicy,
  type AdaptiveDifficultyRecommendation,
} from './adaptiveDifficulty'
import type {
  PersistedRPGProfile,
  QuestCategory,
  QuestDifficulty,
  QuestEffortFeedback,
  RPGProfile,
} from './questTypes'
import { assertNoForbiddenProposalContent } from './questValidation'

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_WINDOW_DAYS = 28
const VALID_CATEGORY_SET = new Set<string>(QUEST_CATEGORIES_LIST)
const VALID_DIFFICULTY_SET = new Set<string>(QUEST_DIFFICULTY_ORDER)

export type InsightStatus = 'supported' | 'insufficient_data' | 'low_confidence'
export type InsightCategory = QuestCategory | 'overall'
export type InsightKind =
  | 'progress_trend'
  | 'completion_consistency'
  | 'effort_and_duration'
  | 'difficulty_progression'
  | 'stagnation_check'
  | 'cross_category_balance'
  | 'activity_correlation'

export interface InsightTimeWindow {
  readonly startIso: string
  readonly endIso: string
  readonly windowDays: number
}

export interface InsightEvidence {
  readonly sourceQuestIds: readonly string[]
  readonly sourceProposalIds: readonly string[]
  readonly sourceXpEntryIds: readonly string[]
  readonly metrics: Readonly<Record<string, number | string | boolean>>
  readonly ignoredMalformedCount: number
  readonly missingTimestampCount: number
  readonly deduplicatedEventCount: number
  readonly causalInferenceAllowed: false
}

export interface InsightRecommendation {
  readonly actionCode: string
  readonly summary: string
  readonly suggestedMaxMinutes?: number
  readonly targetCategory?: InsightCategory
}

export interface ProgressInsight {
  readonly insightId: string
  readonly kind: InsightKind
  readonly category: InsightCategory
  readonly status: InsightStatus
  readonly confidence: number
  readonly reasoningCode: string
  readonly summary: string
  readonly evidence: InsightEvidence
  readonly timeWindow: InsightTimeWindow
  readonly generatedAt: string
  readonly recommendation?: InsightRecommendation
}

export interface ProgressIntelligenceInput {
  readonly quests?: readonly unknown[]
  readonly proposals?: readonly unknown[]
  readonly xpEntries?: readonly unknown[]
  readonly rpgProfile?: PersistedRPGProfile | RPGProfile | null
  readonly openTasks?: readonly unknown[]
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
  readonly nowIso?: string
}

export interface CategoryProgressSummary {
  readonly category: QuestCategory
  readonly adaptiveRecommendation: AdaptiveDifficultyRecommendation
  readonly completedCountInWindow: number
  readonly resolvedCountInWindow: number
  readonly completionRateInWindow: number | null
  readonly verifiedXpInWindow: number
  readonly distinctActiveDays7d: number
  readonly distinctActiveDaysInWindow: number
  readonly insights: readonly ProgressInsight[]
}

export interface ProgressIntelligenceReport {
  readonly generatedAt: string
  readonly timeWindow: InsightTimeWindow
  readonly byCategory: Readonly<Record<QuestCategory, CategoryProgressSummary>>
  readonly overallInsights: readonly ProgressInsight[]
  readonly allInsights: readonly ProgressInsight[]
  readonly dataQuality: {
    readonly ignoredMalformedCount: number
    readonly missingTimestampCount: number
    readonly deduplicatedEventCount: number
  }
}

interface SanitizedQuestRecord {
  readonly id: string
  readonly category: QuestCategory
  readonly difficulty: QuestDifficulty
  readonly status: 'accepted' | 'in_progress' | 'completed' | 'cancelled' | 'expired'
  readonly estMinutes: number
  readonly actualMinutes?: number
  readonly effortFeedback?: QuestEffortFeedback
  readonly acceptedAtMs: number
  readonly startedAtMs: number | null
  readonly eventTsMs: number
  readonly suggestedDeadlineMs: number | null
  readonly dateKey: string
  readonly cancelReasonCode?: string
  readonly rewardXp: number
  readonly rawRef: unknown
}

interface SanitizedProposalRecord {
  readonly proposalId: string
  readonly category: QuestCategory
  readonly status: string
  readonly estMinutes: number
  readonly eventTsMs: number
  readonly reasonCode: string
  readonly rawRef: unknown
}

interface SanitizedXpRecord {
  readonly entryId: string
  readonly questId: string
  readonly category: QuestCategory
  readonly entryType: 'quest_completion' | 'correction'
  readonly deltaXp: number
  readonly dateKey: string
  readonly tsMs: number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasForbiddenContent(raw: unknown): boolean {
  try {
    assertNoForbiddenProposalContent(raw)
    return false
  } catch {
    return true
  }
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

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2
}

function makeStableInsightId(
  category: InsightCategory,
  kind: InsightKind,
  windowDays: number
): string {
  return `insight:${category}:${kind}:${windowDays}d`
}

function isValidEffortFeedback(value: unknown): value is QuestEffortFeedback {
  return value === 'too_easy' || value === 'about_right' || value === 'too_hard'
}

function sanitizeQuests(rawQuests: readonly unknown[]): {
  records: SanitizedQuestRecord[]
  ignoredMalformedCount: number
  missingTimestampCount: number
  missingTimestampByCategory: Record<QuestCategory, number>
  deduplicatedEventCount: number
} {
  const dedupMap = new Map<string, SanitizedQuestRecord>()
  const missingTimestampByCategory: Record<QuestCategory, number> = {
    study: 0,
    tft: 0,
    life: 0,
  }
  let ignoredMalformedCount = 0
  let missingTimestampCount = 0
  let deduplicatedEventCount = 0

  for (const raw of rawQuests) {
    if (!isPlainObject(raw) || hasForbiddenContent(raw)) {
      ignoredMalformedCount += 1
      continue
    }
    if (
      typeof raw.id !== 'string' ||
      !raw.id.trim() ||
      typeof raw.category !== 'string' ||
      !VALID_CATEGORY_SET.has(raw.category) ||
      typeof raw.difficulty !== 'string' ||
      !VALID_DIFFICULTY_SET.has(raw.difficulty) ||
      typeof raw.estMinutes !== 'number' ||
      !Number.isFinite(raw.estMinutes) ||
      raw.estMinutes <= 0 ||
      raw.estMinutes > 720 ||
      (raw.status !== 'accepted' &&
        raw.status !== 'in_progress' &&
        raw.status !== 'completed' &&
        raw.status !== 'cancelled' &&
        raw.status !== 'expired')
    ) {
      ignoredMalformedCount += 1
      continue
    }

    const acceptedAtMs = parseFiniteTimestampMs(raw.acceptedAt ?? raw.createdAt)
    let eventTsMs: number | null
    if (raw.status === 'completed') {
      eventTsMs = parseFiniteTimestampMs(raw.completedAt ?? raw.updatedAt)
    } else if (raw.status === 'cancelled') {
      eventTsMs = parseFiniteTimestampMs(raw.cancelledAt ?? raw.updatedAt)
    } else if (raw.status === 'expired') {
      eventTsMs = parseFiniteTimestampMs(raw.expiredAt ?? raw.updatedAt)
    } else {
      eventTsMs = parseFiniteTimestampMs(raw.updatedAt ?? raw.acceptedAt ?? raw.createdAt)
    }

    if (acceptedAtMs === null || eventTsMs === null) {
      missingTimestampCount += 1
      missingTimestampByCategory[raw.category as QuestCategory] += 1
      continue
    }

    let actualMinutes: number | undefined
    if (raw.actualMinutes !== undefined) {
      if (
        typeof raw.actualMinutes !== 'number' ||
        !Number.isFinite(raw.actualMinutes) ||
        raw.actualMinutes <= 0 ||
        raw.actualMinutes > 1440
      ) {
        ignoredMalformedCount += 1
        continue
      }
      actualMinutes = raw.actualMinutes
    }

    let effortFeedback: QuestEffortFeedback | undefined
    if (raw.effortFeedback !== undefined) {
      if (!isValidEffortFeedback(raw.effortFeedback)) {
        ignoredMalformedCount += 1
        continue
      }
      effortFeedback = raw.effortFeedback
    }

    const id = raw.id.trim()
    if (dedupMap.has(id)) {
      deduplicatedEventCount += 1
      continue
    }

    const transitions = Array.isArray(raw.transitionHistory) ? raw.transitionHistory : []
    const lastCancelReason =
      raw.status === 'cancelled'
        ? [...transitions]
            .reverse()
            .find((t) => isPlainObject(t) && t.to === 'cancelled')?.reasonCode
        : undefined

    const rewardObj = isPlainObject(raw.reward) ? raw.reward : null
    const rewardXp =
      rewardObj && typeof rewardObj.xpReward === 'number' && Number.isFinite(rewardObj.xpReward)
        ? Math.max(0, rewardObj.xpReward)
        : 0

    dedupMap.set(id, {
      id,
      category: raw.category as QuestCategory,
      difficulty: raw.difficulty as QuestDifficulty,
      status: raw.status,
      estMinutes: raw.estMinutes,
      actualMinutes,
      effortFeedback,
      acceptedAtMs,
      startedAtMs: parseFiniteTimestampMs(raw.startedAt),
      eventTsMs,
      suggestedDeadlineMs: parseFiniteTimestampMs(raw.suggestedDeadline),
      dateKey: new Date(eventTsMs).toISOString().slice(0, 10),
      cancelReasonCode: typeof lastCancelReason === 'string' ? lastCancelReason : undefined,
      rewardXp,
      rawRef: raw,
    })
  }

  const sortedQuests = [...dedupMap.values()].sort((a, b) =>
    a.eventTsMs !== b.eventTsMs ? a.eventTsMs - b.eventTsMs : a.id.localeCompare(b.id)
  )
  return {
    records: sortedQuests,
    ignoredMalformedCount,
    missingTimestampCount,
    missingTimestampByCategory,
    deduplicatedEventCount,
  }
}

function sanitizeProposals(rawProposals: readonly unknown[]): {
  records: SanitizedProposalRecord[]
  ignoredMalformedCount: number
  missingTimestampCount: number
  missingTimestampByCategory: Record<QuestCategory, number>
  deduplicatedEventCount: number
} {
  const dedupKeys = new Set<string>()
  const records: SanitizedProposalRecord[] = []
  const missingTimestampByCategory: Record<QuestCategory, number> = {
    study: 0,
    tft: 0,
    life: 0,
  }
  let ignoredMalformedCount = 0
  let missingTimestampCount = 0
  let deduplicatedEventCount = 0

  for (const raw of rawProposals) {
    if (!isPlainObject(raw) || hasForbiddenContent(raw)) {
      ignoredMalformedCount += 1
      continue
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
      ignoredMalformedCount += 1
      continue
    }

    const proposalId = raw.proposalId.trim()
    const transitions = Array.isArray(raw.transitionHistory) ? raw.transitionHistory : []
    if (transitions.length > 0) {
      let hadInvalidTransition = false
      for (const tr of transitions) {
        if (!isPlainObject(tr)) {
          ignoredMalformedCount += 1
          hadInvalidTransition = true
          break
        }
        const tsMs = parseFiniteTimestampMs(tr.at)
        if (tsMs === null) {
          missingTimestampCount += 1
          missingTimestampByCategory[raw.category as QuestCategory] += 1
          hadInvalidTransition = true
          break
        }
        const toStatus = typeof tr.to === 'string' ? tr.to : raw.status
        const reasonCode = typeof tr.reasonCode === 'string' ? tr.reasonCode : 'other'
        const dedupKey = `${proposalId}:${toStatus}:${tsMs}:${reasonCode}`
        if (dedupKeys.has(dedupKey)) {
          deduplicatedEventCount += 1
          continue
        }
        dedupKeys.add(dedupKey)
        records.push({
          proposalId,
          category: raw.category as QuestCategory,
          status: toStatus,
          estMinutes: raw.estMinutes,
          eventTsMs: tsMs,
          reasonCode,
          rawRef: raw,
        })
      }
      if (hadInvalidTransition) continue
      continue
    }

    const fallbackTs = parseFiniteTimestampMs(raw.updatedAt ?? raw.createdAt)
    if (fallbackTs === null) {
      missingTimestampCount += 1
      missingTimestampByCategory[raw.category as QuestCategory] += 1
      continue
    }
    const dedupKey = `${proposalId}:${raw.status}:${fallbackTs}:other`
    if (dedupKeys.has(dedupKey)) {
      deduplicatedEventCount += 1
      continue
    }
    dedupKeys.add(dedupKey)
    records.push({
      proposalId,
      category: raw.category as QuestCategory,
      status: raw.status,
      estMinutes: raw.estMinutes,
      eventTsMs: fallbackTs,
      reasonCode: 'other',
      rawRef: raw,
    })
  }

  records.sort((a, b) =>
    a.eventTsMs !== b.eventTsMs
      ? a.eventTsMs - b.eventTsMs
      : a.proposalId.localeCompare(b.proposalId)
  )
  return {
    records,
    ignoredMalformedCount,
    missingTimestampCount,
    missingTimestampByCategory,
    deduplicatedEventCount,
  }
}

function sanitizeXpEntries(rawEntries: readonly unknown[]): {
  records: SanitizedXpRecord[]
  ignoredMalformedCount: number
  missingTimestampCount: number
  missingTimestampByCategory: Record<QuestCategory, number>
  deduplicatedEventCount: number
} {
  const dedupMap = new Map<string, SanitizedXpRecord>()
  const missingTimestampByCategory: Record<QuestCategory, number> = {
    study: 0,
    tft: 0,
    life: 0,
  }
  let ignoredMalformedCount = 0
  let missingTimestampCount = 0
  let deduplicatedEventCount = 0

  for (const raw of rawEntries) {
    if (!isPlainObject(raw) || hasForbiddenContent(raw)) {
      ignoredMalformedCount += 1
      continue
    }
    if (
      typeof raw.entryId !== 'string' ||
      !raw.entryId.trim() ||
      typeof raw.questId !== 'string' ||
      !raw.questId.trim() ||
      typeof raw.category !== 'string' ||
      !VALID_CATEGORY_SET.has(raw.category) ||
      typeof raw.deltaXp !== 'number' ||
      !Number.isSafeInteger(raw.deltaXp) ||
      (raw.entryType !== 'quest_completion' && raw.entryType !== 'correction')
    ) {
      ignoredMalformedCount += 1
      continue
    }
    const tsMs = parseFiniteTimestampMs(raw.createdAt)
    if (tsMs === null || typeof raw.dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.dateKey)) {
      missingTimestampCount += 1
      missingTimestampByCategory[raw.category as QuestCategory] += 1
      continue
    }
    const entryId = raw.entryId.trim()
    if (dedupMap.has(entryId)) {
      deduplicatedEventCount += 1
      continue
    }
    dedupMap.set(entryId, {
      entryId,
      questId: raw.questId.trim(),
      category: raw.category as QuestCategory,
      entryType: raw.entryType,
      deltaXp: raw.deltaXp,
      dateKey: raw.dateKey,
      tsMs,
    })
  }

  const sortedXp = [...dedupMap.values()].sort((a, b) =>
    a.tsMs !== b.tsMs ? a.tsMs - b.tsMs : a.entryId.localeCompare(b.entryId)
  )
  return {
    records: sortedXp,
    ignoredMalformedCount,
    missingTimestampCount,
    missingTimestampByCategory,
    deduplicatedEventCount,
  }
}

function buildCategoryInsights(params: {
  category: QuestCategory
  questsInCat: readonly SanitizedQuestRecord[]
  proposalsInCat: readonly SanitizedProposalRecord[]
  xpInCat: readonly SanitizedXpRecord[]
  adaptive: AdaptiveDifficultyRecommendation
  timeWindow: InsightTimeWindow
  startMs: number
  endMs: number
  generatedAt: string
  missingTimestampCount: number
  ignoredMalformedCount: number
  deduplicatedEventCount: number
  xpLedgerExplicitlyProvided: boolean
}): CategoryProgressSummary {
  const {
    category,
    questsInCat,
    proposalsInCat,
    xpInCat,
    adaptive,
    timeWindow,
    startMs,
    endMs,
    generatedAt,
    missingTimestampCount,
    ignoredMalformedCount,
    deduplicatedEventCount,
    xpLedgerExplicitlyProvided,
  } = params

  const questsInWindow = questsInCat.filter(
    (q) => q.eventTsMs >= startMs && q.eventTsMs <= endMs
  )
  const xpInWindow = xpInCat.filter(
    (x) => x.tsMs >= startMs && x.tsMs <= endMs
  )
  const proposalsInWindow = proposalsInCat.filter(
    (p) => p.eventTsMs >= startMs && p.eventTsMs <= endMs
  )

  const completedInWindow = questsInWindow.filter((q) => q.status === 'completed')
  const resolvedInWindow = questsInWindow.filter(
    (q) => q.status === 'completed' || q.status === 'cancelled' || q.status === 'expired'
  )

  const xpByQuestId = new Map<string, number>()
  for (const x of xpInWindow) {
    xpByQuestId.set(x.questId, (xpByQuestId.get(x.questId) ?? 0) + x.deltaXp)
  }

  const enforceVerifiedXpLedger = xpLedgerExplicitlyProvided || xpInWindow.length > 0
  const unverifiedXpQuestCount = enforceVerifiedXpLedger
    ? completedInWindow.filter((q) => !xpByQuestId.has(q.id)).length
    : 0
  const getQuestXp = (q: SanitizedQuestRecord): number => {
    if (enforceVerifiedXpLedger) {
      return Math.max(0, xpByQuestId.get(q.id) ?? 0)
    }
    return q.rewardXp
  }

  const verifiedXpInWindow = xpInWindow.reduce((sum, x) => sum + x.deltaXp, 0)

  const sevenDaysStartMs = endMs - 7 * DAY_MS
  const distinctActiveDays7d = new Set(
    completedInWindow
      .filter((q) => q.eventTsMs >= sevenDaysStartMs)
      .map((q) => q.dateKey)
  ).size
  const distinctActiveDaysInWindow = new Set(
    completedInWindow.map((q) => q.dateKey)
  ).size

  const sourceQuestIds = questsInWindow.map((q) => q.id).sort()
  const sourceProposalIds = [...new Set(proposalsInWindow.map((p) => p.proposalId))].sort()
  const sourceXpEntryIds = xpInWindow.map((x) => x.entryId).sort()
  const baseQuality = {
    ignoredMalformedCount,
    missingTimestampCount,
    deduplicatedEventCount,
    causalInferenceAllowed: false as const,
  }

  // 1. Progress Trend Insight (recent half vs prior half)
  const midMs = endMs - Math.floor(timeWindow.windowDays / 2) * DAY_MS
  const priorCompleted = completedInWindow.filter((q) => q.eventTsMs < midMs)
  const recentCompleted = completedInWindow.filter((q) => q.eventTsMs >= midMs)
  const priorXp = priorCompleted.reduce((s, q) => s + getQuestXp(q), 0)
  const recentXp = recentCompleted.reduce((s, q) => s + getQuestXp(q), 0)

  let trendInsight: ProgressInsight
  if (completedInWindow.length < 3) {
    trendInsight = {
      insightId: makeStableInsightId(category, 'progress_trend', timeWindow.windowDays),
      kind: 'progress_trend',
      category,
      status: 'insufficient_data',
      confidence: roundTo(clamp(0.15 + completedInWindow.length * 0.08, 0.15, 0.35), 2),
      reasoningCode: 'TREND_INSUFFICIENT_SAMPLES',
      summary: `[${category.toUpperCase()}] Chưa đủ 3 Quest hoàn thành hợp lệ trong ${timeWindow.windowDays} ngày để kết luận xu hướng tiến độ.`,
      evidence: {
        ...baseQuality,
        sourceQuestIds: completedInWindow.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds,
        metrics: {
          completedCountInWindow: completedInWindow.length,
          priorHalfCompleted: priorCompleted.length,
          recentHalfCompleted: recentCompleted.length,
          priorHalfXp: priorXp,
          recentHalfXp: recentXp,
        },
      },
      timeWindow,
      generatedAt,
    }
  } else {
    const priorScore = priorCompleted.length + priorXp / 100
    const recentScore = recentCompleted.length + recentXp / 100
    const isUpward =
      priorScore === 0
        ? recentScore > 0
        : recentScore > priorScore * 1.25 && recentCompleted.length >= priorCompleted.length
    const isDownward =
      priorCompleted.length >= 2 && recentScore < priorScore * 0.75

    const trendStatus: InsightStatus =
      missingTimestampCount > 0 || unverifiedXpQuestCount > 0
        ? 'low_confidence'
        : 'supported'
    const trendConfidence = roundTo(
      clamp(
        (trendStatus === 'low_confidence' ? 0.55 : 0.72) +
          Math.min(0.2, (completedInWindow.length - 3) * 0.04),
        0.4,
        0.94
      ),
      2
    )

    let reasoningCode: string
    let summary: string
    let recommendation: InsightRecommendation | undefined

    if (isUpward) {
      reasoningCode = 'TREND_UPWARD'
      summary = `[${category.toUpperCase()}] Nhịp độ hoàn thành và XP giai đoạn gần đây tăng so với nửa đầu cửa sổ (${recentCompleted.length} vs ${priorCompleted.length} Quest; ${recentXp} vs ${priorXp} XP).`
    } else if (isDownward) {
      const protectedByContext =
        adaptive.returningFromBreak ||
        adaptive.signalCounts.timeScarcityCount >= 1 ||
        adaptive.signalCounts.priorityOrRelevanceShiftCount >= 1
      reasoningCode = protectedByContext
        ? 'TREND_DOWNWARD_TIME_OR_BREAK_GUARDED'
        : 'TREND_DOWNWARD_OBSERVED'
      summary = protectedByContext
        ? `[${category.toUpperCase()}] Số lượng hoàn thành gần đây giảm (${recentCompleted.length} vs ${priorCompleted.length} Quest) trong bối cảnh có nghỉ ngơi, thiếu thời gian hoặc đổi ưu tiên — không đánh giá là tụt năng lực.`
        : `[${category.toUpperCase()}] Số Quest hoàn thành nửa gần nhất giảm nhẹ (${recentCompleted.length} vs ${priorCompleted.length} Quest). Có thể bắt đầu lại với 1 phiên ngắn nếu muốn giữ nhịp.`
      recommendation = {
        actionCode: 'SMALL_RESTART_SESSION',
        summary: `Chọn 1 Quest ${category} ngắn <= ${Math.min(25, adaptive.recommendedMaxMinutes)} phút để nối lại nhịp nhẹ nhàng.`,
        suggestedMaxMinutes: Math.min(25, adaptive.recommendedMaxMinutes),
        targetCategory: category,
      }
    } else {
      reasoningCode = 'TREND_STEADY'
      summary = `[${category.toUpperCase()}] Tiến độ duy trì ổn định trong ${timeWindow.windowDays} ngày (${recentCompleted.length} vs ${priorCompleted.length} Quest; tổng ${verifiedXpInWindow} XP).`
    }

    trendInsight = {
      insightId: makeStableInsightId(category, 'progress_trend', timeWindow.windowDays),
      kind: 'progress_trend',
      category,
      status: trendStatus,
      confidence: trendConfidence,
      reasoningCode,
      summary,
      evidence: {
        ...baseQuality,
        sourceQuestIds: completedInWindow.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds,
        metrics: {
          completedCountInWindow: completedInWindow.length,
          priorHalfCompleted: priorCompleted.length,
          recentHalfCompleted: recentCompleted.length,
          priorHalfXp: priorXp,
          recentHalfXp: recentXp,
          verifiedXpInWindow,
          unverifiedXpQuestCount,
        },
      },
      timeWindow,
      generatedAt,
      ...(recommendation ? { recommendation } : {}),
    }
  }

  // 2. Completion Consistency Insight (never equates raw volume with capability)
  const completionRate =
    resolvedInWindow.length > 0
      ? roundTo(completedInWindow.length / resolvedInWindow.length, 2)
      : null
  const easyCompletedCount = completedInWindow.filter(
    (q) => q.difficulty === 'easy'
  ).length
  const normalPlusCompletedCount =
    completedInWindow.length - easyCompletedCount

  let consistencyInsight: ProgressInsight
  if (resolvedInWindow.length < 3 && !adaptive.returningFromBreak) {
    consistencyInsight = {
      insightId: makeStableInsightId(
        category,
        'completion_consistency',
        timeWindow.windowDays
      ),
      kind: 'completion_consistency',
      category,
      status: 'insufficient_data',
      confidence: 0.25,
      reasoningCode: 'CONSISTENCY_INSUFFICIENT_DATA',
      summary: `[${category.toUpperCase()}] Chưa đủ 3 Quest đã kết thúc trong ${timeWindow.windowDays} ngày để đánh giá độ đều đặn.`,
      evidence: {
        ...baseQuality,
        sourceQuestIds,
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          resolvedCountInWindow: resolvedInWindow.length,
          completedCountInWindow: completedInWindow.length,
          distinctActiveDays7d,
          separatesVolumeFromSkill: true,
        },
      },
      timeWindow,
      generatedAt,
    }
  } else {
    let reasoningCode: string
    let summary: string
    if (adaptive.returningFromBreak) {
      reasoningCode = 'CONSISTENCY_PAUSED_NO_PENALTY'
      summary = `[${category.toUpperCase()}] Đang trong quãng nghỉ >= 7 ngày: nhịp độ tạm dừng tự nhiên, không trừ điểm và không đánh đồng số lượng Quest với năng lực.`
    } else if (distinctActiveDays7d >= 4) {
      reasoningCode = 'CONSISTENCY_STEADY_RHYTHM'
      summary = `[${category.toUpperCase()}] Nhịp độ đều đặn (${distinctActiveDays7d} ngày hoạt động trong 7 ngày qua, tỷ lệ hoàn thành ${Math.round((completionRate ?? 0) * 100)}%). Số lượng hoàn thành phản ánh sự đều đặn, tách biệt với bậc độ khó kỹ năng.`
    } else {
      reasoningCode = 'CONSISTENCY_LIGHT_RHYTHM'
      summary = `[${category.toUpperCase()}] Nhịp độ nhẹ (${distinctActiveDaysInWindow} ngày có hoạt động trong ${timeWindow.windowDays} ngày, tỷ lệ hoàn thành ${Math.round((completionRate ?? 0) * 100)}%).`
    }

    consistencyInsight = {
      insightId: makeStableInsightId(
        category,
        'completion_consistency',
        timeWindow.windowDays
      ),
      kind: 'completion_consistency',
      category,
      status: missingTimestampCount > 0 ? 'low_confidence' : 'supported',
      confidence: roundTo(missingTimestampCount > 0 ? 0.58 : 0.78, 2),
      reasoningCode,
      summary,
      evidence: {
        ...baseQuality,
        sourceQuestIds,
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          resolvedCountInWindow: resolvedInWindow.length,
          completedCountInWindow: completedInWindow.length,
          completionRate: completionRate ?? 0,
          distinctActiveDays7d,
          distinctActiveDaysInWindow,
          easyCompletedCount,
          normalPlusCompletedCount,
          separatesVolumeFromSkill: true,
        },
      },
      timeWindow,
      generatedAt,
    }
  }

  // 3. Effort & Actual Time Insight
  const withActual = completedInWindow.filter(
    (q) => q.actualMinutes !== undefined && q.actualMinutes > 0
  )
  const withFeedback = completedInWindow.filter(
    (q) => q.effortFeedback !== undefined
  )
  const avgEstMinutes =
    completedInWindow.length > 0
      ? roundTo(
          completedInWindow.reduce((s, q) => s + q.estMinutes, 0) /
            completedInWindow.length,
          1
        )
      : 0

  let effortInsight: ProgressInsight
  if (completedInWindow.length < 3) {
    effortInsight = {
      insightId: makeStableInsightId(category, 'effort_and_duration', timeWindow.windowDays),
      kind: 'effort_and_duration',
      category,
      status: 'insufficient_data',
      confidence: 0.2,
      reasoningCode: 'EFFORT_INSUFFICIENT_SAMPLES',
      summary: `[${category.toUpperCase()}] Chưa đủ dữ liệu hoàn thành để đánh giá thời lượng và nỗ lực thực tế.`,
      evidence: {
        ...baseQuality,
        sourceQuestIds: completedInWindow.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          completedCountInWindow: completedInWindow.length,
          actualMinutesSampleCount: withActual.length,
          feedbackSampleCount: withFeedback.length,
        },
      },
      timeWindow,
      generatedAt,
    }
  } else if (withActual.length < 3) {
    effortInsight = {
      insightId: makeStableInsightId(category, 'effort_and_duration', timeWindow.windowDays),
      kind: 'effort_and_duration',
      category,
      status: 'low_confidence',
      confidence: roundTo(clamp(0.38 + (withActual.length + withFeedback.length) * 0.06, 0.38, 0.58), 2),
      reasoningCode: 'EFFORT_MISSING_OPTIONAL_FEEDBACK',
      summary: `[${category.toUpperCase()}] Có ${completedInWindow.length} Quest hoàn thành (trung bình ước lượng ${avgEstMinutes} phút), nhưng thiếu tối thiểu 3 phản hồi thời gian thực tế nên chỉ giữ mức tin cậy thấp.`,
      evidence: {
        ...baseQuality,
        sourceQuestIds: completedInWindow.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          completedCountInWindow: completedInWindow.length,
          avgEstMinutes,
          actualMinutesSampleCount: withActual.length,
          feedbackSampleCount: withFeedback.length,
        },
      },
      timeWindow,
      generatedAt,
    }
  } else {
    const ratios = withActual.map((q) => (q.actualMinutes as number) / q.estMinutes)
    const medianRatio = roundTo(median(ratios), 2)
    const avgActualMinutes = roundTo(
      withActual.reduce((s, q) => s + (q.actualMinutes as number), 0) /
        withActual.length,
      1
    )

    let reasoningCode = 'EFFORT_ALIGNED_WITH_EST'
    let summary = `[${category.toUpperCase()}] Thời lượng thực tế khớp khá sát với ước lượng (tỷ lệ trung vị ${medianRatio}x, trung bình ${avgActualMinutes} phút).`
    let recommendation: InsightRecommendation | undefined

    if (medianRatio > 1.25) {
      reasoningCode = 'EFFORT_TAKES_LONGER_THAN_EST'
      const smallerMinutes = Math.max(15, Math.min(30, Math.round(avgEstMinutes * 0.7)))
      summary = `[${category.toUpperCase()}] Thực tế thường dài hơn dự kiến (${medianRatio}x; thực tế TB ${avgActualMinutes} phút vs ước lượng ${avgEstMinutes} phút).`
      recommendation = {
        actionCode: 'REDUCE_ESTIMATED_SCOPE',
        summary: `Ưu tiên Quest nhỏ quanh <= ${smallerMinutes} phút hoặc cộng thêm đệm thời gian khi lên kế hoạch.`,
        suggestedMaxMinutes: smallerMinutes,
        targetCategory: category,
      }
    } else if (medianRatio < 0.78) {
      reasoningCode = 'EFFORT_FASTER_THAN_EST'
      summary = `[${category.toUpperCase()}] Hoàn thành nhanh hơn thời lượng dự kiến (${medianRatio}x; thực tế TB ${avgActualMinutes} phút).`
    }

    effortInsight = {
      insightId: makeStableInsightId(category, 'effort_and_duration', timeWindow.windowDays),
      kind: 'effort_and_duration',
      category,
      status: missingTimestampCount > 0 ? 'low_confidence' : 'supported',
      confidence: roundTo(missingTimestampCount > 0 ? 0.6 : 0.85, 2),
      reasoningCode,
      summary,
      evidence: {
        ...baseQuality,
        sourceQuestIds: withActual.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          completedCountInWindow: completedInWindow.length,
          actualMinutesSampleCount: withActual.length,
          feedbackSampleCount: withFeedback.length,
          avgEstMinutes,
          avgActualMinutes,
          medianActualToEstRatio: medianRatio,
        },
      },
      timeWindow,
      generatedAt,
      ...(recommendation ? { recommendation } : {}),
    }
  }

  // 4. Difficulty Progression Insight (powered directly by AI-4.4B)
  let difficultyStatus: InsightStatus
  if (adaptive.direction === 'insufficient_data') {
    difficultyStatus = 'insufficient_data'
  } else if (
    missingTimestampCount > 0 ||
    adaptive.confidence < 0.62 ||
    adaptive.signalCounts.missingFeedbackCount >
      Math.floor(adaptive.signalCounts.completedCount / 2)
  ) {
    difficultyStatus = 'low_confidence'
  } else {
    difficultyStatus = 'supported'
  }

  let diffReasoningCode: string
  if (adaptive.direction === 'insufficient_data') {
    diffReasoningCode = 'DIFFICULTY_INSUFFICIENT_SAMPLES'
  } else if (adaptive.returningFromBreak) {
    diffReasoningCode = 'DIFFICULTY_BREAK_PRESERVED'
  } else if (adaptive.cooldownActive) {
    diffReasoningCode = 'DIFFICULTY_COOLDOWN_ACTIVE'
  } else if (adaptive.direction === 'increase') {
    diffReasoningCode = 'DIFFICULTY_STEP_UP_READY'
  } else if (adaptive.direction === 'decrease') {
    diffReasoningCode = 'DIFFICULTY_STEP_DOWN_RECOMMENDED'
  } else {
    diffReasoningCode = 'DIFFICULTY_MAINTAIN_BALANCED'
  }

  const difficultyInsight: ProgressInsight = {
    insightId: makeStableInsightId(
      category,
      'difficulty_progression',
      timeWindow.windowDays
    ),
    kind: 'difficulty_progression',
    category,
    status: difficultyStatus,
    confidence: adaptive.confidence,
    reasoningCode: diffReasoningCode,
    summary: adaptive.explanation,
    evidence: {
      ...baseQuality,
      sourceQuestIds,
      sourceProposalIds,
      sourceXpEntryIds: [],
      metrics: {
        currentDifficulty: adaptive.currentDifficulty,
        recommendedDifficulty: adaptive.recommendedDifficulty,
        direction: adaptive.direction,
        emaScore: adaptive.emaScore,
        evidenceSampleSize: adaptive.evidenceSampleSize,
        cooldownActive: adaptive.cooldownActive,
        returningFromBreak: adaptive.returningFromBreak,
      },
    },
    timeWindow,
    generatedAt,
    ...(adaptive.direction === 'increase' || adaptive.direction === 'decrease'
      ? {
          recommendation: {
            actionCode:
              adaptive.direction === 'increase'
                ? 'ADOPT_NEXT_DIFFICULTY_STEP'
                : 'STEP_DOWN_FOR_SUSTAINABILITY',
            summary: `Có thể chọn độ khó gợi ý "${adaptive.recommendedDifficulty}" cho phiên ${category} tiếp theo (tối đa <= ${adaptive.recommendedMaxMinutes} phút).`,
            suggestedMaxMinutes: adaptive.recommendedMaxMinutes,
            targetCategory: category,
          },
        }
      : {}),
  }

  // 5. Stagnation Check (strict minimum threshold & non-punitive guards)
  const stalledActiveCount = questsInCat.filter((q) => {
    if (q.status !== 'accepted' && q.status !== 'in_progress') return false
    const overdueDeadline =
      q.suggestedDeadlineMs !== null && q.suggestedDeadlineMs < endMs
    const acceptedTooLong = q.status === 'accepted' && endMs - q.acceptedAtMs > 5 * DAY_MS
    return overdueDeadline || acceptedTooLong
  }).length

  const totalValidCategoryEvents = questsInWindow.length + proposalsInWindow.length
  const frictionFailures =
    adaptive.signalCounts.tooHardOrCancelledCount + adaptive.signalCounts.clarityCount

  let stagnationInsight: ProgressInsight
  if (totalValidCategoryEvents < 3) {
    stagnationInsight = {
      insightId: makeStableInsightId(category, 'stagnation_check', timeWindow.windowDays),
      kind: 'stagnation_check',
      category,
      status: 'insufficient_data',
      confidence: 0.2,
      reasoningCode: 'STAGNATION_GUARDED_INSUFFICIENT_DATA',
      summary: `[${category.toUpperCase()}] Chưa đủ ngưỡng mẫu (>= 3 sự kiện) nên không kết luận chững tiến độ.`,
      evidence: {
        ...baseQuality,
        sourceQuestIds,
        sourceProposalIds,
        sourceXpEntryIds: [],
        metrics: {
          stagnationDetected: false,
          totalValidCategoryEvents,
          stalledActiveCount,
        },
      },
      timeWindow,
      generatedAt,
    }
  } else if (adaptive.returningFromBreak) {
    stagnationInsight = {
      insightId: makeStableInsightId(category, 'stagnation_check', timeWindow.windowDays),
      kind: 'stagnation_check',
      category,
      status: 'supported',
      confidence: 0.78,
      reasoningCode: 'STAGNATION_PROTECTED_BY_BREAK',
      summary: `[${category.toUpperCase()}] Đang trong quãng nghỉ >= 7 ngày nên không xem là chững lại; có thể khởi động lại bằng 1 phiên ngắn.`,
      evidence: {
        ...baseQuality,
        sourceQuestIds,
        sourceProposalIds,
        sourceXpEntryIds: [],
        metrics: {
          stagnationDetected: false,
          returningFromBreak: true,
          stalledActiveCount,
        },
      },
      timeWindow,
      generatedAt,
      recommendation: {
        actionCode: 'GENTLE_REENTRY_MICRO_QUEST',
        summary: `Nếu muốn bắt đầu lại, ưu tiên 1 Quest ${category} mức nhẹ <= 25 phút.`,
        suggestedMaxMinutes: 25,
        targetCategory: category,
      },
    }
  } else {
    const pureShiftOrTime =
      stalledActiveCount < 2 &&
      adaptive.signalCounts.tooHardOrCancelledCount === 0 &&
      (adaptive.signalCounts.timeScarcityCount > 0 ||
        adaptive.signalCounts.priorityOrRelevanceShiftCount > 0 ||
        adaptive.signalCounts.neutralRejectionCount > 0)

    const stagnationDetected =
      !pureShiftOrTime &&
      (stalledActiveCount >= 2 ||
        (recentCompleted.length === 0 && frictionFailures >= 2))

    if (pureShiftOrTime && !stagnationDetected) {
      stagnationInsight = {
        insightId: makeStableInsightId(category, 'stagnation_check', timeWindow.windowDays),
        kind: 'stagnation_check',
        category,
        status: missingTimestampCount > 0 ? 'low_confidence' : 'supported',
        confidence: roundTo(missingTimestampCount > 0 ? 0.55 : 0.75, 2),
        reasoningCode: 'STAGNATION_PROTECTED_BY_EXTERNAL_OR_PRIORITY',
        summary: `[${category.toUpperCase()}] Không ghi nhận dấu hiệu chững kỹ năng: các lần hoãn/từ chối phản ánh yếu tố thời gian hoặc đổi ưu tiên.`,
        evidence: {
          ...baseQuality,
          sourceQuestIds,
          sourceProposalIds,
          sourceXpEntryIds: [],
          metrics: {
            stagnationDetected: false,
            timeScarcityCount: adaptive.signalCounts.timeScarcityCount,
            priorityOrRelevanceShiftCount:
              adaptive.signalCounts.priorityOrRelevanceShiftCount,
            neutralRejectionCount: adaptive.signalCounts.neutralRejectionCount,
          },
        },
        timeWindow,
        generatedAt,
      }
    } else if (stagnationDetected) {
      stagnationInsight = {
        insightId: makeStableInsightId(category, 'stagnation_check', timeWindow.windowDays),
        kind: 'stagnation_check',
        category,
        status: missingTimestampCount > 0 ? 'low_confidence' : 'supported',
        confidence: roundTo(missingTimestampCount > 0 ? 0.58 : 0.78, 2),
        reasoningCode: 'STAGNATION_STALLED_EXECUTION_DETECTED',
        summary: `[${category.toUpperCase()}] Có dấu hiệu chậm nhịp thực thi (${stalledActiveCount} Quest tồn đọng lâu và ${frictionFailures} tín hiệu quá khó/chưa rõ).`,
        evidence: {
          ...baseQuality,
          sourceQuestIds,
          sourceProposalIds,
          sourceXpEntryIds: [],
          metrics: {
            stagnationDetected: true,
            stalledActiveCount,
            frictionFailures,
            recentHalfCompleted: recentCompleted.length,
          },
        },
        timeWindow,
        generatedAt,
        recommendation: {
          actionCode: 'SPLIT_TO_MICRO_QUEST',
          summary: `Thử tách 1 Quest ${category} đang treo thành phiên nhỏ 15–20 phút với 1 tiêu chí đầu ra rõ ràng.`,
          suggestedMaxMinutes: 20,
          targetCategory: category,
        },
      }
    } else {
      stagnationInsight = {
        insightId: makeStableInsightId(category, 'stagnation_check', timeWindow.windowDays),
        kind: 'stagnation_check',
        category,
        status: missingTimestampCount > 0 ? 'low_confidence' : 'supported',
        confidence: roundTo(missingTimestampCount > 0 ? 0.6 : 0.8, 2),
        reasoningCode: 'STAGNATION_NONE_DETECTED',
        summary: `[${category.toUpperCase()}] Không có dấu hiệu chững lại bất thường trong ${timeWindow.windowDays} ngày qua.`,
        evidence: {
          ...baseQuality,
          sourceQuestIds,
          sourceProposalIds,
          sourceXpEntryIds: [],
          metrics: {
            stagnationDetected: false,
            stalledActiveCount,
            completedCountInWindow: completedInWindow.length,
          },
        },
        timeWindow,
        generatedAt,
      }
    }
  }

  return {
    category,
    adaptiveRecommendation: adaptive,
    completedCountInWindow: completedInWindow.length,
    resolvedCountInWindow: resolvedInWindow.length,
    completionRateInWindow: completionRate,
    verifiedXpInWindow,
    distinctActiveDays7d,
    distinctActiveDaysInWindow,
    insights: [
      trendInsight,
      consistencyInsight,
      effortInsight,
      difficultyInsight,
      stagnationInsight,
    ],
  }
}

export function evaluateProgressIntelligence(
  input: ProgressIntelligenceInput
): ProgressIntelligenceReport {
  const windowDays =
    typeof input.windowDays === 'number' &&
    Number.isSafeInteger(input.windowDays) &&
    input.windowDays >= 7 &&
    input.windowDays <= 90
      ? input.windowDays
      : DEFAULT_WINDOW_DAYS

  const nowMs =
    input.nowIso !== undefined
      ? parseFiniteTimestampMs(input.nowIso) ?? Date.now()
      : Date.now()
  const endMs = nowMs
  const startMs = endMs - windowDays * DAY_MS
  const generatedAt = new Date(endMs).toISOString()
  const timeWindow: InsightTimeWindow = {
    startIso: new Date(startMs).toISOString(),
    endIso: generatedAt,
    windowDays,
  }

  const questsAudit = sanitizeQuests(Array.isArray(input.quests) ? input.quests : [])
  const proposalsAudit = sanitizeProposals(
    Array.isArray(input.proposals) ? input.proposals : []
  )
  const xpAudit = sanitizeXpEntries(
    Array.isArray(input.xpEntries) ? input.xpEntries : []
  )

  const totalIgnoredMalformed =
    questsAudit.ignoredMalformedCount +
    proposalsAudit.ignoredMalformedCount +
    xpAudit.ignoredMalformedCount
  const totalMissingTimestamp =
    questsAudit.missingTimestampCount +
    proposalsAudit.missingTimestampCount +
    xpAudit.missingTimestampCount
  const totalDeduplicated =
    questsAudit.deduplicatedEventCount +
    proposalsAudit.deduplicatedEventCount +
    xpAudit.deduplicatedEventCount

  const categorySummaries = {} as Record<QuestCategory, CategoryProgressSummary>

  for (const cat of QUEST_CATEGORIES_LIST) {
    const questsInCat = questsAudit.records.filter((q) => q.category === cat)
    const proposalsInCat = proposalsAudit.records.filter((p) => p.category === cat)
    const uniqueRawProposalsInCat = [...new Set(proposalsInCat.map((p) => p.rawRef))]
    const xpInCat = xpAudit.records.filter((x) => x.category === cat)
    const catMissingTimestamps =
      questsAudit.missingTimestampByCategory[cat] +
      proposalsAudit.missingTimestampByCategory[cat] +
      xpAudit.missingTimestampByCategory[cat]

    const adaptive = evaluateCategoryAdaptiveDifficulty({
      category: cat,
      quests: questsInCat.map((q) => q.rawRef),
      proposals: uniqueRawProposalsInCat,
      skillProgress: input.rpgProfile?.skills?.[cat] ?? null,
      openTasks: input.openTasks,
      userChosenDifficulty: input.userChosenDifficultyByCategory?.[cat],
      baselineDifficulty: input.baselineDifficultyByCategory?.[cat],
      lastAdjustmentAtIso: input.lastAdjustmentAtIsoByCategory?.[cat],
      nowIso: generatedAt,
      policy: input.adaptivePolicy,
    })

    categorySummaries[cat] = buildCategoryInsights({
      category: cat,
      questsInCat,
      proposalsInCat,
      xpInCat,
      adaptive,
      timeWindow,
      startMs,
      endMs,
      generatedAt,
      missingTimestampCount: catMissingTimestamps,
      ignoredMalformedCount: totalIgnoredMalformed,
      deduplicatedEventCount: totalDeduplicated,
      xpLedgerExplicitlyProvided: input.xpEntries !== undefined,
    })
  }

  // Overall Insight 1: Cross-Category Balance (never assigns higher importance or failure to low share)
  const windowQuests = questsAudit.records.filter(
    (q) => q.eventTsMs >= startMs && q.eventTsMs <= endMs
  )
  const windowCompleted = windowQuests.filter((q) => q.status === 'completed')
  const totalCompleted = windowCompleted.length
  const countsByCat: Record<QuestCategory, number> = {
    study: categorySummaries.study.completedCountInWindow,
    tft: categorySummaries.tft.completedCountInWindow,
    life: categorySummaries.life.completedCountInWindow,
  }

  const globalQuality = {
    ignoredMalformedCount: totalIgnoredMalformed,
    missingTimestampCount: totalMissingTimestamp,
    deduplicatedEventCount: totalDeduplicated,
    causalInferenceAllowed: false as const,
  }

  let balanceInsight: ProgressInsight
  if (totalCompleted < 3) {
    balanceInsight = {
      insightId: makeStableInsightId('overall', 'cross_category_balance', windowDays),
      kind: 'cross_category_balance',
      category: 'overall',
      status: 'insufficient_data',
      confidence: 0.2,
      reasoningCode: 'BALANCE_INSUFFICIENT_DATA',
      summary: `Chưa đủ tối thiểu 3 Quest hoàn thành trong ${windowDays} ngày để quan sát phân bổ giữa Study, TFT và Life.`,
      evidence: {
        ...globalQuality,
        sourceQuestIds: windowCompleted.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          totalCompletedInWindow: totalCompleted,
          studyCompleted: countsByCat.study,
          tftCompleted: countsByCat.tft,
          lifeCompleted: countsByCat.life,
        },
      },
      timeWindow,
      generatedAt,
    }
  } else {
    const shares: Record<QuestCategory, number> = {
      study: roundTo(countsByCat.study / totalCompleted, 2),
      tft: roundTo(countsByCat.tft / totalCompleted, 2),
      life: roundTo(countsByCat.life / totalCompleted, 2),
    }
    const maxShare = Math.max(shares.study, shares.tft, shares.life)
    const zeroCats = QUEST_CATEGORIES_LIST.filter((c) => countsByCat[c] === 0)
    const isConcentrated = totalCompleted >= 4 && maxShare >= 0.8 && zeroCats.length > 0

    balanceInsight = {
      insightId: makeStableInsightId('overall', 'cross_category_balance', windowDays),
      kind: 'cross_category_balance',
      category: 'overall',
      status: totalMissingTimestamp > 0 ? 'low_confidence' : 'supported',
      confidence: roundTo(totalMissingTimestamp > 0 ? 0.58 : 0.82, 2),
      reasoningCode: isConcentrated
        ? 'BALANCE_CONCENTRATED_NEUTRAL'
        : 'BALANCE_WITHIN_NORMAL_VARIANCE',
      summary: isConcentrated
        ? `Phân bổ hoàn thành đang tập trung chủ yếu (${Math.round(maxShare * 100)}%) vào một lĩnh vực (Study: ${countsByCat.study}, TFT: ${countsByCat.tft}, Life: ${countsByCat.life}). Đây chỉ là quan sát phân bổ thời gian, không đánh giá lĩnh vực nào quan trọng hơn hay coi mảng ít làm là thất bại.`
        : `Phân bổ hoạt động giữa các lĩnh vực hiện cân đối theo nhịp cá nhân (Study: ${countsByCat.study}, TFT: ${countsByCat.tft}, Life: ${countsByCat.life}).`,
      evidence: {
        ...globalQuality,
        sourceQuestIds: windowCompleted.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          totalCompletedInWindow: totalCompleted,
          studyCompleted: countsByCat.study,
          tftCompleted: countsByCat.tft,
          lifeCompleted: countsByCat.life,
          studyShare: shares.study,
          tftShare: shares.tft,
          lifeShare: shares.life,
        },
      },
      timeWindow,
      generatedAt,
      ...(isConcentrated && zeroCats[0]
        ? {
            recommendation: {
              actionCode: 'OPTIONAL_LIGHT_BALANCE_SESSION',
              summary: `Nếu phù hợp với ưu tiên hiện tại, có thể thêm 1 phiên nhẹ 15–20 phút cho ${zeroCats[0].toUpperCase()}.`,
              suggestedMaxMinutes: 20,
              targetCategory: zeroCats[0],
            },
          }
        : {}),
    }
  }

  // Overall Insight 2: Activity Pattern Correlation (observational co-occurrence only, never causal)
  const resolvedWindow = windowQuests.filter(
    (q) => q.status === 'completed' || q.status === 'cancelled' || q.status === 'expired'
  )
  const shortQuests = resolvedWindow.filter((q) => q.estMinutes <= 30)
  const longQuests = resolvedWindow.filter((q) => q.estMinutes > 30)

  let correlationInsight: ProgressInsight
  if (
    resolvedWindow.length < 4 ||
    shortQuests.length < 2 ||
    longQuests.length < 2
  ) {
    correlationInsight = {
      insightId: makeStableInsightId('overall', 'activity_correlation', windowDays),
      kind: 'activity_correlation',
      category: 'overall',
      status: 'insufficient_data',
      confidence: 0.2,
      reasoningCode: 'CORRELATION_INSUFFICIENT_COMPARISON_SAMPLES',
      summary:
        'Chưa đủ mẫu đối chiếu giữa các nhóm thời lượng (cần >= 2 phiên <= 30p và >= 2 phiên > 30p) để ghi nhận tương quan quan sát.',
      evidence: {
        ...globalQuality,
        sourceQuestIds: resolvedWindow.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          resolvedCount: resolvedWindow.length,
          shortBucketCount: shortQuests.length,
          longBucketCount: longQuests.length,
        },
      },
      timeWindow,
      generatedAt,
    }
  } else {
    const shortRate =
      shortQuests.filter((q) => q.status === 'completed').length / shortQuests.length
    const longRate =
      longQuests.filter((q) => q.status === 'completed').length / longQuests.length
    const rateDiff = roundTo(shortRate - longRate, 2)

    let reasoningCode = 'CORRELATION_NO_STRONG_DURATION_PATTERN'
    let summary = `Quan sát dữ liệu lịch sử: tỷ lệ hoàn thành giữa phiên <= 30p (${Math.round(shortRate * 100)}%) và > 30p (${Math.round(longRate * 100)}%) không chênh lệch đáng kể (chỉ là tương quan mô tả, không kết luận nhân quả).`
    let recommendation: InsightRecommendation | undefined

    if (rateDiff >= 0.2) {
      reasoningCode = 'CORRELATION_SHORT_SESSIONS_HIGHER_RATE'
      summary = `Quan sát dữ liệu lịch sử cho thấy các phiên <= 30 phút đi kèm tỷ lệ hoàn thành cao hơn (${Math.round(shortRate * 100)}% vs ${Math.round(longRate * 100)}%). Đây chỉ là tương quan thống kê quan sát được, không kết luận quan hệ nhân quả.`
      recommendation = {
        actionCode: 'CONSIDER_MODULAR_STEPS',
        summary:
          'Quan sát tương quan cho thấy các phiên ngắn hơn đi cùng tỷ lệ hoàn thành cao hơn; có thể cân nhắc chia bước nhỏ nếu phù hợp, không suy luận quan hệ nhân quả.',
        targetCategory: 'overall',
      }
    } else if (rateDiff <= -0.2) {
      reasoningCode = 'CORRELATION_LONGER_SESSIONS_HIGHER_RATE'
      summary = `Quan sát dữ liệu lịch sử cho thấy các phiên > 30 phút đi kèm tỷ lệ hoàn thành cao hơn (${Math.round(longRate * 100)}% vs ${Math.round(shortRate * 100)}%). Đây chỉ là tương quan thống kê quan sát được, không kết luận quan hệ nhân quả.`
    }

    correlationInsight = {
      insightId: makeStableInsightId('overall', 'activity_correlation', windowDays),
      kind: 'activity_correlation',
      category: 'overall',
      status: totalMissingTimestamp > 0 ? 'low_confidence' : 'supported',
      confidence: roundTo(totalMissingTimestamp > 0 ? 0.55 : 0.74, 2),
      reasoningCode,
      summary,
      evidence: {
        ...globalQuality,
        sourceQuestIds: resolvedWindow.map((q) => q.id),
        sourceProposalIds: [],
        sourceXpEntryIds: [],
        metrics: {
          shortBucketCount: shortQuests.length,
          longBucketCount: longQuests.length,
          shortCompletionRate: roundTo(shortRate, 2),
          longCompletionRate: roundTo(longRate, 2),
          rateDiff,
        },
      },
      timeWindow,
      generatedAt,
      ...(recommendation ? { recommendation } : {}),
    }
  }

  const overallInsights: readonly ProgressInsight[] = [
    balanceInsight,
    correlationInsight,
  ]
  const allInsights: readonly ProgressInsight[] = [
    ...categorySummaries.study.insights,
    ...categorySummaries.tft.insights,
    ...categorySummaries.life.insights,
    ...overallInsights,
  ]

  return {
    generatedAt,
    timeWindow,
    byCategory: categorySummaries,
    overallInsights,
    allInsights,
    dataQuality: {
      ignoredMalformedCount: totalIgnoredMalformed,
      missingTimestampCount: totalMissingTimestamp,
      deduplicatedEventCount: totalDeduplicated,
    },
  }
}

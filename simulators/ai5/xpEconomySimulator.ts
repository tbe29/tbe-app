/**
 * STANDALONE PRE-IMPLEMENTATION SYNTHETIC SIMULATOR FOR AI-5.
 * Strictly isolated from `src/` runtime production bundle, reads ZERO real Vault records,
 * performs ZERO IndexedDB writes, ZERO network/Gemini calls, and uses seeded determinism.
 */

import {
  acceptQuestProposal,
  BASE_XP_BY_DIFFICULTY,
  buildPersistedRpgProfile,
  buildRpgProfileFromLedger,
  buildValidatedQuestProposal,
  calculateQuestXpV1,
  completeQuest,
  DAILY_XP_CAP_V1,
  evaluateCompletionXpAward,
  evaluateEligibleAchievements,
  evaluateEligibleRewardUnlocks,
  evaluateSkillTree,
  evaluateUnlockedCosmeticRewards,
  MAX_SAME_TITLE_REWARDED_PER_DAY,
  presentProposalToUser,
  startQuest,
  XP_FORMULA_VERSION,
} from '../../src/domain/quest'
import type {
  AchievementId,
  Quest,
  QuestCategory,
  QuestDifficulty,
  XPEntry,
} from '../../src/domain/quest/questTypes'

export type ArchetypeId =
  | 'casual_learner'
  | 'consistent_learner'
  | 'intensive_learner'
  | 'specialist'
  | 'balanced_player'

export type CurveModelId =
  | 'existing_quadratic'
  | 'gentle_curve'
  | 'steeper_long_term'

export type SkillTreeOptionId =
  | 'option_a_linear_tiered'
  | 'option_b_core_branching_dag'
  | 'option_c_open_portfolio'

export interface ArchetypeSpec {
  readonly id: ArchetypeId
  readonly label: string
  readonly activeDayProbability: number
  readonly questsPerActiveDayRange: readonly [number, number]
  readonly categoryWeights: Readonly<Record<QuestCategory, number>>
  readonly difficultyWeights: Readonly<Record<QuestDifficulty, number>>
  readonly completionRate: number
  readonly deferProbability: number
  readonly sameTitleRepeatChance: number
  readonly scheduledBreakStarts?: readonly { readonly startDay: number; readonly lengthDays: number }[]
}

export const SYNTHETIC_ARCHETYPES: Readonly<Record<ArchetypeId, ArchetypeSpec>> = {
  casual_learner: {
    id: 'casual_learner',
    label: 'Casual Learner',
    activeDayProbability: 0.35,
    questsPerActiveDayRange: [1, 1],
    categoryWeights: { study: 0.45, tft: 0.25, life: 0.3 },
    difficultyWeights: { easy: 0.55, normal: 0.38, hard: 0.07, epic: 0.0 },
    completionRate: 0.78,
    deferProbability: 0.14,
    sameTitleRepeatChance: 0.1,
    scheduledBreakStarts: [
      { startDay: 18, lengthDays: 10 },
      { startDay: 110, lengthDays: 14 },
    ],
  },
  consistent_learner: {
    id: 'consistent_learner',
    label: 'Consistent Learner',
    activeDayProbability: 0.75,
    questsPerActiveDayRange: [1, 2],
    categoryWeights: { study: 0.5, tft: 0.2, life: 0.3 },
    difficultyWeights: { easy: 0.2, normal: 0.55, hard: 0.22, epic: 0.03 },
    completionRate: 0.9,
    deferProbability: 0.06,
    sameTitleRepeatChance: 0.15,
    scheduledBreakStarts: [{ startDay: 150, lengthDays: 7 }],
  },
  intensive_learner: {
    id: 'intensive_learner',
    label: 'Intensive Learner',
    activeDayProbability: 0.85,
    questsPerActiveDayRange: [3, 5],
    categoryWeights: { study: 0.6, tft: 0.25, life: 0.15 },
    difficultyWeights: { easy: 0.1, normal: 0.35, hard: 0.4, epic: 0.15 },
    completionRate: 0.86,
    deferProbability: 0.08,
    sameTitleRepeatChance: 0.35,
    scheduledBreakStarts: [
      { startDay: 45, lengthDays: 9 },
      { startDay: 195, lengthDays: 12 },
    ],
  },
  specialist: {
    id: 'specialist',
    label: 'Specialist (Study Focused)',
    activeDayProbability: 0.72,
    questsPerActiveDayRange: [1, 3],
    categoryWeights: { study: 0.9, tft: 0.05, life: 0.05 },
    difficultyWeights: { easy: 0.15, normal: 0.45, hard: 0.32, epic: 0.08 },
    completionRate: 0.88,
    deferProbability: 0.07,
    sameTitleRepeatChance: 0.2,
  },
  balanced_player: {
    id: 'balanced_player',
    label: 'Balanced Player',
    activeDayProbability: 0.72,
    questsPerActiveDayRange: [1, 3],
    categoryWeights: { study: 0.34, tft: 0.33, life: 0.33 },
    difficultyWeights: { easy: 0.22, normal: 0.48, hard: 0.24, epic: 0.06 },
    completionRate: 0.88,
    deferProbability: 0.07,
    sameTitleRepeatChance: 0.12,
    scheduledBreakStarts: [{ startDay: 90, lengthDays: 8 }],
  },
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pickWeighted<T extends string>(
  weights: Readonly<Record<T, number>>,
  rng: () => number
): T {
  const roll = rng()
  let acc = 0
  const entries = Object.entries(weights) as Array<[T, number]>
  for (const [key, w] of entries) {
    acc += w
    if (roll <= acc) return key
  }
  return entries[entries.length - 1][0]
}

export function xpNeededForCurve(
  curve: CurveModelId,
  scope: 'overall' | 'skill',
  level: number
): number {
  const L = Math.max(1, Math.floor(level))
  if (curve === 'existing_quadratic') {
    return scope === 'overall'
      ? 100 + 50 * (L - 1) + 25 * (L - 1) * (L - 1)
      : 60 + 30 * (L - 1) + 15 * (L - 1) * (L - 1)
  }
  if (curve === 'gentle_curve') {
    return scope === 'overall'
      ? 80 + 35 * (L - 1) + 12 * (L - 1) * (L - 1)
      : 50 + 25 * (L - 1) + 8 * (L - 1) * (L - 1)
  }
  return scope === 'overall'
    ? 100 + 60 * (L - 1) + 40 * (L - 1) * (L - 1)
    : 60 + 40 * (L - 1) + 25 * (L - 1) * (L - 1)
}

export function computeLevelOnCurve(
  totalXp: number,
  curve: CurveModelId,
  scope: 'overall' | 'skill'
): { level: number; currentLevelXp: number; nextLevelXpRequired: number } {
  let remaining = Math.max(0, Math.floor(totalXp))
  let level = 1
  while (true) {
    const needed = xpNeededForCurve(curve, scope, level)
    if (remaining < needed) {
      return { level, currentLevelXp: remaining, nextLevelXpRequired: needed }
    }
    remaining -= needed
    level += 1
  }
}

export interface SimulationResult {
  readonly archetype: ArchetypeId
  readonly seed: number
  readonly days: number
  readonly questFrequencyPerWeek: number
  readonly totalAttemptedQuests: number
  readonly completedCount: number
  readonly rejectedOrCancelledCount: number
  readonly deferredProposalsCount: number
  readonly completionRateObserved: number
  readonly categoryDistribution: Readonly<Record<QuestCategory, number>>
  readonly difficultyDistribution: Readonly<Record<QuestDifficulty, number>>
  readonly totalEstimatedMinutes: number
  readonly totalSimulatedActualMinutes: number
  readonly breakPeriodsDetected: number
  readonly antiFarmZeroedCount: number
  readonly dailyCapHitDays: number
  readonly dailyCapClippedXp: number
  readonly overallXp: number
  readonly xpByCategory: Readonly<Record<QuestCategory, number>>
  readonly overallLevelExisting: number
  readonly skillLevelsExisting: Readonly<Record<QuestCategory, number>>
  readonly daysToLevel2: number | null
  readonly daysToLevel5: number | null
  readonly daysToLevel10: number | null
  readonly unlockedAchievementsHistoricalFix: readonly string[]
  readonly weekRhythmLostAtEndUnderOldSingleDateRule: boolean
  readonly eligibleRewardTicketsCount: number
  readonly curveComparisons: Readonly<
    Record<
      CurveModelId,
      {
        readonly overallLevel: number
        readonly studyLevel: number
        readonly tftLevel: number
        readonly lifeLevel: number
      }
    >
  >
  readonly skillTreeUnlockedNodes: Readonly<
    Record<
      SkillTreeOptionId,
      {
        readonly studyNodes: number
        readonly tftNodes: number
        readonly lifeNodes: number
        readonly totalNodes: number
        readonly reachedDeepSpecialization: boolean
      }
    >
  >
}

interface DailySimulatedQuest {
  readonly day: number
  readonly category: QuestCategory
  readonly difficulty: QuestDifficulty
  readonly estMinutes: number
  readonly criteriaCount: number
  readonly titleKey: string
  readonly awardedXp: number
}

const EST_MINUTES_BY_DIFF: Readonly<Record<QuestDifficulty, number>> = {
  easy: 20,
  normal: 30,
  hard: 45,
  epic: 75,
}

export function runXpEconomySimulation(params: {
  readonly archetype: ArchetypeId
  readonly days: number
  readonly seed: number
  readonly diminishingReturnsThresholdXp?: number
}): SimulationResult {
  const spec = SYNTHETIC_ARCHETYPES[params.archetype]
  const rng = createMulberry32(params.seed)

  const categoryCounts: Record<QuestCategory, number> = { study: 0, tft: 0, life: 0 }
  const diffCounts: Record<QuestDifficulty, number> = {
    easy: 0,
    normal: 0,
    hard: 0,
    epic: 0,
  }
  const xpByCategory: Record<QuestCategory, number> = { study: 0, tft: 0, life: 0 }

  let overallXp = 0
  let totalAttemptedQuests = 0
  let completedCount = 0
  let rejectedOrCancelledCount = 0
  let deferredProposalsCount = 0
  let totalEstimatedMinutes = 0
  let totalSimulatedActualMinutes = 0
  let antiFarmZeroedCount = 0
  let dailyCapHitDays = 0
  let dailyCapClippedXp = 0
  let daysToLevel2: number | null = null
  let daysToLevel5: number | null = null
  let daysToLevel10: number | null = null

  const activeDayIndices: number[] = []
  const completedLog: DailySimulatedQuest[] = []

  const isInScheduledBreak = (day: number): boolean =>
    (spec.scheduledBreakStarts ?? []).some(
      (b) => day >= b.startDay && day < b.startDay + b.lengthDays
    )

  for (let day = 1; day <= params.days; day += 1) {
    if (isInScheduledBreak(day) || rng() > spec.activeDayProbability) {
      continue
    }

    const [minQ, maxQ] = spec.questsPerActiveDayRange
    const qToday =
      minQ === maxQ ? minQ : minQ + Math.floor(rng() * (maxQ - minQ + 1))

    let dayXpUsed = 0
    const titleCountsToday = new Map<string, number>()
    let completedAnyToday = false

    for (let i = 0; i < qToday; i += 1) {
      const category = pickWeighted(spec.categoryWeights, rng)
      const difficulty = pickWeighted(spec.difficultyWeights, rng)
      const estMinutes = EST_MINUTES_BY_DIFF[difficulty]
      const criteriaCount = difficulty === 'epic' ? 3 : difficulty === 'hard' ? 2 : 1
      const titleKey =
        rng() < spec.sameTitleRepeatChance
          ? `${category}:core_repeated_drill`
          : `${category}:topic_${day}_${i}`

      if (rng() < spec.deferProbability) {
        deferredProposalsCount += 1
        continue
      }

      totalAttemptedQuests += 1
      if (rng() > spec.completionRate) {
        rejectedOrCancelledCount += 1
        continue
      }

      completedAnyToday = true
      completedCount += 1
      categoryCounts[category] += 1
      diffCounts[difficulty] += 1
      totalEstimatedMinutes += estMinutes
      const actualFactor = 0.8 + rng() * 0.45
      totalSimulatedActualMinutes += Math.round(estMinutes * actualFactor)

      const priorSameTitle = titleCountsToday.get(titleKey) ?? 0
      titleCountsToday.set(titleKey, priorSameTitle + 1)

      let awardXp = 0
      if (priorSameTitle >= MAX_SAME_TITLE_REWARDED_PER_DAY) {
        antiFarmZeroedCount += 1
      } else {
        const reward = calculateQuestXpV1({
          difficulty,
          estMinutes,
          criteriaCount,
          category,
        })
        let rawXp = reward.xpReward
        if (
          params.diminishingReturnsThresholdXp !== undefined &&
          dayXpUsed >= params.diminishingReturnsThresholdXp
        ) {
          rawXp = Math.floor(rawXp * 0.5)
        }
        const remainingDaily = Math.max(0, DAILY_XP_CAP_V1 - dayXpUsed)
        awardXp = Math.min(rawXp, remainingDaily)
        if (awardXp < rawXp) {
          dailyCapClippedXp += rawXp - awardXp
        }
      }

      dayXpUsed += awardXp
      overallXp += awardXp
      xpByCategory[category] += awardXp
      completedLog.push({
        day,
        category,
        difficulty,
        estMinutes,
        criteriaCount,
        titleKey,
        awardedXp: awardXp,
      })

      const curLvl = computeLevelOnCurve(overallXp, 'existing_quadratic', 'overall').level
      if (daysToLevel2 === null && curLvl >= 2) daysToLevel2 = day
      if (daysToLevel5 === null && curLvl >= 5) daysToLevel5 = day
      if (daysToLevel10 === null && curLvl >= 10) daysToLevel10 = day
    }

    if (dayXpUsed >= DAILY_XP_CAP_V1) {
      dailyCapHitDays += 1
    }
    if (completedAnyToday) {
      activeDayIndices.push(day)
    }
  }

  let breakPeriodsDetected = 0
  for (let i = 1; i < activeDayIndices.length; i += 1) {
    if (activeDayIndices[i] - activeDayIndices[i - 1] >= 7) {
      breakPeriodsDetected += 1
    }
  }
  if (
    activeDayIndices.length > 0 &&
    params.days - activeDayIndices[activeDayIndices.length - 1] >= 7
  ) {
    breakPeriodsDetected += 1
  }

  // Evaluate historical vs single-trailing-date ach_week_rhythm_5
  const activeDaySet = new Set(activeDayIndices)
  let earnedHistoricalWeekRhythm = false
  for (let d = 1; d <= params.days; d += 1) {
    let countIn7d = 0
    for (let offset = 0; offset < 7; offset += 1) {
      if (activeDaySet.has(d - offset)) countIn7d += 1
    }
    if (countIn7d >= 5) {
      earnedHistoricalWeekRhythm = true
      break
    }
  }
  let countLast7d = 0
  for (let offset = 0; offset < 7; offset += 1) {
    if (activeDaySet.has(params.days - offset)) countLast7d += 1
  }
  const weekRhythmLostAtEndUnderOldSingleDateRule =
    earnedHistoricalWeekRhythm && countLast7d < 5

  const studyTotalMins = completedLog
    .filter((q) => q.category === 'study')
    .reduce((s, q) => s + q.estMinutes, 0)
  const tftUniqueDrills = new Set(
    completedLog.filter((q) => q.category === 'tft').map((q) => q.titleKey)
  ).size
  const epicQualifying = completedLog.filter(
    (q) => q.difficulty === 'epic' && q.criteriaCount >= 3
  ).length

  const unlockedAchievements: string[] = []
  if (completedCount >= 1) unlockedAchievements.push('ach_first_quest')
  if (earnedHistoricalWeekRhythm) unlockedAchievements.push('ach_week_rhythm_5')
  if (categoryCounts.study >= 10 && studyTotalMins >= 250) {
    unlockedAchievements.push('ach_study_scholar_10')
  }
  if (categoryCounts.tft >= 5 && tftUniqueDrills >= 2) {
    unlockedAchievements.push('ach_tft_analyst_5')
  }
  if (categoryCounts.life >= 10) unlockedAchievements.push('ach_life_architect_10')
  if (epicQualifying >= 1) unlockedAchievements.push('ach_epic_conqueror')

  const overallLevelExisting = computeLevelOnCurve(
    overallXp,
    'existing_quadratic',
    'overall'
  ).level
  const skillLevelsExisting: Record<QuestCategory, number> = {
    study: computeLevelOnCurve(xpByCategory.study, 'existing_quadratic', 'skill').level,
    tft: computeLevelOnCurve(xpByCategory.tft, 'existing_quadratic', 'skill').level,
    life: computeLevelOnCurve(xpByCategory.life, 'existing_quadratic', 'skill').level,
  }

  const curves: readonly CurveModelId[] = [
    'existing_quadratic',
    'gentle_curve',
    'steeper_long_term',
  ]
  const curveComparisons = {} as Record<
    CurveModelId,
    { overallLevel: number; studyLevel: number; tftLevel: number; lifeLevel: number }
  >
  for (const c of curves) {
    curveComparisons[c] = {
      overallLevel: computeLevelOnCurve(overallXp, c, 'overall').level,
      studyLevel: computeLevelOnCurve(xpByCategory.study, c, 'skill').level,
      tftLevel: computeLevelOnCurve(xpByCategory.tft, c, 'skill').level,
      lifeLevel: computeLevelOnCurve(xpByCategory.life, c, 'skill').level,
    }
  }

  // Evaluate 3 Skill Tree architectures deterministically
  const evaluateBranch = (
    option: SkillTreeOptionId,
    cat: QuestCategory
  ): number => {
    const qCount = categoryCounts[cat]
    const sLvl = skillLevelsExisting[cat]
    if (option === 'option_a_linear_tiered') {
      // Strictly tiered levels: requires Skill Lv.2, 4, 6, 8, 10 sequentially (max 5 nodes)
      return [2, 4, 6, 8, 10].filter((req) => sLvl >= req).length
    }
    if (option === 'option_b_core_branching_dag') {
      // Core node at 1 quest, then 2 specialization branches unlocking at 3 & 8 quests or Skill Lv 3 & 5, capstone at Lv 7 (max 6 nodes)
      let nodes = 0
      if (qCount >= 1) nodes += 1 // Core Fundamental
      if (qCount >= 3 && sLvl >= 2) nodes += 1 // Branch A1
      if (qCount >= 5 && sLvl >= 3) nodes += 1 // Branch B1
      if (qCount >= 12 && sLvl >= 4) nodes += 1 // Specialization A2
      if (qCount >= 15 && sLvl >= 5) nodes += 1 // Specialization B2
      if (sLvl >= 7) nodes += 1 // Branch Capstone
      return nodes
    }
    // Option C: Open portfolio points (1 node unlocked per 5 quests up to 6)
    return Math.min(6, Math.floor(qCount / 5))
  }

  const skillTreeUnlockedNodes = {} as Record<
    SkillTreeOptionId,
    {
      studyNodes: number
      tftNodes: number
      lifeNodes: number
      totalNodes: number
      reachedDeepSpecialization: boolean
    }
  >
  for (const opt of [
    'option_a_linear_tiered',
    'option_b_core_branching_dag',
    'option_c_open_portfolio',
  ] as const) {
    const st = evaluateBranch(opt, 'study')
    const tf = evaluateBranch(opt, 'tft')
    const lf = evaluateBranch(opt, 'life')
    skillTreeUnlockedNodes[opt] = {
      studyNodes: st,
      tftNodes: tf,
      lifeNodes: lf,
      totalNodes: st + tf + lf,
      reachedDeepSpecialization: st >= 4 || tf >= 4 || lf >= 4,
    }
  }

  const levelUpRewards = Math.max(0, overallLevelExisting - 1)
  const eligibleRewardTicketsCount = levelUpRewards + unlockedAchievements.length

  return {
    archetype: params.archetype,
    seed: params.seed,
    days: params.days,
    questFrequencyPerWeek: Number((completedCount / (params.days / 7)).toFixed(2)),
    totalAttemptedQuests,
    completedCount,
    rejectedOrCancelledCount,
    deferredProposalsCount,
    completionRateObserved:
      totalAttemptedQuests > 0
        ? Number((completedCount / totalAttemptedQuests).toFixed(3))
        : 0,
    categoryDistribution: categoryCounts,
    difficultyDistribution: diffCounts,
    totalEstimatedMinutes,
    totalSimulatedActualMinutes,
    breakPeriodsDetected,
    antiFarmZeroedCount,
    dailyCapHitDays,
    dailyCapClippedXp,
    overallXp,
    xpByCategory,
    overallLevelExisting,
    skillLevelsExisting,
    daysToLevel2,
    daysToLevel5,
    daysToLevel10,
    unlockedAchievementsHistoricalFix: unlockedAchievements,
    weekRhythmLostAtEndUnderOldSingleDateRule,
    eligibleRewardTicketsCount,
    curveComparisons,
    skillTreeUnlockedNodes,
  }
}

export function runFullMatrixSimulation(seed = 20261212): SimulationResult[] {
  const archetypes: readonly ArchetypeId[] = [
    'casual_learner',
    'consistent_learner',
    'intensive_learner',
    'specialist',
    'balanced_player',
  ]
  const horizons = [30, 90, 180, 365] as const
  const results: SimulationResult[] = []
  for (const archetype of archetypes) {
    for (const days of horizons) {
      results.push(runXpEconomySimulation({ archetype, days, seed }))
    }
  }
  return results
}

export interface Ai5ProductionBalanceReportRow {
  readonly archetype: ArchetypeId | 'trivial_spam_farmer' | 'long_break_reentry'
  readonly days: number
  readonly completedQuests: number
  readonly totalXp: number
  readonly overallLevel: number
  readonly skillLevels: Readonly<Record<QuestCategory, number>>
  readonly skillTreeUnlockedByDomain: Readonly<Record<QuestCategory, number>>
  readonly skillTreeTotalUnlocked: number
  readonly achievementsUnlocked: readonly AchievementId[]
  readonly rewardTicketsCount: number
  readonly cosmeticRewardsUnlockedCount: number
  readonly antiFarmZeroedCount: number
  readonly dailyCapClippedCount: number
}

function addDaysToBaseIso(baseDateUtc: string, dayOffset: number): {
  dateKey: string
  iso: string
} {
  const dt = new Date(`${baseDateUtc}T12:00:00.000Z`)
  dt.setUTCDate(dt.getUTCDate() + dayOffset)
  const iso = dt.toISOString()
  return { dateKey: iso.slice(0, 10), iso }
}

function buildSimulatedCompletedQuest(params: {
  id: string
  title: string
  category: QuestCategory
  difficulty: QuestDifficulty
  estMinutes: number
  criteriaCount: number
  relatedGoalId?: string
  nowIso: string
}): Quest {
  const criteria = Array.from({ length: params.criteriaCount }, (_, idx) =>
    `Hoàn thành tiêu chí xác minh số ${idx + 1} một cách đầy đủ`
  )
  const generated = buildValidatedQuestProposal({
    proposalId: `prop_${params.id}`,
    guardLevel: 'L1',
    title: params.title,
    description: 'Quest tổng hợp mô phỏng cân bằng dài hạn theo đúng validator thật.',
    category: params.category,
    difficulty: params.difficulty,
    estMinutes: params.estMinutes,
    ...(params.relatedGoalId ? { relatedGoalId: params.relatedGoalId } : {}),
    acceptanceCriteria: criteria,
    reason: 'Kiểm chứng cân bằng tiến độ hệ thống Personal RPG.',
    source: {
      agentKey: 'quest_master',
      origin: 'deterministic_rule',
      idempotencyKey: `idem_${params.id}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'a'.repeat(64),
      formulaVersion: XP_FORMULA_VERSION,
    },
    createdAt: params.nowIso,
  })
  const pending = presentProposalToUser({ proposal: generated, nowIso: params.nowIso })
  const accepted = acceptQuestProposal({
    proposal: pending,
    questId: params.id,
    actor: 'user',
    nowIso: params.nowIso,
  })
  const started = startQuest({ quest: accepted, nowIso: params.nowIso })
  return completeQuest({
    quest: started,
    verifiedCriterionIds: started.acceptanceCriteria.map((c) => c.id),
    nowIso: params.nowIso,
  })
}

export function runAi5ProductionBalanceSimulation(params: {
  readonly archetype: ArchetypeId | 'trivial_spam_farmer' | 'long_break_reentry'
  readonly days: number
  readonly seed: number
}): Ai5ProductionBalanceReportRow {
  const rng = createMulberry32(params.seed)
  const completedQuests: Quest[] = []
  const ledgerEntries: XPEntry[] = []
  let antiFarmZeroedCount = 0
  let dailyCapClippedCount = 0

  const spec =
    params.archetype in SYNTHETIC_ARCHETYPES
      ? SYNTHETIC_ARCHETYPES[params.archetype as ArchetypeId]
      : null

  for (let day = 1; day <= params.days; day += 1) {
    const { dateKey, iso } = addDaysToBaseIso('2026-01-01', day - 1)
    let dailyPlan: Array<{
      category: QuestCategory
      difficulty: QuestDifficulty
      estMinutes: number
      title: string
      relatedGoalId?: string
    }> = []

    if (params.archetype === 'trivial_spam_farmer') {
      dailyPlan = Array.from({ length: 10 }, () => ({
        category: 'study',
        difficulty: 'easy',
        estMinutes: 15,
        title: 'Lặp lại cùng một bài flashcard cơ bản',
      }))
    } else if (params.archetype === 'long_break_reentry') {
      if (day <= 10 || day > 55) {
        dailyPlan = [
          {
            category: day % 2 === 0 ? 'study' : 'life',
            difficulty: 'normal',
            estMinutes: 30,
            title: `Phiên rèn luyện nhịp ổn định ngày ${day}`,
            relatedGoalId: day % 2 === 0 ? undefined : `goal_${(day % 2) + 1}`,
          },
        ]
      }
    } else if (spec) {
      const inBreak = (spec.scheduledBreakStarts ?? []).some(
        (b) => day >= b.startDay && day < b.startDay + b.lengthDays
      )
      if (!inBreak && rng() <= spec.activeDayProbability) {
        const [minQ, maxQ] = spec.questsPerActiveDayRange
        const count = minQ === maxQ ? minQ : minQ + Math.floor(rng() * (maxQ - minQ + 1))
        for (let i = 0; i < count; i += 1) {
          const category = pickWeighted(spec.categoryWeights, rng)
          const difficulty = pickWeighted(spec.difficultyWeights, rng)
          const estMinutes = EST_MINUTES_BY_DIFF[difficulty]
          const repeatSame = rng() < spec.sameTitleRepeatChance
          const title = repeatSame
            ? `Bài tập ${category} lặp lại cốt lõi hàng ngày`
            : `Phiên ${category} chuyên sâu số ${day}_${i}`
          if (rng() >= spec.deferProbability && rng() <= spec.completionRate) {
            dailyPlan.push({
              category,
              difficulty,
              estMinutes,
              title,
              ...(category === 'life' ? { relatedGoalId: `goal_${(day % 3) + 1}` } : {}),
            })
          }
        }
      }
    }

    const sameTitleCounts = new Map<string, number>()
    for (let i = 0; i < dailyPlan.length; i += 1) {
      const item = dailyPlan[i]
      const questId = `q_${params.archetype}_${day}_${i}`
      const criteriaCount = item.difficulty === 'epic' ? 3 : item.difficulty === 'hard' ? 2 : 1
      const quest = buildSimulatedCompletedQuest({
        id: questId,
        title: item.title,
        category: item.category,
        difficulty: item.difficulty,
        estMinutes: item.estMinutes,
        criteriaCount,
        relatedGoalId: item.relatedGoalId,
        nowIso: iso,
      })

      const priorSameTitle = sameTitleCounts.get(quest.normalizedTitleHash) ?? 0
      sameTitleCounts.set(quest.normalizedTitleHash, priorSameTitle + 1)

      const xpEntry = evaluateCompletionXpAward({
        quest,
        existingEntries: ledgerEntries,
        completedQuestsTodaySameTitleCount: priorSameTitle,
        dateKey,
        entryId: `xpe_${questId}`,
        nowIso: iso,
      })
      if (xpEntry.antiFarmZeroed) antiFarmZeroedCount += 1
      if (xpEntry.cappedByDailyLimit) dailyCapClippedCount += 1

      completedQuests.push(quest)
      ledgerEntries.push(xpEntry)
    }
  }

  const finalDate = addDaysToBaseIso('2026-01-01', params.days - 1)
  const rpgProfile = buildRpgProfileFromLedger({
    entries: ledgerEntries,
    nowIso: finalDate.iso,
  })
  const skillTree = evaluateSkillTree({
    completedQuests,
    ledgerEntries,
    rpgProfile,
  })
  const achievements = evaluateEligibleAchievements({
    completedQuests,
    ledgerEntries,
    alreadyUnlockedIds: new Set<AchievementId>(),
    referenceDateKey: finalDate.dateKey,
    nowIso: finalDate.iso,
  })
  const rewards = evaluateEligibleRewardUnlocks({
    previousOverallLevel: 1,
    newOverallLevel: rpgProfile.overallLevel,
    newlyUnlockedAchievements: achievements,
    existingRewardTriggerRefs: new Set(),
    nowIso: finalDate.iso,
  })
  const cosmetics = evaluateUnlockedCosmeticRewards({
    overallLevel: rpgProfile.overallLevel,
    achievements,
    unlockedSkillTreeNodeIds: skillTree.unlockedNodeIds,
  })

  return {
    archetype: params.archetype,
    days: params.days,
    completedQuests: completedQuests.length,
    totalXp: rpgProfile.totalXp,
    overallLevel: rpgProfile.overallLevel,
    skillLevels: {
      study: rpgProfile.skills.study.level,
      tft: rpgProfile.skills.tft.level,
      life: rpgProfile.skills.life.level,
    },
    skillTreeUnlockedByDomain: {
      study: skillTree.branches.study.unlockedCount,
      tft: skillTree.branches.tft.unlockedCount,
      life: skillTree.branches.life.unlockedCount,
    },
    skillTreeTotalUnlocked: skillTree.totalUnlockedCount,
    achievementsUnlocked: achievements.map((a) => a.achievementId),
    rewardTicketsCount: rewards.length,
    cosmeticRewardsUnlockedCount: cosmetics.filter((c) => c.unlocked).length,
    antiFarmZeroedCount,
    dailyCapClippedCount,
  }
}

export function runAi5FullBalanceMatrix(seed = 20261212): Ai5ProductionBalanceReportRow[] {
  const archetypes: readonly ArchetypeId[] = [
    'casual_learner',
    'consistent_learner',
    'intensive_learner',
    'specialist',
    'balanced_player',
  ]
  const horizons = [7, 30, 90, 180, 365] as const
  const rows: Ai5ProductionBalanceReportRow[] = []
  for (const archetype of archetypes) {
    for (const days of horizons) {
      rows.push(runAi5ProductionBalanceSimulation({ archetype, days, seed }))
    }
  }
  return rows
}

// Keep unused-export warning away when buildPersistedRpgProfile isn't referenced directly here
void buildPersistedRpgProfile

export { BASE_XP_BY_DIFFICULTY }

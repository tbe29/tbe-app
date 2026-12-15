import { computeNormalizedTitleHash, sha256HexSync } from './hashUtil'
import {
  QUEST_DOMAIN_SCHEMA_VERSION,
  XP_FORMULA_VERSION,
  type Achievement,
  type AchievementId,
  type Quest,
  type QuestAcceptanceCriterion,
  type QuestCategory,
  type QuestDifficulty,
  type QuestReward,
  type RewardUnlock,
  type RPGProfile,
  type SkillProgress,
  type XPEntry,
} from './questTypes'

export const BASE_XP_BY_DIFFICULTY: Readonly<Record<QuestDifficulty, number>> = {
  easy: 25,
  normal: 50,
  hard: 90,
  epic: 150,
}

export const MAX_QUEST_XP_V1 = 200
export const DAILY_XP_CAP_V1 = 350
export const MAX_SAME_TITLE_REWARDED_PER_DAY = 3

export class XpEngineError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'XpEngineError'
    this.code = code
  }
}

export function computeCriteriaIntegrityHash(params: {
  title: string
  difficulty: QuestDifficulty
  estMinutes: number
  acceptanceCriteria: readonly QuestAcceptanceCriterion[]
}): string {
  const canonical = JSON.stringify({
    title: params.title.trim(),
    difficulty: params.difficulty,
    estMinutes: params.estMinutes,
    criteria: params.acceptanceCriteria.map((c) => c.text.trim()),
  })
  return sha256HexSync(`criteria_v1:${canonical}`)
}

export function calculateQuestXpV1(params: {
  difficulty: QuestDifficulty
  estMinutes: number
  criteriaCount: number
  category: QuestCategory
}): QuestReward {
  const base = BASE_XP_BY_DIFFICULTY[params.difficulty]
  if (base === undefined) {
    throw new XpEngineError('INVALID_DIFFICULTY', `Độ khó không hợp lệ: "${String(params.difficulty)}".`)
  }
  if (!Number.isFinite(params.estMinutes) || params.estMinutes <= 0) {
    throw new XpEngineError('INVALID_DURATION', 'Thời lượng Quest phải là số dương.')
  }
  const safeMinutes = Math.min(120, Math.max(10, Math.floor(params.estMinutes)))
  const effortBonus = Math.floor(safeMinutes / 15) * 5
  const safeCriteriaCount = Math.max(1, Math.min(3, Math.floor(params.criteriaCount)))
  const criteriaBonus = Math.max(0, safeCriteriaCount - 1) * 5

  const rawTotal = base + effortBonus + criteriaBonus
  const boundedXp = Math.min(MAX_QUEST_XP_V1, Math.max(0, rawTotal))

  return {
    xpReward: boundedXp,
    formulaVersion: XP_FORMULA_VERSION,
    category: params.category,
    computedFrom: {
      difficulty: params.difficulty,
      estMinutes: Math.floor(params.estMinutes),
      criteriaCount: Math.floor(params.criteriaCount),
    },
  }
}

export function xpNeededForNextOverallLevel(currentLevel: number): number {
  const L = Math.max(1, Math.floor(currentLevel))
  return 100 + 50 * (L - 1) + 25 * (L - 1) * (L - 1)
}

export function computeOverallLevelFromXp(totalXpInput: number): {
  overallLevel: number
  totalXp: number
  currentLevelXp: number
  nextLevelXpRequired: number
} {
  const totalXp = Math.max(0, Math.floor(totalXpInput))
  let level = 1
  let remaining = totalXp
  while (true) {
    const needed = xpNeededForNextOverallLevel(level)
    if (remaining < needed) {
      return {
        overallLevel: level,
        totalXp,
        currentLevelXp: remaining,
        nextLevelXpRequired: needed,
      }
    }
    remaining -= needed
    level += 1
  }
}

export function xpNeededForNextSkillLevel(currentLevel: number): number {
  const S = Math.max(1, Math.floor(currentLevel))
  return 60 + 30 * (S - 1) + 15 * (S - 1) * (S - 1)
}

export function computeSkillLevelFromXp(totalXpInput: number): {
  level: number
  totalXp: number
  currentLevelXp: number
  nextLevelXpRequired: number
} {
  const totalXp = Math.max(0, Math.floor(totalXpInput))
  let level = 1
  let remaining = totalXp
  while (true) {
    const needed = xpNeededForNextSkillLevel(level)
    if (remaining < needed) {
      return {
        level,
        totalXp,
        currentLevelXp: remaining,
        nextLevelXpRequired: needed,
      }
    }
    remaining -= needed
    level += 1
  }
}

export function evaluateCompletionXpAward(params: {
  quest: Quest
  existingEntries: readonly XPEntry[]
  completedQuestsTodaySameTitleCount?: number
  dateKey: string
  entryId: string
  nowIso: string
}): XPEntry {
  const { quest } = params
  if (quest.status !== 'completed' || !quest.completedAt) {
    throw new XpEngineError(
      'QUEST_NOT_VERIFIED_COMPLETE',
      'Chỉ được tính XP sau khi Quest đã hoàn thành và được xác minh.'
    )
  }
  if (!quest.acceptanceCriteria.length || quest.acceptanceCriteria.some((c) => !c.completed)) {
    throw new XpEngineError(
      'CRITERIA_NOT_COMPLETED',
      'Không thể cấp XP khi tiêu chí hoàn thành chưa được xác minh đầy đủ.'
    )
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.dateKey)) {
    throw new XpEngineError('INVALID_DATE_KEY', 'dateKey không hợp lệ (cần YYYY-MM-DD).')
  }

  const expectedHash = computeCriteriaIntegrityHash({
    title: quest.title,
    difficulty: quest.difficulty,
    estMinutes: quest.estMinutes,
    acceptanceCriteria: quest.acceptanceCriteria,
  })
  if (expectedHash !== quest.criteriaHash) {
    throw new XpEngineError(
      'CRITERIA_HASH_MISMATCH',
      'Phát hiện thông số hoặc tiêu chí Quest bị chỉnh sửa sau khi đã khóa.'
    )
  }

  const awardIdemKey = `xp_award:${quest.id}`
  const alreadyAwarded = params.existingEntries.some(
    (entry) =>
      entry.entryType === 'quest_completion' &&
      (entry.idempotencyKey === awardIdemKey || entry.questId === quest.id)
  )
  if (alreadyAwarded) {
    throw new XpEngineError(
      'DUPLICATE_COMPLETION_REWARD',
      `Quest "${quest.id}" đã được ghi nhận XP trước đó (chống thưởng trùng).`
    )
  }

  // Recompute deterministically — NEVER trust any pre-filled AI or client XP value directly
  const computed = calculateQuestXpV1({
    difficulty: quest.difficulty,
    estMinutes: quest.estMinutes,
    criteriaCount: quest.acceptanceCriteria.length,
    category: quest.category,
  })
  const rawComputedXp = Math.min(MAX_QUEST_XP_V1, computed.xpReward)

  const sameTitleCount = params.completedQuestsTodaySameTitleCount ?? 0
  if (sameTitleCount >= MAX_SAME_TITLE_REWARDED_PER_DAY) {
    return {
      schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
      entryId: params.entryId,
      idempotencyKey: awardIdemKey,
      questId: quest.id,
      category: quest.category,
      entryType: 'quest_completion',
      deltaXp: 0,
      rawComputedXp,
      cappedByDailyLimit: false,
      antiFarmZeroed: true,
      formulaVersion: XP_FORMULA_VERSION,
      criteriaHash: expectedHash,
      dateKey: params.dateKey,
      createdAt: params.nowIso,
      note: 'Vượt giới hạn lặp lại cùng tiêu đề trong 24h (anti-farm 0 XP).',
    }
  }

  const earnedToday = params.existingEntries
    .filter((entry) => entry.dateKey === params.dateKey && entry.deltaXp > 0)
    .reduce((sum, entry) => sum + entry.deltaXp, 0)

  const remainingDailyBudget = Math.max(0, DAILY_XP_CAP_V1 - earnedToday)
  const awardedXp = Math.min(rawComputedXp, remainingDailyBudget)
  const cappedByDailyLimit = awardedXp < rawComputedXp

  return {
    schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
    entryId: params.entryId,
    idempotencyKey: awardIdemKey,
    questId: quest.id,
    category: quest.category,
    entryType: 'quest_completion',
    deltaXp: awardedXp,
    rawComputedXp,
    cappedByDailyLimit,
    antiFarmZeroed: false,
    formulaVersion: XP_FORMULA_VERSION,
    criteriaHash: expectedHash,
    dateKey: params.dateKey,
    createdAt: params.nowIso,
  }
}

export function buildRpgProfileFromLedger(params: {
  entries: readonly XPEntry[]
  nowIso: string
}): RPGProfile {
  let overallTotal = 0
  const skillTotals: Record<QuestCategory, number> = {
    study: 0,
    tft: 0,
    life: 0,
  }
  const completedQuestIds = new Set<string>()
  const skillCompletedIds: Record<QuestCategory, Set<string>> = {
    study: new Set(),
    tft: new Set(),
    life: new Set(),
  }

  for (const entry of params.entries) {
    if (!Number.isSafeInteger(entry.deltaXp)) continue
    overallTotal += entry.deltaXp
    skillTotals[entry.category] += entry.deltaXp
    if (entry.entryType === 'quest_completion') {
      completedQuestIds.add(entry.questId)
      skillCompletedIds[entry.category].add(entry.questId)
    }
  }

  const safeOverallTotal = Math.max(0, overallTotal)
  const overall = computeOverallLevelFromXp(safeOverallTotal)

  const makeSkill = (cat: QuestCategory): SkillProgress => {
    const computed = computeSkillLevelFromXp(Math.max(0, skillTotals[cat]))
    return {
      category: cat,
      level: computed.level,
      totalXp: computed.totalXp,
      currentLevelXp: computed.currentLevelXp,
      nextLevelXpRequired: computed.nextLevelXpRequired,
      questsCompleted: skillCompletedIds[cat].size,
    }
  }

  return {
    schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
    overallLevel: overall.overallLevel,
    totalXp: overall.totalXp,
    currentLevelXp: overall.currentLevelXp,
    nextLevelXpRequired: overall.nextLevelXpRequired,
    xpFormulaVersion: XP_FORMULA_VERSION,
    skills: {
      study: makeSkill('study'),
      tft: makeSkill('tft'),
      life: makeSkill('life'),
    },
    completedQuestCount: completedQuestIds.size,
    updatedAt: params.nowIso,
  }
}

interface AchievementRuleSpec {
  id: AchievementId
  title: string
  description: string
  domain: 'overall' | QuestCategory
  evaluate: (ctx: {
    verifiedCompletedQuests: readonly Quest[]
    ledgerEntries: readonly XPEntry[]
    referenceDateKey: string
  }) => { eligible: boolean; verifiedMetrics: Record<string, number> }
}

function parseDateKeyToUtcDays(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number)
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
}

export interface AchievementCatalogItem {
  readonly achievementId: AchievementId
  readonly title: string
  readonly description: string
  readonly domain: 'overall' | QuestCategory
}

const ACHIEVEMENT_RULES: readonly AchievementRuleSpec[] = [
  {
    id: 'ach_first_quest',
    title: 'Khởi hành',
    description: 'Hoàn thành và xác minh Quest đầu tiên.',
    domain: 'overall',
    evaluate: ({ verifiedCompletedQuests }) => ({
      eligible: verifiedCompletedQuests.length >= 1,
      verifiedMetrics: { completedCount: verifiedCompletedQuests.length },
    }),
  },
  {
    id: 'ach_week_rhythm_5',
    title: 'Nhịp độ 5 ngày',
    description: 'Hoàn thành ít nhất 1 Quest trên 5 ngày khác nhau trong bất kỳ cửa sổ 7 ngày lịch sử nào.',
    domain: 'overall',
    evaluate: ({ ledgerEntries, referenceDateKey }) => {
      const sortedDistinctDays = Array.from(
        new Set(
          ledgerEntries
            .filter(
              (e) =>
                e.entryType === 'quest_completion' &&
                /^\d{4}-\d{2}-\d{2}$/.test(e.dateKey) &&
                e.dateKey <= referenceDateKey
            )
            .map((e) => e.dateKey)
        )
      ).sort()

      const dayNumbers = sortedDistinctDays.map(parseDateKeyToUtcDays)
      let maxDistinct7d = 0
      let left = 0
      for (let right = 0; right < dayNumbers.length; right += 1) {
        while (dayNumbers[right] - dayNumbers[left] > 6) {
          left += 1
        }
        const spanCount = right - left + 1
        if (spanCount > maxDistinct7d) {
          maxDistinct7d = spanCount
        }
      }

      return {
        eligible: maxDistinct7d >= 5,
        verifiedMetrics: { distinctActiveDays7d: maxDistinct7d },
      }
    },
  },
  {
    id: 'ach_recovery_return',
    title: 'Trở lại bền bỉ',
    description: 'Quay lại hoàn thành một Quest mới sau quãng nghỉ từ 7 ngày trở lên.',
    domain: 'overall',
    evaluate: ({ ledgerEntries, referenceDateKey }) => {
      const sortedDistinctDays = Array.from(
        new Set(
          ledgerEntries
            .filter(
              (e) =>
                e.entryType === 'quest_completion' &&
                /^\d{4}-\d{2}-\d{2}$/.test(e.dateKey) &&
                e.dateKey <= referenceDateKey
            )
            .map((e) => e.dateKey)
        )
      ).sort()

      let maxGapDays = 0
      for (let i = 1; i < sortedDistinctDays.length; i += 1) {
        const gap =
          parseDateKeyToUtcDays(sortedDistinctDays[i]) -
          parseDateKeyToUtcDays(sortedDistinctDays[i - 1])
        if (gap > maxGapDays) {
          maxGapDays = gap
        }
      }

      return {
        eligible: maxGapDays >= 7,
        verifiedMetrics: { maxRecoveryGapDays: maxGapDays },
      }
    },
  },
  {
    id: 'ach_study_scholar_10',
    title: 'Học giả kiên trì',
    description: 'Hoàn thành ít nhất 10 Study Quests với tổng thời lượng >= 250 phút.',
    domain: 'study',
    evaluate: ({ verifiedCompletedQuests }) => {
      const studyQuests = verifiedCompletedQuests.filter((q) => q.category === 'study')
      const totalMinutes = studyQuests.reduce((s, q) => s + q.estMinutes, 0)
      return {
        eligible: studyQuests.length >= 10 && totalMinutes >= 250,
        verifiedMetrics: { studyCompleted: studyQuests.length, totalMinutes },
      }
    },
  },
  {
    id: 'ach_tft_analyst_5',
    title: 'Chiến lược gia tỉnh táo',
    description: 'Hoàn thành ít nhất 5 TFT Quests kỹ năng kiểm soát được.',
    domain: 'tft',
    evaluate: ({ verifiedCompletedQuests }) => {
      const tftQuests = verifiedCompletedQuests.filter((q) => q.category === 'tft')
      const uniqueTitles = new Set(tftQuests.map((q) => computeNormalizedTitleHash(q.title)))
      return {
        eligible: tftQuests.length >= 5 && uniqueTitles.size >= 2,
        verifiedMetrics: { tftCompleted: tftQuests.length, uniqueDrills: uniqueTitles.size },
      }
    },
  },
  {
    id: 'ach_life_architect_10',
    title: 'Kiến tạo nếp sống',
    description: 'Hoàn thành ít nhất 10 Life Quests gắn với tối thiểu 2 mục tiêu khác nhau.',
    domain: 'life',
    evaluate: ({ verifiedCompletedQuests }) => {
      const lifeQuests = verifiedCompletedQuests.filter((q) => q.category === 'life')
      const distinctGoals = new Set(
        lifeQuests.map((q) => q.relatedGoalId).filter((g): g is string => Boolean(g))
      )
      return {
        eligible: lifeQuests.length >= 10 && distinctGoals.size >= 2,
        verifiedMetrics: { lifeCompleted: lifeQuests.length, distinctGoals: distinctGoals.size },
      }
    },
  },
  {
    id: 'ach_epic_conqueror',
    title: 'Chinh phục thử thách lớn',
    description: 'Hoàn thành 1 Epic Quest với tối thiểu 3 tiêu chí kiểm chứng.',
    domain: 'overall',
    evaluate: ({ verifiedCompletedQuests }) => {
      const epics = verifiedCompletedQuests.filter(
        (q) => q.difficulty === 'epic' && q.acceptanceCriteria.length >= 3
      )
      return {
        eligible: epics.length >= 1,
        verifiedMetrics: { epicCompleted: epics.length },
      }
    },
  },
]

export function evaluateEligibleAchievements(params: {
  completedQuests: readonly Quest[]
  ledgerEntries: readonly XPEntry[]
  alreadyUnlockedIds: ReadonlySet<AchievementId>
  referenceDateKey: string
  nowIso: string
}): Achievement[] {
  const verifiedQuestIds = new Set(
    params.ledgerEntries
      .filter((e) => e.entryType === 'quest_completion')
      .map((e) => e.questId)
  )
  const verifiedCompletedQuests = params.completedQuests.filter(
    (q) => q.status === 'completed' && verifiedQuestIds.has(q.id)
  )

  const unlocked: Achievement[] = []
  for (const rule of ACHIEVEMENT_RULES) {
    if (params.alreadyUnlockedIds.has(rule.id)) {
      continue
    }
    const verdict = rule.evaluate({
      verifiedCompletedQuests,
      ledgerEntries: params.ledgerEntries,
      referenceDateKey: params.referenceDateKey,
    })
    if (verdict.eligible) {
      unlocked.push({
        schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
        achievementId: rule.id,
        title: rule.title,
        description: rule.description,
        domain: rule.domain,
        unlockedAt: params.nowIso,
        verifiedMetrics: verdict.verifiedMetrics,
      })
    }
  }
  return unlocked
}

export function evaluateEligibleRewardUnlocks(params: {
  previousOverallLevel: number
  newOverallLevel: number
  newlyUnlockedAchievements: readonly Achievement[]
  existingRewardTriggerRefs: ReadonlySet<string>
  rewardTitleByLevel?: Readonly<Record<number, string>>
  nowIso: string
}): RewardUnlock[] {
  const tickets: RewardUnlock[] = []

  if (params.newOverallLevel > params.previousOverallLevel) {
    for (let lvl = params.previousOverallLevel + 1; lvl <= params.newOverallLevel; lvl += 1) {
      const ref = `level_up:${lvl}`
      if (params.existingRewardTriggerRefs.has(ref)) continue
      tickets.push({
        schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
        ticketId: `rwd_lvl_${lvl}`,
        triggerType: 'level_up',
        triggerRef: String(lvl),
        title: params.rewardTitleByLevel?.[lvl] ?? `Phần thưởng tự chọn Cấp ${lvl}`,
        unlockedAt: params.nowIso,
        status: 'available',
      })
    }
  }

  for (const ach of params.newlyUnlockedAchievements) {
    const ref = `achievement:${ach.achievementId}`
    if (params.existingRewardTriggerRefs.has(ref)) continue
    tickets.push({
      schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
      ticketId: `rwd_ach_${ach.achievementId}`,
      triggerType: 'achievement',
      triggerRef: ach.achievementId,
      title: `Phần thưởng thành tích: ${ach.title}`,
      unlockedAt: params.nowIso,
      status: 'available',
    })
  }

  return tickets
}

export const ACHIEVEMENT_CATALOG_V1: readonly AchievementCatalogItem[] = ACHIEVEMENT_RULES.map(
  ({ id, title, description, domain }) => ({
    achievementId: id,
    title,
    description,
    domain,
  })
)

export function redeemRewardUnlock(params: {
  rewardUnlock: RewardUnlock
  nowIso: string
  selfConfirmedNote?: string
}): RewardUnlock {
  const { rewardUnlock, nowIso, selfConfirmedNote } = params
  if (rewardUnlock.status === 'redeemed') {
    throw new XpEngineError(
      'REWARD_ALREADY_REDEEMED',
      `Phần thưởng "${rewardUnlock.ticketId}" đã được xác nhận nhận trước đó.`
    )
  }
  if (!Number.isFinite(Date.parse(nowIso))) {
    throw new XpEngineError('INVALID_TIMESTAMP', 'Thời điểm xác nhận phần thưởng không hợp lệ.')
  }
  const cleanNote = selfConfirmedNote?.trim()
  return {
    ...rewardUnlock,
    status: 'redeemed',
    redeemedAt: nowIso,
    ...(cleanNote ? { selfConfirmedNote: cleanNote } : {}),
  }
}

export function updateRewardUnlockTitle(params: {
  rewardUnlock: RewardUnlock
  title: string
}): RewardUnlock {
  const trimmed = params.title.trim()
  if (trimmed.length < 2 || trimmed.length > 100) {
    throw new XpEngineError(
      'INVALID_REWARD_TITLE',
      'Tên phần thưởng tự chọn phải có từ 2 đến 100 ký tự.'
    )
  }
  if (/\b(finance|journal|ví\s+sinh\s+hoạt|ví\s+tiết\s+kiệm|vnd|mua\s+bằng\s+tiền)\b/i.test(trimmed)) {
    throw new XpEngineError(
      'FORBIDDEN_REWARD_CONTENT',
      'Tên phần thưởng tự chọn không gắn với giao dịch tiền tệ hoặc Finance/Journal.'
    )
  }
  return {
    ...params.rewardUnlock,
    title: trimmed,
  }
}

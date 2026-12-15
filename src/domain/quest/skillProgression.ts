import type {
  Quest,
  QuestCategory,
  RPGProfile,
  SkillDomainId,
  SkillProgress,
  XPEntry,
} from './questTypes'
import {
  buildRpgProfileFromLedger,
  DAILY_XP_CAP_V1,
  XpEngineError,
} from './xpEngine'

export interface SkillDomainDefinition {
  readonly skillDomain: SkillDomainId
  readonly displayName: string
  readonly description: string
  readonly permittedQuestCategories: readonly QuestCategory[]
  readonly behavioralOnlyGuard?: string
}

export const QUEST_CATEGORY_TO_SKILL_DOMAIN: Readonly<Record<QuestCategory, SkillDomainId>> = {
  study: 'study',
  tft: 'tft',
  life: 'life',
} as const

export const SKILL_DOMAIN_DEFINITIONS: Readonly<Record<SkillDomainId, SkillDomainDefinition>> = {
  study: {
    skillDomain: 'study',
    displayName: 'Học tập & Kiến thức',
    description: 'Rèn luyện ghi nhớ chủ động, tập trung sâu và giải quyết vấn đề học thuật.',
    permittedQuestCategories: ['study'],
  },
  tft: {
    skillDomain: 'tft',
    displayName: 'Chiến thuật & TFT',
    description: 'Luyện tập các kỹ năng kiểm soát được: kinh tế, scout bàn đấu, xoay bài và phản xạ.',
    permittedQuestCategories: ['tft'],
    behavioralOnlyGuard: 'Chỉ tính tiến độ từ hành vi luyện tập kiểm soát được; không tính theo LP, thắng thua hay thứ hạng.',
  },
  life: {
    skillDomain: 'life',
    displayName: 'Phát triển cá nhân',
    description: 'Duy trì nhịp sống cân bằng, mục tiêu cá nhân và năng lượng bền vững.',
    permittedQuestCategories: ['life'],
  },
}

export function resolveSkillDomainForQuestCategory(category: QuestCategory): SkillDomainId {
  const mapped = QUEST_CATEGORY_TO_SKILL_DOMAIN[category]
  if (!mapped) {
    throw new XpEngineError(
      'UNPERMITTED_QUEST_CATEGORY',
      `Không có ánh xạ kỹ năng hợp lệ cho danh mục Quest "${String(category)}".`
    )
  }
  return mapped
}

export function assertPermittedSkillContribution(params: {
  questCategory: QuestCategory
  targetSkillDomain: SkillDomainId
}): void {
  const expectedDomain = resolveSkillDomainForQuestCategory(params.questCategory)
  const spec = SKILL_DOMAIN_DEFINITIONS[params.targetSkillDomain]
  if (!spec || expectedDomain !== params.targetSkillDomain) {
    throw new XpEngineError(
      'CROSS_DOMAIN_CONTRIBUTION_FORBIDDEN',
      `Quest danh mục "${params.questCategory}" chỉ được đóng góp vào kỹ năng "${expectedDomain}", không thể cộng vào "${params.targetSkillDomain}".`
    )
  }
  if (!spec.permittedQuestCategories.includes(params.questCategory)) {
    throw new XpEngineError(
      'CROSS_DOMAIN_CONTRIBUTION_FORBIDDEN',
      `Danh mục "${params.questCategory}" không nằm trong danh sách được phép của "${params.targetSkillDomain}".`
    )
  }
}

export interface VerifiedSkillSnapshot extends SkillProgress {
  readonly displayName: string
  readonly description: string
  readonly progressPercent: number
  readonly remainingXpToNextLevel: number
}

export interface VerifiedOverallProgressionSummary {
  readonly overallLevel: number
  readonly totalXp: number
  readonly currentLevelXp: number
  readonly nextLevelXpRequired: number
  readonly progressPercent: number
  readonly remainingXpToNextLevel: number
  readonly dailyXpEarnedToday: number
  readonly dailyXpRemainingToday: number
  readonly dailyXpCap: number
}

export function computePercentBounded(current: number, required: number): number {
  if (!Number.isFinite(required) || required <= 0) return 0
  return Math.max(0, Math.min(100, Math.floor((Math.max(0, current) / required) * 100)))
}

export function extractVerifiedCompletedQuests(params: {
  completedQuests: readonly Quest[]
  ledgerEntries: readonly XPEntry[]
}): Quest[] {
  const verifiedEntryByQuestId = new Map<string, XPEntry>()
  for (const entry of params.ledgerEntries) {
    if (entry.entryType !== 'quest_completion') continue
    if (!verifiedEntryByQuestId.has(entry.questId)) {
      verifiedEntryByQuestId.set(entry.questId, entry)
    }
  }
  return params.completedQuests.filter((q) => {
    if (q.status !== 'completed') return false
    const entry = verifiedEntryByQuestId.get(q.id)
    if (!entry) return false
    return entry.category === q.category && entry.criteriaHash === q.criteriaHash
  })
}

export function summarizeSkillProgression(params: {
  profile: RPGProfile
}): Readonly<Record<SkillDomainId, VerifiedSkillSnapshot>> {
  const buildOne = (domain: SkillDomainId): VerifiedSkillSnapshot => {
    const base = params.profile.skills[domain]
    const def = SKILL_DOMAIN_DEFINITIONS[domain]
    return {
      ...base,
      displayName: def.displayName,
      description: def.description,
      progressPercent: computePercentBounded(base.currentLevelXp, base.nextLevelXpRequired),
      remainingXpToNextLevel: Math.max(0, base.nextLevelXpRequired - base.currentLevelXp),
    }
  }
  return {
    study: buildOne('study'),
    tft: buildOne('tft'),
    life: buildOne('life'),
  }
}

export function computeOverallProgressSummary(params: {
  entries: readonly XPEntry[]
  todayDateKey: string
  nowIso: string
}): VerifiedOverallProgressionSummary {
  const profile = buildRpgProfileFromLedger({
    entries: params.entries,
    nowIso: params.nowIso,
  })
  const dailyXpEarnedToday = params.entries
    .filter((e) => e.dateKey === params.todayDateKey && e.deltaXp > 0)
    .reduce((sum, e) => sum + e.deltaXp, 0)
  return {
    overallLevel: profile.overallLevel,
    totalXp: profile.totalXp,
    currentLevelXp: profile.currentLevelXp,
    nextLevelXpRequired: profile.nextLevelXpRequired,
    progressPercent: computePercentBounded(profile.currentLevelXp, profile.nextLevelXpRequired),
    remainingXpToNextLevel: Math.max(0, profile.nextLevelXpRequired - profile.currentLevelXp),
    dailyXpEarnedToday,
    dailyXpRemainingToday: Math.max(0, DAILY_XP_CAP_V1 - dailyXpEarnedToday),
    dailyXpCap: DAILY_XP_CAP_V1,
  }
}

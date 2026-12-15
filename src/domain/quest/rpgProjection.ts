import type {
  Achievement,
  AchievementId,
  CharacterAvatarConfig,
  CharacterEquippedCosmetics,
  CosmeticRewardDefinition,
  PersistedRPGProfile,
  Quest,
  RewardUnlock,
  SkillDomainId,
  XPEntry,
} from './questTypes'
import {
  evaluateUnlockedCosmeticRewards,
  getCosmeticRewardDefinition,
  type EvaluatedCosmeticReward,
} from './rewardCatalog'
import {
  computeOverallProgressSummary,
  summarizeSkillProgression,
  type VerifiedOverallProgressionSummary,
  type VerifiedSkillSnapshot,
} from './skillProgression'
import { evaluateSkillTree, type EvaluatedSkillTree } from './skillTree'
import { ACHIEVEMENT_CATALOG_V1, type AchievementCatalogItem } from './xpEngine'

export const DEFAULT_CHARACTER_ID = 'char_mylife_primary' as const

export const DEFAULT_CHARACTER_AVATAR_CONFIG: CharacterAvatarConfig = {
  style: 'arcane_crest',
  accentFrame: 'navy_gold',
} as const

export type RpgProjectionConsistencyStatus =
  | 'EMPTY_CONSISTENT'
  | 'CONSISTENT'
  | 'PROFILE_MISSING'
  | 'PROFILE_INVALID'
  | 'PROFILE_STALE_OR_MISMATCHED'
  | 'ORPHAN_COMPLETED_QUEST'
  | 'INVALID_LEDGER_DATA'

export interface RPGCharacterSummaryProjection {
  readonly characterId: string
  readonly displayName: string
  readonly avatarConfig: CharacterAvatarConfig
  readonly fallbackPersonalAvatarDataUrl: string | null
  readonly equippedTitle: CosmeticRewardDefinition | null
  readonly equippedBadge: CosmeticRewardDefinition | null
  readonly equippedFrame: CosmeticRewardDefinition | null
  readonly equippedTheme: CosmeticRewardDefinition | null
  readonly createdAt: string | null
  readonly updatedAt: string
}

export interface RPGAchievementProjectionItem extends AchievementCatalogItem {
  readonly unlocked: boolean
  readonly unlockedAt: string | null
  readonly verifiedMetrics: Readonly<Record<string, number>> | null
}

export interface RPGAchievementsProjection {
  readonly items: readonly RPGAchievementProjectionItem[]
  readonly unlocked: readonly Achievement[]
  readonly unlockedCount: number
  readonly totalCount: number
}

export interface RPGRewardsProjection {
  readonly availableTickets: readonly RewardUnlock[]
  readonly redeemedTickets: readonly RewardUnlock[]
  readonly catalogRewards: readonly EvaluatedCosmeticReward[]
  readonly unlockedCatalogCount: number
  readonly totalCatalogCount: number
}

export interface RPGConsistencyProjection {
  readonly status: RpgProjectionConsistencyStatus
  readonly reason: string
  readonly canAutoRebuild: boolean
  readonly requiresExplicitConfirmation: boolean
  readonly orphanCompletedQuestIds: readonly string[]
}

export interface RPGStateProjection {
  readonly character: RPGCharacterSummaryProjection
  readonly overall: VerifiedOverallProgressionSummary
  readonly skills: Readonly<Record<SkillDomainId, VerifiedSkillSnapshot>>
  readonly skillTree: EvaluatedSkillTree
  readonly achievements: RPGAchievementsProjection
  readonly rewards: RPGRewardsProjection
  readonly completedQuestCount: number
  readonly consistency: RPGConsistencyProjection
}

function resolveVerifiedEquippedCosmetic(
  rewardId: string | undefined,
  unlockedCatalogIds: ReadonlySet<string>
): CosmeticRewardDefinition | null {
  if (!rewardId || !unlockedCatalogIds.has(rewardId)) return null
  return getCosmeticRewardDefinition(rewardId) ?? null
}

/**
 * Pure read-only RPG projection consumed by UI and selectors so visual layers
 * never recalculate XP formulas, skill trees, achievement rules, or reward eligibility.
 */
export function buildRpgProjection(params: {
  authoritativeProfile: PersistedRPGProfile
  storedProfile?: PersistedRPGProfile | null
  completedQuests: readonly Quest[]
  ledgerEntries: readonly XPEntry[]
  todayDateKey: string
  nowIso: string
  consistency: RPGConsistencyProjection
  personalDisplayName?: string | null
  personalAvatarDataUrl?: string | null
}): RPGStateProjection {
  const { authoritativeProfile, storedProfile } = params
  const overall = computeOverallProgressSummary({
    entries: params.ledgerEntries,
    todayDateKey: params.todayDateKey,
    nowIso: params.nowIso,
  })
  const skills = summarizeSkillProgression({
    profile: authoritativeProfile,
  })
  const skillTree = evaluateSkillTree({
    completedQuests: params.completedQuests,
    ledgerEntries: params.ledgerEntries,
    rpgProfile: authoritativeProfile,
  })

  const unlockedAchById = new Map<AchievementId, Achievement>(
    authoritativeProfile.achievements.map((a) => [a.achievementId, a])
  )
  const achievementItems: RPGAchievementProjectionItem[] = ACHIEVEMENT_CATALOG_V1.map((spec) => {
    const found = unlockedAchById.get(spec.achievementId)
    return {
      ...spec,
      unlocked: Boolean(found),
      unlockedAt: found?.unlockedAt ?? null,
      verifiedMetrics: found?.verifiedMetrics ?? null,
    }
  })

  const catalogRewards = evaluateUnlockedCosmeticRewards({
    overallLevel: overall.overallLevel,
    achievements: authoritativeProfile.achievements,
    unlockedSkillTreeNodeIds: skillTree.unlockedNodeIds,
  })
  const unlockedCatalogIds = new Set(
    catalogRewards.filter((r) => r.unlocked).map((r) => r.rewardId)
  )

  const equippedSource: CharacterEquippedCosmetics =
    storedProfile?.equippedCosmetics ?? authoritativeProfile.equippedCosmetics ?? {}

  const character: RPGCharacterSummaryProjection = {
    characterId:
      storedProfile?.characterId ??
      authoritativeProfile.characterId ??
      DEFAULT_CHARACTER_ID,
    displayName:
      storedProfile?.displayName?.trim() ||
      authoritativeProfile.displayName?.trim() ||
      params.personalDisplayName?.trim() ||
      'Nhà Lữ Hành MyLife',
    avatarConfig:
      storedProfile?.avatarConfig ??
      authoritativeProfile.avatarConfig ??
      DEFAULT_CHARACTER_AVATAR_CONFIG,
    fallbackPersonalAvatarDataUrl: params.personalAvatarDataUrl ?? null,
    equippedTitle: resolveVerifiedEquippedCosmetic(equippedSource.titleRewardId, unlockedCatalogIds),
    equippedBadge: resolveVerifiedEquippedCosmetic(equippedSource.badgeRewardId, unlockedCatalogIds),
    equippedFrame: resolveVerifiedEquippedCosmetic(equippedSource.frameRewardId, unlockedCatalogIds),
    equippedTheme: resolveVerifiedEquippedCosmetic(equippedSource.themeRewardId, unlockedCatalogIds),
    createdAt:
      storedProfile?.createdAt ??
      authoritativeProfile.createdAt ??
      params.ledgerEntries[0]?.createdAt ??
      null,
    updatedAt: storedProfile?.updatedAt ?? authoritativeProfile.updatedAt,
  }

  return {
    character,
    overall,
    skills,
    skillTree,
    achievements: {
      items: achievementItems,
      unlocked: authoritativeProfile.achievements,
      unlockedCount: authoritativeProfile.achievements.length,
      totalCount: ACHIEVEMENT_CATALOG_V1.length,
    },
    rewards: {
      availableTickets: authoritativeProfile.rewardUnlocks.filter((r) => r.status === 'available'),
      redeemedTickets: authoritativeProfile.rewardUnlocks.filter((r) => r.status === 'redeemed'),
      catalogRewards,
      unlockedCatalogCount: unlockedCatalogIds.size,
      totalCatalogCount: catalogRewards.length,
    },
    completedQuestCount: authoritativeProfile.completedQuestCount,
    consistency: params.consistency,
  }
}

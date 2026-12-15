export const QUEST_DOMAIN_SCHEMA_VERSION = 1 as const
export const XP_FORMULA_VERSION = 'v1' as const

export type QuestCategory = 'study' | 'tft' | 'life'

export type QuestEffortFeedback = 'too_easy' | 'about_right' | 'too_hard'

export type QuestFeedbackReasonCode =
  | 'not_enough_time'
  | 'too_difficult'
  | 'unclear'
  | 'no_longer_relevant'
  | 'priority_changed'
  | 'other'

export type QuestDifficulty = 'easy' | 'normal' | 'hard' | 'epic'

export type QuestLifecycleStatus =
  | 'generated'
  | 'pending_approval'
  | 'edited'
  | 'accepted'
  | 'in_progress'
  | 'completed'
  | 'rejected'
  | 'expired'
  | 'cancelled'
  | 'deferred'

export type QuestProposalStatus =
  | 'generated'
  | 'pending_approval'
  | 'edited'
  | 'rejected'
  | 'expired'
  | 'cancelled'
  | 'deferred'

export type ActiveQuestStatus =
  | 'accepted'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'expired'

export type QuestAgentKey =
  | 'quest_master'
  | 'study_agent'
  | 'tft_agent'
  | 'life_agent'
  | 'review_agent'
  | 'system'

export interface QuestAcceptanceCriterion {
  readonly id: string
  readonly text: string
  readonly completed: boolean
}

export interface QuestAcceptanceCriteria {
  readonly items: readonly QuestAcceptanceCriterion[]
  readonly criteriaHash: string
}

export interface QuestReward {
  readonly xpReward: number
  readonly formulaVersion: typeof XP_FORMULA_VERSION
  readonly category: QuestCategory
  readonly computedFrom: {
    readonly difficulty: QuestDifficulty
    readonly estMinutes: number
    readonly criteriaCount: number
  }
  readonly antiFarmZeroed?: boolean
}

export interface QuestSource {
  readonly agentKey: QuestAgentKey
  readonly origin: 'ai_generated' | 'deterministic_rule' | 'user_edited'
  readonly sourceJobId?: string
  readonly idempotencyKey: string
}

export interface QuestInputVersion {
  readonly projectionRevision: number
  readonly vaultGeneration: number
  readonly inputHash: string
  readonly formulaVersion: typeof XP_FORMULA_VERSION
}

export interface QuestTransitionRecord {
  readonly from: QuestLifecycleStatus | 'initial'
  readonly to: QuestLifecycleStatus
  readonly actor: 'system' | 'user' | 'security_guard'
  readonly reasonCode: string
  readonly at: string
  readonly note?: string
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}

export interface QuestSuggestedTimeWindow {
  readonly startIso: string
  readonly endIso: string
}

/**
 * AI/Rule staging proposal — physically separate from accepted user Quests and TaskItems.
 * Zero XP and zero Local Task mutations allowed while in proposal stage.
 */
export interface QuestProposal {
  readonly schemaVersion: typeof QUEST_DOMAIN_SCHEMA_VERSION
  readonly proposalId: string
  readonly status: QuestProposalStatus
  readonly guardLevel: 'L1' | 'L2'
  readonly title: string
  readonly description: string
  readonly category: QuestCategory
  readonly difficulty: QuestDifficulty
  readonly estMinutes: number
  readonly suggestedDeadline?: string
  readonly suggestedTimeWindow?: QuestSuggestedTimeWindow
  readonly relatedGoalId?: string
  readonly relatedTaskId?: string
  readonly acceptanceCriteria: readonly QuestAcceptanceCriterion[]
  readonly reason: string
  readonly source: QuestSource
  readonly inputVersion: QuestInputVersion
  readonly previewReward: QuestReward
  readonly transitionHistory: readonly QuestTransitionRecord[]
  readonly createdAt: string
  readonly updatedAt: string
  readonly expiresAt?: string
}

/**
 * Accepted / Active / Completed user Quest domain entity.
 * Created ONLY via explicit user acceptance from a valid QuestProposal.
 */
export interface Quest {
  readonly schemaVersion: typeof QUEST_DOMAIN_SCHEMA_VERSION
  readonly id: string
  readonly sourceProposalId: string
  readonly status: ActiveQuestStatus
  readonly title: string
  readonly normalizedTitleHash: string
  readonly description: string
  readonly category: QuestCategory
  readonly difficulty: QuestDifficulty
  readonly estMinutes: number
  readonly suggestedDeadline?: string
  readonly suggestedTimeWindow?: QuestSuggestedTimeWindow
  readonly relatedGoalId?: string
  readonly linkedTaskId?: string
  readonly acceptanceCriteria: readonly QuestAcceptanceCriterion[]
  readonly criteriaHash: string
  readonly reason: string
  readonly source: QuestSource
  readonly inputVersion: QuestInputVersion
  readonly reward: QuestReward
  readonly transitionHistory: readonly QuestTransitionRecord[]
  readonly acceptedAt: string
  readonly startedAt?: string
  readonly completedAt?: string
  readonly actualMinutes?: number
  readonly effortFeedback?: QuestEffortFeedback
  readonly cancelledAt?: string
  readonly expiredAt?: string
  readonly createdAt: string
  readonly updatedAt: string
}

export interface SkillProgress {
  readonly category: QuestCategory
  readonly level: number
  readonly totalXp: number
  readonly currentLevelXp: number
  readonly nextLevelXpRequired: number
  readonly questsCompleted: number
}

export type SkillDomainId = QuestCategory

export type CharacterAvatarStyle =
  | 'arcane_crest'
  | 'minimal_sigil'
  | 'study_owl'
  | 'strategy_rook'
  | 'life_sprout'

export type CharacterAccentFrame = 'navy_gold' | 'cyan_astral' | 'violet_rune'

export interface CharacterAvatarConfig {
  readonly style: CharacterAvatarStyle
  readonly accentFrame: CharacterAccentFrame
}

export interface CharacterEquippedCosmetics {
  readonly titleRewardId?: string
  readonly badgeRewardId?: string
  readonly frameRewardId?: string
  readonly themeRewardId?: string
}

export interface RPGProfile {
  readonly schemaVersion: typeof QUEST_DOMAIN_SCHEMA_VERSION
  readonly overallLevel: number
  readonly totalXp: number
  readonly currentLevelXp: number
  readonly nextLevelXpRequired: number
  readonly xpFormulaVersion: typeof XP_FORMULA_VERSION
  readonly skills: Readonly<Record<QuestCategory, SkillProgress>>
  readonly completedQuestCount: number
  readonly updatedAt: string
}

export interface PersistedRPGProfile extends RPGProfile {
  readonly id: 'rpg_profile_v1'
  readonly characterId?: string
  readonly displayName?: string
  readonly avatarConfig?: CharacterAvatarConfig
  readonly equippedCosmetics?: CharacterEquippedCosmetics
  readonly createdAt?: string
  readonly achievements: readonly Achievement[]
  readonly rewardUnlocks: readonly RewardUnlock[]
  readonly ledgerEntryCount: number
  readonly lastLedgerEntryId?: string
  readonly ledgerDigest: string
}

export interface XPEntry {
  readonly schemaVersion: typeof QUEST_DOMAIN_SCHEMA_VERSION
  readonly entryId: string
  readonly idempotencyKey: string
  readonly questId: string
  readonly category: QuestCategory
  readonly entryType: 'quest_completion' | 'correction'
  readonly deltaXp: number
  readonly rawComputedXp: number
  readonly cappedByDailyLimit: boolean
  readonly antiFarmZeroed: boolean
  readonly formulaVersion: typeof XP_FORMULA_VERSION
  readonly criteriaHash: string
  readonly dateKey: string
  readonly createdAt: string
  readonly note?: string
  readonly refEntryId?: string
}

export type AchievementId =
  | 'ach_first_quest'
  | 'ach_week_rhythm_5'
  | 'ach_recovery_return'
  | 'ach_study_scholar_10'
  | 'ach_tft_analyst_5'
  | 'ach_life_architect_10'
  | 'ach_epic_conqueror'

export interface Achievement {
  readonly schemaVersion: typeof QUEST_DOMAIN_SCHEMA_VERSION
  readonly achievementId: AchievementId
  readonly title: string
  readonly description: string
  readonly domain: 'overall' | QuestCategory
  readonly unlockedAt: string
  readonly verifiedMetrics: Readonly<Record<string, number>>
}

export interface RewardUnlock {
  readonly schemaVersion: typeof QUEST_DOMAIN_SCHEMA_VERSION
  readonly ticketId: string
  readonly triggerType: 'level_up' | 'achievement'
  readonly triggerRef: string
  readonly title: string
  readonly unlockedAt: string
  readonly status: 'available' | 'redeemed'
  readonly redeemedAt?: string
  readonly selfConfirmedNote?: string
}

export type CosmeticRewardCategory =
  | 'character_title'
  | 'profile_decoration'
  | 'skill_tree_node'
  | 'cosmetic_badge'
  | 'visual_theme'

export type CosmeticRewardTriggerType = 'level_up' | 'achievement' | 'skill_tree_node'

export interface CosmeticRewardDefinition {
  readonly rewardId: string
  readonly category: CosmeticRewardCategory
  readonly name: string
  readonly description: string
  readonly triggerType: CosmeticRewardTriggerType
  readonly triggerRef: string
  readonly cosmeticToken: string
}

export interface SkillTreeUnlockConditions {
  readonly minSkillLevel: number
  readonly minCompletedQuests: number
  readonly minTotalMinutes?: number
  readonly minUniqueTitles?: number
  readonly minDistinctGoals?: number
  readonly minDifficultyCount?: {
    readonly difficulty: QuestDifficulty
    readonly count: number
  }
}

export interface SkillTreeNodeDefinition {
  readonly nodeId: string
  readonly skillDomain: SkillDomainId
  readonly tier: 1 | 2 | 3
  readonly name: string
  readonly description: string
  readonly prerequisites: readonly string[]
  readonly unlockConditions: SkillTreeUnlockConditions
  readonly rewardId?: string
}

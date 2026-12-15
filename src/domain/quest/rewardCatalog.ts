import type {
  Achievement,
  CosmeticRewardCategory,
  CosmeticRewardDefinition,
  PersistedRPGProfile,
} from './questTypes'

export class RewardCatalogError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RewardCatalogError'
    this.code = code
  }
}

const FORBIDDEN_MONETARY_PATTERN =
  /\b(vnd|usd|eur|money|tiền|mua\s*bằng|thanh\s*toán|payment|billing|purchase|ví\s*sinh\s*hoạt|ví\s*tiết\s*kiệm|finance|journal)\b/i

export const REWARD_CATALOG_V1: readonly CosmeticRewardDefinition[] = [
  // Character Titles
  {
    rewardId: 'cos_title_starter',
    category: 'character_title',
    name: 'Người khởi bước',
    description: 'Danh hiệu mở khóa khi đạt Cấp tổng thể 2.',
    triggerType: 'level_up',
    triggerRef: '2',
    cosmeticToken: 'title:starter',
  },
  {
    rewardId: 'cos_title_scholar',
    category: 'character_title',
    name: 'Học giả kiên trì',
    description: 'Danh hiệu dành cho người hoàn thành thành tích Học giả kiên trì.',
    triggerType: 'achievement',
    triggerRef: 'ach_study_scholar_10',
    cosmeticToken: 'title:scholar',
  },
  {
    rewardId: 'cos_title_strategist',
    category: 'character_title',
    name: 'Chiến lược gia tỉnh táo',
    description: 'Danh hiệu cho người rèn luyện kỹ năng chiến thuật TFT có kiểm soát.',
    triggerType: 'achievement',
    triggerRef: 'ach_tft_analyst_5',
    cosmeticToken: 'title:strategist',
  },
  {
    rewardId: 'cos_title_architect',
    category: 'character_title',
    name: 'Kiến tạo nếp sống',
    description: 'Danh hiệu tôn vinh việc nuôi dưỡng các mục tiêu đời sống thực tế.',
    triggerType: 'achievement',
    triggerRef: 'ach_life_architect_10',
    cosmeticToken: 'title:architect',
  },
  {
    rewardId: 'cos_title_recovery',
    category: 'character_title',
    name: 'Người trở lại vững vàng',
    description: 'Danh hiệu ghi nhận sự trở lại nhẹ nhàng sau quãng nghỉ dài.',
    triggerType: 'achievement',
    triggerRef: 'ach_recovery_return',
    cosmeticToken: 'title:recovery',
  },

  // Cosmetic Badges
  {
    rewardId: 'cos_badge_first_step',
    category: 'cosmetic_badge',
    name: 'Huy hiệu Khởi hành',
    description: 'Huy hiệu kỷ niệm Quest đầu tiên được xác minh.',
    triggerType: 'achievement',
    triggerRef: 'ach_first_quest',
    cosmeticToken: 'badge:compass',
  },
  {
    rewardId: 'cos_badge_rhythm_5',
    category: 'cosmetic_badge',
    name: 'Huy hiệu Nhịp độ',
    description: 'Huy hiệu dành cho nhịp hoạt động 5 ngày trong một cửa sổ 7 ngày.',
    triggerType: 'achievement',
    triggerRef: 'ach_week_rhythm_5',
    cosmeticToken: 'badge:pulse',
  },

  // Profile Decorations / Frames
  {
    rewardId: 'cos_deco_navy_gold',
    category: 'profile_decoration',
    name: 'Viền Khung Tĩnh Lặng',
    description: 'Khung trang trí nhân vật mở khóa khi đạt Cấp tổng thể 4.',
    triggerType: 'level_up',
    triggerRef: '4',
    cosmeticToken: 'frame:navy_gold_crest',
  },
  {
    rewardId: 'cos_deco_epic_aura',
    category: 'profile_decoration',
    name: 'Hào Quang Sử Thi',
    description: 'Trang trí hồ sơ mở khóa khi chinh phục 1 Epic Quest hợp lệ.',
    triggerType: 'achievement',
    triggerRef: 'ach_epic_conqueror',
    cosmeticToken: 'frame:epic_aura',
  },

  // Future Visual Themes (purely cosmetic descriptor tokens)
  {
    rewardId: 'cos_theme_astral_cyan',
    category: 'visual_theme',
    name: 'Sắc Lam Tinh Tú',
    description: 'Bảng màu trang trí nhân vật mở khóa ở Cấp tổng thể 3.',
    triggerType: 'level_up',
    triggerRef: '3',
    cosmeticToken: 'theme:astral_cyan',
  },

  // Skill Tree Node Rewards
  {
    rewardId: 'cos_node_study_capstone',
    category: 'skill_tree_node',
    name: 'Ấn Ký Học Giả Hệ Thống',
    description: 'Phần thưởng thông tin khi khai thông trọn nhánh Study.',
    triggerType: 'skill_tree_node',
    triggerRef: 'st_study_capstone',
    cosmeticToken: 'sigil:study_capstone',
  },
  {
    rewardId: 'cos_node_tft_capstone',
    category: 'skill_tree_node',
    name: 'Ấn Ký Chiến Lược Bản Lĩnh',
    description: 'Phần thưởng thông tin khi khai thông trọn nhánh TFT.',
    triggerType: 'skill_tree_node',
    triggerRef: 'st_tft_capstone',
    cosmeticToken: 'sigil:tft_capstone',
  },
  {
    rewardId: 'cos_node_life_capstone',
    category: 'skill_tree_node',
    name: 'Ấn Ký Kiến Trúc Đời Sống',
    description: 'Phần thưởng thông tin khi khai thông trọn nhánh Life.',
    triggerType: 'skill_tree_node',
    triggerRef: 'st_life_capstone',
    cosmeticToken: 'sigil:life_capstone',
  },
] as const

export function validateRewardCatalog(
  catalog: readonly CosmeticRewardDefinition[]
): void {
  const seenIds = new Set<string>()
  const seenTriggers = new Set<string>()

  for (const item of catalog) {
    if (!item.rewardId.trim()) {
      throw new RewardCatalogError('INVALID_REWARD_ID', 'rewardId không được để trống.')
    }
    if (seenIds.has(item.rewardId)) {
      throw new RewardCatalogError('DUPLICATE_REWARD_ID', `Trùng rewardId "${item.rewardId}".`)
    }
    seenIds.add(item.rewardId)

    const triggerKey = `${item.triggerType}:${item.triggerRef}`
    if (seenTriggers.has(triggerKey)) {
      throw new RewardCatalogError('DUPLICATE_REWARD_TRIGGER', `Trùng trigger "${triggerKey}".`)
    }
    seenTriggers.add(triggerKey)

    if (
      FORBIDDEN_MONETARY_PATTERN.test(item.name) ||
      FORBIDDEN_MONETARY_PATTERN.test(item.description) ||
      FORBIDDEN_MONETARY_PATTERN.test(item.cosmeticToken)
    ) {
      throw new RewardCatalogError(
        'NON_COSMETIC_REWARD_FORBIDDEN',
        `Phần thưởng "${item.rewardId}" phải thuần cosmetic/thông tin, không chứa yếu tố tiền tệ.`
      )
    }

    if (item.triggerType === 'level_up') {
      const lvl = Number(item.triggerRef)
      if (!Number.isSafeInteger(lvl) || lvl < 2) {
        throw new RewardCatalogError(
          'INVALID_REWARD_TRIGGER',
          `Phần thưởng "${item.rewardId}" có cấp kích hoạt không hợp lệ.`
        )
      }
    }
  }
}

validateRewardCatalog(REWARD_CATALOG_V1)

export interface EvaluatedCosmeticReward extends CosmeticRewardDefinition {
  readonly unlocked: boolean
}

const REWARD_BY_ID = new Map<string, CosmeticRewardDefinition>(
  REWARD_CATALOG_V1.map((item) => [item.rewardId, item])
)

export function getCosmeticRewardDefinition(
  rewardId: string
): CosmeticRewardDefinition | undefined {
  return REWARD_BY_ID.get(rewardId)
}

export function isCosmeticRewardCategoryMatch(
  rewardId: string,
  expectedCategory: CosmeticRewardCategory
): boolean {
  const def = REWARD_BY_ID.get(rewardId)
  return Boolean(def && def.category === expectedCategory)
}

export function evaluateUnlockedCosmeticRewards(params: {
  overallLevel: number
  achievements: readonly Achievement[]
  unlockedSkillTreeNodeIds: ReadonlySet<string>
  catalog?: readonly CosmeticRewardDefinition[]
}): EvaluatedCosmeticReward[] {
  const catalog = params.catalog ?? REWARD_CATALOG_V1
  const unlockedAchievementIds = new Set(params.achievements.map((a) => a.achievementId))

  return catalog.map((item) => {
    let unlocked = false
    if (item.triggerType === 'level_up') {
      const reqLevel = Number(item.triggerRef)
      unlocked = Number.isSafeInteger(reqLevel) && params.overallLevel >= reqLevel
    } else if (item.triggerType === 'achievement') {
      unlocked = unlockedAchievementIds.has(item.triggerRef as Achievement['achievementId'])
    } else if (item.triggerType === 'skill_tree_node') {
      unlocked = params.unlockedSkillTreeNodeIds.has(item.triggerRef)
    }
    return {
      ...item,
      unlocked,
    }
  })
}

export function buildUnlockedCosmeticIdSet(params: {
  profile: Pick<PersistedRPGProfile, 'overallLevel' | 'achievements'>
  unlockedSkillTreeNodeIds: ReadonlySet<string>
}): Set<string> {
  const evaluated = evaluateUnlockedCosmeticRewards({
    overallLevel: params.profile.overallLevel,
    achievements: params.profile.achievements,
    unlockedSkillTreeNodeIds: params.unlockedSkillTreeNodeIds,
  })
  return new Set(evaluated.filter((r) => r.unlocked).map((r) => r.rewardId))
}

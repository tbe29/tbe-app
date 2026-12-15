import { computeNormalizedTitleHash } from './hashUtil'
import type {
  Quest,
  QuestDifficulty,
  RPGProfile,
  SkillDomainId,
  SkillTreeNodeDefinition,
  XPEntry,
} from './questTypes'
import { extractVerifiedCompletedQuests } from './skillProgression'

export class SkillTreeError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'SkillTreeError'
    this.code = code
  }
}

export const SKILL_TREE_NODES_V1: readonly SkillTreeNodeDefinition[] = [
  // ── STUDY / KNOWLEDGE (Option B Core + 2 Parallel Branches + Capstone) ──
  {
    nodeId: 'st_study_core',
    skillDomain: 'study',
    tier: 1,
    name: 'Nền tảng học chủ động',
    description: 'Hoàn thành Study Quest đầu tiên có tiêu chí kiểm chứng.',
    prerequisites: [],
    unlockConditions: {
      minSkillLevel: 1,
      minCompletedQuests: 1,
    },
  },
  {
    nodeId: 'st_study_focus',
    skillDomain: 'study',
    tier: 2,
    name: 'Tập trung sâu (Deep Work)',
    description: 'Rèn thói quen học liền mạch từ 3 Study Quests (>= 60 phút tích lũy).',
    prerequisites: ['st_study_core'],
    unlockConditions: {
      minSkillLevel: 2,
      minCompletedQuests: 3,
      minTotalMinutes: 60,
    },
  },
  {
    nodeId: 'st_study_recall',
    skillDomain: 'study',
    tier: 2,
    name: 'Truy hồi trí nhớ bền vững',
    description: 'Ôn tập chủ động bền bỉ đạt Study Level 3 và 6 Study Quests.',
    prerequisites: ['st_study_focus'],
    unlockConditions: {
      minSkillLevel: 3,
      minCompletedQuests: 6,
    },
  },
  {
    nodeId: 'st_study_problem',
    skillDomain: 'study',
    tier: 2,
    name: 'Giải quyết vấn đề có cấu trúc',
    description: 'Thực hành ít nhất 2 chủ đề học tập khác nhau qua 3 Study Quests.',
    prerequisites: ['st_study_core'],
    unlockConditions: {
      minSkillLevel: 2,
      minCompletedQuests: 3,
      minUniqueTitles: 2,
    },
  },
  {
    nodeId: 'st_study_applied',
    skillDomain: 'study',
    tier: 2,
    name: 'Làm chủ kiến thức ứng dụng',
    description: 'Hoàn thành 8 Study Quests bao gồm ít nhất 1 thử thách độ khó Hard trở lên.',
    prerequisites: ['st_study_problem'],
    unlockConditions: {
      minSkillLevel: 4,
      minCompletedQuests: 8,
      minDifficultyCount: { difficulty: 'hard', count: 1 },
    },
  },
  {
    nodeId: 'st_study_capstone',
    skillDomain: 'study',
    tier: 3,
    name: 'Học giả hệ thống',
    description: 'Khai thông cả hai nhánh Tập trung & Ứng dụng với >= 300 phút học tập xác minh.',
    prerequisites: ['st_study_recall', 'st_study_applied'],
    unlockConditions: {
      minSkillLevel: 5,
      minCompletedQuests: 12,
      minTotalMinutes: 300,
    },
    rewardId: 'cos_node_study_capstone',
  },

  // ── TFT / STRATEGY (100% controllable drills — strictly zero LP/winrate checks) ──
  {
    nodeId: 'st_tft_core',
    skillDomain: 'tft',
    tier: 1,
    name: 'Nền tảng kinh tế & nhịp độ',
    description: 'Hoàn thành TFT Drill Quest đầu tiên tập trung vào kỹ năng kiểm soát được.',
    prerequisites: [],
    unlockConditions: {
      minSkillLevel: 1,
      minCompletedQuests: 1,
    },
  },
  {
    nodeId: 'st_tft_scout',
    skillDomain: 'tft',
    tier: 2,
    name: 'Đọc bàn & quan sát lobby',
    description: 'Thực hành 3 TFT Quests và đạt TFT Level 2.',
    prerequisites: ['st_tft_core'],
    unlockConditions: {
      minSkillLevel: 2,
      minCompletedQuests: 3,
    },
  },
  {
    nodeId: 'st_tft_position',
    skillDomain: 'tft',
    tier: 2,
    name: 'Tối ưu vị trí giao tranh',
    description: 'Hoàn thành 5 TFT Quests và đạt TFT Level 3.',
    prerequisites: ['st_tft_scout'],
    unlockConditions: {
      minSkillLevel: 3,
      minCompletedQuests: 5,
    },
  },
  {
    nodeId: 'st_tft_flex',
    skillDomain: 'tft',
    tier: 2,
    name: 'Xoay bài linh hoạt',
    description: 'Luyện tối thiểu 2 bài tập TFT khác biệt qua 3 Quests.',
    prerequisites: ['st_tft_core'],
    unlockConditions: {
      minSkillLevel: 2,
      minCompletedQuests: 3,
      minUniqueTitles: 2,
    },
  },
  {
    nodeId: 'st_tft_timer',
    skillDomain: 'tft',
    tier: 2,
    name: 'Ra quyết định dưới áp lực thời gian',
    description: 'Đạt TFT Level 4 với 7 Quests gồm ít nhất 1 bài tập Hard trở lên.',
    prerequisites: ['st_tft_flex'],
    unlockConditions: {
      minSkillLevel: 4,
      minCompletedQuests: 7,
      minDifficultyCount: { difficulty: 'hard', count: 1 },
    },
  },
  {
    nodeId: 'st_tft_capstone',
    skillDomain: 'tft',
    tier: 3,
    name: 'Chiến lược gia bản lĩnh',
    description: 'Kết hợp quan sát lobby và xoay bài linh hoạt với >= 3 loại drill khác nhau.',
    prerequisites: ['st_tft_position', 'st_tft_timer'],
    unlockConditions: {
      minSkillLevel: 5,
      minCompletedQuests: 10,
      minUniqueTitles: 3,
    },
    rewardId: 'cos_node_tft_capstone',
  },

  // ── LIFE / PERSONAL DEVELOPMENT ──
  {
    nodeId: 'st_life_core',
    skillDomain: 'life',
    tier: 1,
    name: 'Quan sát nhịp sống tự nhiên',
    description: 'Hoàn thành Life Quest đầu tiên gắn với hành động thực tế.',
    prerequisites: [],
    unlockConditions: {
      minSkillLevel: 1,
      minCompletedQuests: 1,
    },
  },
  {
    nodeId: 'st_life_planning',
    skillDomain: 'life',
    tier: 2,
    name: 'Lập kế hoạch thực tế',
    description: 'Đạt Life Level 2 với 3 Life Quests hoàn thành.',
    prerequisites: ['st_life_core'],
    unlockConditions: {
      minSkillLevel: 2,
      minCompletedQuests: 3,
    },
  },
  {
    nodeId: 'st_life_execution',
    skillDomain: 'life',
    tier: 2,
    name: 'Hoàn thành việc trọng tâm',
    description: 'Đạt Life Level 3 với 6 Life Quests hoàn thành.',
    prerequisites: ['st_life_planning'],
    unlockConditions: {
      minSkillLevel: 3,
      minCompletedQuests: 6,
    },
  },
  {
    nodeId: 'st_life_energy',
    skillDomain: 'life',
    tier: 2,
    name: 'Chăm sóc năng lượng & môi trường',
    description: 'Đa dạng hóa ít nhất 2 hoạt động Life khác nhau qua 3 Quests.',
    prerequisites: ['st_life_core'],
    unlockConditions: {
      minSkillLevel: 2,
      minCompletedQuests: 3,
      minUniqueTitles: 2,
    },
  },
  {
    nodeId: 'st_life_balance',
    skillDomain: 'life',
    tier: 2,
    name: 'Cân bằng nhịp phục hồi',
    description: 'Đạt Life Level 4 với 8 Life Quests gồm ít nhất 1 thử thách Hard trở lên.',
    prerequisites: ['st_life_energy'],
    unlockConditions: {
      minSkillLevel: 4,
      minCompletedQuests: 8,
      minDifficultyCount: { difficulty: 'hard', count: 1 },
    },
  },
  {
    nodeId: 'st_life_capstone',
    skillDomain: 'life',
    tier: 3,
    name: 'Kiến trúc sư đời sống',
    description: 'Khai thông cả hai nhánh kế hoạch và năng lượng gắn với tối thiểu 2 mục tiêu.',
    prerequisites: ['st_life_execution', 'st_life_balance'],
    unlockConditions: {
      minSkillLevel: 5,
      minCompletedQuests: 12,
      minDistinctGoals: 2,
    },
    rewardId: 'cos_node_life_capstone',
  },
] as const

const DIFFICULTY_RANK: Readonly<Record<QuestDifficulty, number>> = {
  easy: 1,
  normal: 2,
  hard: 3,
  epic: 4,
}

export function validateSkillTreeDefinitions(
  nodes: readonly SkillTreeNodeDefinition[]
): void {
  const nodeById = new Map<string, SkillTreeNodeDefinition>()

  for (const node of nodes) {
    if (!node.nodeId.trim()) {
      throw new SkillTreeError('INVALID_NODE_ID', 'Skill Tree nodeId không được để trống.')
    }
    if (nodeById.has(node.nodeId)) {
      throw new SkillTreeError('DUPLICATE_NODE_ID', `Trùng Skill Tree nodeId "${node.nodeId}".`)
    }
    const cond = node.unlockConditions
    if (
      !Number.isSafeInteger(cond.minSkillLevel) ||
      cond.minSkillLevel < 1 ||
      !Number.isSafeInteger(cond.minCompletedQuests) ||
      cond.minCompletedQuests < 1
    ) {
      throw new SkillTreeError(
        'INVALID_UNLOCK_CONDITION',
        `Node "${node.nodeId}" có minSkillLevel hoặc minCompletedQuests không hợp lệ.`
      )
    }
    if (
      (cond.minTotalMinutes !== undefined &&
        (!Number.isSafeInteger(cond.minTotalMinutes) || cond.minTotalMinutes < 1)) ||
      (cond.minUniqueTitles !== undefined &&
        (!Number.isSafeInteger(cond.minUniqueTitles) || cond.minUniqueTitles < 1)) ||
      (cond.minDistinctGoals !== undefined &&
        (!Number.isSafeInteger(cond.minDistinctGoals) || cond.minDistinctGoals < 1))
    ) {
      throw new SkillTreeError(
        'INVALID_UNLOCK_CONDITION',
        `Node "${node.nodeId}" chứa ngưỡng điều kiện âm hoặc bằng 0.`
      )
    }
    if (cond.minUniqueTitles !== undefined && cond.minUniqueTitles > cond.minCompletedQuests) {
      throw new SkillTreeError(
        'CONTRADICTORY_CONDITION',
        `Node "${node.nodeId}" yêu cầu minUniqueTitles (${cond.minUniqueTitles}) > minCompletedQuests (${cond.minCompletedQuests}).`
      )
    }
    if (cond.minDifficultyCount) {
      if (
        !(cond.minDifficultyCount.difficulty in DIFFICULTY_RANK) ||
        !Number.isSafeInteger(cond.minDifficultyCount.count) ||
        cond.minDifficultyCount.count < 1 ||
        cond.minDifficultyCount.count > cond.minCompletedQuests
      ) {
        throw new SkillTreeError(
          'CONTRADICTORY_CONDITION',
          `Node "${node.nodeId}" có điều kiện độ khó mâu thuẫn với minCompletedQuests.`
        )
      }
    }
    nodeById.set(node.nodeId, node)
  }

  for (const node of nodes) {
    const seenPrereqs = new Set<string>()
    for (const prereqId of node.prerequisites) {
      if (prereqId === node.nodeId) {
        throw new SkillTreeError(
          'CYCLIC_PREREQUISITE',
          `Node "${node.nodeId}" tự tham chiếu chính mình làm điều kiện tiên quyết.`
        )
      }
      if (seenPrereqs.has(prereqId)) {
        throw new SkillTreeError(
          'DUPLICATE_PREREQUISITE',
          `Node "${node.nodeId}" lặp điều kiện tiên quyết "${prereqId}".`
        )
      }
      seenPrereqs.add(prereqId)

      const parent = nodeById.get(prereqId)
      if (!parent) {
        throw new SkillTreeError(
          'MISSING_PREREQUISITE',
          `Node "${node.nodeId}" tham chiếu điều kiện tiên quyết không tồn tại: "${prereqId}".`
        )
      }
      if (parent.skillDomain !== node.skillDomain) {
        throw new SkillTreeError(
          'CROSS_DOMAIN_PREREQUISITE',
          `Node "${node.nodeId}" (${node.skillDomain}) không được phụ thuộc chéo nhánh "${prereqId}" (${parent.skillDomain}).`
        )
      }
      if (
        parent.unlockConditions.minSkillLevel > node.unlockConditions.minSkillLevel ||
        parent.unlockConditions.minCompletedQuests > node.unlockConditions.minCompletedQuests
      ) {
        throw new SkillTreeError(
          'CONTRADICTORY_CONDITION',
          `Node "${node.nodeId}" có ngưỡng mở khóa thấp hơn node cha "${prereqId}".`
        )
      }
    }
  }

  // DFS cycle detection across DAG
  const visitState = new Map<string, 'visiting' | 'visited'>()
  const visit = (nodeId: string): void => {
    const cur = visitState.get(nodeId)
    if (cur === 'visiting') {
      throw new SkillTreeError(
        'CYCLIC_PREREQUISITE',
        `Phát hiện chu trình phụ thuộc trong Skill Tree tại node "${nodeId}".`
      )
    }
    if (cur === 'visited') return
    visitState.set(nodeId, 'visiting')
    const node = nodeById.get(nodeId)!
    for (const prereqId of node.prerequisites) {
      visit(prereqId)
    }
    visitState.set(nodeId, 'visited')
  }

  for (const node of nodes) {
    visit(node.nodeId)
  }
}

validateSkillTreeDefinitions(SKILL_TREE_NODES_V1)

export interface EvaluatedSkillTreeNode extends SkillTreeNodeDefinition {
  readonly unlocked: boolean
  readonly prerequisitesMet: boolean
  readonly conditionsMet: boolean
  readonly progressSummary: {
    readonly skillLevel: number
    readonly completedQuests: number
    readonly totalMinutes: number
    readonly uniqueTitles: number
    readonly distinctGoals: number
  }
}

export interface EvaluatedSkillTreeBranch {
  readonly skillDomain: SkillDomainId
  readonly unlockedCount: number
  readonly totalCount: number
  readonly nodes: readonly EvaluatedSkillTreeNode[]
}

export interface EvaluatedSkillTree {
  readonly totalUnlockedCount: number
  readonly totalNodeCount: number
  readonly unlockedNodeIds: ReadonlySet<string>
  readonly branches: Readonly<Record<SkillDomainId, EvaluatedSkillTreeBranch>>
  readonly nodes: readonly EvaluatedSkillTreeNode[]
}

export function evaluateSkillTree(params: {
  completedQuests: readonly Quest[]
  ledgerEntries: readonly XPEntry[]
  rpgProfile: Pick<RPGProfile, 'skills'>
  nodes?: readonly SkillTreeNodeDefinition[]
}): EvaluatedSkillTree {
  const nodes = params.nodes ?? SKILL_TREE_NODES_V1
  validateSkillTreeDefinitions(nodes)

  const verifiedCompleted = extractVerifiedCompletedQuests({
    completedQuests: params.completedQuests,
    ledgerEntries: params.ledgerEntries,
  })

  const metricsByDomain: Record<
    SkillDomainId,
    {
      skillLevel: number
      completedQuests: number
      totalMinutes: number
      uniqueTitles: number
      distinctGoals: number
      quests: Quest[]
    }
  > = {
    study: { skillLevel: 1, completedQuests: 0, totalMinutes: 0, uniqueTitles: 0, distinctGoals: 0, quests: [] },
    tft: { skillLevel: 1, completedQuests: 0, totalMinutes: 0, uniqueTitles: 0, distinctGoals: 0, quests: [] },
    life: { skillLevel: 1, completedQuests: 0, totalMinutes: 0, uniqueTitles: 0, distinctGoals: 0, quests: [] },
  }

  for (const domain of ['study', 'tft', 'life'] as const) {
    const domainQuests = verifiedCompleted.filter((q) => q.category === domain)
    const uniqueTitleHashes = new Set(domainQuests.map((q) => computeNormalizedTitleHash(q.title)))
    const distinctGoals = new Set(
      domainQuests.map((q) => q.relatedGoalId).filter((g): g is string => Boolean(g))
    )
    metricsByDomain[domain] = {
      skillLevel: params.rpgProfile.skills[domain].level,
      completedQuests: domainQuests.length,
      totalMinutes: domainQuests.reduce((sum, q) => sum + q.estMinutes, 0),
      uniqueTitles: uniqueTitleHashes.size,
      distinctGoals: distinctGoals.size,
      quests: domainQuests,
    }
  }

  // Topological evaluation order guarantees prerequisites are evaluated before children
  const evaluatedById = new Map<string, EvaluatedSkillTreeNode>()
  const evaluateNode = (node: SkillTreeNodeDefinition): EvaluatedSkillTreeNode => {
    const existing = evaluatedById.get(node.nodeId)
    if (existing) return existing

    const prereqNodes = node.prerequisites.map((pid) => {
      const def = nodes.find((n) => n.nodeId === pid)!
      return evaluateNode(def)
    })
    const prerequisitesMet = prereqNodes.every((p) => p.unlocked)

    const m = metricsByDomain[node.skillDomain]
    const c = node.unlockConditions
    let conditionsMet =
      m.skillLevel >= c.minSkillLevel && m.completedQuests >= c.minCompletedQuests

    if (c.minTotalMinutes !== undefined && m.totalMinutes < c.minTotalMinutes) {
      conditionsMet = false
    }
    if (c.minUniqueTitles !== undefined && m.uniqueTitles < c.minUniqueTitles) {
      conditionsMet = false
    }
    if (c.minDistinctGoals !== undefined && m.distinctGoals < c.minDistinctGoals) {
      conditionsMet = false
    }
    if (c.minDifficultyCount) {
      const minRank = DIFFICULTY_RANK[c.minDifficultyCount.difficulty]
      const matchingCount = m.quests.filter((q) => DIFFICULTY_RANK[q.difficulty] >= minRank).length
      if (matchingCount < c.minDifficultyCount.count) {
        conditionsMet = false
      }
    }

    const evaluated: EvaluatedSkillTreeNode = {
      ...node,
      unlocked: prerequisitesMet && conditionsMet,
      prerequisitesMet,
      conditionsMet,
      progressSummary: {
        skillLevel: m.skillLevel,
        completedQuests: m.completedQuests,
        totalMinutes: m.totalMinutes,
        uniqueTitles: m.uniqueTitles,
        distinctGoals: m.distinctGoals,
      },
    }
    evaluatedById.set(node.nodeId, evaluated)
    return evaluated
  }

  const evaluatedNodes = nodes.map(evaluateNode)
  const unlockedNodeIds = new Set(
    evaluatedNodes.filter((n) => n.unlocked).map((n) => n.nodeId)
  )

  const buildBranch = (domain: SkillDomainId): EvaluatedSkillTreeBranch => {
    const branchNodes = evaluatedNodes.filter((n) => n.skillDomain === domain)
    return {
      skillDomain: domain,
      unlockedCount: branchNodes.filter((n) => n.unlocked).length,
      totalCount: branchNodes.length,
      nodes: branchNodes,
    }
  }

  return {
    totalUnlockedCount: unlockedNodeIds.size,
    totalNodeCount: evaluatedNodes.length,
    unlockedNodeIds,
    branches: {
      study: buildBranch('study'),
      tft: buildBranch('tft'),
      life: buildBranch('life'),
    },
    nodes: evaluatedNodes,
  }
}

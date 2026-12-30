/**
 * MyLife – Personal OS | TFT-Style 3-Stage Augment Match Engine (v2)
 *
 * Cơ chế Chọn Lõi chuẩn TFT trong đời thực:
 * - 1 Trận = 3 Giai đoạn tự do: Vòng 2-1 -> Vòng 3-2 -> Vòng 4-2.
 * - Mỗi vòng tự quay có trọng số 1 bậc duy nhất (Bạc / Vàng / Kim Cương); cả 3 thẻ
 *   và các lượt Đổi lại (reroll 1 lượt/ô trong RAM, 0₫) đều CÙNG 1 BẬC đó.
 * - Hỗ trợ chọn hướng nhanh (Guided Drill-Down): ví dụ Học tập -> "Tiếng Nhật" -> 10 phút,
 *   hoặc TFT -> lỗi/bài muốn luyện, hoặc Đời sống, hoặc Tổng hợp 3 nhánh.
 * - Khi người dùng bấm "Chọn lõi", hệ thống đi qua đúng luồng chuẩn:
 *   `stageQuestProposal()` -> `acceptQuestProposalRecord()`
 *   bảo toàn 100% CAS, Generation Guard, tạo Task liên kết nguyên tử và khóa Finance/Journal.
 * - Hoàn thành từng Lõi đi qua `completeQuestRecord()` để chấm xác minh & cộng EXP qua
 *   XP Ledger (trần 350 XP/ngày & anti-farm); xong 3/3 Lõi mở Màn Tổng kết Trận.
 * - `localStorage` (`mylife.augmentMatch.v1`) CHỈ lưu ID không nhạy cảm (`matchId`, `questId`,
 *   `tier`, `stage`); mọi tiêu đề/tiêu chí/EXP thật luôn đọc từ Vault mã hóa.
 */

import {
  calculateQuestXpV1,
  sha256HexSync,
  type Quest,
  type QuestAgentKey,
  type QuestCategory,
  type QuestDifficulty,
} from '../../domain/quest'
import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import type {
  GoalItem,
  HabitItem,
  StudyNote,
  TaskItem,
  TftMatchReview,
  TftMistakeCategory,
  VaultMetadata,
} from '../../types/models'
import { listGoalsWithEnvelopeMeta } from '../goalService'
import { listHabitsWithEnvelopeMeta } from '../habitService'
import { assertProvidedExpectedGeneration } from '../mutationGuard'
import { listStudyNotesWithEnvelopeMeta } from '../studyNoteService'
import { listTasksWithEnvelopeMeta } from '../taskService'
import { listTftMatchReviewsWithEnvelopeMeta } from '../tft/tftService'
import { acceptQuestProposalRecord } from './questApprovalService'
import {
  completeQuestRecord,
  startQuestRecord,
  type CompleteQuestResult,
} from './questExecutionService'
import { stageQuestProposal } from './questProposalService'

export type QuestAugmentTier = 'silver' | 'gold' | 'prismatic'
export type QuestAugmentTopic = 'study' | 'tft' | 'life' | 'mixed'
export type AugmentStageNumber = 1 | 2 | 3
export type AugmentStageCode = '2-1' | '3-2' | '4-2'
export type LifeFocusKey = 'all' | 'goals' | 'tasks' | 'habits' | 'energy'

export const AUGMENT_STAGE_CODES: readonly [AugmentStageCode, AugmentStageCode, AugmentStageCode] = [
  '2-1',
  '3-2',
  '4-2',
]

export const AUGMENT_MATCH_STORAGE_KEY = 'mylife.augmentMatch.v1'

export const QUEST_AUGMENT_TOPICS: ReadonlyArray<{
  readonly id: QuestAugmentTopic
  readonly label: string
  readonly shortLabel: string
}> = [
  { id: 'mixed', label: '✦ Tổng hợp', shortLabel: 'Tổng hợp' },
  { id: 'study', label: '📚 Học tập', shortLabel: 'Học tập' },
  { id: 'tft', label: '♟️ TFT', shortLabel: 'TFT' },
  { id: 'life', label: '🌱 Đời sống', shortLabel: 'Đời sống' },
]

export const STUDY_DURATION_OPTIONS = [10, 20, 35, 60] as const

export const LIFE_FOCUS_OPTIONS: ReadonlyArray<{
  readonly id: LifeFocusKey
  readonly label: string
}> = [
  { id: 'all', label: 'Tổng hợp' },
  { id: 'tasks', label: 'Công việc tồn' },
  { id: 'goals', label: 'Mục tiêu' },
  { id: 'habits', label: 'Thói quen' },
  { id: 'energy', label: 'Nạp năng lượng' },
]

export const QUEST_AUGMENT_TIER_META: Readonly<
  Record<
    QuestAugmentTier,
    {
      readonly label: 'Lõi Bạc' | 'Lõi Vàng' | 'Lõi Kim Cương'
      readonly shortLabel: 'Bạc' | 'Vàng' | 'Kim Cương'
      readonly difficulty: QuestDifficulty
      readonly badgeGlyph: string
      readonly estMinutes: number
    }
  >
> = {
  silver: {
    label: 'Lõi Bạc',
    shortLabel: 'Bạc',
    difficulty: 'easy',
    badgeGlyph: '◇',
    estMinutes: 20,
  },
  gold: {
    label: 'Lõi Vàng',
    shortLabel: 'Vàng',
    difficulty: 'normal',
    badgeGlyph: '◈',
    estMinutes: 35,
  },
  prismatic: {
    label: 'Lõi Kim Cương',
    shortLabel: 'Kim Cương',
    difficulty: 'hard',
    badgeGlyph: '✦',
    estMinutes: 60,
  },
}

/**
 * Xác suất quay bậc Lõi theo từng vòng giống TFT (tổng mỗi vòng = 1.0):
 * - 2-1: 45% Bạc · 40% Vàng · 15% Kim Cương
 * - 3-2: 25% Bạc · 50% Vàng · 25% Kim Cương
 * - 4-2: 15% Bạc · 45% Vàng · 40% Kim Cương
 */
export function rollTftAugmentTier(
  stage: AugmentStageNumber,
  randomRoll: number = Math.random()
): QuestAugmentTier {
  const r = Math.max(0, Math.min(0.999999, randomRoll))
  if (stage === 1) {
    if (r < 0.45) return 'silver'
    if (r < 0.85) return 'gold'
    return 'prismatic'
  }
  if (stage === 2) {
    if (r < 0.25) return 'silver'
    if (r < 0.75) return 'gold'
    return 'prismatic'
  }
  if (r < 0.15) return 'silver'
  if (r < 0.6) return 'gold'
  return 'prismatic'
}

export interface AugmentRoundFocus {
  readonly topic: QuestAugmentTopic
  readonly studySubject?: string
  readonly studyMinutes?: number
  readonly tftMistake?: 'all' | TftMistakeCategory
  readonly lifeFocus?: LifeFocusKey
}

export interface QuestAugmentCard {
  readonly optionId: string
  readonly tier: QuestAugmentTier
  readonly tierLabel: 'Lõi Bạc' | 'Lõi Vàng' | 'Lõi Kim Cương'
  readonly category: QuestCategory
  readonly difficulty: QuestDifficulty
  readonly estMinutes: number
  readonly title: string
  readonly description: string
  readonly acceptanceCriteria: readonly string[]
  readonly reason: string
  readonly previewXp: number
  readonly groundedTag?: string
}

export interface QuestAugmentSlot {
  readonly slotIndex: 0 | 1 | 2
  readonly tier: QuestAugmentTier
  readonly current: QuestAugmentCard
  readonly backup: QuestAugmentCard
  readonly rerollsRemaining: 0 | 1
  readonly rerolled: boolean
}

export interface QuestAugmentBoard {
  readonly boardId: string
  readonly topic: QuestAugmentTopic
  readonly roundTier?: QuestAugmentTier
  readonly stageCode?: AugmentStageCode
  readonly generatedAt: string
  readonly slots: readonly [QuestAugmentSlot, QuestAugmentSlot, QuestAugmentSlot]
}

export interface QuestAugmentVaultContext {
  readonly studyNotes: readonly StudyNote[]
  readonly tftMatches: readonly TftMatchReview[]
  readonly goals: readonly GoalItem[]
  readonly habits: readonly HabitItem[]
  readonly openTasks: readonly TaskItem[]
}

/** Trạng thái không nhạy cảm của 1 Trận 3 Lõi (chỉ chứa ID & bậc, không lưu văn bản cá nhân). */
export interface PersistedAugmentMatchSlot {
  readonly stage: AugmentStageNumber
  readonly stageCode: AugmentStageCode
  readonly tier: QuestAugmentTier
  readonly questId: string | null
}

export interface PersistedAugmentMatchState {
  readonly version: 1
  readonly matchId: string
  readonly matchNumber: number
  readonly createdAt: string
  readonly slots: readonly [
    PersistedAugmentMatchSlot,
    PersistedAugmentMatchSlot,
    PersistedAugmentMatchSlot,
  ]
}

export function createFreshAugmentMatchState(
  matchNumber = 1,
  rng: () => number = Math.random
): PersistedAugmentMatchState {
  const nowIso = new Date().toISOString()
  return {
    version: 1,
    matchId: `match_${Date.now().toString(36)}_${Math.floor(rng() * 1e6).toString(36)}`,
    matchNumber,
    createdAt: nowIso,
    slots: [
      { stage: 1, stageCode: '2-1', tier: rollTftAugmentTier(1, rng()), questId: null },
      { stage: 2, stageCode: '3-2', tier: rollTftAugmentTier(2, rng()), questId: null },
      { stage: 3, stageCode: '4-2', tier: rollTftAugmentTier(3, rng()), questId: null },
    ],
  }
}

let inMemoryAugmentMatchFallback: PersistedAugmentMatchState | null = null

export function __resetAugmentMatchCacheForTests(): void {
  inMemoryAugmentMatchFallback = null
}

export function savePersistedAugmentMatch(state: PersistedAugmentMatchState): void {
  inMemoryAugmentMatchFallback = state
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(AUGMENT_MATCH_STORAGE_KEY, JSON.stringify(state))
    }
  } catch {
    // Keep in-memory fallback so switching views never re-rolls tiers even if storage is blocked
  }
}

export function readPersistedAugmentMatch(): PersistedAugmentMatchState {
  const createAndLockFresh = (): PersistedAugmentMatchState => {
    const fresh = createFreshAugmentMatchState(1)
    savePersistedAugmentMatch(fresh)
    return fresh
  }

  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return inMemoryAugmentMatchFallback ?? createAndLockFresh()
    }
    const raw = window.localStorage.getItem(AUGMENT_MATCH_STORAGE_KEY)
    if (!raw) {
      if (inMemoryAugmentMatchFallback) {
        savePersistedAugmentMatch(inMemoryAugmentMatchFallback)
        return inMemoryAugmentMatchFallback
      }
      return createAndLockFresh()
    }
    const parsed = JSON.parse(raw) as Partial<PersistedAugmentMatchState>
    if (
      parsed.version !== 1 ||
      typeof parsed.matchId !== 'string' ||
      !Array.isArray(parsed.slots) ||
      parsed.slots.length !== 3
    ) {
      return createAndLockFresh()
    }
    const validTiers = new Set<QuestAugmentTier>(['silver', 'gold', 'prismatic'])
    let repaired = false
    const slots = parsed.slots.map((s, idx) => {
      const hasValidTier = validTiers.has(s?.tier as QuestAugmentTier)
      if (!hasValidTier) repaired = true
      return {
        stage: (idx + 1) as AugmentStageNumber,
        stageCode: AUGMENT_STAGE_CODES[idx],
        tier: hasValidTier
          ? (s!.tier as QuestAugmentTier)
          : rollTftAugmentTier((idx + 1) as AugmentStageNumber),
        questId: typeof s?.questId === 'string' && s.questId.trim() ? s.questId : null,
      }
    }) as [PersistedAugmentMatchSlot, PersistedAugmentMatchSlot, PersistedAugmentMatchSlot]
    const normalized: PersistedAugmentMatchState = {
      version: 1,
      matchId: parsed.matchId,
      matchNumber:
        typeof parsed.matchNumber === 'number' && parsed.matchNumber >= 1
          ? Math.floor(parsed.matchNumber)
          : 1,
      createdAt:
        typeof parsed.createdAt === 'string' && !Number.isNaN(Date.parse(parsed.createdAt))
          ? parsed.createdAt
          : new Date().toISOString(),
      slots,
    }
    inMemoryAugmentMatchFallback = normalized
    if (repaired) {
      savePersistedAugmentMatch(normalized)
    }
    return normalized
  } catch {
    return inMemoryAugmentMatchFallback ?? createAndLockFresh()
  }
}

export type ResolvedMatchSlotStatus = 'locked' | 'ready' | 'active' | 'completed'

export interface ResolvedAugmentMatchSlot {
  readonly stage: AugmentStageNumber
  readonly stageCode: AugmentStageCode
  readonly tier: QuestAugmentTier
  readonly status: ResolvedMatchSlotStatus
  readonly quest: Quest | null
  readonly xpAwarded: number
}

export interface ResolvedAugmentMatch {
  readonly matchId: string
  readonly matchNumber: number
  readonly slots: readonly [
    ResolvedAugmentMatchSlot,
    ResolvedAugmentMatchSlot,
    ResolvedAugmentMatchSlot,
  ]
  readonly completedCount: number
  readonly totalMatchXp: number
  readonly isMatchCompleted: boolean
  readonly nextReadyStage: AugmentStageNumber | null
}

/**
 * Đối chiếu trạng thái Trận 3 Lõi với dữ liệu Quest & XP Ledger đã giải mã từ Vault.
 * Nếu một `questId` không tồn tại trong Vault hiện tại (ví dụ đổi Vault/Restore), tự mở lại ô đó an toàn.
 */
export function resolveAugmentMatchState(params: {
  persisted: PersistedAugmentMatchState
  quests: readonly Quest[]
  xpByQuestId: ReadonlyMap<string, number>
}): ResolvedAugmentMatch {
  const questById = new Map<string, Quest>()
  for (const q of params.quests) {
    questById.set(q.id, q)
  }

  const resolved: ResolvedAugmentMatchSlot[] = []
  let previousCompleted = true
  let completedCount = 0
  let totalMatchXp = 0
  let nextReadyStage: AugmentStageNumber | null = null

  for (const slot of params.persisted.slots) {
    const linkedQuest = slot.questId ? (questById.get(slot.questId) ?? null) : null
    if (linkedQuest && linkedQuest.status === 'completed') {
      const xpAwarded = params.xpByQuestId.get(linkedQuest.id) ?? linkedQuest.reward.xpReward
      completedCount += 1
      totalMatchXp += xpAwarded
      resolved.push({
        stage: slot.stage,
        stageCode: slot.stageCode,
        tier: slot.tier,
        status: 'completed',
        quest: linkedQuest,
        xpAwarded,
      })
      previousCompleted = true
    } else if (
      linkedQuest &&
      (linkedQuest.status === 'accepted' || linkedQuest.status === 'in_progress')
    ) {
      resolved.push({
        stage: slot.stage,
        stageCode: slot.stageCode,
        tier: slot.tier,
        status: 'active',
        quest: linkedQuest,
        xpAwarded: 0,
      })
      previousCompleted = false
    } else if (previousCompleted) {
      if (nextReadyStage === null) nextReadyStage = slot.stage
      resolved.push({
        stage: slot.stage,
        stageCode: slot.stageCode,
        tier: slot.tier,
        status: 'ready',
        quest: null,
        xpAwarded: 0,
      })
      previousCompleted = false
    } else {
      resolved.push({
        stage: slot.stage,
        stageCode: slot.stageCode,
        tier: slot.tier,
        status: 'locked',
        quest: null,
        xpAwarded: 0,
      })
      previousCompleted = false
    }
  }

  return {
    matchId: params.persisted.matchId,
    matchNumber: params.persisted.matchNumber,
    slots: resolved as [
      ResolvedAugmentMatchSlot,
      ResolvedAugmentMatchSlot,
      ResolvedAugmentMatchSlot,
    ],
    completedCount,
    totalMatchXp,
    isMatchCompleted: completedCount === 3,
    nextReadyStage,
  }
}

function clampText(value: string, minLen: number, maxLen: number, fallback: string): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  if (clean.length < minLen) return fallback
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trim()}…`
}

function agentKeyForCategory(category: QuestCategory): QuestAgentKey {
  if (category === 'study') return 'study_agent'
  if (category === 'tft') return 'tft_agent'
  return 'life_agent'
}

/**
 * Đọc ngữ cảnh không nhạy cảm từ Vault để tạo 3 Lõi Quest sát thực tế.
 * TUYỆT ĐỐI KHÔNG đọc `finance` hay `journal`.
 */
export async function loadAugmentContextFromVault(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<QuestAugmentVaultContext> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const [notesRes, tftRes, goalsRes, habitsRes, tasksRes] = await Promise.all([
    listStudyNotesWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    }).catch(() => ({ notes: [] as StudyNote[] })),
    listTftMatchReviewsWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    }).catch(() => ({ matches: [] as TftMatchReview[] })),
    listGoalsWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    }).catch(() => ({ goals: [] as GoalItem[] })),
    listHabitsWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    }).catch(() => ({ habits: [] as HabitItem[] })),
    listTasksWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    }).catch(() => ({ tasks: [] as TaskItem[] })),
  ])

  return {
    studyNotes: notesRes.notes,
    tftMatches: tftRes.matches,
    goals: goalsRes.goals,
    habits: habitsRes.habits,
    openTasks: tasksRes.tasks.filter((t) => !t.completed),
  }
}

interface AugmentBlueprint {
  readonly variantKey: string
  readonly category: QuestCategory
  readonly title: string
  readonly description: string
  readonly acceptanceCriteria: readonly string[]
  readonly reason: string
  readonly estMinutes?: number
  readonly groundedTag?: string
}

/** Sinh đúng 6 phương án Học tập gọn gàng, tự nhiên theo đúng bậc Bạc / Vàng / Kim Cương. */
function buildStudyPoolForTier(
  tier: QuestAugmentTier,
  context: QuestAugmentVaultContext,
  focus?: AugmentRoundFocus
): readonly AugmentBlueprint[] {
  const explicitSubject = focus?.studySubject?.trim() || ''
  const noteSubject = context.studyNotes[0]?.subject?.trim() || ''
  const subject = explicitSubject || noteSubject
  const withSubject = (base: string) => (subject ? `${base} · ${subject}` : base)
  const mins =
    focus?.studyMinutes && focus.studyMinutes >= 10 && focus.studyMinutes <= 120
      ? Math.round(focus.studyMinutes)
      : QUEST_AUGMENT_TIER_META[tier].estMinutes

  if (tier === 'silver') {
    return [
      {
        variantKey: 'study_silver_1',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Đọc & ghi ý chính ${mins} phút`),
        description: `Đọc 1 phần kiến thức trong ${mins} phút và note lại 3 ý quan trọng nhất.`,
        acceptanceCriteria: [`Hoàn thành ${mins} phút đọc & ghi 3 ý chính`],
        reason: 'Lõi Bạc Học tập nhẹ nhàng, dễ bắt nhịp ngay.',
      },
      {
        variantKey: 'study_silver_2',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Ôn nhanh ghi chú cũ (${mins}p)`),
        description: `Lướt lại ghi chú hoặc flashcard trong ${mins} phút để giữ trí nhớ sắc bén.`,
        acceptanceCriteria: [`Ôn qua kiến thức cũ trọn vẹn ${mins} phút`],
        reason: 'Nhắc lại ngắn giúp nhớ lâu mà không gây áp lực.',
      },
      {
        variantKey: 'study_silver_3',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Xem 1 bài giảng ngắn (${mins}p)`),
        description: `Xem trọn 1 video bài giảng ngắn và tóm tắt 1 điều áp dụng được.`,
        acceptanceCriteria: ['Xem trọn bài giảng & note lại ý cốt lõi'],
        reason: 'Khởi động nhẹ bằng nội dung trực quan, dễ tiếp thu.',
      },
      {
        variantKey: 'study_silver_4',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Học 10 khái niệm mới (${mins}p)`),
        description: `Ghi nhớ và tự nhắc lại 10 từ khóa hoặc công thức mới trong ${mins} phút.`,
        acceptanceCriteria: ['Nắm chắc và tự nhắc lại đủ 10 mục mới'],
        reason: 'Mục tiêu rõ ràng, dễ hoàn thành trong 1 phiên ngắn.',
      },
      {
        variantKey: 'study_silver_5',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Tóm tắt 1 mục bài ngắn (${mins}p)`),
        description: `Viết tóm tắt thật gọn 1 phần kiến thức bằng chính cách hiểu của bạn.`,
        acceptanceCriteria: ['Viết xong bản tóm tắt ngắn cho 1 mục bài'],
        reason: 'Viết lại bằng lời của mình giúp hiểu sâu ngay lập tức.',
      },
      {
        variantKey: 'study_silver_6',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Làm 5 câu luyện tập nhanh (${mins}p)`),
        description: `Giải nhanh 5 câu hỏi hoặc bài tập nhỏ để kiểm tra mức độ hiểu bài.`,
        acceptanceCriteria: ['Hoàn thành 5 câu luyện tập và xem lại đáp án'],
        reason: 'Thực hành ngắn giúp phát hiện ngay phần còn mơ hồ.',
      },
    ]
  }

  if (tier === 'gold') {
    return [
      {
        variantKey: 'study_gold_1',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Phiên học tập trung ${mins} phút`),
        description: `Tắt thông báo, học liên tục ${mins} phút và hoàn tất trọn 1 bài học.`,
        acceptanceCriteria: [
          `Học liên tục ${mins} phút không xao nhãng`,
          'Ghi nhanh 3 điểm cần nhớ sau phiên học',
        ],
        reason: 'Lõi Vàng Học tập xây nhịp tập trung ổn định mỗi ngày.',
      },
      {
        variantKey: 'study_gold_2',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Thực hành bài tập ${mins} phút`),
        description: `Dành ${mins} phút làm bài tập thực chiến và tự kiểm tra lại lỗi sai.`,
        acceptanceCriteria: [
          `Làm trọn bộ bài tập trong ${mins} phút`,
          'Đánh dấu chỗ dễ sai để lần sau tránh lặp lại',
        ],
        reason: 'Làm bài tập trực tiếp tạo tiến bộ rõ rệt hơn đọc lướt.',
      },
      {
        variantKey: 'study_gold_3',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Hệ thống hóa 1 chương bài (${mins}p)`),
        description: `Gom toàn bộ ý chính của 1 chương thành sơ đồ hoặc dàn ý mạch lạc.`,
        acceptanceCriteria: ['Hoàn thiện dàn ý hoặc sơ đồ tóm tắt cho 1 chương'],
        reason: 'Biến kiến thức rời rạc thành hệ thống dễ tra cứu.',
      },
      {
        variantKey: 'study_gold_4',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Tự kiểm tra không nhìn tài liệu (${mins}p)`),
        description: `Gấp sách lại, tự trình bày hoặc làm test ngắn để kiểm chứng kiến thức.`,
        acceptanceCriteria: ['Tự trả lời không mở tài liệu và bổ sung chỗ còn thiếu'],
        reason: 'Active recall giúp ghi nhớ sâu gấp đôi cách đọc thụ động.',
      },
      {
        variantKey: 'study_gold_5',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Gỡ dứt điểm 1 phần khó (${mins}p)`),
        description: `Chọn đúng 1 điểm kiến thức hay vướng nhất và xử lý gọn trong ${mins} phút.`,
        acceptanceCriteria: ['Hiểu rõ phần khó đã chọn và viết lại 1 ví dụ chuẩn'],
        reason: 'Vá đúng lỗ hổng lớn giúp bật trình nhanh nhất.',
      },
      {
        variantKey: 'study_gold_6',
        category: 'study',
        estMinutes: mins,
        title: withSubject(`Học mới & áp dụng thực tế (${mins}p)`),
        description: `Học 1 kỹ năng hoặc chủ đề mới rồi làm ngay 1 ví dụ nhỏ ứng dụng.`,
        acceptanceCriteria: ['Hoàn thành 1 ví dụ thực hành áp dụng kiến thức vừa học'],
        reason: 'Gắn lý thuyết với thực hành ngay giúp nhớ tự nhiên.',
      },
    ]
  }

  return [
    {
      variantKey: 'study_prismatic_1',
      category: 'study',
      estMinutes: mins,
      title: withSubject(`Phiên học sâu ${mins} phút không gián đoạn`),
      description: `Hoàn thành trọn vẹn ${mins} phút tập trung tuyệt đối, không chạm điện thoại.`,
      acceptanceCriteria: [
        `Giữ trọn ${mins} phút tập trung sâu liên tục`,
        'Tổng kết rõ thành quả đạt được sau phiên',
      ],
      reason: 'Lõi Kim Cương Học tập rèn sức bền tập trung ở cường độ cao.',
    },
    {
      variantKey: 'study_prismatic_2',
      category: 'study',
      estMinutes: mins,
      title: withSubject(`Giải trọn 1 đề / bài lớn (${mins}p)`),
      description: `Bấm giờ làm hoàn chỉnh 1 đề thi thử hoặc bài thực hành lớn rồi tự chấm.`,
      acceptanceCriteria: [
        'Hoàn thành toàn bộ bài làm đúng thời gian bấm giờ',
        'Chấm lại và rút ra ít nhất 2 lỗi cần sửa',
      ],
      reason: 'Thi thử áp lực thật giúp kiểm chứng đúng năng lực.',
    },
    {
      variantKey: 'study_prismatic_3',
      category: 'study',
      estMinutes: mins,
      title: withSubject(`Chinh phục 1 chuyên đề lớn (${mins}p)`),
      description: `Đào sâu trọn 1 chuyên đề trọng tâm từ lý thuyết đến bài tập ứng dụng.`,
      acceptanceCriteria: [
        'Nắm trọn khung lý thuyết và ví dụ của chuyên đề',
        'Tự kiểm tra lại không cần mở tài liệu',
      ],
      reason: 'Xử lý trọn vẹn 1 mảng kiến thức lớn tạo bước nhảy rõ rệt.',
    },
    {
      variantKey: 'study_prismatic_4',
      category: 'study',
      estMinutes: mins,
      title: withSubject(`2 phiên học sâu nối tiếp (${mins}p)`),
      description: `Giữ kỷ luật hoàn thành 2 khối học sâu liên tiếp cho mục tiêu quan trọng nhất.`,
      acceptanceCriteria: ['Hoàn tất đủ 2 khối tập trung và ghi chú tổng kết'],
      reason: 'Kỷ luật cường độ cao giúp bứt phá khối lượng bài khó.',
    },
    {
      variantKey: 'study_prismatic_5',
      category: 'study',
      estMinutes: mins,
      title: withSubject(`Ôn tổng hợp & tự chấm điểm (${mins}p)`),
      description: `Rà soát kiến thức nhiều chương cùng lúc và vá sạch các phần còn yếu.`,
      acceptanceCriteria: ['Tổng kiểm tra nhiều chương và ghi rõ phần đã khắc phục'],
      reason: 'Kết nối toàn cảnh giúp vững vàng trước kỳ kiểm tra.',
    },
    {
      variantKey: 'study_prismatic_6',
      category: 'study',
      estMinutes: mins,
      title: withSubject(`Hoàn thiện 1 sản phẩm học tập (${mins}p)`),
      description: `Dùng kiến thức đã học để dựng xong 1 bài mẫu, trang code hoặc bản trình bày hoàn chỉnh.`,
      acceptanceCriteria: ['Hoàn thành 1 sản phẩm thực tế có thể xem lại được'],
      reason: 'Tạo ra đầu ra thật là cách học hiệu quả nhất.',
    },
  ]
}

/**
 * Sinh đúng 6 phương án TFT chia chuẩn độ khó theo bậc:
 * - Bạc (Dễ): Xem video meta 30p, xem giải đấu, đọc bảng đội hình/đồ/lõi.
 * - Vàng (Vừa): Chơi 2 game tập trung, đánh bài Flex, thực chiến giữ eco/Top 4.
 * - Kim Cương (Khó): 3 trận Top 1, leo lên 1 bậc rank mới, chuỗi 3 trận Top 4+.
 */
function buildTftPoolForTier(
  tier: QuestAugmentTier,
  _context: QuestAugmentVaultContext,
  _focus?: AugmentRoundFocus
): readonly AugmentBlueprint[] {
  void _context
  void _focus

  if (tier === 'silver') {
    return [
      {
        variantKey: 'tft_silver_1',
        category: 'tft',
        estMinutes: 30,
        title: 'Xem video phân tích meta 30 phút',
        description: 'Xem 1 video phân tích meta mới để nắm đội hình mạnh và cách vận hành.',
        acceptanceCriteria: ['Xem đủ 30 phút video meta bản hiện tại'],
        reason: 'Lõi Bạc TFT nhẹ nhàng: cập nhật meta nhanh trước khi vào trận.',
      },
      {
        variantKey: 'tft_silver_2',
        category: 'tft',
        estMinutes: 30,
        title: 'Xem 1 ván giải đấu TFT',
        description: 'Theo dõi 1 ván đấu giải hoặc cao thủ để học nhịp lên cấp và xoay bài.',
        acceptanceCriteria: ['Xem trọn 1 ván đấu giải và chú ý cách họ giữ máu'],
        reason: 'Xem cao thủ đánh giúp nâng tư duy chọn lõi và sắp xếp đội hình.',
      },
      {
        variantKey: 'tft_silver_3',
        category: 'tft',
        estMinutes: 20,
        title: 'Xem nhanh bảng đội hình & đồ chuẩn',
        description: 'Lướt nhanh tier list hiện tại và chọn sẵn 2 bài khung dễ vào Top 4.',
        acceptanceCriteria: ['Nắm 2 đội hình meta kèm 3 món đồ chủ lực'],
        reason: 'Thuộc sẵn 2 bài tủ giúp vào trận không bị lúng túng.',
      },
      {
        variantKey: 'tft_silver_4',
        category: 'tft',
        estMinutes: 25,
        title: 'Xem VOD cách xoay bài Stage 4',
        description: 'Xem 1 đoạn VOD tập trung giai đoạn roll cấp 8 và chốt khung cuối trận.',
        acceptanceCriteria: ['Xem trọn đoạn VOD Stage 4 và cách chọn tướng gánh đồ'],
        reason: 'Stage 4 là vòng quyết định thứ hạng quan trọng nhất trong TFT.',
      },
      {
        variantKey: 'tft_silver_5',
        category: 'tft',
        estMinutes: 20,
        title: 'Ôn cách ghép đồ giữ máu đầu game',
        description: 'Xem nhanh nhóm trang bị đa dụng có thể ghép sớm ở Stage 2 để giữ chuỗi.',
        acceptanceCriteria: ['Ghi nhớ 3 món đồ đa dụng ghép sớm đầu trận'],
        reason: 'Slam đồ sớm giúp tiết kiệm rất nhiều máu ở đầu game.',
      },
      {
        variantKey: 'tft_silver_6',
        category: 'tft',
        estMinutes: 20,
        title: 'Xem phân tích Lõi nâng cấp bản mới',
        description: 'Tìm hiểu nhanh nhóm Lõi Bạc, Vàng, Kim Cương đang mạnh ở bản hiện tại.',
        acceptanceCriteria: ['Nắm được nhóm Lõi kinh tế & giao tranh nên ưu tiên'],
        reason: 'Chọn đúng Lõi giúp tăng mạnh tỷ lệ vào Top 4.',
      },
    ]
  }

  if (tier === 'gold') {
    return [
      {
        variantKey: 'tft_gold_1',
        category: 'tft',
        estMinutes: 60,
        title: 'Chơi 2 trận TFT tập trung',
        description: 'Đánh trọn 2 trận xếp hạng nghiêm túc, tập trung từng vòng không bỏ ngang.',
        acceptanceCriteria: [
          'Hoàn thành đủ 2 trận TFT nghiêm túc',
          'Ghi nhanh hạng trận vào Luyện tập TFT',
        ],
        reason: 'Lõi Vàng TFT tập trung vào thực chiến vừa sức và giữ kỷ luật.',
      },
      {
        variantKey: 'tft_gold_2',
        category: 'tft',
        estMinutes: 60,
        title: 'Chơi 2 trận giữ nhịp kinh tế chuẩn',
        description: 'Đánh 2 trận chú trọng giữ mốc vàng lợi tức 50 và lên cấp đúng vòng.',
        acceptanceCriteria: ['Đánh xong 2 trận giữ tốt mốc vàng đầu và giữa trận'],
        reason: 'Kinh tế vững giúp roll khung 4–5 tiền ổn định hơn.',
      },
      {
        variantKey: 'tft_gold_3',
        category: 'tft',
        estMinutes: 35,
        title: 'Chơi 1 trận đánh bài Flex tự do',
        description: 'Đánh 1 trận linh hoạt theo mảnh đồ và Lõi ra ở 2-1, không ép cứng bài.',
        acceptanceCriteria: ['Hoàn thành 1 trận chơi Flex theo đồ tự nhiên'],
        reason: 'Đánh Flex giúp tránh bị tranh bài và tận dụng tối đa Lõi đẹp.',
      },
      {
        variantKey: 'tft_gold_4',
        category: 'tft',
        estMinutes: 65,
        title: 'Đánh 2 trận vào Top 4 ít nhất 1 lần',
        description: 'Thực chiến 2 trận xếp hạng và cán đích Top 4 tối thiểu 1 trận.',
        acceptanceCriteria: [
          'Chơi đủ 2 trận xếp hạng',
          'Đạt ít nhất 1 trận Top 4 trở lên',
        ],
        reason: 'Mục tiêu thực chiến vừa tầm để giữ điểm xếp hạng ổn định.',
      },
      {
        variantKey: 'tft_gold_5',
        category: 'tft',
        estMinutes: 40,
        title: 'Chơi 1 trận & chấm lại vòng thua',
        description: 'Đánh trọn 1 trận tập trung và nhìn lại đúng 1 vòng quan trọng sau trận.',
        acceptanceCriteria: ['Chơi xong 1 trận và ghi nhanh 1 dòng rút kinh nghiệm'],
        reason: 'Rút gọn 1 bài học thật sau trận giúp cải thiện nhanh hơn spam game.',
      },
      {
        variantKey: 'tft_gold_6',
        category: 'tft',
        estMinutes: 65,
        title: 'Chơi 2 trận thử 2 khung bài khác nhau',
        description: 'Mỗi trận đánh 1 khung bài khác nhau để mở rộng bể bài leo rank.',
        acceptanceCriteria: ['Hoàn thành 2 trận với 2 đội hình chủ lực khác nhau'],
        reason: 'Biết từ 2 đội hình trở lên giúp xoay sở dễ dàng mọi lobby.',
      },
    ]
  }

  return [
    {
      variantKey: 'tft_prismatic_1',
      category: 'tft',
      estMinutes: 90,
      title: 'Chinh phục 3 trận Top 1 TFT',
      description: 'Thử thách Kim Cương: đạt vị trí Top 1 đủ 3 trận xếp hạng.',
      acceptanceCriteria: [
        'Cán đích Top 1 đủ 3 trận TFT',
        'Lưu lại kết quả trong Luyện tập TFT',
      ],
      reason: 'Lõi Kim Cương TFT dành cho thử thách đỉnh cao và phong độ xuất sắc.',
    },
    {
      variantKey: 'tft_prismatic_2',
      category: 'tft',
      estMinutes: 90,
      title: 'Leo lên 1 bậc rank TFT mới',
      description: 'Thắng chuỗi điểm xếp hạng để thăng lên trọn 1 bậc rank cao hơn hiện tại.',
      acceptanceCriteria: ['Thăng thành công lên 1 bậc rank mới trong phiên leo rank'],
      reason: 'Cột mốc thăng hạng rõ ràng xứng tầm phần thưởng Kim Cương.',
    },
    {
      variantKey: 'tft_prismatic_3',
      category: 'tft',
      estMinutes: 90,
      title: 'Chuỗi 3 trận liên tiếp vào Top 4',
      description: 'Giữ phong độ cực ổn định để vào Top 4 cả 3 trận xếp hạng liền nhau.',
      acceptanceCriteria: ['Đạt chuỗi 3 trận liên tiếp không rớt khỏi Top 4'],
      reason: 'Sự ổn định liên tục là chìa khóa leo rank bền vững nhất.',
    },
    {
      variantKey: 'tft_prismatic_4',
      category: 'tft',
      estMinutes: 60,
      title: 'Giành Top 1 trong phiên leo rank hôm nay',
      description: 'Chơi tối đa phong độ và chốt hạ ít nhất 1 trận ở vị trí Top 1.',
      acceptanceCriteria: ['Kết thúc ít nhất 1 trận xếp hạng ở hạng 1'],
      reason: 'Tối ưu giai đoạn cuối trận để chuyển Top 4 thành Top 1.',
    },
    {
      variantKey: 'tft_prismatic_5',
      category: 'tft',
      estMinutes: 75,
      title: 'Vào Top 2 ở 2 trận liên tiếp',
      description: 'Kiểm soát máu, đồ và xếp bài chuẩn cuối trận để cán đích Top 1–2 hai trận liền.',
      acceptanceCriteria: ['Đạt hạng 1 hoặc hạng 2 trong 2 trận liên tiếp'],
      reason: 'Giữ phong độ đầu bảng giúp cộng LP cực nhanh.',
    },
    {
      variantKey: 'tft_prismatic_6',
      category: 'tft',
      estMinutes: 90,
      title: 'Phiên 3 trận xếp hạng tổng điểm dương',
      description: 'Đánh trọn 3 trận xếp hạng kỷ luật và kết thúc phiên với tổng LP dương.',
      acceptanceCriteria: ['Chơi đủ 3 trận xếp hạng với tổng LP tăng ròng'],
      reason: 'Kỷ luật dừng đúng nhịp khi đang có lợi nhuận điểm xếp hạng.',
    },
  ]
}

/** Sinh đúng 6 phương án Đời sống gọn gàng, thực tế theo từng bậc Bạc / Vàng / Kim Cương. */
function buildLifePoolForTier(
  tier: QuestAugmentTier,
  context: QuestAugmentVaultContext,
  _focus?: AugmentRoundFocus
): readonly AugmentBlueprint[] {
  void _focus
  const topGoal = context.goals.find(
    (g) => g.milestones.length === 0 || g.milestones.some((m) => !m.completed)
  )
  const topTask = context.openTasks[0]
  const topHabit = context.habits[0]
  const goalTitle = topGoal?.title?.trim() || ''
  const taskTitle = topTask?.title?.trim() || ''
  const habitTitle = topHabit?.title?.trim() || ''

  if (tier === 'silver') {
    return [
      {
        variantKey: 'life_silver_1',
        category: 'life',
        estMinutes: 15,
        title: 'Dọn gọn bàn học & góc làm việc',
        description: 'Sắp xếp lại bàn học, thiết bị và góc ngồi gọn gàng trong 15 phút.',
        acceptanceCriteria: ['Bàn học và góc làm việc sạch gọn, thoáng mắt'],
        reason: 'Lõi Bạc Đời sống nhẹ nhàng giúp tạo cảm hứng ngay lập tức.',
      },
      {
        variantKey: 'life_silver_2',
        category: 'life',
        estMinutes: 15,
        title: 'Vận động nhẹ & giãn cơ 15 phút',
        description: 'Rời màn hình để đi bộ nhẹ hoặc giãn cơ giúp cơ thể tỉnh táo hơn.',
        acceptanceCriteria: ['Hoàn thành 15 phút đi bộ hoặc giãn cơ nhẹ'],
        reason: 'Vận động ngắn giúp nạp lại năng lượng rất nhanh.',
      },
      {
        variantKey: 'life_silver_3',
        category: 'life',
        estMinutes: 15,
        title: habitTitle
          ? `Hoàn thành thói quen: ${habitTitle.slice(0, 44)}`
          : 'Hoàn thành 1 thói quen hôm nay',
        description: 'Thực hiện trọn vẹn thói quen trong ngày để giữ nhịp đều đặn.',
        acceptanceCriteria: ['Đánh dấu hoàn thành thói quen hôm nay'],
        reason: 'Giữ nhịp đều mỗi ngày quan trọng hơn làm quá sức 1 hôm.',
      },
      {
        variantKey: 'life_silver_4',
        category: 'life',
        estMinutes: 15,
        title: 'Xử lý gọn 2 việc nhỏ tồn đọng',
        description: 'Chọn nhanh 2 đầu việc dưới 10 phút và làm dứt điểm ngay lập tức.',
        acceptanceCriteria: ['Hoàn tất dứt điểm ít nhất 2 việc nhỏ'],
        reason: 'Dọn sạch việc vặt giúp đầu óc nhẹ nhõm hơn hẳn.',
      },
      {
        variantKey: 'life_silver_5',
        category: 'life',
        estMinutes: 15,
        title: 'Uống đủ nước & nghỉ mắt 15 phút',
        description: 'Rời điện thoại và máy tính 15 phút để mắt và đầu óc được nghỉ ngơi.',
        acceptanceCriteria: ['Nghỉ khỏi màn hình đủ 15 phút và uống 1 ly nước'],
        reason: 'Nghỉ đúng lúc giúp giữ tỉnh táo cho các phiên tiếp theo.',
      },
      {
        variantKey: 'life_silver_6',
        category: 'life',
        estMinutes: 15,
        title: 'Chốt 3 việc ưu tiên cho hôm nay',
        description: 'Rà lại danh sách và chọn đúng 3 việc quan trọng nhất cần làm xong.',
        acceptanceCriteria: ['Xác định rõ tối đa 3 ưu tiên chính trong ngày'],
        reason: 'Biết rõ việc cần làm giúp tránh phân tâm.',
      },
    ]
  }

  if (tier === 'gold') {
    return [
      {
        variantKey: 'life_gold_1',
        category: 'life',
        estMinutes: 35,
        title: taskTitle
          ? `Xử lý dứt điểm: ${taskTitle.slice(0, 46)}`
          : 'Xử lý dứt điểm 1 việc quan trọng',
        description: 'Tập trung 35 phút giải quyết gọn việc quan trọng nhất đang chờ.',
        acceptanceCriteria: ['Hoàn thành hoặc đẩy xong phần chính của việc đã chọn'],
        reason: 'Lõi Vàng Đời sống giúp giải phóng áp lực từ việc tồn lớn.',
      },
      {
        variantKey: 'life_gold_2',
        category: 'life',
        estMinutes: 30,
        title: 'Tập thể dục trọn vẹn 30 phút',
        description: 'Hoàn thành 1 buổi chạy bộ, tập gym hoặc cardio đều đặn 30 phút.',
        acceptanceCriteria: ['Tập liên tục đủ 30 phút và giãn cơ sau buổi tập'],
        reason: 'Sức khỏe tốt là nền tảng cho cả học tập lẫn leo rank.',
      },
      {
        variantKey: 'life_gold_3',
        category: 'life',
        estMinutes: 35,
        title: goalTitle
          ? `Đẩy tiến độ: ${goalTitle.slice(0, 48)}`
          : 'Đẩy tiến độ 1 mục tiêu cá nhân',
        description: 'Dành 35 phút làm bước hành động thực tế cho mục tiêu dài hạn.',
        acceptanceCriteria: ['Tạo bước tiến rõ ràng và cập nhật trong Mục tiêu'],
        reason: 'Mỗi ngày tiến 1 bước chắc chắn sẽ hoàn thành mục tiêu lớn.',
      },
      {
        variantKey: 'life_gold_4',
        category: 'life',
        estMinutes: 30,
        title: 'Đọc sách 30 phút không cầm điện thoại',
        description: 'Đọc liên tục 30 phút trong không gian yên tĩnh để thư giãn và mở rộng góc nhìn.',
        acceptanceCriteria: ['Đọc trọn vẹn 30 phút không lướt mạng giữa chừng'],
        reason: 'Thói quen đọc sâu giúp tăng sự tập trung tự nhiên.',
      },
      {
        variantKey: 'life_gold_5',
        category: 'life',
        estMinutes: 35,
        title: '35 phút tắt hoàn toàn mạng xã hội',
        description: 'Bật Không làm phiền 35 phút để tập trung làm việc riêng quan trọng.',
        acceptanceCriteria: ['Giữ trọn 35 phút không mở mạng xã hội hay video ngắn'],
        reason: 'Ngắt xao nhãng giúp hoàn thành việc nhanh gấp đôi.',
      },
      {
        variantKey: 'life_gold_6',
        category: 'life',
        estMinutes: 30,
        title: 'Hoàn tất đủ mọi thói quen hôm nay',
        description: 'Giữ chuỗi kỷ luật sạch bóng cho toàn bộ danh sách thói quen trong ngày.',
        acceptanceCriteria: ['Tick hoàn thành đầy đủ thói quen trong ngày'],
        reason: 'Bảo vệ chuỗi thói quen tạo đà kỷ luật bền vững.',
      },
    ]
  }

  return [
    {
      variantKey: 'life_prismatic_1',
      category: 'life',
      estMinutes: 60,
      title: goalTitle
        ? `Chinh phục cột mốc: ${goalTitle.slice(0, 44)}`
        : 'Hoàn thành 1 cột mốc mục tiêu lớn',
      description: 'Dành trọn 60 phút bứt phá để cán đích một cột mốc quan trọng.',
      acceptanceCriteria: [
        'Tập trung 60 phút hoàn thiện cột mốc mục tiêu',
        'Đánh dấu hoàn tất cột mốc trong Mục tiêu',
      ],
      reason: 'Lõi Kim Cương Đời sống tạo dấu ấn tiến bộ rõ rệt nhất.',
    },
    {
      variantKey: 'life_prismatic_2',
      category: 'life',
      estMinutes: 60,
      title: 'Buổi tập thể thao trọn vẹn 60 phút',
      description: 'Hoàn thành 1 buổi tập đầy đủ cường độ kèm khởi động và giãn cơ.',
      acceptanceCriteria: ['Tập luyện trọn vẹn 60 phút đúng cường độ đề ra'],
      reason: 'Rèn thể lực và tinh thần bền bỉ ở mức cao nhất.',
    },
    {
      variantKey: 'life_prismatic_3',
      category: 'life',
      estMinutes: 60,
      title: '1 giờ tách hẳn khỏi màn hình giải trí',
      description: 'Dành trọn 60 phút cho bản thân, đọc sách, tập luyện hoặc việc quan trọng.',
      acceptanceCriteria: ['Trọn vẹn 60 phút không lướt giải trí trên màn hình'],
      reason: 'Khôi phục lại sự tỉnh táo và khả năng tập trung sâu.',
    },
    {
      variantKey: 'life_prismatic_4',
      category: 'life',
      estMinutes: 60,
      title: 'Tổng dọn & làm mới không gian sống',
      description: 'Dọn gọn toàn bộ phòng ngủ, góc học tập và sắp xếp lại đồ dùng ngăn nắp.',
      acceptanceCriteria: ['Không gian sống và góc làm việc sạch gọn toàn diện'],
      reason: 'Không gian mới mẻ mang lại nguồn năng lượng tích cực cả tuần.',
    },
    {
      variantKey: 'life_prismatic_5',
      category: 'life',
      estMinutes: 60,
      title: 'Dọn sạch danh sách việc tồn hôm nay',
      description: 'Xử lý dứt điểm toàn bộ đầu việc quan trọng đang chờ trong danh sách.',
      acceptanceCriteria: ['Giải quyết gọn các công việc chính đang tồn đọng'],
      reason: 'Kết thúc ngày với danh sách sạch sẽ cực kỳ nhẹ đầu.',
    },
    {
      variantKey: 'life_prismatic_6',
      category: 'life',
      estMinutes: 60,
      title: 'Xử lý 1 việc lớn đã trì hoãn bấy lâu',
      description: 'Đối diện trực tiếp và giải quyết gọn việc khó bạn hay dời sang ngày mai.',
      acceptanceCriteria: ['Hoàn thành trọn vẹn đầu việc đã trì hoãn'],
      reason: 'Vượt qua việc trì hoãn lớn nhất mang lại cảm giác bứt phá mạnh mẽ.',
    },
  ]
}

function materializeAugmentCard(params: {
  tier: QuestAugmentTier
  blueprint: AugmentBlueprint
  dateKey: string
  boardNonce: string
}): QuestAugmentCard {
  const tierMeta = QUEST_AUGMENT_TIER_META[params.tier]
  const estMinutes = Math.max(
    10,
    Math.min(120, Math.round(params.blueprint.estMinutes ?? tierMeta.estMinutes))
  )
  const cleanTitle = clampText(
    params.blueprint.title,
    10,
    118,
    `Nhiệm vụ ${tierMeta.label} (${estMinutes} phút)`
  )
  const cleanDescription = clampText(
    params.blueprint.description,
    12,
    390,
    'Hoàn thành phiên hành động có chủ đích và ghi nhận kết quả thực tế.'
  )
  const cleanCriteria = params.blueprint.acceptanceCriteria
    .slice(0, 3)
    .map((item) => clampText(item, 8, 158, 'Hoàn thành đầy đủ tiêu chí đã cam kết'))
  const cleanReason = clampText(
    params.blueprint.reason,
    12,
    295,
    'Lõi Quest được tạo cục bộ theo chủ đề bạn chọn.'
  )
  const previewReward = calculateQuestXpV1({
    difficulty: tierMeta.difficulty,
    estMinutes,
    criteriaCount: cleanCriteria.length,
    category: params.blueprint.category,
  })
  const optionId = `aug_${sha256HexSync(
    `mylife:augment:v2:${params.dateKey}:${params.boardNonce}:${params.tier}:${params.blueprint.variantKey}:${cleanTitle}`
  ).slice(0, 24)}`

  return {
    optionId,
    tier: params.tier,
    tierLabel: tierMeta.label,
    category: params.blueprint.category,
    difficulty: tierMeta.difficulty,
    estMinutes,
    title: cleanTitle,
    description: cleanDescription,
    acceptanceCriteria: cleanCriteria,
    reason: cleanReason,
    previewXp: previewReward.xpReward,
    groundedTag: params.blueprint.groundedTag,
  }
}

/**
 * Tạo 1 vòng Chọn 3 Lõi chuẩn TFT: CẢ 3 Ô VÀ CẢ 3 LƯỢT ĐỔI LẠI ĐỀU CÙNG 1 BẬC (`tier`)!
 * Hoàn toàn chạy trong RAM cục bộ (`0₫`, 0 ghi DB, 0 tốn quota).
 */
export function createSameTierAugmentRound(params: {
  tier: QuestAugmentTier
  stageCode?: AugmentStageCode
  focus: AugmentRoundFocus
  context: QuestAugmentVaultContext
  nowIso?: string
  boardNonce?: string
}): QuestAugmentBoard {
  const generatedAt = params.nowIso ?? new Date().toISOString()
  const dateKey = generatedAt.slice(0, 10)
  const boardNonce =
    params.boardNonce ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`

  let pairs: readonly [
    readonly [AugmentBlueprint, AugmentBlueprint],
    readonly [AugmentBlueprint, AugmentBlueprint],
    readonly [AugmentBlueprint, AugmentBlueprint],
  ]

  if (params.focus.topic === 'study') {
    const pool = buildStudyPoolForTier(params.tier, params.context, params.focus)
    pairs = [
      [pool[0], pool[3]],
      [pool[1], pool[4]],
      [pool[2], pool[5]],
    ]
  } else if (params.focus.topic === 'tft') {
    const pool = buildTftPoolForTier(params.tier, params.context, params.focus)
    pairs = [
      [pool[0], pool[3]],
      [pool[1], pool[4]],
      [pool[2], pool[5]],
    ]
  } else if (params.focus.topic === 'life') {
    const pool = buildLifePoolForTier(params.tier, params.context, params.focus)
    pairs = [
      [pool[0], pool[3]],
      [pool[1], pool[4]],
      [pool[2], pool[5]],
    ]
  } else {
    // mixed: 1 Học tập · 1 TFT · 1 Đời sống — CẢ 3 CÙNG BẬC `params.tier`!
    const studyPool = buildStudyPoolForTier(params.tier, params.context, params.focus)
    const tftPool = buildTftPoolForTier(params.tier, params.context, params.focus)
    const lifePool = buildLifePoolForTier(params.tier, params.context, params.focus)
    pairs = [
      [studyPool[0], studyPool[1]],
      [tftPool[0], tftPool[1]],
      [lifePool[0], lifePool[1]],
    ]
  }

  const builtSlots = pairs.map(([primaryBp, backupBp], idx) => ({
    slotIndex: idx as 0 | 1 | 2,
    tier: params.tier,
    current: materializeAugmentCard({
      tier: params.tier,
      blueprint: primaryBp,
      dateKey,
      boardNonce,
    }),
    backup: materializeAugmentCard({
      tier: params.tier,
      blueprint: backupBp,
      dateKey,
      boardNonce,
    }),
    rerollsRemaining: 1 as const,
    rerolled: false,
  })) as [QuestAugmentSlot, QuestAugmentSlot, QuestAugmentSlot]

  return {
    boardId: `round_${params.stageCode ?? 'custom'}_${boardNonce}`,
    topic: params.focus.topic,
    roundTier: params.tier,
    stageCode: params.stageCode,
    generatedAt,
    slots: builtSlots,
  }
}

/**
 * Tương thích ngược với các bài test WS4 tạo nhanh bảng 3 bậc Bạc / Vàng / Kim Cương.
 */
export function createQuestAugmentBoard(params: {
  topic: QuestAugmentTopic
  context: QuestAugmentVaultContext
  nowIso?: string
  boardNonce?: string
}): QuestAugmentBoard {
  const generatedAt = params.nowIso ?? new Date().toISOString()
  const dateKey = generatedAt.slice(0, 10)
  const boardNonce =
    params.boardNonce ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
  const tiers: readonly [QuestAugmentTier, QuestAugmentTier, QuestAugmentTier] = [
    'silver',
    'gold',
    'prismatic',
  ]

  const builtSlots = tiers.map((tier, idx) => {
    const slotIndex = idx as 0 | 1 | 2
    let pool: readonly AugmentBlueprint[]
    if (params.topic === 'study') pool = buildStudyPoolForTier(tier, params.context)
    else if (params.topic === 'tft') pool = buildTftPoolForTier(tier, params.context)
    else if (params.topic === 'life') pool = buildLifePoolForTier(tier, params.context)
    else if (slotIndex === 0) pool = buildStudyPoolForTier(tier, params.context)
    else if (slotIndex === 1) pool = buildTftPoolForTier(tier, params.context)
    else pool = buildLifePoolForTier(tier, params.context)

    return {
      slotIndex,
      tier,
      current: materializeAugmentCard({
        tier,
        blueprint: pool[0],
        dateKey,
        boardNonce,
      }),
      backup: materializeAugmentCard({
        tier,
        blueprint: pool[1],
        dateKey,
        boardNonce,
      }),
      rerollsRemaining: 1 as const,
      rerolled: false,
    }
  }) as [QuestAugmentSlot, QuestAugmentSlot, QuestAugmentSlot]

  return {
    boardId: `board_${boardNonce}`,
    topic: params.topic,
    generatedAt,
    slots: builtSlots,
  }
}

/**
 * Đổi lại (reroll) đúng 1 ô duy nhất trong RAM (tối đa 1 lượt/ô, 0₫, giữ đúng bậc Lõi).
 */
export function rerollQuestAugmentSlot(
  board: QuestAugmentBoard,
  slotIndex: 0 | 1 | 2
): { board: QuestAugmentBoard; changed: boolean } {
  const target = board.slots[slotIndex]
  if (!target || target.rerollsRemaining <= 0) {
    return { board, changed: false }
  }
  const nextSlots = board.slots.map((slot) =>
    slot.slotIndex === slotIndex
      ? {
          ...slot,
          current: slot.backup,
          backup: slot.current,
          rerollsRemaining: 0 as const,
          rerolled: true,
        }
      : slot
  ) as [QuestAugmentSlot, QuestAugmentSlot, QuestAugmentSlot]

  return {
    board: { ...board, slots: nextSlots },
    changed: true,
  }
}

export function buildRawProposalFromAugmentCard(params: {
  card: QuestAugmentCard
  vaultGeneration: number
  nowIso?: string
}) {
  const nowIso = params.nowIso ?? new Date().toISOString()
  const nowMs = Date.parse(nowIso)
  const dateKey = nowIso.slice(0, 10)
  const hashSeed = `mylife:augment:select:v2:${dateKey}:${params.card.optionId}:${params.vaultGeneration}`
  const proposalId = `prop_aug_${sha256HexSync(hashSeed).slice(0, 28)}`
  const idempotencyKey = `idem_aug_${sha256HexSync(`${hashSeed}:idem`).slice(0, 28)}`
  const inputHash = sha256HexSync(
    JSON.stringify({
      optionId: params.card.optionId,
      tier: params.card.tier,
      category: params.card.category,
      title: params.card.title,
      vaultGeneration: params.vaultGeneration,
    })
  )

  return {
    proposalId,
    guardLevel: 'L2' as const,
    title: params.card.title,
    description: params.card.description,
    category: params.card.category,
    difficulty: params.card.difficulty,
    estMinutes: params.card.estMinutes,
    acceptanceCriteria: [...params.card.acceptanceCriteria],
    reason: params.card.reason,
    source: {
      agentKey: agentKeyForCategory(params.card.category),
      origin: 'deterministic_rule' as const,
      idempotencyKey,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: params.vaultGeneration,
      inputHash,
    },
    createdAt: nowIso,
    expiresAt: new Date(nowMs + 7 * 86_400_000).toISOString(),
  }
}

export interface SelectQuestAugmentResult {
  readonly proposal: Awaited<ReturnType<typeof acceptQuestProposalRecord>>['proposal']
  readonly quest: Quest
  readonly task: TaskItem
  readonly vaultMeta: VaultMetadata
}

/**
 * Chọn 1 Lõi Quest trong 1 chạm: đi đúng luồng chuẩn `stageQuestProposal` -> `acceptQuestProposalRecord`
 * (bảo toàn 100% CAS, Generation Guard, tạo Task liên kết nguyên tử và anti-farm XP).
 */
export async function selectQuestAugmentAndAccept(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  card: QuestAugmentCard
  expectedGeneration: number
  nowIso?: string
}): Promise<SelectQuestAugmentResult> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  if (expectedGeneration === undefined) {
    throw new Error('expectedGeneration là bắt buộc khi chọn Lõi Quest.')
  }
  const nowIso = params.nowIso ?? new Date().toISOString()

  const rawProposal = buildRawProposalFromAugmentCard({
    card: params.card,
    vaultGeneration: expectedGeneration,
    nowIso,
  })
  const staged = await stageQuestProposal({
    vaultKey: params.vaultKey,
    repository: params.repository,
    rawProposal,
    expectedGeneration,
    nowIso,
  })

  const accepted = await acceptQuestProposalRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    proposalId: staged.proposal.proposalId,
    expectedEnvelopeUpdatedAt: staged.envelopeUpdatedAt,
    expectedGeneration,
    nowIso,
  })

  return {
    proposal: accepted.proposal,
    quest: accepted.quest,
    task: accepted.task,
    vaultMeta: accepted.vaultMeta,
  }
}

/**
 * Hoàn thành 1 Lõi đang làm trong Trận: tự chuyển `accepted -> in_progress` nếu cần rồi
 * gọi `completeQuestRecord()` để xác minh tiêu chí và ghi nhận EXP vào XP Ledger bất biến.
 */
export async function completeAugmentQuest(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  quest: Quest
  verifiedCriterionIds: readonly string[]
  expectedGeneration: number
  nowIso?: string
}): Promise<CompleteQuestResult> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  if (expectedGeneration === undefined) {
    throw new Error('expectedGeneration là bắt buộc khi hoàn thành Lõi Quest.')
  }
  const nowIso = params.nowIso ?? new Date().toISOString()

  if (params.quest.status === 'accepted') {
    await startQuestRecord({
      vaultKey: params.vaultKey,
      repository: params.repository,
      questId: params.quest.id,
      expectedGeneration,
      nowIso,
    })
  }

  return completeQuestRecord({
    vaultKey: params.vaultKey,
    repository: params.repository,
    questId: params.quest.id,
    verifiedCriterionIds: [...params.verifiedCriterionIds],
    expectedGeneration,
    nowIso,
  })
}

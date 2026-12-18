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
import {
  computeTftPracticeStats,
  getTftMistakeOption,
  listTftMatchReviewsWithEnvelopeMeta,
  TFT_MISTAKE_OPTIONS,
} from '../tft/tftService'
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

export function readPersistedAugmentMatch(): PersistedAugmentMatchState {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return createFreshAugmentMatchState(1)
    }
    const raw = window.localStorage.getItem(AUGMENT_MATCH_STORAGE_KEY)
    if (!raw) return createFreshAugmentMatchState(1)
    const parsed = JSON.parse(raw) as Partial<PersistedAugmentMatchState>
    if (
      parsed.version !== 1 ||
      typeof parsed.matchId !== 'string' ||
      !Array.isArray(parsed.slots) ||
      parsed.slots.length !== 3
    ) {
      return createFreshAugmentMatchState(1)
    }
    const validTiers = new Set<QuestAugmentTier>(['silver', 'gold', 'prismatic'])
    const slots = parsed.slots.map((s, idx) => ({
      stage: (idx + 1) as AugmentStageNumber,
      stageCode: AUGMENT_STAGE_CODES[idx],
      tier: validTiers.has(s?.tier as QuestAugmentTier)
        ? (s.tier as QuestAugmentTier)
        : rollTftAugmentTier((idx + 1) as AugmentStageNumber),
      questId: typeof s?.questId === 'string' && s.questId.trim() ? s.questId : null,
    })) as [PersistedAugmentMatchSlot, PersistedAugmentMatchSlot, PersistedAugmentMatchSlot]
    return {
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
  } catch {
    return createFreshAugmentMatchState(1)
  }
}

export function savePersistedAugmentMatch(state: PersistedAugmentMatchState): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(AUGMENT_MATCH_STORAGE_KEY, JSON.stringify(state))
    }
  } catch {
    // Keep in-memory state if localStorage is restricted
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

/** Sinh đúng 6 phương án (3 hiển thị + 3 dự phòng Đổi lại) cho Học tập cùng 1 bậc & đúng môn/thời lượng. */
function buildStudyPoolForTier(
  tier: QuestAugmentTier,
  context: QuestAugmentVaultContext,
  focus?: AugmentRoundFocus
): readonly AugmentBlueprint[] {
  const topNote = context.studyNotes[0]
  const secondNote = context.studyNotes[1]
  const chosenSubject =
    focus?.studySubject?.trim() || topNote?.subject?.trim() || 'Môn trọng tâm'
  const secondarySubject =
    focus?.studySubject?.trim() || secondNote?.subject?.trim() || chosenSubject
  const customMin =
    focus?.studyMinutes && focus.studyMinutes >= 10 && focus.studyMinutes <= 120
      ? Math.round(focus.studyMinutes)
      : QUEST_AUGMENT_TIER_META[tier].estMinutes
  const tierLabel = QUEST_AUGMENT_TIER_META[tier].shortLabel
  const intensityWord =
    tier === 'silver' ? 'Nhịp khởi động' : tier === 'gold' ? 'Tập trung sâu' : 'Thử thách chuyên sâu'

  return [
    {
      variantKey: `study_${tier}_1`,
      category: 'study',
      estMinutes: customMin,
      groundedTag: chosenSubject,
      title: `Học ${chosenSubject} ${customMin}p: Tóm tắt ý cốt lõi`,
      description: `${intensityWord} môn ${chosenSubject} trong ${customMin} phút và đúc kết lại ít nhất 3 điểm trọng tâm bằng lời của bạn.`,
      acceptanceCriteria: [
        `Tập trung trọn vẹn ${customMin} phút cho ${chosenSubject} không xao nhãng`,
        `Ghi ít nhất 3 ý cốt lõi môn ${chosenSubject} vào Ghi chú học tập`,
      ],
      reason: `Lõi ${tierLabel} Học tập thiết kế đúng theo môn ${chosenSubject} (${customMin}p).`,
    },
    {
      variantKey: `study_${tier}_2`,
      category: 'study',
      estMinutes: customMin,
      groundedTag: chosenSubject,
      title: `Thực hành ${chosenSubject} ${customMin}p: Tự kiểm tra chủ động`,
      description: `Dành ${customMin} phút làm bài tập hoặc tự đặt câu hỏi active recall về ${chosenSubject}, đánh dấu chỗ còn ngập ngừng.`,
      acceptanceCriteria: [
        `Hoàn thành trọn ${customMin} phút luyện tập chủ động ${chosenSubject}`,
        'Đánh dấu lại ít nhất 2 điểm cần ôn lại vào ghi chú',
      ],
      reason: `Active recall trong ${customMin}p giúp ghi nhớ ${chosenSubject} sâu gấp đôi đọc lướt.`,
    },
    {
      variantKey: `study_${tier}_3`,
      category: 'study',
      estMinutes: customMin,
      groundedTag: secondarySubject,
      title: `Luyện sâu ${secondarySubject} ${customMin}p: Vá lỗ hổng khó`,
      description: `Chọn đúng 1 phần kiến thức khó nhất của ${secondarySubject}, xử lý dứt điểm trong ${customMin} phút kèm ví dụ minh họa.`,
      acceptanceCriteria: [
        `Giải quyết rõ 1 chủ đề khó trong ${secondarySubject} (${customMin}p)`,
        'Viết lại 1 ví dụ minh họa chuẩn chỉnh bằng lời của bạn',
        ...(tier === 'prismatic' ? ['Kiểm tra lại toàn bộ không nhìn tài liệu'] : []),
      ],
      reason: `Đánh thẳng vào phần khó của ${secondarySubject} tạo tiến bộ rõ rệt nhất.`,
    },
    {
      variantKey: `study_${tier}_4`,
      category: 'study',
      estMinutes: customMin,
      groundedTag: chosenSubject,
      title: `Flashcard & Ghi nhớ ${chosenSubject} (${customMin}p)`,
      description: `Ôn tập nhanh từ vựng, công thức hoặc khái niệm then chốt của ${chosenSubject} trong ${customMin} phút liên tục.`,
      acceptanceCriteria: [
        `Ôn qua ít nhất 10 mục kiến thức/từ khóa môn ${chosenSubject}`,
        'Tự nhắc lại không nhìn tài liệu các mục hay quên nhất',
      ],
      reason: `Ôn ngắn lặp lại ngắt quãng giúp giữ vững phong độ ${chosenSubject} mỗi ngày.`,
    },
    {
      variantKey: `study_${tier}_5`,
      category: 'study',
      estMinutes: customMin,
      groundedTag: chosenSubject,
      title: `Sơ đồ hóa ${chosenSubject} trong ${customMin}p`,
      description: `Hệ thống lại toàn bộ chương/bài đang học của ${chosenSubject} thành khung logic rõ ràng trong ${customMin} phút.`,
      acceptanceCriteria: [
        `Lập khung tóm tắt có cấu trúc cho phần đang học của ${chosenSubject}`,
        'Ghi chú 1 câu hỏi mở cần tìm hiểu ở phiên tiếp theo',
      ],
      reason: 'Biến kiến thức rời rạc thành hệ thống mạch lạc dễ tra cứu.',
    },
    {
      variantKey: `study_${tier}_6`,
      category: 'study',
      estMinutes: customMin,
      groundedTag: chosenSubject,
      title: `Phiên tập trung ${customMin}p: Giải đề / Ứng dụng ${chosenSubject}`,
      description: `Bấm giờ ${customMin} phút giải bài tập thực chiến cho ${chosenSubject}, tự chấm và rút ra quy tắc tránh sai lặp lại.`,
      acceptanceCriteria: [
        `Bấm giờ làm trọn ${customMin} phút không kiểm tra đáp án giữa chừng`,
        'Tổng kết ít nhất 1 lỗi cần tránh vào Ghi chú học tập',
      ],
      reason: `Áp dụng thực chiến ${chosenSubject} giúp kiểm chứng năng lực thật.`,
    },
  ]
}

/** Sinh đúng 6 phương án TFT cùng 1 bậc dựa trên lỗi hay gặp hoặc mục tiêu luyện đã chọn. */
function buildTftPoolForTier(
  tier: QuestAugmentTier,
  context: QuestAugmentVaultContext,
  focus?: AugmentRoundFocus
): readonly AugmentBlueprint[] {
  const stats = computeTftPracticeStats(context.tftMatches)
  const chosenMistake =
    focus?.tftMistake && focus.tftMistake !== 'all'
      ? getTftMistakeOption(focus.tftMistake)
      : stats.topMistakes[0]
        ? getTftMistakeOption(stats.topMistakes[0].category)
        : TFT_MISTAKE_OPTIONS[0]
  const altMistake =
    TFT_MISTAKE_OPTIONS.find((m) => m.id !== chosenMistake.id) ?? TFT_MISTAKE_OPTIONS[1]
  const thirdMistake =
    TFT_MISTAKE_OPTIONS.find((m) => m.id !== chosenMistake.id && m.id !== altMistake.id) ??
    TFT_MISTAKE_OPTIONS[2]
  const recentComp = context.tftMatches[0]?.compPlayed || 'bài khung chủ lực'
  const mins = QUEST_AUGMENT_TIER_META[tier].estMinutes
  const matchTarget = tier === 'prismatic' ? '2 trận' : '1 trận'

  return [
    {
      variantKey: `tft_${tier}_1`,
      category: 'tft',
      estMinutes: mins,
      groundedTag: chosenMistake.label,
      title: `${matchTarget} TFT kỷ luật: Sửa lỗi ${chosenMistake.label}`,
      description: `Tập trung khắc phục "${chosenMistake.label}" (${chosenMistake.drillHint}) trong ${matchTarget} và lưu log phân tích sau trận.`,
      acceptanceCriteria: [
        `Áp dụng chuẩn nguyên tắc ${chosenMistake.drillHint.slice(0, 95)}`,
        'Ghi hạng trận, đội hình & 1 bài học vào Luyện tập TFT',
      ],
      reason: `Nhắm thẳng lỗi trọng tâm "${chosenMistake.label}" để kéo tỷ lệ Top 4.`,
    },
    {
      variantKey: `tft_${tier}_2`,
      category: 'tft',
      estMinutes: mins,
      groundedTag: altMistake.label,
      title: `Bài tập chiến thuật TFT: ${altMistake.label}`,
      description: `Thực hành ${matchTarget} hoặc phân tích VOD chú trọng "${altMistake.label}" (${altMistake.drillHint}).`,
      acceptanceCriteria: [
        `Thực hành trọn vẹn kỷ luật ${altMistake.drillHint.slice(0, 95)}`,
        'Rút ra 1 điểm cần giữ vững ở phiên leo rank tới',
      ],
      reason: 'Mở rộng kỹ năng toàn diện qua từng vòng Stage 2–4.',
    },
    {
      variantKey: `tft_${tier}_3`,
      category: 'tft',
      estMinutes: mins,
      groundedTag: 'Flex & Pivot',
      title: `Luyện đánh Flex & Pivot theo đồ sớm (${matchTarget})`,
      description: `Không ép cứng ${recentComp}; chơi linh hoạt theo mảnh đồ & lõi Stage 2-1, chuẩn bị sẵn 1 bài xoay dự phòng.`,
      acceptanceCriteria: [
        'Slam ít nhất 1 trang bị giữ máu sớm trước Stage 2-5',
        'Ghi log quyết định xoay bài vào Luyện tập TFT sau trận',
        ...(tier === 'prismatic' ? ['Đạt mục tiêu Top 4 hoặc phân tích rõ bước ngoặt Stage 4'] : []),
      ],
      reason: 'Đánh Flex giảm rủi ro bị tranh bài và tăng sự ổn định dài hạn.',
    },
    {
      variantKey: `tft_${tier}_4`,
      category: 'tft',
      estMinutes: mins,
      groundedTag: thirdMistake.label,
      title: `Khắc phục ${thirdMistake.label} trong ${matchTarget} TFT`,
      description: `Đặt mục tiêu duy nhất là kiểm soát tốt "${thirdMistake.label}" (${thirdMistake.drillHint}) xuyên suốt trận đấu.`,
      acceptanceCriteria: [
        `Tuân thủ kỷ luật ${thirdMistake.drillHint.slice(0, 95)}`,
        'Chấm điểm lại quyết định quan trọng nhất ở Stage 4',
      ],
      reason: 'Tập trung 1 lỗi mỗi phiên tạo cải thiện rõ rệt hơn chơi theo quán tính.',
    },
    {
      variantKey: `tft_${tier}_5`,
      category: 'tft',
      estMinutes: mins,
      groundedTag: 'Scouting',
      title: `Kỷ luật Scout Lobby mỗi Stage (${matchTarget})`,
      description: `Chủ động check bàn đối thủ ở 2-1, 3-2, 4-1 và các vòng top 4 để xếp bài né khống chế và tránh tranh tướng.`,
      acceptanceCriteria: [
        'Thực hiện check nhà tối thiểu 2 lần mỗi Stage lớn',
        'Ghi chú lại 1 pha xếp bài thắng giao tranh quan trọng',
      ],
      reason: 'Scouting đều tay cứu rất nhiều máu ở mid-game và late-game.',
    },
    {
      variantKey: `tft_${tier}_6`,
      category: 'tft',
      estMinutes: mins,
      groundedTag: recentComp,
      title: `Tối ưu khung bài ${recentComp} & Tempo cấp độ`,
      description: `Ôn điều kiện mở bài, mốc roll Lv.7/8 và cách giữ máu bằng tướng tạm trước khi hoàn thiện ${recentComp}.`,
      acceptanceCriteria: [
        `Nắm rõ 2 tướng giữ đồ tạm và mốc roll chuẩn của ${recentComp}`,
        'Lưu ghi nhận kết quả thực chiến vào Luyện tập TFT',
      ],
      reason: 'Hiểu sâu 1 khung bài tủ giúp ra quyết định nhanh trong 30 giây.',
    },
  ]
}

/** Sinh đúng 6 phương án Đời sống cùng 1 bậc dựa trên mục tiêu/công việc/thói quen. */
function buildLifePoolForTier(
  tier: QuestAugmentTier,
  context: QuestAugmentVaultContext,
  focus?: AugmentRoundFocus
): readonly AugmentBlueprint[] {
  const topGoal = context.goals.find(
    (g) => g.milestones.length === 0 || g.milestones.some((m) => !m.completed)
  )
  const topTask = context.openTasks[0]
  const topHabit = context.habits[0]
  const goalTitle = topGoal?.title?.trim() || 'Mục tiêu cá nhân'
  const taskTitle = topTask?.title?.trim() || 'việc tồn quan trọng nhất'
  const habitTitle = topHabit?.title?.trim() || 'thói quen cốt lõi hôm nay'
  const mins = QUEST_AUGMENT_TIER_META[tier].estMinutes

  const all: AugmentBlueprint[] = [
    {
      variantKey: `life_${tier}_tasks`,
      category: 'life',
      estMinutes: mins,
      groundedTag: 'Công việc',
      title: `Xử lý dứt điểm: ${taskTitle.slice(0, 52)}`,
      description: `Tập trung ${mins} phút xử lý gọn "${taskTitle}" (hoặc hoàn thiện bước lớn nhất) để giải phóng đầu óc.`,
      acceptanceCriteria: [
        `Hành động liên tục cho "${taskTitle.slice(0, 60)}" trong ${mins} phút`,
        'Đánh dấu hoàn thành hoặc cập nhật tiến độ trong Công việc',
      ],
      reason: 'Dọn dẹp việc treo lớn nhất giảm ngay áp lực tinh thần.',
    },
    {
      variantKey: `life_${tier}_goals`,
      category: 'life',
      estMinutes: mins,
      groundedTag: goalTitle,
      title: `Đẩy tiến độ Mục tiêu: ${goalTitle.slice(0, 50)}`,
      description: `Dành ${mins} phút tạo chuyển biến đo đếm được cho mục tiêu "${goalTitle}" và cập nhật cột mốc.`,
      acceptanceCriteria: [
        `Tập trung trọn ${mins} phút vào hành động trực tiếp cho "${goalTitle.slice(0, 55)}"`,
        'Cập nhật tiến độ cột mốc trong mục Mục tiêu',
      ],
      reason: 'Tiến mỗi ngày một bước chắc chắn cho mục tiêu dài hạn.',
    },
    {
      variantKey: `life_${tier}_habits`,
      category: 'life',
      estMinutes: mins,
      groundedTag: 'Thói quen',
      title: `Giữ chuỗi kỷ luật: ${habitTitle.slice(0, 50)}`,
      description: `Hoàn tất trọn vẹn "${habitTitle}" cùng nhịp thói quen trong ngày để bảo vệ chuỗi liên tiếp của bạn.`,
      acceptanceCriteria: [
        `Thực hiện đầy đủ "${habitTitle.slice(0, 60)}" đúng chuẩn`,
        'Đánh dấu hoàn thành trên Trang chủ / Thói quen',
      ],
      reason: 'Chuỗi thói quen bền bỉ tạo nền tảng ổn định cho mọi lĩnh vực khác.',
    },
    {
      variantKey: `life_${tier}_energy`,
      category: 'life',
      estMinutes: Math.min(mins, 30),
      groundedTag: 'Nạp năng lượng',
      title: 'Tái tạo năng lượng: Vận động nhẹ & dọn góc làm việc',
      description: 'Rời màn hình để giãn cơ/đi bộ nhẹ, uống đủ nước và sắp xếp lại góc học tập gọn gàng, sạch sẽ.',
      acceptanceCriteria: [
        'Hoàn thành ít nhất 10 phút vận động hoặc giãn cơ nhẹ',
        'Dọn gọn bàn học / không gian làm việc trước phiên tiếp theo',
      ],
      reason: 'Cơ thể tỉnh táo & không gian gọn gàng nhân đôi hiệu suất tập trung.',
    },
    {
      variantKey: `life_${tier}_plan`,
      category: 'life',
      estMinutes: Math.min(mins, 30),
      groundedTag: 'Tổ chức',
      title: 'Sắp xếp lại ưu tiên 3 ngày tới & dọn 2 việc nhỏ',
      description: 'Rà soát danh sách Công việc, chọn tối đa 3 ưu tiên chính và xử lý ngay 2 đầu việc nhỏ dưới 10 phút.',
      acceptanceCriteria: [
        'Chốt tối đa 3 việc ưu tiên nhất cho vài ngày tới',
        'Hoàn thành dứt điểm ít nhất 2 việc nhỏ đang tồn',
      ],
      reason: 'Giữ backlog sạch giúp ra quyết định nhanh mỗi buổi sáng.',
    },
    {
      variantKey: `life_${tier}_deep`,
      category: 'life',
      estMinutes: mins,
      groundedTag: 'Kỷ luật',
      title: `Phiên không xao nhãng ${mins}p: Tắt thông báo & hoàn tất việc chính`,
      description: `Bật Không làm phiền ${mins} phút, tập trung hoàn thành 1 nhiệm vụ đời sống hoặc cá nhân quan trọng nhất.`,
      acceptanceCriteria: [
        `Giữ trọn ${mins} phút không lướt mạng xã hội hay chuyển tab thừa`,
        'Ghi nhận kết quả hoàn thành rõ ràng sau phiên',
      ],
      reason: 'Rèn cơ bắp tập trung sâu áp dụng tốt cho cả Học tập lẫn TFT.',
    },
  ]

  // Đẩy mục tiêu focus người dùng chọn lên đầu danh sách
  const key = focus?.lifeFocus
  if (key && key !== 'all') {
    const idx = all.findIndex((item) => item.variantKey.endsWith(`_${key}`))
    if (idx > 0) {
      const [picked] = all.splice(idx, 1)
      all.unshift(picked)
    }
  }
  return all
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

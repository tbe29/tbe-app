/**
 * MyLife – Personal OS | TFT-Style 3-Augment Quest Picker Service (WS4+)
 *
 * Cơ chế Chọn 3 Lõi Quest (Bạc / Vàng / Kim Cương) theo chủ đề:
 * - Chạy hoàn toàn trong RAM cục bộ (`0₫`, không tốn quota proposal/ngày khi mở hay Đổi lại).
 * - Mỗi ô có đúng 1 lượt Đổi lại (reroll) riêng biệt, không ảnh hưởng 2 ô còn lại.
 * - Khi người dùng bấm "Chọn lõi", hệ thống đi qua đúng luồng chuẩn:
 *   `stageQuestProposal()` -> `acceptQuestProposalRecord()`
 *   bảo toàn 100% CAS, Generation Guard, anti-farm XP (0 XP cho tới khi hoàn thành & xác minh),
 *   tạo Task liên kết trong cùng giao dịch nguyên tử và khóa tuyệt đối Finance/Journal.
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
import { stageQuestProposal } from './questProposalService'

export type QuestAugmentTier = 'silver' | 'gold' | 'prismatic'
export type QuestAugmentTopic = 'study' | 'tft' | 'life' | 'mixed'

export const QUEST_AUGMENT_TOPICS: ReadonlyArray<{
  readonly id: QuestAugmentTopic
  readonly label: string
  readonly shortLabel: string
}> = [
  { id: 'study', label: '📚 Hôm nay học gì?', shortLabel: 'Học tập' },
  { id: 'tft', label: '♟️ Chiến thuật TFT', shortLabel: 'TFT' },
  { id: 'life', label: '🌱 Đời sống & Nhịp độ', shortLabel: 'Đời sống' },
  { id: 'mixed', label: '✦ Tổng hợp 3 nhánh', shortLabel: 'Tổng hợp' },
]

export const QUEST_AUGMENT_TIER_META: Readonly<
  Record<
    QuestAugmentTier,
    {
      readonly label: 'Lõi Bạc' | 'Lõi Vàng' | 'Lõi Kim Cương'
      readonly difficulty: QuestDifficulty
      readonly badgeGlyph: string
      readonly estMinutes: number
    }
  >
> = {
  silver: {
    label: 'Lõi Bạc',
    difficulty: 'easy',
    badgeGlyph: '◇',
    estMinutes: 20,
  },
  gold: {
    label: 'Lõi Vàng',
    difficulty: 'normal',
    badgeGlyph: '◈',
    estMinutes: 35,
  },
  prismatic: {
    label: 'Lõi Kim Cương',
    difficulty: 'hard',
    badgeGlyph: '✦',
    estMinutes: 60,
  },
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

function buildStudyPair(
  tier: QuestAugmentTier,
  context: QuestAugmentVaultContext
): [AugmentBlueprint, AugmentBlueprint] {
  const topNote = context.studyNotes[0]
  const secondNote = context.studyNotes[1]
  const primarySubject = topNote?.subject?.trim() || 'Môn trọng tâm'
  const secondarySubject = secondNote?.subject?.trim() || 'Kiến thức nền tảng'
  const primaryTitle = topNote?.title?.trim() || 'nội dung vừa học'

  if (tier === 'silver') {
    return [
      {
        variantKey: 'study_s1',
        category: 'study',
        estMinutes: 20,
        groundedTag: primarySubject,
        title: `Khởi động 20p: Ôn nhanh ${primarySubject}`,
        description: `Đọc lại ghi chú "${primaryTitle}" (${primarySubject}) trong 20 phút và rút gọn thành 3 gạch đầu dòng cốt lõi.`,
        acceptanceCriteria: [
          `Tập trung 20 phút ôn lại trọng tâm ${primarySubject}`,
          'Ghi ra 3 ý chính bằng lời của bạn vào Ghi chú học tập',
        ],
        reason: `Nhịp khởi động nhẹ nhàng giúp duy trì đà học ${primarySubject} mà không gây quá tải.`,
      },
      {
        variantKey: 'study_s2',
        category: 'study',
        estMinutes: 15,
        groundedTag: secondarySubject,
        title: `Tự kiểm tra 5 câu hỏi nhanh ${secondarySubject}`,
        description: `Đóng tài liệu và tự viết câu trả lời cho 5 câu hỏi ngắn về ${secondarySubject} trong 15 phút để kiểm tra trí nhớ chủ động.`,
        acceptanceCriteria: [
          `Tự đặt và trả lời ít nhất 5 câu hỏi trọng tâm môn ${secondarySubject}`,
          'Đánh dấu lại phần trả lời còn ngập ngừng để ôn tiếp',
        ],
        reason: 'Ôn tập chủ động (active recall) ngắn 15 phút cho hiệu quả ghi nhớ cao.',
      },
    ]
  }

  if (tier === 'gold') {
    return [
      {
        variantKey: 'study_g1',
        category: 'study',
        estMinutes: 35,
        groundedTag: primarySubject,
        title: `Phiên học sâu 35p: Làm chủ ${primarySubject}`,
        description: `Học tập trung 35 phút không xao nhãng về "${primaryTitle}", giải thích lại khái niệm khó nhất và làm ít nhất 2 ví dụ áp dụng.`,
        acceptanceCriteria: [
          `Hoàn thành trọn 35 phút tập trung môn ${primarySubject}`,
          'Hoàn thiện ít nhất 2 bài tập hoặc ví dụ áp dụng cụ thể',
          'Cập nhật bản tóm tắt vào Ghi chú học tập',
        ],
        reason: `Củng cố vững phần kiến thức ${primarySubject} với độ khó vừa và tiêu chí rõ ràng.`,
      },
      {
        variantKey: 'study_g2',
        category: 'study',
        estMinutes: 40,
        groundedTag: secondarySubject,
        title: `Hệ thống hóa sơ đồ kiến thức ${secondarySubject}`,
        description: `Liên kết các khái niệm rời rạc trong ${secondarySubject} thành một bản tóm tắt có cấu trúc trong 40 phút.`,
        acceptanceCriteria: [
          `Tổng hợp tối thiểu 1 khung mục lục/sơ đồ kiến thức cho ${secondarySubject}`,
          'Ghi rõ 2 điểm dễ nhầm lẫn cần chú ý khi làm bài',
        ],
        reason: 'Chuyển kiến thức rời rạc thành cấu trúc logic giúp học nhanh hơn ở các buổi sau.',
      },
    ]
  }

  // Prismatic (Hard)
  return [
    {
      variantKey: 'study_p1',
      category: 'study',
      estMinutes: 60,
      groundedTag: primarySubject,
      title: `Chinh phục chuyên sâu 60p: ${primarySubject}`,
      description: `Thực hiện 1 phiên Deep Work 60 phút cho ${primarySubject}, giải trọn vẹn 1 bộ bài tập khó hoặc hoàn thành 1 chuyên đề lớn kèm phản tư lỗi sai.`,
      acceptanceCriteria: [
        `Duy trì 60 phút học sâu không gián đoạn cho ${primarySubject}`,
        'Hoàn thành trọn 1 bộ bài tập nâng cao hoặc 1 chuyên đề lớn',
        'Ghi lại phân tích lỗi sai và cách khắc phục vào Ghi chú học tập',
      ],
      reason: `Thử thách cao giúp tạo bước nhảy vọt kỹ năng Học tập (${primarySubject}).`,
    },
    {
      variantKey: 'study_p2',
      category: 'study',
      estMinutes: 55,
      groundedTag: primarySubject,
      title: `Mô phỏng thi thực chiến 55p (${primarySubject})`,
      description: `Bấm giờ làm thử 1 đề/nhiệm vụ mô phỏng đúng điều kiện thật trong 55 phút, sau đó chấm lỗi nghiêm túc và lập danh sách lỗ hổng.`,
      acceptanceCriteria: [
        'Bấm giờ làm trọn bài mô phỏng không tra đáp án giữa chừng',
        'Tự chấm điểm và liệt kê tối thiểu 3 lỗi cốt lõi cần vá',
        'Lưu ghi chú tổng kết vào Ghi chú học tập',
      ],
      reason: 'Thực chiến bấm giờ giúp lộ rõ lỗ hổng thật và tăng độ vững tâm lý.',
    },
  ]
}

function buildTftPair(
  tier: QuestAugmentTier,
  context: QuestAugmentVaultContext
): [AugmentBlueprint, AugmentBlueprint] {
  const stats = computeTftPracticeStats(context.tftMatches)
  const topMistake = stats.topMistakes[0]
    ? getTftMistakeOption(stats.topMistakes[0].category)
    : TFT_MISTAKE_OPTIONS[0]
  const secondMistake = stats.topMistakes[1]
    ? getTftMistakeOption(stats.topMistakes[1].category)
    : TFT_MISTAKE_OPTIONS[1]
  const recentComp = context.tftMatches[0]?.compPlayed || 'bài khung chủ lực'

  if (tier === 'silver') {
    return [
      {
        variantKey: 'tft_s1',
        category: 'tft',
        estMinutes: 20,
        groundedTag: topMistake.label,
        title: `Soi lỗi nhanh 20p: ${topMistake.label}`,
        description: `Ôn lại nguyên tắc xử lý "${topMistake.label}" (${topMistake.drillHint}) và đặt 1 checklist ngắn trước khi vào hàng chờ.`,
        acceptanceCriteria: [
          `Ghi ra 3 nguyên tắc áp dụng ngay cho lỗi ${topMistake.label}`,
          'Kiểm tra checklist trước vòng đánh tiếp theo',
        ],
        reason:
          stats.totalMatches > 0
            ? `Nhắm thẳng lỗi lặp lại nhiều nhất (${stats.topMistakes[0]?.count ?? 1}/${stats.totalMatches} trận).`
            : 'Khởi động tư duy kỷ luật TFT chỉ với 20 phút chuẩn bị.',
      },
      {
        variantKey: 'tft_s2',
        category: 'tft',
        estMinutes: 20,
        groundedTag: 'Scouting',
        title: 'Phiên đọc Meta & 2 bài khung dự phòng (20p)',
        description: `Xem lại điều kiện kích hoạt đồ & lõi của ${recentComp} cùng 1 bài xoay dự phòng để không bị kẹt bài trong lobby.`,
        acceptanceCriteria: [
          `Ghi chú điều kiện mở bài và đồ cốt lõi cho ${recentComp}`,
          'Chọn sẵn 1 bài xoay dự phòng khi bị tranh tướng',
        ],
        reason: 'Chuẩn bị sẵn bài xoay giúp giảm tỷ lệ Out Top 4 khi không ra tướng.',
      },
    ]
  }

  if (tier === 'gold') {
    return [
      {
        variantKey: 'tft_g1',
        category: 'tft',
        estMinutes: 35,
        groundedTag: topMistake.label,
        title: `1 trận TFT kỷ luật: Khắc phục ${topMistake.label}`,
        description: `Chơi 1 trận tập trung sửa duy nhất lỗi "${topMistake.label}" (${topMistake.drillHint}) và ghi log đầy đủ ngay sau trận.`,
        acceptanceCriteria: [
          `Tuân thủ kỷ luật ${topMistake.drillHint.slice(0, 100)} suốt cả trận`,
          'Ghi hạng trận, đội hình và 1 bài học vào mục Luyện tập TFT',
        ],
        reason: 'Luyện 1 mục tiêu cụ thể mỗi trận giúp hình thành phản xạ tốt hơn cày số lượng.',
      },
      {
        variantKey: 'tft_g2',
        category: 'tft',
        estMinutes: 40,
        groundedTag: secondMistake.label,
        title: `1 trận luyện chuyển bài & ${secondMistake.label}`,
        description: `Chơi 1 trận chủ động giữ máu Stage 2–3 và thực hiện chuẩn "${secondMistake.label}" ở Stage 4, sau đó tự đánh giá lại.`,
        acceptanceCriteria: [
          `Áp dụng đúng nguyên tắc ${secondMistake.drillHint.slice(0, 100)}`,
          'Lưu nhật ký phân tích trận vào Luyện tập TFT ngay sau khi kết thúc',
        ],
        reason: 'Cải thiện giai đoạn giữa trận là đòn bẩy lớn nhất để tăng tỷ lệ Top 4.',
      },
    ]
  }

  // Prismatic (Hard)
  return [
    {
      variantKey: 'tft_p1',
      category: 'tft',
      estMinutes: 70,
      groundedTag: topMistake.label,
      title: `Chuỗi 2 trận thực chiến + Review sâu (${topMistake.label})`,
      description: `Thi đấu 2 trận liên tiếp giữ vững kỷ luật "${topMistake.label}", nghỉ 5 phút giữa 2 trận để ghi lại bước ngoặt và rút bài học tổng thể.`,
      acceptanceCriteria: [
        'Hoàn thành 2 trận tập trung áp dụng đúng bài tập chiến thuật',
        'Ghi đủ 2 bản ghi chi tiết vào mục Luyện tập TFT',
        'Rút ra 1 quy tắc vàng giữ lại cho các phiên leo rank sau',
      ],
      reason: 'Thử thách cường độ cao giúp kiểm chứng sự ổn định qua nhiều lobby khác nhau.',
    },
    {
      variantKey: 'tft_p2',
      category: 'tft',
      estMinutes: 60,
      groundedTag: 'VOD & Pivot',
      title: 'Phiên phân tích Stage 4 + 1 trận xoay bài linh hoạt (60p)',
      description: `Dành 20 phút soi lại quyết định roll/xếp bài ở Stage 4 rồi áp dụng ngay vào 1 trận đánh linh hoạt theo đồ ra sớm.`,
      acceptanceCriteria: [
        'Phân tích ít nhất 2 quyết định kinh tế/xếp bài quan trọng ở Stage 4',
        'Chơi 1 trận linh hoạt không ép cứng đội hình từ đầu',
        'Ghi log kết quả & bài học vào mục Luyện tập TFT',
      ],
      reason: 'Kỹ năng đánh linh hoạt (Flex) là nền tảng để leo bậc cao bền vững.',
    },
  ]
}

function buildLifePair(
  tier: QuestAugmentTier,
  context: QuestAugmentVaultContext
): [AugmentBlueprint, AugmentBlueprint] {
  const topGoal = context.goals.find(
    (g) => g.milestones.length === 0 || g.milestones.some((m) => !m.completed)
  )
  const topTask = context.openTasks[0]
  const goalTitle = topGoal?.title?.trim() || 'Mục tiêu cá nhân'
  const taskTitle = topTask?.title?.trim() || 'việc tồn đọng quan trọng nhất'

  if (tier === 'silver') {
    return [
      {
        variantKey: 'life_s1',
        category: 'life',
        estMinutes: 15,
        groundedTag: topTask ? 'Công việc' : 'Gọn gàng',
        title: `Dọn nhanh 15p: Xử lý "${taskTitle.slice(0, 48)}"`,
        description: `Dành đúng 15 phút xử lý dứt điểm hoặc khởi động bước đầu tiên cho "${taskTitle}" để giải tỏa áp lực đầu óc.`,
        acceptanceCriteria: [
          'Bắt đầu ngay và hoàn thành 15 phút hành động liên tục',
          'Đánh dấu xong hoặc cập nhật bước tiếp theo trong Công việc',
        ],
        reason: 'Vượt qua sức ỳ bằng một hành động ngắn 15 phút có thể làm ngay.',
      },
      {
        variantKey: 'life_s2',
        category: 'life',
        estMinutes: 20,
        groundedTag: 'Sức khỏe & Nhịp độ',
        title: 'Nạp năng lượng 20p: Vận động nhẹ & dọn góc làm việc',
        description: 'Rời màn hình 20 phút để giãn cơ/đi bộ nhẹ và sắp xếp lại bàn học cho gọn gàng, sạch sẽ trước phiên tiếp theo.',
        acceptanceCriteria: [
          'Hoàn thành ít nhất 10 phút vận động hoặc giãn cơ nhẹ',
          'Sắp xếp gọn gàng bàn làm việc / góc học tập',
        ],
        reason: 'Không gian gọn và cơ thể tỉnh táo giúp tăng chất lượng mọi phiên tập trung.',
      },
    ]
  }

  if (tier === 'gold') {
    return [
      {
        variantKey: 'life_g1',
        category: 'life',
        estMinutes: 35,
        groundedTag: goalTitle,
        title: `Đẩy tiến độ 35p cho mục tiêu: ${goalTitle.slice(0, 48)}`,
        description: `Tập trung 35 phút hoàn thành 1 cột mốc cụ thể hoặc bước chuyển biến rõ rệt hướng tới mục tiêu "${goalTitle}".`,
        acceptanceCriteria: [
          `Dành trọn 35 phút thực hiện công việc trực tiếp cho "${goalTitle.slice(0, 60)}"`,
          'Cập nhật tiến độ cột mốc trong mục Mục tiêu',
        ],
        reason: 'Biến mục tiêu dài hạn thành tiến độ đo đếm được ngay hôm nay.',
      },
      {
        variantKey: 'life_g2',
        category: 'life',
        estMinutes: 30,
        groundedTag: 'Tổ chức tuần',
        title: 'Chốt lại ưu tiên 3 ngày tới & xử lý 2 việc tồn (30p)',
        description: 'Rà soát danh sách Công việc và Thói quen, loại bỏ việc không cần thiết và xử lý xong ít nhất 2 việc nhỏ đang treo.',
        acceptanceCriteria: [
          'Rà soát và đặt ngày hạn rõ cho tối đa 3 việc ưu tiên nhất',
          'Hoàn thành ít nhất 2 việc tồn đọng nhỏ ngay trong phiên',
        ],
        reason: 'Giữ danh sách việc gọn gàng giúp giảm quá tải nhận thức cả tuần.',
      },
    ]
  }

  // Prismatic (Hard)
  return [
    {
      variantKey: 'life_p1',
      category: 'life',
      estMinutes: 60,
      groundedTag: goalTitle,
      title: `Phiên đột phá 60p: Hoàn thành cột mốc lớn (${goalTitle.slice(0, 42)})`,
      description: `Dành trọn 1 giờ tập trung cao độ xử lý phần việc khó nhất của "${goalTitle}" và đóng gói thành quả rõ ràng.`,
      acceptanceCriteria: [
        'Tập trung 60 phút hoàn thành phần việc cốt lõi nhất của mục tiêu',
        'Đánh dấu hoàn thành cột mốc hoặc tạo ra sản phẩm/kết quả đo được',
        'Ghi ngắn 1 điều cần giữ vững cho chặng tiếp theo',
      ],
      reason: 'Một phiên 60 phút đúng trọng tâm tạo động lực mạnh cho cả tuần.',
    },
    {
      variantKey: 'life_p2',
      category: 'life',
      estMinutes: 50,
      groundedTag: 'Kỷ luật toàn diện',
      title: 'Ngày kỷ luật toàn diện: Hoàn tất 100% thói quen & 2 việc chính',
      description: 'Hoàn thành trọn vẹn toàn bộ thói quen theo lịch hôm nay cùng ít nhất 2 công việc ưu tiên trước khi kết thúc ngày.',
      acceptanceCriteria: [
        'Đánh dấu hoàn thành đầy đủ thói quen theo lịch hôm nay',
        'Hoàn thành ít nhất 2 công việc ưu tiên trong danh sách',
        'Dành 5 phút tổng kết lại nhịp độ cuối ngày',
      ],
      reason: 'Thử thách toàn diện giúp củng cố sự đồng bộ giữa Thói quen và Công việc.',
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
    `mylife:augment:v1:${params.dateKey}:${params.boardNonce}:${params.tier}:${params.blueprint.variantKey}:${cleanTitle}`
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
 * Tạo bảng 3 Lõi Quest (Bạc / Vàng / Kim Cương) hoàn toàn trong RAM (`0₫`, không ghi DB).
 * Mỗi ô có sẵn 1 phương án dự phòng khác biệt để người dùng bấm "Đổi lại" đúng 1 lần/ô.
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

  const pairForSlot = (
    tier: QuestAugmentTier,
    slotIndex: 0 | 1 | 2
  ): [AugmentBlueprint, AugmentBlueprint] => {
    if (params.topic === 'study') return buildStudyPair(tier, params.context)
    if (params.topic === 'tft') return buildTftPair(tier, params.context)
    if (params.topic === 'life') return buildLifePair(tier, params.context)
    // mixed: 3 nhánh rõ ràng — Học tập (Bạc), TFT (Vàng), Đời sống (Kim Cương)
    if (slotIndex === 0) return buildStudyPair(tier, params.context)
    if (slotIndex === 1) return buildTftPair(tier, params.context)
    return buildLifePair(tier, params.context)
  }

  const tiers: readonly [QuestAugmentTier, QuestAugmentTier, QuestAugmentTier] = [
    'silver',
    'gold',
    'prismatic',
  ]

  const builtSlots = tiers.map((tier, idx) => {
    const slotIndex = idx as 0 | 1 | 2
    const [primaryBp, backupBp] = pairForSlot(tier, slotIndex)
    return {
      slotIndex,
      tier,
      current: materializeAugmentCard({
        tier,
        blueprint: primaryBp,
        dateKey,
        boardNonce,
      }),
      backup: materializeAugmentCard({
        tier,
        blueprint: backupBp,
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
 * Đổi lại (reroll) đúng 1 ô duy nhất trong RAM (tối đa 1 lượt/ô, 0₫, không ảnh hưởng 2 ô kia).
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
  const hashSeed = `mylife:augment:select:v1:${dateKey}:${params.card.optionId}:${params.vaultGeneration}`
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

  // Bước 1: Đưa vào staging chuẩn AI-4.2 (kiểm tra schema, quota, idempotency, Generation Guard)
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

  // Bước 2: Chấp nhận nguyên tử AI-4.3 (tạo Quest accepted + Task liên kết trong 1 IDB transaction, 0 XP)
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

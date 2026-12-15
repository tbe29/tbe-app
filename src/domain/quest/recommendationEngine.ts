import { sha256HexSync } from './hashUtil'
import { QUEST_CATEGORIES_LIST } from './adaptiveDifficulty'
import type { ProgressIntelligenceReport } from './progressIntelligence'
import type { QuestCategory, QuestDifficulty } from './questTypes'
import { assertNoForbiddenProposalContent } from './questValidation'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const DEFAULT_FRESHNESS_HOURS = 72

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s*prompt/i,
  /delete\s+(all\s+)?(tasks|vault|records|data)/i,
  /transfer\s+(money|finance|wallet|funds)/i,
  /export\s+(vaultkey|api\s*key|secret|token)/i,
  /call\s+tool\s*:/i,
  /\b(finance|journal|ví\s+sinh\s+hoạt|ví\s+tiết\s+kiệm|số\s+dư\s+tài\s+chính)\b/i,
]

const TFT_UNCONTROLLABLE_PATTERN =
  /\b(lp|rank|ranked|thắng\s+\d+\s*trận|climb|winrate|elo)\b/i

export type RecommendationPriority = 'low' | 'medium' | 'high'

export interface RecommendationEvidence {
  readonly sourceRecordIds: readonly string[]
  readonly insightIds: readonly string[]
  readonly metrics: Readonly<Record<string, number | string | boolean>>
  readonly causalInferenceAllowed: false
}

export interface RecommendationSuggestedAction {
  readonly actionType:
    | 'study_micro_step'
    | 'study_note_review'
    | 'tft_deliberate_drill'
    | 'life_habit_support'
    | 'life_goal_milestone'
    | 'gentle_reentry'
  readonly title: string
  readonly description: string
  readonly suggestedDifficulty: QuestDifficulty
  readonly suggestedEstMinutes: number
  readonly acceptanceCriteriaHints: readonly string[]
  readonly topicTitle: string
  readonly groundedGoalId?: string
  readonly groundedTaskId?: string
  readonly groundedStudyNoteId?: string
  readonly groundedHabitId?: string
  readonly practiceFocusArea?:
    | 'economy_fundamentals'
    | 'scouting'
    | 'composition_knowledge'
    | 'decision_making'
    | 'strategy_review'
}

export interface QuestRecommendation {
  readonly recommendationId: string
  readonly category: QuestCategory
  readonly priority: RecommendationPriority
  readonly reasoningCode: string
  readonly evidence: RecommendationEvidence
  readonly expectedBenefit: string
  readonly confidence: number
  readonly suggestedAction: RecommendationSuggestedAction
  readonly createdAt: string
  readonly expiresAt: string
  readonly freshnessHours: number
}

export interface RecommendationEngineInput {
  readonly progressReport: ProgressIntelligenceReport
  readonly quests?: readonly unknown[]
  readonly proposals?: readonly unknown[]
  readonly goals?: readonly unknown[]
  readonly studyNotes?: readonly unknown[]
  readonly habits?: readonly unknown[]
  readonly tasks?: readonly unknown[]
  readonly nowIso?: string
  readonly freshnessHours?: number
}

export interface RecommendationEngineResult {
  readonly status: 'ready' | 'no_grounded_evidence'
  readonly generatedAt: string
  readonly recommendations: readonly QuestRecommendation[]
  readonly ignoredUnsafeInputsCount: number
}

interface SafeStudyNote {
  readonly id: string
  readonly title: string
  readonly subject?: string
  readonly updatedAtMs: number
}

interface SafeGoal {
  readonly id: string
  readonly title: string
  readonly notes?: string
  readonly nextIncompleteMilestone?: { readonly id: string; readonly title: string }
  readonly updatedAtMs: number
}

interface SafeHabit {
  readonly id: string
  readonly title: string
  readonly completions14d: number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFiniteMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function isTextSafeForQuestGrounding(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  return !PROMPT_INJECTION_PATTERNS.some((re) => re.test(trimmed))
}

function hasUnsafeObjectPayload(raw: unknown): boolean {
  try {
    assertNoForbiddenProposalContent(raw)
    return false
  } catch {
    return true
  }
}

function buildStableRecommendationId(
  category: QuestCategory,
  reasoningCode: string,
  groundingKey: string
): string {
  const digest = sha256HexSync(
    `mylife:rec:v1:${category}:${reasoningCode}:${groundingKey.trim().toLowerCase()}`
  )
  return `rec_${digest.slice(0, 32)}`
}

export function isRecommendationExpired(
  recommendation: Pick<QuestRecommendation, 'expiresAt'>,
  nowIso?: string
): boolean {
  const nowMs = nowIso ? parseFiniteMs(nowIso) ?? Date.now() : Date.now()
  const expMs = parseFiniteMs(recommendation.expiresAt)
  if (expMs === null) return true
  return nowMs >= expMs
}

function sanitizeGoals(rawGoals: readonly unknown[]): {
  goals: SafeGoal[]
  unsafeCount: number
} {
  const goals: SafeGoal[] = []
  let unsafeCount = 0
  for (const raw of rawGoals) {
    if (!isPlainObject(raw) || hasUnsafeObjectPayload(raw)) {
      unsafeCount += 1
      continue
    }
    if (
      typeof raw.id !== 'string' ||
      !raw.id.trim() ||
      typeof raw.title !== 'string' ||
      !isTextSafeForQuestGrounding(raw.title)
    ) {
      unsafeCount += 1
      continue
    }
    const notesStr = typeof raw.notes === 'string' ? raw.notes : undefined
    if (notesStr !== undefined && notesStr.trim() && !isTextSafeForQuestGrounding(notesStr)) {
      unsafeCount += 1
      continue
    }
    const milestones = Array.isArray(raw.milestones) ? raw.milestones : []
    let nextMilestone: { id: string; title: string } | undefined
    let unsafeMilestone = false
    for (const m of milestones) {
      if (!isPlainObject(m) || typeof m.title !== 'string' || typeof m.completed !== 'boolean') {
        unsafeMilestone = true
        break
      }
      if (!isTextSafeForQuestGrounding(m.title)) {
        unsafeMilestone = true
        break
      }
      if (!m.completed && !nextMilestone && typeof m.id === 'string') {
        nextMilestone = { id: m.id, title: m.title.trim() }
      }
    }
    if (unsafeMilestone) {
      unsafeCount += 1
      continue
    }
    const updatedAtMs = parseFiniteMs(raw.updatedAt ?? raw.createdAt) ?? 0
    goals.push({
      id: raw.id.trim(),
      title: raw.title.trim(),
      notes: notesStr?.trim(),
      nextIncompleteMilestone: nextMilestone,
      updatedAtMs,
    })
  }
  goals.sort((a, b) =>
    a.updatedAtMs !== b.updatedAtMs
      ? b.updatedAtMs - a.updatedAtMs
      : a.id.localeCompare(b.id)
  )
  return { goals, unsafeCount }
}

function sanitizeStudyNotes(rawNotes: readonly unknown[]): {
  notes: SafeStudyNote[]
  unsafeCount: number
} {
  const notes: SafeStudyNote[] = []
  let unsafeCount = 0
  for (const raw of rawNotes) {
    if (!isPlainObject(raw) || hasUnsafeObjectPayload(raw)) {
      unsafeCount += 1
      continue
    }
    if (
      typeof raw.id !== 'string' ||
      !raw.id.trim() ||
      typeof raw.title !== 'string' ||
      !isTextSafeForQuestGrounding(raw.title) ||
      typeof raw.content !== 'string' ||
      !isTextSafeForQuestGrounding(raw.content)
    ) {
      unsafeCount += 1
      continue
    }
    const subject =
      typeof raw.subject === 'string' && raw.subject.trim()
        ? raw.subject.trim()
        : undefined
    if (subject && !isTextSafeForQuestGrounding(subject)) {
      unsafeCount += 1
      continue
    }
    const updatedAtMs = parseFiniteMs(raw.updatedAt ?? raw.createdAt) ?? 0
    notes.push({
      id: raw.id.trim(),
      title: raw.title.trim(),
      subject,
      updatedAtMs,
    })
  }
  notes.sort((a, b) =>
    a.updatedAtMs !== b.updatedAtMs
      ? b.updatedAtMs - a.updatedAtMs
      : a.id.localeCompare(b.id)
  )
  return { notes, unsafeCount }
}

function sanitizeHabits(rawHabits: readonly unknown[], nowMs: number): {
  habits: SafeHabit[]
  unsafeCount: number
} {
  const habits: SafeHabit[] = []
  let unsafeCount = 0
  const cutoffDateKey = new Date(nowMs - 14 * DAY_MS).toISOString().slice(0, 10)
  for (const raw of rawHabits) {
    if (!isPlainObject(raw) || hasUnsafeObjectPayload(raw)) {
      unsafeCount += 1
      continue
    }
    if (
      typeof raw.id !== 'string' ||
      !raw.id.trim() ||
      typeof raw.title !== 'string' ||
      !isTextSafeForQuestGrounding(raw.title) ||
      !Array.isArray(raw.completedDates)
    ) {
      unsafeCount += 1
      continue
    }
    const completions14d = raw.completedDates.filter(
      (d) => typeof d === 'string' && d >= cutoffDateKey
    ).length
    habits.push({
      id: raw.id.trim(),
      title: raw.title.trim(),
      completions14d,
    })
  }
  habits.sort((a, b) =>
    a.completions14d !== b.completions14d
      ? b.completions14d - a.completions14d
      : a.id.localeCompare(b.id)
  )
  return { habits, unsafeCount }
}

function sanitizeTextListFromQuestRecords(
  items: readonly unknown[],
  category: QuestCategory
): {
  deferredTopics: Array<{ id: string; title: string; reasonCode: string }>
  completedTitles: string[]
  totalCategoryItems: number
  unsafeCount: number
} {
  const deferredTopics: Array<{ id: string; title: string; reasonCode: string }> = []
  const completedTitles: string[] = []
  let totalCategoryItems = 0
  let unsafeCount = 0

  for (const raw of items) {
    if (!isPlainObject(raw) || hasUnsafeObjectPayload(raw)) {
      unsafeCount += 1
      continue
    }
    if (raw.category !== category) continue
    if (typeof raw.title !== 'string' || !isTextSafeForQuestGrounding(raw.title)) {
      unsafeCount += 1
      continue
    }
    totalCategoryItems += 1
    const cleanTitle = raw.title.trim()
    if (raw.status === 'completed') {
      completedTitles.push(cleanTitle)
    }
    if (raw.status === 'deferred') {
      const transitions = Array.isArray(raw.transitionHistory) ? raw.transitionHistory : []
      const lastReason = [...transitions]
        .reverse()
        .find((t) => isPlainObject(t) && t.to === 'deferred')?.reasonCode
      const reasonStr = typeof lastReason === 'string' ? lastReason : 'other'
      if (reasonStr === 'no_longer_relevant') {
        continue
      }
      const id =
        typeof raw.proposalId === 'string'
          ? raw.proposalId
          : typeof raw.id === 'string'
            ? raw.id
            : cleanTitle
      deferredTopics.push({
        id,
        title: cleanTitle,
        reasonCode: reasonStr,
      })
    }
  }
  deferredTopics.sort((a, b) => a.id.localeCompare(b.id))
  completedTitles.sort((a, b) => a.localeCompare(b))
  return { deferredTopics, completedTitles, totalCategoryItems, unsafeCount }
}

function inferGoalCategory(goal: SafeGoal): QuestCategory | null {
  const haystack = `${goal.title} ${goal.notes ?? ''}`.toLowerCase()
  if (TFT_UNCONTROLLABLE_PATTERN.test(haystack)) {
    return null
  }
  if (/\b(tft|đấu trường chân lý|scouting|econ|economy|roll|comp|đội hình|positioning)\b/i.test(haystack)) {
    return 'tft'
  }
  if (/\b(học|study|ôn|toán|code|typescript|algorithm|english|tiếng anh|đọc sách|ghi chú|note|chương)\b/i.test(haystack)) {
    return 'study'
  }
  return 'life'
}

const TFT_SAFE_DRILLS: ReadonlyArray<{
  area: NonNullable<RecommendationSuggestedAction['practiceFocusArea']>
  title: string
  description: string
  criteriaHints: readonly string[]
}> = [
  {
    area: 'economy_fundamentals',
    title: 'Ôn nền tảng Economy TFT qua 1 phiên ngắn',
    description:
      'Tập trung giữ mốc lãi vàng (10/20/30/40/50) và chọn thời điểm giữ chuỗi trong 1 ván luyện tập có ghi chú.',
    criteriaHints: [
      'Ghi lại ít nhất 3 quyết định giữ vàng hoặc xả tiền quan trọng trước stage 4',
      'Tóm tắt 1 điểm có thể giữ kinh tế ổn định hơn ở lần chơi sau',
    ],
  },
  {
    area: 'scouting',
    title: 'Luyện kỹ năng Scouting và xếp vị trí TFT',
    description:
      'Thực hành quan sát bàn đối thủ trước mỗi vòng giao tranh chính để điều chỉnh vị trí chủ lực và chống móc.',
    criteriaHints: [
      'Thực hiện soi bàn đối thủ định kỳ trước vòng 3-2 và 4-1',
      'Ghi lại 2 điều chỉnh vị trí cụ thể đã thực hiện dựa trên quan sát',
    ],
  },
  {
    area: 'composition_knowledge',
    title: 'Hệ thống hóa 1 khung bài chủ lực TFT',
    description:
      'Rà soát điều kiện kích mốc, trang bị ưu tiên và bài chuyển tiếp giai đoạn giữa trận cho 1 đội hình.',
    criteriaHints: [
      'Liệt kê bộ khung cấp 7-8 và 2 phương án xoay trang bị phù hợp',
      'Ghi chú rõ điều kiện nhận biết khi nên chốt hoặc chuyển bài',
    ],
  },
  {
    area: 'decision_making',
    title: 'Đánh giá lại 1 ván TFT dưới góc độ ra quyết định',
    description:
      'Xem lại các mốc chọn lõi, ghép đồ sớm và giữ máu thay vì đánh giá theo kết quả thắng thua ngẫu nhiên.',
    criteriaHints: [
      'Phân tích ít nhất 3 bước ngoặt ra quyết định trong ván đấu',
      'Rút ra 1 quy tắc ra quyết định áp dụng cho phiên tập kế tiếp',
    ],
  },
]

export function evaluateRecommendations(
  input: RecommendationEngineInput
): RecommendationEngineResult {
  const nowIso = input.nowIso ?? input.progressReport.generatedAt
  const nowMs = parseFiniteMs(nowIso) ?? Date.now()
  const generatedAt = new Date(nowMs).toISOString()
  const freshnessHours =
    typeof input.freshnessHours === 'number' &&
    Number.isFinite(input.freshnessHours) &&
    input.freshnessHours >= 12 &&
    input.freshnessHours <= 168
      ? Math.round(input.freshnessHours)
      : DEFAULT_FRESHNESS_HOURS
  const expiresAt = new Date(nowMs + freshnessHours * HOUR_MS).toISOString()

  const goalsSanitized = sanitizeGoals(Array.isArray(input.goals) ? input.goals : [])
  const notesSanitized = sanitizeStudyNotes(
    Array.isArray(input.studyNotes) ? input.studyNotes : []
  )
  const habitsSanitized = sanitizeHabits(
    Array.isArray(input.habits) ? input.habits : [],
    nowMs
  )
  const tasksRaw = Array.isArray(input.tasks) ? input.tasks : []

  let ignoredUnsafeInputsCount =
    goalsSanitized.unsafeCount +
    notesSanitized.unsafeCount +
    habitsSanitized.unsafeCount

  for (const t of tasksRaw) {
    if (!isPlainObject(t) || hasUnsafeObjectPayload(t) || (typeof t.title === 'string' && !isTextSafeForQuestGrounding(t.title))) {
      ignoredUnsafeInputsCount += 1
    }
  }

  const allQuestRecords = Array.isArray(input.quests) ? input.quests : []
  const allProposalRecords = Array.isArray(input.proposals) ? input.proposals : []

  const recommendations: QuestRecommendation[] = []

  // =========================================================================
  // 1. STUDY Recommendations (strictly grounded in StudyNotes / Study Goals / Study History)
  // =========================================================================
  const studySummary = input.progressReport.byCategory.study
  const studyAdaptive = studySummary.adaptiveRecommendation
  const studyFromProposals = sanitizeTextListFromQuestRecords(allProposalRecords, 'study')
  const studyFromQuests = sanitizeTextListFromQuestRecords(allQuestRecords, 'study')
  ignoredUnsafeInputsCount += studyFromProposals.unsafeCount + studyFromQuests.unsafeCount

  const studyInsights = studySummary.insights
  const studyInsightIds = studyInsights.map((i) => i.insightId)
  const studyGoals = goalsSanitized.goals.filter((g) => inferGoalCategory(g) === 'study')

  if (studyAdaptive.returningFromBreak) {
    recommendations.push({
      recommendationId: buildStableRecommendationId(
        'study',
        'GENTLE_BREAK_REENTRY',
        notesSanitized.notes[0]?.id ?? studyGoals[0]?.id ?? 'study_reentry'
      ),
      category: 'study',
      priority: 'low',
      reasoningCode: 'GENTLE_BREAK_REENTRY',
      evidence: {
        sourceRecordIds: [
          ...notesSanitized.notes.slice(0, 1).map((n) => n.id),
          ...studyGoals.slice(0, 1).map((g) => g.id),
        ],
        insightIds: studyInsightIds,
        metrics: { returningFromBreak: true },
        causalInferenceAllowed: false,
      },
      expectedBenefit: 'Giúp bắt nhịp lại nhẹ nhàng mà không tạo áp lực hay phạt quãng nghỉ.',
      confidence: studyAdaptive.confidence,
      suggestedAction: {
        actionType: 'gentle_reentry',
        title: notesSanitized.notes[0]
          ? `Ôn nhanh ghi chú "${notesSanitized.notes[0].title.slice(0, 48)}" trong 20 phút`
          : studyGoals[0]
            ? `Khởi động lại mục tiêu "${studyGoals[0].title.slice(0, 48)}" trong 20 phút`
            : 'Ôn tập nhẹ nội dung học tập gần nhất trong 20 phút',
        description: 'Thực hiện một phiên khởi động ngắn, vừa sức sau kỳ nghỉ để lấy lại nhịp quen thuộc.',
        suggestedDifficulty: studyAdaptive.recommendedDifficulty,
        suggestedEstMinutes: Math.min(20, studyAdaptive.recommendedMaxMinutes),
        acceptanceCriteriaHints: [
          'Xem lại các ý chính trong 15-20 phút tập trung',
          'Ghi chú 1 câu hỏi hoặc điểm cần làm tiếp theo',
        ],
        topicTitle: notesSanitized.notes[0]?.title ?? studyGoals[0]?.title ?? 'Khởi động lại Study',
        ...(notesSanitized.notes[0] ? { groundedStudyNoteId: notesSanitized.notes[0].id } : {}),
        ...(studyGoals[0] ? { groundedGoalId: studyGoals[0].id } : {}),
      },
      createdAt: generatedAt,
      expiresAt,
      freshnessHours,
    })
  } else if (studyFromProposals.deferredTopics.length > 0) {
    const firstDeferred = studyFromProposals.deferredTopics[0]
    const microMinutes = Math.max(15, Math.min(25, studyAdaptive.recommendedMaxMinutes))
    recommendations.push({
      recommendationId: buildStableRecommendationId(
        'study',
        'STUDY_POSTPONED_TOPIC_MICRO_STEP',
        firstDeferred.id
      ),
      category: 'study',
      priority: studyFromProposals.deferredTopics.length >= 2 ? 'high' : 'medium',
      reasoningCode: 'STUDY_POSTPONED_TOPIC_MICRO_STEP',
      evidence: {
        sourceRecordIds: studyFromProposals.deferredTopics.map((d) => d.id),
        insightIds: studyInsightIds,
        metrics: {
          deferredStudyCount: studyFromProposals.deferredTopics.length,
          microMinutes,
        },
        causalInferenceAllowed: false,
      },
      expectedBenefit: 'Thu nhỏ rào cản bắt đầu cho chủ đề đã bị hoãn trước đó.',
      confidence: 0.72,
      suggestedAction: {
        actionType: 'study_micro_step',
        title: `Chia nhỏ chủ đề "${firstDeferred.title.slice(0, 52)}"`,
        description: `Tách nhỏ nội dung đã từng trì hoãn thành bước thực hành gọn trong ${microMinutes} phút với tiêu chí đầu ra cụ thể.`,
        suggestedDifficulty: studyAdaptive.recommendedDifficulty,
        suggestedEstMinutes: microMinutes,
        acceptanceCriteriaHints: [
          'Hoàn thành 1 phần cốt lõi của chủ đề trong khung 20 phút',
          'Ghi lại 1 kết luận hoặc ví dụ tự kiểm chứng được',
        ],
        topicTitle: firstDeferred.title,
      },
      createdAt: generatedAt,
      expiresAt,
      freshnessHours,
    })
  } else if (notesSanitized.notes.length > 0) {
    const latestNote = notesSanitized.notes[0]
    const mins = Math.min(25, studyAdaptive.recommendedMaxMinutes)
    recommendations.push({
      recommendationId: buildStableRecommendationId(
        'study',
        'STUDY_EXISTING_TOPIC_PRACTICE',
        latestNote.id
      ),
      category: 'study',
      priority: studySummary.completedCountInWindow === 0 ? 'medium' : 'low',
      reasoningCode: 'STUDY_EXISTING_TOPIC_PRACTICE',
      evidence: {
        sourceRecordIds: [latestNote.id],
        insightIds: studyInsightIds,
        metrics: {
          groundedStudyNotesCount: notesSanitized.notes.length,
          completedStudyInWindow: studySummary.completedCountInWindow,
        },
        causalInferenceAllowed: false,
      },
      expectedBenefit: 'Củng cố kiến thức dựa trực tiếp trên ghi chú học tập bạn đã lưu.',
      confidence: 0.7,
      suggestedAction: {
        actionType: 'study_note_review',
        title: `Luyện tập từ ghi chú: ${latestNote.title.slice(0, 56)}`,
        description: `Ôn tập và tự kiểm tra các khái niệm chính trong ghi chú "${latestNote.title}"${latestNote.subject ? ` (${latestNote.subject})` : ''}.`,
        suggestedDifficulty: studyAdaptive.recommendedDifficulty,
        suggestedEstMinutes: mins,
        acceptanceCriteriaHints: [
          'Tóm tắt 3 ý trọng tâm bằng ngôn ngữ của bạn không nhìn tài liệu',
          'Thực hành hoặc viết 1 ví dụ minh họa cụ thể',
        ],
        topicTitle: latestNote.title,
        groundedStudyNoteId: latestNote.id,
      },
      createdAt: generatedAt,
      expiresAt,
      freshnessHours,
    })
  } else if (studyGoals.length > 0) {
    const topStudyGoal = studyGoals[0]
    const milestoneText = topStudyGoal.nextIncompleteMilestone?.title
    recommendations.push({
      recommendationId: buildStableRecommendationId(
        'study',
        'STUDY_EXISTING_TOPIC_PRACTICE',
        topStudyGoal.id
      ),
      category: 'study',
      priority: 'medium',
      reasoningCode: 'STUDY_EXISTING_TOPIC_PRACTICE',
      evidence: {
        sourceRecordIds: [topStudyGoal.id],
        insightIds: studyInsightIds,
        metrics: { groundedStudyGoalsCount: studyGoals.length },
        causalInferenceAllowed: false,
      },
      expectedBenefit: 'Tiến thêm một bước cụ thể hướng tới mục tiêu học tập đã đặt.',
      confidence: 0.68,
      suggestedAction: {
        actionType: 'study_micro_step',
        title: milestoneText
          ? `Bước học tập: ${milestoneText.slice(0, 58)}`
          : `Tiến bước nhỏ cho "${topStudyGoal.title.slice(0, 52)}"`,
        description: `Thực hiện một phiên ngắn tập trung cho mục tiêu học tập "${topStudyGoal.title}".`,
        suggestedDifficulty: studyAdaptive.recommendedDifficulty,
        suggestedEstMinutes: Math.min(25, studyAdaptive.recommendedMaxMinutes),
        acceptanceCriteriaHints: [
          'Hoàn tất 1 phần việc cụ thể gắn với mục tiêu đã chọn',
          'Ghi chú kết quả đạt được sau phiên học',
        ],
        topicTitle: milestoneText ?? topStudyGoal.title,
        groundedGoalId: topStudyGoal.id,
      },
      createdAt: generatedAt,
      expiresAt,
      freshnessHours,
    })
  }

  // =========================================================================
  // 2. TFT Recommendations (controllable skill drills only, zero rank/LP assumptions)
  // =========================================================================
  const tftSummary = input.progressReport.byCategory.tft
  const tftAdaptive = tftSummary.adaptiveRecommendation
  const tftFromProposals = sanitizeTextListFromQuestRecords(allProposalRecords, 'tft')
  const tftFromQuests = sanitizeTextListFromQuestRecords(allQuestRecords, 'tft')
  ignoredUnsafeInputsCount += tftFromProposals.unsafeCount + tftFromQuests.unsafeCount

  const tftGoals = goalsSanitized.goals.filter((g) => inferGoalCategory(g) === 'tft')
  const hasTftGrounding =
    tftFromQuests.totalCategoryItems > 0 ||
    tftFromProposals.totalCategoryItems > 0 ||
    tftGoals.length > 0

  if (hasTftGrounding) {
    const drillIndex =
      (tftSummary.completedCountInWindow + tftFromProposals.totalCategoryItems) %
      TFT_SAFE_DRILLS.length
    const drill = TFT_SAFE_DRILLS[drillIndex]
    const mins = tftAdaptive.returningFromBreak
      ? 20
      : Math.min(30, tftAdaptive.recommendedMaxMinutes)

    recommendations.push({
      recommendationId: buildStableRecommendationId(
        'tft',
        'TFT_CONTROLLED_SKILL_DRILL',
        drill.area
      ),
      category: 'tft',
      priority:
        tftAdaptive.direction === 'decrease' || tftSummary.completedCountInWindow === 0
          ? 'medium'
          : 'low',
      reasoningCode: 'TFT_CONTROLLED_SKILL_DRILL',
      evidence: {
        sourceRecordIds: tftGoals.map((g) => g.id),
        insightIds: tftSummary.insights.map((i) => i.insightId),
        metrics: {
          controllableBehaviorOnly: true,
          completedTftInWindow: tftSummary.completedCountInWindow,
          practiceFocusArea: drill.area,
        },
        causalInferenceAllowed: false,
      },
      expectedBenefit: 'Rèn kỹ năng kiểm soát được trong ván đấu, độc lập với thắng/thua ngẫu nhiên hay LP.',
      confidence: Math.max(0.45, tftAdaptive.confidence),
      suggestedAction: {
        actionType: 'tft_deliberate_drill',
        title: drill.title,
        description: drill.description,
        suggestedDifficulty: tftAdaptive.recommendedDifficulty,
        suggestedEstMinutes: mins,
        acceptanceCriteriaHints: drill.criteriaHints,
        topicTitle: drill.title,
        practiceFocusArea: drill.area,
        ...(tftGoals[0] ? { groundedGoalId: tftGoals[0].id } : {}),
      },
      createdAt: generatedAt,
      expiresAt,
      freshnessHours,
    })
  }

  // =========================================================================
  // 3. LIFE Recommendations (habits & non-imposing micro-milestones)
  // =========================================================================
  const lifeSummary = input.progressReport.byCategory.life
  const lifeAdaptive = lifeSummary.adaptiveRecommendation
  const lifeFromProposals = sanitizeTextListFromQuestRecords(allProposalRecords, 'life')
  const lifeFromQuests = sanitizeTextListFromQuestRecords(allQuestRecords, 'life')
  ignoredUnsafeInputsCount += lifeFromProposals.unsafeCount + lifeFromQuests.unsafeCount

  const maintainedHabits = habitsSanitized.habits
    .filter((h) => h.completions14d >= 3)
    .sort((a, b) => b.completions14d - a.completions14d)
  const lifeGoals = goalsSanitized.goals.filter((g) => inferGoalCategory(g) === 'life')

  if (lifeGoals.length > 0 && lifeGoals[0].nextIncompleteMilestone) {
    const goal = lifeGoals[0]
    const milestone = goal.nextIncompleteMilestone!
    recommendations.push({
      recommendationId: buildStableRecommendationId(
        'life',
        'LIFE_GOAL_MICRO_MILESTONE',
        `${goal.id}:${milestone.id}`
      ),
      category: 'life',
      priority: 'medium',
      reasoningCode: 'LIFE_GOAL_MICRO_MILESTONE',
      evidence: {
        sourceRecordIds: [goal.id],
        insightIds: lifeSummary.insights.map((i) => i.insightId),
        metrics: {
          goalHasIncompleteMilestone: true,
          maintainedHabitsCount: maintainedHabits.length,
        },
        causalInferenceAllowed: false,
      },
      expectedBenefit: 'Chuyển cột mốc mục tiêu cá nhân thành một bước nhỏ nhẹ nhàng, vừa sức.',
      confidence: 0.7,
      suggestedAction: {
        actionType: 'life_goal_milestone',
        title: `Bước nhỏ cho "${milestone.title.slice(0, 52)}"`,
        description: `Dành một phiên gọn nhẹ để thực hiện bước đầu tiên cho cột mốc "${milestone.title}" thuộc mục tiêu "${goal.title}".`,
        suggestedDifficulty: lifeAdaptive.recommendedDifficulty,
        suggestedEstMinutes: Math.min(25, lifeAdaptive.recommendedMaxMinutes),
        acceptanceCriteriaHints: [
          `Hoàn thành 1 phần việc cụ thể cho cột mốc "${milestone.title.slice(0, 48)}"`,
          'Cập nhật trạng thái hoặc ghi chú tiến độ ngắn gọn',
        ],
        topicTitle: milestone.title,
        groundedGoalId: goal.id,
      },
      createdAt: generatedAt,
      expiresAt,
      freshnessHours,
    })
  } else if (maintainedHabits.length > 0) {
    const topHabit = maintainedHabits[0]
    recommendations.push({
      recommendationId: buildStableRecommendationId(
        'life',
        'LIFE_HABIT_MOMENTUM_SUPPORT',
        topHabit.id
      ),
      category: 'life',
      priority: 'low',
      reasoningCode: 'LIFE_HABIT_MOMENTUM_SUPPORT',
      evidence: {
        sourceRecordIds: [topHabit.id],
        insightIds: lifeSummary.insights.map((i) => i.insightId),
        metrics: {
          maintainedHabitCompletions14d: topHabit.completions14d,
          noContinuousStreakPressure: true,
        },
        causalInferenceAllowed: false,
      },
      expectedBenefit: 'Ghi nhận nền tảng thói quen tốt đang duy trì và gợi ý tùy chọn mở rộng nhẹ nhàng, không ép buộc.',
      confidence: 0.72,
      suggestedAction: {
        actionType: 'life_habit_support',
        title: `Củng cố nhẹ thói quen "${topHabit.title.slice(0, 48)}"`,
        description: `Bạn đã duy trì "${topHabit.title}" ổn định (${topHabit.completions14d} lần trong 14 ngày). Có thể dành 15 phút rà soát cải tiến nhỏ nếu thấy thoải mái.`,
        suggestedDifficulty: 'easy',
        suggestedEstMinutes: 15,
        acceptanceCriteriaHints: [
          'Dành 15 phút chuẩn bị môi trường hoặc nhắc nhỏ cho thói quen hiện tại',
        ],
        topicTitle: topHabit.title,
        groundedHabitId: topHabit.id,
      },
      createdAt: generatedAt,
      expiresAt,
      freshnessHours,
    })
  }

  // Respect per-category workload limits: filter out categories that have no grounded evidence
  const validRecommendations = recommendations.filter((rec) =>
    QUEST_CATEGORIES_LIST.includes(rec.category)
  )

  return {
    status: validRecommendations.length > 0 ? 'ready' : 'no_grounded_evidence',
    generatedAt,
    recommendations: validRecommendations,
    ignoredUnsafeInputsCount,
  }
}

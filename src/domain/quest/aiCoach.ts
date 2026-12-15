import type { ProgressIntelligenceReport } from './progressIntelligence'
import type { QuestPlannerResult } from './questPlanner'
import type {
  QuestCategory,
  QuestDifficulty,
  RPGProfile,
} from './questTypes'
import type {
  QuestRecommendation,
  RecommendationEngineResult,
} from './recommendationEngine'
import { SKILL_DOMAIN_DEFINITIONS } from './skillProgression'

export interface AiCoachStrengthItem {
  readonly category: QuestCategory
  readonly skillName: string
  readonly completedInWindow: number
  readonly verifiedXpInWindow: number
  readonly completionRatePercent: number | null
  readonly summary: string
}

export interface AiCoachNeglectedAreaItem {
  readonly category: QuestCategory
  readonly skillName: string
  readonly completedInWindow: number
  readonly returningFromBreak: boolean
  readonly summary: string
}

export interface AiCoachNextStepItem {
  readonly recommendationId: string
  readonly category: QuestCategory
  readonly targetSkillName: string
  readonly title: string
  readonly whyRecommended: string
  readonly difficulty: QuestDifficulty
  readonly estMinutes: number
  readonly expectedEffortSummary: string
  readonly confidencePercent: number
  readonly progressionContext: string
  readonly groundedRecordCount: number
}

export interface AiCoachBrief {
  readonly generatedAt: string
  readonly hasObservedHistory: boolean
  readonly headline: string
  readonly contextualSummary: string
  readonly strengths: readonly AiCoachStrengthItem[]
  readonly neglectedAreas: readonly AiCoachNeglectedAreaItem[]
  readonly nextSteps: readonly AiCoachNextStepItem[]
  readonly calendarAvailabilityNote: string
  readonly adaptiveSummaryByCategory: Readonly<
    Record<
      QuestCategory,
      {
        readonly skillName: string
        readonly currentDifficulty: QuestDifficulty
        readonly recommendedDifficulty: QuestDifficulty
        readonly returningFromBreak: boolean
        readonly recommendedMaxMinutes: number
        readonly evidenceSampleSize: number
        readonly explanation: string
      }
    >
  >
  readonly aiBoundaryNote: string
  readonly authoritativeControl: 'deterministic_engine_only'
}

const DIFFICULTY_TEXT: Readonly<Record<QuestDifficulty, string>> = {
  easy: 'Dễ',
  normal: 'Vừa',
  hard: 'Khó',
  epic: 'Sử thi',
}

function buildWhyRecommendedSummary(rec: QuestRecommendation): string {
  const parts: string[] = [rec.expectedBenefit]
  if (rec.evidence.sourceRecordIds.length > 0) {
    parts.push(`Dựa trên ${rec.evidence.sourceRecordIds.length} bản ghi học tập/mục tiêu thực tế.`)
  }
  return parts.join(' ')
}

/**
 * Synthesizes an honest, evidence-grounded AI Coach brief purely from verified
 * Progress Intelligence, Recommendation Engine, Planner diagnostics, and RPG Profile.
 * Never fabricates free calendar windows, unobserved wins, XP awards, or Finance/Journal facts.
 */
export function evaluateAiCoachSummary(params: {
  progressReport: ProgressIntelligenceReport
  recommendationsResult: RecommendationEngineResult
  plannerResult: QuestPlannerResult
  rpgProfile?: RPGProfile | null
}): AiCoachBrief {
  const { progressReport, recommendationsResult, plannerResult, rpgProfile } = params
  const categories: readonly QuestCategory[] = ['study', 'tft', 'life']

  const totalCompletedInWindow = categories.reduce(
    (sum, cat) => sum + progressReport.byCategory[cat].completedCountInWindow,
    0
  )
  const totalVerifiedXpInWindow = categories.reduce(
    (sum, cat) => sum + progressReport.byCategory[cat].verifiedXpInWindow,
    0
  )
  const hasObservedHistory = totalCompletedInWindow > 0

  const strengths: AiCoachStrengthItem[] = []
  const neglectedAreas: AiCoachNeglectedAreaItem[] = []

  for (const cat of categories) {
    const catSummary = progressReport.byCategory[cat]
    const skillDef = SKILL_DOMAIN_DEFINITIONS[cat]
    const adaptive = catSummary.adaptiveRecommendation
    const ratePercent =
      catSummary.completionRateInWindow !== null
        ? Math.round(catSummary.completionRateInWindow * 100)
        : null

    if (catSummary.completedCountInWindow >= 1) {
      strengths.push({
        category: cat,
        skillName: skillDef.displayName,
        completedInWindow: catSummary.completedCountInWindow,
        verifiedXpInWindow: catSummary.verifiedXpInWindow,
        completionRatePercent: ratePercent,
        summary: `${catSummary.completedCountInWindow} Quest xác minh (${catSummary.verifiedXpInWindow} XP) trong ${progressReport.timeWindow.windowDays} ngày qua${
          ratePercent !== null ? `, tỷ lệ hoàn thành ${ratePercent}%` : ''
        }.`,
      })
    }

    if (catSummary.completedCountInWindow === 0 || adaptive.returningFromBreak) {
      neglectedAreas.push({
        category: cat,
        skillName: skillDef.displayName,
        completedInWindow: catSummary.completedCountInWindow,
        returningFromBreak: adaptive.returningFromBreak,
        summary: adaptive.returningFromBreak
          ? `Đang quay lại sau quãng nghỉ — ưu tiên nhịp vừa sức ${adaptive.reEntrySessionsSuggested > 0 ? `(${adaptive.reEntrySessionsSuggested} phiên khởi động nhẹ)` : 'từng bước nhỏ'}.`
          : `Chưa ghi nhận Quest hoàn thành trong ${progressReport.timeWindow.windowDays} ngày qua (không trừ XP; có thể chọn 1 phiên ngắn nếu phù hợp).`,
      })
    }
  }

  const calDiag = plannerResult.diagnostics
  let calendarAvailabilityNote: string
  if (calDiag.availabilityClassification === 'available' && calDiag.verifiedCalendarFreeMinutes !== null) {
    calendarAvailabilityNote = `Lịch trống xác thực trong phiên: ${calDiag.verifiedCalendarFreeMinutes} phút.`
  } else if (calDiag.availabilityClassification === 'unavailable') {
    calendarAvailabilityNote =
      'Lịch hiện không có khoảng trống đủ dài (>= 10 phút); tạm giữ đề xuất ở mức nhẹ hoặc chờ khi có thời gian.'
  } else {
    calendarAvailabilityNote =
      'Chưa có dữ liệu lịch rảnh xác thực (chế độ không giả định giờ trống); thời lượng đề xuất chỉ phản ánh phạm vi nỗ lực ước tính.'
  }

  const nextSteps: AiCoachNextStepItem[] = recommendationsResult.recommendations
    .slice(0, 3)
    .map((rec) => {
      const skillDef = SKILL_DOMAIN_DEFINITIONS[rec.category]
      const catSummary = progressReport.byCategory[rec.category]
      const skillLv = rpgProfile?.skills[rec.category]?.level
      const adaptive = catSummary.adaptiveRecommendation
      const progressionContext = `${skillDef.displayName}${
        skillLv !== undefined ? ` · hiện Lv.${skillLv}` : ''
      } · ${catSummary.completedCountInWindow} hoàn thành gần đây (${adaptive.explanation})`

      return {
        recommendationId: rec.recommendationId,
        category: rec.category,
        targetSkillName: skillDef.displayName,
        title: rec.suggestedAction.title,
        whyRecommended: buildWhyRecommendedSummary(rec),
        difficulty: rec.suggestedAction.suggestedDifficulty,
        estMinutes: rec.suggestedAction.suggestedEstMinutes,
        expectedEffortSummary: `Độ khó ${DIFFICULTY_TEXT[rec.suggestedAction.suggestedDifficulty]} · Ước tính ${rec.suggestedAction.suggestedEstMinutes} phút`,
        confidencePercent: Math.round(rec.confidence * 100),
        progressionContext,
        groundedRecordCount: rec.evidence.sourceRecordIds.length,
      }
    })

  const headline = hasObservedHistory
    ? `Tổng quan ${progressReport.timeWindow.windowDays} ngày: ${totalCompletedInWindow} Quest hoàn thành · ${totalVerifiedXpInWindow} XP xác minh`
    : 'Chưa có lịch sử hoàn thành Quest trong cửa sổ theo dõi'

  const contextualSummary = hasObservedHistory
    ? `Đã ghi nhận ${strengths.length} lĩnh vực có hoạt động xác minh và ${nextSteps.length} bước gợi ý tiếp theo dựa trên dữ liệu thực tế.`
    : recommendationsResult.recommendations.length > 0
      ? `Chưa có Quest hoàn thành trước đó, nhưng đã tìm thấy ${recommendationsResult.recommendations.length} gợi ý xuất phát từ Ghi chú/Mục tiêu/Thói quen hiện có.`
      : 'Chưa đủ dữ liệu Ghi chú học tập, Mục tiêu hoặc Thói quen để AI Coach đề xuất Quest cụ thể.'

  const adaptiveSummaryByCategory = {
    study: {
      skillName: SKILL_DOMAIN_DEFINITIONS.study.displayName,
      currentDifficulty: progressReport.byCategory.study.adaptiveRecommendation.currentDifficulty,
      recommendedDifficulty:
        progressReport.byCategory.study.adaptiveRecommendation.recommendedDifficulty,
      returningFromBreak:
        progressReport.byCategory.study.adaptiveRecommendation.returningFromBreak,
      recommendedMaxMinutes:
        progressReport.byCategory.study.adaptiveRecommendation.recommendedMaxMinutes,
      evidenceSampleSize:
        progressReport.byCategory.study.adaptiveRecommendation.evidenceSampleSize,
      explanation: progressReport.byCategory.study.adaptiveRecommendation.explanation,
    },
    tft: {
      skillName: SKILL_DOMAIN_DEFINITIONS.tft.displayName,
      currentDifficulty: progressReport.byCategory.tft.adaptiveRecommendation.currentDifficulty,
      recommendedDifficulty:
        progressReport.byCategory.tft.adaptiveRecommendation.recommendedDifficulty,
      returningFromBreak:
        progressReport.byCategory.tft.adaptiveRecommendation.returningFromBreak,
      recommendedMaxMinutes:
        progressReport.byCategory.tft.adaptiveRecommendation.recommendedMaxMinutes,
      evidenceSampleSize:
        progressReport.byCategory.tft.adaptiveRecommendation.evidenceSampleSize,
      explanation: progressReport.byCategory.tft.adaptiveRecommendation.explanation,
    },
    life: {
      skillName: SKILL_DOMAIN_DEFINITIONS.life.displayName,
      currentDifficulty: progressReport.byCategory.life.adaptiveRecommendation.currentDifficulty,
      recommendedDifficulty:
        progressReport.byCategory.life.adaptiveRecommendation.recommendedDifficulty,
      returningFromBreak:
        progressReport.byCategory.life.adaptiveRecommendation.returningFromBreak,
      recommendedMaxMinutes:
        progressReport.byCategory.life.adaptiveRecommendation.recommendedMaxMinutes,
      evidenceSampleSize:
        progressReport.byCategory.life.adaptiveRecommendation.evidenceSampleSize,
      explanation: progressReport.byCategory.life.adaptiveRecommendation.explanation,
    },
  } as const

  return {
    generatedAt: progressReport.generatedAt,
    hasObservedHistory,
    headline,
    contextualSummary,
    strengths,
    neglectedAreas,
    nextSteps,
    calendarAvailabilityNote,
    adaptiveSummaryByCategory,
    aiBoundaryNote:
      'AI Coach chỉ giải thích và lập đề xuất ở trạng thái chờ duyệt; hệ thống tính điểm chuẩn giữ toàn quyền tính XP, Cấp độ, Thành tích và Phần thưởng.',
    authoritativeControl: 'deterministic_engine_only',
  }
}

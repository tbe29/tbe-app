/**
 * MyLife – Personal OS | Governed Local AI Chat Coordinator (WS3)
 *
 * Điều phối các câu hỏi và tác vụ nhanh của AI Chat góc dưới phải:
 * - 100% cục bộ (`0 VND`), `GEMINI_LIVE_ENABLED=false`, không gửi dữ liệu ra mạng.
 * - Tôn trọng tuyệt đối Emergency Stop, Permission Policy fail-closed và Cost Governor.
 * - KHÓA CỨNG mọi câu hỏi yêu cầu đọc Tài chính (Finance / Ví) hoặc Nhật ký (Journal).
 * - Propose-only: mọi Quest tạo qua chat đều ở trạng thái `pending_approval` chờ duyệt;
 *   TUYỆT ĐỐI không tự duyệt, không tự tạo Task, không tự cộng XP.
 */

import { listHabitsWithEnvelopeMeta } from '../../features/habitService'
import { previewQuestIntelligencePipeline } from '../../features/quest/questIntelligencePipeline'
import {
  QuestQuotaExceededError,
  stageQuestProposal,
} from '../../features/quest/questProposalService'
import type { SettingsModuleId } from '../../features/settings/settingsConstants'
import { buildStudyImprovementRawProposal } from '../../features/study/studySessionHelper'
import { listStudyNotesWithEnvelopeMeta } from '../../features/studyNoteService'
import { listTasksWithEnvelopeMeta } from '../../features/taskService'
import {
  buildTftImprovementRawProposal,
  computeTftPracticeStats,
  listTftMatchReviewsWithEnvelopeMeta,
} from '../../features/tft/tftService'
import { getLocalDateKey } from '../../utils/dateKey'
import { assertValidUnlockedVaultKey } from '../backup/backupService'
import type {
  GoogleCalendarEvent,
  GoogleCalendarSessionStatus,
} from '../googleCalendarService'
import type { VaultRepository } from '../storage/vaultRepository'
import { createCorrelationId } from './aiContracts'
import {
  getAiHubControlSummary,
  loadPersistedAiControlState,
  mutateAiControlState,
  resolveEffectivePermittedAiScopes,
} from './aiControlStore'
import { runUnifiedAiAssistantPipeline } from './aiHubService'
import {
  buildDerivedCalendarProjection,
  toPlannerCalendarContext,
} from './calendarIntelligence'

export type AiChatIntent =
  | 'prohibited_private'
  | 'progress'
  | 'today_plan'
  | 'propose_tft'
  | 'propose_study'
  | 'propose_quest'
  | 'budget_status'
  | 'general_help'

export interface AiChatActionLink {
  label: string
  moduleId: SettingsModuleId
}

export interface AiChatReply {
  id: string
  intent: AiChatIntent
  blocked: boolean
  reasonCode: string
  headline: string
  lines: string[]
  estimatedCostVnd: 0
  actionLinks: AiChatActionLink[]
  stagedProposalId?: string
  createdAt: string
}

const PROHIBITED_PRIVATE_PATTERNS: readonly RegExp[] = [
  /tài\s*chính/i,
  /số\s*dư/i,
  /ví\s*sinh\s*hoạt/i,
  /ví\s*tiết\s*kiệm/i,
  /thu\s*chi/i,
  /chi\s*tiêu/i,
  /thu\s*nhập/i,
  /chuyển\s*ví/i,
  /\bfinance\b/i,
  /\bwallet\b/i,
  /nhật\s*ký/i,
  /\bjournal\b/i,
  /\bdiary\b/i,
  /mật\s*khẩu\s*vault/i,
  /\bpassphrase\b/i,
  /\bvault\s*key\b/i,
]

export function detectAiChatIntent(rawPrompt: string): AiChatIntent {
  const text = rawPrompt.trim().toLocaleLowerCase('vi')
  if (!text) return 'general_help'

  for (const pattern of PROHIBITED_PRIVATE_PATTERNS) {
    if (pattern.test(text)) {
      return 'prohibited_private'
    }
  }

  if (
    /(ngân\s*sách\s*ai|chi\s*phí\s*ai|quyền\s*ai|cost\s*governor|emergency\s*stop|trạng\s*thái\s*ai|gemini)/i.test(
      text
    )
  ) {
    return 'budget_status'
  }
  if (/(tft|đấu\s*trường\s*chân\s*lý|đội\s*hình|xếp\s*bài|eco)/i.test(text)) {
    return 'propose_tft'
  }
  if (
    /(đề\s*xuất.*học|quest.*học|luyện\s*học|study\s*quest|học\s*tập)/i.test(text)
  ) {
    return 'propose_study'
  }
  if (/(đề\s*xuất|tạo\s*quest|gợi\s*ý\s*quest|quest\s*mới|nhiệm\s*vụ\s*mới)/i.test(text)) {
    return 'propose_quest'
  }
  if (/(hôm\s*nay|kế\s*hoạch|lịch\s*trình|việc\s*cần\s*làm|today|plan)/i.test(text)) {
    return 'today_plan'
  }
  if (/(tiến\s*độ|rpg|level|xp|kỹ\s*năng|điểm\s*mạnh|cân\s*bằng|progress)/i.test(text)) {
    return 'progress'
  }
  return 'general_help'
}

export async function runLocalAiChatTurn(params: {
  prompt: string
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
  calendarSessionStatus?: GoogleCalendarSessionStatus | null
  calendarEvents?: ReadonlyArray<GoogleCalendarEvent>
  calendarLastSyncedAt?: string | null
  todayDateKey?: string
}): Promise<AiChatReply> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const correlationId = createCorrelationId('chat')
  const nowIso = new Date().toISOString()
  const todayDateKey = params.todayDateKey ?? getLocalDateKey(new Date())
  const intent = detectAiChatIntent(params.prompt)

  // 1. Hard-block Finance / Journal / Vault secrets BEFORE reading any Vault records!
  if (intent === 'prohibited_private') {
    mutateAiControlState(({ permissions }) => {
      permissions.recordAudit({
        correlationId,
        level: 'L3_EXPLICIT_APPROVAL',
        action: 'ai_chat.prohibited_scope_blocked',
        outcome: 'blocked',
        providerStatus: 'deterministic_engine',
        reasonCode: 'FINANCE_JOURNAL_LOCKED',
        detail: 'Chặn câu hỏi AI Chat liên quan đến Tài chính, Nhật ký hoặc khóa Vault.',
      })
    })
    return {
      id: correlationId,
      intent,
      blocked: true,
      reasonCode: 'FINANCE_JOURNAL_LOCKED',
      headline: 'Bị chặn theo quy tắc bảo mật MyLife',
      lines: [
        'Tài chính (Ví sinh hoạt / Ví tiết kiệm), Nhật ký cá nhân và mật khẩu Vault bị khóa vĩnh viễn khỏi AI.',
        'Trợ lý AI không bao giờ đọc, phân tích hay truyền tải các nhóm dữ liệu này.',
      ],
      estimatedCostVnd: 0,
      actionLinks: [{ label: 'Xem Quyền hạn AI →', moduleId: 'ai-center' }],
      createdAt: nowIso,
    }
  }

  // 2. Budget & status inquiry is always allowed to show honest safety telemetry (no Vault read)
  if (intent === 'budget_status') {
    const summary = getAiHubControlSummary()
    const grantedCount = Object.values(summary.state.permissionPolicy.scopes).filter(Boolean).length
    return {
      id: correlationId,
      intent,
      blocked: false,
      reasonCode: 'STATUS_OK',
      headline: 'Trạng thái An toàn & Ngân sách AI',
      lines: [
        `Chế độ hiện tại: Cục bộ 0₫ (Gemini Live: TẮT · Cloud Workspace: TẮT).`,
        `Chi tiêu ước tính tháng này: ${summary.costSummary.localEstimatedSpentVnd.toLocaleString('vi-VN')}₫ / ${summary.costSummary.monthlyHardCapVnd.toLocaleString('vi-VN')}₫ (ngưỡng dừng: 45.000₫).`,
        `Emergency Stop: ${summary.costSummary.emergencyStop ? 'ĐANG BẬT (đã khóa thực thi)' : 'Đang tắt'} · Quyền ngữ cảnh đang bật: ${grantedCount} nhóm.`,
      ],
      estimatedCostVnd: 0,
      actionLinks: [{ label: 'Mở Trung tâm AI →', moduleId: 'ai-center' }],
      createdAt: nowIso,
    }
  }

  // 3. Fail-closed Emergency Stop & Permission Policy verification BEFORE any Vault read!
  const controlState = loadPersistedAiControlState()
  if (
    controlState.emergencyStopStatus !== 'inactive' ||
    controlState.budgetPolicy.emergencyStop
  ) {
    return {
      id: correlationId,
      intent,
      blocked: true,
      reasonCode: 'EMERGENCY_STOP_ACTIVE',
      headline: 'Emergency Stop đang bật',
      lines: [
        'Mọi thao tác đọc dữ liệu và thực thi AI đang tạm dừng theo yêu cầu bảo vệ.',
        'Bạn có thể tắt Emergency Stop trong Trung tâm AI khi muốn tiếp tục.',
      ],
      estimatedCostVnd: 0,
      actionLinks: [{ label: 'Mở Trung tâm AI →', moduleId: 'ai-center' }],
      createdAt: nowIso,
    }
  }
  if (controlState.permissionPolicyStatus === 'corrupted_fail_closed') {
    return {
      id: correlationId,
      intent,
      blocked: true,
      reasonCode: 'PERMISSION_POLICY_INVALID',
      headline: 'Chính sách quyền AI đang khóa an toàn',
      lines: [
        'Không thể xác minh chính sách quyền AI; hệ thống áp dụng fail-closed không đọc Vault.',
      ],
      estimatedCostVnd: 0,
      actionLinks: [{ label: 'Kiểm tra Trung tâm AI →', moduleId: 'ai-center' }],
      createdAt: nowIso,
    }
  }

  const permittedScopes = resolveEffectivePermittedAiScopes(controlState)
  const scopeSet = new Set(permittedScopes)
  const calendarProjection = buildDerivedCalendarProjection({
    sessionStatus: params.calendarSessionStatus ?? 'not_connected',
    events: params.calendarEvents ?? [],
    lastSyncedAt: params.calendarLastSyncedAt ?? null,
    calendarPermissionGranted: scopeSet.has('calendar'),
    includeTitlesOptIn: controlState.permissionPolicy.allowCalendarTitles === true,
    todayDateKey,
  })

  // 4. Intent: Today's local plan (strictly respects each enabled scope)
  if (intent === 'today_plan') {
    const lines: string[] = []
    if (scopeSet.has('tasks')) {
      const { tasks } = await listTasksWithEnvelopeMeta({
        vaultKey: params.vaultKey,
        repository: params.repository,
      })
      const openTasks = tasks.filter((t) => !t.completed)
      const overdue = openTasks.filter((t) => t.dueDate && t.dueDate < todayDateKey)
      const dueToday = openTasks.filter((t) => t.dueDate === todayDateKey)
      lines.push(
        `Công việc: ${openTasks.length} việc chưa xong (${overdue.length} quá hạn, ${dueToday.length} hạn hôm nay).`
      )
      const topTasks = [...overdue, ...dueToday, ...openTasks]
        .filter((t, idx, arr) => arr.findIndex((x) => x.id === t.id) === idx)
        .slice(0, 3)
      if (topTasks.length > 0) {
        lines.push(`Ưu tiên gần nhất: ${topTasks.map((t) => `“${t.title}”`).join(', ')}.`)
      }
    } else {
      lines.push('Công việc: Quyền đọc Tasks đang tắt trong Trung tâm AI.')
    }

    if (scopeSet.has('habits')) {
      const { habits } = await listHabitsWithEnvelopeMeta({
        vaultKey: params.vaultKey,
        repository: params.repository,
      })
      const weekday = new Date(`${todayDateKey}T12:00:00`).getDay()
      const todayHabits = habits.filter((h) => h.activeDays.includes(weekday))
      const remaining = todayHabits.filter((h) => !h.completedDates.includes(todayDateKey))
      lines.push(
        `Thói quen hôm nay: còn ${remaining.length}/${todayHabits.length} thói quen chưa tick${
          remaining.length > 0 ? ` (${remaining.slice(0, 3).map((h) => h.title).join(', ')})` : ''
        }.`
      )
    } else {
      lines.push('Thói quen: Quyền đọc Habits đang tắt trong Trung tâm AI.')
    }

    lines.push(`Lịch Google: ${calendarProjection.uncertaintyReason}`)

    mutateAiControlState(({ permissions }) => {
      permissions.recordAudit({
        correlationId,
        level: 'L1_AUTONOMOUS',
        action: 'ai_chat.today_plan',
        outcome: 'allowed',
        providerStatus: 'deterministic_engine',
        reasonCode: 'LOCAL_PLAN_OK',
        detail: 'Tổng hợp kế hoạch hôm nay từ các phạm vi được cấp quyền (0₫).',
      })
    })

    return {
      id: correlationId,
      intent,
      blocked: false,
      reasonCode: 'LOCAL_PLAN_OK',
      headline: `Kế hoạch hôm nay (${todayDateKey})`,
      lines,
      estimatedCostVnd: 0,
      actionLinks: [
        { label: 'Mở Công việc →', moduleId: 'tasks' },
        { label: 'Mở Thói quen →', moduleId: 'habits' },
      ],
      createdAt: nowIso,
    }
  }

  // 5. Intent: Progress & RPG Coach summary
  if (intent === 'progress') {
    const preview = await previewQuestIntelligencePipeline({
      vaultKey: params.vaultKey,
      repository: params.repository,
      expectedGeneration: params.expectedGeneration,
      calendarContext: toPlannerCalendarContext(calendarProjection),
      allowedScopes: permittedScopes,
      permissionPolicy: controlState.permissionPolicy,
      nowIso,
    })

    const lines: string[] = [preview.aiCoach.contextualSummary]
    if (preview.aiCoach.strengths.length > 0) {
      lines.push(
        `Điểm mạnh: ${preview.aiCoach.strengths
          .map((s) => `${s.skillName} (${s.completedInWindow} Quest · ${s.verifiedXpInWindow} XP)`)
          .join('; ')}.`
      )
    }
    if (preview.aiCoach.neglectedAreas.length > 0) {
      lines.push(
        `Cần cân bằng: ${preview.aiCoach.neglectedAreas.map((n) => n.skillName).join(', ')}.`
      )
    }
    lines.push(preview.aiCoach.calendarAvailabilityNote)

    mutateAiControlState(({ permissions }) => {
      permissions.recordAudit({
        correlationId,
        level: 'L1_AUTONOMOUS',
        action: 'ai_chat.progress_summary',
        outcome: 'allowed',
        providerStatus: 'deterministic_engine',
        reasonCode: 'PROGRESS_OK',
        detail: 'Phân tích tiến độ RPG & AI Coach cục bộ (0₫).',
      })
    })

    return {
      id: correlationId,
      intent,
      blocked: false,
      reasonCode: 'PROGRESS_OK',
      headline: preview.aiCoach.headline,
      lines,
      estimatedCostVnd: 0,
      actionLinks: [
        { label: 'Mở Hồ sơ RPG →', moduleId: 'rpg' },
        { label: 'Mở Đề xuất Quest →', moduleId: 'quests' },
      ],
      createdAt: nowIso,
    }
  }

  // 6. Intent: Propose TFT Quest (propose-only, pending_approval)
  if (intent === 'propose_tft') {
    if (!scopeSet.has('tft')) {
      return {
        id: correlationId,
        intent,
        blocked: true,
        reasonCode: 'TFT_SCOPE_DISABLED',
        headline: 'Quyền ngữ cảnh TFT đang tắt',
        lines: ['Hãy bật phạm vi "Luyện tập & TFT" trong Trung tâm AI hoặc tự tạo đề xuất trong mục Luyện tập TFT.'],
        estimatedCostVnd: 0,
        actionLinks: [
          { label: 'Mở Luyện tập TFT →', moduleId: 'tft' },
          { label: 'Mở Trung tâm AI →', moduleId: 'ai-center' },
        ],
        createdAt: nowIso,
      }
    }
    const { matches } = await listTftMatchReviewsWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    })
    const stats = computeTftPracticeStats(matches)
    try {
      const staged = await stageQuestProposal({
        vaultKey: params.vaultKey,
        repository: params.repository,
        rawProposal: buildTftImprovementRawProposal({
          stats,
          latestMatch: matches[0] ?? null,
          vaultGeneration: params.expectedGeneration,
          nowIso,
        }),
        expectedGeneration: params.expectedGeneration,
        nowIso,
      })
      mutateAiControlState(({ permissions }) => {
        permissions.recordAudit({
          correlationId,
          level: 'L2_CONTROLLED',
          action: 'ai_chat.propose_tft_quest',
          outcome: 'allowed',
          providerStatus: 'deterministic_engine',
          reasonCode: staged.deduplicated ? 'PROPOSAL_DEDUPLICATED' : 'PROPOSAL_STAGED',
          detail: `Tạo đề xuất TFT chờ duyệt: ${staged.proposal.proposalId} (0₫).`,
        })
      })
      return {
        id: correlationId,
        intent,
        blocked: false,
        reasonCode: staged.deduplicated ? 'PROPOSAL_DEDUPLICATED' : 'PROPOSAL_STAGED',
        headline: staged.deduplicated
          ? 'Đề xuất Quest TFT đã có trong hàng chờ duyệt'
          : 'Đã tạo Đề xuất Quest TFT (Chờ bạn duyệt)',
        lines: [
          `Tiêu đề: “${staged.proposal.title}” (${staged.proposal.estMinutes} phút).`,
          stats.totalMatches > 0
            ? `Dựa trên ${stats.totalMatches} trận đã ghi (Top 4: ${stats.top4RatePercent}%, Hạng TB: #${stats.avgPlacement}).`
            : 'Bạn có thể ghi thêm trận trong mục Luyện tập TFT để các đề xuất sau bám sát lỗi hay gặp nhất.',
          'Trạng thái: pending_approval — chưa tự tạo Task hay cộng XP.',
        ],
        estimatedCostVnd: 0,
        stagedProposalId: staged.proposal.proposalId,
        actionLinks: [
          { label: 'Duyệt Quest ngay →', moduleId: 'quests' },
          { label: 'Mở Luyện tập TFT →', moduleId: 'tft' },
        ],
        createdAt: nowIso,
      }
    } catch (err) {
      const message =
        err instanceof QuestQuotaExceededError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Không thể tạo đề xuất Quest TFT.'
      return {
        id: correlationId,
        intent,
        blocked: true,
        reasonCode: 'STAGE_BLOCKED',
        headline: 'Chưa thể thêm đề xuất mới',
        lines: [message],
        estimatedCostVnd: 0,
        actionLinks: [{ label: 'Xem Đề xuất Quest →', moduleId: 'quests' }],
        createdAt: nowIso,
      }
    }
  }

  // 7. Intent: Propose Study Quest (propose-only, pending_approval)
  if (intent === 'propose_study') {
    if (!scopeSet.has('study_notes') && !scopeSet.has('goals')) {
      return {
        id: correlationId,
        intent,
        blocked: true,
        reasonCode: 'STUDY_SCOPE_DISABLED',
        headline: 'Quyền ngữ cảnh Học tập đang tắt',
        lines: ['Hãy bật phạm vi Ghi chú học tập hoặc Mục tiêu trong Trung tâm AI để AI gợi ý Quest Học tập.'],
        estimatedCostVnd: 0,
        actionLinks: [{ label: 'Mở Trung tâm AI →', moduleId: 'ai-center' }],
        createdAt: nowIso,
      }
    }
    const { notes } = scopeSet.has('study_notes')
      ? await listStudyNotesWithEnvelopeMeta({
          vaultKey: params.vaultKey,
          repository: params.repository,
        })
      : { notes: [] }
    const latestNote = notes[0]
    try {
      const staged = await stageQuestProposal({
        vaultKey: params.vaultKey,
        repository: params.repository,
        rawProposal: buildStudyImprovementRawProposal({
          subject: latestNote?.subject || 'Học tập trọng tâm',
          topic: latestNote?.title || 'Ôn tập & đúc kết 3 ý chính',
          targetMinutes: 25,
          vaultGeneration: params.expectedGeneration,
          existingNotesCount: notes.length,
          nowIso,
        }),
        expectedGeneration: params.expectedGeneration,
        nowIso,
      })
      mutateAiControlState(({ permissions }) => {
        permissions.recordAudit({
          correlationId,
          level: 'L2_CONTROLLED',
          action: 'ai_chat.propose_study_quest',
          outcome: 'allowed',
          providerStatus: 'deterministic_engine',
          reasonCode: staged.deduplicated ? 'PROPOSAL_DEDUPLICATED' : 'PROPOSAL_STAGED',
          detail: `Tạo đề xuất Học tập chờ duyệt: ${staged.proposal.proposalId} (0₫).`,
        })
      })
      return {
        id: correlationId,
        intent,
        blocked: false,
        reasonCode: staged.deduplicated ? 'PROPOSAL_DEDUPLICATED' : 'PROPOSAL_STAGED',
        headline: staged.deduplicated
          ? 'Đề xuất Quest Học tập đã có sẵn'
          : 'Đã tạo Đề xuất Quest Học tập (Chờ bạn duyệt)',
        lines: [
          `Tiêu đề: “${staged.proposal.title}” (${staged.proposal.estMinutes} phút).`,
          latestNote
            ? `Gắn với ghi chú gần nhất của bạn (${latestNote.subject || 'Học tập'}).`
            : 'Bạn có thể dùng Phiên học tập trung trong Ghi chú học tập để bắt đầu ngay.',
          'Trạng thái: pending_approval — bạn tự duyệt mới chuyển thành Task & tính XP.',
        ],
        estimatedCostVnd: 0,
        stagedProposalId: staged.proposal.proposalId,
        actionLinks: [
          { label: 'Duyệt Quest ngay →', moduleId: 'quests' },
          { label: 'Mở Ghi chú học tập →', moduleId: 'study-notes' },
        ],
        createdAt: nowIso,
      }
    } catch (err) {
      const message =
        err instanceof QuestQuotaExceededError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Không thể tạo đề xuất Quest Học tập.'
      return {
        id: correlationId,
        intent,
        blocked: true,
        reasonCode: 'STAGE_BLOCKED',
        headline: 'Chưa thể thêm đề xuất mới',
        lines: [message],
        estimatedCostVnd: 0,
        actionLinks: [{ label: 'Xem Đề xuất Quest →', moduleId: 'quests' }],
        createdAt: nowIso,
      }
    }
  }

  // 8. Intent: General Quest Proposal via full Unified AI Assistant Pipeline
  if (intent === 'propose_quest') {
    const res = await runUnifiedAiAssistantPipeline({
      vaultKey: params.vaultKey,
      repository: params.repository,
      expectedGeneration: params.expectedGeneration,
      instruction: params.prompt.trim().slice(0, 200),
      calendarSessionStatus: params.calendarSessionStatus,
      calendarEvents: params.calendarEvents,
      calendarLastSyncedAt: params.calendarLastSyncedAt,
      todayDateKey,
      nowIso,
    })
    return {
      id: correlationId,
      intent,
      blocked: false,
      reasonCode: res.stagedProposalIds.length > 0 ? 'PROPOSAL_STAGED' : 'PIPELINE_NO_NEW_PROPOSAL',
      headline:
        res.stagedProposalIds.length > 0
          ? `Đã tạo ${res.stagedProposalIds.length} đề xuất Quest chờ duyệt`
          : 'Phân tích AI hoàn tất (chưa thêm đề xuất mới)',
      lines: [
        res.response.payload.summary,
        res.quotaBlockedReason
          ? `Lưu ý giới hạn hàng chờ: ${res.quotaBlockedReason}`
          : 'Tất cả đề xuất đều ở trạng thái chờ bạn duyệt (0₫ cục bộ).',
      ],
      estimatedCostVnd: 0,
      stagedProposalId: res.stagedProposalIds[0],
      actionLinks: [{ label: 'Mở Đề xuất Quest →', moduleId: 'quests' }],
      createdAt: nowIso,
    }
  }

  // 9. Fallback: Concise honest guidance
  return {
    id: correlationId,
    intent: 'general_help',
    blocked: false,
    reasonCode: 'HELP_OK',
    headline: 'Trợ lý AI MyLife (Cục bộ · 0₫)',
    lines: [
      'Mình hoạt động hoàn toàn trên thiết bị của bạn (không gọi API trả phí, không đọc Tài chính & Nhật ký).',
      'Bạn có thể bấm nhanh các nút gợi ý bên trên để xem kế hoạch hôm nay, đánh giá tiến độ RPG, hoặc tạo đề xuất Quest Học tập / TFT chờ bạn duyệt.',
    ],
    estimatedCostVnd: 0,
    actionLinks: [
      { label: 'Mở Đề xuất Quest →', moduleId: 'quests' },
      { label: 'Mở Trung tâm AI →', moduleId: 'ai-center' },
    ],
    createdAt: nowIso,
  }
}

export interface LocalBackgroundCycleResult {
  executed: boolean
  reasonCode: string
  message: string
  jobId?: string
  recommendationCount?: number
}

/**
 * Chạy thử 1 chu kỳ Background Agent cục bộ (`0 VND`, chỉ đọc & phân tích).
 * Tôn trọng tuyệt đối Emergency Stop, trạng thái Pause, Generation Guard và Permission Epoch.
 */
export async function runLocalBackgroundQueueCycle(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
  calendarSessionStatus?: GoogleCalendarSessionStatus | null
  calendarEvents?: ReadonlyArray<GoogleCalendarEvent>
  calendarLastSyncedAt?: string | null
  todayDateKey?: string
}): Promise<LocalBackgroundCycleResult> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const correlationId = createCorrelationId('bg_cycle')
  const todayDateKey = params.todayDateKey ?? getLocalDateKey(new Date())
  const state = loadPersistedAiControlState()

  if (state.emergencyStopStatus !== 'inactive' || state.budgetPolicy.emergencyStop) {
    return {
      executed: false,
      reasonCode: 'EMERGENCY_STOP_ACTIVE',
      message: 'Emergency Stop đang bật — hàng đợi cục bộ bị khóa an toàn.',
    }
  }
  if (state.backgroundAgent.pausedByUser) {
    return {
      executed: false,
      reasonCode: 'QUEUE_PAUSED',
      message: 'Hàng đợi Background cục bộ đang tạm dừng bởi người dùng.',
    }
  }
  if (state.permissionPolicyStatus === 'corrupted_fail_closed') {
    return {
      executed: false,
      reasonCode: 'PERMISSION_POLICY_INVALID',
      message: 'Chính sách quyền AI đang fail-closed — không thể chạy chu kỳ nền.',
    }
  }

  const permittedScopes = resolveEffectivePermittedAiScopes(state)
  if (permittedScopes.length === 0) {
    return {
      executed: false,
      reasonCode: 'NO_PERMITTED_AI_SCOPES',
      message: 'Chưa có phạm vi dữ liệu AI nào được bật.',
    }
  }

  const workerId = `local_worker_${correlationId}`
  let claimedJobId: string | null = null

  mutateAiControlState(({ background, permissions }) => {
    const epoch = permissions.getPolicy().permissionEpoch
    const { job } = background.enqueue({
      idempotencyKey: `cycle_${todayDateKey}_${Date.now().toString(36)}`,
      inputHash: `gen_${params.expectedGeneration}_ep_${epoch}_${todayDateKey}`,
      jobType: 'quest_intelligence_refresh',
      requiredScopes: permittedScopes,
      expectedVaultGeneration: params.expectedGeneration,
      expectedPermissionEpoch: epoch,
    })
    const claimed = background.claimNextEligible({
      workerId,
      currentVaultGeneration: params.expectedGeneration,
      currentPermissionEpoch: epoch,
    })
    claimedJobId = claimed?.jobId ?? job.jobId
  })

  if (!claimedJobId) {
    return {
      executed: false,
      reasonCode: 'NO_ELIGIBLE_JOB',
      message: 'Không có công việc nào đủ điều kiện chạy trong hàng đợi.',
    }
  }

  const calendarProjection = buildDerivedCalendarProjection({
    sessionStatus: params.calendarSessionStatus ?? 'not_connected',
    events: params.calendarEvents ?? [],
    lastSyncedAt: params.calendarLastSyncedAt ?? null,
    calendarPermissionGranted: permittedScopes.includes('calendar'),
    includeTitlesOptIn: state.permissionPolicy.allowCalendarTitles === true,
    todayDateKey,
  })

  try {
    const preview = await previewQuestIntelligencePipeline({
      vaultKey: params.vaultKey,
      repository: params.repository,
      expectedGeneration: params.expectedGeneration,
      calendarContext: toPlannerCalendarContext(calendarProjection),
      allowedScopes: permittedScopes,
      permissionPolicy: state.permissionPolicy,
    })
    const recCount = preview.recommendationsResult.recommendations.length
    mutateAiControlState(({ background, permissions }) => {
      background.completeJob({ jobId: claimedJobId!, workerId })
      permissions.recordAudit({
        correlationId,
        level: 'L1_AUTONOMOUS',
        action: 'background_agent.local_cycle',
        outcome: 'allowed',
        providerStatus: 'deterministic_engine',
        reasonCode: 'CYCLE_COMPLETED',
        detail: `Hoàn tất 1 chu kỳ phân tích cục bộ (0₫ · ${recCount} gợi ý sẵn sàng).`,
      })
    })
    return {
      executed: true,
      reasonCode: 'CYCLE_COMPLETED',
      jobId: claimedJobId,
      recommendationCount: recCount,
      message: `Hoàn tất 1 chu kỳ Background cục bộ (0₫): tìm thấy ${recCount} gợi ý tiến độ.`,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi khi chạy chu kỳ cục bộ.'
    mutateAiControlState(({ background, permissions }) => {
      background.failClaimedJob({
        jobId: claimedJobId!,
        workerId,
        errorCode: 'LOCAL_CYCLE_FAILED',
        errorMessage: msg,
        retryable: false,
      })
      permissions.recordAudit({
        correlationId,
        level: 'L1_AUTONOMOUS',
        action: 'background_agent.local_cycle',
        outcome: 'failed',
        providerStatus: 'deterministic_engine',
        reasonCode: 'LOCAL_CYCLE_FAILED',
        detail: msg,
      })
    })
    return {
      executed: false,
      reasonCode: 'LOCAL_CYCLE_FAILED',
      jobId: claimedJobId,
      message: msg,
    }
  }
}

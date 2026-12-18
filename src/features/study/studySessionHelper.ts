/**
 * MyLife – Personal OS | Study Focus Session & Study Quest Proposal Helper (WS3)
 *
 * Thuần deterministic, không tự cộng XP — mọi Study Quest tạo từ phiên học đều
 * đi qua `stageQuestProposal` ở trạng thái `pending_approval` để người dùng duyệt.
 */

import { sha256HexSync } from '../../domain/quest/hashUtil'

export const STUDY_FOCUS_PRESETS = [15, 25, 45, 60] as const

export function formatFocusClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function buildStudySessionNoteDraft(params: {
  subject: string
  topic: string
  plannedMinutes: number
  elapsedMinutes: number
  dateKey: string
}): { title: string; subject: string; content: string } {
  const cleanSubject = params.subject.trim() || 'Học tập chung'
  const cleanTopic = params.topic.trim() || `Ôn tập ${cleanSubject}`
  const mins = Math.max(1, Math.round(params.elapsedMinutes || params.plannedMinutes))
  return {
    title: `Phiên học ${cleanTopic} (${params.dateKey})`.slice(0, 160),
    subject: cleanSubject.slice(0, 120),
    content: [
      `Môn học: ${cleanSubject}`,
      `Chủ đề: ${cleanTopic}`,
      `Thời lượng tập trung: ${mins} phút`,
      '',
      'Kiến thức cốt lõi đã nắm:',
      '- ',
      '',
      'Điểm còn vướng cần ôn lại:',
      '- ',
    ].join('\n'),
  }
}

export function buildStudyImprovementRawProposal(params: {
  subject: string
  topic: string
  targetMinutes: number
  vaultGeneration: number
  existingNotesCount: number
  nowIso?: string
}) {
  const nowIso = params.nowIso ?? new Date().toISOString()
  const nowMs = Date.parse(nowIso)
  const dateKey = nowIso.slice(0, 10)
  const cleanSubject = params.subject.trim() || 'Học tập'
  const cleanTopic = params.topic.trim() || `Ôn tập trọng tâm ${cleanSubject}`
  const clampedMinutes = Math.max(15, Math.min(120, Math.round(params.targetMinutes || 25)))

  const title = `Phiên học sâu ${cleanSubject}: ${cleanTopic}`.slice(0, 118)
  const description = `Tập trung học ${cleanTopic} (${cleanSubject}) trong ${clampedMinutes} phút và đúc kết ít nhất 3 ý chính bằng lời của bạn trong Ghi chú học tập.`.slice(
    0,
    390
  )

  const criteria = [
    `Hoàn thành trọn vẹn ${clampedMinutes} phút học tập trung cho ${cleanSubject}`,
    `Tóm tắt lại ít nhất 3 điểm chính về "${cleanTopic.slice(0, 70)}" vào Ghi chú học tập`,
    'Ghi lại 1 câu hỏi hoặc phần cần ôn tập tiếp ở phiên sau',
  ]

  const reason = `Đề xuất học chủ động cho môn ${cleanSubject} (${clampedMinutes}p), liên kết trực tiếp quy trình ghi chú và nhận XP Học tập sau khi bạn xác nhận hoàn thành.`

  const seed = `mylife:study:proposal:v1:${dateKey}:${cleanSubject.toLowerCase()}:${cleanTopic.toLowerCase()}:${clampedMinutes}`
  const proposalId = `prop_std_${sha256HexSync(seed).slice(0, 28)}`
  const idempotencyKey = `idem_std_${sha256HexSync(`${seed}:idem`).slice(0, 28)}`
  const inputHash = sha256HexSync(
    JSON.stringify({
      dateKey,
      subject: cleanSubject,
      topic: cleanTopic,
      clampedMinutes,
      vaultGeneration: params.vaultGeneration,
    })
  )

  return {
    proposalId,
    guardLevel: 'L2' as const,
    title: title.length >= 10 ? title : `Phiên học tập trung ${cleanSubject}`,
    description,
    category: 'study' as const,
    difficulty: (clampedMinutes >= 45 ? 'normal' : 'easy') as 'easy' | 'normal',
    estMinutes: clampedMinutes,
    acceptanceCriteria: criteria,
    reason,
    source: {
      agentKey: 'study_agent' as const,
      origin: 'deterministic_rule' as const,
      idempotencyKey,
    },
    inputVersion: {
      projectionRevision: Math.max(1, params.existingNotesCount + 1),
      vaultGeneration: params.vaultGeneration,
      inputHash,
    },
    createdAt: nowIso,
    expiresAt: new Date(nowMs + 7 * 86_400_000).toISOString(),
  }
}

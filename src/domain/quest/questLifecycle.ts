import { computeNormalizedTitleHash } from './hashUtil'
import {
  QUEST_DOMAIN_SCHEMA_VERSION,
  type ActiveQuestStatus,
  type Quest,
  type QuestAcceptanceCriterion,
  type QuestDifficulty,
  type QuestEffortFeedback,
  type QuestLifecycleStatus,
  type QuestProposal,
  type QuestTransitionRecord,
} from './questTypes'
import {
  assertNoForbiddenProposalContent,
  isValidDeadlineString,
  QuestValidationError,
  validateQuestRewardBounds,
} from './questValidation'
import { calculateQuestXpV1, computeCriteriaIntegrityHash } from './xpEngine'

export class QuestLifecycleError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'QuestLifecycleError'
    this.code = code
  }
}

export const ALLOWED_QUEST_TRANSITIONS: Readonly<
  Record<QuestLifecycleStatus, readonly QuestLifecycleStatus[]>
> = {
  generated: ['pending_approval', 'expired', 'cancelled'],
  pending_approval: ['accepted', 'edited', 'rejected', 'deferred', 'expired', 'cancelled'],
  edited: ['accepted', 'rejected', 'deferred', 'expired', 'cancelled'],
  deferred: ['pending_approval', 'expired', 'cancelled'],
  accepted: ['in_progress', 'cancelled', 'expired'],
  in_progress: ['completed', 'cancelled', 'expired'],
  completed: [],
  rejected: [],
  expired: [],
  cancelled: [],
}

export function canTransitionQuestStatus(
  from: QuestLifecycleStatus,
  to: QuestLifecycleStatus
): boolean {
  return ALLOWED_QUEST_TRANSITIONS[from].includes(to)
}

function assertTransitionAllowed(
  from: QuestLifecycleStatus,
  to: QuestLifecycleStatus
): void {
  if (!canTransitionQuestStatus(from, to)) {
    throw new QuestLifecycleError(
      'INVALID_TRANSITION',
      `Không thể chuyển trạng thái Quest từ "${from}" sang "${to}".`
    )
  }
}

export function presentProposalToUser(params: {
  proposal: QuestProposal
  nowIso: string
}): QuestProposal {
  assertTransitionAllowed(params.proposal.status, 'pending_approval')
  const transition: QuestTransitionRecord = {
    from: params.proposal.status,
    to: 'pending_approval',
    actor: 'system',
    reasonCode: 'READY_FOR_USER_APPROVAL',
    at: params.nowIso,
  }
  return {
    ...params.proposal,
    status: 'pending_approval',
    updatedAt: params.nowIso,
    transitionHistory: [...params.proposal.transitionHistory, transition],
  }
}

export interface EditProposalPatch {
  readonly title?: string
  readonly description?: string
  readonly difficulty?: QuestDifficulty
  readonly estMinutes?: number
  readonly suggestedDeadline?: string
  readonly acceptanceCriteriaTexts?: readonly string[]
}

export function editQuestProposal(params: {
  proposal: QuestProposal
  patch: EditProposalPatch
  actor?: 'user'
  nowIso: string
}): QuestProposal {
  if (params.actor && params.actor !== 'user') {
    throw new QuestLifecycleError('FORBIDDEN_ACTOR', 'Chỉ người dùng mới được chỉnh sửa Quest Proposal.')
  }
  assertTransitionAllowed(params.proposal.status, 'edited')
  assertNoForbiddenProposalContent(params.patch)

  const title = params.patch.title !== undefined ? params.patch.title.trim() : params.proposal.title
  if (title.length < 10 || title.length > 120) {
    throw new QuestValidationError('INVALID_QUEST_TEXT', 'Tiêu đề Quest phải từ 10..120 ký tự.')
  }

  const description =
    params.patch.description !== undefined ? params.patch.description.trim() : params.proposal.description
  if (description.length < 12 || description.length > 400) {
    throw new QuestValidationError('INVALID_QUEST_TEXT', 'Mô tả Quest phải từ 12..400 ký tự.')
  }

  const difficulty = params.patch.difficulty ?? params.proposal.difficulty
  const estMinutes = params.patch.estMinutes ?? params.proposal.estMinutes
  if (!Number.isSafeInteger(estMinutes) || estMinutes < 10 || estMinutes > 240) {
    throw new QuestValidationError('INVALID_DURATION', 'estMinutes phải từ 10..240 phút.')
  }

  let suggestedDeadline = params.proposal.suggestedDeadline
  if (params.patch.suggestedDeadline !== undefined) {
    if (!isValidDeadlineString(params.patch.suggestedDeadline)) {
      throw new QuestValidationError('INVALID_DEADLINE', 'suggestedDeadline không hợp lệ.')
    }
    suggestedDeadline = params.patch.suggestedDeadline
  }

  const acceptanceCriteria: readonly QuestAcceptanceCriterion[] = params.patch.acceptanceCriteriaTexts
    ? params.patch.acceptanceCriteriaTexts.map((txt, idx) => {
        const clean = txt.trim()
        if (clean.length < 8 || clean.length > 160) {
          throw new QuestValidationError('INVALID_ACCEPTANCE_CRITERIA', 'Tiêu chí phải dài 8..160 ký tự.')
        }
        return { id: `crit_${idx + 1}`, text: clean, completed: false }
      })
    : params.proposal.acceptanceCriteria

  if (acceptanceCriteria.length < 1 || acceptanceCriteria.length > 3) {
    throw new QuestValidationError('INVALID_ACCEPTANCE_CRITERIA', 'Cần 1..3 tiêu chí hoàn thành.')
  }

  const recomputedReward = calculateQuestXpV1({
    difficulty,
    estMinutes,
    criteriaCount: acceptanceCriteria.length,
    category: params.proposal.category,
  })
  validateQuestRewardBounds(recomputedReward)

  const transition: QuestTransitionRecord = {
    from: params.proposal.status,
    to: 'edited',
    actor: 'user',
    reasonCode: 'USER_EDITED_PROPOSAL',
    at: params.nowIso,
  }

  return {
    ...params.proposal,
    status: 'edited',
    title,
    description,
    difficulty,
    estMinutes,
    ...(suggestedDeadline ? { suggestedDeadline } : {}),
    acceptanceCriteria,
    source: {
      ...params.proposal.source,
      origin: 'user_edited',
    },
    previewReward: recomputedReward,
    updatedAt: params.nowIso,
    transitionHistory: [...params.proposal.transitionHistory, transition],
  }
}

export function acceptQuestProposal(params: {
  proposal: QuestProposal
  questId: string
  actor: 'user'
  nowIso: string
  linkedTaskId?: string
}): Quest {
  if (params.actor !== 'user') {
    throw new QuestLifecycleError(
      'AUTO_ACCEPT_FORBIDDEN',
      'Không cho phép AI hoặc hệ thống tự động chấp nhận Quest.'
    )
  }
  assertTransitionAllowed(params.proposal.status, 'accepted')

  if (params.proposal.expiresAt && Date.parse(params.proposal.expiresAt) <= Date.parse(params.nowIso)) {
    throw new QuestLifecycleError('PROPOSAL_EXPIRED', 'Không thể chấp nhận Quest Proposal đã hết hạn.')
  }

  const normalizedCriteria: QuestAcceptanceCriterion[] = params.proposal.acceptanceCriteria.map((c) => ({
    ...c,
    completed: false,
  }))

  const criteriaHash = computeCriteriaIntegrityHash({
    title: params.proposal.title,
    difficulty: params.proposal.difficulty,
    estMinutes: params.proposal.estMinutes,
    acceptanceCriteria: normalizedCriteria,
  })

  // Always recompute official reward parameters via XP Engine v1
  const officialReward = calculateQuestXpV1({
    difficulty: params.proposal.difficulty,
    estMinutes: params.proposal.estMinutes,
    criteriaCount: normalizedCriteria.length,
    category: params.proposal.category,
  })
  validateQuestRewardBounds(officialReward)

  const transition: QuestTransitionRecord = {
    from: params.proposal.status,
    to: 'accepted',
    actor: 'user',
    reasonCode: 'USER_ACCEPTED_PROPOSAL',
    at: params.nowIso,
    metadata: { criteriaHash },
  }

  return {
    schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
    id: params.questId,
    sourceProposalId: params.proposal.proposalId,
    status: 'accepted',
    title: params.proposal.title,
    normalizedTitleHash: computeNormalizedTitleHash(params.proposal.title),
    description: params.proposal.description,
    category: params.proposal.category,
    difficulty: params.proposal.difficulty,
    estMinutes: params.proposal.estMinutes,
    ...(params.proposal.suggestedDeadline ? { suggestedDeadline: params.proposal.suggestedDeadline } : {}),
    ...(params.proposal.suggestedTimeWindow
      ? { suggestedTimeWindow: params.proposal.suggestedTimeWindow }
      : {}),
    ...(params.proposal.relatedGoalId ? { relatedGoalId: params.proposal.relatedGoalId } : {}),
    ...(params.linkedTaskId ? { linkedTaskId: params.linkedTaskId } : {}),
    acceptanceCriteria: normalizedCriteria,
    criteriaHash,
    reason: params.proposal.reason,
    source: params.proposal.source,
    inputVersion: params.proposal.inputVersion,
    reward: officialReward,
    transitionHistory: [...params.proposal.transitionHistory, transition],
    acceptedAt: params.nowIso,
    createdAt: params.nowIso,
    updatedAt: params.nowIso,
  }
}

export function rejectQuestProposal(params: {
  proposal: QuestProposal
  reasonCode?: string
  note?: string
  nowIso: string
}): QuestProposal {
  assertTransitionAllowed(params.proposal.status, 'rejected')
  const transition: QuestTransitionRecord = {
    from: params.proposal.status,
    to: 'rejected',
    actor: 'user',
    reasonCode: params.reasonCode ?? 'USER_REJECTED',
    at: params.nowIso,
    ...(params.note ? { note: params.note } : {}),
  }
  return {
    ...params.proposal,
    status: 'rejected',
    updatedAt: params.nowIso,
    transitionHistory: [...params.proposal.transitionHistory, transition],
  }
}

export function deferQuestProposal(params: {
  proposal: QuestProposal
  actor: 'user' | 'system'
  reasonCode: string
  nowIso: string
}): QuestProposal {
  assertTransitionAllowed(params.proposal.status, 'deferred')
  const transition: QuestTransitionRecord = {
    from: params.proposal.status,
    to: 'deferred',
    actor: params.actor,
    reasonCode: params.reasonCode,
    at: params.nowIso,
  }
  return {
    ...params.proposal,
    status: 'deferred',
    updatedAt: params.nowIso,
    transitionHistory: [...params.proposal.transitionHistory, transition],
  }
}

export function startQuest(params: {
  quest: Quest
  nowIso: string
}): Quest {
  assertTransitionAllowed(params.quest.status, 'in_progress')
  const transition: QuestTransitionRecord = {
    from: params.quest.status,
    to: 'in_progress',
    actor: 'user',
    reasonCode: 'USER_STARTED_QUEST',
    at: params.nowIso,
    metadata: { criteriaHash: params.quest.criteriaHash },
  }
  return {
    ...params.quest,
    status: 'in_progress',
    startedAt: params.nowIso,
    updatedAt: params.nowIso,
    transitionHistory: [...params.quest.transitionHistory, transition],
  }
}

export function assertQuestMutableBeforeCompletion(quest: Quest): void {
  if (quest.status === 'completed') {
    throw new QuestLifecycleError(
      'IMMUTABLE_COMPLETED_QUEST',
      'Không thể chỉnh sửa Quest đã hoàn thành để bảo toàn lịch sử XP.'
    )
  }
  if (quest.status === 'cancelled' || quest.status === 'expired') {
    throw new QuestLifecycleError(
      'TERMINAL_QUEST_STATE',
      `Quest đang ở trạng thái kết thúc "${quest.status}".`
    )
  }
}

export function completeQuest(params: {
  quest: Quest
  verifiedCriterionIds: readonly string[]
  nowIso: string
  actualMinutes?: number
  effortFeedback?: QuestEffortFeedback
}): Quest {
  assertQuestMutableBeforeCompletion(params.quest)
  assertTransitionAllowed(params.quest.status, 'completed')

  if (params.actualMinutes !== undefined) {
    if (
      typeof params.actualMinutes !== 'number' ||
      !Number.isSafeInteger(params.actualMinutes) ||
      params.actualMinutes < 1 ||
      params.actualMinutes > 720
    ) {
      throw new QuestValidationError(
        'INVALID_ACTUAL_MINUTES',
        'actualMinutes phải là số nguyên dương từ 1 đến 720 phút.'
      )
    }
  }
  if (
    params.effortFeedback !== undefined &&
    params.effortFeedback !== 'too_easy' &&
    params.effortFeedback !== 'about_right' &&
    params.effortFeedback !== 'too_hard'
  ) {
    throw new QuestValidationError(
      'INVALID_EFFORT_FEEDBACK',
      'effortFeedback phải là too_easy, about_right hoặc too_hard.'
    )
  }

  // Verify criteria integrity was not tampered after acceptance
  const recomputedHash = computeCriteriaIntegrityHash({
    title: params.quest.title,
    difficulty: params.quest.difficulty,
    estMinutes: params.quest.estMinutes,
    acceptanceCriteria: params.quest.acceptanceCriteria,
  })
  if (recomputedHash !== params.quest.criteriaHash) {
    throw new QuestLifecycleError(
      'CRITERIA_TAMPERED',
      'Tiêu chí Quest đã bị thay đổi trái phép sau khi chấp nhận.'
    )
  }

  const verifiedSet = new Set(params.verifiedCriterionIds)
  const updatedCriteria = params.quest.acceptanceCriteria.map((c) => ({
    ...c,
    completed: verifiedSet.has(c.id),
  }))

  if (updatedCriteria.some((c) => !c.completed)) {
    throw new QuestLifecycleError(
      'CRITERIA_INCOMPLETE',
      'Phải hoàn thành tất cả tiêu chí trước khi xác nhận hoàn thành Quest.'
    )
  }

  const transition: QuestTransitionRecord = {
    from: params.quest.status,
    to: 'completed',
    actor: 'user',
    reasonCode: 'USER_VERIFIED_COMPLETION',
    at: params.nowIso,
    metadata: {
      xpFormulaVersion: params.quest.reward.formulaVersion,
      criteriaCount: updatedCriteria.length,
    },
  }

  return {
    ...params.quest,
    status: 'completed',
    acceptanceCriteria: updatedCriteria,
    completedAt: params.nowIso,
    ...(params.actualMinutes !== undefined ? { actualMinutes: params.actualMinutes } : {}),
    ...(params.effortFeedback !== undefined ? { effortFeedback: params.effortFeedback } : {}),
    updatedAt: params.nowIso,
    transitionHistory: [...params.quest.transitionHistory, transition],
  }
}

export function cancelQuest(params: {
  quest: Quest
  actor: 'user' | 'security_guard'
  reasonCode: string
  nowIso: string
}): Quest {
  assertQuestMutableBeforeCompletion(params.quest)
  assertTransitionAllowed(params.quest.status, 'cancelled')
  const transition: QuestTransitionRecord = {
    from: params.quest.status,
    to: 'cancelled',
    actor: params.actor,
    reasonCode: params.reasonCode,
    at: params.nowIso,
  }
  return {
    ...params.quest,
    status: 'cancelled' as ActiveQuestStatus,
    cancelledAt: params.nowIso,
    updatedAt: params.nowIso,
    transitionHistory: [...params.quest.transitionHistory, transition],
  }
}

export function expireQuestOrProposal<T extends QuestProposal | Quest>(params: {
  item: T
  nowIso: string
}): T {
  assertTransitionAllowed(params.item.status, 'expired')
  const transition: QuestTransitionRecord = {
    from: params.item.status,
    to: 'expired',
    actor: 'system',
    reasonCode: 'DEADLINE_EXPIRED',
    at: params.nowIso,
  }
  return {
    ...params.item,
    status: 'expired',
    ...('acceptedAt' in params.item ? { expiredAt: params.nowIso } : {}),
    updatedAt: params.nowIso,
    transitionHistory: [...params.item.transitionHistory, transition],
  }
}

export function reopenDeferredProposal(params: {
  proposal: QuestProposal
  nowIso: string
}): QuestProposal {
  assertTransitionAllowed(params.proposal.status, 'pending_approval')
  const transition: QuestTransitionRecord = {
    from: params.proposal.status,
    to: 'pending_approval',
    actor: 'system',
    reasonCode: 'DEFERRED_REOPENED',
    at: params.nowIso,
  }
  return {
    ...params.proposal,
    status: 'pending_approval',
    updatedAt: params.nowIso,
    transitionHistory: [...params.proposal.transitionHistory, transition],
  }
}

export function cancelProposal(params: {
  proposal: QuestProposal
  actor: 'user' | 'security_guard'
  reasonCode: string
  nowIso: string
}): QuestProposal {
  assertTransitionAllowed(params.proposal.status, 'cancelled')
  const transition: QuestTransitionRecord = {
    from: params.proposal.status,
    to: 'cancelled',
    actor: params.actor,
    reasonCode: params.reasonCode,
    at: params.nowIso,
  }
  return {
    ...params.proposal,
    status: 'cancelled',
    updatedAt: params.nowIso,
    transitionHistory: [...params.proposal.transitionHistory, transition],
  }
}

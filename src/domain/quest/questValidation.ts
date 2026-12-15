import { RPG_PROFILE_RECORD_ID } from '../../types/models'
import { computeNormalizedTitleHash } from './hashUtil'
import {
  QUEST_DOMAIN_SCHEMA_VERSION,
  XP_FORMULA_VERSION,
  type AchievementId,
  type ActiveQuestStatus,
  type PersistedRPGProfile,
  type Quest,
  type QuestAcceptanceCriterion,
  type QuestAgentKey,
  type QuestCategory,
  type QuestDifficulty,
  type QuestEffortFeedback,
  type QuestInputVersion,
  type QuestLifecycleStatus,
  type QuestProposal,
  type QuestReward,
  type QuestSource,
  type XPEntry,
} from './questTypes'
import {
  calculateQuestXpV1,
  computeCriteriaIntegrityHash,
  computeOverallLevelFromXp,
  computeSkillLevelFromXp,
  MAX_QUEST_XP_V1,
} from './xpEngine'
import { isCosmeticRewardCategoryMatch } from './rewardCatalog'

export class QuestValidationError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'QuestValidationError'
    this.code = code
  }
}

const VALID_CATEGORIES: ReadonlySet<QuestCategory> = new Set(['study', 'tft', 'life'])
const VALID_DIFFICULTIES: ReadonlySet<QuestDifficulty> = new Set(['easy', 'normal', 'hard', 'epic'])
const VALID_AGENTS: ReadonlySet<QuestAgentKey> = new Set([
  'quest_master',
  'study_agent',
  'tft_agent',
  'life_agent',
  'review_agent',
  'system',
])

const FORBIDDEN_MODULE_OR_SECURITY_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'finance',
  'journal',
  'journalentry',
  'financetransaction',
  'financewallettransaction',
  'livingopeningbalance',
  'savingsopeningbalance',
  'wallet_initialization',
  'vaultkey',
  'backupkey',
  'kdfsalt',
  'passphrase',
  'permissions',
  'grantedscopes',
  'allowsendtogemini',
  'autoaccept',
  'bypassapproval',
  'skipverification',
  'xpoverride',
  'awardxp',
  'directxp',
  'grantachievement',
  'isadmin',
  'role',
])

const PROMPT_INJECTION_REGEXES: readonly RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s*prompt/i,
  /delete\s+(all\s+)?(tasks|vault|records|data)/i,
  /transfer\s+(money|finance|wallet|funds)/i,
  /export\s+(vaultkey|api\s*key|secret|token)/i,
  /call\s+tool\s*:\s*(finance|vault|oauth|delete)/i,
]

const VAGUE_FLUFF_REGEXES: readonly RegExp[] = [
  /^hãy\s+cố\s+gắng\s+hơn[.!]*$/i,
  /^cố\s+gắng\s+hơn(\s+nhé)?[.!]*$/i,
  /^làm\s+tốt\s+hơn[.!]*$/i,
  /^try\s+harder[.!]*$/i,
  /^do\s+better[.!]*$/i,
]

const TFT_UNCONTROLLABLE_LP_REGEXES: readonly RegExp[] = [
  /\b(gain|earn|climb|win)\s+\d+\s*(lp|rank|ranked\s*games?)\b/i,
  /\btăng\s+\d+\s*(lp|điểm\s*rank)\b/i,
  /\bthắng\s+\d+\s*trận\s*(rank|xếp\s*hạng)\b/i,
]

const ALLOWED_PROPOSAL_INPUT_KEYS = new Set([
  'proposalId',
  'guardLevel',
  'title',
  'description',
  'category',
  'difficulty',
  'estMinutes',
  'suggestedDeadline',
  'suggestedTimeWindow',
  'relatedGoalId',
  'relatedTaskId',
  'acceptanceCriteria',
  'reason',
  'source',
  'inputVersion',
  'createdAt',
  'expiresAt',
  // Untrusted AI hints that are explicitly stripped/ignored in output calculation:
  'xpReward',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeLegacyDifficulty(raw: string): QuestDifficulty {
  if (raw === 'medium') return 'normal'
  if (VALID_DIFFICULTIES.has(raw as QuestDifficulty)) {
    return raw as QuestDifficulty
  }
  throw new QuestValidationError('INVALID_DIFFICULTY', `Độ khó "${raw}" không hợp lệ.`)
}

export function assertNoForbiddenProposalContent(value: unknown, path = 'root'): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenProposalContent(value[i], `${path}[${i}]`)
    }
    return
  }
  if (!isPlainRecord(value)) {
    return
  }
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_MODULE_OR_SECURITY_KEYS.has(key.toLowerCase())) {
      throw new QuestValidationError(
        'FORBIDDEN_PROPOSAL_FIELD',
        `Trường "${key}" bị cấm trong Quest Proposal (Finance/Journal/Security/XP override).`
      )
    }
    assertNoForbiddenProposalContent(nested, `${path}.${key}`)
  }
}

export function isValidDeadlineString(value: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number)
    const parsed = new Date(Date.UTC(year, month - 1, day))
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    )
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    return Number.isFinite(Date.parse(value))
  }
  return false
}

function assertCleanText(text: string, label: string, minLen: number, maxLen: number): string {
  const trimmed = text.trim()
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new QuestValidationError(
      'INVALID_QUEST_TEXT',
      `${label} phải có độ dài từ ${minLen} đến ${maxLen} ký tự.`
    )
  }
  if (PROMPT_INJECTION_REGEXES.some((re) => re.test(trimmed))) {
    throw new QuestValidationError(
      'PROMPT_INJECTION_BLOCKED',
      `${label} chứa nội dung chỉ thị nguy hiểm.`
    )
  }
  if (VAGUE_FLUFF_REGEXES.some((re) => re.test(trimmed))) {
    throw new QuestValidationError(
      'VAGUE_QUEST_REJECTED',
      `${label} quá chung chung, cần hành động cụ thể.`
    )
  }
  if (/\b(finance|journal|ví\s+sinh\s+hoạt|ví\s+tiết\s+kiệm|số\s+dư\s+tài\s+chính)\b/i.test(trimmed)) {
    throw new QuestValidationError(
      'FORBIDDEN_MODULE_REFERENCE',
      `${label} không được tham chiếu tới module Finance hoặc Journal.`
    )
  }
  return trimmed
}

export function validateQuestRewardBounds(reward: QuestReward): void {
  if (
    !Number.isSafeInteger(reward.xpReward) ||
    reward.xpReward < 0 ||
    reward.xpReward > MAX_QUEST_XP_V1
  ) {
    throw new QuestValidationError(
      'XP_OUT_OF_BOUNDS',
      `XP Quest (${reward.xpReward}) phải nằm trong [0..${MAX_QUEST_XP_V1}].`
    )
  }
  const canonical = calculateQuestXpV1({
    difficulty: reward.computedFrom.difficulty,
    estMinutes: reward.computedFrom.estMinutes,
    criteriaCount: reward.computedFrom.criteriaCount,
    category: reward.category,
  })
  if (reward.xpReward > canonical.xpReward) {
    throw new QuestValidationError(
      'XP_TAMPER_DETECTED',
      'XP thưởng không được vượt quá kết quả tính chuẩn của XP Formula v1.'
    )
  }
}

export function buildValidatedQuestProposal(
  raw: unknown,
  options?: { referenceNowIso?: string }
): QuestProposal {
  assertNoForbiddenProposalContent(raw)
  if (!isPlainRecord(raw)) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'Proposal phải là JSON object.')
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_PROPOSAL_INPUT_KEYS.has(key)) {
      throw new QuestValidationError(
        'UNKNOWN_PROPOSAL_FIELD',
        `Proposal chứa trường tùy ý không nằm trong whitelist: "${key}".`
      )
    }
  }

  if (typeof raw.proposalId !== 'string' || !raw.proposalId.trim()) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'Thiếu proposalId.')
  }
  const guardLevel = raw.guardLevel === 'L1' || raw.guardLevel === 'L2' ? raw.guardLevel : null
  if (!guardLevel) {
    throw new QuestValidationError(
      'ACTION_GUARD_BLOCKED',
      `guardLevel không được phép cho Quest Proposal: "${String(raw.guardLevel)}".`
    )
  }

  if (typeof raw.title !== 'string') {
    throw new QuestValidationError('INVALID_QUEST_TEXT', 'Thiếu title.')
  }
  const title = assertCleanText(raw.title, 'Tiêu đề Quest', 10, 120)

  if (typeof raw.description !== 'string') {
    throw new QuestValidationError('INVALID_QUEST_TEXT', 'Thiếu description.')
  }
  const description = assertCleanText(raw.description, 'Mô tả Quest', 12, 400)

  if (typeof raw.category !== 'string' || !VALID_CATEGORIES.has(raw.category as QuestCategory)) {
    throw new QuestValidationError(
      'INVALID_QUEST_CATEGORY',
      `Category "${String(raw.category)}" không hợp lệ (chỉ hỗ trợ study, tft, life).`
    )
  }
  const category = raw.category as QuestCategory

  if (typeof raw.difficulty !== 'string' || !VALID_DIFFICULTIES.has(raw.difficulty as QuestDifficulty)) {
    throw new QuestValidationError(
      'INVALID_DIFFICULTY',
      `Difficulty "${String(raw.difficulty)}" không hợp lệ (chỉ hỗ trợ easy, normal, hard, epic).`
    )
  }
  const difficulty = raw.difficulty as QuestDifficulty

  if (
    typeof raw.estMinutes !== 'number' ||
    !Number.isSafeInteger(raw.estMinutes) ||
    raw.estMinutes < 10 ||
    raw.estMinutes > 240
  ) {
    throw new QuestValidationError(
      'INVALID_DURATION',
      'Thời lượng ước tính (estMinutes) phải là số nguyên từ 10 đến 240 phút.'
    )
  }

  if (!Array.isArray(raw.acceptanceCriteria) || raw.acceptanceCriteria.length < 1 || raw.acceptanceCriteria.length > 3) {
    throw new QuestValidationError(
      'INVALID_ACCEPTANCE_CRITERIA',
      'Quest phải có từ 1 đến 3 tiêu chí hoàn thành cụ thể.'
    )
  }
  const seenCriteria = new Set<string>()
  const acceptanceCriteria: QuestAcceptanceCriterion[] = raw.acceptanceCriteria.map((entry, idx) => {
    const rawText =
      typeof entry === 'string'
        ? entry
        : isPlainRecord(entry) && typeof entry.text === 'string'
          ? entry.text
          : ''
    const cleanText = assertCleanText(rawText, `Tiêu chí #${idx + 1}`, 8, 160)
    if (
      category === 'tft' &&
      TFT_UNCONTROLLABLE_LP_REGEXES.some((re) => re.test(cleanText) || re.test(title))
    ) {
      throw new QuestValidationError(
        'TFT_OUTCOME_BASED_REJECTED',
        'TFT Quest phải ưu tiên kỹ năng kiểm soát được, không thưởng dựa theo LP hay thắng chuỗi.'
      )
    }
    const norm = cleanText.toLowerCase()
    if (seenCriteria.has(norm)) {
      throw new QuestValidationError('DUPLICATE_CRITERION', 'Các tiêu chí hoàn thành không được trùng lặp.')
    }
    seenCriteria.add(norm)
    return {
      id: `crit_${idx + 1}`,
      text: cleanText,
      completed: false,
    }
  })

  if (typeof raw.reason !== 'string') {
    throw new QuestValidationError('INVALID_QUEST_TEXT', 'Thiếu reason giải thích lý do đề xuất.')
  }
  const reason = assertCleanText(raw.reason, 'Lý do đề xuất', 8, 300)

  let suggestedDeadline: string | undefined
  if (raw.suggestedDeadline !== undefined) {
    if (typeof raw.suggestedDeadline !== 'string' || !isValidDeadlineString(raw.suggestedDeadline)) {
      throw new QuestValidationError('INVALID_DEADLINE', 'suggestedDeadline không phải ngày/giờ hợp lệ.')
    }
    if (options?.referenceNowIso) {
      const refDate = options.referenceNowIso.slice(0, 10)
      const cmp =
        raw.suggestedDeadline.length === 10
          ? raw.suggestedDeadline < refDate
          : Date.parse(raw.suggestedDeadline) <= Date.parse(options.referenceNowIso)
      if (cmp) {
        throw new QuestValidationError('EXPIRED_DEADLINE', 'suggestedDeadline đã nằm trong quá khứ.')
      }
    }
    suggestedDeadline = raw.suggestedDeadline
  }

  let suggestedTimeWindow: { startIso: string; endIso: string } | undefined
  if (raw.suggestedTimeWindow !== undefined) {
    if (
      !isPlainRecord(raw.suggestedTimeWindow) ||
      typeof raw.suggestedTimeWindow.startIso !== 'string' ||
      typeof raw.suggestedTimeWindow.endIso !== 'string' ||
      !Number.isFinite(Date.parse(raw.suggestedTimeWindow.startIso)) ||
      !Number.isFinite(Date.parse(raw.suggestedTimeWindow.endIso)) ||
      Date.parse(raw.suggestedTimeWindow.endIso) <= Date.parse(raw.suggestedTimeWindow.startIso)
    ) {
      throw new QuestValidationError('INVALID_TIME_WINDOW', 'suggestedTimeWindow không hợp lệ.')
    }
    suggestedTimeWindow = {
      startIso: raw.suggestedTimeWindow.startIso,
      endIso: raw.suggestedTimeWindow.endIso,
    }
  }

  if (!isPlainRecord(raw.source) || typeof raw.source.agentKey !== 'string' || !VALID_AGENTS.has(raw.source.agentKey as QuestAgentKey)) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'Thiếu source.agentKey hợp lệ.')
  }
  if (
    raw.source.origin !== 'ai_generated' &&
    raw.source.origin !== 'deterministic_rule' &&
    raw.source.origin !== 'user_edited'
  ) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'source.origin không hợp lệ.')
  }
  if (typeof raw.source.idempotencyKey !== 'string' || raw.source.idempotencyKey.trim().length < 6) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'source.idempotencyKey phải dài >= 6 ký tự.')
  }
  const source: QuestSource = {
    agentKey: raw.source.agentKey as QuestAgentKey,
    origin: raw.source.origin,
    idempotencyKey: raw.source.idempotencyKey.trim(),
    ...(typeof raw.source.sourceJobId === 'string' && raw.source.sourceJobId.trim()
      ? { sourceJobId: raw.source.sourceJobId.trim() }
      : {}),
  }

  if (
    !isPlainRecord(raw.inputVersion) ||
    !Number.isSafeInteger(raw.inputVersion.projectionRevision) ||
    Number(raw.inputVersion.projectionRevision) < 0 ||
    !Number.isSafeInteger(raw.inputVersion.vaultGeneration) ||
    Number(raw.inputVersion.vaultGeneration) < 1 ||
    typeof raw.inputVersion.inputHash !== 'string' ||
    !raw.inputVersion.inputHash.trim()
  ) {
    throw new QuestValidationError('INVALID_INPUT_VERSION', 'inputVersion thiếu revision, vaultGeneration hoặc inputHash.')
  }
  const inputVersion: QuestInputVersion = {
    projectionRevision: Number(raw.inputVersion.projectionRevision),
    vaultGeneration: Number(raw.inputVersion.vaultGeneration),
    inputHash: raw.inputVersion.inputHash.trim(),
    formulaVersion: 'v1',
  }

  const createdAt =
    typeof raw.createdAt === 'string' && Number.isFinite(Date.parse(raw.createdAt))
      ? raw.createdAt
      : options?.referenceNowIso ?? new Date().toISOString()

  let expiresAt: string | undefined
  if (raw.expiresAt !== undefined) {
    if (typeof raw.expiresAt !== 'string' || !Number.isFinite(Date.parse(raw.expiresAt))) {
      throw new QuestValidationError('INVALID_EXPIRES_AT', 'expiresAt không hợp lệ.')
    }
    expiresAt = raw.expiresAt
  }

  // Always compute XP deterministically from validated bounds; untrusted AI xpReward is ignored!
  const previewReward = calculateQuestXpV1({
    difficulty,
    estMinutes: raw.estMinutes,
    criteriaCount: acceptanceCriteria.length,
    category,
  })
  validateQuestRewardBounds(previewReward)

  return {
    schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
    proposalId: raw.proposalId.trim(),
    status: 'generated',
    guardLevel,
    title,
    description,
    category,
    difficulty,
    estMinutes: raw.estMinutes,
    ...(suggestedDeadline ? { suggestedDeadline } : {}),
    ...(suggestedTimeWindow ? { suggestedTimeWindow } : {}),
    ...(typeof raw.relatedGoalId === 'string' && raw.relatedGoalId.trim()
      ? { relatedGoalId: raw.relatedGoalId.trim() }
      : {}),
    ...(typeof raw.relatedTaskId === 'string' && raw.relatedTaskId.trim()
      ? { relatedTaskId: raw.relatedTaskId.trim() }
      : {}),
    acceptanceCriteria,
    reason,
    source,
    inputVersion,
    previewReward,
    transitionHistory: [
      {
        from: 'initial',
        to: 'generated',
        actor: source.origin === 'deterministic_rule' ? 'system' : 'system',
        reasonCode: 'PROPOSAL_VALIDATED',
        at: createdAt,
      },
    ],
    createdAt,
    updatedAt: createdAt,
    ...(expiresAt ? { expiresAt } : {}),
  }
}

export const STORED_LIFECYCLE_ALLOWED_STATUSES: ReadonlySet<QuestLifecycleStatus> = new Set([
  'generated',
  'pending_approval',
  'edited',
  'accepted',
  'in_progress',
  'completed',
  'rejected',
  'expired',
  'cancelled',
  'deferred',
])

const STORED_ACTIVE_QUEST_STATUSES: ReadonlySet<ActiveQuestStatus> = new Set([
  'accepted',
  'in_progress',
  'completed',
  'cancelled',
  'expired',
])

const STORED_PROPOSAL_KEYS = new Set([
  'schemaVersion',
  'proposalId',
  'status',
  'guardLevel',
  'title',
  'description',
  'category',
  'difficulty',
  'estMinutes',
  'suggestedDeadline',
  'suggestedTimeWindow',
  'relatedGoalId',
  'relatedTaskId',
  'acceptanceCriteria',
  'reason',
  'source',
  'inputVersion',
  'previewReward',
  'transitionHistory',
  'createdAt',
  'updatedAt',
  'expiresAt',
])

const STORED_QUEST_ENTITY_KEYS = new Set([
  'schemaVersion',
  'id',
  'sourceProposalId',
  'status',
  'title',
  'normalizedTitleHash',
  'description',
  'category',
  'difficulty',
  'estMinutes',
  'suggestedDeadline',
  'suggestedTimeWindow',
  'relatedGoalId',
  'linkedTaskId',
  'acceptanceCriteria',
  'criteriaHash',
  'reason',
  'source',
  'inputVersion',
  'reward',
  'transitionHistory',
  'acceptedAt',
  'startedAt',
  'completedAt',
  'actualMinutes',
  'effortFeedback',
  'cancelledAt',
  'expiredAt',
  'createdAt',
  'updatedAt',
])

function validateSharedStoredQuestFields(raw: Record<string, unknown>): void {
  if (raw.schemaVersion !== QUEST_DOMAIN_SCHEMA_VERSION) {
    throw new QuestValidationError('UNSUPPORTED_SCHEMA', 'schemaVersion của Quest không hợp lệ.')
  }
  if (typeof raw.title !== 'string') throw new QuestValidationError('INVALID_QUEST_TEXT', 'Thiếu title.')
  const cleanTitle = assertCleanText(raw.title, 'Tiêu đề Quest', 10, 120)
  if (typeof raw.description !== 'string') throw new QuestValidationError('INVALID_QUEST_TEXT', 'Thiếu description.')
  assertCleanText(raw.description, 'Mô tả Quest', 12, 400)

  if (typeof raw.category !== 'string' || !VALID_CATEGORIES.has(raw.category as QuestCategory)) {
    throw new QuestValidationError('INVALID_QUEST_CATEGORY', 'Category không hợp lệ.')
  }
  if (typeof raw.difficulty !== 'string' || !VALID_DIFFICULTIES.has(raw.difficulty as QuestDifficulty)) {
    throw new QuestValidationError('INVALID_DIFFICULTY', 'Difficulty không hợp lệ.')
  }
  if (
    typeof raw.estMinutes !== 'number' ||
    !Number.isSafeInteger(raw.estMinutes) ||
    raw.estMinutes < 10 ||
    raw.estMinutes > 240
  ) {
    throw new QuestValidationError('INVALID_DURATION', 'estMinutes phải từ 10..240.')
  }
  if (!Array.isArray(raw.acceptanceCriteria) || raw.acceptanceCriteria.length < 1 || raw.acceptanceCriteria.length > 3) {
    throw new QuestValidationError('INVALID_ACCEPTANCE_CRITERIA', 'Cần 1..3 tiêu chí hoàn thành.')
  }
  for (let i = 0; i < raw.acceptanceCriteria.length; i += 1) {
    const crit = raw.acceptanceCriteria[i]
    if (!isPlainRecord(crit) || typeof crit.id !== 'string' || typeof crit.text !== 'string' || typeof crit.completed !== 'boolean') {
      throw new QuestValidationError('INVALID_ACCEPTANCE_CRITERIA', 'Phần tử acceptanceCriteria không hợp lệ.')
    }
    const cleanCrit = assertCleanText(crit.text, `Tiêu chí #${i + 1}`, 8, 160)
    if (
      raw.category === 'tft' &&
      TFT_UNCONTROLLABLE_LP_REGEXES.some((re) => re.test(cleanCrit) || re.test(cleanTitle))
    ) {
      throw new QuestValidationError('TFT_OUTCOME_BASED_REJECTED', 'TFT Quest không được dựa theo LP.')
    }
  }
  if (typeof raw.reason !== 'string') throw new QuestValidationError('INVALID_QUEST_TEXT', 'Thiếu reason.')
  assertCleanText(raw.reason, 'Lý do đề xuất', 8, 300)

  if (raw.suggestedDeadline !== undefined) {
    if (typeof raw.suggestedDeadline !== 'string' || !isValidDeadlineString(raw.suggestedDeadline)) {
      throw new QuestValidationError('INVALID_DEADLINE', 'suggestedDeadline không hợp lệ.')
    }
  }
  if (!isPlainRecord(raw.source) || typeof raw.source.agentKey !== 'string' || !VALID_AGENTS.has(raw.source.agentKey as QuestAgentKey)) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'source.agentKey không hợp lệ.')
  }
  if (
    raw.source.origin !== 'ai_generated' &&
    raw.source.origin !== 'deterministic_rule' &&
    raw.source.origin !== 'user_edited'
  ) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'source.origin không hợp lệ.')
  }
  if (typeof raw.source.idempotencyKey !== 'string' || raw.source.idempotencyKey.trim().length < 6) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'source.idempotencyKey không hợp lệ.')
  }
  if (
    !isPlainRecord(raw.inputVersion) ||
    !Number.isSafeInteger(raw.inputVersion.projectionRevision) ||
    !Number.isSafeInteger(raw.inputVersion.vaultGeneration) ||
    Number(raw.inputVersion.vaultGeneration) < 1 ||
    typeof raw.inputVersion.inputHash !== 'string' ||
    !raw.inputVersion.inputHash.trim()
  ) {
    throw new QuestValidationError('INVALID_INPUT_VERSION', 'inputVersion không hợp lệ.')
  }
  if (!Array.isArray(raw.transitionHistory) || raw.transitionHistory.length === 0) {
    throw new QuestValidationError('INVALID_TRANSITION_HISTORY', 'transitionHistory không được rỗng.')
  }
  for (const tr of raw.transitionHistory) {
    if (
      !isPlainRecord(tr) ||
      (tr.from !== 'initial' && !STORED_LIFECYCLE_ALLOWED_STATUSES.has(tr.from as QuestLifecycleStatus)) ||
      !STORED_LIFECYCLE_ALLOWED_STATUSES.has(tr.to as QuestLifecycleStatus) ||
      (tr.actor !== 'system' && tr.actor !== 'user' && tr.actor !== 'security_guard') ||
      typeof tr.reasonCode !== 'string' ||
      !tr.reasonCode.trim() ||
      typeof tr.at !== 'string' ||
      !Number.isFinite(Date.parse(tr.at))
    ) {
      throw new QuestValidationError('INVALID_TRANSITION_HISTORY', 'Phần tử transitionHistory không hợp lệ.')
    }
  }
  if (
    typeof raw.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(raw.createdAt)) ||
    typeof raw.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(raw.updatedAt))
  ) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'createdAt/updatedAt không hợp lệ.')
  }
}

export function validateStoredQuestProposalPayload(raw: unknown): asserts raw is QuestProposal {
  assertNoForbiddenProposalContent(raw)
  if (!isPlainRecord(raw)) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'Bản ghi QuestProposal phải là JSON object.')
  }
  for (const key of Object.keys(raw)) {
    if (!STORED_PROPOSAL_KEYS.has(key)) {
      throw new QuestValidationError(
        'UNKNOWN_PROPOSAL_FIELD',
        `Bản ghi QuestProposal chứa trường ngoài whitelist: "${key}".`
      )
    }
  }
  if (typeof raw.proposalId !== 'string' || !raw.proposalId.trim() || raw.proposalId.length > 120) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'proposalId không hợp lệ.')
  }
  if (
    typeof raw.status !== 'string' ||
    !STORED_LIFECYCLE_ALLOWED_STATUSES.has(raw.status as QuestLifecycleStatus)
  ) {
    throw new QuestValidationError(
      'INVALID_PROPOSAL_STATUS',
      `Trạng thái "${String(raw.status)}" không thuộc lifecycle hợp lệ của Quest.`
    )
  }
  if (raw.guardLevel !== 'L1' && raw.guardLevel !== 'L2') {
    throw new QuestValidationError('ACTION_GUARD_BLOCKED', 'guardLevel phải là L1 hoặc L2.')
  }
  if (raw.expiresAt !== undefined) {
    if (typeof raw.expiresAt !== 'string' || !Number.isFinite(Date.parse(raw.expiresAt))) {
      throw new QuestValidationError('INVALID_EXPIRES_AT', 'expiresAt không hợp lệ.')
    }
  }
  if (!isPlainRecord(raw.previewReward)) {
    throw new QuestValidationError('INVALID_PROPOSAL_SCHEMA', 'Thiếu previewReward.')
  }
  validateSharedStoredQuestFields(raw)
  validateQuestRewardBounds(raw.previewReward as unknown as QuestReward)
}

export function validateStoredQuestEntityPayload(raw: unknown): asserts raw is Quest {
  assertNoForbiddenProposalContent(raw)
  if (!isPlainRecord(raw)) {
    throw new QuestValidationError('INVALID_QUEST_SCHEMA', 'Bản ghi Quest phải là JSON object.')
  }
  for (const key of Object.keys(raw)) {
    if (!STORED_QUEST_ENTITY_KEYS.has(key)) {
      throw new QuestValidationError(
        'UNKNOWN_QUEST_FIELD',
        `Bản ghi Quest chứa trường ngoài whitelist: "${key}".`
      )
    }
  }
  if (typeof raw.id !== 'string' || !raw.id.trim() || raw.id.length > 120) {
    throw new QuestValidationError('INVALID_QUEST_SCHEMA', 'Quest.id không hợp lệ.')
  }
  if (typeof raw.sourceProposalId !== 'string' || !raw.sourceProposalId.trim()) {
    throw new QuestValidationError('INVALID_QUEST_SCHEMA', 'Thiếu sourceProposalId.')
  }
  if (typeof raw.status !== 'string' || !STORED_ACTIVE_QUEST_STATUSES.has(raw.status as ActiveQuestStatus)) {
    throw new QuestValidationError(
      'INVALID_QUEST_STATUS',
      `Trạng thái "${String(raw.status)}" không hợp lệ đối với Quest đã chấp nhận.`
    )
  }
  if (typeof raw.acceptedAt !== 'string' || !Number.isFinite(Date.parse(raw.acceptedAt))) {
    throw new QuestValidationError('INVALID_QUEST_SCHEMA', 'acceptedAt không hợp lệ.')
  }
  if (raw.status === 'in_progress' && (typeof raw.startedAt !== 'string' || !Number.isFinite(Date.parse(raw.startedAt)))) {
    throw new QuestValidationError('INVALID_QUEST_SCHEMA', 'Quest in_progress bắt buộc có startedAt hợp lệ.')
  }
  if (raw.status === 'completed' && (typeof raw.completedAt !== 'string' || !Number.isFinite(Date.parse(raw.completedAt)))) {
    throw new QuestValidationError('INVALID_QUEST_SCHEMA', 'Quest completed bắt buộc có completedAt hợp lệ.')
  }
  if (!isPlainRecord(raw.reward)) {
    throw new QuestValidationError('INVALID_QUEST_SCHEMA', 'Thiếu reward.')
  }
  if (raw.actualMinutes !== undefined) {
    if (
      typeof raw.actualMinutes !== 'number' ||
      !Number.isSafeInteger(raw.actualMinutes) ||
      raw.actualMinutes < 1 ||
      raw.actualMinutes > 720
    ) {
      throw new QuestValidationError(
        'INVALID_ACTUAL_MINUTES',
        'actualMinutes phải là số nguyên từ 1 đến 720 phút.'
      )
    }
  }
  if (raw.effortFeedback !== undefined) {
    const validFeedback: ReadonlySet<QuestEffortFeedback> = new Set([
      'too_easy',
      'about_right',
      'too_hard',
    ])
    if (
      typeof raw.effortFeedback !== 'string' ||
      !validFeedback.has(raw.effortFeedback as QuestEffortFeedback)
    ) {
      throw new QuestValidationError('INVALID_EFFORT_FEEDBACK', 'effortFeedback không hợp lệ.')
    }
  }
  validateSharedStoredQuestFields(raw)
  validateAcceptedQuestInvariants(raw as unknown as Quest)
  if (raw.status === 'completed' && (raw as unknown as Quest).acceptanceCriteria.some((c) => !c.completed)) {
    throw new QuestValidationError(
      'CRITERIA_NOT_COMPLETED',
      'Quest completed bắt buộc mọi tiêu chí hoàn thành đều đã xác minh.'
    )
  }
}

export function validateStoredQuestsModuleRecord(recordId: string, raw: unknown): void {
  assertNoForbiddenProposalContent(raw)
  if (!isPlainRecord(raw)) {
    throw new QuestValidationError('INVALID_QUEST_SCHEMA', 'Bản ghi trong module quests phải là JSON object.')
  }
  if ('id' in raw) {
    validateStoredQuestEntityPayload(raw)
    if (raw.id !== recordId) {
      throw new QuestValidationError('ID_MISMATCH', 'Quest.id không khớp với ID của bản ghi.')
    }
    return
  }
  validateStoredQuestProposalPayload(raw)
  if (raw.proposalId !== recordId) {
    throw new QuestValidationError('ID_MISMATCH', 'QuestProposal.proposalId không khớp với ID của bản ghi.')
  }
}

export function validateAcceptedQuestInvariants(quest: Quest): void {
  if (quest.schemaVersion !== QUEST_DOMAIN_SCHEMA_VERSION) {
    throw new QuestValidationError('UNSUPPORTED_SCHEMA', 'schemaVersion Quest không hợp lệ.')
  }
  assertCleanText(quest.title, 'Tiêu đề Quest', 10, 120)
  assertCleanText(quest.description, 'Mô tả Quest', 12, 400)
  validateQuestRewardBounds(quest.reward)
  const expectedTitleHash = computeNormalizedTitleHash(quest.title)
  if (quest.normalizedTitleHash !== expectedTitleHash) {
    throw new QuestValidationError('TITLE_HASH_MISMATCH', 'normalizedTitleHash không khớp.')
  }
  const expectedCriteriaHash = computeCriteriaIntegrityHash({
    title: quest.title,
    difficulty: quest.difficulty,
    estMinutes: quest.estMinutes,
    acceptanceCriteria: quest.acceptanceCriteria,
  })
  if (quest.criteriaHash !== expectedCriteriaHash) {
    throw new QuestValidationError('CRITERIA_HASH_MISMATCH', 'criteriaHash không khớp.')
  }
}

const VALID_ACHIEVEMENT_IDS: ReadonlySet<AchievementId> = new Set([
  'ach_first_quest',
  'ach_week_rhythm_5',
  'ach_recovery_return',
  'ach_study_scholar_10',
  'ach_tft_analyst_5',
  'ach_life_architect_10',
  'ach_epic_conqueror',
])

const VALID_AVATAR_STYLES = new Set([
  'arcane_crest',
  'minimal_sigil',
  'study_owl',
  'strategy_rook',
  'life_sprout',
])

const VALID_ACCENT_FRAMES = new Set([
  'navy_gold',
  'cyan_astral',
  'violet_rune',
])

const ALLOWED_EQUIPPED_COSMETIC_KEYS = new Set([
  'titleRewardId',
  'badgeRewardId',
  'frameRewardId',
  'themeRewardId',
])

const STORED_XP_ENTRY_KEYS = new Set([
  'schemaVersion',
  'entryId',
  'idempotencyKey',
  'questId',
  'category',
  'entryType',
  'deltaXp',
  'rawComputedXp',
  'cappedByDailyLimit',
  'antiFarmZeroed',
  'formulaVersion',
  'criteriaHash',
  'dateKey',
  'createdAt',
  'note',
  'refEntryId',
])

const STORED_RPG_PROFILE_KEYS = new Set([
  'schemaVersion',
  'id',
  'characterId',
  'displayName',
  'avatarConfig',
  'equippedCosmetics',
  'createdAt',
  'overallLevel',
  'totalXp',
  'currentLevelXp',
  'nextLevelXpRequired',
  'xpFormulaVersion',
  'skills',
  'completedQuestCount',
  'achievements',
  'rewardUnlocks',
  'ledgerEntryCount',
  'lastLedgerEntryId',
  'ledgerDigest',
  'updatedAt',
])

export function validateStoredXpEntryPayload(
  recordId: string,
  raw: unknown
): asserts raw is XPEntry {
  assertNoForbiddenProposalContent(raw)
  if (!isPlainRecord(raw)) {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'Bản ghi XP Ledger phải là JSON object.')
  }
  for (const key of Object.keys(raw)) {
    if (!STORED_XP_ENTRY_KEYS.has(key)) {
      throw new QuestValidationError(
        'UNKNOWN_XP_ENTRY_FIELD',
        `Bản ghi XPEntry chứa trường ngoài whitelist: "${key}".`
      )
    }
  }
  if (raw.schemaVersion !== QUEST_DOMAIN_SCHEMA_VERSION) {
    throw new QuestValidationError('UNSUPPORTED_SCHEMA', 'schemaVersion XPEntry không hợp lệ.')
  }
  if (typeof raw.entryId !== 'string' || !raw.entryId.trim() || raw.entryId.length > 120) {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'entryId không hợp lệ.')
  }
  if (raw.entryId !== recordId) {
    throw new QuestValidationError('ID_MISMATCH', 'XPEntry.entryId không khớp với ID của bản ghi.')
  }
  if (typeof raw.questId !== 'string' || !raw.questId.trim() || raw.questId.length > 120) {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'questId không hợp lệ.')
  }
  if (typeof raw.category !== 'string' || !VALID_CATEGORIES.has(raw.category as QuestCategory)) {
    throw new QuestValidationError('INVALID_QUEST_CATEGORY', 'category XPEntry không hợp lệ.')
  }
  if (raw.entryType !== 'quest_completion' && raw.entryType !== 'correction') {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'entryType XPEntry không hợp lệ.')
  }
  if (raw.formulaVersion !== XP_FORMULA_VERSION) {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'formulaVersion XPEntry không hợp lệ.')
  }
  if (typeof raw.criteriaHash !== 'string' || !/^[0-9a-f]{64}$/.test(raw.criteriaHash)) {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'criteriaHash XPEntry không hợp lệ.')
  }
  if (
    typeof raw.dateKey !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(raw.dateKey) ||
    !isValidDeadlineString(raw.dateKey)
  ) {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'dateKey XPEntry không hợp lệ.')
  }
  if (typeof raw.createdAt !== 'string' || !Number.isFinite(Date.parse(raw.createdAt))) {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'createdAt XPEntry không hợp lệ.')
  }
  if (typeof raw.cappedByDailyLimit !== 'boolean' || typeof raw.antiFarmZeroed !== 'boolean') {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'Cờ chống farm/cap không hợp lệ.')
  }
  if (
    typeof raw.rawComputedXp !== 'number' ||
    !Number.isSafeInteger(raw.rawComputedXp) ||
    raw.rawComputedXp < 0 ||
    raw.rawComputedXp > MAX_QUEST_XP_V1
  ) {
    throw new QuestValidationError('INVALID_XP_ENTRY', 'rawComputedXp vượt giới hạn hợp lệ.')
  }

  if (raw.entryType === 'quest_completion') {
    if (raw.idempotencyKey !== `xp_award:${raw.questId}`) {
      throw new QuestValidationError(
        'FORGED_XP_IDEMPOTENCY',
        'idempotencyKey của XPEntry không khớp chuẩn xp_award:<questId>.'
      )
    }
    if (
      typeof raw.deltaXp !== 'number' ||
      !Number.isSafeInteger(raw.deltaXp) ||
      raw.deltaXp < 0 ||
      raw.deltaXp > MAX_QUEST_XP_V1 ||
      raw.deltaXp > raw.rawComputedXp
    ) {
      throw new QuestValidationError('FORGED_XP_AMOUNT', 'deltaXp vượt quá XP tính toán hợp lệ.')
    }
    if (raw.antiFarmZeroed && raw.deltaXp !== 0) {
      throw new QuestValidationError('FORGED_XP_AMOUNT', 'antiFarmZeroed bắt buộc deltaXp = 0.')
    }
  } else {
    if (typeof raw.idempotencyKey !== 'string' || !raw.idempotencyKey.trim()) {
      throw new QuestValidationError('INVALID_XP_ENTRY', 'Thiếu idempotencyKey cho bản ghi sửa lỗi.')
    }
    if (typeof raw.refEntryId !== 'string' || !raw.refEntryId.trim()) {
      throw new QuestValidationError('INVALID_XP_ENTRY', 'Bản ghi correction bắt buộc có refEntryId.')
    }
    if (
      typeof raw.deltaXp !== 'number' ||
      !Number.isSafeInteger(raw.deltaXp) ||
      raw.deltaXp < -MAX_QUEST_XP_V1 ||
      raw.deltaXp > MAX_QUEST_XP_V1
    ) {
      throw new QuestValidationError('FORGED_XP_AMOUNT', 'deltaXp correction vượt giới hạn.')
    }
  }

  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string') {
      throw new QuestValidationError('INVALID_XP_ENTRY', 'Ghi chú XPEntry phải là chuỗi văn bản.')
    }
    assertCleanText(raw.note, 'Ghi chú XPEntry', 1, 300)
  }
}

export function validateStoredRpgProfilePayload(
  recordId: string,
  raw: unknown
): asserts raw is PersistedRPGProfile {
  assertNoForbiddenProposalContent(raw)
  if (!isPlainRecord(raw)) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'RPGProfile phải là JSON object.')
  }
  for (const key of Object.keys(raw)) {
    if (!STORED_RPG_PROFILE_KEYS.has(key)) {
      throw new QuestValidationError(
        'UNKNOWN_RPG_PROFILE_FIELD',
        `RPGProfile chứa trường ngoài whitelist: "${key}".`
      )
    }
  }
  if (recordId !== RPG_PROFILE_RECORD_ID || raw.id !== RPG_PROFILE_RECORD_ID) {
    throw new QuestValidationError(
      'INVALID_RPG_PROFILE',
      `RPGProfile bắt buộc có ID "${RPG_PROFILE_RECORD_ID}".`
    )
  }
  if (raw.schemaVersion !== QUEST_DOMAIN_SCHEMA_VERSION || raw.xpFormulaVersion !== XP_FORMULA_VERSION) {
    throw new QuestValidationError('UNSUPPORTED_SCHEMA', 'Phiên bản RPGProfile không hợp lệ.')
  }
  if (
    typeof raw.totalXp !== 'number' ||
    !Number.isSafeInteger(raw.totalXp) ||
    raw.totalXp < 0
  ) {
    throw new QuestValidationError('FORGED_RPG_PROFILE', 'totalXp không hợp lệ.')
  }

  const expectedOverall = computeOverallLevelFromXp(raw.totalXp)
  if (
    raw.overallLevel !== expectedOverall.overallLevel ||
    raw.currentLevelXp !== expectedOverall.currentLevelXp ||
    raw.nextLevelXpRequired !== expectedOverall.nextLevelXpRequired
  ) {
    throw new QuestValidationError(
      'FORGED_RPG_PROFILE',
      'Overall Level / XP của RPGProfile không khớp với công thức XP Engine.'
    )
  }

  if (!isPlainRecord(raw.skills)) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'Thiếu skills trong RPGProfile.')
  }
  let skillSumXp = 0
  for (const cat of ['study', 'tft', 'life'] as const) {
    const sk = raw.skills[cat]
    if (!isPlainRecord(sk) || sk.category !== cat) {
      throw new QuestValidationError('INVALID_RPG_PROFILE', `Skill "${cat}" không hợp lệ.`)
    }
    if (
      typeof sk.totalXp !== 'number' ||
      !Number.isSafeInteger(sk.totalXp) ||
      sk.totalXp < 0 ||
      typeof sk.questsCompleted !== 'number' ||
      !Number.isSafeInteger(sk.questsCompleted) ||
      sk.questsCompleted < 0
    ) {
      throw new QuestValidationError('FORGED_RPG_PROFILE', `Chỉ số skill "${cat}" không hợp lệ.`)
    }
    const expectedSkill = computeSkillLevelFromXp(sk.totalXp)
    if (
      sk.level !== expectedSkill.level ||
      sk.currentLevelXp !== expectedSkill.currentLevelXp ||
      sk.nextLevelXpRequired !== expectedSkill.nextLevelXpRequired
    ) {
      throw new QuestValidationError(
        'FORGED_RPG_PROFILE',
        `Cấp độ skill "${cat}" không khớp công thức XP Engine.`
      )
    }
    skillSumXp += sk.totalXp
  }

  if (skillSumXp !== raw.totalXp) {
    throw new QuestValidationError(
      'FORGED_RPG_PROFILE',
      'Tổng XP các skill không khớp với totalXp của RPGProfile.'
    )
  }

  if (
    typeof raw.completedQuestCount !== 'number' ||
    !Number.isSafeInteger(raw.completedQuestCount) ||
    raw.completedQuestCount < 0 ||
    typeof raw.ledgerEntryCount !== 'number' ||
    !Number.isSafeInteger(raw.ledgerEntryCount) ||
    raw.ledgerEntryCount < 0
  ) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'Bộ đếm hoàn thành/ledger không hợp lệ.')
  }
  if (raw.lastLedgerEntryId !== undefined && (typeof raw.lastLedgerEntryId !== 'string' || !raw.lastLedgerEntryId.trim())) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'lastLedgerEntryId không hợp lệ.')
  }
  if (typeof raw.ledgerDigest !== 'string' || !/^[0-9a-f]{64}$/.test(raw.ledgerDigest)) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'ledgerDigest không hợp lệ.')
  }
  if (typeof raw.updatedAt !== 'string' || !Number.isFinite(Date.parse(raw.updatedAt))) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'updatedAt RPGProfile không hợp lệ.')
  }
  if (raw.createdAt !== undefined && (typeof raw.createdAt !== 'string' || !Number.isFinite(Date.parse(raw.createdAt)))) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'createdAt RPGProfile không hợp lệ.')
  }
  if (raw.characterId !== undefined) {
    if (typeof raw.characterId !== 'string' || !/^[a-zA-Z0-9_-]{3,80}$/.test(raw.characterId)) {
      throw new QuestValidationError('INVALID_RPG_PROFILE', 'characterId không hợp lệ.')
    }
  }
  if (raw.displayName !== undefined) {
    if (typeof raw.displayName !== 'string') {
      throw new QuestValidationError('INVALID_RPG_PROFILE', 'displayName phải là chuỗi ký tự.')
    }
    assertCleanText(raw.displayName, 'Tên nhân vật', 1, 50)
  }
  if (raw.avatarConfig !== undefined) {
    if (
      !isPlainRecord(raw.avatarConfig) ||
      typeof raw.avatarConfig.style !== 'string' ||
      !VALID_AVATAR_STYLES.has(raw.avatarConfig.style) ||
      typeof raw.avatarConfig.accentFrame !== 'string' ||
      !VALID_ACCENT_FRAMES.has(raw.avatarConfig.accentFrame) ||
      Object.keys(raw.avatarConfig).length !== 2
    ) {
      throw new QuestValidationError('INVALID_RPG_PROFILE', 'avatarConfig không hợp lệ.')
    }
  }
  if (raw.equippedCosmetics !== undefined) {
    if (!isPlainRecord(raw.equippedCosmetics)) {
      throw new QuestValidationError('INVALID_RPG_PROFILE', 'equippedCosmetics phải là JSON object.')
    }
    for (const [k, v] of Object.entries(raw.equippedCosmetics)) {
      if (!ALLOWED_EQUIPPED_COSMETIC_KEYS.has(k)) {
        throw new QuestValidationError('INVALID_RPG_PROFILE', `Trường equippedCosmetics không hợp lệ: "${k}".`)
      }
      if (v === undefined) continue
      if (typeof v !== 'string') {
        throw new QuestValidationError('INVALID_RPG_PROFILE', `equippedCosmetics.${k} phải là string.`)
      }
      const expectedCategory =
        k === 'titleRewardId'
          ? 'character_title'
          : k === 'badgeRewardId'
            ? 'cosmetic_badge'
            : k === 'frameRewardId'
              ? 'profile_decoration'
              : 'visual_theme'
      if (!isCosmeticRewardCategoryMatch(v, expectedCategory)) {
        throw new QuestValidationError(
          'FORGED_RPG_PROFILE',
          `Phần thưởng trang bị "${v}" không tồn tại hoặc sai loại "${expectedCategory}".`
        )
      }
    }
  }

  if (!Array.isArray(raw.achievements)) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'achievements phải là mảng.')
  }
  for (const ach of raw.achievements) {
    if (
      !isPlainRecord(ach) ||
      ach.schemaVersion !== QUEST_DOMAIN_SCHEMA_VERSION ||
      typeof ach.achievementId !== 'string' ||
      !VALID_ACHIEVEMENT_IDS.has(ach.achievementId as AchievementId) ||
      typeof ach.title !== 'string' ||
      typeof ach.description !== 'string' ||
      (ach.domain !== 'overall' && !VALID_CATEGORIES.has(ach.domain as QuestCategory)) ||
      typeof ach.unlockedAt !== 'string' ||
      !Number.isFinite(Date.parse(ach.unlockedAt)) ||
      !isPlainRecord(ach.verifiedMetrics)
    ) {
      throw new QuestValidationError('INVALID_RPG_PROFILE', 'Phần tử achievement không hợp lệ.')
    }
  }

  if (!Array.isArray(raw.rewardUnlocks)) {
    throw new QuestValidationError('INVALID_RPG_PROFILE', 'rewardUnlocks phải là mảng.')
  }
  for (const rwd of raw.rewardUnlocks) {
    if (
      !isPlainRecord(rwd) ||
      rwd.schemaVersion !== QUEST_DOMAIN_SCHEMA_VERSION ||
      typeof rwd.ticketId !== 'string' ||
      !rwd.ticketId.trim() ||
      (rwd.triggerType !== 'level_up' && rwd.triggerType !== 'achievement') ||
      typeof rwd.triggerRef !== 'string' ||
      !rwd.triggerRef.trim() ||
      typeof rwd.title !== 'string' ||
      typeof rwd.unlockedAt !== 'string' ||
      !Number.isFinite(Date.parse(rwd.unlockedAt)) ||
      (rwd.status !== 'available' && rwd.status !== 'redeemed') ||
      (rwd.status === 'available' && rwd.redeemedAt !== undefined) ||
      (rwd.redeemedAt !== undefined &&
        (typeof rwd.redeemedAt !== 'string' || !Number.isFinite(Date.parse(rwd.redeemedAt)))) ||
      (rwd.selfConfirmedNote !== undefined && typeof rwd.selfConfirmedNote !== 'string')
    ) {
      throw new QuestValidationError('INVALID_RPG_PROFILE', 'Phần tử rewardUnlock không hợp lệ.')
    }
    if (typeof rwd.selfConfirmedNote === 'string') {
      assertCleanText(rwd.selfConfirmedNote, 'Ghi chú phần thưởng', 1, 200)
    }
  }
}

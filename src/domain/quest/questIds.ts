import { sha256HexSync } from './hashUtil'
import { isValidDeadlineString, QuestValidationError } from './questValidation'

export const DETERMINISTIC_QUEST_ID_PREFIX = 'qst_'
export const DETERMINISTIC_TASK_ID_PREFIX = 'tsk_q_'
export const DETERMINISTIC_XP_ENTRY_ID_PREFIX = 'xpe_'

function assertNonEmptyProposalId(proposalId: string): string {
  if (typeof proposalId !== 'string' || !proposalId.trim()) {
    throw new QuestValidationError(
      'INVALID_PROPOSAL_ID',
      'proposalId không hợp lệ để dẫn xuất ID tất định.'
    )
  }
  return proposalId.trim()
}

/**
 * Derive a full 256-bit (64 hex chars, total 68 chars <= 120) deterministic Quest ID from proposalId.
 */
export function deriveQuestIdFromProposalId(proposalId: string): string {
  const cleanId = assertNonEmptyProposalId(proposalId)
  return `${DETERMINISTIC_QUEST_ID_PREFIX}${sha256HexSync(`mylife:quest:v1:${cleanId}`)}`
}

/**
 * Derive a full 256-bit (64 hex chars, total 70 chars <= 100) deterministic Task ID from proposalId.
 * Separate namespace 'tsk_q_' avoids any overlap with random 'tsk_<uuid>' user tasks while
 * fitting strictly inside validateTaskItem() length bounds (<= 100 chars).
 */
export function deriveTaskIdFromProposalId(proposalId: string): string {
  const cleanId = assertNonEmptyProposalId(proposalId)
  return `${DETERMINISTIC_TASK_ID_PREFIX}${sha256HexSync(`mylife:task:v1:${cleanId}`)}`
}

/**
 * Derive a deterministic 68-char XP Ledger entry ID from questId so primary key
 * ['generation', 'id'] guarantees at most one completion XP entry per Quest.
 */
export function deriveXpEntryIdFromQuestId(questId: string): string {
  if (typeof questId !== 'string' || !questId.trim()) {
    throw new QuestValidationError(
      'INVALID_QUEST_ID',
      'questId không hợp lệ để dẫn xuất ID XP Ledger.'
    )
  }
  return `${DETERMINISTIC_XP_ENTRY_ID_PREFIX}${sha256HexSync(`mylife:xp:v1:${questId.trim()}`)}`
}

/**
 * C7: Normalize Quest suggestedDeadline (YYYY-MM-DD or ISO datetime) to strict YYYY-MM-DD
 * required by validateTaskItem() without weakening existing Task validators.
 */
export function normalizeQuestDeadlineToTaskDueDate(
  suggestedDeadline?: string
): string | undefined {
  if (suggestedDeadline === undefined) {
    return undefined
  }
  if (typeof suggestedDeadline !== 'string' || !isValidDeadlineString(suggestedDeadline)) {
    throw new QuestValidationError(
      'INVALID_DEADLINE',
      'suggestedDeadline của Quest không hợp lệ để chuyển thành dueDate.'
    )
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(suggestedDeadline)) {
    return suggestedDeadline
  }
  const parsedMs = Date.parse(suggestedDeadline)
  if (!Number.isFinite(parsedMs)) {
    throw new QuestValidationError(
      'INVALID_DEADLINE',
      'suggestedDeadline ISO timestamp không hợp lệ.'
    )
  }
  return new Date(parsedMs).toISOString().slice(0, 10)
}

import {
  acceptQuestProposal,
  deriveQuestIdFromProposalId,
  deriveTaskIdFromProposalId,
  editQuestProposal,
  normalizeQuestDeadlineToTaskDueDate,
  QuestLifecycleError,
  validateStoredQuestEntityPayload,
  validateStoredQuestProposalPayload,
  validateStoredQuestsModuleRecord,
  type EditProposalPatch,
  type Quest,
  type QuestProposal,
  type QuestTransitionRecord,
} from '../../domain/quest'
import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import {
  encryptRecord,
  type EncryptedRecordEnvelope,
  type RecordMetadata,
} from '../../services/encryption/cryptoService'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import { validateTaskItem } from '../../services/validation/validators'
import type { TaskItem, VaultMetadata } from '../../types/models'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from '../mutationGuard'
import { TASK_SCHEMA_VERSION } from '../taskService'
import { QUEST_PROPOSAL_MODULE, QUEST_PROPOSAL_SCHEMA_VERSION } from './questProposalService'

export const QUEST_ENTITY_SCHEMA_VERSION = 1

export type QuestApprovalConflictCode =
  | 'NEEDS_MANUAL_RECOVERY'
  | 'LINKED_RECORD_CONFLICT'
  | 'ALREADY_ACCEPTED_DIFFERENT_EDIT'
  | 'SESSION_INVALIDATED'

export class QuestApprovalConflictError extends Error {
  readonly code: QuestApprovalConflictCode

  constructor(code: QuestApprovalConflictCode, message: string) {
    super(message)
    this.name = 'QuestApprovalConflictError'
    this.code = code
  }
}

export type QuestApprovalInspectionStatus =
  | 'MISSING_PROPOSAL'
  | 'STAGING_CLEAN'
  | 'ACCEPTED_COMPLETE'
  | 'ACCEPTED_TASK_MISSING'
  | 'NEEDS_MANUAL_RECOVERY'
  | 'LINKED_RECORD_CONFLICT'
  | 'NON_ACCEPTABLE_STATUS'

export interface StoredAcceptedQuestProposal
  extends Omit<QuestProposal, 'status'> {
  readonly status: 'accepted'
}

export interface QuestApprovalInspection {
  status: QuestApprovalInspectionStatus
  recoveryCode: 'NEEDS_MANUAL_RECOVERY' | 'LINKED_RECORD_CONFLICT' | null
  proposalId: string
  questId: string
  linkedTaskId: string
  proposal: QuestProposal | StoredAcceptedQuestProposal | null
  quest: Quest | null
  task: TaskItem | null
  proposalEnvelopeUpdatedAt: string | null
  questEnvelopeUpdatedAt: string | null
  taskEnvelopeUpdatedAt: string | null
  reason: string
}

export interface AcceptQuestProposalParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  proposalId: string
  expectedGeneration: number
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  actor?: 'user'
  nowIso?: string
  editPatch?: EditProposalPatch
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}

export interface QuestApprovalResult {
  proposal: StoredAcceptedQuestProposal
  quest: Quest
  task: TaskItem
  vaultMeta: VaultMetadata
  proposalEnvelopeUpdatedAt: string
  questEnvelopeUpdatedAt: string
  taskEnvelopeUpdatedAt: string
  alreadyAccepted: boolean
}

export interface AcceptedQuestListResult {
  quests: Quest[]
  envelopeUpdatedAtById: Record<string, string>
}

function assertMandatoryApprovalGeneration(params: {
  expectedGeneration: number
}): number {
  const gen = assertProvidedExpectedGeneration(params)
  if (gen === undefined) {
    throw new Error('expectedGeneration là bắt buộc cho mọi thao tác duyệt Quest.')
  }
  return gen
}

function assertUserOnlyActor(actor: unknown): void {
  if (actor !== undefined && actor !== 'user') {
    throw new QuestLifecycleError(
      'AUTO_ACCEPT_FORBIDDEN',
      'Không cho phép AI hoặc hệ thống tự động chấp nhận Quest.'
    )
  }
}

function assertSessionStillActive(params: {
  vaultKey: CryptoKey | null | undefined
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}): CryptoKey {
  if (params.abortSignal?.aborted) {
    throw new QuestApprovalConflictError(
      'SESSION_INVALIDATED',
      'Thao tác chấp nhận Quest đã bị hủy do phiên làm việc thay đổi.'
    )
  }
  if (
    params.assertSessionActiveBeforeCommit &&
    !params.assertSessionActiveBeforeCommit()
  ) {
    throw new QuestApprovalConflictError(
      'SESSION_INVALIDATED',
      'Vault đã bị khóa hoặc chuyển phiên trong khi chuẩn bị chấp nhận Quest.'
    )
  }
  try {
    assertValidUnlockedVaultKey(params.vaultKey)
  } catch {
    throw new QuestApprovalConflictError(
      'SESSION_INVALIDATED',
      'Khóa Vault không còn mở khi xác nhận lưu Quest.'
    )
  }
  return params.vaultKey
}

function buildLinkedTaskItem(params: {
  linkedTaskId: string
  proposal: QuestProposal | StoredAcceptedQuestProposal
  createdAt: string
}): TaskItem {
  const dueDate = normalizeQuestDeadlineToTaskDueDate(
    params.proposal.suggestedDeadline
  )
  const notes = params.proposal.description.trim()
  const task: TaskItem = {
    id: params.linkedTaskId,
    title: params.proposal.title.trim(),
    ...(notes ? { notes } : {}),
    ...(dueDate ? { dueDate } : {}),
    completed: false,
    createdAt: params.createdAt,
    updatedAt: params.createdAt,
  }
  validateTaskItem(task)
  return task
}

function doesEditPatchMatchAcceptedQuest(
  patch: EditProposalPatch | undefined,
  quest: Quest
): boolean {
  if (!patch) return true
  if (patch.title !== undefined && patch.title.trim() !== quest.title) {
    return false
  }
  if (
    patch.description !== undefined &&
    patch.description.trim() !== quest.description
  ) {
    return false
  }
  if (patch.difficulty !== undefined && patch.difficulty !== quest.difficulty) {
    return false
  }
  if (patch.estMinutes !== undefined && patch.estMinutes !== quest.estMinutes) {
    return false
  }
  if (
    patch.suggestedDeadline !== undefined &&
    patch.suggestedDeadline !== quest.suggestedDeadline
  ) {
    return false
  }
  if (patch.acceptanceCriteriaTexts !== undefined) {
    const cleanTexts = patch.acceptanceCriteriaTexts.map((t) => t.trim())
    if (cleanTexts.length !== quest.acceptanceCriteria.length) {
      return false
    }
    for (let i = 0; i < cleanTexts.length; i += 1) {
      if (cleanTexts[i] !== quest.acceptanceCriteria[i].text) {
        return false
      }
    }
  }
  return true
}

/**
 * Inspect current Vault state across Proposal, Quest, and Task without mutating anything.
 * Implements C6 conservative evidence-based classification: ambiguous or mismatched states
 * are never auto-created or auto-deleted.
 */
export async function inspectQuestApprovalState(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  proposalId: string
}): Promise<QuestApprovalInspection> {
  assertValidUnlockedVaultKey(params.vaultKey)
  if (typeof params.proposalId !== 'string' || !params.proposalId.trim()) {
    throw new Error('proposalId không hợp lệ.')
  }
  const proposalId = params.proposalId.trim()
  const questId = deriveQuestIdFromProposalId(proposalId)
  const linkedTaskId = deriveTaskIdFromProposalId(proposalId)

  const [proposalEnv, questEnv, taskEnv] = await Promise.all([
    params.repository.getEnvelopeById(proposalId),
    params.repository.getEnvelopeById(questId),
    params.repository.getEnvelopeById(linkedTaskId),
  ])

  let proposal: QuestProposal | StoredAcceptedQuestProposal | null = null
  let proposalValid = true
  if (proposalEnv) {
    if (proposalEnv.module !== QUEST_PROPOSAL_MODULE) {
      proposalValid = false
    } else {
      try {
        const rec = await params.repository.getDecryptedRecordById<
          QuestProposal | StoredAcceptedQuestProposal
        >(params.vaultKey, proposalId)
        if (!rec) {
          proposalValid = false
        } else {
          validateStoredQuestProposalPayload(rec.data)
          if (rec.data.proposalId !== proposalId) {
            proposalValid = false
          } else {
            proposal = rec.data
          }
        }
      } catch {
        proposalValid = false
      }
    }
  }

  let quest: Quest | null = null
  let questValid = true
  if (questEnv) {
    if (questEnv.module !== QUEST_PROPOSAL_MODULE) {
      questValid = false
    } else {
      try {
        const rec = await params.repository.getDecryptedRecordById<Quest>(
          params.vaultKey,
          questId
        )
        if (!rec) {
          questValid = false
        } else {
          validateStoredQuestEntityPayload(rec.data)
          if (
            rec.data.id !== questId ||
            rec.data.sourceProposalId !== proposalId ||
            rec.data.linkedTaskId !== linkedTaskId
          ) {
            questValid = false
          } else {
            quest = rec.data
          }
        }
      } catch {
        questValid = false
      }
    }
  }

  let task: TaskItem | null = null
  let taskValid = true
  if (taskEnv) {
    if (taskEnv.module !== 'tasks') {
      taskValid = false
    } else {
      try {
        const rec = await params.repository.getDecryptedRecordById<TaskItem>(
          params.vaultKey,
          linkedTaskId
        )
        if (!rec) {
          taskValid = false
        } else {
          validateTaskItem(rec.data)
          if (rec.data.id !== linkedTaskId) {
            taskValid = false
          } else {
            task = rec.data
          }
        }
      } catch {
        taskValid = false
      }
    }
  }

  const base: Omit<QuestApprovalInspection, 'status' | 'recoveryCode' | 'reason'> = {
    proposalId,
    questId,
    linkedTaskId,
    proposal,
    quest,
    task,
    proposalEnvelopeUpdatedAt: proposalEnv?.updatedAt ?? null,
    questEnvelopeUpdatedAt: questEnv?.updatedAt ?? null,
    taskEnvelopeUpdatedAt: taskEnv?.updatedAt ?? null,
  }

  if (!proposalEnv) {
    if (questEnv || taskEnv) {
      return {
        ...base,
        status: 'LINKED_RECORD_CONFLICT',
        recoveryCode: 'LINKED_RECORD_CONFLICT',
        reason:
          'Không tìm thấy Quest Proposal nhưng ID Quest hoặc Task dẫn xuất đã tồn tại trong Vault.',
      }
    }
    return {
      ...base,
      status: 'MISSING_PROPOSAL',
      recoveryCode: null,
      reason: `Không tìm thấy Quest Proposal "${proposalId}".`,
    }
  }

  if (!proposalValid || !proposal) {
    return {
      ...base,
      status: 'NEEDS_MANUAL_RECOVERY',
      recoveryCode: 'NEEDS_MANUAL_RECOVERY',
      reason: 'Bản ghi Quest Proposal không hợp lệ hoặc không thuộc module quests.',
    }
  }

  if (!questValid || !taskValid) {
    return {
      ...base,
      status: 'LINKED_RECORD_CONFLICT',
      recoveryCode: 'LINKED_RECORD_CONFLICT',
      reason:
        'Bản ghi Quest hoặc Task mang ID dẫn xuất có module hoặc metadata liên kết không khớp.',
    }
  }

  if ((proposal.status as string) === 'accepted') {
    if (quest && task) {
      return {
        ...base,
        status: 'ACCEPTED_COMPLETE',
        recoveryCode: null,
        reason: 'Quest Proposal đã được chấp nhận đầy đủ cùng Quest và Task liên kết.',
      }
    }
    if (quest && !taskEnv) {
      return {
        ...base,
        status: 'ACCEPTED_TASK_MISSING',
        recoveryCode: 'NEEDS_MANUAL_RECOVERY',
        reason:
          'Quest đã được chấp nhận nhưng Task liên kết không còn tồn tại (có thể đã bị xóa bởi người dùng hoặc thiếu trong bản khôi phục). Không tự động tạo lại Task.',
      }
    }
    return {
      ...base,
      status: 'NEEDS_MANUAL_RECOVERY',
      recoveryCode: 'NEEDS_MANUAL_RECOVERY',
      reason:
        'Quest Proposal ở trạng thái accepted nhưng thiếu thực thể Quest tương ứng. Cần phục hồi thủ công, giữ nguyên dữ liệu hiện có.',
    }
  }

  if (questEnv || taskEnv) {
    return {
      ...base,
      status: 'LINKED_RECORD_CONFLICT',
      recoveryCode: 'LINKED_RECORD_CONFLICT',
      reason:
        `Quest Proposal đang ở trạng thái "${proposal.status}" nhưng đã tồn tại bản ghi trùng ID Quest/Task trong Vault. Giữ nguyên dữ liệu hiện có.`,
    }
  }

  if (proposal.status === 'pending_approval' || proposal.status === 'edited') {
    return {
      ...base,
      status: 'STAGING_CLEAN',
      recoveryCode: null,
      reason: 'Proposal sẵn sàng để người dùng xem xét và chấp nhận.',
    }
  }

  return {
    ...base,
    status: 'NON_ACCEPTABLE_STATUS',
    recoveryCode: null,
    reason: `Proposal đang ở trạng thái "${proposal.status}" và chưa thể chấp nhận trực tiếp.`,
  }
}

/**
 * List accepted/active Quests stored inside module 'quests' without exposing Proposals.
 */
export async function listAcceptedQuestsWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<AcceptedQuestListResult> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<unknown>(
    params.vaultKey,
    QUEST_PROPOSAL_MODULE
  )
  const quests: Quest[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}

  for (const item of records) {
    validateStoredQuestsModuleRecord(item.metadata.id, item.data)
    if (!item.data || typeof item.data !== 'object' || !('id' in item.data)) {
      continue
    }
    const quest = item.data as Quest
    quests.push(quest)
    envelopeUpdatedAtById[quest.id] = item.metadata.updatedAt
  }

  quests.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { quests, envelopeUpdatedAtById }
}

function buildAlreadyAcceptedResult(params: {
  inspection: QuestApprovalInspection
  vaultMeta: VaultMetadata
  editPatch?: EditProposalPatch
}): QuestApprovalResult {
  const { proposal, quest, task } = params.inspection
  if (
    !proposal ||
    !quest ||
    !task ||
    !params.inspection.proposalEnvelopeUpdatedAt ||
    !params.inspection.questEnvelopeUpdatedAt ||
    !params.inspection.taskEnvelopeUpdatedAt
  ) {
    throw new QuestApprovalConflictError(
      'NEEDS_MANUAL_RECOVERY',
      'Không đủ bằng chứng liên kết để xác nhận trạng thái đã chấp nhận.'
    )
  }
  if (!doesEditPatchMatchAcceptedQuest(params.editPatch, quest)) {
    throw new QuestApprovalConflictError(
      'ALREADY_ACCEPTED_DIFFERENT_EDIT',
      'Quest Proposal này đã được chấp nhận trước đó với nội dung khác. Không thể ghi đè âm thầm.'
    )
  }
  return {
    proposal: proposal as StoredAcceptedQuestProposal,
    quest,
    task,
    vaultMeta: params.vaultMeta,
    proposalEnvelopeUpdatedAt: params.inspection.proposalEnvelopeUpdatedAt,
    questEnvelopeUpdatedAt: params.inspection.questEnvelopeUpdatedAt,
    taskEnvelopeUpdatedAt: params.inspection.taskEnvelopeUpdatedAt,
    alreadyAccepted: true,
  }
}

function throwForInspectionConflict(inspection: QuestApprovalInspection): never {
  if (inspection.status === 'MISSING_PROPOSAL') {
    throw new Error(inspection.reason)
  }
  if (
    inspection.status === 'ACCEPTED_TASK_MISSING' ||
    inspection.status === 'NEEDS_MANUAL_RECOVERY'
  ) {
    throw new QuestApprovalConflictError('NEEDS_MANUAL_RECOVERY', inspection.reason)
  }
  if (inspection.status === 'LINKED_RECORD_CONFLICT') {
    throw new QuestApprovalConflictError('LINKED_RECORD_CONFLICT', inspection.reason)
  }
  throw new Error(inspection.reason)
}

/**
 * User-only atomic Quest Approval (optionally combined with an inline EditProposalPatch).
 * Persists QuestProposal('accepted') + Quest('accepted') + TaskItem in ONE atomic
 * IndexedDB / InMemory transaction with Generation Guard, per-record CAS, full SHA-256 IDs,
 * and post-WebCrypto session validation (C1-C7).
 */
export async function acceptQuestProposalRecord(
  params: AcceptQuestProposalParams
): Promise<QuestApprovalResult> {
  assertUserOnlyActor(params.actor)
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertMandatoryApprovalGeneration(params)

  const initialMeta = await params.repository.getVaultMetadata()
  if (!initialMeta || initialMeta.activeGeneration !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
      'GENERATION_MISMATCH'
    )
  }

  const inspection = await inspectQuestApprovalState({
    vaultKey: params.vaultKey,
    repository: params.repository,
    proposalId: params.proposalId,
  })

  if (inspection.status === 'ACCEPTED_COMPLETE') {
    return buildAlreadyAcceptedResult({
      inspection,
      vaultMeta: initialMeta,
      editPatch: params.editPatch,
    })
  }
  if (inspection.status !== 'STAGING_CLEAN' && inspection.status !== 'NON_ACCEPTABLE_STATUS') {
    throwForInspectionConflict(inspection)
  }

  const proposalRecord = await params.repository.getDecryptedRecordById<QuestProposal>(
    params.vaultKey,
    inspection.proposalId
  )
  if (!proposalRecord || proposalRecord.metadata.module !== QUEST_PROPOSAL_MODULE) {
    throw new Error(`Không tìm thấy Quest Proposal "${inspection.proposalId}".`)
  }
  const currentProposal = proposalRecord.data
  if (proposalRecord.metadata.generation !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
      'GENERATION_MISMATCH'
    )
  }

  const expectedEnvelopeUpdatedAt =
    params.expectedEnvelopeUpdatedAt ?? proposalRecord.metadata.updatedAt
  if (
    (params.expectedUpdatedAt !== undefined &&
      currentProposal.updatedAt !== params.expectedUpdatedAt) ||
    proposalRecord.metadata.updatedAt !== expectedEnvelopeUpdatedAt
  ) {
    throw new MutationConflictError(
      'Quest Proposal này đã được cập nhật ở nơi khác. Hãy tải lại trạng thái mới nhất.',
      'ENVELOPE_CONFLICT'
    )
  }

  // Domain lifecycle checks (rejects non-acceptable statuses such as deferred/rejected/expired)
  const baseNowIso = params.nowIso ?? new Date().toISOString()
  let workingProposal = currentProposal
  let workingNowIso =
    Date.parse(baseNowIso) > Date.parse(currentProposal.updatedAt)
      ? baseNowIso
      : nextMonotonicIsoTimestamp(currentProposal.updatedAt)

  if (params.editPatch) {
    workingProposal = editQuestProposal({
      proposal: currentProposal,
      patch: params.editPatch,
      actor: 'user',
      nowIso: workingNowIso,
    })
    workingNowIso = nextMonotonicIsoTimestamp(workingNowIso)
  }

  const questEntity = acceptQuestProposal({
    proposal: workingProposal,
    questId: inspection.questId,
    linkedTaskId: inspection.linkedTaskId,
    actor: 'user',
    nowIso: workingNowIso,
  })

  const acceptTransition: QuestTransitionRecord = {
    from: workingProposal.status,
    to: 'accepted',
    actor: 'user',
    reasonCode: 'USER_ACCEPTED_PROPOSAL',
    at: workingNowIso,
  }
  const acceptedProposal: StoredAcceptedQuestProposal = {
    ...workingProposal,
    status: 'accepted',
    updatedAt: workingNowIso,
    transitionHistory: [...workingProposal.transitionHistory, acceptTransition],
  }

  const linkedTask = buildLinkedTaskItem({
    linkedTaskId: inspection.linkedTaskId,
    proposal: acceptedProposal,
    createdAt: workingNowIso,
  })

  const rawAcceptedProposal: unknown = acceptedProposal
  validateStoredQuestProposalPayload(rawAcceptedProposal)
  validateStoredQuestEntityPayload(questEntity)
  validateTaskItem(linkedTask)

  // Encrypt all 3 envelopes outside the IndexedDB transaction (C1)
  const nextProposalEnvUpdatedAt = nextMonotonicIsoTimestamp(
    proposalRecord.metadata.updatedAt
  )
  const proposalMeta: RecordMetadata = {
    id: acceptedProposal.proposalId,
    module: QUEST_PROPOSAL_MODULE,
    schemaVersion: QUEST_PROPOSAL_SCHEMA_VERSION,
    generation: expectedGeneration,
    createdAt: proposalRecord.metadata.createdAt,
    updatedAt: nextProposalEnvUpdatedAt,
  }
  const questMeta: RecordMetadata = {
    id: questEntity.id,
    module: QUEST_PROPOSAL_MODULE,
    schemaVersion: QUEST_ENTITY_SCHEMA_VERSION,
    generation: expectedGeneration,
    createdAt: workingNowIso,
    updatedAt: workingNowIso,
  }
  const taskMeta: RecordMetadata = {
    id: linkedTask.id,
    module: 'tasks',
    schemaVersion: TASK_SCHEMA_VERSION,
    generation: expectedGeneration,
    createdAt: workingNowIso,
    updatedAt: workingNowIso,
  }

  const [proposalEnvelope, questEnvelope, taskEnvelope]: [
    EncryptedRecordEnvelope,
    EncryptedRecordEnvelope,
    EncryptedRecordEnvelope,
  ] = await Promise.all([
    encryptRecord(params.vaultKey, proposalMeta, acceptedProposal),
    encryptRecord(params.vaultKey, questMeta, questEntity),
    encryptRecord(params.vaultKey, taskMeta, linkedTask),
  ])

  // C3: Re-verify Vault session/lock state immediately after WebCrypto and before commit tx
  assertSessionStillActive(params)

  try {
    const nextVaultMeta = await params.repository.commitEncryptedMutationBatch({
      expectedGeneration,
      updates: [
        {
          envelope: proposalEnvelope,
          expectedEnvelopeUpdatedAt,
        },
      ],
      creates: [questEnvelope, taskEnvelope],
    })

    return {
      proposal: acceptedProposal,
      quest: questEntity,
      task: linkedTask,
      vaultMeta: nextVaultMeta,
      proposalEnvelopeUpdatedAt: proposalEnvelope.updatedAt,
      questEnvelopeUpdatedAt: questEnvelope.updatedAt,
      taskEnvelopeUpdatedAt: taskEnvelope.updatedAt,
      alreadyAccepted: false,
    }
  } catch (err) {
    if (
      err instanceof MutationConflictError &&
      err.code === 'GENERATION_MISMATCH'
    ) {
      throw err
    }

    if (
      err instanceof MutationConflictError &&
      (err.code === 'ENVELOPE_CONFLICT' || err.code === 'ALREADY_EXISTS')
    ) {
      // Inspect current DB safely to distinguish concurrent/lost-response Accept from true conflict
      const activeKey = assertSessionStillActive(params)
      const latestMeta = await params.repository.getVaultMetadata()
      if (!latestMeta || latestMeta.activeGeneration !== expectedGeneration) {
        throw new MutationConflictError(
          'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
          'GENERATION_MISMATCH'
        )
      }
      const postConflict = await inspectQuestApprovalState({
        vaultKey: activeKey,
        repository: params.repository,
        proposalId: inspection.proposalId,
      })
      if (postConflict.status === 'ACCEPTED_COMPLETE') {
        return buildAlreadyAcceptedResult({
          inspection: postConflict,
          vaultMeta: latestMeta,
          editPatch: params.editPatch,
        })
      }
      if (
        postConflict.status === 'LINKED_RECORD_CONFLICT' ||
        postConflict.status === 'ACCEPTED_TASK_MISSING' ||
        postConflict.status === 'NEEDS_MANUAL_RECOVERY'
      ) {
        throwForInspectionConflict(postConflict)
      }
      throw err
    }

    throw err
  }
}

export async function editAndAcceptQuestProposalRecord(
  params: Omit<AcceptQuestProposalParams, 'editPatch'> & {
    patch: EditProposalPatch
  }
): Promise<QuestApprovalResult> {
  return acceptQuestProposalRecord({
    ...params,
    editPatch: params.patch,
  })
}

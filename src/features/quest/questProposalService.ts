import {
  buildValidatedQuestProposal,
  cancelProposal,
  deferQuestProposal,
  editQuestProposal,
  expireQuestOrProposal,
  presentProposalToUser,
  QuestLifecycleError,
  rejectQuestProposal,
  reopenDeferredProposal,
  validateStoredQuestProposalPayload,
  validateStoredQuestsModuleRecord,
  type EditProposalPatch,
  type QuestLifecycleStatus,
  type QuestProposal,
  type QuestProposalStatus,
} from '../../domain/quest'
import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import { decryptRecord, encryptRecord } from '../../services/encryption/cryptoService'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import type { VaultMetadata } from '../../types/models'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from '../mutationGuard'

export const QUEST_PROPOSAL_MODULE = 'quests' as const
export const QUEST_PROPOSAL_SCHEMA_VERSION = 1
export const DEFAULT_MAX_PENDING_PROPOSALS = 3
export const DEFAULT_MAX_PROPOSALS_PER_DAY = 3
const MAX_STAGE_REVISION_RETRIES = 6

const ACTIVE_STAGED_STATUSES: ReadonlySet<QuestProposalStatus> = new Set([
  'generated',
  'pending_approval',
  'edited',
  'deferred',
])

export class QuestQuotaExceededError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'QuestQuotaExceededError'
    this.code = code
  }
}

function assertMandatoryGeneration(params: { expectedGeneration: number }): number {
  const gen = assertProvidedExpectedGeneration(params)
  if (gen === undefined) {
    throw new Error('expectedGeneration là bắt buộc cho mọi thao tác ghi Quest Proposal.')
  }
  return gen
}

function sortQuestProposals(proposals: QuestProposal[]): QuestProposal[] {
  const rank = (status: QuestLifecycleStatus): number => {
    if (status === 'pending_approval' || status === 'edited') return 0
    if (status === 'deferred') return 1
    if (status === 'generated') return 2
    return 3
  }
  return [...proposals].sort((a, b) => {
    const rDiff = rank(a.status) - rank(b.status)
    if (rDiff !== 0) return rDiff
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

export interface QuestProposalListResult {
  proposals: QuestProposal[]
  envelopeUpdatedAtById: Record<string, string>
}

export async function listQuestProposalsWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  status?: QuestLifecycleStatus
  statuses?: readonly QuestLifecycleStatus[]
}): Promise<QuestProposalListResult> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<unknown>(
    params.vaultKey,
    QUEST_PROPOSAL_MODULE
  )

  const filterSet = params.statuses
    ? new Set<QuestLifecycleStatus>(params.statuses)
    : params.status
      ? new Set<QuestLifecycleStatus>([params.status])
      : null

  const proposals: QuestProposal[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}

  for (const item of records) {
    validateStoredQuestsModuleRecord(item.metadata.id, item.data)
    if (!item.data || typeof item.data !== 'object' || !('proposalId' in item.data)) {
      continue
    }
    const proposal = item.data as QuestProposal
    if (filterSet && !filterSet.has(proposal.status)) {
      continue
    }
    proposals.push(proposal)
    envelopeUpdatedAtById[proposal.proposalId] = item.metadata.updatedAt
  }

  return {
    proposals: sortQuestProposals(proposals),
    envelopeUpdatedAtById,
  }
}

export async function getQuestProposalById(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  proposalId: string
}): Promise<{ proposal: QuestProposal; envelopeUpdatedAt: string } | null> {
  assertValidUnlockedVaultKey(params.vaultKey)
  if (typeof params.proposalId !== 'string' || !params.proposalId.trim()) {
    throw new Error('proposalId không hợp lệ.')
  }
  const record = await params.repository.getDecryptedRecordById<QuestProposal>(
    params.vaultKey,
    params.proposalId.trim()
  )
  if (!record) return null
  if (record.metadata.module !== QUEST_PROPOSAL_MODULE) {
    throw new Error('Bản ghi không thuộc module quests.')
  }
  validateStoredQuestProposalPayload(record.data)
  if (record.data.proposalId !== record.metadata.id) {
    throw new Error('QuestProposal.proposalId không khớp với ID của vỏ bản ghi.')
  }
  return {
    proposal: record.data,
    envelopeUpdatedAt: record.metadata.updatedAt,
  }
}

export interface StageQuestProposalParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  rawProposal: unknown
  expectedGeneration: number
  nowIso?: string
  maxPendingBacklog?: number
  maxPerDay?: number
}

export async function stageQuestProposal(params: StageQuestProposalParams): Promise<{
  proposal: QuestProposal
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
  deduplicated: boolean
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertMandatoryGeneration(params)
  const preMeta = await params.repository.getVaultMetadata()
  if (!preMeta || preMeta.activeGeneration !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
    )
  }

  const nowIso = params.nowIso ?? new Date().toISOString()

  // Step 1: Strictly validate untrusted AI/rule proposal via AI-4.1 domain validator
  const generated = buildValidatedQuestProposal(params.rawProposal, {
    referenceNowIso: nowIso,
  })
  // Step 2: Transition cleanly to staging state 'pending_approval' (never auto-accept, never create Task)
  const staged = presentProposalToUser({ proposal: generated, nowIso })
  validateStoredQuestProposalPayload(staged)

  const maxPending = Math.max(1, Math.min(5, params.maxPendingBacklog ?? DEFAULT_MAX_PENDING_PROPOSALS))
  const maxDaily = Math.max(1, Math.min(5, params.maxPerDay ?? DEFAULT_MAX_PROPOSALS_PER_DAY))
  const datePrefix = nowIso.slice(0, 10)

  for (let attempt = 0; attempt <= MAX_STAGE_REVISION_RETRIES; attempt += 1) {
    // Atomic consistent snapshot of VaultMetadata.currentRevision + all active envelopes
    const snapshot = await params.repository.getConsistentBackupSnapshot()
    if (snapshot.activeGeneration !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
        'GENERATION_MISMATCH'
      )
    }

    const existingProposals: QuestProposal[] = []
    const envelopeUpdatedAtById: Record<string, string> = {}
    for (const env of snapshot.envelopes) {
      if (env.module !== QUEST_PROPOSAL_MODULE || env.generation !== snapshot.activeGeneration) {
        continue
      }
      const decrypted = await decryptRecord<unknown>(params.vaultKey, env)
      validateStoredQuestsModuleRecord(decrypted.metadata.id, decrypted.data)
      if (!decrypted.data || typeof decrypted.data !== 'object' || !('proposalId' in decrypted.data)) {
        continue
      }
      const proposal = decrypted.data as QuestProposal
      existingProposals.push(proposal)
      envelopeUpdatedAtById[proposal.proposalId] = decrypted.metadata.updatedAt
    }

    // Step 3: Check idempotency by both proposalId and source.idempotencyKey BEFORE enforcing quota
    const duplicate = existingProposals.find(
      (p) =>
        p.proposalId === staged.proposalId ||
        p.source.idempotencyKey === staged.source.idempotencyKey
    )
    if (duplicate) {
      return {
        proposal: duplicate,
        vaultMeta: snapshot.vaultMeta,
        envelopeUpdatedAt: envelopeUpdatedAtById[duplicate.proposalId],
        deduplicated: true,
      }
    }

    // Step 4: Enforce AI-4 staging limits (pending backlog cap & daily creation cap)
    const activeBacklogCount = existingProposals.filter((p) =>
      ACTIVE_STAGED_STATUSES.has(p.status)
    ).length
    if (activeBacklogCount >= maxPending) {
      throw new QuestQuotaExceededError(
        'PENDING_BACKLOG_FULL',
        `Đã đạt giới hạn tối đa ${maxPending} Quest Proposal đang chờ xử lý.`
      )
    }

    const createdTodayCount = existingProposals.filter(
      (p) => p.createdAt.slice(0, 10) === datePrefix
    ).length
    if (createdTodayCount >= maxDaily) {
      throw new QuestQuotaExceededError(
        'DAILY_PROPOSAL_QUOTA_REACHED',
        `Đã đạt giới hạn tối đa ${maxDaily} Quest Proposal mới trong ngày ${datePrefix}.`
      )
    }

    // Step 5: Encrypt outside tx, then commit with atomic currentRevision CAS + Generation Guard
    const envelope = await encryptRecord(
      params.vaultKey,
      {
        id: staged.proposalId,
        module: QUEST_PROPOSAL_MODULE,
        schemaVersion: QUEST_PROPOSAL_SCHEMA_VERSION,
        generation: expectedGeneration,
        createdAt: staged.createdAt,
        updatedAt: staged.updatedAt,
      },
      staged
    )

    try {
      const nextVaultMeta = await params.repository.commitEncryptedMutationBatch({
        expectedGeneration,
        expectedCurrentRevision: snapshot.vaultMeta.currentRevision,
        updates: [],
        creates: [envelope],
      })
      return {
        proposal: staged,
        vaultMeta: nextVaultMeta,
        envelopeUpdatedAt: envelope.updatedAt,
        deduplicated: false,
      }
    } catch (err) {
      const retryableConflict =
        err instanceof MutationConflictError &&
        (err.code === 'ENVELOPE_CONFLICT' || err.code === 'ALREADY_EXISTS')
      if (!retryableConflict || attempt === MAX_STAGE_REVISION_RETRIES) {
        throw err
      }
    }
  }

  throw new MutationConflictError(
    'Xung đột ghi đồng thời khi lưu Quest Proposal. Vui lòng thử lại.',
    'ENVELOPE_CONFLICT'
  )
}

interface ProposalMutationBaseParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  proposalId: string
  expectedGeneration: number
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  nowIso?: string
}

async function commitProposalTransition(
  params: ProposalMutationBaseParams,
  applyTransition: (current: QuestProposal, monotonicIso: string) => QuestProposal
): Promise<{
  proposal: QuestProposal
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertMandatoryGeneration(params)

  const vaultMeta = await params.repository.getVaultMetadata()
  if (!vaultMeta || vaultMeta.activeGeneration !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
    )
  }

  const record = await params.repository.getDecryptedRecordById<QuestProposal>(
    params.vaultKey,
    params.proposalId
  )
  if (!record || record.metadata.module !== QUEST_PROPOSAL_MODULE) {
    throw new Error(`Không tìm thấy Quest Proposal "${params.proposalId}".`)
  }
  validateStoredQuestProposalPayload(record.data)

  if (record.metadata.generation !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
    )
  }

  // CAS version checks before transition
  if (
    (params.expectedUpdatedAt !== undefined &&
      record.data.updatedAt !== params.expectedUpdatedAt) ||
    (params.expectedEnvelopeUpdatedAt !== undefined &&
      record.metadata.updatedAt !== params.expectedEnvelopeUpdatedAt)
  ) {
    throw new MutationConflictError(
      'Quest Proposal này đã được cập nhật ở nơi khác. Hãy tải lại trạng thái mới nhất.'
    )
  }

  // Prevent stale timestamp overwrite if caller explicitly supplies an older updatedAt timestamp
  const candidateNow =
    params.nowIso && Date.parse(params.nowIso) > Date.parse(record.data.updatedAt)
      ? params.nowIso
      : nextMonotonicIsoTimestamp(record.data.updatedAt)

  const nextProposal = applyTransition(record.data, candidateNow)

  // AI-4.2 guard: staging repository must NEVER write accepted/in_progress/completed states
  const statusStr = nextProposal.status as string
  if (statusStr === 'accepted' || statusStr === 'in_progress' || statusStr === 'completed') {
    throw new QuestLifecycleError(
      'APPROVAL_NOT_ENABLED_IN_STAGING',
      'Phase AI-4.2 chỉ quản lý staging proposal; không tự chấp nhận hoặc tạo Task.'
    )
  }

  validateStoredQuestProposalPayload(nextProposal)

  const updated = await params.repository.updateEncryptedRecord<QuestProposal>(
    params.vaultKey,
    {
      id: nextProposal.proposalId,
      module: QUEST_PROPOSAL_MODULE,
      schemaVersion: QUEST_PROPOSAL_SCHEMA_VERSION,
      data: nextProposal,
      expectedEnvelopeUpdatedAt:
        params.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
      expectedGeneration,
    }
  )

  return {
    proposal: nextProposal,
    vaultMeta: updated.vaultMeta,
    envelopeUpdatedAt: updated.envelope.updatedAt,
  }
}

export async function editStagedQuestProposal(
  params: ProposalMutationBaseParams & { patch: EditProposalPatch }
): Promise<{
  proposal: QuestProposal
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  return commitProposalTransition(params, (current, iso) =>
    editQuestProposal({
      proposal: current,
      patch: params.patch,
      actor: 'user',
      nowIso: iso,
    })
  )
}

export async function rejectQuestProposalRecord(
  params: ProposalMutationBaseParams & { reasonCode?: string; note?: string }
): Promise<{
  proposal: QuestProposal
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  return commitProposalTransition(params, (current, iso) =>
    rejectQuestProposal({
      proposal: current,
      reasonCode: params.reasonCode,
      note: params.note,
      nowIso: iso,
    })
  )
}

export async function deferQuestProposalRecord(
  params: ProposalMutationBaseParams & { actor?: 'user' | 'system'; reasonCode?: string }
): Promise<{
  proposal: QuestProposal
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  return commitProposalTransition(params, (current, iso) =>
    deferQuestProposal({
      proposal: current,
      actor: params.actor ?? 'user',
      reasonCode: params.reasonCode ?? 'USER_DEFERRED',
      nowIso: iso,
    })
  )
}

export async function reopenDeferredQuestProposalRecord(
  params: ProposalMutationBaseParams
): Promise<{
  proposal: QuestProposal
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  return commitProposalTransition(params, (current, iso) =>
    reopenDeferredProposal({
      proposal: current,
      nowIso: iso,
    })
  )
}

export async function markQuestProposalExpired(
  params: ProposalMutationBaseParams
): Promise<{
  proposal: QuestProposal
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  return commitProposalTransition(params, (current, iso) =>
    expireQuestOrProposal({
      item: current,
      nowIso: iso,
    })
  )
}

export async function cancelQuestProposalRecord(
  params: ProposalMutationBaseParams & {
    actor: 'user' | 'security_guard'
    reasonCode: string
  }
): Promise<{
  proposal: QuestProposal
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  return commitProposalTransition(params, (current, iso) =>
    cancelProposal({
      proposal: current,
      actor: params.actor,
      reasonCode: params.reasonCode,
      nowIso: iso,
    })
  )
}

export async function expireOverdueQuestProposals(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
  nowIso?: string
}): Promise<{ expiredIds: string[]; keptHistoryCount: number }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertMandatoryGeneration(params)
  const nowIso = params.nowIso ?? new Date().toISOString()
  const nowMs = Date.parse(nowIso)
  const nowDateKey = nowIso.slice(0, 10)

  const list = await listQuestProposalsWithEnvelopeMeta({
    vaultKey: params.vaultKey,
    repository: params.repository,
  })

  const expiredIds: string[] = []
  for (const proposal of list.proposals) {
    if (!ACTIVE_STAGED_STATUSES.has(proposal.status)) {
      continue
    }
    const isPastExpiresAt =
      typeof proposal.expiresAt === 'string' && Date.parse(proposal.expiresAt) <= nowMs
    const isPastDeadline =
      typeof proposal.suggestedDeadline === 'string' &&
      (proposal.suggestedDeadline.length === 10
        ? proposal.suggestedDeadline < nowDateKey
        : Date.parse(proposal.suggestedDeadline) <= nowMs)

    if (isPastExpiresAt || isPastDeadline) {
      await markQuestProposalExpired({
        vaultKey: params.vaultKey,
        repository: params.repository,
        proposalId: proposal.proposalId,
        expectedGeneration,
        expectedUpdatedAt: proposal.updatedAt,
        expectedEnvelopeUpdatedAt: list.envelopeUpdatedAtById[proposal.proposalId],
        nowIso,
      })
      expiredIds.push(proposal.proposalId)
    }
  }

  const after = await listQuestProposalsWithEnvelopeMeta({
    vaultKey: params.vaultKey,
    repository: params.repository,
  })
  return {
    expiredIds,
    keptHistoryCount: after.proposals.filter((p) => p.status === 'expired').length,
  }
}

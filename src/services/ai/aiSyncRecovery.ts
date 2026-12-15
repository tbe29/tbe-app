/**
 * MyLife — Phase AI-6.9: Hardened Data Sync & Recovery Contracts
 *
 * Audits and enforces local-first sync contracts between Vault and synthetic Cloud projections:
 * - Zero Finance / Journal / VaultKey / API secret fields in any outbound envelope.
 * - Routes inbound AI Quest suggestions strictly through Quest Master staging (`pending_approval`),
 *   never auto-creating Tasks or granting XP directly.
 * - Atomic `expectedGeneration` + CAS + Tombstone preservation + idempotent checkpoint recovery.
 */

import { XP_FORMULA_VERSION, type QuestCategory, type QuestDifficulty } from '../../domain/quest'
import { listGoalsWithEnvelopeMeta } from '../../features/goalService'
import { listHabitsWithEnvelopeMeta } from '../../features/habitService'
import { MutationConflictError } from '../../features/mutationGuard'
import { stageQuestProposal } from '../../features/quest/questProposalService'
import { listStudyNotesWithEnvelopeMeta } from '../../features/studyNoteService'
import { listTasksWithEnvelopeMeta } from '../../features/taskService'
import { assertValidUnlockedVaultKey } from '../backup/backupService'
import { AI_CLOUD_WORKSPACE_ENABLED } from '../aiSync/featureFlag'
import type { CloudPullQuestItem, PushSyncEnvelope, SyncTombstoneItem } from '../aiSync/syncTypes'
import type { VaultRepository } from '../storage/vaultRepository'
import { AiPipelineError } from './aiContracts'

const FORBIDDEN_ENVELOPE_TOKENS: readonly string[] = [
  'vaultkey',
  'backupkey',
  'financemodelversion',
  'livingopeningbalance',
  'savingsopeningbalance',
  'journalentry',
  'refresh_token',
  'access_token',
  'aiza',
]

export interface SyncRecoveryCheckpoint {
  schemaVersion: 1
  syncEpoch: number
  lastPushedGeneration: number
  lastPushedRevision: number
  lastAppliedCloudSeq: number
  stagedProposalIdByCloudQuestId: Record<string, string>
  tombstoneCloudQuestIds: string[]
  pendingRetryCloudSeqs: number[]
}

export function createInitialSyncCheckpoint(): SyncRecoveryCheckpoint {
  return {
    schemaVersion: 1,
    syncEpoch: 1,
    lastPushedGeneration: 0,
    lastPushedRevision: 0,
    lastAppliedCloudSeq: 0,
    stagedProposalIdByCloudQuestId: {},
    tombstoneCloudQuestIds: [],
    pendingRetryCloudSeqs: [],
  }
}

export function assertPushEnvelopeSafeForAi(envelope: PushSyncEnvelope): void {
  if (envelope.synthetic !== true) {
    throw new AiPipelineError({
      code: 'SYNTHETIC_REQUIRED',
      category: 'safety_blocked',
      message: 'Sync envelope phải có synthetic: true trước khi đi qua AI boundary.',
    })
  }
  for (const scope of envelope.grantedScopes) {
    const clean = String(scope).trim().toLowerCase()
    if (clean === 'finance' || clean === 'journal') {
      throw new AiPipelineError({
        code: 'PROTECTED_MODULE_FORBIDDEN',
        category: 'permission_denied',
        message: `Phạm vi "${scope}" bị cấm đồng bộ ra AI.`,
      })
    }
  }
  const serialized = JSON.stringify(envelope).toLowerCase()
  for (const token of FORBIDDEN_ENVELOPE_TOKENS) {
    if (serialized.includes(token)) {
      throw new AiPipelineError({
        code: 'SENSITIVE_TOKEN_IN_SYNC_ENVELOPE',
        category: 'safety_blocked',
        message: 'Phát hiện khóa/tín hiệu nhạy cảm trong Sync envelope; đã chặn xuất.',
      })
    }
  }
}

export function mapCloudDifficultyToDomain(raw: 'easy' | 'medium' | 'hard'): QuestDifficulty {
  if (raw === 'medium') return 'normal'
  return raw
}

export async function stageInboundCloudQuestsSafely(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
  items: ReadonlyArray<CloudPullQuestItem>
  checkpoint: SyncRecoveryCheckpoint
  allowWhenCloudFlagOff?: boolean
  assertSessionStillActive?: () => boolean
}): Promise<{
  stagedResults: Array<{ cloudQuestId: string; status: 'staged' | 'deduplicated' | 'tombstoned' | 'conflict'; proposalId?: string }>
  nextCheckpoint: SyncRecoveryCheckpoint
}> {
  if (!AI_CLOUD_WORKSPACE_ENABLED && !params.allowWhenCloudFlagOff) {
    throw new AiPipelineError({
      code: 'CLOUD_WORKSPACE_DISABLED',
      category: 'permission_denied',
      message: 'Cloud Workspace đang tắt (AI_CLOUD_WORKSPACE_ENABLED = false).',
    })
  }
  assertValidUnlockedVaultKey(params.vaultKey)

  const initialMeta = await params.repository.getVaultMetadata()
  if (!initialMeta || initialMeta.activeGeneration !== params.expectedGeneration) {
    throw new MutationConflictError('Xung đột generation Vault trước khi staging đề xuất đồng bộ.')
  }

  const tombstoneSet = new Set(params.checkpoint.tombstoneCloudQuestIds)
  const mappedIds = { ...params.checkpoint.stagedProposalIdByCloudQuestId }
  let maxSeq = params.checkpoint.lastAppliedCloudSeq
  const stagedResults: Array<{
    cloudQuestId: string
    status: 'staged' | 'deduplicated' | 'tombstoned' | 'conflict'
    proposalId?: string
  }> = []

  for (const item of params.items) {
    if (params.assertSessionStillActive && !params.assertSessionStillActive()) {
      throw new MutationConflictError('Phiên Vault đã bị khóa trong quá trình đồng bộ.')
    }

    const latestMeta = await params.repository.getVaultMetadata()
    if (!latestMeta || latestMeta.activeGeneration !== params.expectedGeneration) {
      throw new MutationConflictError('Vault generation đã thay đổi giữa chừng trong quá trình đồng bộ.')
    }

    if (
      item.expectedVaultGeneration !== params.expectedGeneration ||
      item.syncStatus === 'stale_generation_review'
    ) {
      stagedResults.push({ cloudQuestId: item.questId, status: 'conflict' })
      continue
    }

    if (tombstoneSet.has(item.questId)) {
      stagedResults.push({ cloudQuestId: item.questId, status: 'tombstoned' })
      maxSeq = Math.max(maxSeq, item.cloudSeq)
      continue
    }

    if (mappedIds[item.questId]) {
      stagedResults.push({
        cloudQuestId: item.questId,
        status: 'deduplicated',
        proposalId: mappedIds[item.questId],
      })
      maxSeq = Math.max(maxSeq, item.cloudSeq)
      continue
    }

    const proposalId = `prop_sync_${item.questId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)}`
    const safeCategory: QuestCategory = item.questPayload.category
    const stageRes = await stageQuestProposal({
      vaultKey: params.vaultKey,
      repository: params.repository,
      expectedGeneration: params.expectedGeneration,
      rawProposal: {
        proposalId,
        guardLevel: 'L2',
        title: item.questPayload.title,
        description: item.questPayload.notes?.trim() || item.questPayload.reason,
        category: safeCategory,
        difficulty: mapCloudDifficultyToDomain(item.questPayload.difficulty),
        estMinutes: Math.max(10, Math.min(180, item.questPayload.estMinutes)),
        acceptanceCriteria: [
          'Hoàn thành nhiệm vụ theo mô tả đã duyệt',
          'Tự kiểm tra kết quả sau khi xong',
        ],
        reason: item.questPayload.reason,
        ...(item.questPayload.dueDate ? { suggestedDeadline: item.questPayload.dueDate } : {}),
        ...(item.questPayload.goalRefId ? { relatedGoalId: item.questPayload.goalRefId } : {}),
        source: {
          agentKey: 'quest_master',
          origin: 'ai_generated',
          idempotencyKey: item.idempotencyKey,
        },
        inputVersion: {
          projectionRevision: latestMeta.currentRevision,
          vaultGeneration: params.expectedGeneration,
          inputHash: 'd'.repeat(64),
          formulaVersion: XP_FORMULA_VERSION,
        },
        createdAt: new Date().toISOString(),
      },
    })

    mappedIds[item.questId] = stageRes.proposal.proposalId
    maxSeq = Math.max(maxSeq, item.cloudSeq)
    stagedResults.push({
      cloudQuestId: item.questId,
      status: stageRes.deduplicated ? 'deduplicated' : 'staged',
      proposalId: stageRes.proposal.proposalId,
    })
  }

  return {
    stagedResults,
    nextCheckpoint: {
      ...params.checkpoint,
      lastAppliedCloudSeq: maxSeq,
      stagedProposalIdByCloudQuestId: mappedIds,
    },
  }
}

export async function summarizePermittedSyncDataCounts(params: {
  vaultKey: CryptoKey
  repository: VaultRepository
  scopes: ReadonlyArray<string>
}): Promise<{
  goalsCount: number
  tasksCount: number
  habitsCount: number
  studyNotesCount: number
  tombstonesSample: SyncTombstoneItem[]
}> {
  const scopeSet = new Set(params.scopes)
  const [goalsRes, tasksRes, habitsRes, notesRes] = await Promise.all([
    scopeSet.has('goals')
      ? listGoalsWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository })
      : Promise.resolve({ goals: [] }),
    scopeSet.has('tasks')
      ? listTasksWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository })
      : Promise.resolve({ tasks: [] }),
    scopeSet.has('habits')
      ? listHabitsWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository })
      : Promise.resolve({ habits: [] }),
    scopeSet.has('study_notes')
      ? listStudyNotesWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository })
      : Promise.resolve({ notes: [] }),
  ])

  return {
    goalsCount: goalsRes.goals.length,
    tasksCount: tasksRes.tasks.length,
    habitsCount: habitsRes.habits.length,
    studyNotesCount: notesRes.notes.length,
    tombstonesSample: [],
  }
}

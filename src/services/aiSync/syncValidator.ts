import { MutationConflictError } from '../../features/mutationGuard'
import { createTask, listTasksWithEnvelopeMeta, updateTask } from '../../features/taskService'
import type { TaskItem } from '../../types/models'
import { assertValidUnlockedVaultKey } from '../backup/backupService'
import type { VaultRepository } from '../storage/vaultRepository'
import { AI_CLOUD_WORKSPACE_ENABLED } from './featureFlag'
import type { AllowedAiScopeKey, CloudPullQuestItem, PullApplyOutcome } from './syncTypes'

export interface LocalSyncRegistry {
  syncedQuestToLocalId: Record<string, string>
  tombstoneTaskIds: Set<string>
  lastAppliedCloudSeq: number
}

export async function applyCloudQuestProposalsToVault(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
  grantedScopes: ReadonlyArray<AllowedAiScopeKey>
  items: ReadonlyArray<CloudPullQuestItem>
  registry: LocalSyncRegistry
  allowAutoCreateL2Quests?: boolean
  allowWhenFeatureFlagOff?: boolean
}): Promise<{
  outcomes: PullApplyOutcome[]
  nextLastAppliedSeq: number
}> {
  const allowTestBypassFlag = import.meta.env.MODE === 'test' && params.allowWhenFeatureFlagOff === true
  const allowTestAutoCreateL2 = import.meta.env.MODE === 'test' && params.allowAutoCreateL2Quests === true
  if (!AI_CLOUD_WORKSPACE_ENABLED && !allowTestBypassFlag) {
    throw new Error('Cloud Workspace feature flag đang tắt.')
  }
  assertValidUnlockedVaultKey(params.vaultKey)

  const initialMeta = await params.repository.getVaultMetadata()
  if (!initialMeta || initialMeta.activeGeneration !== params.expectedGeneration) {
    throw new MutationConflictError('Xung đột generation Vault trước khi đồng bộ từ Cloud.')
  }

  const scopeSet = new Set(params.grantedScopes)
  const outcomes: PullApplyOutcome[] = []
  let maxCommittedSeq = params.registry.lastAppliedCloudSeq

  const currentTasksSnap = await listTasksWithEnvelopeMeta({
    vaultKey: params.vaultKey,
    repository: params.repository,
  })
  const taskById = new Map<string, TaskItem>(currentTasksSnap.tasks.map((t) => [t.id, t]))

  for (const item of params.items) {
    // Re-check activeGeneration before each record mutation
    const latestMeta = await params.repository.getVaultMetadata()
    if (!latestMeta || latestMeta.activeGeneration !== params.expectedGeneration) {
      throw new MutationConflictError('Vault generation thay đổi trong khi đang kéo đề xuất Cloud.')
    }

    if (
      item.expectedVaultGeneration !== params.expectedGeneration ||
      item.syncStatus === 'stale_generation_review'
    ) {
      outcomes.push({
        questId: item.questId,
        outcome: 'conflict',
      })
      continue
    }

    if (!scopeSet.has('tasks')) {
      outcomes.push({
        questId: item.questId,
        outcome: 'deferred_confirmation',
      })
      continue
    }

    // L3 actions or explicit unapproved proposals never auto-mutate Local Vault
    if (item.guardLevel === 'L3' || (!allowTestAutoCreateL2 && item.actionKind === 'create_quest')) {
      outcomes.push({
        questId: item.questId,
        outcome: 'deferred_confirmation',
      })
      continue
    }

    if (item.actionKind === 'create_quest') {
      const existingLocalId = params.registry.syncedQuestToLocalId[item.questId]
      if (existingLocalId) {
        if (params.registry.tombstoneTaskIds.has(existingLocalId)) {
          outcomes.push({
            questId: item.questId,
            outcome: 'rejected_deleted_locally',
            localRecordId: existingLocalId,
          })
        } else {
          // Idempotent duplicate protection: already applied cleanly earlier
          outcomes.push({
            questId: item.questId,
            outcome: 'synced',
            localRecordId: existingLocalId,
          })
        }
        maxCommittedSeq = Math.max(maxCommittedSeq, item.cloudSeq)
        continue
      }

      const created = await createTask({
        vaultKey: params.vaultKey,
        repository: params.repository,
        input: {
          title: item.questPayload.title,
          notes: `[AI:${item.agentSource}] ${item.questPayload.reason}`,
          ...(item.questPayload.dueDate ? { dueDate: item.questPayload.dueDate } : {}),
        },
        expectedGeneration: params.expectedGeneration,
      })

      params.registry.syncedQuestToLocalId[item.questId] = created.task.id
      taskById.set(created.task.id, created.task)
      outcomes.push({
        questId: item.questId,
        outcome: 'synced',
        localRecordId: created.task.id,
      })
      maxCommittedSeq = Math.max(maxCommittedSeq, item.cloudSeq)
      continue
    }

    // propose_task_update: must pass tombstone + CAS checks (never overwrite newer Local Vault data)
    const targetId = item.targetLocalId
    if (!targetId) {
      outcomes.push({ questId: item.questId, outcome: 'conflict' })
      continue
    }
    if (params.registry.tombstoneTaskIds.has(targetId)) {
      outcomes.push({
        questId: item.questId,
        outcome: 'rejected_deleted_locally',
        localRecordId: targetId,
      })
      maxCommittedSeq = Math.max(maxCommittedSeq, item.cloudSeq)
      continue
    }

    const localTask = taskById.get(targetId)
    const expectedEnvelopeUpdatedAt = currentTasksSnap.envelopeUpdatedAtById[targetId]
    if (!localTask || !expectedEnvelopeUpdatedAt) {
      // Missing locally => deleted locally => never resurrect!
      outcomes.push({
        questId: item.questId,
        outcome: 'rejected_deleted_locally',
        localRecordId: targetId,
      })
      maxCommittedSeq = Math.max(maxCommittedSeq, item.cloudSeq)
      continue
    }

    if (item.expectedBaseUpdatedAt && localTask.updatedAt !== item.expectedBaseUpdatedAt) {
      outcomes.push({
        questId: item.questId,
        outcome: 'conflict',
        localRecordId: targetId,
      })
      maxCommittedSeq = Math.max(maxCommittedSeq, item.cloudSeq)
      continue
    }

    try {
      const updated = await updateTask({
        vaultKey: params.vaultKey,
        repository: params.repository,
        id: targetId,
        input: {
          title: item.questPayload.title,
          notes: item.questPayload.notes ?? localTask.notes,
          dueDate: item.questPayload.dueDate ?? localTask.dueDate,
        },
        completed: localTask.completed,
        expectedUpdatedAt: item.expectedBaseUpdatedAt ?? localTask.updatedAt,
        expectedEnvelopeUpdatedAt,
        expectedGeneration: params.expectedGeneration,
      })
      taskById.set(targetId, updated.task)
      currentTasksSnap.envelopeUpdatedAtById[targetId] = updated.envelopeUpdatedAt
      outcomes.push({
        questId: item.questId,
        outcome: 'synced',
        localRecordId: targetId,
      })
      maxCommittedSeq = Math.max(maxCommittedSeq, item.cloudSeq)
    } catch (err) {
      if (err instanceof MutationConflictError) {
        outcomes.push({
          questId: item.questId,
          outcome: 'conflict',
          localRecordId: targetId,
        })
        maxCommittedSeq = Math.max(maxCommittedSeq, item.cloudSeq)
      } else {
        throw err
      }
    }
  }

  params.registry.lastAppliedCloudSeq = maxCommittedSeq
  return {
    outcomes,
    nextLastAppliedSeq: maxCommittedSeq,
  }
}

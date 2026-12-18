/**
 * Read-only Local Vault adapter for the deterministic Adaptive Difficulty Engine.
 * Reads only permitted modules (`quests`, `tasks`, `rpg_profile`, `xp_ledger`),
 * never accesses `finance` or `journal`, never mutates Vault records, and
 * enforces unlocked VaultKey + optional expectedGeneration guards.
 */

import {
  evaluateAllCategoriesAdaptiveDifficulty,
  evaluateCategoryAdaptiveDifficulty,
  validateStoredQuestsModuleRecord,
  type AdaptiveDifficultyPolicy,
  type AdaptiveDifficultyRecommendation,
  type PersistedRPGProfile,
  type Quest,
  type QuestCategory,
  type QuestDifficulty,
  type QuestProposal,
  type SkillProgress,
  type XPEntry,
} from '../../domain/quest'
import type { AiPermissionScope } from '../../services/ai/aiContracts'
import { resolveEffectivePermittedAiScopes } from '../../services/ai/aiControlStore'
import type { AiPermissionPolicy } from '../../services/ai/aiPermissionService'
import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import type { TaskItem } from '../../types/models'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
} from '../mutationGuard'
import { listTasksWithEnvelopeMeta } from '../taskService'
import {
  getRpgProfileWithEnvelopeMeta,
  listXpLedgerWithEnvelopeMeta,
} from './questExecutionService'
import { QUEST_PROPOSAL_MODULE } from './questProposalService'

export interface VaultAdaptiveReadParams {
  readonly vaultKey: CryptoKey | null | undefined
  readonly repository: VaultRepository
  readonly expectedGeneration?: number
  readonly userChosenDifficultyByCategory?: Partial<
    Record<QuestCategory, QuestDifficulty>
  >
  readonly baselineDifficultyByCategory?: Partial<
    Record<QuestCategory, QuestDifficulty>
  >
  readonly lastAdjustmentAtIsoByCategory?: Partial<
    Record<QuestCategory, string | null>
  >
  readonly nowIso?: string
  readonly policy?: Partial<AdaptiveDifficultyPolicy>
  readonly allowedScopes?: ReadonlyArray<AiPermissionScope>
  readonly permissionPolicy?: Partial<AiPermissionPolicy> | null
}

export interface VaultAdaptiveSnapshotResult {
  readonly recommendationsByCategory: Record<
    QuestCategory,
    AdaptiveDifficultyRecommendation
  >
  readonly telemetry: {
    readonly activeGeneration: number | null
    readonly questCount: number
    readonly proposalCount: number
    readonly openTaskCount: number
    readonly xpLedgerEntryCount: number
    readonly verifiedCompletedWithLedgerCount: number
    readonly skillLevelsByCategory: Record<QuestCategory, number>
  }
}

async function assertGenerationIfProvided(
  repository: VaultRepository,
  expectedGeneration: number | undefined
): Promise<number | null> {
  const meta = await repository.getVaultMetadata()
  if (expectedGeneration !== undefined) {
    if (!meta || meta.activeGeneration !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
        'GENERATION_MISMATCH'
      )
    }
  }
  return meta?.activeGeneration ?? null
}

export async function loadPermittedQuestVaultContext(params: {
  readonly vaultKey: CryptoKey | null | undefined
  readonly repository: VaultRepository
  readonly expectedGeneration?: number
  readonly allowedScopes?: ReadonlyArray<AiPermissionScope>
  readonly permissionPolicy?: Partial<AiPermissionPolicy> | null
}): Promise<{
  activeGeneration: number | null
  quests: Quest[]
  proposals: QuestProposal[]
  tasks: TaskItem[]
  rpgProfile: PersistedRPGProfile | null
  xpEntries: XPEntry[]
  skillLevelsByCategory: Record<QuestCategory, number>
  skillsByCategory: Partial<Record<QuestCategory, SkillProgress>> | null
  xpLedgerEntryCount: number
  verifiedCompletedWithLedgerCount: number
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  await assertGenerationIfProvided(params.repository, expectedGeneration)

  const permittedScopes = resolveEffectivePermittedAiScopes({
    allowedScopes: params.allowedScopes,
    permissionPolicy: params.permissionPolicy,
  })
  const scopeSet = new Set<AiPermissionScope>(permittedScopes)
  const canReadTasks = scopeSet.has('tasks')
  const canReadProgress = scopeSet.has('progress')
  const canReadQuestsModule =
    scopeSet.has('tft') ||
    scopeSet.has('study_notes') ||
    scopeSet.has('goals') ||
    scopeSet.has('habits') ||
    scopeSet.has('tasks') ||
    scopeSet.has('progress')

  const [questsModuleRecords, taskList, profileResult, ledgerResult] =
    await Promise.all([
      canReadQuestsModule
        ? params.repository.listDecryptedRecords<unknown>(
            params.vaultKey,
            QUEST_PROPOSAL_MODULE
          )
        : Promise.resolve([]),
      canReadTasks
        ? listTasksWithEnvelopeMeta({
            vaultKey: params.vaultKey,
            repository: params.repository,
          })
        : Promise.resolve({ tasks: [] as TaskItem[], envelopeUpdatedAtById: {} }),
      canReadProgress
        ? getRpgProfileWithEnvelopeMeta({
            vaultKey: params.vaultKey,
            repository: params.repository,
          })
        : Promise.resolve(null),
      canReadProgress
        ? listXpLedgerWithEnvelopeMeta({
            vaultKey: params.vaultKey,
            repository: params.repository,
          })
        : Promise.resolve({ entries: [] as XPEntry[], envelopeUpdatedAtById: {} }),
    ])

  const activeGeneration = await assertGenerationIfProvided(
    params.repository,
    expectedGeneration
  )

  const isCategoryAllowed = (category: QuestCategory): boolean => {
    if (category === 'tft') return scopeSet.has('tft')
    if (category === 'study') return scopeSet.has('study_notes') || scopeSet.has('progress')
    return scopeSet.has('goals') || scopeSet.has('habits') || scopeSet.has('tasks') || scopeSet.has('progress')
  }

  const quests: Quest[] = []
  const proposals: QuestProposal[] = []

  for (const item of questsModuleRecords) {
    validateStoredQuestsModuleRecord(item.metadata.id, item.data)
    if (!item.data || typeof item.data !== 'object') continue
    if ('id' in item.data) {
      const q = item.data as Quest
      if (isCategoryAllowed(q.category)) {
        quests.push(q)
      }
    } else if ('proposalId' in item.data) {
      const p = item.data as QuestProposal
      if (isCategoryAllowed(p.category)) {
        proposals.push(p)
      }
    }
  }

  const xpQuestIds = new Set(ledgerResult.entries.map((entry) => entry.questId))
  const verifiedCompletedWithLedgerCount = quests.filter(
    (q) => q.status === 'completed' && xpQuestIds.has(q.id)
  ).length

  const skills = profileResult?.profile.skills ?? null
  const skillLevelsByCategory: Record<QuestCategory, number> = {
    study: skills?.study?.level ?? 1,
    tft: skills?.tft?.level ?? 1,
    life: skills?.life?.level ?? 1,
  }

  return {
    activeGeneration,
    quests,
    proposals,
    tasks: taskList.tasks,
    rpgProfile: profileResult?.profile ?? null,
    xpEntries: ledgerResult.entries,
    skillLevelsByCategory,
    skillsByCategory: skills,
    xpLedgerEntryCount: ledgerResult.entries.length,
    verifiedCompletedWithLedgerCount,
  }
}

export async function evaluateAdaptiveDifficultyFromVault(
  params: VaultAdaptiveReadParams
): Promise<VaultAdaptiveSnapshotResult> {
  const ctx = await loadPermittedQuestVaultContext(params)
  const recommendationsByCategory = evaluateAllCategoriesAdaptiveDifficulty({
    quests: ctx.quests,
    proposals: ctx.proposals,
    skillsByCategory: ctx.skillsByCategory,
    openTasks: ctx.tasks,
    userChosenDifficultyByCategory: params.userChosenDifficultyByCategory,
    baselineDifficultyByCategory: params.baselineDifficultyByCategory,
    lastAdjustmentAtIsoByCategory: params.lastAdjustmentAtIsoByCategory,
    nowIso: params.nowIso,
    policy: params.policy,
  })

  return {
    recommendationsByCategory,
    telemetry: {
      activeGeneration: ctx.activeGeneration,
      questCount: ctx.quests.length,
      proposalCount: ctx.proposals.length,
      openTaskCount: ctx.tasks.filter((t) => !t.completed).length,
      xpLedgerEntryCount: ctx.xpLedgerEntryCount,
      verifiedCompletedWithLedgerCount: ctx.verifiedCompletedWithLedgerCount,
      skillLevelsByCategory: ctx.skillLevelsByCategory,
    },
  }
}

export async function evaluateCategoryAdaptiveDifficultyFromVault(
  params: Omit<
    VaultAdaptiveReadParams,
    | 'userChosenDifficultyByCategory'
    | 'baselineDifficultyByCategory'
    | 'lastAdjustmentAtIsoByCategory'
  > & {
    readonly category: QuestCategory
    readonly userChosenDifficulty?: QuestDifficulty
    readonly baselineDifficulty?: QuestDifficulty
    readonly lastAdjustmentAtIso?: string | null
  }
): Promise<AdaptiveDifficultyRecommendation> {
  const ctx = await loadPermittedQuestVaultContext(params)
  return evaluateCategoryAdaptiveDifficulty({
    category: params.category,
    quests: ctx.quests,
    proposals: ctx.proposals,
    skillProgress: ctx.skillsByCategory?.[params.category] ?? null,
    openTasks: ctx.tasks,
    userChosenDifficulty: params.userChosenDifficulty,
    baselineDifficulty: params.baselineDifficulty,
    lastAdjustmentAtIso: params.lastAdjustmentAtIso,
    nowIso: params.nowIso,
    policy: params.policy,
  })
}

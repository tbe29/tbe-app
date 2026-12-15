/**
 * Read-only Local Vault adapter for the deterministic Progress Intelligence Engine.
 * Reuses `loadPermittedQuestVaultContext` (reads ONLY `quests`, `tasks`, `rpg_profile`, `xp_ledger`),
 * never accesses `finance` or `journal`, never mutates Quests/Tasks/XP/RPG/Achievements,
 * and enforces unlocked VaultKey + optional expectedGeneration checks.
 */

import {
  evaluateProgressIntelligence,
  type AdaptiveDifficultyPolicy,
  type ProgressIntelligenceReport,
  type QuestCategory,
  type QuestDifficulty,
} from '../../domain/quest'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import { loadPermittedQuestVaultContext } from './adaptiveDifficultyService'

export interface VaultProgressIntelligenceParams {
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
  readonly adaptivePolicy?: Partial<AdaptiveDifficultyPolicy>
  readonly windowDays?: number
  readonly nowIso?: string
}

export interface VaultProgressIntelligenceResult {
  readonly report: ProgressIntelligenceReport
  readonly activeGeneration: number | null
}

export async function evaluateProgressIntelligenceFromVault(
  params: VaultProgressIntelligenceParams
): Promise<VaultProgressIntelligenceResult> {
  const ctx = await loadPermittedQuestVaultContext(params)
  const report = evaluateProgressIntelligence({
    quests: ctx.quests,
    proposals: ctx.proposals,
    xpEntries: ctx.xpEntries,
    rpgProfile: ctx.rpgProfile,
    openTasks: ctx.tasks,
    userChosenDifficultyByCategory: params.userChosenDifficultyByCategory,
    baselineDifficultyByCategory: params.baselineDifficultyByCategory,
    lastAdjustmentAtIsoByCategory: params.lastAdjustmentAtIsoByCategory,
    adaptivePolicy: params.adaptivePolicy,
    windowDays: params.windowDays,
    nowIso: params.nowIso,
  })

  return {
    report,
    activeGeneration: ctx.activeGeneration,
  }
}

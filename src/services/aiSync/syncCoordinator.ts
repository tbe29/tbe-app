import type { VaultRepository } from '../storage/vaultRepository'
import { buildLocalProjectionEnvelope } from './projectionBuilder'
import type {
  AllowedAiScopeKey,
  CloudPullQuestItem,
  PushSyncEnvelope,
  PullApplyOutcome,
  SyncTombstoneItem,
} from './syncTypes'
import { applyCloudQuestProposalsToVault, type LocalSyncRegistry } from './syncValidator'

export interface SyncTransportClient {
  pushProjection(envelope: PushSyncEnvelope): Promise<{ syncEpoch: number; vaultGeneration: number; lastProjectionRev: number }>
  pullProposals(sinceSeq: number): Promise<{ checkpointSeq: number; syncEpoch: number; items: CloudPullQuestItem[] }>
  ackOutcomes(params: {
    appliedCloudSeq: number
    outcomes: Array<{
      questId: string
      outcome: 'synced' | 'conflict' | 'rejected_deleted_locally'
      localRecordId?: string
    }>
  }): Promise<{ lastCloudSeqPulled: number }>
}

export interface SyncRunResult {
  ok: boolean
  mode: 'synced' | 'local_only_fallback' | 'skipped_locked'
  deduplicatedConcurrentCaller?: boolean
  pushedRevision?: number
  appliedOutcomes: PullApplyOutcome[]
  lastAppliedCloudSeq: number
  errorMessage?: string
}

async function runWithRetry<T>(fn: () => Promise<T>, maxRetries: number): Promise<T> {
  let attempt = 0
  while (true) {
    try {
      return await fn()
    } catch (err) {
      if (attempt >= maxRetries) {
        throw err
      }
      attempt += 1
    }
  }
}

export class AiSyncCoordinator {
  private inFlightPromise: Promise<SyncRunResult> | null = null
  private syncEpoch = 1

  public async runSyncOnce(params: {
    vaultKey: CryptoKey | null | undefined
    repository: VaultRepository
    deviceId: string
    grantedScopes: ReadonlyArray<AllowedAiScopeKey>
    studyNoteContentOptInIds?: ReadonlyArray<string>
    tombstones?: ReadonlyArray<SyncTombstoneItem>
    registry: LocalSyncRegistry
    transport: SyncTransportClient
    allowAutoCreateL2Quests?: boolean
    maxNetworkRetries?: number
    allowWhenFeatureFlagOff?: boolean
  }): Promise<SyncRunResult> {
    if (!params.vaultKey) {
      return {
        ok: false,
        mode: 'skipped_locked',
        appliedOutcomes: [],
        lastAppliedCloudSeq: params.registry.lastAppliedCloudSeq,
      }
    }

    // Concurrent sync serialization on same device: coalesce concurrent sync calls cleanly
    if (this.inFlightPromise) {
      const sharedResult = await this.inFlightPromise
      return { ...sharedResult, deduplicatedConcurrentCaller: true }
    }

    const execute = async (): Promise<SyncRunResult> => {
      const retries = Math.max(0, Math.min(2, params.maxNetworkRetries ?? 2))
      const vaultMeta = await params.repository.getVaultMetadata()
      if (!vaultMeta) {
        return {
          ok: false,
          mode: 'local_only_fallback',
          appliedOutcomes: [],
          lastAppliedCloudSeq: params.registry.lastAppliedCloudSeq,
          errorMessage: 'Vault metadata unavailable.',
        }
      }

      try {
        const envelope = await buildLocalProjectionEnvelope({
          vaultKey: params.vaultKey,
          repository: params.repository,
          deviceId: params.deviceId,
          syncEpoch: this.syncEpoch,
          grantedScopes: params.grantedScopes,
          studyNoteContentOptInIds: params.studyNoteContentOptInIds,
          tombstones: params.tombstones,
          syntheticOnlyFixture: true,
          allowWhenFeatureFlagOff: params.allowWhenFeatureFlagOff,
        })

        const pushRes = await runWithRetry(() => params.transport.pushProjection(envelope), retries)
        this.syncEpoch = pushRes.syncEpoch

        const pullRes = await runWithRetry(
          () => params.transport.pullProposals(params.registry.lastAppliedCloudSeq),
          retries
        )

        const applied = await applyCloudQuestProposalsToVault({
          vaultKey: params.vaultKey,
          repository: params.repository,
          expectedGeneration: vaultMeta.activeGeneration,
          grantedScopes: params.grantedScopes,
          items: pullRes.items,
          registry: params.registry,
          allowAutoCreateL2Quests: params.allowAutoCreateL2Quests,
          allowWhenFeatureFlagOff: params.allowWhenFeatureFlagOff,
        })

        const ackable = applied.outcomes
          .filter(
            (
              o
            ): o is PullApplyOutcome & {
              outcome: 'synced' | 'conflict' | 'rejected_deleted_locally'
            } => o.outcome !== 'deferred_confirmation'
          )
          .map((o) => ({
            questId: o.questId,
            outcome: o.outcome,
            ...(o.localRecordId ? { localRecordId: o.localRecordId } : {}),
          }))

        if (ackable.length > 0 || pullRes.items.length > 0) {
          await runWithRetry(
            () =>
              params.transport.ackOutcomes({
                appliedCloudSeq: applied.nextLastAppliedSeq,
                outcomes: ackable,
              }),
            retries
          )
        }

        return {
          ok: true,
          mode: 'synced',
          pushedRevision: pushRes.lastProjectionRev,
          appliedOutcomes: applied.outcomes,
          lastAppliedCloudSeq: applied.nextLastAppliedSeq,
        }
      } catch (err) {
        // Safe degradation: Cloud failure NEVER damages Local Vault; falls back to local_only_fallback
        return {
          ok: false,
          mode: 'local_only_fallback',
          appliedOutcomes: [],
          lastAppliedCloudSeq: params.registry.lastAppliedCloudSeq,
          errorMessage: err instanceof Error ? err.message : 'Cloud sync unavailable; continuing local-only.',
        }
      }
    }

    this.inFlightPromise = execute()
    try {
      return await this.inFlightPromise
    } finally {
      this.inFlightPromise = null
    }
  }
}

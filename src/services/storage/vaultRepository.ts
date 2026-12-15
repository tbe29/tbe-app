/**
 * Minimal repository contract shared by EncryptedRepository (IndexedDB production)
 * and InMemoryVaultRepository (test/dev isolated fixtures).
 */

import type {
  EncryptedRecordEnvelope,
  VaultCanaryBundle,
} from '../encryption/cryptoService'
import type { ModuleKey, VaultMetadata } from '../../types/models'
import type {
  CommitGenerationRestoreParams,
  CommitVaultPassphraseChangeParams,
  ConsistentBackupSnapshot,
  CreateEncryptedRecordParams,
  DecryptedRecordItem,
  DeleteRecordOptions,
  EncryptedMutationBatchParams,
  FinanceMutationCommitParams,
  UpdateEncryptedRecordParams,
} from './encryptedRepository'

export interface VaultRepository {
  getDatabaseName(): string
  initializeVaultMetadata(params: {
    canary: VaultCanaryBundle
  }): Promise<VaultMetadata>
  getVaultMetadata(): Promise<VaultMetadata | null>
  getConsistentBackupSnapshot(): Promise<ConsistentBackupSnapshot>
  markBackupExported(
    sourceRevision: number,
    backupCreatedAt: string
  ): Promise<VaultMetadata>
  commitGenerationRestore(
    params: CommitGenerationRestoreParams
  ): Promise<VaultMetadata>
  commitVaultPassphraseChange(
    params: CommitVaultPassphraseChangeParams
  ): Promise<VaultMetadata>
  commitFinanceMutation(
    params: FinanceMutationCommitParams
  ): Promise<VaultMetadata>
  commitEncryptedMutationBatch(
    params: EncryptedMutationBatchParams
  ): Promise<VaultMetadata>
  getEnvelopeById(id: string): Promise<EncryptedRecordEnvelope | null>
  deleteRecord(
    id: string,
    options?: DeleteRecordOptions
  ): Promise<VaultMetadata>
  createEncryptedRecord<T>(
    vaultKey: CryptoKey,
    params: CreateEncryptedRecordParams<T>
  ): Promise<{ envelope: EncryptedRecordEnvelope; vaultMeta: VaultMetadata }>
  updateEncryptedRecord<T>(
    vaultKey: CryptoKey,
    params: UpdateEncryptedRecordParams<T>
  ): Promise<{ envelope: EncryptedRecordEnvelope; vaultMeta: VaultMetadata }>
  getDecryptedRecordById<T>(
    vaultKey: CryptoKey,
    id: string
  ): Promise<DecryptedRecordItem<T> | null>
  listDecryptedRecords<T>(
    vaultKey: CryptoKey,
    module?: ModuleKey
  ): Promise<Array<DecryptedRecordItem<T>>>
}

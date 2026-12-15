/**
 * Synthetic in-memory VaultRepository for isolated Phase 4 testing and UI dev harness.
 * Never touches IndexedDB or real user Vault storage.
 */

import {
  decryptRecord,
  encryptRecord,
  validateEncryptedEnvelope,
  type EncryptedRecordEnvelope,
  type RecordMetadata,
  type VaultCanaryBundle,
} from '../services/encryption/cryptoService'
import {
  isValidModuleKey,
  validateVaultCanaryBundle,
  validateVaultMetadata,
} from '../services/validation/validators'
import {
  INITIAL_ACTIVE_GENERATION,
  INITIAL_REVISION,
  VAULT_META_ID,
  type ModuleKey,
  type VaultMetadata,
} from '../types/models'
import {
  validateEncryptedMutationBatchParams,
  type CommitGenerationRestoreParams,
  type CommitVaultPassphraseChangeParams,
  type ConsistentBackupSnapshot,
  type CreateEncryptedRecordParams,
  type DecryptedRecordItem,
  type DeleteRecordOptions,
  type EncryptedMutationBatchParams,
  type FinanceMutationCommitParams,
  type UpdateEncryptedRecordParams,
} from '../services/storage/encryptedRepository'
import {
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from '../services/storage/mutationErrors'
import type { VaultRepository } from '../services/storage/vaultRepository'

function envelopeStorageKey(generation: number, id: string): string {
  return `${generation}::${id}`
}

export class InMemoryVaultRepository implements VaultRepository {
  private vaultMeta: VaultMetadata | null = null
  private readonly envelopes = new Map<string, EncryptedRecordEnvelope>()
  private readonly dbName: string

  constructor(dbName = 'mylife_phase4_fixture_memory') {
    this.dbName = dbName
  }

  public getDatabaseName(): string {
    return this.dbName
  }

  private cloneMeta(): VaultMetadata {
    if (!this.vaultMeta) {
      throw new Error('VaultMetadata chưa được khởi tạo trong bộ nhớ.')
    }
    return structuredClone(this.vaultMeta)
  }

  public async initializeVaultMetadata(params: {
    canary: VaultCanaryBundle
  }): Promise<VaultMetadata> {
    validateVaultCanaryBundle(params.canary)
    const now = new Date().toISOString()
    this.vaultMeta = {
      id: VAULT_META_ID,
      schemaVersion: 1,
      activeGeneration: INITIAL_ACTIVE_GENERATION,
      currentRevision: INITIAL_REVISION,
      lastBackedUpRevision: INITIAL_REVISION,
      lastBackupAt: null,
      initializedAt: now,
      updatedAt: now,
      canary: structuredClone(params.canary),
    }
    validateVaultMetadata(this.vaultMeta)
    return this.cloneMeta()
  }

  public async getVaultMetadata(): Promise<VaultMetadata | null> {
    return this.vaultMeta ? this.cloneMeta() : null
  }

  public async getConsistentBackupSnapshot(): Promise<ConsistentBackupSnapshot> {
    const meta = this.cloneMeta()
    const envelopes: EncryptedRecordEnvelope[] = []
    for (const env of this.envelopes.values()) {
      if (env.generation === meta.activeGeneration) {
        envelopes.push(structuredClone(env))
      }
    }
    return {
      vaultMeta: meta,
      activeGeneration: meta.activeGeneration,
      currentRevision: meta.currentRevision,
      envelopes,
    }
  }

  public async markBackupExported(
    sourceRevision: number,
    backupCreatedAt: string
  ): Promise<VaultMetadata> {
    const meta = this.cloneMeta()
    if (
      typeof sourceRevision !== 'number' ||
      !Number.isSafeInteger(sourceRevision) ||
      sourceRevision < 0
    ) {
      throw new Error('sourceRevision cần cập nhật không hợp lệ.')
    }
    if (
      typeof backupCreatedAt !== 'string' ||
      backupCreatedAt.trim().length === 0 ||
      Number.isNaN(Date.parse(backupCreatedAt))
    ) {
      throw new Error('backupCreatedAt không hợp lệ.')
    }
    this.vaultMeta = {
      ...meta,
      lastBackedUpRevision: Math.min(sourceRevision, meta.currentRevision),
      lastBackupAt: backupCreatedAt,
      updatedAt: new Date().toISOString(),
    }
    validateVaultMetadata(this.vaultMeta)
    return this.cloneMeta()
  }

  public async commitGenerationRestore(
    params: CommitGenerationRestoreParams
  ): Promise<VaultMetadata> {
    const meta = this.cloneMeta()
    if (
      meta.activeGeneration !== params.expectedCurrentGeneration ||
      meta.currentRevision !== params.expectedCurrentRevision ||
      params.nextGeneration !== meta.activeGeneration + 1
    ) {
      throw new Error('Generation restore conflict trong fixture.')
    }
    for (const env of params.envelopes) {
      validateEncryptedEnvelope(env)
      this.envelopes.set(
        envelopeStorageKey(env.generation, env.id),
        structuredClone(env)
      )
    }
    const nextRevision = meta.currentRevision + 1
    this.vaultMeta = {
      ...meta,
      activeGeneration: params.nextGeneration,
      currentRevision: nextRevision,
      lastBackedUpRevision: nextRevision,
      updatedAt: new Date().toISOString(),
    }
    return this.cloneMeta()
  }

  public async commitVaultPassphraseChange(
    params: CommitVaultPassphraseChangeParams
  ): Promise<VaultMetadata> {
    const meta = this.cloneMeta()
    validateVaultCanaryBundle(params.canary)
    if (
      meta.activeGeneration !== params.expectedCurrentGeneration ||
      meta.currentRevision !== params.expectedCurrentRevision ||
      params.nextGeneration !== meta.activeGeneration + 1
    ) {
      throw new Error('Passphrase change conflict trong fixture.')
    }
    for (const env of params.envelopes) {
      validateEncryptedEnvelope(env)
      this.envelopes.set(
        envelopeStorageKey(env.generation, env.id),
        structuredClone(env)
      )
    }
    this.vaultMeta = {
      ...meta,
      activeGeneration: params.nextGeneration,
      currentRevision: meta.currentRevision + 1,
      canary: structuredClone(params.canary),
      updatedAt: new Date().toISOString(),
    }
    return this.cloneMeta()
  }

  public async commitFinanceMutation(
    params: FinanceMutationCommitParams
  ): Promise<VaultMetadata> {
    const meta = this.cloneMeta()
    if (
      meta.activeGeneration !== params.expectedCurrentGeneration ||
      meta.currentRevision !== params.expectedCurrentRevision
    ) {
      throw new Error(
        'Finance revision conflict: dữ liệu đã thay đổi đồng thời.'
      )
    }
    for (const env of params.envelopes) {
      validateEncryptedEnvelope(env)
      if (
        env.module !== 'finance' ||
        env.generation !== params.expectedCurrentGeneration
      ) {
        throw new Error('Finance batch chứa module hoặc generation không hợp lệ.')
      }
      this.envelopes.set(
        envelopeStorageKey(env.generation, env.id),
        structuredClone(env)
      )
    }
    for (const id of params.deleteIds) {
      const key = envelopeStorageKey(meta.activeGeneration, id)
      if (!this.envelopes.has(key)) {
        throw new Error(`Không tìm thấy bản ghi Finance cần xóa: ${id}.`)
      }
      this.envelopes.delete(key)
    }
    this.vaultMeta = {
      ...meta,
      currentRevision: meta.currentRevision + 1,
      updatedAt: new Date().toISOString(),
    }
    return this.cloneMeta()
  }

  public async commitEncryptedMutationBatch(
    params: EncryptedMutationBatchParams
  ): Promise<VaultMetadata> {
    // Phase 1: Pure validation & precondition checks with zero await and zero mutations.
    validateEncryptedMutationBatchParams(params)
    const meta = this.cloneMeta()
    if (meta.activeGeneration !== params.expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
        'GENERATION_MISMATCH'
      )
    }
    if (
      params.expectedCurrentRevision !== undefined &&
      meta.currentRevision !== params.expectedCurrentRevision
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản VaultMetadata: dữ liệu vừa thay đổi đồng thời.',
        'ENVELOPE_CONFLICT'
      )
    }

    for (const update of params.updates) {
      const key = envelopeStorageKey(meta.activeGeneration, update.envelope.id)
      const existing = this.envelopes.get(key)
      if (!existing) {
        throw new MutationConflictError(
          `Không thể cập nhật: Bản ghi "${update.envelope.id}" không tồn tại.`,
          'MISSING_RECORD'
        )
      }
      validateEncryptedEnvelope(existing)
      if (existing.module !== update.envelope.module) {
        throw new MutationConflictError(
          'Không được phép thay đổi module của bản ghi khi cập nhật.',
          'MODULE_MISMATCH'
        )
      }
      if (existing.updatedAt !== update.expectedEnvelopeUpdatedAt) {
        throw new MutationConflictError(
          'Xung đột phiên bản bản ghi: dữ liệu đã được cập nhật ở nơi khác.',
          'ENVELOPE_CONFLICT'
        )
      }
    }

    for (const create of params.creates) {
      const key = envelopeStorageKey(meta.activeGeneration, create.id)
      if (this.envelopes.has(key)) {
        throw new MutationConflictError(
          `Bản ghi có ID "${create.id}" đã tồn tại.`,
          'ALREADY_EXISTS'
        )
      }
    }

    const nextMeta: VaultMetadata = {
      ...meta,
      currentRevision: meta.currentRevision + 1,
      updatedAt: nextMonotonicIsoTimestamp(meta.updatedAt),
    }
    validateVaultMetadata(nextMeta)

    // Phase 2: All checks passed synchronously -> apply mutations atomically.
    for (const update of params.updates) {
      this.envelopes.set(
        envelopeStorageKey(meta.activeGeneration, update.envelope.id),
        structuredClone(update.envelope)
      )
    }
    for (const create of params.creates) {
      this.envelopes.set(
        envelopeStorageKey(meta.activeGeneration, create.id),
        structuredClone(create)
      )
    }
    this.vaultMeta = nextMeta
    return this.cloneMeta()
  }

  public async getEnvelopeById(
    id: string
  ): Promise<EncryptedRecordEnvelope | null> {
    if (!this.vaultMeta) return null
    const env = this.envelopes.get(
      envelopeStorageKey(this.vaultMeta.activeGeneration, id)
    )
    return env ? structuredClone(env) : null
  }

  public async deleteRecord(
    id: string,
    options?: DeleteRecordOptions
  ): Promise<VaultMetadata> {
    const meta = this.cloneMeta()
    if (
      options?.expectedGeneration !== undefined &&
      meta.activeGeneration !== options.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    const key = envelopeStorageKey(meta.activeGeneration, id)
    const existing = this.envelopes.get(key)
    if (!existing) {
      throw new Error(`Không tìm thấy bản ghi cần xóa: ${id}.`)
    }
    if (
      options?.expectedModule !== undefined &&
      existing.module !== options.expectedModule
    ) {
      throw new Error('Module bản ghi cần xóa không khớp với module yêu cầu.')
    }
    if (
      options?.expectedEnvelopeUpdatedAt !== undefined &&
      existing.updatedAt !== options.expectedEnvelopeUpdatedAt
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản bản ghi: bản ghi đã được cập nhật ở nơi khác trước khi xóa.'
      )
    }
    this.envelopes.delete(key)
    this.vaultMeta = {
      ...meta,
      currentRevision: meta.currentRevision + 1,
      updatedAt: new Date().toISOString(),
    }
    return this.cloneMeta()
  }

  public async createEncryptedRecord<T>(
    vaultKey: CryptoKey,
    params: CreateEncryptedRecordParams<T>
  ): Promise<{ envelope: EncryptedRecordEnvelope; vaultMeta: VaultMetadata }> {
    const meta = this.cloneMeta()
    if (
      params.expectedGeneration !== undefined &&
      meta.activeGeneration !== params.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    if (!isValidModuleKey(params.module)) {
      throw new Error(`Module không hợp lệ: ${params.module}`)
    }
    const targetGeneration = params.expectedGeneration ?? meta.activeGeneration
    const key = envelopeStorageKey(targetGeneration, params.id)
    if (this.envelopes.has(key)) {
      throw new Error(`Bản ghi "${params.id}" đã tồn tại.`)
    }
    const now = new Date().toISOString()
    const recordMetadata: RecordMetadata = {
      id: params.id,
      module: params.module,
      schemaVersion: params.schemaVersion ?? 1,
      generation: targetGeneration,
      createdAt: now,
      updatedAt: now,
    }
    const envelope = await encryptRecord<T>(vaultKey, recordMetadata, params.data)
    const latestMeta = this.cloneMeta()
    if (
      params.expectedGeneration !== undefined &&
      latestMeta.activeGeneration !== params.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    if (envelope.generation !== latestMeta.activeGeneration) {
      throw new Error(
        `Generation của bản ghi (${envelope.generation}) không khớp với activeGeneration (${latestMeta.activeGeneration}).`
      )
    }
    const latestKey = envelopeStorageKey(latestMeta.activeGeneration, params.id)
    if (this.envelopes.has(latestKey)) {
      throw new Error(`Bản ghi "${params.id}" đã tồn tại.`)
    }
    this.envelopes.set(latestKey, envelope)
    this.vaultMeta = {
      ...latestMeta,
      currentRevision: latestMeta.currentRevision + 1,
      updatedAt: now,
    }
    return {
      envelope: structuredClone(envelope),
      vaultMeta: this.cloneMeta(),
    }
  }

  public async updateEncryptedRecord<T>(
    vaultKey: CryptoKey,
    params: UpdateEncryptedRecordParams<T>
  ): Promise<{ envelope: EncryptedRecordEnvelope; vaultMeta: VaultMetadata }> {
    const meta = this.cloneMeta()
    if (
      params.expectedGeneration !== undefined &&
      meta.activeGeneration !== params.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    if (!isValidModuleKey(params.module)) {
      throw new Error(`Module "${params.module}" không hợp lệ.`)
    }
    const key = envelopeStorageKey(meta.activeGeneration, params.id)
    const existing = this.envelopes.get(key)
    if (!existing) {
      throw new Error(`Không thể cập nhật: Bản ghi "${params.id}" không tồn tại.`)
    }
    if (existing.module !== params.module) {
      throw new Error('Module cập nhật không khớp với module của bản ghi hiện có.')
    }
    if (
      params.expectedGeneration !== undefined &&
      existing.generation !== params.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    if (
      params.expectedEnvelopeUpdatedAt !== undefined &&
      existing.updatedAt !== params.expectedEnvelopeUpdatedAt
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản bản ghi: dữ liệu đã được cập nhật ở nơi khác.'
      )
    }
    const nextUpdatedAt = nextMonotonicIsoTimestamp(existing.updatedAt)
    const recordMetadata: RecordMetadata = {
      id: existing.id,
      module: existing.module,
      schemaVersion: params.schemaVersion ?? existing.schemaVersion,
      generation: existing.generation,
      createdAt: existing.createdAt,
      updatedAt: nextUpdatedAt,
    }
    const nextEnvelope = await encryptRecord<T>(
      vaultKey,
      recordMetadata,
      params.data
    )
    // Atomic CAS re-check after async WebCrypto to match IndexedDB updateEnvelope transaction
    const latestMeta = this.cloneMeta()
    if (
      params.expectedGeneration !== undefined &&
      latestMeta.activeGeneration !== params.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    if (nextEnvelope.generation !== latestMeta.activeGeneration) {
      throw new Error(
        `Generation của bản ghi (${nextEnvelope.generation}) không khớp với activeGeneration (${latestMeta.activeGeneration}).`
      )
    }
    const current = this.envelopes.get(
      envelopeStorageKey(latestMeta.activeGeneration, params.id)
    )
    if (!current) {
      throw new Error(`Không thể cập nhật: Bản ghi "${params.id}" không tồn tại.`)
    }
    if (
      params.expectedEnvelopeUpdatedAt !== undefined &&
      current.updatedAt !== params.expectedEnvelopeUpdatedAt
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản bản ghi: dữ liệu đã được cập nhật ở nơi khác.'
      )
    }
    this.envelopes.set(key, nextEnvelope)
    this.vaultMeta = {
      ...latestMeta,
      currentRevision: latestMeta.currentRevision + 1,
      updatedAt: new Date().toISOString(),
    }
    return {
      envelope: structuredClone(nextEnvelope),
      vaultMeta: this.cloneMeta(),
    }
  }

  public async getDecryptedRecordById<T>(
    vaultKey: CryptoKey,
    id: string
  ): Promise<DecryptedRecordItem<T> | null> {
    const envelope = await this.getEnvelopeById(id)
    if (!envelope) return null
    return decryptRecord<T>(vaultKey, envelope)
  }

  public async listDecryptedRecords<T>(
    vaultKey: CryptoKey,
    moduleFilter?: ModuleKey
  ): Promise<Array<DecryptedRecordItem<T>>> {
    if (!this.vaultMeta) return []
    const items: Array<DecryptedRecordItem<T>> = []
    for (const envelope of this.envelopes.values()) {
      if (envelope.generation !== this.vaultMeta.activeGeneration) continue
      if (moduleFilter && envelope.module !== moduleFilter) continue
      items.push(await decryptRecord<T>(vaultKey, envelope))
    }
    return items
  }
}

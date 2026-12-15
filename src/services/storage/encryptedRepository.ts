/**
 * MyLife – Personal OS | Encrypted Record Repository (Milestone 0.3 – 0.5)
 *
 * Lớp dịch vụ lưu trữ tách biệt hoàn toàn với cryptoService.ts:
 * - Object store 'records' chỉ lưu EncryptedRecordEnvelope, tuyệt đối không lưu plaintext.
 * - Mọi thao tác mã hóa/giải mã bằng Web Crypto chạy ở RAM bên ngoài IndexedDB transaction.
 * - Hỗ trợ tạo snapshot sao lưu nhất quán trong một readonly transaction.
 * - Hỗ trợ khôi phục nguyên tử sang thế hệ mới (activeGeneration + 1) trong một readwrite transaction.
 */

import {
  decryptRecord,
  encryptRecord,
  validateEncryptedEnvelope,
  type EncryptedRecordEnvelope,
  type RecordMetadata,
  type VaultCanaryBundle,
} from '../encryption/cryptoService'
import {
  isValidModuleKey,
  validateVaultCanaryBundle,
  validateVaultMetadata,
} from '../validation/validators'
import {
  INITIAL_ACTIVE_GENERATION,
  INITIAL_REVISION,
  MYLIFE_DB_NAME,
  MYLIFE_DB_VERSION,
  STORE_META,
  STORE_RECORDS,
  VAULT_META_ID,
  type ModuleKey,
  type VaultMetadata,
} from '../../types/models'
import {
  INDEX_BY_GENERATION,
  INDEX_BY_GENERATION_MODULE,
  withDatabaseConnection,
} from './db'
import type { VaultRepository } from './vaultRepository'
import {
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from './mutationErrors'

export interface DecryptedRecordItem<T> {
  metadata: RecordMetadata
  data: T
}

export interface CreateEncryptedRecordParams<T> {
  id: string
  module: ModuleKey
  schemaVersion?: number
  data: T
  expectedGeneration?: number
}

export interface InsertEnvelopeOptions {
  expectedGeneration?: number
}

export interface UpdateEncryptedRecordParams<T> {
  id: string
  module: ModuleKey
  schemaVersion?: number
  data: T
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration?: number
}

export interface UpdateEnvelopeOptions {
  expectedUpdatedAt?: string
  expectedGeneration?: number
}

export interface DeleteRecordOptions {
  expectedEnvelopeUpdatedAt?: string
  expectedModule?: ModuleKey
  expectedGeneration?: number
}

export interface ConsistentBackupSnapshot {
  vaultMeta: VaultMetadata
  activeGeneration: number
  currentRevision: number
  envelopes: EncryptedRecordEnvelope[]
}

export interface FinanceMutationCommitParams {
  expectedCurrentGeneration: number
  expectedCurrentRevision: number
  envelopes: EncryptedRecordEnvelope[]
  deleteIds: string[]
}

export interface BatchUpdateEnvelopeEntry {
  envelope: EncryptedRecordEnvelope
  expectedEnvelopeUpdatedAt: string
}

export interface EncryptedMutationBatchParams {
  expectedGeneration: number
  expectedCurrentRevision?: number
  creates: EncryptedRecordEnvelope[]
  updates: BatchUpdateEnvelopeEntry[]
}

export function validateEncryptedMutationBatchParams(
  params: EncryptedMutationBatchParams
): void {
  if (
    typeof params.expectedGeneration !== 'number' ||
    !Number.isSafeInteger(params.expectedGeneration) ||
    params.expectedGeneration < 1
  ) {
    throw new Error('expectedGeneration không hợp lệ cho batch mutation.')
  }
  if (
    params.expectedCurrentRevision !== undefined &&
    (typeof params.expectedCurrentRevision !== 'number' ||
      !Number.isSafeInteger(params.expectedCurrentRevision) ||
      params.expectedCurrentRevision < 0)
  ) {
    throw new Error('expectedCurrentRevision không hợp lệ cho batch mutation.')
  }

  const totalCount = params.creates.length + params.updates.length
  if (totalCount === 0) {
    throw new Error('Batch mutation không có thay đổi.')
  }

  const seenIds = new Set<string>()
  for (const update of params.updates) {
    validateEncryptedEnvelope(update.envelope)
    if (!isValidModuleKey(update.envelope.module)) {
      throw new Error(`Module "${update.envelope.module}" không hợp lệ.`)
    }
    if (
      typeof update.expectedEnvelopeUpdatedAt !== 'string' ||
      !update.expectedEnvelopeUpdatedAt.trim() ||
      Number.isNaN(Date.parse(update.expectedEnvelopeUpdatedAt))
    ) {
      throw new Error(
        `Update "${update.envelope.id}" bắt buộc có expectedEnvelopeUpdatedAt hợp lệ.`
      )
    }
    if (update.envelope.generation !== params.expectedGeneration) {
      throw new MutationConflictError(
        `Xung đột phiên bản Vault: generation của bản ghi "${update.envelope.id}" không khớp với expectedGeneration.`,
        'GENERATION_MISMATCH'
      )
    }
    if (seenIds.has(update.envelope.id)) {
      throw new Error(`Batch mutation có ID trùng: ${update.envelope.id}.`)
    }
    seenIds.add(update.envelope.id)
  }

  for (const create of params.creates) {
    validateEncryptedEnvelope(create)
    if (!isValidModuleKey(create.module)) {
      throw new Error(`Module "${create.module}" không hợp lệ.`)
    }
    if (create.generation !== params.expectedGeneration) {
      throw new MutationConflictError(
        `Xung đột phiên bản Vault: generation của bản ghi "${create.id}" không khớp với expectedGeneration.`,
        'GENERATION_MISMATCH'
      )
    }
    if (seenIds.has(create.id)) {
      throw new Error(`Batch mutation có ID trùng: ${create.id}.`)
    }
    seenIds.add(create.id)
  }
}
export interface CommitGenerationRestoreParams {
  expectedCurrentGeneration: number
  expectedCurrentRevision: number
  nextGeneration: number
  envelopes: EncryptedRecordEnvelope[]
}

export interface CommitVaultPassphraseChangeParams {
  expectedCurrentGeneration: number
  expectedCurrentRevision: number
  nextGeneration: number
  canary: VaultCanaryBundle
  envelopes: EncryptedRecordEnvelope[]
}

function readVaultMetadataInTx(
  metaStore: IDBObjectStore,
  onSuccess: (meta: VaultMetadata) => void,
  onError: (err: Error) => void
): void {
  const getReq = metaStore.get(VAULT_META_ID)
  getReq.onsuccess = () => {
    try {
      if (!getReq.result) {
        throw new Error(
          'VaultMetadata chưa được khởi tạo. Vui lòng khởi tạo Vault trước khi thao tác.'
        )
      }
      validateVaultMetadata(getReq.result)
      onSuccess(getReq.result)
    } catch (err) {
      onError(err instanceof Error ? err : new Error(String(err)))
    }
  }
  getReq.onerror = () => {
    onError(getReq.error ?? new Error('Không thể đọc VaultMetadata.'))
  }
}

export class EncryptedRepository implements VaultRepository {
  private readonly dbName: string

  constructor(dbName: string = MYLIFE_DB_NAME) {
    if (typeof dbName !== 'string' || dbName.trim().length === 0) {
      throw new Error('Tên cơ sở dữ liệu không hợp lệ.')
    }
    this.dbName = dbName
  }

  public getDatabaseName(): string {
    return this.dbName
  }

  /**
   * Ghi nguyên tử bộ bản ghi đã mã hóa bằng khóa Vault mới cùng Canary mới.
   * Nếu có xung đột revision hoặc lỗi ghi, IndexedDB hoàn tác toàn bộ transaction.
   */
  public async commitVaultPassphraseChange(
    params: CommitVaultPassphraseChangeParams
  ): Promise<VaultMetadata> {
    validateVaultCanaryBundle(params.canary)
    if (
      !Number.isSafeInteger(params.expectedCurrentGeneration) ||
      !Number.isSafeInteger(params.expectedCurrentRevision) ||
      !Number.isSafeInteger(params.nextGeneration) ||
      params.nextGeneration !== params.expectedCurrentGeneration + 1 ||
      !Array.isArray(params.envelopes)
    ) {
      throw new Error('Yêu cầu đổi mật khẩu Vault không hợp lệ.')
    }

    const seenIds = new Set<string>()
    for (const envelope of params.envelopes) {
      validateEncryptedEnvelope(envelope)
      if (
        !isValidModuleKey(envelope.module) ||
        envelope.generation !== params.nextGeneration ||
        seenIds.has(envelope.id)
      ) {
        throw new Error('Danh sách bản ghi đổi mật khẩu không hợp lệ.')
      }
      seenIds.add(envelope.id)
    }

    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata>((resolve, reject) => {
        let failureReason: Error | null = null
        let updatedMeta: VaultMetadata | null = null
        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readwrite')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        const abortWithReason = (err: Error) => {
          failureReason = err
          try {
            tx.abort()
          } catch {
            // Transaction có thể đã kết thúc.
          }
        }

        readVaultMetadataInTx(metaStore, (meta) => {
          if (
            meta.activeGeneration !== params.expectedCurrentGeneration ||
            meta.currentRevision !== params.expectedCurrentRevision
          ) {
            abortWithReason(
              new Error(
                'Vault vừa thay đổi ở một cửa sổ khác. Hãy tải lại và thử đổi mật khẩu lại.'
              )
            )
            return
          }

          const nextMeta: VaultMetadata = {
            ...meta,
            activeGeneration: params.nextGeneration,
            currentRevision: meta.currentRevision + 1,
            updatedAt: new Date().toISOString(),
            canary: params.canary,
          }
          delete nextMeta.passphraseHint

          try {
            validateVaultMetadata(nextMeta)
          } catch (err) {
            abortWithReason(err instanceof Error ? err : new Error(String(err)))
            return
          }

          const clearRequest = recordsStore.clear()
          clearRequest.onerror = () =>
            abortWithReason(
              clearRequest.error ?? new Error('Không thể cập nhật bản ghi Vault.')
            )
          clearRequest.onsuccess = () => {
            try {
              for (const envelope of params.envelopes) {
                recordsStore.add(envelope)
              }
              metaStore.put(nextMeta)
              updatedMeta = nextMeta
            } catch (err) {
              abortWithReason(err instanceof Error ? err : new Error(String(err)))
            }
          }
        }, abortWithReason)

        tx.oncomplete = () => {
          if (updatedMeta) resolve(updatedMeta)
          else reject(new Error('Đổi mật khẩu hoàn tất nhưng thiếu trạng thái Vault mới.'))
        }
        tx.onabort = () =>
          reject(failureReason ?? tx.error ?? new Error('Đã hoàn tác thao tác đổi mật khẩu Vault.'))
        tx.onerror = () => {
          if (!failureReason) {
            failureReason = tx.error ?? new Error('Lỗi khi đổi mật khẩu Vault.')
          }
        }
      })
    }, this.dbName)
  }

  /**
   * Khởi tạo VaultMetadata lần đầu với activeGeneration: 1, currentRevision: 0, lastBackedUpRevision: 0.
   * Từ chối nếu VaultMetadata đã tồn tại (không tự động ghi đè).
   */
  public async initializeVaultMetadata(params: {
    canary: VaultCanaryBundle
    passphraseHint?: string
  }): Promise<VaultMetadata> {
    validateVaultCanaryBundle(params.canary)

    const now = new Date().toISOString()
    const initialMeta: VaultMetadata = {
      id: VAULT_META_ID,
      schemaVersion: MYLIFE_DB_VERSION,
      activeGeneration: INITIAL_ACTIVE_GENERATION,
      currentRevision: INITIAL_REVISION,
      lastBackedUpRevision: INITIAL_REVISION,
      lastBackupAt: null,
      initializedAt: now,
      updatedAt: now,
      canary: params.canary,
      ...(params.passphraseHint !== undefined
        ? { passphraseHint: params.passphraseHint }
        : {}),
    }

    validateVaultMetadata(initialMeta)

    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata>((resolve, reject) => {
        let failureReason: Error | null = null
        const tx = db.transaction([STORE_META], 'readwrite')
        const metaStore = tx.objectStore(STORE_META)

        const abortWithReason = (err: Error) => {
          failureReason = err
          try {
            tx.abort()
          } catch {
            // Bỏ qua nếu transaction đã kết thúc
          }
        }

        const existingReq = metaStore.get(VAULT_META_ID)
        existingReq.onsuccess = () => {
          if (existingReq.result !== undefined) {
            abortWithReason(
              new Error('VaultMetadata đã tồn tại, không thể khởi tạo đè.')
            )
            return
          }
          const addReq = metaStore.add(initialMeta)
          addReq.onerror = () => {
            abortWithReason(
              addReq.error ?? new Error('Không thể ghi VaultMetadata.')
            )
          }
        }
        existingReq.onerror = () => {
          abortWithReason(
            existingReq.error ?? new Error('Lỗi kiểm tra VaultMetadata.')
          )
        }

        tx.oncomplete = () => resolve(initialMeta)
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch khởi tạo VaultMetadata bị hủy.')
          )
        tx.onerror = () => {
          if (!failureReason) {
            failureReason =
              tx.error ?? new Error('Lỗi giao dịch khởi tạo VaultMetadata.')
          }
        }
      })
    }, this.dbName)
  }

  /**
   * Đọc và kiểm tra cấu trúc VaultMetadata hiện tại.
   * Trả về null nếu chưa khởi tạo.
   */
  public async getVaultMetadata(): Promise<VaultMetadata | null> {
    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata | null>((resolve, reject) => {
        const tx = db.transaction([STORE_META], 'readonly')
        const metaStore = tx.objectStore(STORE_META)
        let resultMeta: VaultMetadata | null = null
        let validationError: Error | null = null

        const req = metaStore.get(VAULT_META_ID)
        req.onsuccess = () => {
          if (req.result === undefined) {
            resultMeta = null
            return
          }
          try {
            validateVaultMetadata(req.result)
            resultMeta = req.result
          } catch (err) {
            validationError = err instanceof Error ? err : new Error(String(err))
          }
        }
        req.onerror = () => {
          validationError =
            req.error ?? new Error('Không thể đọc VaultMetadata.')
        }

        tx.oncomplete = () => {
          if (validationError) {
            reject(validationError)
          } else {
            resolve(resultMeta)
          }
        }
        tx.onabort = () =>
          reject(
            validationError ??
              tx.error ??
              new Error('Giao dịch đọc VaultMetadata bị hủy.')
          )
        tx.onerror = () =>
          reject(
            validationError ??
              tx.error ??
              new Error('Lỗi giao dịch đọc VaultMetadata.')
          )
      })
    }, this.dbName)
  }

  /**
   * Đọc VaultMetadata và toàn bộ bản ghi của activeGeneration trong cùng một readonly transaction.
   * Tạo snapshot nhất quán gồm activeGeneration, currentRevision và danh sách envelope.
   */
  public async getConsistentBackupSnapshot(): Promise<ConsistentBackupSnapshot> {
    return withDatabaseConnection(async (db) => {
      return new Promise<ConsistentBackupSnapshot>((resolve, reject) => {
        let failureReason: Error | null = null
        let snapshotResult: ConsistentBackupSnapshot | null = null

        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readonly')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            const req: IDBRequest<EncryptedRecordEnvelope[]> = recordsStore
              .index(INDEX_BY_GENERATION)
              .getAll(IDBKeyRange.only(meta.activeGeneration))

            req.onsuccess = () => {
              try {
                const rawItems = Array.isArray(req.result) ? req.result : []
                const seenIds = new Set<string>()
                const validatedEnvelopes: EncryptedRecordEnvelope[] = []

                for (const item of rawItems) {
                  validateEncryptedEnvelope(item)
                  if (!isValidModuleKey(item.module)) {
                    throw new Error(
                      `Bản ghi "${item.id}" có module không hợp lệ: "${item.module}".`
                    )
                  }
                  if (item.generation !== meta.activeGeneration) {
                    throw new Error(
                      'Phát hiện bản ghi không khớp activeGeneration trong snapshot.'
                    )
                  }
                  if (seenIds.has(item.id)) {
                    throw new Error(
                      `Phát hiện ID bản ghi trùng lặp trong snapshot: "${item.id}".`
                    )
                  }
                  seenIds.add(item.id)
                  validatedEnvelopes.push(item)
                }

                snapshotResult = {
                  vaultMeta: meta,
                  activeGeneration: meta.activeGeneration,
                  currentRevision: meta.currentRevision,
                  envelopes: validatedEnvelopes,
                }
              } catch (err) {
                failureReason =
                  err instanceof Error ? err : new Error(String(err))
              }
            }

            req.onerror = () => {
              failureReason =
                req.error ??
                new Error('Không thể đọc danh sách bản ghi cho snapshot sao lưu.')
            }
          },
          (err) => {
            failureReason = err
          }
        )

        tx.oncomplete = () => {
          if (failureReason) {
            reject(failureReason)
          } else if (snapshotResult) {
            resolve(snapshotResult)
          } else {
            reject(new Error('Không thể tạo snapshot sao lưu nhất quán.'))
          }
        }
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch đọc snapshot sao lưu bị hủy.')
          )
        tx.onerror = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Lỗi giao dịch đọc snapshot sao lưu.')
          )
      })
    }, this.dbName)
  }

  /**
   * Cập nhật lastBackedUpRevision và lastBackupAt sau khi tạo file sao lưu thành công.
   * Ghi đúng sourceRevision đã sao lưu; nếu dữ liệu đã thay đổi tăng currentRevision
   * trong lúc tạo file thì tuyệt đối không đánh dấu revision mới hơn là đã sao lưu.
   */
  public async markBackupExported(
    sourceRevision: number,
    backupCreatedAt: string
  ): Promise<VaultMetadata> {
    if (
      typeof sourceRevision !== 'number' ||
      !Number.isSafeInteger(sourceRevision) ||
      sourceRevision < 0
    ) {
      throw new Error('sourceRevision cần cập nhật không hợp lệ.')
    }
    if (
      typeof backupCreatedAt !== 'string' ||
      backupCreatedAt.trim().length === 0
    ) {
      throw new Error('Thời điểm tạo sao lưu (backupCreatedAt) không hợp lệ.')
    }

    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata>((resolve, reject) => {
        let failureReason: Error | null = null
        let updatedMeta: VaultMetadata | null = null

        const tx = db.transaction([STORE_META], 'readwrite')
        const metaStore = tx.objectStore(STORE_META)

        const abortWithReason = (err: Error) => {
          failureReason = err
          try {
            tx.abort()
          } catch {
            // Bỏ qua
          }
        }

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            if (sourceRevision > meta.currentRevision) {
              abortWithReason(
                new Error(
                  `sourceRevision (${sourceRevision}) không thể lớn hơn currentRevision hiện tại (${meta.currentRevision}).`
                )
              )
              return
            }

            const nextBackedUpRevision = Math.max(
              meta.lastBackedUpRevision,
              sourceRevision
            )

            const nextMeta: VaultMetadata = {
              ...meta,
              lastBackedUpRevision: nextBackedUpRevision,
              lastBackupAt: backupCreatedAt,
              updatedAt: new Date().toISOString(),
            }

            try {
              validateVaultMetadata(nextMeta)
            } catch (err) {
              abortWithReason(
                err instanceof Error ? err : new Error(String(err))
              )
              return
            }

            const putReq = metaStore.put(nextMeta)
            putReq.onsuccess = () => {
              updatedMeta = nextMeta
            }
            putReq.onerror = () => {
              abortWithReason(
                putReq.error ??
                  new Error('Không thể cập nhật trạng thái sao lưu trong VaultMetadata.')
              )
            }
          },
          abortWithReason
        )

        tx.oncomplete = () => {
          if (updatedMeta) {
            resolve(updatedMeta)
          } else {
            reject(
              new Error('Giao dịch cập nhật sao lưu hoàn tất nhưng thiếu kết quả.')
            )
          }
        }
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch cập nhật trạng thái sao lưu bị hủy.')
          )
        tx.onerror = () => {
          if (!failureReason) {
            failureReason =
              tx.error ??
              new Error('Lỗi giao dịch cập nhật trạng thái sao lưu.')
          }
        }
      })
    }, this.dbName)
  }

  /**
   * Thực hiện một readwrite transaction duy nhất để khôi phục dữ liệu:
   * - Ghi toàn bộ bản ghi đã mã hóa lại vào generation mới (activeGeneration + 1).
   * - Chỉ đổi activeGeneration sang nextGeneration khi mọi thao tác ghi thành công.
   * - Tăng currentRevision đúng 1 lần cho lần khôi phục.
   * - Không đánh dấu revision mới là đã sao lưu (giữ nguyên lastBackedUpRevision).
   * - Giữ nguyên generation cũ và không xóa dữ liệu cũ.
   */
  public async commitGenerationRestore(
    params: CommitGenerationRestoreParams
  ): Promise<VaultMetadata> {
    const { expectedCurrentGeneration, expectedCurrentRevision, nextGeneration, envelopes } = params

    if (
      typeof expectedCurrentGeneration !== 'number' ||
      !Number.isSafeInteger(expectedCurrentGeneration) ||
      expectedCurrentGeneration < 1
    ) {
      throw new Error('expectedCurrentGeneration không hợp lệ.')
    }
    if (!Number.isSafeInteger(expectedCurrentRevision) || expectedCurrentRevision < 0) {
      throw new Error('expectedCurrentRevision không hợp lệ.')
    }
    if (nextGeneration !== expectedCurrentGeneration + 1) {
      throw new Error('nextGeneration bắt buộc phải bằng expectedCurrentGeneration + 1.')
    }
    if (!Array.isArray(envelopes)) {
      throw new Error('Danh sách bản ghi khôi phục phải là một mảng.')
    }

    const seenIds = new Set<string>()
    for (const env of envelopes) {
      validateEncryptedEnvelope(env)
      if (!isValidModuleKey(env.module)) {
        throw new Error(`Module "${env.module}" của bản ghi "${env.id}" không hợp lệ.`)
      }
      if (env.generation !== nextGeneration) {
        throw new Error(
          `Bản ghi "${env.id}" có generation (${env.generation}) không khớp với nextGeneration (${nextGeneration}).`
        )
      }
      if (seenIds.has(env.id)) {
        throw new Error(
          `Danh sách bản ghi khôi phục chứa ID bị trùng lặp: "${env.id}".`
        )
      }
      seenIds.add(env.id)
    }

    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata>((resolve, reject) => {
        let failureReason: Error | null = null
        let updatedMeta: VaultMetadata | null = null

        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readwrite')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        const abortWithReason = (err: Error) => {
          if (!failureReason) {
            failureReason = err
          }
          try {
            tx.abort()
          } catch {
            // Bỏ qua nếu transaction đã kết thúc
          }
        }

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            if (meta.currentRevision !== expectedCurrentRevision) {
              abortWithReason(new Error('Dữ liệu đã thay đổi trong lúc chuẩn bị khôi phục. Hãy kiểm tra lại và thử lại.'))
              return
            }
            if (meta.activeGeneration !== expectedCurrentGeneration) {
              abortWithReason(
                new Error(
                  `activeGeneration hiện tại (${meta.activeGeneration}) đã thay đổi so với dự kiến (${expectedCurrentGeneration}).`
                )
              )
              return
            }

            const finalizeMetaSwitch = () => {
              const nextMeta: VaultMetadata = {
                ...meta,
                activeGeneration: nextGeneration,
                currentRevision: meta.currentRevision + 1,
                updatedAt: new Date().toISOString(),
              }

              try {
                validateVaultMetadata(nextMeta)
              } catch (err) {
                abortWithReason(
                  err instanceof Error ? err : new Error(String(err))
                )
                return
              }

              const putMetaReq = metaStore.put(nextMeta)
              putMetaReq.onsuccess = () => {
                updatedMeta = nextMeta
              }
              putMetaReq.onerror = () => {
                abortWithReason(
                  putMetaReq.error ??
                    new Error('Không thể chuyển đổi activeGeneration trong VaultMetadata.')
                )
              }
            }

            if (envelopes.length === 0) {
              finalizeMetaSwitch()
              return
            }

            let addedCount = 0
            for (const env of envelopes) {
              const addReq = recordsStore.add(env)
              addReq.onsuccess = () => {
                addedCount += 1
                if (addedCount === envelopes.length) {
                  finalizeMetaSwitch()
                }
              }
              addReq.onerror = () => {
                abortWithReason(
                  addReq.error ??
                    new Error(
                      `Không thể ghi bản ghi "${env.id}" vào generation ${nextGeneration}.`
                    )
                )
              }
            }
          },
          abortWithReason
        )

        tx.oncomplete = () => {
          if (updatedMeta) {
            resolve(updatedMeta)
          } else {
            reject(
              new Error('Giao dịch khôi phục hoàn tất nhưng thiếu VaultMetadata mới.')
            )
          }
        }
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error(
                'Giao dịch khôi phục bị hủy; generation cũ và dữ liệu hiện tại được giữ nguyên.'
              )
          )
        tx.onerror = () => {
          if (!failureReason) {
            failureReason =
              tx.error ?? new Error('Lỗi trong giao dịch khôi phục dữ liệu.')
          }
        }
      })
    }, this.dbName)
  }

  /**
   * Commit an encrypted Finance batch atomically with optimistic generation/revision checks.
   * Cipher work is completed before opening the IndexedDB readwrite transaction.
   */
  public async commitFinanceMutation(params: FinanceMutationCommitParams): Promise<VaultMetadata> {
    const seen = new Set<string>()
    for (const envelope of params.envelopes) {
      validateEncryptedEnvelope(envelope)
      if (envelope.module !== 'finance' || envelope.generation !== params.expectedCurrentGeneration) throw new Error('Finance batch chứa module hoặc generation không hợp lệ.')
      if (seen.has(envelope.id)) throw new Error(`Finance batch có ID trùng: ${envelope.id}.`)
      seen.add(envelope.id)
    }
    for (const id of params.deleteIds) {
      if (!id.trim() || seen.has(id)) throw new Error('Finance batch có ID xóa không hợp lệ hoặc bị trùng.')
      seen.add(id)
    }
    if (seen.size === 0) throw new Error('Finance batch không có thay đổi.')

    return withDatabaseConnection(async (db) => new Promise<VaultMetadata>((resolve, reject) => {
      let failureReason: Error | null = null
      let updatedMeta: VaultMetadata | null = null
      const tx = db.transaction([STORE_META, STORE_RECORDS], 'readwrite')
      const metaStore = tx.objectStore(STORE_META)
      const recordsStore = tx.objectStore(STORE_RECORDS)
      const abortWithReason = (error: Error) => {
        if (!failureReason) failureReason = error
        try { tx.abort() } catch { /* transaction already finished */ }
      }
      readVaultMetadataInTx(metaStore, (meta) => {
        if (meta.activeGeneration !== params.expectedCurrentGeneration || meta.currentRevision !== params.expectedCurrentRevision) {
          abortWithReason(new Error('Finance revision conflict: dữ liệu đã thay đổi đồng thời.'))
          return
        }
        let remaining = params.envelopes.length + params.deleteIds.length
        const finishOne = () => {
          remaining -= 1
          if (remaining !== 0) return
          const nextMeta: VaultMetadata = { ...meta, currentRevision: meta.currentRevision + 1, updatedAt: new Date().toISOString() }
          try { validateVaultMetadata(nextMeta) } catch (error) { abortWithReason(error instanceof Error ? error : new Error(String(error))); return }
          const putMeta = metaStore.put(nextMeta)
          putMeta.onsuccess = () => { updatedMeta = nextMeta }
          putMeta.onerror = () => abortWithReason(putMeta.error ?? new Error('Không thể cập nhật Finance revision.'))
        }
        for (const envelope of params.envelopes) {
          const request = recordsStore.put(envelope)
          request.onsuccess = finishOne
          request.onerror = () => abortWithReason(request.error ?? new Error('Không thể ghi bản ghi Finance đã mã hóa.'))
        }
        for (const id of params.deleteIds) {
          const key: [number, string] = [meta.activeGeneration, id]
          const check = recordsStore.get(key)
          check.onsuccess = () => {
            if (check.result === undefined) { abortWithReason(new Error(`Không tìm thấy bản ghi Finance cần xóa: ${id}.`)); return }
            const request = recordsStore.delete(key)
            request.onsuccess = finishOne
            request.onerror = () => abortWithReason(request.error ?? new Error('Không thể xóa bản ghi Finance.'))
          }
          check.onerror = () => abortWithReason(check.error ?? new Error('Không thể xác nhận bản ghi Finance cần xóa.'))
        }
      }, abortWithReason)
      tx.oncomplete = () => updatedMeta ? resolve(updatedMeta) : reject(new Error('Finance commit hoàn tất nhưng thiếu metadata.'))
      tx.onabort = () => reject(failureReason ?? tx.error ?? new Error('Finance commit bị hủy; dữ liệu trước đó được giữ nguyên.'))
      tx.onerror = () => { if (!failureReason) failureReason = tx.error ?? new Error('Lỗi khi ghi Finance.') }
    }), this.dbName)
  }

  /**
   * Commit a generalized multi-module encrypted batch atomically in one [STORE_META, STORE_RECORDS]
   * readwrite transaction with mandatory Generation Guard and per-record CAS preconditions.
   * All WebCrypto encryption must complete before calling this method.
   */
  public async commitEncryptedMutationBatch(
    params: EncryptedMutationBatchParams
  ): Promise<VaultMetadata> {
    validateEncryptedMutationBatchParams(params)

    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata>((resolve, reject) => {
        let aborted = false
        let failureReason: Error | null = null
        let updatedMeta: VaultMetadata | null = null

        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readwrite')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        const abortWithReason = (err: Error) => {
          if (!aborted) {
            aborted = true
            failureReason = err
          }
          try {
            tx.abort()
          } catch {
            // Transaction already finished
          }
        }

        const executeWrites = (meta: VaultMetadata) => {
          if (aborted) return
          let writesRemaining = params.updates.length + params.creates.length
          const finishOneWrite = () => {
            if (aborted) return
            writesRemaining -= 1
            if (writesRemaining !== 0) return

            const nextMeta: VaultMetadata = {
              ...meta,
              currentRevision: meta.currentRevision + 1,
              updatedAt: nextMonotonicIsoTimestamp(meta.updatedAt),
            }
            try {
              validateVaultMetadata(nextMeta)
            } catch (err) {
              abortWithReason(
                err instanceof Error ? err : new Error(String(err))
              )
              return
            }

            const putMetaReq = metaStore.put(nextMeta)
            putMetaReq.onsuccess = () => {
              updatedMeta = nextMeta
            }
            putMetaReq.onerror = () => {
              abortWithReason(
                putMetaReq.error ??
                  new Error('Không thể cập nhật VaultMetadata trong batch.')
              )
            }
          }

          for (const update of params.updates) {
            const putReq = recordsStore.put(update.envelope)
            putReq.onsuccess = finishOneWrite
            putReq.onerror = () => {
              abortWithReason(
                putReq.error ??
                  new Error(`Không thể cập nhật bản ghi "${update.envelope.id}" trong batch.`)
              )
            }
          }

          for (const create of params.creates) {
            const addReq = recordsStore.add(create)
            addReq.onsuccess = finishOneWrite
            addReq.onerror = () => {
              abortWithReason(
                addReq.error ??
                  new Error(`Không thể thêm bản ghi "${create.id}" trong batch.`)
              )
            }
          }
        }

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            if (aborted) return
            if (meta.activeGeneration !== params.expectedGeneration) {
              abortWithReason(
                new MutationConflictError(
                  'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
                  'GENERATION_MISMATCH'
                )
              )
              return
            }
            if (
              params.expectedCurrentRevision !== undefined &&
              meta.currentRevision !== params.expectedCurrentRevision
            ) {
              abortWithReason(
                new MutationConflictError(
                  'Xung đột phiên bản VaultMetadata: dữ liệu vừa thay đổi đồng thời.',
                  'ENVELOPE_CONFLICT'
                )
              )
              return
            }

            let checksRemaining = params.updates.length + params.creates.length
            const finishOneCheck = () => {
              if (aborted) return
              checksRemaining -= 1
              if (checksRemaining === 0) {
                executeWrites(meta)
              }
            }

            for (const update of params.updates) {
              const key: [number, string] = [meta.activeGeneration, update.envelope.id]
              const checkReq = recordsStore.get(key)
              checkReq.onsuccess = () => {
                if (aborted) return
                const existing = checkReq.result
                if (existing === undefined) {
                  abortWithReason(
                    new MutationConflictError(
                      `Không thể cập nhật: Bản ghi "${update.envelope.id}" không tồn tại.`,
                      'MISSING_RECORD'
                    )
                  )
                  return
                }
                try {
                  validateEncryptedEnvelope(existing)
                } catch (err) {
                  abortWithReason(
                    err instanceof Error ? err : new Error(String(err))
                  )
                  return
                }
                if (existing.module !== update.envelope.module) {
                  abortWithReason(
                    new MutationConflictError(
                      'Không được phép thay đổi module của bản ghi khi cập nhật.',
                      'MODULE_MISMATCH'
                    )
                  )
                  return
                }
                if (existing.updatedAt !== update.expectedEnvelopeUpdatedAt) {
                  abortWithReason(
                    new MutationConflictError(
                      'Xung đột phiên bản bản ghi: dữ liệu đã được cập nhật ở nơi khác.',
                      'ENVELOPE_CONFLICT'
                    )
                  )
                  return
                }
                finishOneCheck()
              }
              checkReq.onerror = () => {
                abortWithReason(
                  checkReq.error ??
                    new Error(`Không thể kiểm tra bản ghi "${update.envelope.id}" trong batch.`)
                )
              }
            }

            for (const create of params.creates) {
              const key: [number, string] = [meta.activeGeneration, create.id]
              const checkReq = recordsStore.get(key)
              checkReq.onsuccess = () => {
                if (aborted) return
                if (checkReq.result !== undefined) {
                  abortWithReason(
                    new MutationConflictError(
                      `Bản ghi có ID "${create.id}" đã tồn tại.`,
                      'ALREADY_EXISTS'
                    )
                  )
                  return
                }
                finishOneCheck()
              }
              checkReq.onerror = () => {
                abortWithReason(
                  checkReq.error ??
                    new Error(`Không thể kiểm tra trùng ID "${create.id}" trong batch.`)
                )
              }
            }
          },
          abortWithReason
        )

        tx.oncomplete = () => {
          if (updatedMeta) {
            resolve(updatedMeta)
          } else {
            reject(
              new Error('Giao dịch batch hoàn tất nhưng thiếu VaultMetadata mới.')
            )
          }
        }
        tx.onabort = () => {
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch batch bị hủy; không có thay đổi nào được ghi.')
          )
        }
        tx.onerror = () => {
          if (!failureReason) {
            failureReason =
              tx.error ?? new Error('Lỗi trong giao dịch batch.')
          }
        }
      })
    }, this.dbName)
  }
  /**
   * Thêm một bản ghi đã mã hóa (EncryptedRecordEnvelope) mới vào store 'records'.
   */
  public async insertEnvelope(
    envelope: EncryptedRecordEnvelope,
    options?: InsertEnvelopeOptions
  ): Promise<VaultMetadata> {
    validateEncryptedEnvelope(envelope)
    if (!isValidModuleKey(envelope.module)) {
      throw new Error(`Module "${envelope.module}" không hợp lệ.`)
    }

    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata>((resolve, reject) => {
        let failureReason: Error | null = null
        let updatedMeta: VaultMetadata | null = null

        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readwrite')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        const abortWithReason = (err: Error) => {
          if (!failureReason) failureReason = err
          try {
            tx.abort()
          } catch {
            // Bỏ qua
          }
        }

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            if (
              options?.expectedGeneration !== undefined &&
              meta.activeGeneration !== options.expectedGeneration
            ) {
              abortWithReason(
                new MutationConflictError(
                  'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
                )
              )
              return
            }

            if (envelope.generation !== meta.activeGeneration) {
              abortWithReason(
                new Error(
                  `Generation của bản ghi (${envelope.generation}) không khớp với activeGeneration (${meta.activeGeneration}).`
                )
              )
              return
            }

            const key: [number, string] = [meta.activeGeneration, envelope.id]
            const checkReq = recordsStore.get(key)

            checkReq.onsuccess = () => {
              if (checkReq.result !== undefined) {
                abortWithReason(
                  new Error(
                    `Bản ghi có ID "${envelope.id}" đã tồn tại. Không thể thêm trùng ID.`
                  )
                )
                return
              }

              const addReq = recordsStore.add(envelope)
              addReq.onerror = () => {
                abortWithReason(
                  addReq.error ?? new Error('Không thể thêm bản ghi mới.')
                )
              }

              addReq.onsuccess = () => {
                const nextMeta: VaultMetadata = {
                  ...meta,
                  currentRevision: meta.currentRevision + 1,
                  updatedAt: new Date().toISOString(),
                }

                try {
                  validateVaultMetadata(nextMeta)
                } catch (err) {
                  abortWithReason(
                    err instanceof Error ? err : new Error(String(err))
                  )
                  return
                }

                const putMetaReq = metaStore.put(nextMeta)
                putMetaReq.onsuccess = () => {
                  updatedMeta = nextMeta
                }
                putMetaReq.onerror = () => {
                  abortWithReason(
                    putMetaReq.error ??
                      new Error('Không thể cập nhật currentRevision.')
                  )
                }
              }
            }

            checkReq.onerror = () => {
              abortWithReason(
                checkReq.error ??
                  new Error('Không thể kiểm tra sự tồn tại của bản ghi.')
              )
            }
          },
          abortWithReason
        )

        tx.oncomplete = () => {
          if (updatedMeta) {
            resolve(updatedMeta)
          } else {
            reject(new Error('Giao dịch hoàn tất nhưng thiếu VaultMetadata mới.'))
          }
        }
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch thêm bản ghi đã bị hủy và hoàn tác.')
          )
        tx.onerror = () => {
          if (!failureReason) {
            failureReason = tx.error ?? new Error('Lỗi giao dịch thêm bản ghi.')
          }
        }
      })
    }, this.dbName)
  }

  /**
   * Cập nhật một bản ghi đã mã hóa (EncryptedRecordEnvelope) đang tồn tại.
   */
  public async updateEnvelope(
    envelope: EncryptedRecordEnvelope,
    options?: UpdateEnvelopeOptions
  ): Promise<VaultMetadata> {
    validateEncryptedEnvelope(envelope)
    if (!isValidModuleKey(envelope.module)) {
      throw new Error(`Module "${envelope.module}" không hợp lệ.`)
    }

    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata>((resolve, reject) => {
        let failureReason: Error | null = null
        let updatedMeta: VaultMetadata | null = null

        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readwrite')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        const abortWithReason = (err: Error) => {
          if (!failureReason) failureReason = err
          try {
            tx.abort()
          } catch {
            // Bỏ qua
          }
        }

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            if (
              options?.expectedGeneration !== undefined &&
              meta.activeGeneration !== options.expectedGeneration
            ) {
              abortWithReason(
                new MutationConflictError(
                  'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
                )
              )
              return
            }

            if (envelope.generation !== meta.activeGeneration) {
              abortWithReason(
                new Error(
                  `Generation của bản ghi (${envelope.generation}) không khớp với activeGeneration (${meta.activeGeneration}).`
                )
              )
              return
            }

            const key: [number, string] = [meta.activeGeneration, envelope.id]
            const existingReq = recordsStore.get(key)

            existingReq.onsuccess = () => {
              if (existingReq.result === undefined) {
                abortWithReason(
                  new Error(
                    `Không thể cập nhật: Bản ghi có ID "${envelope.id}" không tồn tại.`
                  )
                )
                return
              }

              try {
                validateEncryptedEnvelope(existingReq.result)
              } catch (err) {
                abortWithReason(
                  err instanceof Error ? err : new Error(String(err))
                )
                return
              }

              if (existingReq.result.module !== envelope.module) {
                abortWithReason(
                  new Error(
                    'Không được phép thay đổi module của bản ghi khi cập nhật.'
                  )
                )
                return
              }

              if (
                options?.expectedUpdatedAt !== undefined &&
                existingReq.result.updatedAt !== options.expectedUpdatedAt
              ) {
                abortWithReason(
                  new MutationConflictError(
                    'Xung đột phiên bản bản ghi: dữ liệu đã được cập nhật ở nơi khác.'
                  )
                )
                return
              }

              const putRecordReq = recordsStore.put(envelope)
              putRecordReq.onerror = () => {
                abortWithReason(
                  putRecordReq.error ?? new Error('Không thể cập nhật bản ghi.')
                )
              }

              putRecordReq.onsuccess = () => {
                const nextMeta: VaultMetadata = {
                  ...meta,
                  currentRevision: meta.currentRevision + 1,
                  updatedAt: new Date().toISOString(),
                }

                try {
                  validateVaultMetadata(nextMeta)
                } catch (err) {
                  abortWithReason(
                    err instanceof Error ? err : new Error(String(err))
                  )
                  return
                }

                const putMetaReq = metaStore.put(nextMeta)
                putMetaReq.onsuccess = () => {
                  updatedMeta = nextMeta
                }
                putMetaReq.onerror = () => {
                  abortWithReason(
                    putMetaReq.error ??
                      new Error('Không thể cập nhật currentRevision.')
                  )
                }
              }
            }

            existingReq.onerror = () => {
              abortWithReason(
                existingReq.error ??
                  new Error('Không thể đọc bản ghi hiện tại để cập nhật.')
              )
            }
          },
          abortWithReason
        )

        tx.oncomplete = () => {
          if (updatedMeta) {
            resolve(updatedMeta)
          } else {
            reject(
              new Error('Giao dịch cập nhật hoàn tất nhưng thiếu VaultMetadata.')
            )
          }
        }
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch cập nhật bản ghi đã bị hủy và hoàn tác.')
          )
        tx.onerror = () => {
          if (!failureReason) {
            failureReason =
              tx.error ?? new Error('Lỗi giao dịch cập nhật bản ghi.')
          }
        }
      })
    }, this.dbName)
  }

  /**
   * Đọc một bản ghi đã mã hóa (EncryptedRecordEnvelope) theo ID trong activeGeneration.
   */
  public async getEnvelopeById(
    id: string
  ): Promise<EncryptedRecordEnvelope | null> {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('ID bản ghi cần đọc không hợp lệ.')
    }

    return withDatabaseConnection(async (db) => {
      return new Promise<EncryptedRecordEnvelope | null>((resolve, reject) => {
        let failureReason: Error | null = null
        let foundEnvelope: EncryptedRecordEnvelope | null = null

        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readonly')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            const key: [number, string] = [meta.activeGeneration, id]
            const getReq = recordsStore.get(key)

            getReq.onsuccess = () => {
              if (getReq.result === undefined) {
                foundEnvelope = null
                return
              }
              try {
                validateEncryptedEnvelope(getReq.result)
                if (
                  getReq.result.id !== id ||
                  getReq.result.generation !== meta.activeGeneration
                ) {
                  throw new Error('Khóa bản ghi đọc ra không khớp với yêu cầu.')
                }
                foundEnvelope = getReq.result
              } catch (err) {
                failureReason =
                  err instanceof Error ? err : new Error(String(err))
              }
            }

            getReq.onerror = () => {
              failureReason =
                getReq.error ?? new Error('Không thể đọc bản ghi từ IndexedDB.')
            }
          },
          (err) => {
            failureReason = err
          }
        )

        tx.oncomplete = () => {
          if (failureReason) {
            reject(failureReason)
          } else {
            resolve(foundEnvelope)
          }
        }
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch đọc bản ghi bị hủy.')
          )
        tx.onerror = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Lỗi giao dịch đọc bản ghi.')
          )
      })
    }, this.dbName)
  }

  /**
   * Liệt kê danh sách các EncryptedRecordEnvelope thuộc activeGeneration hiện tại.
   */
  public async listEnvelopes(
    moduleFilter?: ModuleKey
  ): Promise<EncryptedRecordEnvelope[]> {
    if (moduleFilter !== undefined && !isValidModuleKey(moduleFilter)) {
      throw new Error(`Bộ lọc module "${String(moduleFilter)}" không hợp lệ.`)
    }

    return withDatabaseConnection(async (db) => {
      return new Promise<EncryptedRecordEnvelope[]>((resolve, reject) => {
        let failureReason: Error | null = null
        const validatedList: EncryptedRecordEnvelope[] = []

        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readonly')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            const req: IDBRequest<EncryptedRecordEnvelope[]> = moduleFilter
              ? recordsStore
                  .index(INDEX_BY_GENERATION_MODULE)
                  .getAll(IDBKeyRange.only([meta.activeGeneration, moduleFilter]))
              : recordsStore
                  .index(INDEX_BY_GENERATION)
                  .getAll(IDBKeyRange.only(meta.activeGeneration))

            req.onsuccess = () => {
              try {
                const rawItems = Array.isArray(req.result) ? req.result : []
                const seenIds = new Set<string>()

                for (const item of rawItems) {
                  validateEncryptedEnvelope(item)
                  if (item.generation !== meta.activeGeneration) {
                    throw new Error(
                      'Phát hiện bản ghi sai lệch generation khi liệt kê.'
                    )
                  }
                  if (moduleFilter && item.module !== moduleFilter) {
                    throw new Error(
                      'Phát hiện bản ghi sai lệch module khi liệt kê.'
                    )
                  }
                  if (seenIds.has(item.id)) {
                    throw new Error(
                      `Phát hiện ID bản ghi trùng lặp bất thường: "${item.id}".`
                    )
                  }
                  seenIds.add(item.id)
                  validatedList.push(item)
                }
              } catch (err) {
                failureReason =
                  err instanceof Error ? err : new Error(String(err))
              }
            }

            req.onerror = () => {
              failureReason =
                req.error ?? new Error('Không thể liệt kê danh sách bản ghi.')
            }
          },
          (err) => {
            failureReason = err
          }
        )

        tx.oncomplete = () => {
          if (failureReason) {
            reject(failureReason)
          } else {
            resolve(validatedList)
          }
        }
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch liệt kê bản ghi bị hủy.')
          )
        tx.onerror = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Lỗi giao dịch liệt kê bản ghi.')
          )
      })
    }, this.dbName)
  }

  /**
   * Xóa một bản ghi theo ID trong activeGeneration hiện tại.
   */
  public async deleteRecord(
    id: string,
    options?: DeleteRecordOptions
  ): Promise<VaultMetadata> {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('ID bản ghi cần xóa không hợp lệ.')
    }

    return withDatabaseConnection(async (db) => {
      return new Promise<VaultMetadata>((resolve, reject) => {
        let failureReason: Error | null = null
        let updatedMeta: VaultMetadata | null = null

        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readwrite')
        const metaStore = tx.objectStore(STORE_META)
        const recordsStore = tx.objectStore(STORE_RECORDS)

        const abortWithReason = (err: Error) => {
          if (!failureReason) failureReason = err
          try {
            tx.abort()
          } catch {
            // Bỏ qua
          }
        }

        readVaultMetadataInTx(
          metaStore,
          (meta) => {
            if (
              options?.expectedGeneration !== undefined &&
              meta.activeGeneration !== options.expectedGeneration
            ) {
              abortWithReason(
                new MutationConflictError(
                  'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
                )
              )
              return
            }

            const key: [number, string] = [meta.activeGeneration, id]
            const existingReq = recordsStore.get(key)

            existingReq.onsuccess = () => {
              if (existingReq.result === undefined) {
                abortWithReason(
                  new Error(
                    `Không thể xóa: Bản ghi có ID "${id}" không tồn tại.`
                  )
                )
                return
              }

              try {
                validateEncryptedEnvelope(existingReq.result)
              } catch (err) {
                abortWithReason(
                  err instanceof Error ? err : new Error(String(err))
                )
                return
              }

              if (
                options?.expectedModule !== undefined &&
                existingReq.result.module !== options.expectedModule
              ) {
                abortWithReason(
                  new Error(
                    'Module bản ghi cần xóa không khớp với module yêu cầu.'
                  )
                )
                return
              }

              if (
                options?.expectedEnvelopeUpdatedAt !== undefined &&
                existingReq.result.updatedAt !== options.expectedEnvelopeUpdatedAt
              ) {
                abortWithReason(
                  new MutationConflictError(
                    'Xung đột phiên bản bản ghi: bản ghi đã được cập nhật ở nơi khác trước khi xóa.'
                  )
                )
                return
              }

              const deleteReq = recordsStore.delete(key)
              deleteReq.onerror = () => {
                abortWithReason(
                  deleteReq.error ?? new Error('Không thể xóa bản ghi.')
                )
              }

              deleteReq.onsuccess = () => {
                const nextMeta: VaultMetadata = {
                  ...meta,
                  currentRevision: meta.currentRevision + 1,
                  updatedAt: new Date().toISOString(),
                }

                try {
                  validateVaultMetadata(nextMeta)
                } catch (err) {
                  abortWithReason(
                    err instanceof Error ? err : new Error(String(err))
                  )
                  return
                }

                const putMetaReq = metaStore.put(nextMeta)
                putMetaReq.onsuccess = () => {
                  updatedMeta = nextMeta
                }
                putMetaReq.onerror = () => {
                  abortWithReason(
                    putMetaReq.error ??
                      new Error('Không thể cập nhật currentRevision khi xóa.')
                  )
                }
              }
            }

            existingReq.onerror = () => {
              abortWithReason(
                existingReq.error ??
                  new Error('Không thể kiểm tra bản ghi trước khi xóa.')
              )
            }
          },
          abortWithReason
        )

        tx.oncomplete = () => {
          if (updatedMeta) {
            resolve(updatedMeta)
          } else {
            reject(
              new Error('Giao dịch xóa hoàn tất nhưng thiếu VaultMetadata mới.')
            )
          }
        }
        tx.onabort = () =>
          reject(
            failureReason ??
              tx.error ??
              new Error('Giao dịch xóa bản ghi đã bị hủy và hoàn tác.')
          )
        tx.onerror = () => {
          if (!failureReason) {
            failureReason = tx.error ?? new Error('Lỗi giao dịch xóa bản ghi.')
          }
        }
      })
    }, this.dbName)
  }

  // ==========================================================================
  // Các phương thức bậc cao kết hợp Mã hóa M0.2 (ngoài transaction) + Lưu trữ M0.3
  // ==========================================================================

  public async createEncryptedRecord<T>(
    key: CryptoKey,
    params: CreateEncryptedRecordParams<T>
  ): Promise<{ envelope: EncryptedRecordEnvelope; vaultMeta: VaultMetadata }> {
    const meta = await this.getVaultMetadata()
    if (!meta) {
      throw new Error('VaultMetadata chưa được khởi tạo.')
    }
    if (
      params.expectedGeneration !== undefined &&
      meta.activeGeneration !== params.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }

    const now = new Date().toISOString()
    const recordMetadata: RecordMetadata = {
      id: params.id,
      module: params.module,
      schemaVersion: params.schemaVersion ?? 1,
      generation: params.expectedGeneration ?? meta.activeGeneration,
      createdAt: now,
      updatedAt: now,
    }

    const envelope = await encryptRecord<T>(key, recordMetadata, params.data)
    const updatedVaultMeta = await this.insertEnvelope(
      envelope,
      params.expectedGeneration !== undefined
        ? { expectedGeneration: params.expectedGeneration }
        : undefined
    )

    return {
      envelope,
      vaultMeta: updatedVaultMeta,
    }
  }

  public async updateEncryptedRecord<T>(
    key: CryptoKey,
    params: UpdateEncryptedRecordParams<T>
  ): Promise<{ envelope: EncryptedRecordEnvelope; vaultMeta: VaultMetadata }> {
    if (params.expectedGeneration !== undefined) {
      const vaultMeta = await this.getVaultMetadata()
      if (!vaultMeta || vaultMeta.activeGeneration !== params.expectedGeneration) {
        throw new MutationConflictError(
          'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
        )
      }
    }

    const existingEnvelope = await this.getEnvelopeById(params.id)
    if (!existingEnvelope) {
      throw new Error(
        `Không thể cập nhật: Bản ghi có ID "${params.id}" không tồn tại.`
      )
    }
    if (existingEnvelope.module !== params.module) {
      throw new Error('Module cập nhật không khớp với module của bản ghi hiện có.')
    }
    if (
      params.expectedGeneration !== undefined &&
      existingEnvelope.generation !== params.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    if (
      params.expectedEnvelopeUpdatedAt !== undefined &&
      existingEnvelope.updatedAt !== params.expectedEnvelopeUpdatedAt
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản bản ghi: dữ liệu đã được cập nhật ở nơi khác.'
      )
    }

    const recordMetadata: RecordMetadata = {
      id: existingEnvelope.id,
      module: existingEnvelope.module,
      schemaVersion: params.schemaVersion ?? existingEnvelope.schemaVersion,
      generation: existingEnvelope.generation,
      createdAt: existingEnvelope.createdAt,
      updatedAt: nextMonotonicIsoTimestamp(existingEnvelope.updatedAt),
    }

    const nextEnvelope = await encryptRecord<T>(key, recordMetadata, params.data)
    const envelopeOptions: UpdateEnvelopeOptions | undefined =
      params.expectedEnvelopeUpdatedAt !== undefined ||
      params.expectedGeneration !== undefined
        ? {
            ...(params.expectedEnvelopeUpdatedAt !== undefined
              ? { expectedUpdatedAt: params.expectedEnvelopeUpdatedAt }
              : {}),
            ...(params.expectedGeneration !== undefined
              ? { expectedGeneration: params.expectedGeneration }
              : {}),
          }
        : undefined
    const updatedVaultMeta = await this.updateEnvelope(nextEnvelope, envelopeOptions)

    return {
      envelope: nextEnvelope,
      vaultMeta: updatedVaultMeta,
    }
  }

  public async getDecryptedRecordById<T>(
    key: CryptoKey,
    id: string
  ): Promise<DecryptedRecordItem<T> | null> {
    const envelope = await this.getEnvelopeById(id)
    if (!envelope) {
      return null
    }
    return decryptRecord<T>(key, envelope)
  }

  public async listDecryptedRecords<T>(
    key: CryptoKey,
    moduleFilter?: ModuleKey
  ): Promise<Array<DecryptedRecordItem<T>>> {
    const envelopes = await this.listEnvelopes(moduleFilter)
    const results: Array<DecryptedRecordItem<T>> = []
    for (const env of envelopes) {
      const item = await decryptRecord<T>(key, env)
      results.push(item)
    }
    return results
  }
}



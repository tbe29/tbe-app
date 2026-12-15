/**
 * MyLife – Personal OS | Encrypted Backup & Restore Self-Test (Milestone 0.5)
 *
 * Nguyên tắc an toàn:
 * - Chạy hoàn toàn trên một cơ sở dữ liệu tạm có tên ngẫu nhiên riêng biệt.
 * - Đóng toàn bộ kết nối và xóa DB tạm thành công trước khi báo đạt. Nếu thao tác
 *   xóa DB tạm bị chặn (onblocked) hoặc lỗi, báo lỗi ngay thay vì coi là thành công.
 * - Tuyệt đối không ghi mật khẩu, BackupKey, VaultKey hay plaintext ra console.
 */

import { base64ToBytes, bytesToBase64, wipeBuffer } from '../../utils/encoding'
import {
  createVaultCanary,
  encryptRecord,
  type EncryptedRecordEnvelope,
} from '../encryption/cryptoService'
import type {
  SelfTestItemResult,
  SelfTestSuiteReport,
} from '../encryption/cryptoSelfTest'
import {
  closeDatabaseConnection,
  INDEX_BY_GENERATION,
  openMyLifeDatabase,
} from '../storage/db'
import { EncryptedRepository } from '../storage/encryptedRepository'
import {
  MYLIFE_DB_NAME,
  STORE_META,
  STORE_RECORDS,
  type AppSettings,
  type DashboardConfig,
} from '../../types/models'
import {
  encryptBackupBundle,
  executePreparedRestore,
  exportEncryptedBackup,
  MAX_BACKUP_FILE_BYTES,
  MAX_BACKUP_RECORDS,
  prepareBackupRestoreFromFile,
  prepareBackupRestoreFromText,
  validateBackupFileSize,
  validateBackupRecordCount,
  type BackupRecordItem,
  type MyLifeBackupFile,
} from './backupService'

interface RealDbState {
  supported: boolean
  existed: boolean
  metaCount: number
  recordsCount: number
}

async function snapshotRealDb(): Promise<RealDbState> {
  if (
    typeof window === 'undefined' ||
    !window.indexedDB ||
    typeof window.indexedDB.databases !== 'function'
  ) {
    return { supported: false, existed: false, metaCount: 0, recordsCount: 0 }
  }

  const dbs = await window.indexedDB.databases()
  const exists = dbs.some((d) => d.name === MYLIFE_DB_NAME)
  if (!exists) {
    return { supported: true, existed: false, metaCount: 0, recordsCount: 0 }
  }

  const db = await openMyLifeDatabase(MYLIFE_DB_NAME)
  try {
    return await new Promise<RealDbState>((resolve, reject) => {
      const tx = db.transaction([STORE_META, STORE_RECORDS], 'readonly')
      const mReq = tx.objectStore(STORE_META).count()
      const rReq = tx.objectStore(STORE_RECORDS).count()
      let metaCount = 0
      let recordsCount = 0
      mReq.onsuccess = () => {
        metaCount = mReq.result
      }
      rReq.onsuccess = () => {
        recordsCount = rReq.result
      }
      tx.oncomplete = () =>
        resolve({ supported: true, existed: true, metaCount, recordsCount })
      tx.onerror = () =>
        reject(tx.error ?? new Error('Không thể đọc trạng thái mylife_db.'))
    })
  } finally {
    closeDatabaseConnection(db)
  }
}

/**
 * Xóa DB tạm nghiêm ngặt: nếu bị chặn (onblocked) hoặc lỗi (onerror) đều báo lỗi ngay.
 */
function deleteTempDbStrict(tempDbName: string): Promise<void> {
  if (tempDbName === MYLIFE_DB_NAME) {
    return Promise.reject(
      new Error('Từ chối xóa cơ sở dữ liệu thật mylife_db.')
    )
  }
  return new Promise<void>((resolve, reject) => {
    const req = window.indexedDB.deleteDatabase(tempDbName)
    req.onsuccess = () => resolve()
    req.onerror = () =>
      reject(req.error ?? new Error(`Không thể xóa DB tạm ${tempDbName}.`))
    req.onblocked = () =>
      reject(
        new Error(
          `Thao tác xóa DB tạm ${tempDbName} bị chặn (blocked) do còn kết nối chưa đóng.`
        )
      )
  })
}

async function countRecordsInGeneration(
  dbName: string,
  generation: number
): Promise<number> {
  const db = await openMyLifeDatabase(dbName)
  try {
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction([STORE_RECORDS], 'readonly')
      const req = tx
        .objectStore(STORE_RECORDS)
        .index(INDEX_BY_GENERATION)
        .count(IDBKeyRange.only(generation))
      let count = 0
      req.onsuccess = () => {
        count = req.result
      }
      tx.oncomplete = () => resolve(count)
      tx.onerror = () =>
        reject(tx.error ?? new Error('Không thể đếm bản ghi theo generation.'))
    })
  } finally {
    closeDatabaseConnection(db)
  }
}

async function insertRawRecordInDb(
  dbName: string,
  envelope: EncryptedRecordEnvelope
): Promise<void> {
  const db = await openMyLifeDatabase(dbName)
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_RECORDS], 'readwrite')
      tx.objectStore(STORE_RECORDS).put(envelope)
      tx.oncomplete = () => resolve()
      tx.onerror = () =>
        reject(tx.error ?? new Error('Không thể ghi bản ghi thử nghiệm.'))
    })
  } finally {
    closeDatabaseConnection(db)
  }
}

export async function runBackupSelfTest(): Promise<SelfTestSuiteReport> {
  const startTime = performance.now()
  const results: SelfTestItemResult[] = []

  const suffix = Math.random().toString(36).slice(2, 10)
  const tempDbName = `mylife_m05_selftest_tmp_${Date.now()}_${suffix}`

  const vaultPass = 'MyLife_M05_Vault_Passphrase#2026'
  const backupPass = 'MyLife_M05_Backup_SeparatePass#9999'
  const wrongBackupPass = 'MyLife_M05_Wrong_BackupPass#0000'
  const secretGreeting = 'Loi_Chao_Bi_Mat_Khong_Luu_Plaintext_M05'

  const realBefore = await snapshotRealDb()
  const repo = new EncryptedRepository(tempDbName)

  let tempDbDeletedCleanly: boolean
  let tempDbDeleteErrorMessage = ''

  try {
    const { canary, key: vaultKey } = await createVaultCanary(vaultPass)
    await repo.initializeVaultMetadata({ canary })

    const sampleSettings: AppSettings = {
      id: 'app_settings',
      themeMode: 'dark',
      accentColor: 'emerald',
      displayDensity: 'comfortable',
      idleLockMinutes: 10,
      backgroundLockDelaySeconds: 0,
      backupReminderDays: 7,
      updatedAt: '2026-11-09T12:00:00.000Z',
    }

    const sampleDashboard: DashboardConfig = {
      id: 'dashboard_config',
      greetingCustomText: secretGreeting,
      widgets: [
        { widgetId: 'greeting_clock', visible: true, order: 0 },
        { widgetId: 'backup_status', visible: true, order: 1 },
      ],
      updatedAt: '2026-11-09T12:05:00.000Z',
    }

    await repo.createEncryptedRecord(vaultKey, {
      id: 'app_settings',
      module: 'settings',
      data: sampleSettings,
    })

    await repo.createEncryptedRecord(vaultKey, {
      id: 'dashboard_config',
      module: 'dashboard',
      data: sampleDashboard,
    })

    // ------------------------------------------------------------------------
    // Test 1: Xuất/nhập vòng tròn & không đánh dấu revision mới hơn nếu dữ liệu đổi lúc xuất
    // ------------------------------------------------------------------------
    // Tạo bản sao lưu ở revision 2, nhưng giả lập có 1 cập nhật phát sinh (lên revision 3)
    // trước khi markBackupExported ghi nhận trạng thái sao lưu.
    const exportResult = await exportEncryptedBackup({
      vaultKey,
      repository: repo,
      backupPassword: backupPass,
      confirmBackupPassword: backupPass,
      onBeforeMarkExported: async () => {
        await repo.updateEncryptedRecord(vaultKey, {
          id: 'app_settings',
          module: 'settings',
          data: {
            ...sampleSettings,
            accentColor: 'rose',
            updatedAt: '2026-11-09T12:06:00.000Z',
          },
        })
      },
    })

    const noPlaintextInBackupFile =
      !exportResult.jsonString.includes(secretGreeting) &&
      !exportResult.jsonString.includes(backupPass) &&
      !exportResult.jsonString.includes(vaultPass)

    // Vì snapshot chụp ở revision 2 còn DB đã tăng lên revision 3, lastBackedUpRevision phải đúng bằng 2
    const revisionTrackingAccurate =
      exportResult.manifest.sourceRevision === 2 &&
      exportResult.updatedVaultMeta.currentRevision === 3 &&
      exportResult.updatedVaultMeta.lastBackedUpRevision === 2

    const preparedRoundTrip = await prepareBackupRestoreFromText(
      exportResult.jsonString,
      backupPass
    )

    const test1Passed =
      noPlaintextInBackupFile &&
      revisionTrackingAccurate &&
      preparedRoundTrip.manifest.recordCount === 2 &&
      preparedRoundTrip.records.length === 2

    results.push({
      id: 1,
      name: '1. Xuất/nhập sao lưu vòng tròn & cập nhật đúng sourceRevision (không đánh dấu nhầm revision mới hơn)',
      passed: test1Passed,
      detail: test1Passed
        ? 'Snapshot đọc nhất quán, file chỉ chứa manifest + ciphertext, và lastBackedUpRevision=2 giữ chính xác khi DB tăng lên 3.'
        : 'Lỗi xuất/giải mã vòng tròn hoặc cập nhật sai lastBackedUpRevision.',
    })

    // ------------------------------------------------------------------------
    // Test 2: Mật khẩu sao lưu sai bị từ chối
    // ------------------------------------------------------------------------
    let wrongPasswordRejected = false
    try {
      await prepareBackupRestoreFromText(
        exportResult.jsonString,
        wrongBackupPass
      )
    } catch {
      wrongPasswordRejected = true
    }

    results.push({
      id: 2,
      name: '2. Từ chối giải mã khi nhập sai mật khẩu sao lưu',
      passed: wrongPasswordRejected,
      detail: wrongPasswordRejected
        ? 'AES-GCM từ chối ngay khi BackupKey dẫn xuất từ mật khẩu sao lưu không khớp.'
        : 'Không từ chối khi nhập sai mật khẩu sao lưu.',
    })

    // ------------------------------------------------------------------------
    // Test 3: Ciphertext của bản sao lưu bị sửa đổi làm giải mã thất bại
    // ------------------------------------------------------------------------
    const parsedFile = JSON.parse(exportResult.jsonString) as MyLifeBackupFile
    const cipherBytes = base64ToBytes(parsedFile.ciphertext)
    cipherBytes[0] ^= 0xff
    const tamperedCipherJson = JSON.stringify({
      manifest: parsedFile.manifest,
      ciphertext: bytesToBase64(cipherBytes),
    })
    wipeBuffer(cipherBytes)

    let tamperedCipherRejected = false
    try {
      await prepareBackupRestoreFromText(tamperedCipherJson, backupPass)
    } catch {
      tamperedCipherRejected = true
    }

    results.push({
      id: 3,
      name: '3. Từ chối khi ciphertext của tệp sao lưu bị sửa đổi',
      passed: tamperedCipherRejected,
      detail: tamperedCipherRejected
        ? 'Thẻ xác thực AES-GCM chặn đứng tệp sao lưu bị sửa đổi 1 byte ciphertext.'
        : 'Không phát hiện được ciphertext của bản sao lưu bị sửa đổi.',
    })

    // ------------------------------------------------------------------------
    // Test 4: Metadata hoặc version trong manifest bị sửa / không hỗ trợ bị từ chối
    // ------------------------------------------------------------------------
    const mutatedManifestPayloads = [
      JSON.stringify({
        ...parsedFile,
        manifest: { ...parsedFile.manifest, backupFormatVersion: 99 },
      }),
      JSON.stringify({
        ...parsedFile,
        manifest: { ...parsedFile.manifest, schemaVersion: 99 },
      }),
      JSON.stringify({
        ...parsedFile,
        manifest: { ...parsedFile.manifest, sourceRevision: 999 },
      }),
      JSON.stringify({
        ...parsedFile,
        manifest: { ...parsedFile.manifest, recordCount: 99 },
      }),
    ]

    let allManifestTamperRejected = true
    for (const badJson of mutatedManifestPayloads) {
      try {
        await prepareBackupRestoreFromText(badJson, backupPass)
        allManifestTamperRejected = false
      } catch {
        // Bị từ chối đúng kỳ vọng
      }
    }

    results.push({
      id: 4,
      name: '4. Từ chối khi version không hỗ trợ hoặc metadata trong manifest bị sửa đổi',
      passed: allManifestTamperRejected,
      detail: allManifestTamperRejected
        ? 'Cả 4 trường hợp sửa backupFormatVersion, schemaVersion, sourceRevision, recordCount đều bị chặn bởi Validator và Manifest AAD.'
        : 'Bỏ lọt manifest có version hoặc metadata bị sửa đổi.',
    })

    // ------------------------------------------------------------------------
    // Test 5: Từ chối tệp vượt giới hạn kích thước 10 MB
    // ------------------------------------------------------------------------
    let sizeValidatorRejected = false
    try {
      validateBackupFileSize(MAX_BACKUP_FILE_BYTES + 1)
    } catch {
      sizeValidatorRejected = true
    }

    let oversizedBlobRejected = false
    try {
      const fakeOversizedBlob = {
        size: MAX_BACKUP_FILE_BYTES + 1024,
        text: async () => exportResult.jsonString,
      }
      Object.setPrototypeOf(fakeOversizedBlob, Blob.prototype)
      await prepareBackupRestoreFromFile(
        fakeOversizedBlob as unknown as Blob,
        backupPass
      )
    } catch {
      oversizedBlobRejected = true
    }

    const test5Passed = sizeValidatorRejected && oversizedBlobRejected
    results.push({
      id: 5,
      name: '5. Từ chối tệp sao lưu vượt giới hạn kích thước 10 MB trước khi parse',
      passed: test5Passed,
      detail: test5Passed
        ? 'Kiểm tra kích thước chặn ngay lập tức tệp vượt quá 10 MB (10.485.760 bytes).'
        : 'Không từ chối tệp vượt quá giới hạn 10 MB.',
    })

    // ------------------------------------------------------------------------
    // Test 6: Từ chối khi số lượng bản ghi vượt giới hạn 10.000
    // ------------------------------------------------------------------------
    let recordCountValidatorRejected = false
    try {
      validateBackupRecordCount(MAX_BACKUP_RECORDS + 1)
    } catch {
      recordCountValidatorRejected = true
    }

    let overRecordManifestRejected = false
    try {
      await prepareBackupRestoreFromText(
        JSON.stringify({
          ...parsedFile,
          manifest: {
            ...parsedFile.manifest,
            recordCount: MAX_BACKUP_RECORDS + 1,
          },
        }),
        backupPass
      )
    } catch {
      overRecordManifestRejected = true
    }

    const test6Passed =
      recordCountValidatorRejected && overRecordManifestRejected
    results.push({
      id: 6,
      name: '6. Từ chối khi số lượng bản ghi vượt giới hạn 10.000 bản ghi',
      passed: test6Passed,
      detail: test6Passed
        ? 'Hệ thống từ chối chính xác khi số bản ghi vượt mức tối đa 10.000.'
        : 'Không chặn được gói sao lưu vượt quá 10.000 bản ghi.',
    })

    // ------------------------------------------------------------------------
    // Test 7: Từ chối bản ghi trùng ID hoặc sai schema nghiệp vụ
    // ------------------------------------------------------------------------
    const validRecordItem: BackupRecordItem = preparedRoundTrip.records[0]
    let duplicateIdRejected = false
    try {
      await encryptBackupBundle({
        backupPassword: backupPass,
        createdAt: new Date().toISOString(),
        sourceGeneration: 1,
        sourceRevision: 2,
        records: [validRecordItem, { ...validRecordItem }],
      })
    } catch {
      duplicateIdRejected = true
    }

    let invalidBusinessSchemaRejected = false
    try {
      await encryptBackupBundle({
        backupPassword: backupPass,
        createdAt: new Date().toISOString(),
        sourceGeneration: 1,
        sourceRevision: 2,
        records: [
          {
            ...validRecordItem,
            data: { id: 'app_settings', themeMode: 'invalid_theme_mode' },
          },
        ],
      })
    } catch {
      invalidBusinessSchemaRejected = true
    }

    const test7Passed = duplicateIdRejected && invalidBusinessSchemaRejected
    results.push({
      id: 7,
      name: '7. Từ chối bản sao lưu chứa ID trùng lặp hoặc không đạt validator nghiệp vụ',
      passed: test7Passed,
      detail: test7Passed
        ? 'Từ chối ngay lập tức danh sách bản ghi trùng ID hoặc sai schema AppSettings/DashboardConfig.'
        : 'Bỏ lọt bản ghi trùng ID hoặc sai schema nghiệp vụ.',
    })

    // ------------------------------------------------------------------------
    // Test 8: Khôi phục tạo generation mới (activeGeneration + 1), tăng currentRevision +1 & giữ generation cũ
    // ------------------------------------------------------------------------
    const metaBeforeRestore = await repo.getVaultMetadata()
    const restoredMeta = await executePreparedRestore({
      vaultKey,
      repository: repo,
      preparedBackup: preparedRoundTrip,
    })

    const gen1Count = await countRecordsInGeneration(tempDbName, 1)
    const gen2Count = await countRecordsInGeneration(tempDbName, 2)
    const restoredSettings = await repo.getDecryptedRecordById<AppSettings>(
      vaultKey,
      'app_settings'
    )

    // Trước khôi phục: activeGeneration = 1, currentRevision = 3, lastBackedUpRevision = 2 (và settings ở rev 3 là 'rose')
    // Sau khôi phục bản chụp rev 2: activeGeneration = 2, currentRevision = 4, lastBackedUpRevision vẫn = 2, settings khôi phục về 'emerald'
    const test8Passed =
      metaBeforeRestore !== null &&
      restoredMeta.activeGeneration === 2 &&
      restoredMeta.currentRevision === metaBeforeRestore.currentRevision + 1 &&
      restoredMeta.lastBackedUpRevision ===
        metaBeforeRestore.lastBackedUpRevision &&
      gen1Count === 2 &&
      gen2Count === 2 &&
      restoredSettings?.data.accentColor === 'emerald'

    results.push({
      id: 8,
      name: '8. Khôi phục sang generation mới (activeGeneration + 1), tăng revision đúng 1 lần & giữ nguyên generation cũ',
      passed: test8Passed,
      detail: test8Passed
        ? 'activeGeneration tăng từ 1 lên 2, currentRevision tăng từ 3 lên 4, lastBackedUpRevision giữ ở 2 và dữ liệu generation 1 vẫn còn nguyên.'
        : 'Lỗi chuyển đổi activeGeneration, currentRevision hoặc làm mất dữ liệu generation cũ.',
    })

    // ------------------------------------------------------------------------
    // Test 9: Transaction lỗi không đổi activeGeneration hay làm hỏng dữ liệu đang hoạt động
    // ------------------------------------------------------------------------
    const nowIso = new Date().toISOString()
    const envGen3Record1 = await encryptRecord(
      vaultKey,
      {
        id: 'app_settings',
        module: 'settings',
        schemaVersion: 1,
        generation: 3,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      sampleSettings
    )
    const envGen3Record2 = await encryptRecord(
      vaultKey,
      {
        id: 'dashboard_config',
        module: 'dashboard',
        schemaVersion: 1,
        generation: 3,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      sampleDashboard
    )

    // Chèn trước bản ghi thứ 2 ở generation 3 để gây lỗi ConstraintError giữa chừng trong readwrite transaction
    await insertRawRecordInDb(tempDbName, envGen3Record2)

    let failedTxAborted = false
    try {
      await repo.commitGenerationRestore({
        expectedCurrentGeneration: 2,
        expectedCurrentRevision: 4,
        nextGeneration: 3,
        envelopes: [envGen3Record1, envGen3Record2],
      })
    } catch {
      failedTxAborted = true
    }

    const metaAfterFailedTx = await repo.getVaultMetadata()
    const record1InGen2StillIntact =
      await repo.getDecryptedRecordById<AppSettings>(vaultKey, 'app_settings')

    const test9Passed =
      failedTxAborted &&
      metaAfterFailedTx !== null &&
      metaAfterFailedTx.activeGeneration === 2 &&
      metaAfterFailedTx.currentRevision === 4 &&
      record1InGen2StillIntact?.data.accentColor === 'emerald'

    results.push({
      id: 9,
      name: '9. Giao dịch khôi phục lỗi giữa chừng tự hoàn tác, không đổi activeGeneration hay currentRevision',
      passed: test9Passed,
      detail: test9Passed
        ? 'Khi readwrite transaction gặp lỗi ở bản ghi thứ 2, toàn bộ giao dịch abort; activeGeneration=2 và currentRevision=4 giữ nguyên.'
        : 'Transaction lỗi nhưng activeGeneration hoặc dữ liệu hiện hành bị thay đổi.',
    })
  } finally {
    try {
      await deleteTempDbStrict(tempDbName)
      tempDbDeletedCleanly = true
    } catch (err) {
      tempDbDeletedCleanly = false
      tempDbDeleteErrorMessage =
        err instanceof Error ? err.message : String(err)
    }
  }

  // --------------------------------------------------------------------------
  // Test 10: Xác nhận xóa DB tạm thành công (không bị blocked) & DB thật mylife_db không bị sửa
  // --------------------------------------------------------------------------
  const realAfter = await snapshotRealDb()
  const realDbUntouched =
    !realBefore.supported ||
    (realAfter.existed === realBefore.existed &&
      realAfter.metaCount === realBefore.metaCount &&
      realAfter.recordsCount === realBefore.recordsCount)

  const test10Passed = tempDbDeletedCleanly && realDbUntouched
  results.push({
    id: 10,
    name: '10. Xóa DB tạm thành công (không bị blocked) và xác minh DB thật (mylife_db) không bị chạm tới',
    passed: test10Passed,
    detail: test10Passed
      ? `DB tạm (${tempDbName}) đã được xóa hoàn toàn không bị chặn; trạng thái mylife_db thật giữ nguyên tuyệt đối.`
      : `Lỗi dọn dẹp DB tạm hoặc DB thật bị thay đổi: ${tempDbDeleteErrorMessage}`,
  })

  const passedCount = results.filter((item) => item.passed).length
  return {
    allPassed: passedCount === results.length,
    passedCount,
    totalCount: results.length,
    durationMs: Math.round(performance.now() - startTime),
    results,
  }
}


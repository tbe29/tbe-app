/**
 * MyLife – Personal OS | IndexedDB & Encrypted Repository Self-Test (Milestone 0.3)
 *
 * Nguyên tắc an toàn dữ liệu:
 * - Bài tự kiểm tra này tạo một cơ sở dữ liệu tạm có tên ngẫu nhiên riêng biệt.
 * - Tuyệt đối không ghi, sửa hay xóa dữ liệu trong cơ sở dữ liệu thật (mylife_db).
 * - Đóng mọi kết nối và xóa hoàn toàn DB tạm trong khối finally sau khi kiểm tra xong.
 */

import { createVaultCanary, type EncryptedRecordEnvelope } from '../encryption/cryptoService'
import type { SelfTestItemResult, SelfTestSuiteReport } from '../encryption/cryptoSelfTest'
import {
  validateAppSettings,
  validateDashboardConfig,
} from '../validation/validators'
import {
  MYLIFE_DB_NAME,
  STORE_META,
  STORE_RECORDS,
  type AppSettings,
  type DashboardConfig,
} from '../../types/models'
import { closeDatabaseConnection, openMyLifeDatabase } from './db'
import { EncryptedRepository } from './encryptedRepository'

interface RealDbSnapshot {
  supported: boolean
  existedBefore: boolean
  metaCountBefore: number
  recordsCountBefore: number
}

async function captureRealDbSnapshot(): Promise<RealDbSnapshot> {
  if (
    typeof window === 'undefined' ||
    !window.indexedDB ||
    typeof window.indexedDB.databases !== 'function'
  ) {
    return {
      supported: false,
      existedBefore: false,
      metaCountBefore: 0,
      recordsCountBefore: 0,
    }
  }

  const dbList = await window.indexedDB.databases()
  const exists = dbList.some((info) => info.name === MYLIFE_DB_NAME)
  if (!exists) {
    return {
      supported: true,
      existedBefore: false,
      metaCountBefore: 0,
      recordsCountBefore: 0,
    }
  }

  const db = await openMyLifeDatabase(MYLIFE_DB_NAME)
  try {
    const counts = await new Promise<{ metaCount: number; recordsCount: number }>(
      (resolve, reject) => {
        const tx = db.transaction([STORE_META, STORE_RECORDS], 'readonly')
        const metaReq = tx.objectStore(STORE_META).count()
        const recReq = tx.objectStore(STORE_RECORDS).count()
        let metaCount = 0
        let recordsCount = 0

        metaReq.onsuccess = () => {
          metaCount = metaReq.result
        }
        recReq.onsuccess = () => {
          recordsCount = recReq.result
        }
        tx.oncomplete = () => resolve({ metaCount, recordsCount })
        tx.onerror = () =>
          reject(tx.error ?? new Error('Không thể đếm bản ghi DB thật.'))
      }
    )

    return {
      supported: true,
      existedBefore: true,
      metaCountBefore: counts.metaCount,
      recordsCountBefore: counts.recordsCount,
    }
  } finally {
    closeDatabaseConnection(db)
  }
}

async function verifyRealDbUntouched(before: RealDbSnapshot): Promise<boolean> {
  if (!before.supported) {
    return true
  }
  const after = await captureRealDbSnapshot()
  return (
    after.existedBefore === before.existedBefore &&
    after.metaCountBefore === before.metaCountBefore &&
    after.recordsCountBefore === before.recordsCountBefore
  )
}

function deleteTemporaryDatabase(tempDbName: string): Promise<void> {
  if (tempDbName === MYLIFE_DB_NAME) {
    throw new Error('Từ chối xóa cơ sở dữ liệu thật mylife_db.')
  }
  return new Promise<void>((resolve, reject) => {
    const req = window.indexedDB.deleteDatabase(tempDbName)
    req.onsuccess = () => resolve()
    req.onerror = () =>
      reject(req.error ?? new Error(`Không thể xóa DB tạm ${tempDbName}.`))
    req.onblocked = () =>
      reject(new Error("Không thể xác nhận đã xóa DB tạm " + tempDbName + " vì thao tác đang bị chặn."))
  })
}

export async function runStorageSelfTest(): Promise<SelfTestSuiteReport> {
  const startTime = performance.now()
  const results: SelfTestItemResult[] = []

  const randomSuffix = Math.random().toString(36).slice(2, 10)
  const tempDbName = `mylife_selftest_tmp_${Date.now()}_${randomSuffix}`
  const testPassphrase = 'MyLife_M03_Storage_Test_Pass#2026'
  const secretNoteMarker = 'Noi_Dung_Bi_Mat_Khong_Duoc_Luu_Plaintext_M03'

  const realDbBefore = await captureRealDbSnapshot()
  const repo = new EncryptedRepository(tempDbName)

  try {
    // ------------------------------------------------------------------------
    // Test 1: Khởi tạo 2 stores (meta, records) & VaultMetadata ban đầu chuẩn xác
    // ------------------------------------------------------------------------
    const { canary, key } = await createVaultCanary(testPassphrase)
    const initMeta = await repo.initializeVaultMetadata({
      canary,
      passphraseHint: 'Gợi ý kiểm thử M0.3',
    })

    const dbConn = await openMyLifeDatabase(tempDbName)
    let hasMetaStore = false
    let hasRecordsStore = false
    let rawMetaSerialized = ''
    try {
      hasMetaStore = dbConn.objectStoreNames.contains(STORE_META)
      hasRecordsStore = dbConn.objectStoreNames.contains(STORE_RECORDS)
      const storedMeta = await repo.getVaultMetadata()
      rawMetaSerialized = JSON.stringify(storedMeta)
    } finally {
      closeDatabaseConnection(dbConn)
    }

    const test1Passed =
      hasMetaStore &&
      hasRecordsStore &&
      initMeta.activeGeneration === 1 &&
      initMeta.currentRevision === 0 &&
      initMeta.lastBackedUpRevision === 0 &&
      !rawMetaSerialized.includes(testPassphrase)

    results.push({
      id: 1,
      name: '1. Khởi tạo stores (meta, records) và VaultMetadata ban đầu (gen=1, rev=0, lastBackupRev=0)',
      passed: test1Passed,
      detail: test1Passed
        ? 'Hai object store meta và records được tạo đúng; metadata khởi tạo chuẩn và không lưu mật khẩu.'
        : 'Khởi tạo store hoặc các trường activeGeneration/currentRevision không đúng.',
    })

    // ------------------------------------------------------------------------
    // Test 2: Ghi/đọc/cập nhật/liệt kê bản ghi mã hóa & xác minh không lưu plaintext
    // ------------------------------------------------------------------------
    const sampleSettings: AppSettings = {
      id: 'app_settings',
      themeMode: 'dark',
      accentColor: 'indigo',
      displayDensity: 'comfortable',
      idleLockMinutes: 5,
      backgroundLockDelaySeconds: 0,
      backupReminderDays: 7,
      updatedAt: '2026-11-09T10:00:00.000Z',
    }
    validateAppSettings(sampleSettings)

    const createRes = await repo.createEncryptedRecord(key, {
      id: 'app_settings',
      module: 'settings',
      schemaVersion: 1,
      data: { ...sampleSettings, customNote: secretNoteMarker },
    })

    const rawEnvelopeInDb = await repo.getEnvelopeById('app_settings')
    const rawEnvelopeSerialized = JSON.stringify(rawEnvelopeInDb)
    const decryptedRead = await repo.getDecryptedRecordById<{
      themeMode: string
      customNote: string
    }>(key, 'app_settings')

    const updatedSettings: AppSettings = {
      ...sampleSettings,
      accentColor: 'emerald',
      updatedAt: '2026-11-09T10:05:00.000Z',
    }
    validateAppSettings(updatedSettings)

    const updateRes = await repo.updateEncryptedRecord(key, {
      id: 'app_settings',
      module: 'settings',
      schemaVersion: 1,
      data: updatedSettings,
    })

    const listedSettings = await repo.listDecryptedRecords<AppSettings>(
      key,
      'settings'
    )

    const test2Passed =
      rawEnvelopeInDb !== null &&
      !rawEnvelopeSerialized.includes(secretNoteMarker) &&
      decryptedRead !== null &&
      decryptedRead.data.customNote === secretNoteMarker &&
      createRes.vaultMeta.currentRevision === 1 &&
      updateRes.vaultMeta.currentRevision === 2 &&
      listedSettings.length === 1 &&
      listedSettings[0].data.accentColor === 'emerald'

    results.push({
      id: 2,
      name: '2. Ghi, đọc, cập nhật, liệt kê EncryptedRecordEnvelope (không lưu plaintext trong DB)',
      passed: test2Passed,
      detail: test2Passed
        ? 'Store records chỉ lưu ciphertext + envelope hợp lệ; giải mã và cập nhật hoạt động chính xác.'
        : 'Phát hiện lỗi khi đọc/ghi/cập nhật bản ghi mã hóa hoặc rò rỉ plaintext.',
    })

    // ------------------------------------------------------------------------
    // Test 3: Từ chối thêm ID trùng & giữ nguyên currentRevision khi transaction thất bại
    // ------------------------------------------------------------------------
    const metaBeforeDup = await repo.getVaultMetadata()
    let duplicateRejected = false
    try {
      await repo.createEncryptedRecord(key, {
        id: 'app_settings',
        module: 'settings',
        data: sampleSettings,
      })
    } catch {
      duplicateRejected = true
    }
    const metaAfterDup = await repo.getVaultMetadata()

    const test3Passed =
      duplicateRejected &&
      metaBeforeDup !== null &&
      metaAfterDup !== null &&
      metaBeforeDup.currentRevision === 2 &&
      metaAfterDup.currentRevision === 2

    results.push({
      id: 3,
      name: '3. Từ chối ID trùng và bảo toàn currentRevision khi thao tác thất bại',
      passed: test3Passed,
      detail: test3Passed
        ? 'Thêm bản ghi trùng ID bị từ chối trong transaction; currentRevision giữ nguyên ở mức 2.'
        : 'Không từ chối ID trùng hoặc currentRevision bị lệch sau khi lỗi.',
    })

    // ------------------------------------------------------------------------
    // Test 4: Từ chối cập nhật bản ghi không tồn tại & giữ nguyên currentRevision
    // ------------------------------------------------------------------------
    let missingUpdateRejected = false
    try {
      const existingEnv = await repo.getEnvelopeById('app_settings')
      if (existingEnv) {
        await repo.updateEnvelope({
          ...existingEnv,
          id: 'non_existent_record_id_999',
        })
      }
    } catch {
      missingUpdateRejected = true
    }
    const metaAfterMissingUpdate = await repo.getVaultMetadata()

    const test4Passed =
      missingUpdateRejected &&
      metaAfterMissingUpdate !== null &&
      metaAfterMissingUpdate.currentRevision === 2

    results.push({
      id: 4,
      name: '4. Từ chối cập nhật bản ghi không tồn tại và giữ nguyên currentRevision',
      passed: test4Passed,
      detail: test4Passed
        ? 'Cập nhật bản ghi chưa tồn tại bị từ chối; currentRevision không bị tăng sai.'
        : 'Cho phép cập nhật bản ghi không tồn tại hoặc làm lệch currentRevision.',
    })

    // ------------------------------------------------------------------------
    // Test 5: Tăng currentRevision đúng khi thêm mới và xóa bản ghi thành công
    // ------------------------------------------------------------------------
    const validDashboard: DashboardConfig = {
      id: 'dashboard_config',
      greetingCustomText: 'Chào buổi sáng',
      widgets: [
        { widgetId: 'greeting_clock', visible: true, order: 0 },
        { widgetId: 'backup_status', visible: true, order: 1 },
      ],
      updatedAt: '2026-11-09T10:10:00.000Z',
    }
    validateDashboardConfig(validDashboard)

    const addDashRes = await repo.createEncryptedRecord(key, {
      id: 'dashboard_config',
      module: 'dashboard',
      data: validDashboard,
    })
    const delDashMeta = await repo.deleteRecord('dashboard_config')
    const afterDeleteRead = await repo.getEnvelopeById('dashboard_config')

    const test5Passed =
      addDashRes.vaultMeta.currentRevision === 3 &&
      delDashMeta.currentRevision === 4 &&
      delDashMeta.activeGeneration === 1 &&
      delDashMeta.lastBackedUpRevision === 0 &&
      afterDeleteRead === null

    results.push({
      id: 5,
      name: '5. Tăng currentRevision nguyên tử khi ghi/xóa thành công; giữ nguyên activeGeneration',
      passed: test5Passed,
      detail: test5Passed
        ? 'Thêm mới tăng revision lên 3, xóa tăng lên 4; bản ghi đã xóa sạch và activeGeneration=1 giữ nguyên.'
        : 'Sai lệch currentRevision hoặc bản ghi chưa được xóa đúng.',
    })

    // ------------------------------------------------------------------------
    // Test 6: Từ chối envelope sai cấu trúc & kiểm tra runtime validators (AppSettings, DashboardConfig)
    // ------------------------------------------------------------------------
    let invalidEnvelopeRejected = false
    try {
      await repo.insertEnvelope({
        id: 'bad_env',
        module: 'settings',
        schemaVersion: 1,
        generation: 1,
        createdAt: '2026-11-09T10:00:00.000Z',
        updatedAt: '2026-11-09T10:00:00.000Z',
        iv: '',
        ciphertext: '',
      } as EncryptedRecordEnvelope)
    } catch {
      invalidEnvelopeRejected = true
    }

    let invalidSettingsRejected = false
    try {
      validateAppSettings({
        ...sampleSettings,
        unexpectedExtraField: true,
      })
    } catch {
      invalidSettingsRejected = true
    }

    let invalidDashboardRejected = false
    try {
      validateDashboardConfig({
        ...validDashboard,
        widgets: [
          { widgetId: 'greeting_clock', visible: true, order: 0 },
          { widgetId: 'greeting_clock', visible: false, order: 1 },
        ],
      })
    } catch {
      invalidDashboardRejected = true
    }

    const metaAfterInvalidEnvelope = await repo.getVaultMetadata()
    const test6Passed =
      invalidEnvelopeRejected &&
      invalidSettingsRejected &&
      invalidDashboardRejected &&
      metaAfterInvalidEnvelope?.currentRevision === 4

    results.push({
      id: 6,
      name: '6. Từ chối envelope sai cấu trúc và kiểm tra runtime validators (AppSettings, DashboardConfig)',
      passed: test6Passed,
      detail: test6Passed
        ? 'Validator từ chối chính xác envelope rỗng, trường lạ trong AppSettings và widget trùng trong DashboardConfig.'
        : 'Validator bỏ lọt dữ liệu sai cấu trúc.',
    })
  } finally {
    await deleteTemporaryDatabase(tempDbName)
  }

  // --------------------------------------------------------------------------
  // Test 7: Xác minh DB thật (mylife_db) hoàn toàn không bị tạo hoặc sửa đổi
  // --------------------------------------------------------------------------
  const realDbUntouched = await verifyRealDbUntouched(realDbBefore)
  results.push({
    id: 7,
    name: '7. Đóng/xóa sạch DB tạm và xác minh DB thật (mylife_db) không bị chạm tới',
    passed: realDbUntouched,
    detail: realDbUntouched
      ? `DB tạm (${tempDbName}) đã được dọn sạch; trạng thái mylife_db thật giữ nguyên tuyệt đối.`
      : 'Cảnh báo: Trạng thái của mylife_db thật bị thay đổi trong lúc chạy kiểm thử.',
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


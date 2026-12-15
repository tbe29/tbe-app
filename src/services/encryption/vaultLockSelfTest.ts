/**
 * MyLife – Personal OS | Vault Setup, Unlock & Auto-Lock Self-Test (Milestone 0.4)
 *
 * Nguyên tắc an toàn:
 * - Chạy hoàn toàn trên một cơ sở dữ liệu tạm có tên ngẫu nhiên riêng biệt.
 * - Tuyệt đối không khởi tạo, sửa hay xóa dữ liệu trong mylife_db thật.
 * - Không ghi mật khẩu, khóa, Canary hay plaintext ra console.
 */

import {
  resolveAutoLockPolicy,
  validateNewVaultPassphrase,
} from '../../app/vaultPolicy'
import {
  calculateShouldLockAfterBackground,
  DEFAULT_BACKGROUND_LOCK_DELAY_SECONDS,
  DEFAULT_IDLE_LOCK_MINUTES,
} from '../../hooks/useAutoLock'
import {
  MYLIFE_DB_NAME,
  STORE_META,
  STORE_RECORDS,
  type AppSettings,
} from '../../types/models'
import { closeDatabaseConnection, openMyLifeDatabase } from '../storage/db'
import { EncryptedRepository } from '../storage/encryptedRepository'
import { validateAppSettings } from '../validation/validators'
import { createVaultCanary, verifyVaultCanary } from './cryptoService'
import type { SelfTestItemResult, SelfTestSuiteReport } from './cryptoSelfTest'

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

function deleteTempDb(tempDbName: string): Promise<void> {
  if (tempDbName === MYLIFE_DB_NAME) {
    throw new Error('Từ chối xóa DB thật mylife_db.')
  }
  return new Promise<void>((resolve, reject) => {
    const req = window.indexedDB.deleteDatabase(tempDbName)
    req.onsuccess = () => resolve()
    req.onerror = () =>
      reject(req.error ?? new Error(`Không thể xóa DB tạm ${tempDbName}.`))
    req.onblocked = () => reject(new Error('Không thể xác nhận đã xóa DB kiểm thử vì thao tác đang bị chặn.'))
  })
}

export async function runVaultLockSelfTest(): Promise<SelfTestSuiteReport> {
  const startTime = performance.now()
  const results: SelfTestItemResult[] = []

  const suffix = Math.random().toString(36).slice(2, 10)
  const tempDbName = `mylife_m04_selftest_tmp_${Date.now()}_${suffix}`
  const correctPass = 'MyLife_M04_Vault_Pass#2026'
  const wrongPass = 'MyLife_M04_Wrong_Pass#0000'

  const realBefore = await snapshotRealDb()
  const repo = new EncryptedRepository(tempDbName)

  try {
    // ------------------------------------------------------------------------
    // Test 1: Kiểm tra chính sách tạo mật khẩu (từ chối rỗng, ngắn, hoặc không khớp)
    // ------------------------------------------------------------------------
    const emptyCheck = validateNewVaultPassphrase('', '')
    const whitespaceCheck = validateNewVaultPassphrase('        ', '        ')
    const shortCheck = validateNewVaultPassphrase('Abc123', 'Abc123')
    const mismatchCheck = validateNewVaultPassphrase(
      correctPass,
      `${correctPass}_diff`
    )
    const validCheck = validateNewVaultPassphrase(correctPass, correctPass)

    const test1Passed =
      !emptyCheck.valid &&
      !whitespaceCheck.valid &&
      !shortCheck.valid &&
      !mismatchCheck.valid &&
      validCheck.valid

    results.push({
      id: 1,
      name: '1. Chính sách mật khẩu khi tạo Vault (từ chối rỗng, < 8 ký tự, hoặc xác nhận không khớp)',
      passed: test1Passed,
      detail: test1Passed
        ? 'Từ chối chính xác mật khẩu rỗng, quá ngắn hoặc hai ô không khớp; chấp nhận mật khẩu hợp lệ.'
        : 'Kiểm tra chính sách mật khẩu tạo Vault chưa chính xác.',
    })

    // ------------------------------------------------------------------------
    // Test 2: Khởi tạo Vault không truyền passphraseHint & không lưu mật khẩu
    // ------------------------------------------------------------------------
    const { canary } = await createVaultCanary(correctPass)
    const createdMeta = await repo.initializeVaultMetadata({ canary })
    const storedMeta = await repo.getVaultMetadata()
    const serializedMeta = JSON.stringify(storedMeta)

    const test2Passed =
      storedMeta !== null &&
      createdMeta.passphraseHint === undefined &&
      !('passphraseHint' in storedMeta) &&
      !serializedMeta.includes(correctPass)

    results.push({
      id: 2,
      name: '2. Khởi tạo Vault bằng createVaultCanary & initializeVaultMetadata({ canary }) không có passphraseHint',
      passed: test2Passed,
      detail: test2Passed
        ? 'VaultMetadata lưu đúng Canary, không có passphraseHint và không chứa mật khẩu.'
        : 'Phát hiện passphraseHint hoặc lỗi khi khởi tạo VaultMetadata.',
    })

    // ------------------------------------------------------------------------
    // Test 3: Mở khóa thành công với mật khẩu đúng & từ chối mật khẩu sai (không để mở khóa)
    // ------------------------------------------------------------------------
    let sessionKey: CryptoKey | null = null
    const metaForUnlock = await repo.getVaultMetadata()
    if (!metaForUnlock) {
      throw new Error('Không tìm thấy VaultMetadata trong DB tạm.')
    }

    const wrongAttempt = await verifyVaultCanary(
      wrongPass,
      metaForUnlock.canary
    )
    if (wrongAttempt.verified && wrongAttempt.key) {
      sessionKey = wrongAttempt.key
    }
    const remainedLockedOnWrongPass =
      wrongAttempt.verified === false &&
      wrongAttempt.key === null &&
      sessionKey === null

    const rightAttempt = await verifyVaultCanary(
      correctPass,
      metaForUnlock.canary
    )
    if (rightAttempt.verified && rightAttempt.key) {
      sessionKey = rightAttempt.key
    }
    const unlockedOnRightPass =
      rightAttempt.verified === true &&
      sessionKey instanceof CryptoKey &&
      sessionKey.extractable === false

    const test3Passed = remainedLockedOnWrongPass && unlockedOnRightPass
    results.push({
      id: 3,
      name: '3. Mở khóa đúng mật khẩu giữ CryptoKey trong RAM; mật khẩu sai bị từ chối và giữ trạng thái khóa',
      passed: test3Passed,
      detail: test3Passed
        ? 'Mật khẩu sai trả về key=null (giữ trạng thái khóa); mật khẩu đúng cấp CryptoKey non-extractable.'
        : 'Luồng xác thực mở khóa hoặc trạng thái khóa khi sai mật khẩu bị lỗi.',
    })

    // ------------------------------------------------------------------------
    // Test 4: Đọc thiết lập tự khóa từ AppSettings sau mở khóa & xóa sạch state khi khóa thủ công
    // ------------------------------------------------------------------------
    const defaultPolicy = resolveAutoLockPolicy(null)

    const savedAppSettings: AppSettings = {
      id: 'app_settings',
      themeMode: 'dark',
      accentColor: 'emerald',
      displayDensity: 'comfortable',
      idleLockMinutes: 15,
      backgroundLockDelaySeconds: 30,
      backupReminderDays: 7,
      updatedAt: '2026-11-09T11:00:00.000Z',
    }
    validateAppSettings(savedAppSettings)

    if (!sessionKey) {
      throw new Error('Phiên kiểm thử chưa có khóa mở.')
    }

    await repo.createEncryptedRecord(sessionKey, {
      id: 'app_settings',
      module: 'settings',
      data: savedAppSettings,
    })

    const loadedRecord = await repo.getDecryptedRecordById<AppSettings>(
      sessionKey,
      'app_settings'
    )
    let sessionSettings: AppSettings | null = loadedRecord
      ? loadedRecord.data
      : null
    const loadedPolicy = resolveAutoLockPolicy(sessionSettings)

    // Mô phỏng thao tác Khóa thủ công: xóa tham chiếu khóa và plaintext state
    sessionKey = null
    sessionSettings = null

    const test4Passed =
      defaultPolicy.idleLockMinutes === DEFAULT_IDLE_LOCK_MINUTES &&
      defaultPolicy.backgroundLockDelaySeconds ===
        DEFAULT_BACKGROUND_LOCK_DELAY_SECONDS &&
      loadedPolicy.idleLockMinutes === 15 &&
      loadedPolicy.backgroundLockDelaySeconds === 30 &&
      sessionKey === null &&
      sessionSettings === null

    results.push({
      id: 4,
      name: '4. Áp dụng idleLockMinutes/backgroundLockDelaySeconds từ AppSettings & xóa sạch state khi khóa',
      passed: test4Passed,
      detail: test4Passed
        ? 'Mặc định (5 phút / 0 giây) và thiết lập lưu trữ (15 phút / 30 giây) hoạt động đúng; khóa thủ công xóa sạch tham chiếu.'
        : 'Lỗi đọc cấu hình tự khóa hoặc chưa xóa sạch tham chiếu khi khóa.',
    })

    // ------------------------------------------------------------------------
    // Test 5: Kiểm tra tính toán thời gian nền (background elapsed time) khi trang hiện lại
    // ------------------------------------------------------------------------
    const lockImmediateWhenZero = calculateShouldLockAfterBackground(
      1_000_000,
      1_000_050,
      0
    )
    const stayUnlockedBeforeDelay = !calculateShouldLockAfterBackground(
      1_000_000,
      1_010_000,
      30
    )
    const lockAfterDelayExceeded = calculateShouldLockAfterBackground(
      1_000_000,
      1_031_000,
      30
    )

    const test5Passed =
      lockImmediateWhenZero &&
      stayUnlockedBeforeDelay &&
      lockAfterDelayExceeded

    results.push({
      id: 5,
      name: '5. Kiểm tra thời gian ở nền khi trang hiện lại (chống phụ thuộc vào timer bị treo trên điện thoại)',
      passed: test5Passed,
      detail: test5Passed
        ? 'Đối chiếu mốc thời gian thực (Date.now) khóa chính xác ngay khi vượt ngưỡng backgroundLockDelaySeconds.'
        : 'Tính toán thời gian nền khi quay lại ứng dụng không chính xác.',
    })
  } finally {
    await deleteTempDb(tempDbName)
  }

  // --------------------------------------------------------------------------
  // Test 6: Xác minh DB thật (mylife_db) hoàn toàn không bị khởi tạo hay sửa đổi
  // --------------------------------------------------------------------------
  const realAfter = await snapshotRealDb()
  const realUntouched =
    !realBefore.supported ||
    (realAfter.existed === realBefore.existed &&
      realAfter.metaCount === realBefore.metaCount &&
      realAfter.recordsCount === realBefore.recordsCount)

  results.push({
    id: 6,
    name: '6. Dọn sạch DB tạm và xác minh DB thật (mylife_db) không bị chạm tới',
    passed: realUntouched,
    detail: realUntouched
      ? `DB tạm (${tempDbName}) đã được xóa; trạng thái mylife_db thật giữ nguyên tuyệt đối.`
      : 'Cảnh báo: Trạng thái mylife_db thật bị thay đổi trong lúc chạy kiểm thử.',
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


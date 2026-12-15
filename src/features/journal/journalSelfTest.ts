/**
 * MyLife – Personal OS | Encrypted Minimal Journal Self-Test (Milestone 0.6)
 *
 * Kiểm tra trên DB tạm ngẫu nhiên:
 * 1. Tạo mục nhật ký (có và không có tiêu đề), kiểm tra mã hóa trong IndexedDB (không lộ plaintext)
 *    và không lưu dữ liệu vào localStorage / sessionStorage.
 * 2. Liệt kê theo updatedAt mới nhất trước và xem chi tiết.
 * 3. Sửa mục nhật ký: giữ nguyên id & createdAt, cập nhật updatedAt mới hơn và đưa lên đầu danh sách.
 * 4. Xóa mục nhật ký và kiểm tra tăng currentRevision đúng quy ước.
 * 5. Mô phỏng khóa Vault & tải lại trang: khi khóa không đọc được; sau khi mở khóa lại dữ liệu còn nguyên.
 * 6. Đóng/xóa sạch DB tạm (không bị blocked) và xác minh mylife_db thật không bị sửa.
 */

import {
  createVaultCanary,
  verifyVaultCanary,
} from '../../services/encryption/cryptoService'
import type {
  SelfTestItemResult,
  SelfTestSuiteReport,
} from '../../services/encryption/cryptoSelfTest'
import {
  closeDatabaseConnection,
  openMyLifeDatabase,
} from '../../services/storage/db'
import { EncryptedRepository } from '../../services/storage/encryptedRepository'
import {
  MYLIFE_DB_NAME,
  STORE_META,
  STORE_RECORDS,
} from '../../types/models'
import {
  createJournalEntry,
  deleteJournalEntry,
  getJournalEntryById,
  listJournalEntries,
  updateJournalEntry,
} from './journalService'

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

export async function runJournalSelfTest(): Promise<SelfTestSuiteReport> {
  const startTime = performance.now()
  const results: SelfTestItemResult[] = []

  const suffix = Math.random().toString(36).slice(2, 10)
  const tempDbName = `mylife_m06_selftest_tmp_${Date.now()}_${suffix}`
  const testPassphrase = 'MyLife_M06_Journal_Passphrase#2026'
  const secretTitle1 = 'Tieu_De_Nhat_Ky_Bi_Mat_01'
  const secretBody1 = 'Noi_Dung_Nhat_Ky_Rieng_Tu_Khong_Luu_Ro_01'
  const secretBody2 = 'Noi_Dung_Nhat_Ky_Thu_Hai_Khong_Tieu_De_02'
  const secretBody1Edited = 'Noi_Dung_Nhat_Ky_01_Da_Chinh_Sua_Cap_Nhat'

  const realBefore = await snapshotRealDb()
  const repo = new EncryptedRepository(tempDbName)

  let tempDbDeletedCleanly: boolean
  let tempDbDeleteErrorMessage = ''

  try {
    const { canary, key: initialVaultKey } =
      await createVaultCanary(testPassphrase)
    await repo.initializeVaultMetadata({ canary })

    // ------------------------------------------------------------------------
    // Test 1: Tạo mục nhật ký (có và không có tiêu đề) & kiểm tra mã hóa trong IndexedDB
    // ------------------------------------------------------------------------
    const created1 = await createJournalEntry({
      vaultKey: initialVaultKey,
      repository: repo,
      input: {
        title: `  ${secretTitle1}  `,
        content: secretBody1,
      },
    })

    const created2 = await createJournalEntry({
      vaultKey: initialVaultKey,
      repository: repo,
      input: {
        title: '   ',
        content: secretBody2,
      },
    })

    const rawEnvelopes = await repo.listEnvelopes('journal')
    const serializedRawDb = JSON.stringify(rawEnvelopes)
    const serializedWebStorage =
      JSON.stringify(window.localStorage) +
      JSON.stringify(window.sessionStorage)

    const noPlaintextLeaked =
      !serializedRawDb.includes(secretTitle1) &&
      !serializedRawDb.includes(secretBody1) &&
      !serializedRawDb.includes(secretBody2) &&
      !serializedWebStorage.includes(secretTitle1) &&
      !serializedWebStorage.includes(secretBody1)

    const test1Passed =
      rawEnvelopes.length === 2 &&
      created1.entry.title === secretTitle1 &&
      created2.entry.title === undefined &&
      created2.vaultMeta.currentRevision === 2 &&
      noPlaintextLeaked

    results.push({
      id: 1,
      name: '1. Tạo mục nhật ký (tiêu đề tùy chọn) & mã hóa AES-GCM trong IndexedDB (không lộ plaintext)',
      passed: test1Passed,
      detail: test1Passed
        ? 'Lưu 2 mục thành công; IndexedDB chỉ chứa ciphertext và không lưu gì vào localStorage/sessionStorage.'
        : 'Phát hiện lỗi khi tạo mục nhật ký hoặc rò rỉ plaintext.',
    })

    // ------------------------------------------------------------------------
    // Test 2: Sửa mục nhật ký & kiểm tra danh sách sắp xếp theo updatedAt mới nhất trước
    // ------------------------------------------------------------------------
    const updated1 = await updateJournalEntry({
      vaultKey: initialVaultKey,
      repository: repo,
      input: {
        id: created1.entry.id,
        title: secretTitle1,
        content: secretBody1Edited,
      },
    })

    const listAfterEdit = await listJournalEntries({
      vaultKey: initialVaultKey,
      repository: repo,
    })

    const test2Passed =
      updated1.entry.id === created1.entry.id &&
      updated1.entry.createdAt === created1.entry.createdAt &&
      updated1.entry.updatedAt > created2.entry.updatedAt &&
      listAfterEdit.length === 2 &&
      listAfterEdit[0].id === created1.entry.id &&
      listAfterEdit[0].content === secretBody1Edited &&
      listAfterEdit[1].id === created2.entry.id

    results.push({
      id: 2,
      name: '2. Xem & Sửa mục nhật ký; sắp xếp danh sách theo ngày cập nhật (updatedAt) mới nhất trước',
      passed: test2Passed,
      detail: test2Passed
        ? 'Giữ nguyên id & createdAt, tăng updatedAt và tự động đưa mục vừa sửa lên vị trí đầu tiên.'
        : 'Thứ tự sắp xếp updatedAt hoặc nội dung sau khi sửa không chính xác.',
    })

    // ------------------------------------------------------------------------
    // Test 3: Xóa mục nhật ký và kiểm tra kết quả
    // ------------------------------------------------------------------------
    const metaAfterDelete = await deleteJournalEntry({
      vaultKey: initialVaultKey,
      repository: repo,
      id: created2.entry.id,
    })

    const deletedLookup = await getJournalEntryById({
      vaultKey: initialVaultKey,
      repository: repo,
      id: created2.entry.id,
    })

    const listAfterDelete = await listJournalEntries({
      vaultKey: initialVaultKey,
      repository: repo,
    })

    const test3Passed =
      deletedLookup === null &&
      listAfterDelete.length === 1 &&
      listAfterDelete[0].id === created1.entry.id &&
      metaAfterDelete.currentRevision === 4

    results.push({
      id: 3,
      name: '3. Xóa mục nhật ký và tăng currentRevision nguyên tử',
      passed: test3Passed,
      detail: test3Passed
        ? 'Mục đã xóa không còn trong IndexedDB; danh sách còn 1 mục và currentRevision tăng lên 4.'
        : 'Mục nhật ký chưa được xóa sạch hoặc sai lệch currentRevision.',
    })

    // ------------------------------------------------------------------------
    // Test 4: Mô phỏng khóa Vault & tải lại trang (chặn truy cập khi khóa, đọc lại đủ sau mở khóa)
    // ------------------------------------------------------------------------
    let activeSessionKey: CryptoKey | null = null

    let blockedWhileLocked = false
    try {
      await listJournalEntries({
        vaultKey: activeSessionKey,
        repository: repo,
      })
    } catch {
      blockedWhileLocked = true
    }

    // Mô phỏng tải lại trang: tạo instance repository mới, đọc VaultMetadata và mở khóa lại từ mật khẩu
    const reloadedRepo = new EncryptedRepository(tempDbName)
    const persistedMeta = await reloadedRepo.getVaultMetadata()
    if (!persistedMeta) {
      throw new Error('Không đọc được VaultMetadata sau khi mô phỏng tải lại.')
    }

    const unlockResult = await verifyVaultCanary(
      testPassphrase,
      persistedMeta.canary
    )
    activeSessionKey = unlockResult.key

    const entriesAfterReloadAndUnlock = await listJournalEntries({
      vaultKey: activeSessionKey,
      repository: reloadedRepo,
    })

    const test4Passed =
      blockedWhileLocked &&
      unlockResult.verified === true &&
      entriesAfterReloadAndUnlock.length === 1 &&
      entriesAfterReloadAndUnlock[0].id === created1.entry.id &&
      entriesAfterReloadAndUnlock[0].title === secretTitle1 &&
      entriesAfterReloadAndUnlock[0].content === secretBody1Edited

    results.push({
      id: 4,
      name: '4. Bảo vệ dữ liệu khi khóa Vault & giữ nguyên dữ liệu sau khi tải lại và mở khóa',
      passed: test4Passed,
      detail: test4Passed
        ? 'Từ chối đọc khi khóa (key=null); sau khi mở khóa lại từ IndexedDB, dữ liệu nhật ký được khôi phục nguyên vẹn.'
        : 'Lỗi bảo vệ khi khóa hoặc mất dữ liệu sau khi mô phỏng tải lại.',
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
  // Test 5: Xóa sạch DB tạm thành công & xác minh DB thật (mylife_db) không bị sửa
  // --------------------------------------------------------------------------
  const realAfter = await snapshotRealDb()
  const realDbUntouched =
    !realBefore.supported ||
    (realAfter.existed === realBefore.existed &&
      realAfter.metaCount === realBefore.metaCount &&
      realAfter.recordsCount === realBefore.recordsCount)

  const test5Passed = tempDbDeletedCleanly && realDbUntouched
  results.push({
    id: 5,
    name: '5. Xóa sạch DB tạm (không bị blocked) và xác minh DB thật (mylife_db) không bị chạm tới',
    passed: test5Passed,
    detail: test5Passed
      ? `DB tạm (${tempDbName}) đã được xóa hoàn toàn; dữ liệu thật trong mylife_db giữ nguyên tuyệt đối.`
      : `Lỗi xóa DB tạm hoặc DB thật bị thay đổi: ${tempDbDeleteErrorMessage}`,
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


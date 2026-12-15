/**
 * MyLife – Personal OS | In-Memory Cryptography Self-Test Suite (Milestone 0.2)
 *
 * Chỉ chạy khi người dùng chủ động nhấn nút kiểm tra trong môi trường phát triển.
 * Không ghi đè các hàm console toàn cục và không in mật khẩu, khóa hay dữ liệu
 * nhạy cảm ra console.
 */

import { base64ToBytes, bytesToBase64, wipeBuffer } from '../../utils/encoding'
import {
  createVaultCanary,
  decryptRecord,
  deriveBackupKey,
  deriveVaultKey,
  encryptRecord,
  generateSalt,
  verifyVaultCanary,
  type EncryptedRecordEnvelope,
  type RecordMetadata,
} from './cryptoService'

export interface SelfTestItemResult {
  id: number
  name: string
  passed: boolean
  detail: string
}

export interface SelfTestSuiteReport {
  allPassed: boolean
  passedCount: number
  totalCount: number
  durationMs: number
  results: SelfTestItemResult[]
}

interface SamplePayload {
  title: string
  count: number
  tags: string[]
}

async function expectDecryptionRejected(
  key: CryptoKey,
  envelope: EncryptedRecordEnvelope,
  secretMarkers: string[]
): Promise<{ rejected: boolean; errorContainsSecret: boolean }> {
  try {
    await decryptRecord<SamplePayload>(key, envelope)
    return { rejected: false, errorContainsSecret: false }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const errorContainsSecret = secretMarkers.some((secret) =>
      message.includes(secret)
    )
    return { rejected: true, errorContainsSecret }
  }
}

export async function runCryptoSelfTest(): Promise<SelfTestSuiteReport> {
  const startTime = performance.now()
  const results: SelfTestItemResult[] = []

  const testPassphraseCorrect = 'MyLife_M02_Test_Passphrase#2026'
  const testPassphraseWrong = 'MyLife_M02_Wrong_Passphrase#9999'
  const secretTitleMarker = 'Du_Lieu_Mau_Noi_Bo_M02'
  const secretMarkers = [
    testPassphraseCorrect,
    testPassphraseWrong,
    secretTitleMarker,
  ]

  const sampleMeta: RecordMetadata = {
    id: 'rec_m02_selftest_001',
    module: 'journal',
    schemaVersion: 1,
    generation: 1,
    createdAt: '2026-11-09T09:00:00.000Z',
    updatedAt: '2026-11-09T09:00:00.000Z',
  }

  const sampleData: SamplePayload = {
    title: secretTitleMarker,
    count: 42,
    tags: ['phase0', 'crypto'],
  }

  let vaultSalt: Uint8Array | null = null
  let wrongSalt: Uint8Array | null = null
  let rawCipherBytes: Uint8Array | null = null

  try {
    vaultSalt = generateSalt()
    wrongSalt = generateSalt()

    const correctVaultKey = await deriveVaultKey(
      testPassphraseCorrect,
      vaultSalt
    )
    const wrongVaultKey = await deriveVaultKey(testPassphraseWrong, wrongSalt)

    // ------------------------------------------------------------------------
    // Test 1: Mã hóa cùng dữ liệu 2 lần sinh IV & ciphertext khác nhau; giải mã đúng
    // ------------------------------------------------------------------------
    const env1 = await encryptRecord(correctVaultKey, sampleMeta, sampleData)
    const env2 = await encryptRecord(correctVaultKey, sampleMeta, sampleData)

    const dec1 = await decryptRecord<SamplePayload>(correctVaultKey, env1)
    const dec2 = await decryptRecord<SamplePayload>(correctVaultKey, env2)

    const ivDifferent = env1.iv !== env2.iv
    const ciphertextDifferent = env1.ciphertext !== env2.ciphertext
    const payloadMatches =
      dec1.data.title === sampleData.title &&
      dec1.data.count === sampleData.count &&
      dec1.data.tags.join(',') === sampleData.tags.join(',') &&
      dec2.data.title === sampleData.title &&
      dec1.metadata.id === sampleMeta.id

    const test1Passed = ivDifferent && ciphertextDifferent && payloadMatches
    results.push({
      id: 1,
      name: '1. Mã hóa 2 lần sinh IV & ciphertext khác nhau; giải mã khớp dữ liệu gốc',
      passed: test1Passed,
      detail: test1Passed
        ? 'IV và ciphertext ngẫu nhiên độc lập; giải mã khôi phục chính xác bản ghi.'
        : 'Phát hiện lỗi trùng IV/ciphertext hoặc dữ liệu giải mã sai lệch.',
    })

    // ------------------------------------------------------------------------
    // Test 2: Mật khẩu sai làm giải mã thất bại
    // ------------------------------------------------------------------------
    const wrongKeyCheck = await expectDecryptionRejected(
      wrongVaultKey,
      env1,
      secretMarkers
    )
    const test2Passed =
      wrongKeyCheck.rejected && !wrongKeyCheck.errorContainsSecret
    results.push({
      id: 2,
      name: '2. Mật khẩu sai làm giải mã thất bại',
      passed: test2Passed,
      detail: test2Passed
        ? 'AES-GCM từ chối giải mã ngay khi khóa dẫn xuất từ mật khẩu không khớp.'
        : 'Không từ chối khóa sai hoặc thông báo lỗi chứa dữ liệu nhạy cảm.',
    })

    // ------------------------------------------------------------------------
    // Test 3: Sửa đổi ciphertext làm giải mã thất bại
    // ------------------------------------------------------------------------
    rawCipherBytes = base64ToBytes(env1.ciphertext)
    rawCipherBytes[0] ^= 0xff
    const tamperedCipherEnvelope: EncryptedRecordEnvelope = {
      ...env1,
      ciphertext: bytesToBase64(rawCipherBytes),
    }

    const tamperedCipherCheck = await expectDecryptionRejected(
      correctVaultKey,
      tamperedCipherEnvelope,
      secretMarkers
    )
    const test3Passed =
      tamperedCipherCheck.rejected && !tamperedCipherCheck.errorContainsSecret
    results.push({
      id: 3,
      name: '3. Sửa đổi ciphertext làm giải mã thất bại',
      passed: test3Passed,
      detail: test3Passed
        ? 'Thẻ xác thực AES-GCM phát hiện và từ chối ngay khi sửa đổi 1 byte ciphertext.'
        : 'Không phát hiện được ciphertext đã bị sửa đổi.',
    })

    // ------------------------------------------------------------------------
    // Test 4: Giữ nguyên ciphertext nhưng sửa lần lượt id, module, schemaVersion, generation
    // ------------------------------------------------------------------------
    const mutatedEnvelopes: Array<EncryptedRecordEnvelope> = [
      { ...env1, id: 'rec_m02_tampered_id' },
      { ...env1, module: 'tasks' },
      { ...env1, schemaVersion: 2 },
      { ...env1, generation: 2 },
    ]

    let allMetadataTamperRejected = true
    let anyMetadataErrorLeaked = false

    for (const mutatedEnv of mutatedEnvelopes) {
      const check = await expectDecryptionRejected(
        correctVaultKey,
        mutatedEnv,
        secretMarkers
      )
      if (!check.rejected) {
        allMetadataTamperRejected = false
      }
      if (check.errorContainsSecret) {
        anyMetadataErrorLeaked = true
      }
    }

    const test4Passed = allMetadataTamperRejected && !anyMetadataErrorLeaked
    results.push({
      id: 4,
      name: '4. Giữ nguyên ciphertext nhưng sửa id, module, schemaVersion, generation đều bị từ chối',
      passed: test4Passed,
      detail: test4Passed
        ? 'Cả 4 phép thử sửa đổi siêu dữ liệu (id, module, schemaVersion, generation) đều bị AAD chặn đứng.'
        : 'Có ít nhất một trường siêu dữ liệu bị sửa đổi nhưng không bị từ chối.',
    })

    // ------------------------------------------------------------------------
    // Test 5: Vault Canary xác nhận mật khẩu đúng, từ chối mật khẩu sai & chặn kdfIterations giả mạo
    // ------------------------------------------------------------------------
    const { canary } = await createVaultCanary(testPassphraseCorrect)
    const validCanaryCheck = await verifyVaultCanary(
      testPassphraseCorrect,
      canary
    )
    const invalidCanaryCheck = await verifyVaultCanary(
      testPassphraseWrong,
      canary
    )

    let bogusIterationsRejected = false
    try {
      await verifyVaultCanary(testPassphraseCorrect, {
        ...canary,
        kdfIterations: 50_000_000,
      })
    } catch {
      bogusIterationsRejected = true
    }

    const test5Passed =
      validCanaryCheck.verified === true &&
      validCanaryCheck.key instanceof CryptoKey &&
      invalidCanaryCheck.verified === false &&
      invalidCanaryCheck.key === null &&
      bogusIterationsRejected

    results.push({
      id: 5,
      name: '5. Vault Canary xác nhận mật khẩu đúng, từ chối mật khẩu sai & chặn kdfIterations bất thường',
      passed: test5Passed,
      detail: test5Passed
        ? 'Canary xác nhận đúng mật khẩu hợp lệ, từ chối mật khẩu sai và chặn số vòng lặp KDF giả mạo.'
        : 'Canary hoạt động không chính xác khi đối chiếu mật khẩu hoặc kiểm tra kdfIterations.',
    })

    // ------------------------------------------------------------------------
    // Test 6: Phân tách miền VaultKey/BackupKey, extractable: false & kiểm tra bề mặt dữ liệu trả về
    // ------------------------------------------------------------------------
    // Dẫn xuất BackupKey với CÙNG mật khẩu và CÙNG salt để chứng minh phân tách miền (domain separation)
    const backupKeySameInput = await deriveBackupKey(
      testPassphraseCorrect,
      vaultSalt
    )
    const crossDomainCheck = await expectDecryptionRejected(
      backupKeySameInput,
      env1,
      secretMarkers
    )

    const serializedEnvelope = JSON.stringify(env1)
    const serializedCanary = JSON.stringify(canary)
    const surfaceClean = !secretMarkers.some(
      (secret) =>
        serializedEnvelope.includes(secret) || serializedCanary.includes(secret)
    )

    const keysNonExtractable =
      correctVaultKey.extractable === false &&
      backupKeySameInput.extractable === false

    const test6Passed =
      keysNonExtractable &&
      crossDomainCheck.rejected &&
      !crossDomainCheck.errorContainsSecret &&
      surfaceClean

    results.push({
      id: 6,
      name: '6. Phân tách khóa Vault/Backup, khóa extractable: false & kiểm tra không lộ bí mật ở đầu ra',
      passed: test6Passed,
      detail: test6Passed
        ? 'VaultKey và BackupKey tách biệt miền hoàn toàn, extractable=false; envelope/canary/error không chứa mật khẩu hay plaintext (Lưu ý: phép kiểm tra này xác minh đầu ra API, không thay thế console toàn cục).'
        : 'Phát hiện lỗi phân tách khóa, thuộc tính extractable hoặc rò rỉ dữ liệu trong cấu trúc trả về.',
    })
  } finally {
    wipeBuffer(vaultSalt)
    wipeBuffer(wrongSalt)
    wipeBuffer(rawCipherBytes)
  }

  const passedCount = results.filter((r) => r.passed).length
  return {
    allPassed: passedCount === results.length,
    passedCount,
    totalCount: results.length,
    durationMs: Math.round(performance.now() - startTime),
    results,
  }
}


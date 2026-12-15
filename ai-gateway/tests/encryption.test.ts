import { describe, expect, it } from 'vitest'
import {
  CloudCryptoError,
  decryptCloudJson,
  encryptCloudJson,
  reEncryptCloudEnvelope,
  resolveKekKeyring,
} from '../src/crypto/envelopeCrypto.ts'

describe('Phase AI-1: Application-Level Cloud Encryption (HKDF-SHA-256 + AES-256-GCM)', () => {
  const env = {
    CLOUD_DATA_KEK_V1: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    CLOUD_DATA_KEK_V2: 'ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA=',
    ACTIVE_KEK_VERSION: '1',
  }

  it('encrypt/decrypt round-trip uses unique IV and binds AAD cleanly', async () => {
    const { activeVersion, keysByVersion } = resolveKekKeyring(env)
    const payload = { synthetic: true, focusGoals: ['Synthetic Math Practice'] }

    const env1 = await encryptCloudJson({
      keyring: keysByVersion,
      keyVersion: activeVersion,
      userId: 'user_alpha',
      table: 'synthetic_contexts',
      recordId: 'ctx_1',
      payload,
    })
    const env2 = await encryptCloudJson({
      keyring: keysByVersion,
      keyVersion: activeVersion,
      userId: 'user_alpha',
      table: 'synthetic_contexts',
      recordId: 'ctx_1',
      payload,
    })

    expect(env1.iv).not.toBe(env2.iv)
    expect(env1.ciphertext).not.toBe(env2.ciphertext)

    const decrypted = await decryptCloudJson<typeof payload>({
      keyring: keysByVersion,
      envelope: env1,
      userId: 'user_alpha',
      table: 'synthetic_contexts',
      recordId: 'ctx_1',
    })
    expect(decrypted).toEqual(payload)
  })

  it('rejects wrong AAD (wrong userId, table, or recordId)', async () => {
    const { keysByVersion } = resolveKekKeyring(env)
    const envelope = await encryptCloudJson({
      keyring: keysByVersion,
      keyVersion: 1,
      userId: 'user_alpha',
      table: 'synthetic_contexts',
      recordId: 'ctx_1',
      payload: { synthetic: true, note: 'test' },
    })

    await expect(
      decryptCloudJson({
        keyring: keysByVersion,
        envelope,
        userId: 'user_beta',
        table: 'synthetic_contexts',
        recordId: 'ctx_1',
      })
    ).rejects.toThrowError(CloudCryptoError)

    await expect(
      decryptCloudJson({
        keyring: keysByVersion,
        envelope,
        userId: 'user_alpha',
        table: 'job_queue',
        recordId: 'ctx_1',
      })
    ).rejects.toThrowError(CloudCryptoError)

    await expect(
      decryptCloudJson({
        keyring: keysByVersion,
        envelope,
        userId: 'user_alpha',
        table: 'synthetic_contexts',
        recordId: 'ctx_other',
      })
    ).rejects.toThrowError(CloudCryptoError)
  })

  it('rejects wrong key, tampered ciphertext, invalid IV, and missing key version', async () => {
    const { keysByVersion } = resolveKekKeyring(env)
    const envelope = await encryptCloudJson({
      keyring: keysByVersion,
      keyVersion: 1,
      userId: 'user_alpha',
      table: 'job_queue',
      recordId: 'job_1',
      payload: { summary: 'Synthetic Quest' },
    })

    // Wrong key
    const wrongKeyring = new Map<number, string>([
      [1, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='],
    ])
    await expect(
      decryptCloudJson({
        keyring: wrongKeyring,
        envelope,
        userId: 'user_alpha',
        table: 'job_queue',
        recordId: 'job_1',
      })
    ).rejects.toThrowError(/CRYPTO_DECRYPT_FAILED|Giải mã dữ liệu Cloud thất bại/)

    // Tampered ciphertext
    const tamperedBytes = Buffer.from(envelope.ciphertext, 'base64')
    tamperedBytes[0] ^= 0xff
    await expect(
      decryptCloudJson({
        keyring: keysByVersion,
        envelope: { ...envelope, ciphertext: tamperedBytes.toString('base64') },
        userId: 'user_alpha',
        table: 'job_queue',
        recordId: 'job_1',
      })
    ).rejects.toThrowError(CloudCryptoError)

    // Invalid IV (not 12 bytes)
    await expect(
      decryptCloudJson({
        keyring: keysByVersion,
        envelope: { ...envelope, iv: Buffer.from([1, 2, 3]).toString('base64') },
        userId: 'user_alpha',
        table: 'job_queue',
        recordId: 'job_1',
      })
    ).rejects.toMatchObject({ code: 'CRYPTO_INVALID_IV' })

    // Missing key version
    await expect(
      decryptCloudJson({
        keyring: keysByVersion,
        envelope: { ...envelope, keyVersion: 99 },
        userId: 'user_alpha',
        table: 'job_queue',
        recordId: 'job_1',
      })
    ).rejects.toMatchObject({ code: 'CRYPTO_KEY_NOT_FOUND' })
  })

  it('supports KEK key rotation from v1 to v2', async () => {
    const { keysByVersion } = resolveKekKeyring(env)
    const payload = { summary: 'Rotated payload' }
    const v1 = await encryptCloudJson({
      keyring: keysByVersion,
      keyVersion: 1,
      userId: 'user_alpha',
      table: 'action_logs',
      recordId: 'act_1',
      payload,
    })
    const v2 = await reEncryptCloudEnvelope<typeof payload>({
      keyring: keysByVersion,
      envelope: v1,
      targetKeyVersion: 2,
      userId: 'user_alpha',
      table: 'action_logs',
      recordId: 'act_1',
    })

    expect(v2.keyVersion).toBe(2)
    expect(v2.ciphertext).not.toBe(v1.ciphertext)

    const onlyV2Keyring = new Map<number, string>([[2, env.CLOUD_DATA_KEK_V2]])
    const decrypted = await decryptCloudJson<typeof payload>({
      keyring: onlyV2Keyring,
      envelope: v2,
      userId: 'user_alpha',
      table: 'action_logs',
      recordId: 'act_1',
    })
    expect(decrypted).toEqual(payload)
  })

  it('error messages never leak KEK, plaintext, or ciphertext and cross-record isolation holds', async () => {
    const { keysByVersion } = resolveKekKeyring(env)
    const secretMarker = 'UltraSecretSyntheticNote123'
    const envA = await encryptCloudJson({
      keyring: keysByVersion,
      keyVersion: 1,
      userId: 'user_alpha',
      table: 'synthetic_contexts',
      recordId: 'rec_A',
      payload: { marker: secretMarker },
    })

    let caughtMessage = ''
    try {
      await decryptCloudJson({
        keyring: keysByVersion,
        envelope: envA,
        userId: 'user_alpha',
        table: 'synthetic_contexts',
        recordId: 'rec_B',
      })
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err)
    }
    expect(caughtMessage).not.toBe('')
    expect(caughtMessage).not.toContain(secretMarker)
    expect(caughtMessage).not.toContain(env.CLOUD_DATA_KEK_V1)
    expect(caughtMessage).not.toContain(envA.ciphertext)
  })
})

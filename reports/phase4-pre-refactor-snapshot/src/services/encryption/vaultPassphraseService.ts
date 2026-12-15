/**
 * Đổi mật khẩu Vault bằng cách xác thực mật khẩu hiện tại, mã hóa lại toàn bộ
 * bản ghi đang hoạt động bằng khóa mới, rồi commit nguyên tử cùng Canary mới.
 */

import {
  createVaultCanary,
  decryptRecord,
  encryptRecord,
  verifyVaultCanary,
} from './cryptoService'
import { EncryptedRepository } from '../storage/encryptedRepository'
import type { VaultMetadata } from '../../types/models'

export async function changeVaultPassphrase(
  repository: EncryptedRepository,
  currentPassphrase: string,
  newPassphrase: string
): Promise<{ vaultMeta: VaultMetadata; newKey: CryptoKey }> {
  if (currentPassphrase === newPassphrase) {
    throw new Error('Mật khẩu mới cần khác mật khẩu hiện tại.')
  }
  const initialMeta = await repository.getVaultMetadata()
  if (!initialMeta) throw new Error('Vault chưa được khởi tạo.')

  const verification = await verifyVaultCanary(
    currentPassphrase,
    initialMeta.canary
  )
  if (!verification.verified || !verification.key) {
    throw new Error('Mật khẩu hiện tại không chính xác.')
  }

  const snapshot = await repository.getConsistentBackupSnapshot()
  if (
    snapshot.activeGeneration !== initialMeta.activeGeneration ||
    snapshot.currentRevision !== initialMeta.currentRevision ||
    JSON.stringify(snapshot.vaultMeta.canary) !== JSON.stringify(initialMeta.canary)
  ) {
    throw new Error('Vault vừa thay đổi. Hãy thử lại để tránh cập nhật nhầm dữ liệu.')
  }

  const { canary, key: newKey } = await createVaultCanary(newPassphrase)
  const nextGeneration = snapshot.activeGeneration + 1
  const migratedEnvelopes = []

  try {
    for (const envelope of snapshot.envelopes) {
      const decrypted = await decryptRecord<unknown>(verification.key, envelope)
      migratedEnvelopes.push(
        await encryptRecord(newKey, {
          ...decrypted.metadata,
          generation: nextGeneration,
        }, decrypted.data)
      )
    }

    const vaultMeta = await repository.commitVaultPassphraseChange({
      expectedCurrentGeneration: snapshot.activeGeneration,
      expectedCurrentRevision: snapshot.currentRevision,
      nextGeneration,
      canary,
      envelopes: migratedEnvelopes,
    })

    return { vaultMeta, newKey }
  } finally {
    // Bỏ các tham chiếu plaintext trong bộ nhớ do hàm này sở hữu.
    migratedEnvelopes.length = 0
  }
}

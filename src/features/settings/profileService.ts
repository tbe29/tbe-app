import { validatePersonalProfile } from '../../services/validation/validators'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import {
  PERSONAL_PROFILE_RECORD_ID,
  type PersonalProfile,
} from '../../types/models'
import { MutationConflictError } from '../mutationGuard'

export async function loadPersonalProfileWithEnvelopeMeta(
  repository: VaultRepository,
  key: CryptoKey
): Promise<{ profile: PersonalProfile | null; envelopeUpdatedAt?: string }> {
  const record = await repository.getDecryptedRecordById<PersonalProfile>(
    key,
    PERSONAL_PROFILE_RECORD_ID
  )
  if (!record) return { profile: null }
  validatePersonalProfile(record.data)
  return { profile: record.data, envelopeUpdatedAt: record.metadata.updatedAt }
}

export async function loadPersonalProfile(
  repository: VaultRepository,
  key: CryptoKey
): Promise<PersonalProfile | null> {
  const result = await loadPersonalProfileWithEnvelopeMeta(repository, key)
  return result.profile
}

export async function savePersonalProfile(
  repository: VaultRepository,
  key: CryptoKey,
  profile: Pick<PersonalProfile, 'displayName' | 'avatarDataUrl'>,
  options?: {
    expectedEnvelopeUpdatedAt?: string
    expectedGeneration?: number
  }
): Promise<PersonalProfile> {
  const data: PersonalProfile = {
    id: PERSONAL_PROFILE_RECORD_ID,
    displayName: profile.displayName.trim(),
    avatarDataUrl: profile.avatarDataUrl,
    updatedAt: new Date().toISOString(),
  }
  validatePersonalProfile(data)

  if (options?.expectedGeneration !== undefined) {
    const meta = await repository.getVaultMetadata()
    if (!meta || meta.activeGeneration !== options.expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
  }

  const existing = await repository.getEnvelopeById(PERSONAL_PROFILE_RECORD_ID)
  if (existing) {
    if (existing.module !== 'profile') {
      throw new Error('Bản ghi hồ sơ có module không hợp lệ.')
    }
    if (
      options?.expectedGeneration !== undefined &&
      existing.generation !== options.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    if (
      options?.expectedEnvelopeUpdatedAt !== undefined &&
      existing.updatedAt !== options.expectedEnvelopeUpdatedAt
    ) {
      throw new MutationConflictError(
        'Hồ sơ cá nhân đã được thay đổi ở nơi khác. Hãy tải lại trạng thái mới nhất.'
      )
    }
    await repository.updateEncryptedRecord(key, {
      id: PERSONAL_PROFILE_RECORD_ID,
      module: 'profile',
      data,
      expectedEnvelopeUpdatedAt:
        options?.expectedEnvelopeUpdatedAt ?? existing.updatedAt,
      ...(options?.expectedGeneration !== undefined
        ? { expectedGeneration: options.expectedGeneration }
        : {}),
    })
  } else {
    if (options?.expectedEnvelopeUpdatedAt !== undefined) {
      throw new MutationConflictError(
        'Hồ sơ cá nhân đã được thay đổi ở nơi khác. Hãy tải lại trạng thái mới nhất.'
      )
    }
    await repository.createEncryptedRecord(key, {
      id: PERSONAL_PROFILE_RECORD_ID,
      module: 'profile',
      data,
      ...(options?.expectedGeneration !== undefined
        ? { expectedGeneration: options.expectedGeneration }
        : {}),
    })
  }
  return data
}

import { validatePersonalProfile } from '../../services/validation/validators'
import { EncryptedRepository } from '../../services/storage/encryptedRepository'
import {
  PERSONAL_PROFILE_RECORD_ID,
  type PersonalProfile,
} from '../../types/models'

export async function loadPersonalProfile(
  repository: EncryptedRepository,
  key: CryptoKey
): Promise<PersonalProfile | null> {
  const record = await repository.getDecryptedRecordById<PersonalProfile>(
    key,
    PERSONAL_PROFILE_RECORD_ID
  )
  if (!record) return null
  validatePersonalProfile(record.data)
  return record.data
}

export async function savePersonalProfile(
  repository: EncryptedRepository,
  key: CryptoKey,
  profile: Pick<PersonalProfile, 'displayName' | 'avatarDataUrl'>
): Promise<PersonalProfile> {
  const data: PersonalProfile = {
    id: PERSONAL_PROFILE_RECORD_ID,
    displayName: profile.displayName.trim(),
    avatarDataUrl: profile.avatarDataUrl,
    updatedAt: new Date().toISOString(),
  }
  validatePersonalProfile(data)

  const existing = await repository.getEnvelopeById(PERSONAL_PROFILE_RECORD_ID)
  if (existing) {
    if (existing.module !== 'profile') {
      throw new Error('Bản ghi hồ sơ có module không hợp lệ.')
    }
    await repository.updateEncryptedRecord(key, {
      id: PERSONAL_PROFILE_RECORD_ID,
      module: 'profile',
      data,
    })
  } else {
    await repository.createEncryptedRecord(key, {
      id: PERSONAL_PROFILE_RECORD_ID,
      module: 'profile',
      data,
    })
  }
  return data
}

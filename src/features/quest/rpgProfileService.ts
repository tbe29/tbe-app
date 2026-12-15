import {
  buildRpgProjection,
  DEFAULT_CHARACTER_ID,
  evaluateSkillTree,
  evaluateUnlockedCosmeticRewards,
  getCosmeticRewardDefinition,
  redeemRewardUnlock,
  updateRewardUnlockTitle,
  validateStoredRpgProfilePayload,
  XpEngineError,
  type CharacterAvatarConfig,
  type CharacterEquippedCosmetics,
  type CosmeticRewardCategory,
  type PersistedRPGProfile,
  type RewardUnlock,
  type RPGStateProjection,
} from '../../domain/quest'
import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import {
  encryptRecord,
  type RecordMetadata,
} from '../../services/encryption/cryptoService'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import {
  RPG_PROFILE_RECORD_ID,
  type VaultMetadata,
} from '../../types/models'
import { getLocalDateKey } from '../../utils/dateKey'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from '../mutationGuard'
import { loadPersonalProfile } from '../settings/profileService'
import {
  buildPersistedRpgProfile,
  getRpgProfileWithEnvelopeMeta,
  inspectRpgConsistency,
  listAllQuestEntitiesForRpg,
  QuestExecutionConflictError,
  RPG_PROFILE_MODULE,
  RPG_PROFILE_SCHEMA_VERSION,
} from './questExecutionService'

const MAX_RPG_PROFILE_CAS_RETRIES = 2

export interface UpdateCharacterProfileParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
  expectedEnvelopeUpdatedAt?: string
  displayName?: string
  avatarConfig?: CharacterAvatarConfig
  equippedCosmetics?: CharacterEquippedCosmetics
  nowIso?: string
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}

export interface UpdateCharacterProfileResult {
  rpgProfile: PersistedRPGProfile
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}

export interface RedeemRewardUnlockParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  ticketId: string
  expectedGeneration: number
  expectedEnvelopeUpdatedAt?: string
  selfConfirmedNote?: string
  nowIso?: string
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}

export interface RedeemRewardUnlockResult {
  rpgProfile: PersistedRPGProfile
  rewardUnlock: RewardUnlock
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
  alreadyRedeemed: boolean
}

export interface UpdateRewardTitleParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  ticketId: string
  title: string
  expectedGeneration: number
  expectedEnvelopeUpdatedAt?: string
  nowIso?: string
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}

function assertRpgProfileSessionAndGeneration(params: {
  vaultKey: CryptoKey | null | undefined
  expectedGeneration: number
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}): { vaultKey: CryptoKey; expectedGeneration: number } {
  if (params.abortSignal?.aborted) {
    throw new QuestExecutionConflictError(
      'SESSION_INVALIDATED',
      'Thao tác cập nhật hồ sơ RPG đã bị hủy do phiên làm việc thay đổi.'
    )
  }
  if (params.assertSessionActiveBeforeCommit && !params.assertSessionActiveBeforeCommit()) {
    throw new QuestExecutionConflictError(
      'SESSION_INVALIDATED',
      'Vault đã bị khóa hoặc chuyển thế hệ trong khi cập nhật hồ sơ RPG.'
    )
  }
  try {
    assertValidUnlockedVaultKey(params.vaultKey)
  } catch {
    throw new QuestExecutionConflictError(
      'SESSION_INVALIDATED',
      'Khóa Vault không còn mở khi cập nhật hồ sơ RPG.'
    )
  }
  const gen = assertProvidedExpectedGeneration(params)
  if (gen === undefined) {
    throw new Error('expectedGeneration là bắt buộc cho mọi thao tác cập nhật RPG Profile.')
  }
  return { vaultKey: params.vaultKey, expectedGeneration: gen }
}

function assertUnlockedCosmeticsForProfile(params: {
  profile: PersistedRPGProfile
  completedQuests: Awaited<ReturnType<typeof listAllQuestEntitiesForRpg>>
  ledgerEntries: Awaited<ReturnType<typeof inspectRpgConsistency>>['entries']
  equippedCosmetics: CharacterEquippedCosmetics
}): CharacterEquippedCosmetics {
  const skillTree = evaluateSkillTree({
    completedQuests: params.completedQuests,
    ledgerEntries: params.ledgerEntries,
    rpgProfile: params.profile,
  })
  const unlockedCatalog = evaluateUnlockedCosmeticRewards({
    overallLevel: params.profile.overallLevel,
    achievements: params.profile.achievements,
    unlockedSkillTreeNodeIds: skillTree.unlockedNodeIds,
  })
  const unlockedById = new Set(
    unlockedCatalog.filter((c) => c.unlocked).map((c) => c.rewardId)
  )

  const checkSlot = (
    rewardId: string | undefined,
    expectedCategory: CosmeticRewardCategory
  ): string | undefined => {
    if (rewardId === undefined || rewardId === '') return undefined
    const def = getCosmeticRewardDefinition(rewardId)
    if (!def || def.category !== expectedCategory) {
      throw new XpEngineError(
        'INVALID_COSMETIC_REWARD',
        `Phần thưởng "${rewardId}" không hợp lệ cho vị trí "${expectedCategory}".`
      )
    }
    if (!unlockedById.has(rewardId)) {
      throw new XpEngineError(
        'COSMETIC_REWARD_LOCKED',
        `Phần thưởng "${def.name}" chưa được mở khóa từ tiến độ đã xác minh.`
      )
    }
    return rewardId
  }

  return {
    ...(checkSlot(params.equippedCosmetics.titleRewardId, 'character_title')
      ? { titleRewardId: params.equippedCosmetics.titleRewardId }
      : {}),
    ...(checkSlot(params.equippedCosmetics.badgeRewardId, 'cosmetic_badge')
      ? { badgeRewardId: params.equippedCosmetics.badgeRewardId }
      : {}),
    ...(checkSlot(params.equippedCosmetics.frameRewardId, 'profile_decoration')
      ? { frameRewardId: params.equippedCosmetics.frameRewardId }
      : {}),
    ...(checkSlot(params.equippedCosmetics.themeRewardId, 'visual_theme')
      ? { themeRewardId: params.equippedCosmetics.themeRewardId }
      : {}),
  }
}

function assertWritableInspectionStatus(
  inspection: Awaited<ReturnType<typeof inspectRpgConsistency>>,
  expectedEnvelopeUpdatedAt?: string
): void {
  if (
    inspection.status === 'PROFILE_INVALID' ||
    inspection.status === 'INVALID_LEDGER_DATA' ||
    inspection.status === 'ORPHAN_COMPLETED_QUEST'
  ) {
    throw new QuestExecutionConflictError(
      'RPG_LEDGER_PROFILE_MISMATCH',
      inspection.reason
    )
  }
  if (
    expectedEnvelopeUpdatedAt !== undefined &&
    inspection.storedProfileEnvelopeUpdatedAt !== expectedEnvelopeUpdatedAt
  ) {
    throw new MutationConflictError(
      'Hồ sơ RPG đã được cập nhật ở nơi khác. Hãy tải lại trạng thái mới nhất.',
      'ENVELOPE_CONFLICT'
    )
  }
}

/**
 * Update customizable Character identity & verified unlocked cosmetics on `rpg_profile_v1`
 * using CAS + Generation Guard without ever modifying XP, Levels, or Ledger entries.
 */
export async function updateCharacterProfileRecord(
  params: UpdateCharacterProfileParams
): Promise<UpdateCharacterProfileResult> {
  const { vaultKey, expectedGeneration } = assertRpgProfileSessionAndGeneration(params)

  const meta = await params.repository.getVaultMetadata()
  if (!meta || meta.activeGeneration !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
      'GENERATION_MISMATCH'
    )
  }

  const nowIso = params.nowIso ?? new Date().toISOString()
  const [inspection, completedQuests] = await Promise.all([
    inspectRpgConsistency({ vaultKey, repository: params.repository, nowIso }),
    listAllQuestEntitiesForRpg({ vaultKey, repository: params.repository }).then((list) =>
      list.filter((q) => q.status === 'completed')
    ),
  ])

  assertWritableInspectionStatus(inspection, params.expectedEnvelopeUpdatedAt)

  const baseProfile = inspection.storedProfile ?? inspection.rebuiltProfile
  const existingEnvUpdatedAt = inspection.storedProfileEnvelopeUpdatedAt
  const existingEnv = existingEnvUpdatedAt
    ? await params.repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
    : null

  const cleanDisplayName =
    params.displayName !== undefined
      ? params.displayName.trim() || undefined
      : baseProfile.displayName

  const normalizedCosmetics =
    params.equippedCosmetics !== undefined
      ? assertUnlockedCosmeticsForProfile({
          profile: baseProfile,
          completedQuests,
          ledgerEntries: inspection.entries,
          equippedCosmetics: params.equippedCosmetics,
        })
      : baseProfile.equippedCosmetics

  const nextUpdatedAt =
    Date.parse(nowIso) > Date.parse(baseProfile.updatedAt)
      ? nowIso
      : nextMonotonicIsoTimestamp(baseProfile.updatedAt)

  const { displayName: _ignoredOldDisplayName, ...baseWithoutDisplayName } = baseProfile
  void _ignoredOldDisplayName

  const nextProfile: PersistedRPGProfile = buildPersistedRpgProfile({
    entries: inspection.entries,
    completedQuests,
    previousProfile: {
      ...baseWithoutDisplayName,
      characterId: baseProfile.characterId ?? DEFAULT_CHARACTER_ID,
      createdAt: baseProfile.createdAt ?? existingEnv?.createdAt ?? nextUpdatedAt,
      ...(cleanDisplayName !== undefined ? { displayName: cleanDisplayName } : {}),
      ...(params.avatarConfig !== undefined
        ? { avatarConfig: params.avatarConfig }
        : baseProfile.avatarConfig
          ? { avatarConfig: baseProfile.avatarConfig }
          : {}),
      ...(normalizedCosmetics !== undefined
        ? { equippedCosmetics: normalizedCosmetics }
        : {}),
    },
    nowIso: nextUpdatedAt,
  })
  validateStoredRpgProfilePayload(RPG_PROFILE_RECORD_ID, nextProfile)

  const recordMeta: RecordMetadata = existingEnv
    ? {
        id: RPG_PROFILE_RECORD_ID,
        module: RPG_PROFILE_MODULE,
        schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
        generation: expectedGeneration,
        createdAt: existingEnv.createdAt,
        updatedAt: nextMonotonicIsoTimestamp(existingEnv.updatedAt),
      }
    : {
        id: RPG_PROFILE_RECORD_ID,
        module: RPG_PROFILE_MODULE,
        schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
        generation: expectedGeneration,
        createdAt: nextUpdatedAt,
        updatedAt: nextUpdatedAt,
      }

  const envelope = await encryptRecord(vaultKey, recordMeta, nextProfile)
  assertRpgProfileSessionAndGeneration(params)

  const updatedMeta = await params.repository.commitEncryptedMutationBatch({
    expectedGeneration,
    updates: existingEnv
      ? [{ envelope, expectedEnvelopeUpdatedAt: existingEnv.updatedAt }]
      : [],
    creates: existingEnv ? [] : [envelope],
  })

  return {
    rpgProfile: nextProfile,
    vaultMeta: updatedMeta,
    envelopeUpdatedAt: envelope.updatedAt,
  }
}

/**
 * Safely transition a verified RewardUnlock ticket `'available' -> 'redeemed'` with CAS retry
 * and idempotent double-click handling. Never reverses `'redeemed' -> 'available'`.
 */
export async function redeemRewardUnlockRecord(
  params: RedeemRewardUnlockParams
): Promise<RedeemRewardUnlockResult> {
  const { vaultKey, expectedGeneration } = assertRpgProfileSessionAndGeneration(params)

  for (let attempt = 0; attempt <= MAX_RPG_PROFILE_CAS_RETRIES; attempt += 1) {
    const meta = await params.repository.getVaultMetadata()
    if (!meta || meta.activeGeneration !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
        'GENERATION_MISMATCH'
      )
    }

    const nowIso = params.nowIso ?? new Date().toISOString()
    const [inspection, completedQuests] = await Promise.all([
      inspectRpgConsistency({ vaultKey, repository: params.repository, nowIso }),
      listAllQuestEntitiesForRpg({ vaultKey, repository: params.repository }).then((list) =>
        list.filter((q) => q.status === 'completed')
      ),
    ])

    assertWritableInspectionStatus(
      inspection,
      attempt === 0 ? params.expectedEnvelopeUpdatedAt : undefined
    )

    const currentProfile = inspection.storedProfile ?? inspection.rebuiltProfile
    const targetTicket = currentProfile.rewardUnlocks.find(
      (r) => r.ticketId === params.ticketId
    )
    if (!targetTicket) {
      throw new XpEngineError(
        'REWARD_TICKET_NOT_FOUND',
        `Không tìm thấy phần thưởng "${params.ticketId}" trong hồ sơ RPG.`
      )
    }

    if (targetTicket.status === 'redeemed') {
      return {
        rpgProfile: currentProfile,
        rewardUnlock: targetTicket,
        vaultMeta: meta,
        envelopeUpdatedAt: inspection.storedProfileEnvelopeUpdatedAt ?? currentProfile.updatedAt,
        alreadyRedeemed: true,
      }
    }

    const redeemedTicket = redeemRewardUnlock({
      rewardUnlock: targetTicket,
      nowIso,
      selfConfirmedNote: params.selfConfirmedNote,
    })

    const nextRewardUnlocks = currentProfile.rewardUnlocks.map((r) =>
      r.ticketId === params.ticketId ? redeemedTicket : r
    )

    const existingEnv = inspection.storedProfileEnvelopeUpdatedAt
      ? await params.repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
      : null

    const nextUpdatedAt =
      Date.parse(nowIso) > Date.parse(currentProfile.updatedAt)
        ? nowIso
        : nextMonotonicIsoTimestamp(currentProfile.updatedAt)

    const nextProfile: PersistedRPGProfile = buildPersistedRpgProfile({
      entries: inspection.entries,
      completedQuests,
      previousProfile: {
        ...currentProfile,
        rewardUnlocks: nextRewardUnlocks,
      },
      nowIso: nextUpdatedAt,
    })
    validateStoredRpgProfilePayload(RPG_PROFILE_RECORD_ID, nextProfile)

    const recordMeta: RecordMetadata = existingEnv
      ? {
          id: RPG_PROFILE_RECORD_ID,
          module: RPG_PROFILE_MODULE,
          schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
          generation: expectedGeneration,
          createdAt: existingEnv.createdAt,
          updatedAt: nextMonotonicIsoTimestamp(existingEnv.updatedAt),
        }
      : {
          id: RPG_PROFILE_RECORD_ID,
          module: RPG_PROFILE_MODULE,
          schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
          generation: expectedGeneration,
          createdAt: nextUpdatedAt,
          updatedAt: nextUpdatedAt,
        }

    const envelope = await encryptRecord(vaultKey, recordMeta, nextProfile)
    assertRpgProfileSessionAndGeneration(params)

    try {
      const updatedMeta = await params.repository.commitEncryptedMutationBatch({
        expectedGeneration,
        updates: existingEnv
          ? [{ envelope, expectedEnvelopeUpdatedAt: existingEnv.updatedAt }]
          : [],
        creates: existingEnv ? [] : [envelope],
      })

      return {
        rpgProfile: nextProfile,
        rewardUnlock: redeemedTicket,
        vaultMeta: updatedMeta,
        envelopeUpdatedAt: envelope.updatedAt,
        alreadyRedeemed: false,
      }
    } catch (err) {
      if (
        err instanceof MutationConflictError &&
        (err.code === 'ENVELOPE_CONFLICT' || err.code === 'ALREADY_EXISTS')
      ) {
        if (params.expectedEnvelopeUpdatedAt !== undefined && attempt === 0) {
          // Allow idempotent replay detection on concurrent double-redeem for same ticket
          const latestWrap = await getRpgProfileWithEnvelopeMeta({
            vaultKey,
            repository: params.repository,
          }).catch(() => null)
          const latestTicket = latestWrap?.profile.rewardUnlocks.find(
            (r) => r.ticketId === params.ticketId
          )
          if (latestWrap && latestTicket?.status === 'redeemed') {
            const latestMeta = await params.repository.getVaultMetadata()
            return {
              rpgProfile: latestWrap.profile,
              rewardUnlock: latestTicket,
              vaultMeta: latestMeta ?? meta,
              envelopeUpdatedAt: latestWrap.envelopeUpdatedAt,
              alreadyRedeemed: true,
            }
          }
          throw err
        }
        if (attempt < MAX_RPG_PROFILE_CAS_RETRIES) {
          continue
        }
      }
      throw err
    }
  }

  throw new MutationConflictError(
    'Không thể xác nhận phần thưởng do xung đột cập nhật đồng thời liên tiếp.',
    'ENVELOPE_CONFLICT'
  )
}

export async function updateRewardUnlockTitleRecord(
  params: UpdateRewardTitleParams
): Promise<{
  rpgProfile: PersistedRPGProfile
  rewardUnlock: RewardUnlock
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  const { vaultKey, expectedGeneration } = assertRpgProfileSessionAndGeneration(params)
  const meta = await params.repository.getVaultMetadata()
  if (!meta || meta.activeGeneration !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
      'GENERATION_MISMATCH'
    )
  }

  const nowIso = params.nowIso ?? new Date().toISOString()
  const [inspection, completedQuests] = await Promise.all([
    inspectRpgConsistency({ vaultKey, repository: params.repository, nowIso }),
    listAllQuestEntitiesForRpg({ vaultKey, repository: params.repository }).then((list) =>
      list.filter((q) => q.status === 'completed')
    ),
  ])
  assertWritableInspectionStatus(inspection, params.expectedEnvelopeUpdatedAt)

  const currentProfile = inspection.storedProfile ?? inspection.rebuiltProfile
  const targetTicket = currentProfile.rewardUnlocks.find((r) => r.ticketId === params.ticketId)
  if (!targetTicket) {
    throw new XpEngineError(
      'REWARD_TICKET_NOT_FOUND',
      `Không tìm thấy phần thưởng "${params.ticketId}" trong hồ sơ RPG.`
    )
  }

  const renamedTicket = updateRewardUnlockTitle({
    rewardUnlock: targetTicket,
    title: params.title,
  })
  const existingEnv = inspection.storedProfileEnvelopeUpdatedAt
    ? await params.repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
    : null
  const nextUpdatedAt =
    Date.parse(nowIso) > Date.parse(currentProfile.updatedAt)
      ? nowIso
      : nextMonotonicIsoTimestamp(currentProfile.updatedAt)

  const nextProfile: PersistedRPGProfile = buildPersistedRpgProfile({
    entries: inspection.entries,
    completedQuests,
    previousProfile: {
      ...currentProfile,
      rewardUnlocks: currentProfile.rewardUnlocks.map((r) =>
        r.ticketId === params.ticketId ? renamedTicket : r
      ),
    },
    nowIso: nextUpdatedAt,
  })
  validateStoredRpgProfilePayload(RPG_PROFILE_RECORD_ID, nextProfile)

  const recordMeta: RecordMetadata = existingEnv
    ? {
        id: RPG_PROFILE_RECORD_ID,
        module: RPG_PROFILE_MODULE,
        schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
        generation: expectedGeneration,
        createdAt: existingEnv.createdAt,
        updatedAt: nextMonotonicIsoTimestamp(existingEnv.updatedAt),
      }
    : {
        id: RPG_PROFILE_RECORD_ID,
        module: RPG_PROFILE_MODULE,
        schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
        generation: expectedGeneration,
        createdAt: nextUpdatedAt,
        updatedAt: nextUpdatedAt,
      }

  const envelope = await encryptRecord(vaultKey, recordMeta, nextProfile)
  assertRpgProfileSessionAndGeneration(params)

  const updatedMeta = await params.repository.commitEncryptedMutationBatch({
    expectedGeneration,
    updates: existingEnv
      ? [{ envelope, expectedEnvelopeUpdatedAt: existingEnv.updatedAt }]
      : [],
    creates: existingEnv ? [] : [envelope],
  })

  return {
    rpgProfile: nextProfile,
    rewardUnlock: renamedTicket,
    vaultMeta: updatedMeta,
    envelopeUpdatedAt: envelope.updatedAt,
  }
}

/**
 * Single read-only Vault projection loader for RPG UI.
 * Reads ONLY permitted modules (`xp_ledger`, `quests`, `rpg_profile`, and optional `profile` fallback);
 * NEVER mutates IndexedDB and NEVER reads Finance or Journal.
 */
export async function loadRpgProjection(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  todayDateKey?: string
  nowIso?: string
}): Promise<RPGStateProjection> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const nowIso = params.nowIso ?? new Date().toISOString()
  const todayDateKey = params.todayDateKey ?? getLocalDateKey(new Date(Date.parse(nowIso)))

  const [inspection, completedQuests, personalProfile] = await Promise.all([
    inspectRpgConsistency({
      vaultKey: params.vaultKey,
      repository: params.repository,
      nowIso,
    }),
    listAllQuestEntitiesForRpg({
      vaultKey: params.vaultKey,
      repository: params.repository,
    })
      .then((list) => list.filter((q) => q.status === 'completed'))
      .catch(() => []),
    loadPersonalProfile(params.repository, params.vaultKey).catch(() => null),
  ])

  const requiresExplicitConfirmation =
    inspection.status === 'PROFILE_INVALID' ||
    inspection.status === 'ORPHAN_COMPLETED_QUEST' ||
    inspection.status === 'INVALID_LEDGER_DATA'

  const canAutoRebuild =
    inspection.status === 'PROFILE_MISSING' ||
    inspection.status === 'PROFILE_STALE_OR_MISMATCHED'

  const authoritativeProfile =
    inspection.status === 'INVALID_LEDGER_DATA' && inspection.storedProfile
      ? inspection.storedProfile
      : inspection.rebuiltProfile

  return buildRpgProjection({
    authoritativeProfile,
    storedProfile: inspection.storedProfile,
    completedQuests,
    ledgerEntries: inspection.entries,
    todayDateKey,
    nowIso,
    consistency: {
      status: inspection.status,
      reason: inspection.reason,
      canAutoRebuild,
      requiresExplicitConfirmation,
      orphanCompletedQuestIds: inspection.orphanCompletedQuestIds,
    },
    personalDisplayName: personalProfile?.displayName ?? null,
    personalAvatarDataUrl: personalProfile?.avatarDataUrl ?? null,
  })
}

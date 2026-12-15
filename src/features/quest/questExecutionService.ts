import {
  buildRpgProfileFromLedger,
  completeQuest,
  computeNormalizedTitleHash,
  DEFAULT_CHARACTER_ID,
  deriveXpEntryIdFromQuestId,
  evaluateCompletionXpAward,
  evaluateEligibleAchievements,
  evaluateEligibleRewardUnlocks,
  QuestLifecycleError,
  sha256HexSync,
  startQuest,
  validateStoredQuestEntityPayload,
  validateStoredQuestsModuleRecord,
  validateStoredRpgProfilePayload,
  validateStoredXpEntryPayload,
  type Achievement,
  type AchievementId,
  type PersistedRPGProfile,
  type Quest,
  type QuestEffortFeedback,
  type RewardUnlock,
  type XPEntry,
} from '../../domain/quest'
import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import {
  encryptRecord,
  type EncryptedRecordEnvelope,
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
import { QUEST_ENTITY_SCHEMA_VERSION } from './questApprovalService'
import { QUEST_PROPOSAL_MODULE } from './questProposalService'

export const RPG_PROFILE_MODULE = 'rpg_profile' as const
export const XP_LEDGER_MODULE = 'xp_ledger' as const
export const RPG_PROFILE_SCHEMA_VERSION = 1
export const XP_LEDGER_SCHEMA_VERSION = 1
const MAX_SHARED_PROFILE_CAS_RETRIES = 2

export type QuestExecutionConflictCode =
  | 'RPG_LEDGER_PROFILE_MISMATCH'
  | 'MISSING_XP_ENTRY'
  | 'SESSION_INVALIDATED'
  | 'QUEST_STATE_CONFLICT'

export class QuestExecutionConflictError extends Error {
  readonly code: QuestExecutionConflictCode

  constructor(code: QuestExecutionConflictCode, message: string) {
    super(message)
    this.name = 'QuestExecutionConflictError'
    this.code = code
  }
}

export type RpgConsistencyStatus =
  | 'EMPTY_CONSISTENT'
  | 'CONSISTENT'
  | 'PROFILE_MISSING'
  | 'PROFILE_INVALID'
  | 'PROFILE_STALE_OR_MISMATCHED'
  | 'ORPHAN_COMPLETED_QUEST'
  | 'INVALID_LEDGER_DATA'

export interface RpgConsistencyInspection {
  status: RpgConsistencyStatus
  storedProfile: PersistedRPGProfile | null
  storedProfileEnvelopeUpdatedAt: string | null
  rebuiltProfile: PersistedRPGProfile
  entries: XPEntry[]
  orphanCompletedQuestIds: string[]
  reason: string
}

export interface StartQuestParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  questId: string
  expectedGeneration: number
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  actor?: 'user'
  nowIso?: string
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}

export interface StartQuestResult {
  quest: Quest
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
  alreadyStarted?: boolean
}

export interface CompleteQuestParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  questId: string
  verifiedCriterionIds: readonly string[]
  expectedGeneration: number
  expectedUpdatedAt?: string
  expectedEnvelopeUpdatedAt?: string
  actualMinutes?: number
  effortFeedback?: QuestEffortFeedback
  actor?: 'user'
  dateKey?: string
  nowIso?: string
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}

export interface CompleteQuestResult {
  quest: Quest
  xpEntry: XPEntry
  rpgProfile: PersistedRPGProfile
  vaultMeta: VaultMetadata
  questEnvelopeUpdatedAt: string
  xpEntryEnvelopeUpdatedAt: string
  rpgProfileEnvelopeUpdatedAt: string
  alreadyCompleted: boolean
  profileRebuilt: boolean
}

function assertMandatoryExecutionGeneration(params: {
  expectedGeneration: number
}): number {
  const gen = assertProvidedExpectedGeneration(params)
  if (gen === undefined) {
    throw new Error('expectedGeneration là bắt buộc cho mọi thao tác thực thi Quest.')
  }
  return gen
}

function assertUserOnlyExecutionActor(actor: unknown, actionLabel: string): void {
  if (actor !== undefined && actor !== 'user') {
    throw new QuestLifecycleError(
      'AUTO_EXECUTION_FORBIDDEN',
      `Không cho phép AI hoặc hệ thống tự động ${actionLabel} Quest.`
    )
  }
}

function assertExecutionSessionActive(params: {
  vaultKey: CryptoKey | null | undefined
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}): CryptoKey {
  if (params.abortSignal?.aborted) {
    throw new QuestExecutionConflictError(
      'SESSION_INVALIDATED',
      'Thao tác thực thi Quest đã bị hủy do phiên làm việc thay đổi.'
    )
  }
  if (
    params.assertSessionActiveBeforeCommit &&
    !params.assertSessionActiveBeforeCommit()
  ) {
    throw new QuestExecutionConflictError(
      'SESSION_INVALIDATED',
      'Vault đã bị khóa hoặc chuyển thế hệ trong khi chuẩn bị lưu tiến độ Quest.'
    )
  }
  try {
    assertValidUnlockedVaultKey(params.vaultKey)
  } catch {
    throw new QuestExecutionConflictError(
      'SESSION_INVALIDATED',
      'Khóa Vault không còn mở khi xác nhận lưu tiến độ Quest.'
    )
  }
  return params.vaultKey
}

function sortEntriesDeterministically(entries: readonly XPEntry[]): XPEntry[] {
  return [...entries].sort((a, b) => {
    const timeDiff = a.createdAt.localeCompare(b.createdAt)
    if (timeDiff !== 0) return timeDiff
    return a.entryId.localeCompare(b.entryId)
  })
}

/**
 * Rolling incremental SHA-256 chain over ordered XP ledger entries.
 * Each step hashes < 250 bytes, keeping total compute O(n) and safely below the
 * 16 KB synchronous hash cap even with thousands of entries.
 */
export function computeLedgerDigest(entries: readonly XPEntry[]): string {
  const sorted = sortEntriesDeterministically(entries)
  let rolling = sha256HexSync('mylife:xp_ledger:v1:init')
  for (const e of sorted) {
    rolling = sha256HexSync(
      `${rolling}|${e.entryId}|${e.questId}|${e.category}|${e.entryType}|${e.deltaXp}|${e.criteriaHash}|${e.dateKey}`
    )
  }
  return rolling
}

export function buildPersistedRpgProfile(params: {
  entries: readonly XPEntry[]
  completedQuests: readonly Quest[]
  previousProfile?: PersistedRPGProfile | null
  nowIso: string
  referenceDateKey?: string
}): PersistedRPGProfile {
  const sortedEntries = sortEntriesDeterministically(params.entries)
  const baseProfile = buildRpgProfileFromLedger({
    entries: sortedEntries,
    nowIso: params.nowIso,
  })
  const ledgerDigest = computeLedgerDigest(sortedEntries)

  const latestDateKey =
    params.referenceDateKey ??
    sortedEntries[sortedEntries.length - 1]?.dateKey ??
    params.nowIso.slice(0, 10)

  // Always compute earned achievements strictly from verified (completedQuests, sortedEntries).
  // Preserve original unlockedAt/verifiedMetrics ONLY for achievements genuinely verified from Ledger.
  const prevAchById = new Map<AchievementId, Achievement>(
    (params.previousProfile?.achievements ?? []).map((a) => [a.achievementId, a])
  )
  const verifiedFreshAchievements = evaluateEligibleAchievements({
    completedQuests: params.completedQuests,
    ledgerEntries: sortedEntries,
    alreadyUnlockedIds: new Set<AchievementId>(),
    referenceDateKey: latestDateKey,
    nowIso: params.nowIso,
  })
  const mergedAchievements: Achievement[] = verifiedFreshAchievements.map((fresh) => {
    const existing = prevAchById.get(fresh.achievementId)
    return existing
      ? {
          ...fresh,
          unlockedAt: existing.unlockedAt,
        }
      : fresh
  })

  // Always compute earned reward unlocks strictly from verified overallLevel + verified achievements.
  // Preserve valid redeemed/available state & unlockedAt, never keeping unverified bogus tickets.
  const prevRewardByRef = new Map<string, RewardUnlock>(
    (params.previousProfile?.rewardUnlocks ?? []).map((r) => [
      `${r.triggerType}:${r.triggerRef}`,
      r,
    ])
  )
  const verifiedFreshRewards = evaluateEligibleRewardUnlocks({
    previousOverallLevel: 1,
    newOverallLevel: baseProfile.overallLevel,
    newlyUnlockedAchievements: mergedAchievements,
    existingRewardTriggerRefs: new Set<string>(),
    nowIso: params.nowIso,
  })
  const mergedRewards: RewardUnlock[] = verifiedFreshRewards.map((fresh) => {
    const existing = prevRewardByRef.get(`${fresh.triggerType}:${fresh.triggerRef}`)
    return existing
      ? {
          ...fresh,
          title: existing.title,
          unlockedAt: existing.unlockedAt,
          status: existing.status,
          ...(existing.redeemedAt ? { redeemedAt: existing.redeemedAt } : {}),
          ...(existing.selfConfirmedNote
            ? { selfConfirmedNote: existing.selfConfirmedNote }
            : {}),
        }
      : fresh
  })

  const characterCreatedAt =
    params.previousProfile?.createdAt ??
    sortedEntries[0]?.createdAt ??
    params.nowIso

  const persisted: PersistedRPGProfile = {
    ...baseProfile,
    id: RPG_PROFILE_RECORD_ID,
    characterId: params.previousProfile?.characterId ?? DEFAULT_CHARACTER_ID,
    createdAt: characterCreatedAt,
    ...(params.previousProfile?.displayName !== undefined
      ? { displayName: params.previousProfile.displayName }
      : {}),
    ...(params.previousProfile?.avatarConfig
      ? { avatarConfig: params.previousProfile.avatarConfig }
      : {}),
    ...(params.previousProfile?.equippedCosmetics
      ? { equippedCosmetics: params.previousProfile.equippedCosmetics }
      : {}),
    achievements: mergedAchievements,
    rewardUnlocks: mergedRewards,
    ledgerEntryCount: sortedEntries.length,
    ...(sortedEntries.length > 0
      ? { lastLedgerEntryId: sortedEntries[sortedEntries.length - 1].entryId }
      : {}),
    ledgerDigest,
  }

  validateStoredRpgProfilePayload(RPG_PROFILE_RECORD_ID, persisted)
  return persisted
}

export async function listXpLedgerWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<{
  entries: XPEntry[]
  envelopeUpdatedAtById: Record<string, string>
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<unknown>(
    params.vaultKey,
    XP_LEDGER_MODULE
  )
  const entries: XPEntry[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}

  for (const item of records) {
    validateStoredXpEntryPayload(item.metadata.id, item.data)
    entries.push(item.data)
    envelopeUpdatedAtById[item.data.entryId] = item.metadata.updatedAt
  }

  return {
    entries: sortEntriesDeterministically(entries),
    envelopeUpdatedAtById,
  }
}

export async function getRpgProfileWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<{
  profile: PersistedRPGProfile
  envelopeUpdatedAt: string
} | null> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<unknown>(
    params.vaultKey,
    RPG_PROFILE_RECORD_ID
  )
  if (!record) return null
  if (record.metadata.module !== RPG_PROFILE_MODULE) {
    throw new QuestExecutionConflictError(
      'RPG_LEDGER_PROFILE_MISMATCH',
      `Bản ghi "${RPG_PROFILE_RECORD_ID}" không thuộc module rpg_profile.`
    )
  }
  validateStoredRpgProfilePayload(RPG_PROFILE_RECORD_ID, record.data)
  return {
    profile: record.data,
    envelopeUpdatedAt: record.metadata.updatedAt,
  }
}

async function listAllQuestEntitiesInternal(params: {
  vaultKey: CryptoKey
  repository: VaultRepository
}): Promise<Quest[]> {
  const records = await params.repository.listDecryptedRecords<unknown>(
    params.vaultKey,
    QUEST_PROPOSAL_MODULE
  )
  const quests: Quest[] = []
  for (const item of records) {
    validateStoredQuestsModuleRecord(item.metadata.id, item.data)
    if (!item.data || typeof item.data !== 'object' || !('id' in item.data)) {
      continue
    }
    quests.push(item.data as Quest)
  }
  return quests
}

export async function listAllQuestEntitiesForRpg(params: {
  vaultKey: CryptoKey
  repository: VaultRepository
}): Promise<Quest[]> {
  return listAllQuestEntitiesInternal(params)
}

function isStoredProfileConsistentWithRebuilt(
  stored: PersistedRPGProfile,
  rebuilt: PersistedRPGProfile
): boolean {
  if (
    stored.totalXp !== rebuilt.totalXp ||
    stored.overallLevel !== rebuilt.overallLevel ||
    stored.currentLevelXp !== rebuilt.currentLevelXp ||
    stored.nextLevelXpRequired !== rebuilt.nextLevelXpRequired ||
    stored.completedQuestCount !== rebuilt.completedQuestCount ||
    stored.ledgerEntryCount !== rebuilt.ledgerEntryCount ||
    stored.lastLedgerEntryId !== rebuilt.lastLedgerEntryId ||
    stored.ledgerDigest !== rebuilt.ledgerDigest
  ) {
    return false
  }
  for (const cat of ['study', 'tft', 'life'] as const) {
    const a = stored.skills[cat]
    const b = rebuilt.skills[cat]
    if (
      a.totalXp !== b.totalXp ||
      a.level !== b.level ||
      a.questsCompleted !== b.questsCompleted
    ) {
      return false
    }
  }
  const storedAchIds = new Set(stored.achievements.map((a) => a.achievementId))
  const rebuiltAchIds = new Set(rebuilt.achievements.map((a) => a.achievementId))
  if (
    stored.achievements.length !== rebuilt.achievements.length ||
    storedAchIds.size !== rebuiltAchIds.size ||
    [...rebuiltAchIds].some((id) => !storedAchIds.has(id))
  ) {
    return false
  }
  const storedRewardIds = new Set(stored.rewardUnlocks.map((r) => r.ticketId))
  const rebuiltRewardIds = new Set(rebuilt.rewardUnlocks.map((r) => r.ticketId))
  if (
    stored.rewardUnlocks.length !== rebuilt.rewardUnlocks.length ||
    storedRewardIds.size !== rebuiltRewardIds.size ||
    [...rebuiltRewardIds].some((id) => !storedRewardIds.has(id))
  ) {
    return false
  }
  return true
}

function buildEmptyPlaceholderProfile(nowIso: string): PersistedRPGProfile {
  return buildPersistedRpgProfile({
    entries: [],
    completedQuests: [],
    previousProfile: null,
    nowIso,
  })
}

function verifyLedgerAgainstQuests(
  entries: readonly XPEntry[],
  allQuests: readonly Quest[]
): string | null {
  const questById = new Map<string, Quest>(allQuests.map((q) => [q.id, q]))
  const seenCompletionQuestIds = new Set<string>()
  for (const entry of entries) {
    if (entry.entryType !== 'quest_completion') continue
    if (seenCompletionQuestIds.has(entry.questId)) {
      return `Phát hiện nhiều hơn một XP Ledger entry cho cùng Quest "${entry.questId}".`
    }
    seenCompletionQuestIds.add(entry.questId)

    const linkedQuest = questById.get(entry.questId)
    if (!linkedQuest || linkedQuest.status !== 'completed') {
      return `XP Ledger "${entry.entryId}" trỏ tới Quest "${entry.questId}" chưa hoàn thành hoặc không tồn tại.`
    }
    if (deriveXpEntryIdFromQuestId(linkedQuest.id) !== entry.entryId) {
      return `ID bản ghi XP Ledger "${entry.entryId}" không khớp định danh tất định của Quest.`
    }
    if (
      linkedQuest.criteriaHash !== entry.criteriaHash ||
      linkedQuest.category !== entry.category
    ) {
      return `XP Ledger "${entry.entryId}" không khớp criteriaHash hoặc category với Quest đã hoàn thành.`
    }
  }
  return null
}

/**
 * Pure read-only inspection verifying whether stored RPG Profile matches the XP Ledger
 * source of truth and whether every completed Quest has a corresponding XP entry.
 */
export async function inspectRpgConsistency(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  nowIso?: string
}): Promise<RpgConsistencyInspection> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const nowIso = params.nowIso ?? new Date().toISOString()

  let entries: XPEntry[]
  try {
    const ledgerRes = await listXpLedgerWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    })
    entries = ledgerRes.entries
  } catch (err) {
    return {
      status: 'INVALID_LEDGER_DATA',
      storedProfile: null,
      storedProfileEnvelopeUpdatedAt: null,
      rebuiltProfile: buildEmptyPlaceholderProfile(nowIso),
      entries: [],
      orphanCompletedQuestIds: [],
      reason:
        err instanceof Error
          ? `Dữ liệu XP Ledger không hợp lệ: ${err.message}`
          : 'Dữ liệu XP Ledger không hợp lệ.',
    }
  }

  const allQuests = await listAllQuestEntitiesInternal({
    vaultKey: params.vaultKey,
    repository: params.repository,
  })
  const completedQuests = allQuests.filter((q) => q.status === 'completed')

  const ledgerIntegrityError = verifyLedgerAgainstQuests(entries, allQuests)
  if (ledgerIntegrityError) {
    const safeStored = await getRpgProfileWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    }).catch(() => null)
    return {
      status: 'INVALID_LEDGER_DATA',
      storedProfile: safeStored?.profile ?? null,
      storedProfileEnvelopeUpdatedAt: safeStored?.envelopeUpdatedAt ?? null,
      rebuiltProfile: safeStored?.profile ?? buildEmptyPlaceholderProfile(nowIso),
      entries,
      orphanCompletedQuestIds: [],
      reason: `${ledgerIntegrityError} Giữ nguyên Profile và Ledger hiện có để phục hồi thủ công.`,
    }
  }

  let existingRawProfile: EncryptedRecordEnvelope | null = null
  let rawEnvelopeError: string | null = null
  try {
    existingRawProfile = await params.repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
    if (
      existingRawProfile !== null &&
      (!Number.isFinite(Date.parse(existingRawProfile.updatedAt)) ||
        !Number.isFinite(Date.parse(existingRawProfile.createdAt)))
    ) {
      rawEnvelopeError = 'Vỏ bản ghi RPG Profile chứa mốc thời gian không hợp lệ.'
    }
  } catch (err) {
    rawEnvelopeError =
      err instanceof Error ? err.message : 'Vỏ bản ghi RPG Profile bị hỏng hoặc không hợp lệ.'
  }

  let storedProfileWrap: {
    profile: PersistedRPGProfile
    envelopeUpdatedAt: string
  } | null = null
  let profileValidationError: string | null = rawEnvelopeError

  if (!rawEnvelopeError && existingRawProfile !== null) {
    try {
      storedProfileWrap = await getRpgProfileWithEnvelopeMeta({
        vaultKey: params.vaultKey,
        repository: params.repository,
      })
    } catch (err) {
      profileValidationError =
        err instanceof Error ? err.message : 'Nội dung RPG Profile bị hỏng hoặc sai cấu trúc.'
    }
  }

  const awardedQuestIds = new Set(
    entries.filter((e) => e.entryType === 'quest_completion').map((e) => e.questId)
  )
  const orphanCompletedQuestIds = completedQuests
    .filter((q) => !awardedQuestIds.has(q.id))
    .map((q) => q.id)

  const rebuiltProfile = buildPersistedRpgProfile({
    entries,
    completedQuests,
    previousProfile: storedProfileWrap?.profile ?? null,
    nowIso,
  })

  // Refuse auto-rebuild if stored profile contains an unverified already-redeemed reward ticket
  if (storedProfileWrap) {
    const verifiedRewardIds = new Set(rebuiltProfile.rewardUnlocks.map((r) => r.ticketId))
    const unverifiedRedeemed = storedProfileWrap.profile.rewardUnlocks.some(
      (r) => r.status === 'redeemed' && !verifiedRewardIds.has(r.ticketId)
    )
    if (unverifiedRedeemed) {
      return {
        status: 'INVALID_LEDGER_DATA',
        storedProfile: storedProfileWrap.profile,
        storedProfileEnvelopeUpdatedAt: storedProfileWrap.envelopeUpdatedAt,
        rebuiltProfile: storedProfileWrap.profile,
        entries,
        orphanCompletedQuestIds,
        reason:
          'RPG Profile chứa phần thưởng đã đánh dấu sử dụng nhưng không có bằng chứng trong XP Ledger. Yêu cầu phục hồi thủ công, không tự ghi đè.',
      }
    }
  }

  if (orphanCompletedQuestIds.length > 0) {
    return {
      status: 'ORPHAN_COMPLETED_QUEST',
      storedProfile: storedProfileWrap?.profile ?? null,
      storedProfileEnvelopeUpdatedAt: storedProfileWrap?.envelopeUpdatedAt ?? null,
      rebuiltProfile,
      entries,
      orphanCompletedQuestIds,
      reason: `Phát hiện ${orphanCompletedQuestIds.length} Quest hoàn thành chưa có bản ghi tương ứng trong XP Ledger. Cần phục hồi có kiểm soát, không tự ghi đè Profile.`,
    }
  }

  // Corrupt or unreadable existing Profile envelope MUST NOT become PROFILE_MISSING or EMPTY_CONSISTENT
  if (profileValidationError !== null || (existingRawProfile !== null && !storedProfileWrap)) {
    return {
      status: 'PROFILE_INVALID',
      storedProfile: null,
      storedProfileEnvelopeUpdatedAt: rawEnvelopeError ? null : (existingRawProfile?.updatedAt ?? null),
      rebuiltProfile,
      entries,
      orphanCompletedQuestIds: [],
      reason: `Bản ghi RPG Profile hiện có không hợp lệ hoặc bị hỏng (${profileValidationError ?? 'không giải mã/xác thực được'}). Không tự động ghi đè để bảo vệ trạng thái phần thưởng; cần phục hồi có xác nhận từ XP Ledger.`,
    }
  }

  if (entries.length === 0 && !storedProfileWrap) {
    return {
      status: 'EMPTY_CONSISTENT',
      storedProfile: null,
      storedProfileEnvelopeUpdatedAt: null,
      rebuiltProfile,
      entries,
      orphanCompletedQuestIds: [],
      reason: 'Vault chưa phát sinh bản ghi XP Ledger hoặc RPG Profile.',
    }
  }

  if (!storedProfileWrap) {
    return {
      status: 'PROFILE_MISSING',
      storedProfile: null,
      storedProfileEnvelopeUpdatedAt: null,
      rebuiltProfile,
      entries,
      orphanCompletedQuestIds: [],
      reason: 'Đã có XP Ledger hợp lệ nhưng thiếu bản ghi RPG Profile; có thể tái tạo an toàn từ Ledger.',
    }
  }

  if (!isStoredProfileConsistentWithRebuilt(storedProfileWrap.profile, rebuiltProfile)) {
    return {
      status: 'PROFILE_STALE_OR_MISMATCHED',
      storedProfile: storedProfileWrap.profile,
      storedProfileEnvelopeUpdatedAt: storedProfileWrap.envelopeUpdatedAt,
      rebuiltProfile,
      entries,
      orphanCompletedQuestIds: [],
      reason: 'RPG Profile không khớp với dữ liệu XP Ledger đã xác minh; cần rebuild từ Ledger.',
    }
  }

  return {
    status: 'CONSISTENT',
    storedProfile: storedProfileWrap.profile,
    storedProfileEnvelopeUpdatedAt: storedProfileWrap.envelopeUpdatedAt,
    rebuiltProfile,
    entries,
    orphanCompletedQuestIds: [],
    reason: 'RPG Profile khớp hoàn toàn với XP Ledger.',
  }
}

/**
 * Rebuild RPG Profile solely from verified XP Ledger source of truth without modifying Ledger entries.
 * Blocks automatically when ORPHAN_COMPLETED_QUEST or INVALID_LEDGER_DATA is detected.
 */
export async function rebuildRpgProfileFromLedger(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
  allowOverwriteInvalidProfile?: boolean
  nowIso?: string
  abortSignal?: AbortSignal
  assertSessionActiveBeforeCommit?: () => boolean
}): Promise<{
  profile: PersistedRPGProfile
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertMandatoryExecutionGeneration(params)
  const meta = await params.repository.getVaultMetadata()
  if (!meta || meta.activeGeneration !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
      'GENERATION_MISMATCH'
    )
  }

  const nowIso = params.nowIso ?? new Date().toISOString()
  const inspection = await inspectRpgConsistency({
    vaultKey: params.vaultKey,
    repository: params.repository,
    nowIso,
  })

  if (inspection.status === 'ORPHAN_COMPLETED_QUEST') {
    throw new QuestExecutionConflictError(
      'MISSING_XP_ENTRY',
      inspection.reason
    )
  }
  if (inspection.status === 'INVALID_LEDGER_DATA') {
    throw new QuestExecutionConflictError(
      'RPG_LEDGER_PROFILE_MISMATCH',
      inspection.reason
    )
  }
  if (inspection.status === 'PROFILE_INVALID') {
    if (!params.allowOverwriteInvalidProfile || !inspection.storedProfileEnvelopeUpdatedAt) {
      throw new QuestExecutionConflictError(
        'RPG_LEDGER_PROFILE_MISMATCH',
        inspection.reason
      )
    }
  }

  const existingEnv = await params.repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
  const profileToPersist = inspection.rebuiltProfile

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
        createdAt: nowIso,
        updatedAt: nowIso,
      }

  const envelope = await encryptRecord(params.vaultKey, recordMeta, profileToPersist)
  assertExecutionSessionActive(params)

  const updatedMeta = await params.repository.commitEncryptedMutationBatch({
    expectedGeneration,
    updates: existingEnv
      ? [{ envelope, expectedEnvelopeUpdatedAt: existingEnv.updatedAt }]
      : [],
    creates: existingEnv ? [] : [envelope],
  })

  return {
    profile: profileToPersist,
    vaultMeta: updatedMeta,
    envelopeUpdatedAt: envelope.updatedAt,
  }
}

/**
 * User-only Start Quest (`accepted` -> `in_progress`). Uses CAS, Generation Guard,
 * post-WebCrypto session check, and atomic commit without touching TaskItem.
 */
export async function startQuestRecord(
  params: StartQuestParams
): Promise<StartQuestResult> {
  assertUserOnlyExecutionActor(params.actor, 'bắt đầu')
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertMandatoryExecutionGeneration(params)

  const meta = await params.repository.getVaultMetadata()
  if (!meta || meta.activeGeneration !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
      'GENERATION_MISMATCH'
    )
  }

  const record = await params.repository.getDecryptedRecordById<unknown>(
    params.vaultKey,
    params.questId
  )
  if (!record || record.metadata.module !== QUEST_PROPOSAL_MODULE) {
    throw new QuestLifecycleError(
      'QUEST_NOT_FOUND',
      `Không tìm thấy Quest "${params.questId}" để bắt đầu.`
    )
  }
  if (
    !record.data ||
    typeof record.data !== 'object' ||
    !('id' in record.data) ||
    !('sourceProposalId' in record.data)
  ) {
    throw new QuestLifecycleError(
      'QUEST_NOT_ACCEPTED',
      'Chỉ Quest đã được người dùng chấp nhận mới có thể bắt đầu.'
    )
  }
  validateStoredQuestEntityPayload(record.data)
  const currentQuest = record.data

  if (record.metadata.generation !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
      'GENERATION_MISMATCH'
    )
  }

  if (
    currentQuest.status === 'in_progress' &&
    params.expectedUpdatedAt !== undefined &&
    currentQuest.acceptedAt === params.expectedUpdatedAt
  ) {
    return {
      quest: currentQuest,
      vaultMeta: meta,
      envelopeUpdatedAt: record.metadata.updatedAt,
      alreadyStarted: true,
    }
  }

  const expectedEnvelopeUpdatedAt =
    params.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt
  if (
    (params.expectedUpdatedAt !== undefined &&
      currentQuest.updatedAt !== params.expectedUpdatedAt) ||
    record.metadata.updatedAt !== expectedEnvelopeUpdatedAt
  ) {
    throw new MutationConflictError(
      'Quest này đã được cập nhật ở nơi khác. Hãy tải lại trạng thái mới nhất.',
      'ENVELOPE_CONFLICT'
    )
  }

  const nowIso =
    params.nowIso && Date.parse(params.nowIso) > Date.parse(currentQuest.updatedAt)
      ? params.nowIso
      : nextMonotonicIsoTimestamp(currentQuest.updatedAt)

  const startedQuest = startQuest({ quest: currentQuest, nowIso })
  validateStoredQuestEntityPayload(startedQuest)

  const nextEnvUpdatedAt = nextMonotonicIsoTimestamp(record.metadata.updatedAt)
  const recordMeta: RecordMetadata = {
    id: startedQuest.id,
    module: QUEST_PROPOSAL_MODULE,
    schemaVersion: QUEST_ENTITY_SCHEMA_VERSION,
    generation: expectedGeneration,
    createdAt: record.metadata.createdAt,
    updatedAt: nextEnvUpdatedAt,
  }

  const envelope = await encryptRecord(params.vaultKey, recordMeta, startedQuest)
  assertExecutionSessionActive(params)

  const updatedMeta = await params.repository.commitEncryptedMutationBatch({
    expectedGeneration,
    updates: [{ envelope, expectedEnvelopeUpdatedAt }],
    creates: [],
  })

  return {
    quest: startedQuest,
    vaultMeta: updatedMeta,
    envelopeUpdatedAt: envelope.updatedAt,
  }
}

/**
 * User-only Complete Quest (`in_progress` -> `completed`) with verified criteria check,
 * optional completion feedback, deterministic XP Ledger award, and atomic RPG Profile update.
 */
export async function completeQuestRecord(
  params: CompleteQuestParams
): Promise<CompleteQuestResult> {
  assertUserOnlyExecutionActor(params.actor, 'hoàn thành')
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertMandatoryExecutionGeneration(params)

  let lockedQuestUpdatedAt: string | undefined = params.expectedUpdatedAt
  let lockedQuestEnvelopeUpdatedAt: string | undefined = params.expectedEnvelopeUpdatedAt

  for (let attempt = 0; attempt <= MAX_SHARED_PROFILE_CAS_RETRIES; attempt += 1) {
    const initialMeta = await params.repository.getVaultMetadata()
    if (!initialMeta || initialMeta.activeGeneration !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
        'GENERATION_MISMATCH'
      )
    }

    const questRecord = await params.repository.getDecryptedRecordById<unknown>(
      params.vaultKey,
      params.questId
    )
    if (!questRecord || questRecord.metadata.module !== QUEST_PROPOSAL_MODULE) {
      throw new QuestLifecycleError(
        'QUEST_NOT_FOUND',
        `Không tìm thấy Quest "${params.questId}".`
      )
    }
    if (
      !questRecord.data ||
      typeof questRecord.data !== 'object' ||
      !('id' in questRecord.data) ||
      !('sourceProposalId' in questRecord.data)
    ) {
      throw new QuestLifecycleError(
        'QUEST_NOT_ACCEPTED',
        'Chỉ Quest đã chấp nhận và bắt đầu mới có thể hoàn thành.'
      )
    }
    validateStoredQuestEntityPayload(questRecord.data)
    const currentQuest = questRecord.data

    if (questRecord.metadata.generation !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
        'GENERATION_MISMATCH'
      )
    }

    const xpEntryId = deriveXpEntryIdFromQuestId(currentQuest.id)
    let profileEnvAtRead: EncryptedRecordEnvelope | null
    let profileSnap: {
      profile: PersistedRPGProfile
      envelopeUpdatedAt: string
    } | null

    let ledgerSnap: {
      entries: XPEntry[]
      envelopeUpdatedAtById: Record<string, string>
    }
    let allQuests: Quest[]

    try {
      const [loadedLedger, loadedRawProfileEnv, loadedProfileSnap, loadedQuests] = await Promise.all([
        listXpLedgerWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository }),
        params.repository.getEnvelopeById(RPG_PROFILE_RECORD_ID),
        getRpgProfileWithEnvelopeMeta({ vaultKey: params.vaultKey, repository: params.repository }),
        listAllQuestEntitiesInternal({ vaultKey: params.vaultKey, repository: params.repository }),
      ])
      ledgerSnap = loadedLedger
      profileEnvAtRead = loadedRawProfileEnv
      profileSnap = loadedProfileSnap
      allQuests = loadedQuests
    } catch (err) {
      if (err instanceof MutationConflictError || err instanceof QuestExecutionConflictError || err instanceof QuestLifecycleError) {
        throw err
      }
      throw new QuestExecutionConflictError(
        'RPG_LEDGER_PROFILE_MISMATCH',
        err instanceof Error
          ? `Không thể xác minh RPG Profile hoặc XP Ledger hiện có (${err.message}). Không tự động ghi đè; hãy kiểm tra lại từ XP Ledger.`
          : 'Không thể xác minh RPG Profile hoặc XP Ledger hiện có. Không tự động ghi đè.'
      )
    }

    if (profileEnvAtRead !== null && profileSnap === null) {
      throw new QuestExecutionConflictError(
        'RPG_LEDGER_PROFILE_MISMATCH',
        'Bản ghi RPG Profile tồn tại nhưng không đọc được hợp lệ. Không tự động ghi đè.'
      )
    }

    const ledgerIntegrityError = verifyLedgerAgainstQuests(ledgerSnap.entries, allQuests)
    if (ledgerIntegrityError) {
      throw new QuestExecutionConflictError(
        'RPG_LEDGER_PROFILE_MISMATCH',
        `${ledgerIntegrityError} Giữ nguyên Profile và Ledger hiện có.`
      )
    }

    const existingEntry = ledgerSnap.entries.find(
      (e) =>
        e.entryId === xpEntryId ||
        (e.entryType === 'quest_completion' && e.questId === currentQuest.id)
    )

    // Recovery & Idempotent replay if already completed cleanly
    if (currentQuest.status === 'completed') {
      if (!existingEntry) {
        throw new QuestExecutionConflictError(
          'MISSING_XP_ENTRY',
          `Quest "${currentQuest.id}" đã ở trạng thái completed nhưng thiếu bản ghi XP Ledger tương ứng.`
        )
      }

      const completedQuests = allQuests.filter((q) => q.status === 'completed')
      const nowIso = params.nowIso ?? new Date().toISOString()
      const expectedRebuilt = buildPersistedRpgProfile({
        entries: ledgerSnap.entries,
        completedQuests,
        previousProfile: profileSnap?.profile ?? null,
        nowIso,
        referenceDateKey: existingEntry.dateKey,
      })

      if (
        profileSnap &&
        isStoredProfileConsistentWithRebuilt(profileSnap.profile, expectedRebuilt)
      ) {
        return {
          quest: currentQuest,
          xpEntry: existingEntry,
          rpgProfile: profileSnap.profile,
          vaultMeta: initialMeta,
          questEnvelopeUpdatedAt: questRecord.metadata.updatedAt,
          xpEntryEnvelopeUpdatedAt: ledgerSnap.envelopeUpdatedAtById[existingEntry.entryId],
          rpgProfileEnvelopeUpdatedAt: profileSnap.envelopeUpdatedAt,
          alreadyCompleted: true,
          profileRebuilt: false,
        }
      }

      // Ledger verified cleanly, RPG Profile missing or stale -> rebuild RPG Profile ONLY (never double award XP!)
      const rebuilt = await rebuildRpgProfileFromLedger({
        vaultKey: params.vaultKey,
        repository: params.repository,
        expectedGeneration,
        nowIso,
        abortSignal: params.abortSignal,
        assertSessionActiveBeforeCommit: params.assertSessionActiveBeforeCommit,
      })
      return {
        quest: currentQuest,
        xpEntry: existingEntry,
        rpgProfile: rebuilt.profile,
        vaultMeta: rebuilt.vaultMeta,
        questEnvelopeUpdatedAt: questRecord.metadata.updatedAt,
        xpEntryEnvelopeUpdatedAt: ledgerSnap.envelopeUpdatedAtById[existingEntry.entryId],
        rpgProfileEnvelopeUpdatedAt: rebuilt.envelopeUpdatedAt,
        alreadyCompleted: true,
        profileRebuilt: true,
      }
    }

    // Non-completed Quest yet existing XP entry -> inconsistent conflict, do not write second XP!
    if (existingEntry) {
      throw new QuestExecutionConflictError(
        'RPG_LEDGER_PROFILE_MISMATCH',
        `Đã tồn tại bản ghi XP Ledger cho Quest "${currentQuest.id}" dù trạng thái hiện tại là "${currentQuest.status}".`
      )
    }

    const expectedEnvelopeUpdatedAt =
      lockedQuestEnvelopeUpdatedAt ?? questRecord.metadata.updatedAt
    if (
      (lockedQuestUpdatedAt !== undefined &&
        currentQuest.updatedAt !== lockedQuestUpdatedAt) ||
      questRecord.metadata.updatedAt !== expectedEnvelopeUpdatedAt
    ) {
      throw new MutationConflictError(
        'Quest này đã được cập nhật ở nơi khác. Hãy tải lại trạng thái mới nhất.',
        'ENVELOPE_CONFLICT'
      )
    }

    // Freeze target Quest snapshot across bounded shared-profile retries
    lockedQuestUpdatedAt = currentQuest.updatedAt
    lockedQuestEnvelopeUpdatedAt = expectedEnvelopeUpdatedAt

    const baseNowIso = params.nowIso ?? new Date().toISOString()
    const nowIso =
      Date.parse(baseNowIso) > Date.parse(currentQuest.updatedAt)
        ? baseNowIso
        : nextMonotonicIsoTimestamp(currentQuest.updatedAt)
    const dateKey = params.dateKey ?? getLocalDateKey(new Date(Date.parse(nowIso)))

    const completedQuest = completeQuest({
      quest: currentQuest,
      verifiedCriterionIds: params.verifiedCriterionIds,
      nowIso,
      actualMinutes: params.actualMinutes,
      effortFeedback: params.effortFeedback,
    })
    validateStoredQuestEntityPayload(completedQuest)

    const targetTitleHash = computeNormalizedTitleHash(completedQuest.title)
    const sameTitleAwardedToday = ledgerSnap.entries.filter(
      (entry) =>
        entry.entryType === 'quest_completion' &&
        entry.dateKey === dateKey &&
        entry.questId !== completedQuest.id &&
        allQuests.some(
          (q) => q.id === entry.questId && q.normalizedTitleHash === targetTitleHash
        )
    ).length

    const xpEntry = evaluateCompletionXpAward({
      quest: completedQuest,
      existingEntries: ledgerSnap.entries,
      completedQuestsTodaySameTitleCount: sameTitleAwardedToday,
      dateKey,
      entryId: xpEntryId,
      nowIso,
    })
    validateStoredXpEntryPayload(xpEntry.entryId, xpEntry)

    const nextEntries = [...ledgerSnap.entries, xpEntry]
    const nextCompletedQuests = [
      ...allQuests.filter((q) => q.status === 'completed' && q.id !== completedQuest.id),
      completedQuest,
    ]

    const nextProfile = buildPersistedRpgProfile({
      entries: nextEntries,
      completedQuests: nextCompletedQuests,
      previousProfile: profileSnap?.profile ?? null,
      nowIso,
      referenceDateKey: dateKey,
    })

    if (profileSnap) {
      const verifiedRewardIds = new Set(nextProfile.rewardUnlocks.map((r) => r.ticketId))
      const hasUnverifiedRedeemed = profileSnap.profile.rewardUnlocks.some(
        (r) => r.status === 'redeemed' && !verifiedRewardIds.has(r.ticketId)
      )
      if (hasUnverifiedRedeemed) {
        throw new QuestExecutionConflictError(
          'RPG_LEDGER_PROFILE_MISMATCH',
          'RPG Profile chứa phần thưởng đã đánh dấu sử dụng nhưng không có bằng chứng trong XP Ledger. Cần phục hồi thủ công.'
        )
      }
    }

    // Encrypt all envelopes outside the IndexedDB transaction
    const nextQuestEnvUpdatedAt = nextMonotonicIsoTimestamp(questRecord.metadata.updatedAt)
    const questMeta: RecordMetadata = {
      id: completedQuest.id,
      module: QUEST_PROPOSAL_MODULE,
      schemaVersion: QUEST_ENTITY_SCHEMA_VERSION,
      generation: expectedGeneration,
      createdAt: questRecord.metadata.createdAt,
      updatedAt: nextQuestEnvUpdatedAt,
    }
    const xpEntryMeta: RecordMetadata = {
      id: xpEntry.entryId,
      module: XP_LEDGER_MODULE,
      schemaVersion: XP_LEDGER_SCHEMA_VERSION,
      generation: expectedGeneration,
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    const existingProfileEnv = profileEnvAtRead
    const profileMeta: RecordMetadata = existingProfileEnv
      ? {
          id: RPG_PROFILE_RECORD_ID,
          module: RPG_PROFILE_MODULE,
          schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
          generation: expectedGeneration,
          createdAt: existingProfileEnv.createdAt,
          updatedAt: nextMonotonicIsoTimestamp(existingProfileEnv.updatedAt),
        }
      : {
          id: RPG_PROFILE_RECORD_ID,
          module: RPG_PROFILE_MODULE,
          schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
          generation: expectedGeneration,
          createdAt: nowIso,
          updatedAt: nowIso,
        }

    const [questEnvelope, xpEntryEnvelope, profileEnvelope] = await Promise.all([
      encryptRecord(params.vaultKey, questMeta, completedQuest),
      encryptRecord(params.vaultKey, xpEntryMeta, xpEntry),
      encryptRecord(params.vaultKey, profileMeta, nextProfile),
    ])

    // Re-verify active Vault session right before commit
    assertExecutionSessionActive(params)

    try {
      const nextVaultMeta = await params.repository.commitEncryptedMutationBatch({
        expectedGeneration,
        updates: [
          { envelope: questEnvelope, expectedEnvelopeUpdatedAt },
          ...(existingProfileEnv
            ? [
                {
                  envelope: profileEnvelope,
                  expectedEnvelopeUpdatedAt: existingProfileEnv.updatedAt,
                },
              ]
            : []),
        ],
        creates: [
          xpEntryEnvelope,
          ...(existingProfileEnv ? [] : [profileEnvelope]),
        ],
      })

      return {
        quest: completedQuest,
        xpEntry,
        rpgProfile: nextProfile,
        vaultMeta: nextVaultMeta,
        questEnvelopeUpdatedAt: questEnvelope.updatedAt,
        xpEntryEnvelopeUpdatedAt: xpEntryEnvelope.updatedAt,
        rpgProfileEnvelopeUpdatedAt: profileEnvelope.updatedAt,
        alreadyCompleted: false,
        profileRebuilt: false,
      }
    } catch (err) {
      if (err instanceof MutationConflictError && err.code === 'GENERATION_MISMATCH') {
        throw err
      }

      if (
        err instanceof MutationConflictError &&
        (err.code === 'ENVELOPE_CONFLICT' || err.code === 'ALREADY_EXISTS')
      ) {
        const activeKey = assertExecutionSessionActive(params)
        const latestMeta = await params.repository.getVaultMetadata()
        if (!latestMeta || latestMeta.activeGeneration !== expectedGeneration) {
          throw new MutationConflictError(
            'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.',
            'GENERATION_MISMATCH'
          )
        }

        const [latestQuestRec, latestXpRec, latestProfileWrap] = await Promise.all([
          params.repository.getDecryptedRecordById<Quest>(activeKey, completedQuest.id),
          params.repository.getDecryptedRecordById<XPEntry>(activeKey, xpEntryId),
          getRpgProfileWithEnvelopeMeta({ vaultKey: activeKey, repository: params.repository }).catch(
            () => null
          ),
        ])

        if (
          latestQuestRec &&
          latestQuestRec.metadata.module === QUEST_PROPOSAL_MODULE &&
          latestQuestRec.data.status === 'completed' &&
          latestXpRec &&
          latestXpRec.metadata.module === XP_LEDGER_MODULE &&
          latestProfileWrap
        ) {
          validateStoredQuestEntityPayload(latestQuestRec.data)
          validateStoredXpEntryPayload(latestXpRec.data.entryId, latestXpRec.data)
          return {
            quest: latestQuestRec.data,
            xpEntry: latestXpRec.data,
            rpgProfile: latestProfileWrap.profile,
            vaultMeta: latestMeta,
            questEnvelopeUpdatedAt: latestQuestRec.metadata.updatedAt,
            xpEntryEnvelopeUpdatedAt: latestXpRec.metadata.updatedAt,
            rpgProfileEnvelopeUpdatedAt: latestProfileWrap.envelopeUpdatedAt,
            alreadyCompleted: true,
            profileRebuilt: false,
          }
        }

        // Bounded CAS retry ONLY if target Quest is completely untouched and conflict came solely
        // from another Quest updating shared rpg_profile_v1 concurrently.
        if (
          attempt < MAX_SHARED_PROFILE_CAS_RETRIES &&
          latestQuestRec &&
          latestQuestRec.metadata.module === QUEST_PROPOSAL_MODULE &&
          latestQuestRec.data.status === 'in_progress' &&
          latestQuestRec.metadata.updatedAt === expectedEnvelopeUpdatedAt &&
          !latestXpRec
        ) {
          continue
        }

        throw err
      }

      throw err
    }
  }

  throw new MutationConflictError(
    'Không thể hoàn thành Quest do xung đột cập nhật RPG Profile đồng thời liên tiếp.',
    'ENVELOPE_CONFLICT'
  )
}

import assert from 'node:assert/strict'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  acceptQuestProposal,
  assertPermittedSkillContribution,
  buildValidatedQuestProposal,
  completeQuest,
  DEFAULT_CHARACTER_AVATAR_CONFIG,
  DEFAULT_CHARACTER_ID,
  evaluateEligibleAchievements,
  evaluateSkillTree,
  presentProposalToUser,
  QUEST_CATEGORY_TO_SKILL_DOMAIN,
  QUEST_DOMAIN_SCHEMA_VERSION,
  redeemRewardUnlock,
  resolveSkillDomainForQuestCategory,
  REWARD_CATALOG_V1,
  SKILL_TREE_NODES_V1,
  SkillTreeError,
  startQuest,
  updateRewardUnlockTitle,
  validateRewardCatalog,
  validateSkillTreeDefinitions,
  validateStoredRpgProfilePayload,
  XP_FORMULA_VERSION,
  XpEngineError,
  type PersistedRPGProfile,
  type Quest,
  type RewardUnlock,
  type SkillTreeNodeDefinition,
  type XPEntry,
} from '../src/domain/quest'
import { acceptQuestProposalRecord } from '../src/features/quest/questApprovalService'
import {
  completeQuestRecord,
  computeLedgerDigest,
  inspectRpgConsistency,
  rebuildRpgProfileFromLedger,
  RPG_PROFILE_MODULE,
  RPG_PROFILE_SCHEMA_VERSION,
  startQuestRecord,
} from '../src/features/quest/questExecutionService'
import { stageQuestProposal } from '../src/features/quest/questProposalService'
import {
  loadRpgProjection,
  redeemRewardUnlockRecord,
  updateCharacterProfileRecord,
  updateRewardUnlockTitleRecord,
} from '../src/features/quest/rpgProfileService'
import { createTask } from '../src/features/taskService'
import { savePersonalProfile } from '../src/features/settings/profileService'
import {
  exportEncryptedBackup,
  executePreparedRestore,
  prepareBackupRestoreFromText,
} from '../src/services/backup/backupService'
import { createVaultCanary, encryptRecord } from '../src/services/encryption/cryptoService'
import { changeVaultPassphrase } from '../src/services/encryption/vaultPassphraseService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import { InMemoryVaultRepository } from '../src/testFixtures/inMemoryRepository'
import { RPG_PROFILE_RECORD_ID } from '../src/types/models'
import { getLocalDateKey } from '../src/utils/dateKey'

function installBrowserGlobals() {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      crypto: globalThis.crypto,
      indexedDB: fakeIndexedDB,
      btoa: globalThis.btoa,
      atob: globalThis.atob,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: fakeIndexedDB,
  })
  Object.defineProperty(globalThis, 'IDBKeyRange', {
    configurable: true,
    writable: true,
    value: fakeIDBKeyRange,
  })
}

async function setupVaultBackend(
  backend: 'memory' | 'idb',
  passphrase = 'Ai51#TestVaultPassphrase!2026'
): Promise<{
  repository: InMemoryVaultRepository | EncryptedRepository
  vaultKey: CryptoKey
  dbName?: string
}> {
  const { canary, key } = await createVaultCanary(passphrase)
  if (backend === 'memory') {
    const repository = new InMemoryVaultRepository()
    await repository.initializeVaultMetadata({ canary })
    return { repository, vaultKey: key }
  }
  const dbName = `mylife_ai51_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const repository = new EncryptedRepository(dbName)
  await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey: key, dbName }
}

function makeProposalInput(overrides: {
  proposalId: string
  title?: string
  category?: 'study' | 'tft' | 'life'
  difficulty?: 'easy' | 'normal' | 'hard' | 'epic'
  estMinutes?: number
  criteria?: string[]
  origin?: 'ai_generated' | 'deterministic_rule'
}) {
  return {
    proposalId: overrides.proposalId,
    guardLevel: 'L1' as const,
    title: overrides.title ?? `Ôn tập kỹ năng trọng tâm ${overrides.proposalId}`,
    description: 'Thực hiện bài tập kiểm chứng rõ ràng trong thời lượng xác định.',
    category: overrides.category ?? ('study' as const),
    difficulty: overrides.difficulty ?? ('normal' as const),
    estMinutes: overrides.estMinutes ?? 30,
    acceptanceCriteria: overrides.criteria ?? [
      'Hoàn thành phần thực hành chính thức',
      'Ghi lại một kết luận ngắn sau phiên',
    ],
    reason: 'Phù hợp với tiến độ kỹ năng hiện tại của người dùng.',
    source: {
      agentKey: 'quest_master' as const,
      origin: overrides.origin ?? ('deterministic_rule' as const),
      idempotencyKey: `idem_${overrides.proposalId}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'b'.repeat(64),
      formulaVersion: XP_FORMULA_VERSION,
    },
    createdAt: '2026-12-01T08:00:00.000Z',
  }
}

function makeCompletedDomainQuest(overrides: {
  questId: string
  proposalId: string
  title: string
  category: 'study' | 'tft' | 'life'
  difficulty?: 'easy' | 'normal' | 'hard' | 'epic'
  estMinutes?: number
  relatedGoalId?: string
  completedIso?: string
}): Quest {
  const generated = buildValidatedQuestProposal({
    proposalId: overrides.proposalId,
    guardLevel: 'L1',
    title: overrides.title,
    description: 'Quest tổng hợp dùng để kiểm chứng domain Skill Tree và RPG.',
    category: overrides.category,
    difficulty: overrides.difficulty ?? 'normal',
    estMinutes: overrides.estMinutes ?? 30,
    ...(overrides.relatedGoalId ? { relatedGoalId: overrides.relatedGoalId } : {}),
    acceptanceCriteria: ['Hoàn thành bài tập chính', 'Đối chiếu kết quả tự đánh giá'],
    reason: 'Bài tập tổng hợp kiểm chứng kỹ năng.',
    source: {
      agentKey: 'quest_master',
      origin: 'deterministic_rule',
      idempotencyKey: `idem_${overrides.proposalId}`,
    },
    inputVersion: {
      projectionRevision: 1,
      vaultGeneration: 1,
      inputHash: 'c'.repeat(64),
      formulaVersion: XP_FORMULA_VERSION,
    },
    createdAt: '2026-12-01T08:00:00.000Z',
  })
  const pending = presentProposalToUser({ proposal: generated, nowIso: '2026-12-01T08:01:00.000Z' })
  const accepted = acceptQuestProposal({
    proposal: pending,
    questId: overrides.questId,
    actor: 'user',
    nowIso: '2026-12-01T08:02:00.000Z',
  })
  const started = startQuest({ quest: accepted, nowIso: '2026-12-01T08:03:00.000Z' })
  return completeQuest({
    quest: started,
    verifiedCriterionIds: started.acceptanceCriteria.map((c) => c.id),
    nowIso: overrides.completedIso ?? '2026-12-01T09:00:00.000Z',
  })
}

describe('Phase AI-5.1 — Personal RPG Core', () => {
  const createdDbs: string[] = []

  beforeEach(() => {
    installBrowserGlobals()
  })

  afterEach(async () => {
    closeAllActiveConnections()
    while (createdDbs.length > 0) {
      const dbName = createdDbs.pop()!
      await new Promise<void>((resolve) => {
        const req = fakeIndexedDB.deleteDatabase(dbName)
        req.onsuccess = () => resolve()
        req.onerror = () => resolve()
        req.onblocked = () => resolve()
      })
    }
  })

  it('1-4. Quest-to-skill mapping, XP/Level progression, AI zero-XP boundary, and duplicate Quest completion protection', async () => {
    expect(QUEST_CATEGORY_TO_SKILL_DOMAIN).toEqual({ study: 'study', tft: 'tft', life: 'life' })
    expect(resolveSkillDomainForQuestCategory('tft')).toBe('tft')
    expect(() =>
      assertPermittedSkillContribution({ questCategory: 'study', targetSkillDomain: 'tft' })
    ).toThrow(XpEngineError)

    const { repository, vaultKey, dbName } = await setupVaultBackend('idb')
    createdDbs.push(dbName!)

    // Staging AI-generated proposal & accepting Quest MUST award 0 XP
    const staged = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: makeProposalInput({
        proposalId: 'prop_ai51_01',
        title: 'AI gợi ý luyện đọc sơ đồ hệ thống phân tán',
        category: 'study',
        difficulty: 'normal',
        estMinutes: 30,
        origin: 'ai_generated',
      }),
      expectedGeneration: 1,
      nowIso: '2026-12-10T08:00:00.000Z',
    })
    let projection = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-10',
      nowIso: '2026-12-10T08:05:00.000Z',
    })
    expect(projection.overall.totalXp).toBe(0)
    expect(projection.overall.overallLevel).toBe(1)

    const accepted = await acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: staged.proposal.proposalId,
      expectedGeneration: 1,
      nowIso: '2026-12-10T08:10:00.000Z',
    })
    projection = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-10',
      nowIso: '2026-12-10T08:11:00.000Z',
    })
    expect(projection.overall.totalXp).toBe(0)

    const started = await startQuestRecord({
      vaultKey,
      repository,
      questId: accepted.quest.id,
      expectedGeneration: 1,
      nowIso: '2026-12-10T08:15:00.000Z',
    })

    // Normal(50) + floor(30/15)*5(10) + (2-1)*5(5) = 65 XP strictly in Study
    const done = await completeQuestRecord({
      vaultKey,
      repository,
      questId: started.quest.id,
      verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
      dateKey: '2026-12-10',
      nowIso: '2026-12-10T09:00:00.000Z',
    })
    expect(done.xpEntry.deltaXp).toBe(65)
    expect(done.rpgProfile.totalXp).toBe(65)
    expect(done.rpgProfile.skills.study.totalXp).toBe(65)
    expect(done.rpgProfile.skills.study.level).toBe(2)
    expect(done.rpgProfile.skills.tft.totalXp).toBe(0)
    expect(done.rpgProfile.skills.life.totalXp).toBe(0)

    // Duplicate Quest completion replay returns alreadyCompleted with zero duplicate XP
    const replay = await completeQuestRecord({
      vaultKey,
      repository,
      questId: started.quest.id,
      verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
      dateKey: '2026-12-10',
      nowIso: '2026-12-10T09:05:00.000Z',
    })
    expect(replay.alreadyCompleted).toBe(true)
    expect(replay.rpgProfile.totalXp).toBe(65)

    projection = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-10',
      nowIso: '2026-12-10T09:06:00.000Z',
    })
    expect(projection.overall.dailyXpEarnedToday).toBe(65)
    expect(projection.overall.dailyXpRemainingToday).toBe(285)
    expect(projection.skills.study.level).toBe(2)
    expect(projection.skills.tft.level).toBe(1)
    expect(projection.skillTree.branches.study.nodes[0].unlocked).toBe(true)
    expect(projection.skillTree.branches.tft.nodes[0].unlocked).toBe(false)
  })

  it('5. Skill Tree DAG rejects cycles, self-loops, cross-domain refs, and contradictory conditions, and never unlocks from unverified quests or AI', () => {
    expect(() => validateSkillTreeDefinitions(SKILL_TREE_NODES_V1)).not.toThrow()

    const baseNode = (nodeId: string, prereqs: string[], skillLevel = 1, completed = 1): SkillTreeNodeDefinition => ({
      nodeId,
      skillDomain: 'study',
      tier: 1,
      name: `Node ${nodeId}`,
      description: 'Mô tả nút kiểm thử.',
      prerequisites: prereqs,
      unlockConditions: { minSkillLevel: skillLevel, minCompletedQuests: completed },
    })

    expect(() => validateSkillTreeDefinitions([baseNode('a', ['a'])])).toThrow(SkillTreeError)
    expect(() =>
      validateSkillTreeDefinitions([baseNode('a', ['b']), baseNode('b', ['a'])])
    ).toThrow(SkillTreeError)
    expect(() =>
      validateSkillTreeDefinitions([baseNode('a', ['c']), baseNode('b', ['a']), baseNode('c', ['b'])])
    ).toThrow(SkillTreeError)
    expect(() => validateSkillTreeDefinitions([baseNode('a', ['missing'])])).toThrow(SkillTreeError)
    expect(() =>
      validateSkillTreeDefinitions([
        baseNode('p', [], 3, 5),
        baseNode('child', ['p'], 1, 2), // Child strictly weaker than parent -> contradictory
      ])
    ).toThrow(SkillTreeError)
    expect(() =>
      validateSkillTreeDefinitions([
        {
          nodeId: 'bad_titles',
          skillDomain: 'study',
          tier: 1,
          name: 'Mâu thuẫn',
          description: 'Yêu cầu 3 tiêu đề nhưng chỉ cần 1 quest.',
          prerequisites: [],
          unlockConditions: { minSkillLevel: 1, minCompletedQuests: 1, minUniqueTitles: 3 },
        },
      ])
    ).toThrow(SkillTreeError)

    // Unverified completed Quest (missing xp_ledger entry) MUST NOT unlock st_study_core
    const qStudy1 = makeCompletedDomainQuest({
      questId: 'q_unverified_study',
      proposalId: 'p_unverified_study',
      title: 'Bài học chưa ghi nhận vào XP Ledger',
      category: 'study',
    })
    const treeUnverified = evaluateSkillTree({
      completedQuests: [qStudy1],
      ledgerEntries: [],
      rpgProfile: {
        skills: {
          study: { category: 'study', level: 2, totalXp: 80, currentLevelXp: 20, nextLevelXpRequired: 105, questsCompleted: 1 },
          tft: { category: 'tft', level: 1, totalXp: 0, currentLevelXp: 0, nextLevelXpRequired: 60, questsCompleted: 0 },
          life: { category: 'life', level: 1, totalXp: 0, currentLevelXp: 0, nextLevelXpRequired: 60, questsCompleted: 0 },
        },
      },
    })
    expect(treeUnverified.totalUnlockedCount).toBe(0)

    // Verified ledger unlocks Core; parallel Branch A (`st_study_focus`) unlocks without needing Branch B (`st_study_problem`)
    const verifiedQuests = [1, 2, 3].map((idx) =>
      makeCompletedDomainQuest({
        questId: `q_ver_${idx}`,
        proposalId: `p_ver_${idx}`,
        title: 'Lặp lại cùng một bài tập Deep Work 30 phút',
        category: 'study',
        estMinutes: 25,
      })
    )
    const verifiedLedger: XPEntry[] = verifiedQuests.map((q, idx) => ({
      schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
      entryId: `xpe_${idx}`,
      idempotencyKey: `xp_award:${q.id}`,
      questId: q.id,
      category: 'study',
      entryType: 'quest_completion',
      deltaXp: 60,
      rawComputedXp: 60,
      cappedByDailyLimit: false,
      antiFarmZeroed: false,
      formulaVersion: XP_FORMULA_VERSION,
      criteriaHash: q.criteriaHash,
      dateKey: `2026-12-0${idx + 1}`,
      createdAt: `2026-12-0${idx + 1}T10:00:00.000Z`,
    }))
    const treeBranch = evaluateSkillTree({
      completedQuests: verifiedQuests,
      ledgerEntries: verifiedLedger,
      rpgProfile: {
        skills: {
          study: { category: 'study', level: 3, totalXp: 180, currentLevelXp: 15, nextLevelXpRequired: 180, questsCompleted: 3 },
          tft: { category: 'tft', level: 1, totalXp: 0, currentLevelXp: 0, nextLevelXpRequired: 60, questsCompleted: 0 },
          life: { category: 'life', level: 1, totalXp: 0, currentLevelXp: 0, nextLevelXpRequired: 60, questsCompleted: 0 },
        },
      },
    })
    expect(treeBranch.unlockedNodeIds.has('st_study_core')).toBe(true)
    expect(treeBranch.unlockedNodeIds.has('st_study_focus')).toBe(true) // 3 quests >= 60m
    expect(treeBranch.unlockedNodeIds.has('st_study_problem')).toBe(false) // Only 1 unique title (< 2)
  })

  it('6. Achievements: historical 7-day rolling window, leap/year boundaries, local dateKey timezone, recovery gap, and idempotency', () => {
    const mkEntry = (id: string, dateKey: string): XPEntry => ({
      schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
      entryId: `xpe_${id}`,
      idempotencyKey: `xp_award:q_${id}`,
      questId: `q_${id}`,
      category: 'study',
      entryType: 'quest_completion',
      deltaXp: 50,
      rawComputedXp: 50,
      cappedByDailyLimit: false,
      antiFarmZeroed: false,
      formulaVersion: XP_FORMULA_VERSION,
      criteriaHash: 'd'.repeat(64),
      dateKey,
      createdAt: `${dateKey}T12:00:00.000Z`,
    })

    // Leap year boundary Feb 26..Mar 03 2028 (2028 is leap year -> Feb 29 exists -> 5 distinct days in 7-day span [Feb 26..Mar 03])
    const leapHit = evaluateEligibleAchievements({
      completedQuests: [],
      ledgerEntries: [
        mkEntry('l1', '2028-02-26'),
        mkEntry('l2', '2028-02-28'),
        mkEntry('l3', '2028-02-29'),
        mkEntry('l4', '2028-03-02'),
        mkEntry('l5', '2028-03-03'),
      ],
      alreadyUnlockedIds: new Set(),
      referenceDateKey: '2028-03-03',
      nowIso: '2028-03-03T12:00:00.000Z',
    })
    expect(leapHit.some((a) => a.achievementId === 'ach_week_rhythm_5')).toBe(true)

    // Year rollover Dec 28..Jan 03 preserves historical 7-day window + ignores future dateKeys (> referenceDateKey)
    const futureIgnored = evaluateEligibleAchievements({
      completedQuests: [],
      ledgerEntries: [
        mkEntry('y1', '2026-12-28'),
        mkEntry('y2', '2026-12-30'),
        mkEntry('y3', '2026-12-31'),
        mkEntry('y4', '2027-01-01'),
        mkEntry('y5', '2027-01-03'),
      ],
      alreadyUnlockedIds: new Set(),
      referenceDateKey: '2027-01-01', // Before y5 on Jan 03
      nowIso: '2027-01-01T12:00:00.000Z',
    })
    expect(futureIgnored.some((a) => a.achievementId === 'ach_week_rhythm_5')).toBe(false)

    // Recovery achievement: gap of 6 days does NOT unlock; gap of >= 7 days DOES unlock idempotently
    const sixDayGap = evaluateEligibleAchievements({
      completedQuests: [],
      ledgerEntries: [mkEntry('g1', '2026-12-01'), mkEntry('g2', '2026-12-07')],
      alreadyUnlockedIds: new Set(),
      referenceDateKey: '2026-12-07',
      nowIso: '2026-12-07T12:00:00.000Z',
    })
    expect(sixDayGap.some((a) => a.achievementId === 'ach_recovery_return')).toBe(false)

    const sevenDayGap = evaluateEligibleAchievements({
      completedQuests: [],
      ledgerEntries: [mkEntry('g1', '2026-12-01'), mkEntry('g2', '2026-12-08')],
      alreadyUnlockedIds: new Set(),
      referenceDateKey: '2026-12-08',
      nowIso: '2026-12-08T12:00:00.000Z',
    })
    expect(sevenDayGap.some((a) => a.achievementId === 'ach_recovery_return')).toBe(true)

    // Idempotent second check blocks duplicates
    const secondPass = evaluateEligibleAchievements({
      completedQuests: [],
      ledgerEntries: [mkEntry('g1', '2026-12-01'), mkEntry('g2', '2026-12-08')],
      alreadyUnlockedIds: new Set(['ach_recovery_return']),
      referenceDateKey: '2026-12-08',
      nowIso: '2026-12-08T12:05:00.000Z',
    })
    expect(secondPass).toHaveLength(0)

    // Local dateKey boundary around local midnight (23:59:59 vs 00:00:00)
    expect(getLocalDateKey(new Date(2026, 11, 31, 23, 59, 59))).toBe('2026-12-31')
    expect(getLocalDateKey(new Date(2027, 0, 1, 0, 0, 0))).toBe('2027-01-01')
  })

  it('7-8. Reward registry safety, monotonic domain redemption, concurrent CAS complete+redeem & double-redeem idempotency (InMemory + IDB)', async () => {
    expect(() => validateRewardCatalog(REWARD_CATALOG_V1)).not.toThrow()
    expect(() =>
      validateRewardCatalog([
        {
          rewardId: 'bad_money',
          category: 'cosmetic_badge',
          name: 'Thưởng 50000 VND',
          description: 'Mua bằng tiền từ Ví sinh hoạt',
          triggerType: 'level_up',
          triggerRef: '2',
          cosmeticToken: 'badge:money',
        },
      ])
    ).toThrow()

    const rawTicket: RewardUnlock = {
      schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
      ticketId: 'rwd_lvl_2',
      triggerType: 'level_up',
      triggerRef: '2',
      title: 'Phần thưởng tự chọn Cấp 2',
      unlockedAt: '2026-12-10T09:00:00.000Z',
      status: 'available',
    }
    const renamed = updateRewardUnlockTitle({
      rewardUnlock: rawTicket,
      title: 'Nghỉ xem một tập phim tài liệu',
    })
    expect(renamed.title).toBe('Nghỉ xem một tập phim tài liệu')
    expect(() =>
      updateRewardUnlockTitle({ rewardUnlock: rawTicket, title: 'Chuyển 50k vào Ví tiết kiệm' })
    ).toThrow(XpEngineError)

    const redeemed = redeemRewardUnlock({
      rewardUnlock: renamed,
      nowIso: '2026-12-10T09:10:00.000Z',
      selfConfirmedNote: 'Đã tự thưởng buổi tối thư giãn.',
    })
    expect(redeemed.status).toBe('redeemed')
    expect(() =>
      redeemRewardUnlock({ rewardUnlock: redeemed, nowIso: '2026-12-10T09:11:00.000Z' })
    ).toThrow(XpEngineError)

    for (const backend of ['memory', 'idb'] as const) {
      const { repository, vaultKey, dbName } = await setupVaultBackend(backend)
      if (dbName) createdDbs.push(dbName)

      // Complete Quest 1 (100 XP -> Overall Lv.2, unlocks rwd_lvl_2 + rwd_ach_ach_first_quest)
      const s1 = await stageQuestProposal({
        vaultKey,
        repository,
        rawProposal: makeProposalInput({
          proposalId: `prop_r_${backend}_1`,
          title: 'Hoàn thành bài kiểm tra tổng hợp mức độ Khó',
          category: 'study',
          difficulty: 'hard',
          estMinutes: 45, // 90 + 15 + 5 = 110 XP -> Level 2 (>=100)
        }),
        expectedGeneration: 1,
      })
      const a1 = await acceptQuestProposalRecord({
        vaultKey,
        repository,
        proposalId: s1.proposal.proposalId,
        expectedGeneration: 1,
      })
      await startQuestRecord({ vaultKey, repository, questId: a1.quest.id, expectedGeneration: 1 })
      const c1 = await completeQuestRecord({
        vaultKey,
        repository,
        questId: a1.quest.id,
        verifiedCriterionIds: a1.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: 1,
        dateKey: '2026-12-11',
      })
      expect(c1.rpgProfile.overallLevel).toBe(2)

      // Stage & start Quest 2 concurrently while redeeming rwd_lvl_2!
      const s2 = await stageQuestProposal({
        vaultKey,
        repository,
        rawProposal: makeProposalInput({
          proposalId: `prop_r_${backend}_2`,
          title: 'Thực hành bài TFT Economy & Roll Timing',
          category: 'tft',
          difficulty: 'normal',
          estMinutes: 30, // 65 XP
        }),
        expectedGeneration: 1,
      })
      const a2 = await acceptQuestProposalRecord({
        vaultKey,
        repository,
        proposalId: s2.proposal.proposalId,
        expectedGeneration: 1,
      })
      await startQuestRecord({ vaultKey, repository, questId: a2.quest.id, expectedGeneration: 1 })

      // Rename custom label first
      await updateRewardUnlockTitleRecord({
        vaultKey,
        repository,
        ticketId: 'rwd_lvl_2',
        title: 'Uống một ly trà sữa tự thưởng',
        expectedGeneration: 1,
      })

      // Concurrent Promise.all: completeQuestRecord (Quest 2) + redeemRewardUnlockRecord (rwd_lvl_2)
      const [c2Res, rwdRes] = await Promise.all([
        completeQuestRecord({
          vaultKey,
          repository,
          questId: a2.quest.id,
          verifiedCriterionIds: a2.quest.acceptanceCriteria.map((c) => c.id),
          expectedGeneration: 1,
          dateKey: '2026-12-11',
        }),
        redeemRewardUnlockRecord({
          vaultKey,
          repository,
          ticketId: 'rwd_lvl_2',
          selfConfirmedNote: 'Tự thưởng sau bài học nặng.',
          expectedGeneration: 1,
        }),
      ])
      expect(c2Res.xpEntry.deltaXp).toBe(65)
      expect(rwdRes.rewardUnlock.status).toBe('redeemed')

      // Rapid double redeem replay returns alreadyRedeemed: true cleanly
      const replayRedeem = await redeemRewardUnlockRecord({
        vaultKey,
        repository,
        ticketId: 'rwd_lvl_2',
        expectedGeneration: 1,
      })
      expect(replayRedeem.alreadyRedeemed).toBe(true)

      // Explicit rebuild preserves redeemed status, title, note, and total XP (175 XP)
      const rebuilt = await rebuildRpgProfileFromLedger({
        vaultKey,
        repository,
        expectedGeneration: 1,
      })
      expect(rebuilt.profile.totalXp).toBe(175)
      const preserved = rebuilt.profile.rewardUnlocks.find((r) => r.ticketId === 'rwd_lvl_2')
      expect(preserved?.status).toBe('redeemed')
      expect(preserved?.title).toBe('Uống một ly trà sữa tự thưởng')
      expect(preserved?.selfConfirmedNote).toBe('Tự thưởng sau bài học nặng.')

      // Verify Character customization equips unlocked cosmetic rewards and rejects locked rewards
      await expect(
        updateCharacterProfileRecord({
          vaultKey,
          repository,
          expectedGeneration: 1,
          equippedCosmetics: { themeRewardId: 'cos_theme_astral_cyan' }, // Requires Lv.3
        })
      ).rejects.toThrow(XpEngineError)

      const updatedChar = await updateCharacterProfileRecord({
        vaultKey,
        repository,
        expectedGeneration: 1,
        displayName: 'Minh Khôi',
        avatarConfig: { style: 'study_owl', accentFrame: 'cyan_astral' },
        equippedCosmetics: {
          titleRewardId: 'cos_title_starter', // Lv.2 unlocked
          badgeRewardId: 'cos_badge_first_step', // ach_first_quest unlocked
        },
      })
      expect(updatedChar.rpgProfile.displayName).toBe('Minh Khôi')
      expect(updatedChar.rpgProfile.totalXp).toBe(175)

      const proj = await loadRpgProjection({
        vaultKey,
        repository,
        todayDateKey: '2026-12-11',
      })
      expect(proj.character.displayName).toBe('Minh Khôi')
      expect(proj.character.equippedTitle?.rewardId).toBe('cos_title_starter')
      expect(proj.character.equippedBadge?.rewardId).toBe('cos_badge_first_step')
      expect(proj.rewards.redeemedTickets.map((r) => r.ticketId)).toContain('rwd_lvl_2')
    }
  })

  it('9-11. PROFILE_INVALID fail-closed protection, Vault lock, Generation rotation, Legacy AI-4 records, and Backup/Restore compatibility', async () => {
    const { repository, vaultKey, dbName } = await setupVaultBackend('idb')
    createdDbs.push(dbName!)

    // Save PersonalProfile fallback & Legacy Task before testing legacy RPG record
    await savePersonalProfile(
      repository,
      vaultKey,
      { displayName: 'Tên Cá Nhân Cũ', avatarDataUrl: null },
      undefined,
      1
    )
    const legacyTask = await createTask({
      vaultKey,
      repository,
      input: { title: 'Task cũ từ phase trước' },
      expectedGeneration: 1,
    })
    expect(legacyTask.task.title).toBe('Task cũ từ phase trước')

    // 1) Legacy AI-4 PersistedRPGProfile payload (missing characterId/displayName/avatarConfig/equippedCosmetics/createdAt)
    // alongside 1 genuine completed Quest + XPEntry validates cleanly & shows CONSISTENT!
    const s = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: makeProposalInput({
        proposalId: 'prop_legacy_comp',
        title: 'Kiểm thử tương thích bản ghi AI-4 cũ',
        category: 'life',
        difficulty: 'easy',
        estMinutes: 15, // 25 + 5 + 5 = 35 XP
      }),
      expectedGeneration: 1,
    })
    const a = await acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: s.proposal.proposalId,
      expectedGeneration: 1,
    })
    await startQuestRecord({ vaultKey, repository, questId: a.quest.id, expectedGeneration: 1 })
    const comp = await completeQuestRecord({
      vaultKey,
      repository,
      questId: a.quest.id,
      verifiedCriterionIds: a.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
      dateKey: '2026-12-12',
    })

    // Rewrite rpg_profile_v1 in strict legacy AI-4 shape without AI-5 optional fields
    const currentEnv = await repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
    assert.ok(currentEnv)
    const legacyRpgPayload: PersistedRPGProfile = {
      schemaVersion: QUEST_DOMAIN_SCHEMA_VERSION,
      id: RPG_PROFILE_RECORD_ID,
      overallLevel: comp.rpgProfile.overallLevel,
      totalXp: comp.rpgProfile.totalXp,
      currentLevelXp: comp.rpgProfile.currentLevelXp,
      nextLevelXpRequired: comp.rpgProfile.nextLevelXpRequired,
      xpFormulaVersion: XP_FORMULA_VERSION,
      skills: comp.rpgProfile.skills,
      completedQuestCount: comp.rpgProfile.completedQuestCount,
      achievements: comp.rpgProfile.achievements,
      rewardUnlocks: comp.rpgProfile.rewardUnlocks,
      ledgerEntryCount: 1,
      lastLedgerEntryId: comp.xpEntry.entryId,
      ledgerDigest: computeLedgerDigest([comp.xpEntry]),
      updatedAt: '2026-12-12T10:00:00.000Z',
    }
    validateStoredRpgProfilePayload(RPG_PROFILE_RECORD_ID, legacyRpgPayload)
    const legacyEnv = await encryptRecord(
      vaultKey,
      {
        id: RPG_PROFILE_RECORD_ID,
        module: RPG_PROFILE_MODULE,
        schemaVersion: RPG_PROFILE_SCHEMA_VERSION,
        generation: 1,
        createdAt: currentEnv.createdAt,
        updatedAt: '2026-12-12T10:00:01.000Z',
      },
      legacyRpgPayload
    )
    await repository.commitEncryptedMutationBatch({
      expectedGeneration: 1,
      updates: [{ envelope: legacyEnv, expectedEnvelopeUpdatedAt: currentEnv.updatedAt }],
      creates: [],
    })

    const consistencyLegacy = await inspectRpgConsistency({ vaultKey, repository })
    expect(consistencyLegacy.status).toBe('CONSISTENT')

    const projLegacy = await loadRpgProjection({ vaultKey, repository, todayDateKey: '2026-12-12' })
    expect(projLegacy.character.characterId).toBe(DEFAULT_CHARACTER_ID)
    expect(projLegacy.character.displayName).toBe('Tên Cá Nhân Cũ')
    expect(projLegacy.character.avatarConfig).toEqual(DEFAULT_CHARACTER_AVATAR_CONFIG)

    // Update character profile + Backup -> Restore -> verify everything preserved cleanly!
    await updateCharacterProfileRecord({
      vaultKey,
      repository,
      expectedGeneration: 1,
      displayName: 'Chiến Binh AI-5',
      avatarConfig: { style: 'life_sprout', accentFrame: 'violet_rune' },
      equippedCosmetics: { badgeRewardId: 'cos_badge_first_step' },
    })

    const backupRes = await exportEncryptedBackup({
      vaultKey,
      repository,
      backupPassword: 'BackupPass!51',
    })
    const prepared = await prepareBackupRestoreFromText(backupRes.jsonString, 'BackupPass!51')
    const restoreMeta = await executePreparedRestore({
      vaultKey,
      repository,
      preparedBackup: prepared,
    })
    expect(restoreMeta.activeGeneration).toBe(2)

    const projAfterRestore = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-12',
    })
    expect(projAfterRestore.character.displayName).toBe('Chiến Binh AI-5')
    expect(projAfterRestore.character.avatarConfig).toEqual({
      style: 'life_sprout',
      accentFrame: 'violet_rune',
    })
    expect(projAfterRestore.character.equippedBadge?.rewardId).toBe('cos_badge_first_step')
    expect(projAfterRestore.overall.totalXp).toBe(35)

    // 2) Generation Guard after passphrase rotation + Vault lock rejects stale generation/locked key
    const rotated = await changeVaultPassphrase(
      repository,
      'Ai51#TestVaultPassphrase!2026',
      'Ai51#NewPassphrase!2026'
    )
    expect(rotated.vaultMeta.activeGeneration).toBe(3)

    await expect(
      updateCharacterProfileRecord({
        vaultKey: null,
        repository,
        expectedGeneration: 3,
        displayName: 'Locked',
      })
    ).rejects.toThrow()
    await expect(
      updateCharacterProfileRecord({
        vaultKey: rotated.newKey,
        repository,
        expectedGeneration: 2, // Stale generation
        displayName: 'Stale Gen',
      })
    ).rejects.toThrow()
    await expect(
      redeemRewardUnlockRecord({
        vaultKey: rotated.newKey,
        repository,
        ticketId: 'rwd_ach_ach_first_quest',
        expectedGeneration: 2,
      })
    ).rejects.toThrow()

    // 3) Corrupt RPG Profile (PROFILE_INVALID) blocks auto-overwrite in BOTH updateCharacterProfileRecord & redeemRewardUnlockRecord
    const envGen3 = await repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
    assert.ok(envGen3)
    await repository.commitEncryptedMutationBatch({
      expectedGeneration: 3,
      updates: [
        {
          envelope: { ...envGen3, ciphertext: 'BROKEN_CIPHERTEXT_AI51', updatedAt: '2026-12-12T11:00:00.000Z' },
          expectedEnvelopeUpdatedAt: envGen3.updatedAt,
        },
      ],
      creates: [],
    })

    const projInvalid = await loadRpgProjection({
      vaultKey: rotated.newKey,
      repository,
      todayDateKey: '2026-12-12',
    })
    expect(projInvalid.consistency.status).toBe('PROFILE_INVALID')
    expect(projInvalid.consistency.requiresExplicitConfirmation).toBe(true)

    await expect(
      updateCharacterProfileRecord({
        vaultKey: rotated.newKey,
        repository,
        expectedGeneration: 3,
        displayName: 'Should Fail',
      })
    ).rejects.toThrow()
    await expect(
      redeemRewardUnlockRecord({
        vaultKey: rotated.newKey,
        repository,
        ticketId: 'rwd_ach_ach_first_quest',
        expectedGeneration: 3,
      })
    ).rejects.toThrow()

    // Explicit confirmed recovery succeeds and preserves verified XP
    const recovered = await rebuildRpgProfileFromLedger({
      vaultKey: rotated.newKey,
      repository,
      expectedGeneration: 3,
      allowOverwriteInvalidProfile: true,
    })
    expect(recovered.profile.totalXp).toBe(35)
  })
})

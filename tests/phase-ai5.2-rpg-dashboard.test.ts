import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { XP_FORMULA_VERSION } from '../src/domain/quest'
import { acceptQuestProposalRecord } from '../src/features/quest/questApprovalService'
import {
  completeQuestRecord,
  rebuildRpgProfileFromLedger,
  startQuestRecord,
} from '../src/features/quest/questExecutionService'
import { stageQuestProposal } from '../src/features/quest/questProposalService'
import {
  loadRpgProjection,
  redeemRewardUnlockRecord,
  updateCharacterProfileRecord,
  updateRewardUnlockTitleRecord,
} from '../src/features/quest/rpgProfileService'
import { savePersonalProfile } from '../src/features/settings/profileService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { changeVaultPassphrase } from '../src/services/encryption/vaultPassphraseService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import { RPG_PROFILE_RECORD_ID } from '../src/types/models'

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

async function setupIdbVault(passphrase = 'Ai52#VaultTest!2026') {
  const { canary, key } = await createVaultCanary(passphrase)
  const dbName = `mylife_ai52_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const repository = new EncryptedRepository(dbName)
  await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey: key, dbName }
}

describe('Phase AI-5.2 — Personal RPG Dashboard Contracts & UI Integration', () => {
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

  it('1. Architectural invariants: streamlined Home/Avatar navigation preserved, RpgDashboardSection reads via loadRpgProjection without direct IndexedDB/XP math, and SW precaches chunk', () => {
    const appTsx = fs.readFileSync(path.resolve('D:/MyLife/src/App.tsx'), 'utf8')
    assert.equal(appTsx.includes("type AppView = 'home' | 'module' | 'system-hub'"), true)
    assert.equal(appTsx.includes('bottom-nav'), false)

    const constantsTs = fs.readFileSync(
      path.resolve('D:/MyLife/src/features/settings/settingsConstants.ts'),
      'utf8'
    )
    assert.equal(constantsTs.includes("| 'rpg'"), true)

    const settingsTsx = fs.readFileSync(
      path.resolve('D:/MyLife/src/features/settings/SettingsSection.tsx'),
      'utf8'
    )
    assert.equal(settingsTsx.includes("rpg: () => import('../rpg/RpgDashboardSection')"), true)

    const rpgTsx = fs.readFileSync(
      path.resolve('D:/MyLife/src/features/rpg/RpgDashboardSection.tsx'),
      'utf8'
    )
    assert.equal(rpgTsx.includes('loadRpgProjection'), true)
    assert.equal(rpgTsx.includes('updateCharacterProfileRecord'), true)
    assert.equal(rpgTsx.includes('redeemRewardUnlockRecord'), true)
    assert.equal(rpgTsx.includes('updateRewardUnlockTitleRecord'), true)
    assert.equal(rpgTsx.includes('rebuildRpgProfileFromLedger'), true)
    assert.equal(rpgTsx.includes('indexedDB'), false, 'UI component must never touch indexedDB directly')
    assert.equal(
      rpgTsx.includes('financeService') || rpgTsx.includes('journalService'),
      false,
      'RPG Dashboard must stay isolated from Finance/Journal'
    )

    const swPath = path.resolve('D:/MyLife/dist/sw.js')
    assert.equal(fs.existsSync(swPath), true)
    const swText = fs.readFileSync(swPath, 'utf8')
    assert.equal(swText.includes('RpgDashboardSection'), true, 'dist/sw.js must precache lazy RpgDashboardSection chunk')
  })

  it('2. Dashboard projection rendering, Character editing + name fallback reset, Skill progression, Skill Tree node states, Achievement split & Reward redemption + double-click idempotency', async () => {
    const { repository, vaultKey, dbName } = await setupIdbVault()
    createdDbs.push(dbName)

    await savePersonalProfile(
      repository,
      vaultKey,
      { displayName: 'Tên Cá Nhân Gốc', avatarDataUrl: null },
      undefined,
      1
    )

    // Initial empty dashboard projection shows fallback name, Lv.1, 0/7 achievements, and core nodes locked (0 quests)
    const emptyProj = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-13',
      nowIso: '2026-12-13T08:00:00.000Z',
    })
    expect(emptyProj.character.displayName).toBe('Tên Cá Nhân Gốc')
    expect(emptyProj.overall.overallLevel).toBe(1)
    expect(emptyProj.overall.totalXp).toBe(0)
    expect(emptyProj.skillTree.totalUnlockedCount).toBe(0)
    expect(emptyProj.skillTree.branches.study.nodes[0].unlocked).toBe(false)
    expect(emptyProj.skillTree.branches.study.nodes[0].prerequisitesMet).toBe(true) // core has [] prereqs
    expect(emptyProj.skillTree.branches.study.nodes[1].prerequisitesMet).toBe(false) // child locked behind core

    // Complete 1 hard Study Quest -> 110 XP (Overall Lv.2, Study Lv.2, st_study_core unlocked, st_study_focus available to pursue)
    const staged = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: {
        proposalId: 'prop_ai52_01',
        guardLevel: 'L1',
        title: 'Phân tích kiến trúc IndexedDB CAS',
        description: 'Ghi chép cơ chế kiểm tra version nguyên tử và test concurrency.',
        category: 'study',
        difficulty: 'hard',
        estMinutes: 45,
        acceptanceCriteria: ['Hoàn thành ghi chú CAS', 'Tóm tắt 3 rủi ro chính'],
        reason: 'Phục vụ kiểm chứng dashboard RPG AI-5.2.',
        source: {
          agentKey: 'quest_master',
          origin: 'deterministic_rule',
          idempotencyKey: 'idem_ai52_01',
        },
        inputVersion: {
          projectionRevision: 1,
          vaultGeneration: 1,
          inputHash: 'e'.repeat(64),
          formulaVersion: XP_FORMULA_VERSION,
        },
        createdAt: '2026-12-13T08:05:00.000Z',
      },
      expectedGeneration: 1,
      nowIso: '2026-12-13T08:06:00.000Z',
    })
    const accepted = await acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: staged.proposal.proposalId,
      expectedGeneration: 1,
      nowIso: '2026-12-13T08:07:00.000Z',
    })
    await startQuestRecord({
      vaultKey,
      repository,
      questId: accepted.quest.id,
      expectedGeneration: 1,
      nowIso: '2026-12-13T08:08:00.000Z',
    })
    await completeQuestRecord({
      vaultKey,
      repository,
      questId: accepted.quest.id,
      verifiedCriterionIds: accepted.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
      dateKey: '2026-12-13',
      nowIso: '2026-12-13T08:40:00.000Z',
    })

    let proj = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-13',
      nowIso: '2026-12-13T08:41:00.000Z',
    })
    expect(proj.overall.overallLevel).toBe(2)
    expect(proj.overall.totalXp).toBe(110)
    expect(proj.skills.study.level).toBe(2)
    expect(proj.skills.study.totalXp).toBe(110)

    const studyNodes = proj.skillTree.branches.study.nodes
    expect(studyNodes.find((n) => n.nodeId === 'st_study_core')?.unlocked).toBe(true)
    const focusNode = studyNodes.find((n) => n.nodeId === 'st_study_focus')!
    expect(focusNode.unlocked).toBe(false)
    expect(focusNode.prerequisitesMet).toBe(true) // Available to pursue
    const recallNode = studyNodes.find((n) => n.nodeId === 'st_study_recall')!
    expect(recallNode.unlocked).toBe(false)
    expect(recallNode.prerequisitesMet).toBe(false) // Locked behind st_study_focus

    expect(proj.achievements.unlockedCount).toBe(1)
    expect(proj.achievements.items.filter((a) => !a.unlocked).length).toBe(
      proj.achievements.totalCount - 1
    )
    expect(proj.rewards.availableTickets.map((r) => r.ticketId)).toContain('rwd_lvl_2')

    // Customize character name + equip unlocked title & badge -> verify persisted -> clear name -> reverts to PersonalProfile fallback
    await updateCharacterProfileRecord({
      vaultKey,
      repository,
      expectedGeneration: 1,
      displayName: 'Học Giả Tĩnh Lặng',
      avatarConfig: { style: 'study_owl', accentFrame: 'cyan_astral' },
      equippedCosmetics: {
        titleRewardId: 'cos_title_starter',
        badgeRewardId: 'cos_badge_first_step',
      },
      nowIso: '2026-12-13T08:42:00.000Z',
    })
    proj = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-13',
      nowIso: '2026-12-13T08:43:00.000Z',
    })
    expect(proj.character.displayName).toBe('Học Giả Tĩnh Lặng')
    expect(proj.character.equippedTitle?.rewardId).toBe('cos_title_starter')
    expect(proj.character.equippedBadge?.rewardId).toBe('cos_badge_first_step')

    await updateCharacterProfileRecord({
      vaultKey,
      repository,
      expectedGeneration: 1,
      displayName: '',
      nowIso: '2026-12-13T08:44:00.000Z',
    })
    proj = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-13',
      nowIso: '2026-12-13T08:45:00.000Z',
    })
    expect(proj.character.displayName).toBe('Tên Cá Nhân Gốc')

    // Rename & Double-click concurrent redeem -> only redeems once cleanly
    await updateRewardUnlockTitleRecord({
      vaultKey,
      repository,
      ticketId: 'rwd_lvl_2',
      title: 'Nghỉ ngơi đọc truyện tranh',
      expectedGeneration: 1,
      nowIso: '2026-12-13T08:46:00.000Z',
    })
    const [r1, r2] = await Promise.all([
      redeemRewardUnlockRecord({
        vaultKey,
        repository,
        ticketId: 'rwd_lvl_2',
        selfConfirmedNote: 'Đã thư giãn cuối buổi học',
        expectedGeneration: 1,
        nowIso: '2026-12-13T08:47:00.000Z',
      }),
      redeemRewardUnlockRecord({
        vaultKey,
        repository,
        ticketId: 'rwd_lvl_2',
        selfConfirmedNote: 'Đã thư giãn cuối buổi học',
        expectedGeneration: 1,
        nowIso: '2026-12-13T08:47:00.000Z',
      }),
    ])
    expect(r1.alreadyRedeemed !== r2.alreadyRedeemed).toBe(true)

    proj = await loadRpgProjection({
      vaultKey,
      repository,
      todayDateKey: '2026-12-13',
      nowIso: '2026-12-13T08:48:00.000Z',
    })
    expect(proj.rewards.redeemedTickets.map((r) => r.ticketId)).toContain('rwd_lvl_2')
    expect(proj.rewards.availableTickets.some((r) => r.ticketId === 'rwd_lvl_2')).toBe(false)
  })

  it('3. Invalid Profile blocks mutations cleanly, Vault lock & rotated generation reject writes, and explicit recovery preserves XP', async () => {
    const { repository, vaultKey, dbName } = await setupIdbVault()
    createdDbs.push(dbName)

    const staged = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: {
        proposalId: 'prop_ai52_02',
        guardLevel: 'L1',
        title: 'Luyện tập giữ kinh tế vòng 3-2',
        description: 'Theo dõi ngưỡng vàng trước vòng đấu quan trọng.',
        category: 'tft',
        difficulty: 'normal',
        estMinutes: 30,
        acceptanceCriteria: ['Ghi chép vàng ở 3-2', 'Đánh giá nhịp nâng cấp'],
        reason: 'Kiểm chứng PROFILE_INVALID & generation guard.',
        source: {
          agentKey: 'quest_master',
          origin: 'deterministic_rule',
          idempotencyKey: 'idem_ai52_02',
        },
        inputVersion: {
          projectionRevision: 1,
          vaultGeneration: 1,
          inputHash: 'f'.repeat(64),
          formulaVersion: XP_FORMULA_VERSION,
        },
        createdAt: '2026-12-13T09:00:00.000Z',
      },
      expectedGeneration: 1,
      nowIso: '2026-12-13T09:01:00.000Z',
    })
    const accepted = await acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: staged.proposal.proposalId,
      expectedGeneration: 1,
    })
    await startQuestRecord({ vaultKey, repository, questId: accepted.quest.id, expectedGeneration: 1 })
    await completeQuestRecord({
      vaultKey,
      repository,
      questId: accepted.quest.id,
      verifiedCriterionIds: accepted.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
      dateKey: '2026-12-13',
    })

    // Corrupt rpg_profile_v1 ciphertext
    const env = await repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)
    assert.ok(env)
    await repository.commitEncryptedMutationBatch({
      expectedGeneration: 1,
      updates: [
        {
          envelope: { ...env, ciphertext: 'INVALID_CIPHER_TEXT', updatedAt: '2026-12-13T09:30:00.000Z' },
          expectedEnvelopeUpdatedAt: env.updatedAt,
        },
      ],
      creates: [],
    })

    const brokenProj = await loadRpgProjection({ vaultKey, repository, todayDateKey: '2026-12-13' })
    expect(brokenProj.consistency.status).toBe('PROFILE_INVALID')
    expect(brokenProj.consistency.requiresExplicitConfirmation).toBe(true)

    await expect(
      updateCharacterProfileRecord({ vaultKey, repository, expectedGeneration: 1, displayName: 'Blocked' })
    ).rejects.toThrow()
    await expect(
      redeemRewardUnlockRecord({ vaultKey, repository, ticketId: 'rwd_ach_ach_first_quest', expectedGeneration: 1 })
    ).rejects.toThrow()

    // Explicit confirmed rebuild repairs safely with 65 XP intact
    await rebuildRpgProfileFromLedger({
      vaultKey,
      repository,
      expectedGeneration: 1,
      allowOverwriteInvalidProfile: true,
    })

    const rotated = await changeVaultPassphrase(repository, 'Ai52#VaultTest!2026', 'Ai52#NewPass!2026')
    await expect(
      updateCharacterProfileRecord({ vaultKey: null, repository, expectedGeneration: 2, displayName: 'Locked' })
    ).rejects.toThrow()
    await expect(
      updateCharacterProfileRecord({ vaultKey: rotated.newKey, repository, expectedGeneration: 1, displayName: 'Stale' })
    ).rejects.toThrow()

    const healthyAfterRotate = await loadRpgProjection({
      vaultKey: rotated.newKey,
      repository,
      todayDateKey: '2026-12-13',
    })
    expect(healthyAfterRotate.consistency.status).toBe('CONSISTENT')
    expect(healthyAfterRotate.skills.tft.totalXp).toBe(65)
  })
})

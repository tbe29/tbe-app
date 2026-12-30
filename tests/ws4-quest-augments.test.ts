import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getTacticianTier } from '../src/components/tacticianTier'
import { calculateQuestXpV1 } from '../src/domain/quest'
import { MutationConflictError } from '../src/features/mutationGuard'
import { listAcceptedQuestsWithEnvelopeMeta } from '../src/features/quest/questApprovalService'
import {
  completeAugmentQuest,
  createFreshAugmentMatchState,
  createQuestAugmentBoard,
  createSameTierAugmentRound,
  loadAugmentContextFromVault,
  rerollQuestAugmentSlot,
  resolveAugmentMatchState,
  rollTftAugmentTier,
  savePersistedAugmentMatch,
  selectQuestAugmentAndAccept,
  type PersistedAugmentMatchState,
  type QuestAugmentTopic,
} from '../src/features/quest/questAugmentService'
import {
  listAllQuestEntitiesForRpg,
  listXpLedgerWithEnvelopeMeta,
} from '../src/features/quest/questExecutionService'
import {
  listQuestProposalsWithEnvelopeMeta,
  QuestQuotaExceededError,
} from '../src/features/quest/questProposalService'
import { createStudyNote } from '../src/features/studyNoteService'
import { listTasks } from '../src/features/taskService'
import { createTftMatchReview } from '../src/features/tft/tftService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'

function installTestBrowserEnv() {
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      crypto: globalThis.crypto,
      indexedDB: fakeIndexedDB,
      btoa: globalThis.btoa,
      atob: globalThis.atob,
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => storage.delete(k),
      },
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

async function setupVault(dbName: string) {
  const repository = new EncryptedRepository(dbName)
  const { key: vaultKey, canary } = await createVaultCanary('AugmentTestPass!2026')
  const meta = await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey, meta }
}

describe('TFT-Style 3-Augment Quest Picker (Bạc / Vàng / Kim Cương)', () => {
  const createdDbs: string[] = []

  beforeEach(() => {
    installTestBrowserEnv()
  })

  afterEach(async () => {
    closeAllActiveConnections()
    while (createdDbs.length > 0) {
      const name = createdDbs.pop()!
      await new Promise<void>((resolve) => {
        const req = fakeIndexedDB.deleteDatabase(name)
        req.onsuccess = () => resolve()
        req.onerror = () => resolve()
        req.onblocked = () => resolve()
      })
    }
  })

  it('generates 3 Silver/Gold/Prismatic Augments per topic, grounds in Study/TFT without touching Finance/Journal, and enforces 1-reroll-per-slot in RAM with 0 DB writes', async () => {
    const dbName = `mylife_aug_ram_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await setupVault(dbName)

    await createStudyNote({
      vaultKey,
      repository,
      input: { title: 'Tích phân kép', subject: 'Giải tích 2', content: 'Công thức Fubini' },
      expectedGeneration: meta.activeGeneration,
    })
    await createTftMatchReview({
      vaultKey,
      repository,
      input: {
        placement: 5,
        compPlayed: 'Fast 8 Học Viện',
        mistakeCategory: 'rolling_tempo',
        matchDate: '2026-12-18',
      },
      expectedGeneration: meta.activeGeneration,
    })

    // Spy on repository reads to prove Finance and Journal are NEVER queried!
    const listSpy = vi.spyOn(repository, 'listDecryptedRecords')
    const context = await loadAugmentContextFromVault({ vaultKey, repository })
    const queriedModules = listSpy.mock.calls.map((call) => call[1])
    expect(queriedModules).not.toContain('finance')
    expect(queriedModules).not.toContain('journal')
    listSpy.mockRestore()

    const revBeforeBoard = (await repository.getVaultMetadata())!.currentRevision

    for (const topic of ['study', 'tft', 'life', 'mixed'] as QuestAugmentTopic[]) {
      const board = createQuestAugmentBoard({
        topic,
        context,
        nowIso: '2026-12-18T09:00:00.000Z',
        boardNonce: `nonce_${topic}`,
      })
      expect(board.slots).toHaveLength(3)
      expect(board.slots.map((s) => s.tier)).toEqual(['silver', 'gold', 'prismatic'])
      expect(board.slots.map((s) => s.current.difficulty)).toEqual(['easy', 'normal', 'hard'])
      expect(board.slots.every((s) => s.rerollsRemaining === 1 && !s.rerolled)).toBe(true)

      // Preview XP matches authoritative xpEngine formula exactly
      for (const slot of board.slots) {
        const expectedXp = calculateQuestXpV1({
          difficulty: slot.current.difficulty,
          estMinutes: slot.current.estMinutes,
          criteriaCount: slot.current.acceptanceCriteria.length,
          category: slot.current.category,
        }).xpReward
        expect(slot.current.previewXp).toBe(expectedXp)
        expect(slot.current.title).not.toBe(slot.backup.title)
        expect(slot.current.optionId).not.toBe(slot.backup.optionId)
      }

      if (topic === 'study') {
        expect(board.slots[0].current.title).toContain('Giải tích 2')
        expect(board.slots.every((s) => !s.current.title.includes('Môn trọng tâm'))).toBe(true)
      }
      if (topic === 'tft') {
        // Silver = watch meta/tournament, Gold = play focused matches, Prismatic = Top 1 / rank up
        expect(board.slots[0].current.title).toContain('Xem video')
        expect(board.slots[1].current.title).toContain('Chơi 2 trận')
        expect(board.slots[2].current.title).toContain('Top 1')
      }
      if (topic === 'mixed') {
        expect(board.slots.map((s) => s.current.category)).toEqual(['study', 'tft', 'life'])
      }
    }

    // Independent 1-time reroll per slot: rerolling slot 1 must not touch slot 0 or slot 2
    const initialBoard = createQuestAugmentBoard({
      topic: 'study',
      context,
      nowIso: '2026-12-18T09:00:00.000Z',
      boardNonce: 'reroll_test',
    })
    const origSlot0Id = initialBoard.slots[0].current.optionId
    const origSlot1Id = initialBoard.slots[1].current.optionId
    const origSlot1BackupId = initialBoard.slots[1].backup.optionId
    const origSlot2Id = initialBoard.slots[2].current.optionId

    const r1 = rerollQuestAugmentSlot(initialBoard, 1)
    expect(r1.changed).toBe(true)
    expect(r1.board.slots[0].current.optionId).toBe(origSlot0Id)
    expect(r1.board.slots[0].rerollsRemaining).toBe(1)
    expect(r1.board.slots[1].current.optionId).toBe(origSlot1BackupId)
    expect(r1.board.slots[1].current.optionId).not.toBe(origSlot1Id)
    expect(r1.board.slots[1].rerollsRemaining).toBe(0)
    expect(r1.board.slots[1].rerolled).toBe(true)
    expect(r1.board.slots[2].current.optionId).toBe(origSlot2Id)
    expect(r1.board.slots[2].rerollsRemaining).toBe(1)

    // 2nd reroll attempt on slot 1 must be blocked (strict 1 reroll/slot)
    const r1Again = rerollQuestAugmentSlot(r1.board, 1)
    expect(r1Again.changed).toBe(false)
    expect(r1Again.board.slots[1].current.optionId).toBe(origSlot1BackupId)

    // Slot 0 and Slot 2 can still each reroll independently
    const r0 = rerollQuestAugmentSlot(r1.board, 0)
    const r2 = rerollQuestAugmentSlot(r0.board, 2)
    expect(r0.changed).toBe(true)
    expect(r2.changed).toBe(true)
    expect(r2.board.slots.every((s) => s.rerollsRemaining === 0)).toBe(true)

    // Prove ZERO DB writes and ZERO proposals/tasks created during generation + rerolls!
    const revAfterRerolls = (await repository.getVaultMetadata())!.currentRevision
    expect(revAfterRerolls).toBe(revBeforeBoard)
    expect((await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })).proposals).toHaveLength(0)
    expect(await listTasks({ vaultKey, repository })).toHaveLength(0)
  })

  it('1-tap selectQuestAugmentAndAccept flows through stageQuestProposal -> acceptQuestProposalRecord, creates Quest + linked Task, awards 0 XP upfront, and enforces Generation Guard + daily quota', async () => {
    const dbName = `mylife_aug_sel_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await setupVault(dbName)

    const context = await loadAugmentContextFromVault({ vaultKey, repository })
    const futureIso = '2099-06-18T10:00:00.000Z'
    const board = createQuestAugmentBoard({
      topic: 'mixed',
      context,
      nowIso: futureIso,
      boardNonce: 'pick_test',
    })

    // Generation guard rejects stale generation before touching DB
    await expect(
      selectQuestAugmentAndAccept({
        vaultKey,
        repository,
        card: board.slots[0].current,
        expectedGeneration: meta.activeGeneration + 5,
        nowIso: futureIso,
      })
    ).rejects.toThrow(MutationConflictError)
    expect(await listTasks({ vaultKey, repository })).toHaveLength(0)

    // 1-tap select Gold Augment -> stages & atomically accepts Quest + creates linked Task!
    const picked = await selectQuestAugmentAndAccept({
      vaultKey,
      repository,
      card: board.slots[1].current,
      expectedGeneration: meta.activeGeneration,
      nowIso: '2099-06-18T10:05:00.000Z',
    })

    expect(picked.proposal.status).toBe('accepted')
    expect(picked.quest.status).toBe('accepted')
    expect(picked.quest.title).toBe(board.slots[1].current.title)
    expect(picked.quest.linkedTaskId).toBe(picked.task.id)
    expect(picked.task.completed).toBe(false)

    // Verify persisted records in Vault & ZERO upfront XP (anti-farm preserved!)
    const quests = await listAcceptedQuestsWithEnvelopeMeta({ vaultKey, repository })
    expect(quests.quests.some((q) => q.id === picked.quest.id)).toBe(true)
    const tasks = await listTasks({ vaultKey, repository })
    expect(tasks.some((t) => t.id === picked.task.id)).toBe(true)
    const xpLedger = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
    expect(xpLedger.entries).toHaveLength(0)

    // Selecting 2 more distinct cards reaches daily proposal quota (3/day), 4th is blocked by QuestQuotaExceededError!
    await selectQuestAugmentAndAccept({
      vaultKey,
      repository,
      card: board.slots[0].current,
      expectedGeneration: meta.activeGeneration,
      nowIso: '2099-06-18T10:10:00.000Z',
    })
    await selectQuestAugmentAndAccept({
      vaultKey,
      repository,
      card: board.slots[2].current,
      expectedGeneration: meta.activeGeneration,
      nowIso: '2099-06-18T10:15:00.000Z',
    })

    const board2 = createQuestAugmentBoard({
      topic: 'study',
      context,
      nowIso: '2099-06-18T10:20:00.000Z',
      boardNonce: 'pick_test_4th',
    })
    await expect(
      selectQuestAugmentAndAccept({
        vaultKey,
        repository,
        card: board2.slots[0].current,
        expectedGeneration: meta.activeGeneration,
        nowIso: '2099-06-18T10:20:00.000Z',
      })
    ).rejects.toThrow(QuestQuotaExceededError)
  })

  it('rolls weighted TFT tiers per stage, generates 3 same-tier cards with Guided Drill-Down (e.g. Tiếng Nhật 10p), preserves tier on reroll, and maps Tactician Gems', () => {
    // Stage weighted probabilities
    expect(rollTftAugmentTier(1, 0.2)).toBe('silver')
    expect(rollTftAugmentTier(1, 0.6)).toBe('gold')
    expect(rollTftAugmentTier(1, 0.9)).toBe('prismatic')
    expect(rollTftAugmentTier(3, 0.1)).toBe('silver')
    expect(rollTftAugmentTier(3, 0.5)).toBe('gold')
    expect(rollTftAugmentTier(3, 0.7)).toBe('prismatic')

    const emptyCtx = {
      studyNotes: [],
      tftMatches: [],
      goals: [],
      habits: [],
      openTasks: [],
    }
    for (const tier of ['silver', 'gold', 'prismatic'] as const) {
      const round = createSameTierAugmentRound({
        tier,
        stageCode: '2-1',
        focus: {
          topic: 'study',
          studySubject: 'Tiếng Nhật',
          studyMinutes: 10,
        },
        context: emptyCtx,
        nowIso: '2026-12-18T11:00:00.000Z',
        boardNonce: `same_${tier}`,
      })
      expect(round.roundTier).toBe(tier)
      expect(round.slots.every((s) => s.tier === tier && s.current.tier === tier && s.backup.tier === tier)).toBe(true)
      expect(round.slots.every((s) => s.current.title.includes('Tiếng Nhật'))).toBe(true)
      expect(round.slots.every((s) => s.current.estMinutes === 10)).toBe(true)

      // Empty Study context must use clean natural Vietnamese (never robotic "Môn trọng tâm")
      const naturalStudyRound = createSameTierAugmentRound({
        tier,
        stageCode: '2-1',
        focus: { topic: 'study' },
        context: emptyCtx,
        nowIso: '2026-12-18T11:00:00.000Z',
        boardNonce: `natural_study_${tier}`,
      })
      expect(
        naturalStudyRound.slots.every(
          (s) =>
            !s.current.title.includes('Môn trọng tâm') &&
            !s.current.description.includes('Môn trọng tâm')
        )
      ).toBe(true)

      // Reroll preserves exact same tier & updates only target slot
      const rerolled = rerollQuestAugmentSlot(round, 1)
      expect(rerolled.changed).toBe(true)
      expect(rerolled.board.slots[1].current.tier).toBe(tier)
      expect(rerolled.board.slots[1].current.title).toContain('Tiếng Nhật')
      expect(rerolled.board.slots[0].rerollsRemaining).toBe(1)
      expect(rerolled.board.slots[2].rerollsRemaining).toBe(1)
    }

    // Tactician Tier Gem thresholds (Standard / Legendary / Mythic / Prestige)
    expect(getTacticianTier(1).id).toBe('standard')
    expect(getTacticianTier(5).id).toBe('legendary')
    expect(getTacticianTier(10).id).toBe('mythic')
    expect(getTacticianTier(20).id).toBe('prestige')
  })

  it('completes a full 3-stage TFT Match (2-1 -> 3-2 -> 4-2) with sequential unlocks, verified XP Ledger awards, and non-sensitive match persistence', async () => {
    const dbName = `mylife_aug_match_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await setupVault(dbName)
    const context = await loadAugmentContextFromVault({ vaultKey, repository })

    // Deterministic match with Silver 2-1, Gold 3-2, Prismatic 4-2
    let matchState: PersistedAugmentMatchState = createFreshAugmentMatchState(
      1,
      (() => {
        const rolls = [0.2, 0.2, 0.5, 0.9]
        let idx = 0
        return () => rolls[idx++ % rolls.length]
      })()
    )

    // Initially: 2-1 ready, 3-2 & 4-2 locked
    let resolved = resolveAugmentMatchState({
      persisted: matchState,
      quests: [],
      xpByQuestId: new Map(),
    })
    expect(resolved.slots.map((s) => s.status)).toEqual(['ready', 'locked', 'locked'])

    // Play through all 3 stages: pick -> complete -> unlock next
    for (let i = 0; i < 3; i += 1) {
      const slot = matchState.slots[i]
      const round = createSameTierAugmentRound({
        tier: slot.tier,
        stageCode: slot.stageCode,
        focus: { topic: 'mixed' },
        context,
        nowIso: `2099-06-18T12:0${i}:00.000Z`,
        boardNonce: `stage_${i}`,
      })
      const picked = await selectQuestAugmentAndAccept({
        vaultKey,
        repository,
        card: round.slots[i % 3].current,
        expectedGeneration: meta.activeGeneration,
        nowIso: `2099-06-18T12:0${i}:10.000Z`,
      })

      const updatedSlots: PersistedAugmentMatchState['slots'] = [
        i === 0 ? { ...matchState.slots[0], questId: picked.quest.id } : matchState.slots[0],
        i === 1 ? { ...matchState.slots[1], questId: picked.quest.id } : matchState.slots[1],
        i === 2 ? { ...matchState.slots[2], questId: picked.quest.id } : matchState.slots[2],
      ]
      matchState = {
        ...matchState,
        slots: updatedSlots,
      }
      savePersistedAugmentMatch(matchState)

      // Complete active stage via verified criteria
      const completed = await completeAugmentQuest({
        vaultKey,
        repository,
        quest: picked.quest,
        verifiedCriterionIds: picked.quest.acceptanceCriteria.map((c) => c.id),
        expectedGeneration: meta.activeGeneration,
        nowIso: `2026-12-18T12:0${i}:45.000Z`,
      })
      expect(completed.quest.status).toBe('completed')
      expect(completed.xpEntry.deltaXp).toBeGreaterThan(0)
    }

    const allQuests = await listAllQuestEntitiesForRpg({ vaultKey, repository })
    const ledger = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
    const xpMap = new Map<string, number>()
    for (const e of ledger.entries) {
      xpMap.set(e.questId, (xpMap.get(e.questId) ?? 0) + e.deltaXp)
    }

    resolved = resolveAugmentMatchState({
      persisted: matchState,
      quests: allQuests,
      xpByQuestId: xpMap,
    })
    expect(resolved.slots.map((s) => s.status)).toEqual(['completed', 'completed', 'completed'])
    expect(resolved.completedCount).toBe(3)
    expect(resolved.isMatchCompleted).toBe(true)
    expect(resolved.totalMatchXp).toBeGreaterThan(0)

    // Ensure localStorage persisted payload contains ONLY non-sensitive IDs, never quest titles
    const rawStored = window.localStorage.getItem('mylife.augmentMatch.v1') ?? ''
    expect(rawStored).toContain(matchState.matchId)
    for (const q of allQuests) {
      expect(rawStored).not.toContain(q.title)
    }
  })
})

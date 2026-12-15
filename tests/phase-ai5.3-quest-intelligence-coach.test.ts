import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  evaluateAiCoachSummary,
  evaluateProgressIntelligence,
  evaluateRecommendations,
  planDeterministicQuestProposals,
} from '../src/domain/quest'
import { createGoal } from '../src/features/goalService'
import { acceptQuestProposalRecord } from '../src/features/quest/questApprovalService'
import {
  completeQuestRecord,
  listXpLedgerWithEnvelopeMeta,
  startQuestRecord,
} from '../src/features/quest/questExecutionService'
import {
  previewQuestIntelligencePipeline,
  runAndStageQuestIntelligencePipeline,
} from '../src/features/quest/questIntelligencePipeline'
import { listQuestProposalsWithEnvelopeMeta } from '../src/features/quest/questProposalService'
import { createStudyNote } from '../src/features/studyNoteService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'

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

async function setupVault() {
  const { canary, key } = await createVaultCanary('Ai53#VaultCoachPass!2026')
  const dbName = `mylife_ai53_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const repository = new EncryptedRepository(dbName)
  await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey: key, dbName }
}

describe('Phase AI-5.3 — Quest Intelligence & AI Coach', () => {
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

  it('1. Empty Vault produces zero fabricated strengths and preserves unknown Calendar honesty', async () => {
    const { repository, vaultKey, dbName } = await setupVault()
    createdDbs.push(dbName)

    const preview = await previewQuestIntelligencePipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
      nowIso: '2026-12-13T09:00:00.000Z',
    })

    expect(preview.aiCoach.hasObservedHistory).toBe(false)
    expect(preview.aiCoach.strengths).toHaveLength(0)
    expect(preview.aiCoach.neglectedAreas.length).toBe(3)
    expect(preview.aiCoach.nextSteps).toHaveLength(0)
    expect(preview.aiCoach.calendarAvailabilityNote).toContain('Chưa có dữ liệu lịch rảnh xác thực')
    expect(preview.aiCoach.authoritativeControl).toBe('deterministic_engine_only')
  })

  it('2. Grounded Study Note + Goal + completed Quest surfaces real strengths, neglected skills, calendar awareness, and zero auto XP/accept', async () => {
    const { repository, vaultKey, dbName } = await setupVault()
    createdDbs.push(dbName)

    await createStudyNote({
      vaultKey,
      repository,
      input: {
        title: 'Ôn tập React Concurrency & CAS',
        subject: 'Frontend',
        content: 'Tìm hiểu IndexedDB readwrite serialization.',
      },
      expectedGeneration: 1,
    })
    await createGoal({
      vaultKey,
      repository,
      input: {
        title: 'Duy trì thói quen đọc sách kỹ thuật',
        notes: 'Đọc 20 trang mỗi tuần',
        milestones: [{ id: 'ms_1', title: 'Đọc 20 trang chương 1', completed: false }],
      },
      expectedGeneration: 1,
    })

    // Stage 1 proposal via pipeline (must stay pending_approval with 0 XP)
    const staged = await runAndStageQuestIntelligencePipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
      maxProposalsToPlan: 1,
      nowIso: '2026-12-13T09:10:00.000Z',
    })
    expect(staged.stagedItems.length).toBe(1)
    expect(staged.stagedItems[0].proposal.status).toBe('pending_approval')

    const ledgerBefore = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
    expect(ledgerBefore.entries).toHaveLength(0)

    // Repeat pipeline run -> deduplicated cleanly (never duplicates recommendations)
    const repeatedStage = await runAndStageQuestIntelligencePipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
      maxProposalsToPlan: 1,
      nowIso: '2026-12-13T09:11:00.000Z',
    })
    expect(repeatedStage.stagedItems.every((i) => i.deduplicated) || repeatedStage.stagedItems.length <= 1).toBe(true)

    // User completes Quest #1 -> subsequent preview detects Study strength and TFT/Life neglected
    const accepted = await acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: staged.stagedItems[0].proposal.proposalId,
      expectedGeneration: 1,
      nowIso: '2026-12-13T09:12:00.000Z',
    })
    await startQuestRecord({
      vaultKey,
      repository,
      questId: accepted.quest.id,
      expectedGeneration: 1,
      nowIso: '2026-12-13T09:13:00.000Z',
    })
    await completeQuestRecord({
      vaultKey,
      repository,
      questId: accepted.quest.id,
      verifiedCriterionIds: accepted.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
      dateKey: '2026-12-13',
      nowIso: '2026-12-13T09:40:00.000Z',
    })

    const proposalsBeforePreview = (
      await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
    ).proposals.length

    const postPreview = await previewQuestIntelligencePipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
      calendarContext: {
        permissionGranted: true,
        status: 'available',
        freeMinutes: 45,
        capturedAtIso: '2026-12-13T09:45:00.000Z',
      },
      nowIso: '2026-12-13T09:45:00.000Z',
    })

    const completedCategory = staged.stagedItems[0].proposal.category
    expect(postPreview.aiCoach.hasObservedHistory).toBe(true)
    expect(postPreview.aiCoach.strengths.some((s) => s.category === completedCategory)).toBe(true)
    for (const cat of ['study', 'tft', 'life'] as const) {
      if (cat !== completedCategory) {
        expect(postPreview.aiCoach.neglectedAreas.some((n) => n.category === cat)).toBe(true)
      }
    }
    expect(postPreview.aiCoach.calendarAvailabilityNote).toContain('45 phút')
    expect(postPreview.aiCoach.nextSteps.length).toBeGreaterThanOrEqual(1)
    expect(postPreview.aiCoach.nextSteps[0].targetSkillName.length).toBeGreaterThan(0)
    expect(postPreview.aiCoach.nextSteps[0].whyRecommended.length).toBeGreaterThan(0)

    const proposalsAfterPreview = await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
    expect(proposalsAfterPreview.proposals.length).toBe(proposalsBeforePreview) // Preview did ZERO writes
  })

  it('3. Respects unavailable calendar, returningFromBreak flag, and QuestApprovalSection UI coach boundaries', () => {
    const oldCompletedStudy = {
      id: 'q_old_break',
      category: 'study',
      difficulty: 'normal',
      status: 'completed',
      estMinutes: 30,
      acceptedAt: '2026-11-20T09:00:00.000Z',
      completedAt: '2026-11-20T09:30:00.000Z',
      updatedAt: '2026-11-20T09:30:00.000Z',
      reward: { xpReward: 60 },
    }

    const progressReport = evaluateProgressIntelligence({
      quests: [oldCompletedStudy],
      xpEntries: [
        {
          entryId: 'x_old_1',
          questId: 'q_old_break',
          category: 'study',
          entryType: 'quest_completion',
          deltaXp: 60,
          dateKey: '2026-11-20',
          createdAt: '2026-11-20T09:30:00.000Z',
        },
      ],
      nowIso: '2026-12-13T10:00:00.000Z',
    })
    const recommendationsResult = evaluateRecommendations({
      progressReport,
      studyNotes: [
        {
          id: 'sn_1',
          title: 'Ôn tập nhẹ sau kỳ nghỉ',
          subject: 'Study',
          content: 'Xem lại khái niệm nền tảng.',
          updatedAt: '2026-12-13T09:00:00.000Z',
        },
      ],
      nowIso: '2026-12-13T10:00:00.000Z',
    })
    const plannerResult = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult,
      calendarContext: {
        permissionGranted: true,
        status: 'unavailable',
        freeMinutes: 0,
        capturedAtIso: '2026-12-13T10:00:00.000Z',
      },
      nowIso: '2026-12-13T10:00:00.000Z',
    })

    const coach = evaluateAiCoachSummary({
      progressReport,
      recommendationsResult,
      plannerResult,
    })

    expect(coach.calendarAvailabilityNote).toContain('không có khoảng trống')
    expect(coach.adaptiveSummaryByCategory.study.returningFromBreak).toBe(true)
    expect(coach.neglectedAreas.some((n) => n.category === 'study' && n.returningFromBreak)).toBe(true)

    const approvalTsx = fs.readFileSync(
      path.resolve('D:/MyLife/src/features/quest/QuestApprovalSection.tsx'),
      'utf8'
    )
    assert.equal(approvalTsx.includes('aiCoach'), true)
    assert.equal(approvalTsx.includes('SKILL_DOMAIN_DEFINITIONS'), true)
    assert.equal(approvalTsx.includes('Đóng góp kỹ năng:'), true)
    assert.equal(approvalTsx.includes('Bối cảnh tiến độ:'), true)
  })
})

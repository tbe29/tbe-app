import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MutationConflictError } from '../src/features/mutationGuard'
import { listQuestProposalsWithEnvelopeMeta, stageQuestProposal } from '../src/features/quest/questProposalService'
import {
  buildStudyImprovementRawProposal,
  buildStudySessionNoteDraft,
  formatFocusClock,
} from '../src/features/study/studySessionHelper'
import { createTask, listTasks } from '../src/features/taskService'
import {
  buildTftImprovementRawProposal,
  computeTftPracticeStats,
  createTftMatchReview,
  deleteTftMatchReview,
  listTftMatchReviewsWithEnvelopeMeta,
} from '../src/features/tft/tftService'
import {
  AI_CONTROL_STORAGE_KEY,
  detectAiChatIntent,
  loadPersistedAiControlState,
  mutateAiControlState,
  runLocalAiChatTurn,
  runLocalBackgroundQueueCycle,
} from '../src/services/ai'
import {
  executePreparedRestore,
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
} from '../src/services/backup/backupService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import {
  AUTHORITATIVE_MODULE_REGISTRY,
  isModulePermittedForAiContext,
} from '../src/services/validation/moduleRegistry'
import { validateTftMatchReview } from '../src/services/validation/validators'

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
  const { key: vaultKey, canary } = await createVaultCanary('WS3RpgAiPassphrase!2026')
  const meta = await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey, meta }
}

describe('WS3 — RPG & AI Intelligence Verification Suite', () => {
  const createdDbs: string[] = []

  beforeEach(() => {
    installTestBrowserEnv()
    window.localStorage.removeItem(AI_CONTROL_STORAGE_KEY)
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

  it('TFT Practice: CRUD, stats, validator, generation guard, pending_approval TFT Quest staging, and Backup/Restore round-trip', async () => {
    const dbName = `mylife_ws3_tft_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await setupVault(dbName)

    expect(AUTHORITATIVE_MODULE_REGISTRY.tft_matches.status).toBe('implemented')
    expect(AUTHORITATIVE_MODULE_REGISTRY.tft_matches.schemaValidated).toBe(true)
    expect(isModulePermittedForAiContext('tft_matches')).toBe(false)
    expect(isModulePermittedForAiContext('tft_profile')).toBe(false)

    // Strict validator rejects bad placement or unknown fields
    expect(() =>
      validateTftMatchReview({
        id: 'tft_bad',
        placement: 9,
        compPlayed: 'Fast 8',
        mistakeCategory: 'economy',
        matchDate: '2026-12-18',
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
      })
    ).toThrow(/1 đến 8/)

    const m1 = await createTftMatchReview({
      vaultKey,
      repository,
      input: {
        placement: 2,
        compPlayed: 'Fast 8 Học Viện',
        mistakeCategory: 'economy',
        lessonNote: 'Giữ 50 vàng tốt đến Stage 4-2',
        durationMinutes: 34,
        matchDate: '2026-12-17',
      },
      expectedGeneration: meta.activeGeneration,
    })
    const m2 = await createTftMatchReview({
      vaultKey,
      repository,
      input: {
        placement: 6,
        compPlayed: 'Reroll Đấu Sĩ',
        mistakeCategory: 'economy',
        lessonNote: 'Roll cạn ở 3-2 nên thua eco',
        durationMinutes: 28,
        matchDate: '2026-12-18',
      },
      expectedGeneration: meta.activeGeneration,
    })

    // Generation guard blocks stale generation create
    await expect(
      createTftMatchReview({
        vaultKey,
        repository,
        input: {
          placement: 1,
          compPlayed: 'Fast 9',
          mistakeCategory: 'positioning',
        },
        expectedGeneration: meta.activeGeneration + 7,
      })
    ).rejects.toThrow(MutationConflictError)

    const listed = await listTftMatchReviewsWithEnvelopeMeta({ vaultKey, repository })
    expect(listed.matches).toHaveLength(2)
    const stats = computeTftPracticeStats(listed.matches)
    expect(stats.totalMatches).toBe(2)
    expect(stats.top4Count).toBe(1)
    expect(stats.top4RatePercent).toBe(50)
    expect(stats.avgPlacement).toBe(4)
    expect(stats.topMistakes[0].category).toBe('economy')
    expect(stats.topMistakes[0].count).toBe(2)

    // Stage TFT improvement Quest -> pending_approval ONLY, zero Tasks created
    const rawProposal = buildTftImprovementRawProposal({
      stats,
      latestMatch: m2.match,
      vaultGeneration: meta.activeGeneration,
      nowIso: '2026-12-18T10:00:00.000Z',
    })
    const staged = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal,
      expectedGeneration: meta.activeGeneration,
      nowIso: '2026-12-18T10:00:00.000Z',
    })
    expect(staged.proposal.status).toBe('pending_approval')
    expect(staged.proposal.category).toBe('tft')
    expect(await listTasks({ vaultKey, repository })).toHaveLength(0)

    // Backup/Restore round-trip preserves tft_matches cleanly
    const exported = await exportEncryptedBackup({
      vaultKey,
      repository,
      backupPassword: 'BackupWs3Password#99',
      confirmBackupPassword: 'BackupWs3Password#99',
    })
    await deleteTftMatchReview({
      vaultKey,
      repository,
      id: m1.match.id,
      expectedEnvelopeUpdatedAt: listed.envelopeUpdatedAtById[m1.match.id],
      expectedGeneration: meta.activeGeneration,
    })
    expect((await listTftMatchReviewsWithEnvelopeMeta({ vaultKey, repository })).matches).toHaveLength(1)

    const prepared = await prepareBackupRestoreFromText(
      exported.jsonString,
      'BackupWs3Password#99'
    )
    await executePreparedRestore({
      vaultKey,
      repository,
      preparedBackup: prepared,
    })
    const restored = await listTftMatchReviewsWithEnvelopeMeta({ vaultKey, repository })
    expect(restored.matches).toHaveLength(2)
  })

  it('Study Improvement: focus clock formatting, note draft, and pending_approval Study Quest staging', async () => {
    const dbName = `mylife_ws3_study_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await setupVault(dbName)

    expect(formatFocusClock(1500)).toBe('25:00')
    expect(formatFocusClock(65)).toBe('01:05')
    expect(formatFocusClock(-10)).toBe('00:00')

    const noteDraft = buildStudySessionNoteDraft({
      subject: 'Giải tích',
      topic: 'Chuỗi số',
      plannedMinutes: 25,
      elapsedMinutes: 25,
      dateKey: '2026-12-18',
    })
    expect(noteDraft.title).toContain('Chuỗi số')
    expect(noteDraft.subject).toBe('Giải tích')
    expect(noteDraft.content).toContain('25 phút')

    const rawStudy = buildStudyImprovementRawProposal({
      subject: 'Giải tích',
      topic: 'Chuỗi số',
      targetMinutes: 45,
      vaultGeneration: meta.activeGeneration,
      existingNotesCount: 2,
      nowIso: '2026-12-18T09:00:00.000Z',
    })
    const staged = await stageQuestProposal({
      vaultKey,
      repository,
      rawProposal: rawStudy,
      expectedGeneration: meta.activeGeneration,
      nowIso: '2026-12-18T09:00:00.000Z',
    })
    expect(staged.proposal.status).toBe('pending_approval')
    expect(staged.proposal.category).toBe('study')
    expect(staged.proposal.difficulty).toBe('normal')
  })

  it('Governed AI Chat: hard-blocks Finance/Journal & Emergency Stop, honors scopes, stages proposals at 0 VND', async () => {
    const dbName = `mylife_ws3_chat_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await setupVault(dbName)

    // 1. Intent classifier catches prohibited Finance/Journal prompts
    expect(detectAiChatIntent('Cho tôi xem số dư Ví sinh hoạt và chi tiêu')).toBe('prohibited_private')
    expect(detectAiChatIntent('Đọc nhật ký hôm qua giúp tôi')).toBe('prohibited_private')
    expect(detectAiChatIntent('Lập kế hoạch hôm nay')).toBe('today_plan')

    // 2. Finance & Journal refusal logs denied audit entry and returns blocked=true at 0 VND
    const financeReply = await runLocalAiChatTurn({
      prompt: 'Tài chính ví tiết kiệm hiện có bao nhiêu?',
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
      todayDateKey: '2026-12-18',
    })
    expect(financeReply.blocked).toBe(true)
    expect(financeReply.reasonCode).toBe('FINANCE_JOURNAL_LOCKED')
    expect(financeReply.estimatedCostVnd).toBe(0)
    expect(
      loadPersistedAiControlState().auditTrail.some(
        (e) => e.action === 'ai_chat.prohibited_scope_blocked' && e.outcome === 'blocked'
      )
    ).toBe(true)

    // 3. Today plan reads real tasks when scope enabled & respects disabled habits scope
    await createTask({
      vaultKey,
      repository,
      input: { title: 'Hoàn thành bài tập lớn', dueDate: '2026-12-18' },
      expectedGeneration: meta.activeGeneration,
    })
    mutateAiControlState(({ permissions }) => {
      permissions.setScopeEnabled('tasks', true)
      permissions.setScopeEnabled('habits', false)
      permissions.setScopeEnabled('tft', true)
      permissions.setScopeEnabled('study_notes', true)
    })

    const planReply = await runLocalAiChatTurn({
      prompt: 'Kế hoạch hôm nay của tôi',
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
      todayDateKey: '2026-12-18',
    })
    expect(planReply.blocked).toBe(false)
    expect(planReply.lines.join(' ')).toContain('Hoàn thành bài tập lớn')
    expect(planReply.lines.join(' ')).toContain('Quyền đọc Habits đang tắt')

    const progressReply = await runLocalAiChatTurn({
      prompt: 'Đánh giá tiến độ RPG và điểm mạnh',
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
      todayDateKey: '2026-12-18',
    })
    expect(progressReply.blocked).toBe(false)
    expect(progressReply.reasonCode).toBe('PROGRESS_OK')
    expect(progressReply.estimatedCostVnd).toBe(0)

    // 4. Propose TFT Quest via chat -> pending_approval ONLY, 0 VND
    const tftReply = await runLocalAiChatTurn({
      prompt: 'Đề xuất 1 Quest luyện TFT',
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
      todayDateKey: '2026-12-18',
    })
    expect(tftReply.blocked).toBe(false)
    expect(tftReply.stagedProposalId).toBeTruthy()
    expect(tftReply.estimatedCostVnd).toBe(0)
    const stagedList = await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
    expect(stagedList.proposals.some((p) => p.proposalId === tftReply.stagedProposalId && p.status === 'pending_approval')).toBe(true)

    // 5. Emergency Stop immediately blocks AI Chat (fail-closed)
    mutateAiControlState(({ governor, background }) => {
      governor.updatePolicy({ emergencyStop: true })
      background.setEmergencyStop(true)
    })
    const stoppedReply = await runLocalAiChatTurn({
      prompt: 'Đánh giá tiến độ RPG',
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
      todayDateKey: '2026-12-18',
    })
    expect(stoppedReply.blocked).toBe(true)
    expect(stoppedReply.reasonCode).toBe('EMERGENCY_STOP_ACTIVE')

    // 6. Budget status remains accessible even while stopped so user sees honest stop status
    const statusReply = await runLocalAiChatTurn({
      prompt: 'Kiểm tra ngân sách AI và Emergency Stop',
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
    })
    expect(statusReply.blocked).toBe(false)
    expect(statusReply.lines.join(' ')).toContain('ĐANG BẬT')
  })

  it('Background Agent local queue cycle enforces Emergency Stop, Pause, and completes cleanly at 0 VND', async () => {
    const dbName = `mylife_ws3_bg_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await setupVault(dbName)

    // Paused queue blocks execution
    mutateAiControlState(({ background }) => {
      background.setPaused(true)
    })
    const pausedRes = await runLocalBackgroundQueueCycle({
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
      todayDateKey: '2026-12-18',
    })
    expect(pausedRes.executed).toBe(false)
    expect(pausedRes.reasonCode).toBe('QUEUE_PAUSED')

    // Unpause -> executes cleanly, marks job completed & records audit log
    mutateAiControlState(({ background }) => {
      background.setPaused(false)
    })
    const okRes = await runLocalBackgroundQueueCycle({
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
      todayDateKey: '2026-12-18',
    })
    expect(okRes).toMatchObject({
      executed: true,
      reasonCode: 'CYCLE_COMPLETED',
    })
    const afterState = loadPersistedAiControlState()
    expect(afterState.backgroundAgent.jobs.some((j) => j.jobId === okRes.jobId && j.status === 'completed')).toBe(true)
    expect(afterState.auditTrail.some((a) => a.action === 'background_agent.local_cycle')).toBe(true)

    // Emergency Stop blocks execution
    mutateAiControlState(({ governor, background }) => {
      governor.updatePolicy({ emergencyStop: true })
      background.setEmergencyStop(true)
    })
    const emgRes = await runLocalBackgroundQueueCycle({
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
      todayDateKey: '2026-12-18',
    })
    expect(emgRes.executed).toBe(false)
    expect(emgRes.reasonCode).toBe('EMERGENCY_STOP_ACTIVE')
  })
})

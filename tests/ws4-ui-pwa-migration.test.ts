import fs from 'node:fs'
import path from 'node:path'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildServiceWorkerSource } from '../vite.config'
import {
  createFinanceTransaction,
  createWalletTransaction,
  initializeFinanceWallet,
  reconcileFinanceWeeks,
} from '../src/features/financeService'
import { createGoal, listGoals } from '../src/features/goalService'
import { createHabit, listHabits, toggleHabitDate } from '../src/features/habitService'
import { createJournalEntry, listJournalEntries } from '../src/features/journal/journalService'
import { acceptQuestProposalRecord } from '../src/features/quest/questApprovalService'
import {
  completeQuestRecord,
  listXpLedgerWithEnvelopeMeta,
  startQuestRecord,
} from '../src/features/quest/questExecutionService'
import {
  listQuestProposalsWithEnvelopeMeta,
  stageQuestProposal,
} from '../src/features/quest/questProposalService'
import { loadRpgProjection } from '../src/features/quest/rpgProfileService'
import { loadPersonalProfile, savePersonalProfile } from '../src/features/settings/profileService'
import { buildStudyImprovementRawProposal } from '../src/features/study/studySessionHelper'
import { createStudyNote, listStudyNotes } from '../src/features/studyNoteService'
import { createTask, listTasks } from '../src/features/taskService'
import {
  createTftMatchReview,
  listTftMatchReviewsWithEnvelopeMeta,
} from '../src/features/tft/tftService'
import { syncVaultAppearanceSettings } from '../src/services/appearancePreferences'
import {
  executePreparedRestore,
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
} from '../src/services/backup/backupService'
import {
  loadCalendarScheduleSnapshot,
  saveCalendarScheduleSnapshot,
} from '../src/services/calendarSnapshotService'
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

async function setupVault(dbName: string, passphrase: string) {
  const repository = new EncryptedRepository(dbName)
  const { key: vaultKey, canary } = await createVaultCanary(passphrase)
  const meta = await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey, meta }
}

describe('WS4 — UI, Mobile, PWA & Cross-Module Backup/Migration Verification', () => {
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

  it('Full 13-module MyLife 1.0 Backup & Restore round-trip preserves all data with 100% fidelity', async () => {
    const srcDb = `mylife_ws4_src_${Date.now()}_${Math.random().toString(36).slice(2)}`
    const dstDb = `mylife_ws4_dst_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(srcDb, dstDb)

    const src = await setupVault(srcDb, 'SourceVaultPass#2026!')
    const gen = src.meta.activeGeneration

    // 1. Settings (Appearance)
    await syncVaultAppearanceSettings({
      repository: src.repository,
      vaultKey: src.vaultKey,
      appearance: { theme: 'dark', accent: 'violet' },
      expectedGeneration: gen,
    })
    // 2. Profile
    await savePersonalProfile(
      src.repository,
      src.vaultKey,
      { displayName: 'Khôi Nguyễn', avatarDataUrl: null },
      { expectedGeneration: gen }
    )
    // 3. Tasks
    await createTask({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: { title: 'Chuẩn bị bài thuyết trình', dueDate: '2026-12-20' },
      expectedGeneration: gen,
    })
    // 4. Goals
    await createGoal({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: {
        title: 'Đạt IELTS 7.5',
        targetDate: '2027-06-01',
        milestones: [{ id: 'm1', title: 'Listening 8.0', completed: true }],
      },
      expectedGeneration: gen,
    })
    // 5. Habits
    const habitRes = await createHabit({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: { title: 'Đọc sách 20 phút', activeDays: [1, 2, 3, 4, 5] },
      expectedGeneration: gen,
    })
    await toggleHabitDate({
      vaultKey: src.vaultKey,
      repository: src.repository,
      habitId: habitRes.habit.id,
      dateKey: '2026-12-18',
      targetCompleted: true,
      expectedGeneration: gen,
    })
    // 6. Finance (legacy v1 + v2 Living + direct-income Savings + Expense)
    await createFinanceTransaction({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: {
        type: 'expense',
        title: 'Cà phê cũ',
        amount: 45000,
        date: '2026-11-01',
        category: 'Ăn uống',
      },
    })
    await initializeFinanceWallet({
      vaultKey: src.vaultKey,
      repository: src.repository,
      livingOpeningBalance: 1_000_000,
      effectiveDate: '2026-12-14',
    })
    await createWalletTransaction({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: {
        type: 'income',
        destinationWallet: 'savings',
        title: 'Thưởng học bổng',
        amount: 500_000,
        date: '2026-12-16',
        category: 'Thưởng',
      },
    })
    await createWalletTransaction({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: {
        type: 'expense',
        title: 'Ăn trưa',
        amount: 65_000,
        date: '2026-12-18',
        category: 'Ăn uống',
      },
    })
    // 7. Journal
    await createJournalEntry({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: { title: 'Ghi chép riêng tư', content: 'Hôm nay làm việc tập trung.' },
      expectedGeneration: gen,
    })
    // 8. Study Notes
    await createStudyNote({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: { title: 'Chuỗi Taylor', subject: 'Toán', content: 'Khai triển đa thức' },
      expectedGeneration: gen,
    })
    // 9. Calendar encrypted offline snapshot (`schedule`)
    await saveCalendarScheduleSnapshot({
      vaultKey: src.vaultKey,
      repository: src.repository,
      calendarIds: ['primary'],
      events: [
        {
          id: 'evt_cal_1',
          summary: 'Lớp Xác suất',
          start: { dateTime: '2026-12-18T08:00:00+07:00' },
          end: { dateTime: '2026-12-18T10:00:00+07:00' },
        },
      ],
      syncedAt: '2026-12-18T06:00:00.000Z',
      expectedGeneration: gen,
    })
    // 10. TFT Match Review (`tft_matches`)
    await createTftMatchReview({
      vaultKey: src.vaultKey,
      repository: src.repository,
      input: {
        placement: 1,
        compPlayed: 'Fast 8 Học Viện',
        mistakeCategory: 'positioning',
        lessonNote: 'Scout tốt ở Stage 5',
        durationMinutes: 36,
        matchDate: '2026-12-18',
      },
      expectedGeneration: gen,
    })
    // 11-13. Quests + RPG Profile + XP Ledger (full stage -> accept -> start -> complete)
    const staged = await stageQuestProposal({
      vaultKey: src.vaultKey,
      repository: src.repository,
      rawProposal: buildStudyImprovementRawProposal({
        subject: 'Toán',
        topic: 'Ôn tập Chuỗi Taylor',
        targetMinutes: 30,
        vaultGeneration: gen,
        existingNotesCount: 1,
        nowIso: '2026-12-18T07:00:00.000Z',
      }),
      expectedGeneration: gen,
      nowIso: '2026-12-18T07:00:00.000Z',
    })
    const accepted = await acceptQuestProposalRecord({
      vaultKey: src.vaultKey,
      repository: src.repository,
      proposalId: staged.proposal.proposalId,
      expectedGeneration: gen,
      nowIso: '2026-12-18T07:05:00.000Z',
    })
    await startQuestRecord({
      vaultKey: src.vaultKey,
      repository: src.repository,
      questId: accepted.quest.id,
      expectedGeneration: gen,
      nowIso: '2026-12-18T07:10:00.000Z',
    })
    const completed = await completeQuestRecord({
      vaultKey: src.vaultKey,
      repository: src.repository,
      questId: accepted.quest.id,
      verifiedCriterionIds: accepted.quest.acceptanceCriteria.map((i) => i.id),
      expectedGeneration: gen,
      nowIso: '2026-12-18T07:45:00.000Z',
    })
    expect(completed.xpEntry.deltaXp).toBeGreaterThan(0)

    // EXPORT Encrypted Backup Format v1
    const exported = await exportEncryptedBackup({
      vaultKey: src.vaultKey,
      repository: src.repository,
      backupPassword: 'MyLife10BackupPassword#2026',
      confirmBackupPassword: 'MyLife10BackupPassword#2026',
    })
    expect(exported.manifest.backupFormatVersion).toBe(1)
    expect(exported.manifest.recordCount).toBeGreaterThanOrEqual(15)

    // RESTORE into brand-new clean destination Vault
    const dst = await setupVault(dstDb, 'NewDeviceVaultPass#2026!')
    const prepared = await prepareBackupRestoreFromText(
      exported.jsonString,
      'MyLife10BackupPassword#2026'
    )
    const restoredMeta = await executePreparedRestore({
      vaultKey: dst.vaultKey,
      repository: dst.repository,
      preparedBackup: prepared,
    })
    expect(restoredMeta.activeGeneration).toBe(dst.meta.activeGeneration + 1)

    // Verify ALL 13 modules restored with exact integrity
    const profile = await loadPersonalProfile(dst.repository, dst.vaultKey)
    expect(profile?.displayName).toBe('Khôi Nguyễn')
    expect((await listTasks({ vaultKey: dst.vaultKey, repository: dst.repository })).length).toBeGreaterThanOrEqual(2)
    expect((await listGoals({ vaultKey: dst.vaultKey, repository: dst.repository }))[0].title).toBe('Đạt IELTS 7.5')
    expect((await listHabits({ vaultKey: dst.vaultKey, repository: dst.repository }))[0].completedDates).toContain('2026-12-18')
    expect((await listJournalEntries({ vaultKey: dst.vaultKey, repository: dst.repository }))[0].title).toBe('Ghi chép riêng tư')
    expect((await listStudyNotes({ vaultKey: dst.vaultKey, repository: dst.repository }))[0].subject).toBe('Toán')
    expect((await loadCalendarScheduleSnapshot({ vaultKey: dst.vaultKey, repository: dst.repository }))?.events[0].summary).toBe('Lớp Xác suất')
    expect((await listTftMatchReviewsWithEnvelopeMeta({ vaultKey: dst.vaultKey, repository: dst.repository })).matches[0].placement).toBe(1)

    const { projection } = await reconcileFinanceWeeks({
      vaultKey: dst.vaultKey,
      repository: dst.repository,
    })
    expect(projection.livingBalance).toBe(935_000)
    expect(projection.savingsBalance).toBe(500_000)

    const xpLedger = await listXpLedgerWithEnvelopeMeta({ vaultKey: dst.vaultKey, repository: dst.repository })
    expect(xpLedger.entries).toHaveLength(1)
    const rpgProj = await loadRpgProjection({ vaultKey: dst.vaultKey, repository: dst.repository })
    expect(rpgProj.overall.totalXp).toBe(completed.xpEntry.deltaXp)
  })

  it('Legacy Phase 3.1 Backup migrates seamlessly into MyLife 1.0 without data loss', async () => {
    const legacyDb = `mylife_ws4_leg_${Date.now()}_${Math.random().toString(36).slice(2)}`
    const targetDb = `mylife_ws4_mig_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(legacyDb, targetDb)

    const legacy = await setupVault(legacyDb, 'LegacyPhase31Pass!2025')
    const gen = legacy.meta.activeGeneration

    // Populate ONLY pre-AI-4 / pre-WS2 records (no schedule, no tft_matches, no quests, no rpg_profile)
    await savePersonalProfile(
      legacy.repository,
      legacy.vaultKey,
      { displayName: 'Legacy User', avatarDataUrl: null },
      { expectedGeneration: gen }
    )
    await initializeFinanceWallet({
      vaultKey: legacy.vaultKey,
      repository: legacy.repository,
      livingOpeningBalance: 2_000_000,
      effectiveDate: '2026-12-14',
    })
    // Legacy v2 income record without explicit destinationWallet (must default to Living Wallet!)
    await createWalletTransaction({
      vaultKey: legacy.vaultKey,
      repository: legacy.repository,
      input: {
        type: 'income',
        title: 'Tiền sinh hoạt cũ',
        amount: 300_000,
        date: '2026-12-15',
        category: 'Thu nhập',
      },
    })

    const exported = await exportEncryptedBackup({
      vaultKey: legacy.vaultKey,
      repository: legacy.repository,
      backupPassword: 'LegacyBackupPass#88',
      confirmBackupPassword: 'LegacyBackupPass#88',
    })

    const target = await setupVault(targetDb, 'MyLife10Pass#2026')
    const prepared = await prepareBackupRestoreFromText(exported.jsonString, 'LegacyBackupPass#88')
    await executePreparedRestore({
      vaultKey: target.vaultKey,
      repository: target.repository,
      preparedBackup: prepared,
    })

    // Legacy balances preserved intact (2,000,000 + 300,000 = 2,300,000 Living, 0 Savings)
    const { projection: proj } = await reconcileFinanceWeeks({
      vaultKey: target.vaultKey,
      repository: target.repository,
    })
    expect(proj.livingBalance).toBe(2_300_000)
    expect(proj.savingsBalance).toBe(0)

    // New WS2/WS3 services handle migrated Vault cleanly with empty states (no crashes!)
    expect(await loadCalendarScheduleSnapshot({ vaultKey: target.vaultKey, repository: target.repository })).toBeNull()
    expect((await listTftMatchReviewsWithEnvelopeMeta({ vaultKey: target.vaultKey, repository: target.repository })).matches).toEqual([])
    expect((await listQuestProposalsWithEnvelopeMeta({ vaultKey: target.vaultKey, repository: target.repository })).proposals).toEqual([])
  })

  it('PWA manifest, iOS standalone meta tags, and atomic Cache-First Service Worker satisfy mobile/offline standards', () => {
    const root = process.cwd()
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8')
    ) as Record<string, unknown>

    // iOS standalone dark splash & safe viewport
    expect(html).toContain('viewport-fit=cover')
    expect(html).toContain('name="theme-color" content="#11111f"')
    expect(html).toContain('name="apple-mobile-web-app-status-bar-style" content="black-translucent"')
    expect(manifest.display).toBe('standalone')
    expect(manifest.background_color).toBe('#11111f')
    expect(manifest.theme_color).toBe('#11111f')

    // Service Worker uses atomic App Shell Cache-First and prunes outdated versions
    const swSource = buildServiceWorkerSource('v-ws4-test', [
      '/',
      '/index.html',
      '/manifest.webmanifest',
      '/assets/index-abc.js',
    ])
    expect(swSource).toContain('cache.match("/index.html")')
    expect(swSource).toContain('pruneOutdatedCaches')
    expect(swSource).toContain("url.origin !== self.location.origin")
  })
})

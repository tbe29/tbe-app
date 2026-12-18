import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { computeHabitStats } from '../src/features/habitService'
import {
  countJournalTextStats,
  countTaskBuckets,
  extractUniqueSubjects,
  filterGoals,
  filterJournalEntries,
  filterStudyNotes,
  filterTasks,
  getGoalDeadlineStatus,
  resolveLocalHabitStartKey,
} from '../src/features/moduleFilters'
import {
  APPEARANCE_PREFERENCE_KEY,
  applyAppearancePreferences,
  parseAppearancePreferences,
  readAppearancePreferences,
  readStoredAppearancePreferences,
  resolveUnlockedVaultAppearance,
  saveAppearancePreferences,
  syncVaultAppearanceSettings,
} from '../src/services/appearancePreferences'
import {
  executePreparedRestore,
  exportEncryptedBackup,
  prepareBackupRestoreFromText,
} from '../src/services/backup/backupService'
import {
  clearCalendarScheduleSnapshot,
  loadCalendarScheduleSnapshot,
  sanitizeCalendarEventsForSnapshot,
  saveCalendarScheduleSnapshot,
} from '../src/services/calendarSnapshotService'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import {
  AUTHORITATIVE_MODULE_REGISTRY,
  isModulePermittedForAiContext,
} from '../src/services/validation/moduleRegistry'
import {
  validateCalendarScheduleSnapshot,
  validateRecordPayloadByModule,
} from '../src/services/validation/validators'
import {
  CALENDAR_SNAPSHOT_RECORD_ID,
  type GoalItem,
  type JournalEntry,
  type StudyNote,
  type TaskItem,
} from '../src/types/models'
import { MutationConflictError } from '../src/features/mutationGuard'

function installTestBrowserEnv() {
  const storage = new Map<string, string>()
  const dataset: Record<string, string> = {}
  const style: Record<string, string> = {}
  let themeColorContent = ''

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
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      documentElement: { dataset, style },
      querySelector: (selector: string) =>
        selector === 'meta[name="theme-color"]'
          ? {
              setAttribute: (_name: string, val: string) => {
                themeColorContent = val
              },
            }
          : null,
    },
  })

  return {
    storage,
    dataset,
    style,
    getThemeColor: () => themeColorContent,
  }
}

async function createUnlockedTestVault(dbName: string) {
  const repository = new EncryptedRepository(dbName)
  const { key: vaultKey, canary } = await createVaultCanary('WS2TestPassphrase#2026!')
  const meta = await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey, meta }
}

describe('WS2 — Personal OS Completion Suite', () => {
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

  it('Calendar encrypted offline snapshot saves, loads, strips sensitive extras, clears on disconnect, and survives Backup/Restore', async () => {
    const dbName = `mylife_ws2_cal_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await createUnlockedTestVault(dbName)

    // Module registry marks schedule implemented & validated, while keeping AI vault-reading disabled.
    expect(AUTHORITATIVE_MODULE_REGISTRY.schedule.status).toBe('implemented')
    expect(AUTHORITATIVE_MODULE_REGISTRY.schedule.schemaValidated).toBe(true)
    expect(isModulePermittedForAiContext('schedule')).toBe(false)

    // Sanitizer strips arbitrary extra/token properties and caps text lengths cleanly.
    const dirtyEvent = {
      id: 'evt_1',
      summary: '  Học Giải tích  ',
      location: 'Phòng A201',
      description: 'Should not persist verbose raw description in snapshot',
      access_token: 'SECRET_SHOULD_BE_STRIPPED',
      start: { dateTime: '2026-12-18T08:00:00+07:00' },
      end: { dateTime: '2026-12-18T09:30:00+07:00' },
    }
    const sanitized = sanitizeCalendarEventsForSnapshot([dirtyEvent])
    expect(sanitized).toHaveLength(1)
    expect(Object.keys(sanitized[0]).sort()).toEqual(['end', 'id', 'location', 'start', 'summary'])
    expect(JSON.stringify(sanitized)).not.toContain('SECRET_SHOULD_BE_STRIPPED')

    // Validator strictly rejects any token or unknown field in snapshot payload.
    expect(() =>
      validateCalendarScheduleSnapshot({
        id: CALENDAR_SNAPSHOT_RECORD_ID,
        calendarIds: ['primary'],
        events: sanitized,
        syncedAt: '2026-12-18T07:00:00.000Z',
        updatedAt: '2026-12-18T07:00:00.000Z',
        accessToken: 'ya29.evil',
      })
    ).toThrow(/không được phép/i)

    expect(() =>
      validateRecordPayloadByModule('schedule', 'wrong_id', {
        id: 'wrong_id',
        calendarIds: ['primary'],
        events: [],
        syncedAt: '2026-12-18T07:00:00.000Z',
        updatedAt: '2026-12-18T07:00:00.000Z',
      })
    ).toThrow(/calendar_snapshot_v1/)

    // Save encrypted snapshot into Vault & verify reload reads exact data.
    const saved = await saveCalendarScheduleSnapshot({
      vaultKey,
      repository,
      events: [dirtyEvent],
      calendarIds: ['primary'],
      syncedAt: '2026-12-18T07:00:00.000Z',
      expectedGeneration: meta.activeGeneration,
    })
    expect(saved.events).toHaveLength(1)
    expect(saved.events[0].summary).toBe('Học Giải tích')

    const loaded = await loadCalendarScheduleSnapshot({ vaultKey, repository })
    expect(loaded).not.toBeNull()
    expect(loaded?.syncedAt).toBe('2026-12-18T07:00:00.000Z')
    expect(loaded?.events[0].id).toBe('evt_1')

    // Generation guard blocks stale-generation save.
    await expect(
      saveCalendarScheduleSnapshot({
        vaultKey,
        repository,
        events: [],
        calendarIds: ['primary'],
        expectedGeneration: meta.activeGeneration + 99,
      })
    ).rejects.toThrow(MutationConflictError)

    // Backup & Restore round-trip preserves schedule snapshot seamlessly under Backup Format v1.
    const exported = await exportEncryptedBackup({
      vaultKey,
      repository,
      backupPassword: 'BackupStrongPassword#99',
      confirmBackupPassword: 'BackupStrongPassword#99',
    })
    expect(exported.manifest.backupFormatVersion).toBe(1)

    // Clear snapshot (simulating disconnect), verify deleted, then restore backup and confirm recovery!
    const deleted = await clearCalendarScheduleSnapshot({
      vaultKey,
      repository,
      expectedGeneration: meta.activeGeneration,
    })
    expect(deleted).toBe(true)
    expect(await loadCalendarScheduleSnapshot({ vaultKey, repository })).toBeNull()

    const prepared = await prepareBackupRestoreFromText(
      exported.jsonString,
      'BackupStrongPassword#99'
    )
    await executePreparedRestore({
      vaultKey,
      repository,
      preparedBackup: prepared,
    })

    const restored = await loadCalendarScheduleSnapshot({ vaultKey, repository })
    expect(restored).not.toBeNull()
    expect(restored?.events[0].summary).toBe('Học Giải tích')
  })

  it('Habit streak calculator respects activeDays rest days, pending today, and missed days', () => {
    // 2026-12-18 is Friday (day 5). Scheduled: Mon(1), Wed(3), Fri(5).
    // Mon 2026-12-14 (1), Wed 2026-12-16 (3), Fri 2026-12-18 (5)
    const mwfHabit = {
      activeDays: [1, 3, 5],
      completedDates: ['2026-12-14', '2026-12-16', '2026-12-18'],
    }
    expect(computeHabitStats(mwfHabit, '2026-12-18')).toEqual({
      currentStreak: 3,
      longestStreak: 3,
      totalCompleted: 3,
    })

    // If Friday (today) is not ticked yet, Mon + Wed streak of 2 is still alive!
    const pendingToday = {
      activeDays: [1, 3, 5],
      completedDates: ['2026-12-14', '2026-12-16'],
    }
    expect(computeHabitStats(pendingToday, '2026-12-18')).toEqual({
      currentStreak: 2,
      longestStreak: 2,
      totalCompleted: 2,
    })

    // If Wednesday was missed, current streak on Friday (uncompleted) is 0, longest streak is 1.
    const missedWednesday = {
      activeDays: [1, 3, 5],
      completedDates: ['2026-12-14'],
    }
    expect(computeHabitStats(missedWednesday, '2026-12-18')).toEqual({
      currentStreak: 0,
      longestStreak: 1,
      totalCompleted: 1,
    })

    // Daily habit with an older 4-day streak and a current 2-day streak.
    const dailyHabit = {
      activeDays: [0, 1, 2, 3, 4, 5, 6],
      completedDates: [
        '2026-12-01',
        '2026-12-02',
        '2026-12-03',
        '2026-12-04',
        '2026-12-17',
        '2026-12-18',
      ],
    }
    expect(computeHabitStats(dailyHabit, '2026-12-18')).toEqual({
      currentStreak: 2,
      longestStreak: 4,
      totalCompleted: 6,
    })
  })

  it('Appearance supports violet accent and persists across reload and Vault unlock convergence', async () => {
    const env = installTestBrowserEnv()
    const dbName = `mylife_ws2_app_${Date.now()}_${Math.random().toString(36).slice(2)}`
    createdDbs.push(dbName)
    const { repository, vaultKey, meta } = await createUnlockedTestVault(dbName)

    expect(
      parseAppearancePreferences('{"version":1,"theme":"dark","accent":"violet"}')
    ).toEqual({ theme: 'dark', accent: 'violet' })

    saveAppearancePreferences({ theme: 'dark', accent: 'violet' })
    applyAppearancePreferences(readAppearancePreferences())
    expect(env.dataset.theme).toBe('dark')
    expect(env.dataset.accent).toBe('violet')
    expect(env.getThemeColor()).toBe('#11111f')

    // Sync into Vault app_settings
    const synced = await syncVaultAppearanceSettings({
      repository,
      vaultKey,
      appearance: { theme: 'dark', accent: 'violet' },
      expectedGeneration: meta.activeGeneration,
    })
    expect(synced.changed).toBe(true)
    expect(synced.settings.accentColor).toBe('violet')
    expect(synced.settings.themeMode).toBe('dark')

    // Simulate reload with localStorage cleared (new device/cache cleared) -> restores from Vault!
    window.localStorage.removeItem(APPEARANCE_PREFERENCE_KEY)
    const hydrated = resolveUnlockedVaultAppearance({
      current: readAppearancePreferences(),
      stored: readStoredAppearancePreferences(),
      decryptedTheme: synced.settings.themeMode,
      decryptedAccent: synced.settings.accentColor,
    })
    expect(hydrated).toEqual({
      next: { theme: 'dark', accent: 'violet' },
      shouldPersist: true,
    })

    // Simulate user switching to light/amber locally -> explicit local choice takes precedence on unlock!
    saveAppearancePreferences({ theme: 'light', accent: 'amber' })
    const localWins = resolveUnlockedVaultAppearance({
      current: { theme: 'dark', accent: 'violet' },
      stored: readStoredAppearancePreferences(),
      decryptedTheme: 'dark',
      decryptedAccent: 'violet',
    })
    expect(localWins.next).toEqual({ theme: 'light', accent: 'amber' })
  })

  it('Module filters, search, deadline status, journal counters, and Analytics local date work accurately', () => {
    const tasks: TaskItem[] = [
      {
        id: 't1',
        title: 'Ôn thi Giải tích',
        notes: 'Chương tích phân',
        dueDate: '2026-12-16',
        completed: false,
        createdAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
      },
      {
        id: 't2',
        title: 'Mua sách tiếng Anh',
        dueDate: '2026-12-20',
        completed: false,
        createdAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
      },
      {
        id: 't3',
        title: 'Nộp bài tập',
        dueDate: '2026-12-15',
        completed: true,
        createdAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-15T00:00:00.000Z',
      },
    ]
    expect(countTaskBuckets(tasks, '2026-12-18')).toEqual({
      all: 3,
      active: 2,
      overdue: 1,
      completed: 1,
    })
    expect(
      filterTasks(tasks, { filter: 'overdue', query: '', todayKey: '2026-12-18' }).map((t) => t.id)
    ).toEqual(['t1'])
    expect(
      filterTasks(tasks, { filter: 'all', query: 'tích phân', todayKey: '2026-12-18' }).map((t) => t.id)
    ).toEqual(['t1'])

    const goals: GoalItem[] = [
      {
        id: 'g1',
        title: 'Đạt IELTS 7.5',
        targetDate: '2026-12-22',
        milestones: [
          { id: 'm1', title: 'Listening 8.0', completed: true },
          { id: 'm2', title: 'Writing 7.0', completed: false },
        ],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'g2',
        title: 'Hoàn thành khóa TS',
        targetDate: '2026-12-10',
        milestones: [{ id: 'm3', title: 'Dự án cuối khóa', completed: true }],
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-12-09T00:00:00.000Z',
      },
    ]
    expect(filterGoals(goals, { filter: 'in_progress' }).map((g) => g.id)).toEqual(['g1'])
    expect(filterGoals(goals, { filter: 'completed' }).map((g) => g.id)).toEqual(['g2'])
    expect(getGoalDeadlineStatus('2026-12-22', false, '2026-12-18')).toEqual({
      kind: 'soon',
      daysDelta: 4,
      label: 'Còn 4 ngày',
    })
    expect(getGoalDeadlineStatus('2026-12-15', false, '2026-12-18')?.kind).toBe('overdue')
    expect(getGoalDeadlineStatus('2026-12-10', true, '2026-12-18')).toBeNull()

    const notes: StudyNote[] = [
      {
        id: 'n1',
        title: 'Đạo hàm',
        subject: 'Toán',
        content: 'Quy tắc chuỗi',
        createdAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
      },
      {
        id: 'n2',
        title: 'Từ vựng',
        subject: 'Tiếng Anh',
        content: 'Academic words',
        createdAt: '2026-12-11T00:00:00.000Z',
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
    ]
    expect(extractUniqueSubjects(notes)).toEqual(['Tiếng Anh', 'Toán'])
    expect(filterStudyNotes(notes, { subject: 'Toán', query: 'chuỗi' }).map((n) => n.id)).toEqual([
      'n1',
    ])

    const journals: JournalEntry[] = [
      {
        id: 'j1',
        title: 'Buổi sáng tốt lành',
        content: 'Hôm nay tập trung học rất ổn.',
        createdAt: '2026-12-18T01:00:00.000Z',
        updatedAt: '2026-12-18T01:00:00.000Z',
      },
    ]
    expect(filterJournalEntries(journals, 'tập trung')).toHaveLength(1)
    expect(filterJournalEntries(journals, 'không khớp')).toHaveLength(0)
    const sampleJournalText = '  Xin chào   MyLife 1.0  '
    expect(countJournalTextStats(sampleJournalText)).toEqual({
      words: 4,
      chars: sampleJournalText.length,
    })

    // Local date key formatting produces valid YYYY-MM-DD based on host timezone (never NaN/empty).
    const startKey = resolveLocalHabitStartKey('2026-12-18T00:30:00+07:00')
    expect(startKey).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

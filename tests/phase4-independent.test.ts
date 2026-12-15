import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'

const appearance = await import('../src/services/appearancePreferences.ts')
const { selectHomeWalletBalances } = await import(
  '../src/features/homeFinanceProjection.ts'
)
const {
  calculateFinanceWalletProjection,
  createWalletTransaction,
  getLocalFinanceDate,
  listFinanceRecords,
} = await import('../src/features/financeService.ts')
const { seedSyntheticPhase4Fixture } = await import(
  '../src/testFixtures/syntheticFixtures.ts'
)
const { listTasks } = await import('../src/features/taskService.ts')
const { listGoals } = await import('../src/features/goalService.ts')
const { listHabits } = await import('../src/features/habitService.ts')
const { loadPersonalProfile } = await import(
  '../src/features/settings/profileService.ts'
)
const { listJournalEntries } = await import(
  '../src/features/journal/journalService.ts'
)
const { listStudyNotes } = await import('../src/features/studyNoteService.ts')
const pwaService = await import('../src/services/pwa/pwaService.ts')
const { focusAndScrollField } = await import('../src/utils/focusField.ts')

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, String(value))
    },
    values,
  }
}

let originalWindowDescriptor: PropertyDescriptor | undefined
let originalDocumentDescriptor: PropertyDescriptor | undefined

beforeEach(() => {
  originalWindowDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'window'
  )
  originalDocumentDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'document'
  )
})

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  } else {
    delete (globalThis as Record<string, unknown>).window
  }
  if (originalDocumentDescriptor) {
    Object.defineProperty(globalThis, 'document', originalDocumentDescriptor)
  } else {
    delete (globalThis as Record<string, unknown>).document
  }
})

function attachMemoryWindow() {
  const storage = memoryStorage()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      localStorage: storage,
      crypto: globalThis.crypto,
      btoa: globalThis.btoa,
      atob: globalThis.atob,
    },
  })
  return storage
}

test('appearance validates stored values and safely falls back', () => {
  assert.deepEqual(
    appearance.parseAppearancePreferences(
      '{"version":1,"theme":"light","accent":"sky"}'
    ),
    { theme: 'light', accent: 'sky' }
  )
  for (const raw of [
    null,
    '{',
    '{"version":2,"theme":"light","accent":"sky"}',
    '{"version":1,"theme":"invalid","accent":"sky"}',
    '{"version":1,"theme":"dark","accent":"invalid"}',
  ]) {
    assert.deepEqual(
      appearance.parseAppearancePreferences(raw),
      appearance.DEFAULT_APPEARANCE
    )
  }
})

test('appearance localStorage read/write lifecycle persists only theme and accent', () => {
  const storage = attachMemoryWindow()
  appearance.saveAppearancePreferences({ theme: 'light', accent: 'rose' })
  assert.deepEqual(appearance.readAppearancePreferences(), {
    theme: 'light',
    accent: 'rose',
  })
  const serialized = [...storage.values.values()][0]
  assert.deepEqual(
    Object.keys(JSON.parse(serialized)).sort(),
    ['accent', 'theme', 'version']
  )
  assert.deepEqual(appearance.readAppearancePreferences(), {
    theme: 'light',
    accent: 'rose',
  })
})

test('appearance storage exceptions retain safe defaults and do not throw on save', () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      get localStorage() {
        throw new Error('blocked')
      },
    },
  })
  assert.deepEqual(
    appearance.readAppearancePreferences(),
    appearance.DEFAULT_APPEARANCE
  )
  assert.doesNotThrow(() =>
    appearance.saveAppearancePreferences({ theme: 'dark', accent: 'indigo' })
  )
})

test('appearance is applied synchronously to document root', () => {
  const root = { dataset: {}, style: {} }
  const themeMeta: Record<string, string> = {}
  const fakeMeta = {
    setAttribute(name: string, value: string) {
      themeMeta[name] = value
    },
  }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      documentElement: root,
      querySelector(selector: string) {
        return selector === 'meta[name="theme-color"]' ? fakeMeta : null
      },
    },
  })
  appearance.applyAppearancePreferences({ theme: 'light', accent: 'emerald' })
  assert.deepEqual(root, {
    dataset: { theme: 'light', accent: 'emerald' },
    style: { colorScheme: 'light' },
  })
  assert.equal(themeMeta.content, '#f8fafc')

  appearance.applyAppearancePreferences({ theme: 'dark', accent: 'indigo' })
  assert.equal(themeMeta.content, '#11111f')
})

test('appearance works cleanly when document lacks querySelector', () => {
  const root = { dataset: {}, style: {} }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: { documentElement: root },
  })
  appearance.applyAppearancePreferences({ theme: 'dark', accent: 'rose' })
  assert.deepEqual(root, {
    dataset: { theme: 'dark', accent: 'rose' },
    style: { colorScheme: 'dark' },
  })
})

test('appearance precedence hydrates from Vault when localStorage is empty and preserves newer local choice', () => {
  const storage = attachMemoryWindow()

  // 1. Fresh device (empty localStorage) + Vault decryptedSettings -> hydrates & persists
  const initialResolution = appearance.resolveUnlockedVaultAppearance({
    current: appearance.DEFAULT_APPEARANCE,
    stored: appearance.readStoredAppearancePreferences(),
    decryptedTheme: 'light',
    decryptedAccent: 'emerald',
  })
  assert.deepEqual(initialResolution, {
    next: { theme: 'light', accent: 'emerald' },
    shouldPersist: true,
  })

  // 2. User explicitly chooses dark/rose locally -> old Vault settings must NOT overwrite
  appearance.saveAppearancePreferences({ theme: 'dark', accent: 'rose' })
  assert.ok(storage.getItem(appearance.APPEARANCE_PREFERENCE_KEY))

  const afterUserChange = appearance.resolveUnlockedVaultAppearance({
    current: { theme: 'dark', accent: 'rose' },
    stored: appearance.readStoredAppearancePreferences(),
    decryptedTheme: 'light',
    decryptedAccent: 'emerald',
  })
  assert.deepEqual(afterUserChange, {
    next: { theme: 'dark', accent: 'rose' },
    shouldPersist: false,
  })
})

test('syncVaultAppearanceSettings creates/updates app_settings idempotently and preserves non-appearance fields', async () => {
  attachMemoryWindow()
  const { InMemoryVaultRepository } = await import(
    '../src/testFixtures/inMemoryRepository.ts'
  )
  const { createSyntheticEphemeralKey } = await import(
    '../src/testFixtures/syntheticFixtures.ts'
  )
  const { PBKDF2_ITERATIONS } = await import(
    '../src/services/encryption/cryptoService.ts'
  )
  const repo = new InMemoryVaultRepository()
  const key = await createSyntheticEphemeralKey()
  await repo.initializeVaultMetadata({
    canary: {
      version: 1,
      kdfIterations: PBKDF2_ITERATIONS,
      kdfSalt: 'c3ludGhldGljLXNhbHQ=',
      canaryIv: 'c3ludGhldGljLWl2',
      canaryCiphertext: 'c3ludGhldGljLWNpcGhlcg==',
    },
  })

  // Seed non-default AppSettings fields
  await repo.createEncryptedRecord(key, {
    id: 'app_settings',
    module: 'settings',
    data: {
      id: 'app_settings',
      themeMode: 'light',
      accentColor: 'emerald',
      customAccentHex: '#123456',
      displayDensity: 'compact',
      idleLockMinutes: 15,
      backupReminderDays: 3,
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  })

  const metaBeforeUpdate = await repo.getVaultMetadata()
  const first = await appearance.syncVaultAppearanceSettings({
    repository: repo,
    vaultKey: key,
    appearance: { theme: 'dark', accent: 'rose' },
  })
  assert.equal(first.changed, true)
  assert.equal(first.settings.themeMode, 'dark')
  assert.equal(first.settings.accentColor, 'rose')
  assert.equal(first.settings.idleLockMinutes, 15)
  assert.equal(first.settings.backupReminderDays, 3)
  assert.equal(first.settings.displayDensity, 'compact')
  assert.equal(first.settings.customAccentHex, '#123456')

  const metaAfterUpdate = await repo.getVaultMetadata()
  assert.equal(
    metaAfterUpdate?.currentRevision,
    (metaBeforeUpdate?.currentRevision ?? 0) + 1
  )

  // Calling again with identical values must be a no-op (zero revision bump)
  const second = await appearance.syncVaultAppearanceSettings({
    repository: repo,
    vaultKey: key,
    appearance: { theme: 'dark', accent: 'rose' },
  })
  assert.equal(second.changed, false)
  const metaAfterIdempotent = await repo.getVaultMetadata()
  assert.equal(metaAfterIdempotent?.currentRevision, metaAfterUpdate?.currentRevision)
})

const timestamp = '2026-12-07T10:00:00.000Z'
const init = {
  id: 'finance_wallet_initialization' as const,
  financeModelVersion: 2 as const,
  type: 'wallet_initialization' as const,
  livingOpeningBalance: 0,
  savingsOpeningBalance: 0 as const,
  effectiveDate: '2026-12-07',
  createdAt: timestamp,
  updatedAt: timestamp,
}
const tx = (type: 'income' | 'expense' | 'transfer', amount: number) => ({
  id: `fixture-${type}`,
  financeModelVersion: 2 as const,
  type,
  title: 'fixture',
  amount,
  date: '2026-12-07',
  weekId: '2026-12-07',
  category: 'test',
  createdAt: timestamp,
  updatedAt: timestamp,
})

test('Home selector returns empty for uninitialized Finance', () => {
  assert.equal(selectHomeWalletBalances([], '2026-12-08'), null)
})

test('Home selector returns zero for initialized empty Finance', () => {
  assert.deepEqual(selectHomeWalletBalances([init], '2026-12-08'), {
    living: 0,
    savings: 0,
  })
})

test('Home selector matches existing Finance projection for transactions', () => {
  const records = [
    { ...init, livingOpeningBalance: 500_000 },
    tx('income', 100_000),
    tx('expense', 200_000),
    tx('transfer', 150_000),
  ]
  const home = selectHomeWalletBalances(records, '2026-12-08')
  const direct = calculateFinanceWalletProjection({
    initialization: records[0],
    transactions: records.slice(1),
    today: '2026-12-08',
  })
  assert.deepEqual(home, {
    living: direct.livingBalance,
    savings: direct.savingsBalance,
  })
  assert.deepEqual(home, { living: 250_000, savings: 150_000 })
})

test('InMemoryVaultRepository and synthetic fixtures satisfy schema and Finance projection parity', async () => {
  attachMemoryWindow()
  const bundle = await seedSyntheticPhase4Fixture({
    appSettings: { themeMode: 'dark', accentColor: 'sky' },
  })
  const { repository, vaultKey, expectedBalances } = bundle

  const today = getLocalFinanceDate()
  const financeRecords = await listFinanceRecords({ vaultKey, repository })
  const balances = selectHomeWalletBalances(financeRecords, today)
  assert.deepEqual(balances, expectedBalances)

  // Real financeService mutation updates in-memory repository without touching IndexedDB
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'expense',
      title: 'Cà phê tổng hợp',
      amount: 50_000,
      date: today,
      category: 'Đồ uống',
    },
  })
  const updatedRecords = await listFinanceRecords({ vaultKey, repository })
  assert.deepEqual(selectHomeWalletBalances(updatedRecords, today), {
    living: expectedBalances.living - 50_000,
    savings: expectedBalances.savings,
  })

  // Validate synthetic Profile, Tasks, Goals, Habits, Journal, Study Notes schemas
  const [profile, tasks, goals, habits, journal, notes] = await Promise.all([
    loadPersonalProfile(repository, vaultKey),
    listTasks({ vaultKey, repository }),
    listGoals({ vaultKey, repository }),
    listHabits({ vaultKey, repository }),
    listJournalEntries({ vaultKey, repository }),
    listStudyNotes({ vaultKey, repository }),
  ])
  assert.equal(profile?.displayName, 'Aoi Fixture')
  assert.equal(profile?.avatarDataUrl, null)
  assert.equal(tasks.length, 1)
  assert.equal(goals.length, 1)
  assert.equal(goals[0].milestones.length, 2)
  assert.equal(habits.length, 1)
  assert.equal(journal.length, 1)
  assert.equal(notes.length, 1)
})

test('pwaService exposes update status check and initial applying state safely', async () => {
  const initial = pwaService.getPwaState()
  assert.equal(initial.isApplyingUpdate, false)
  assert.equal(await pwaService.checkForServiceWorkerUpdateStatus(), 'unavailable')
  assert.equal(await pwaService.checkForServiceWorkerUpdate(), false)
})

test('focusAndScrollField respects prefers-reduced-motion', () => {
  const calls: Array<{ behavior?: ScrollBehavior; focused?: boolean }> = []
  let reduceMotion = true
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      matchMedia: () => ({ matches: reduceMotion }),
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      getElementById: (id: string) =>
        id === 'target-field'
          ? {
              scrollIntoView(opts: { behavior?: ScrollBehavior }) {
                calls.push({ behavior: opts.behavior })
              },
              focus() {
                calls.push({ focused: true })
              },
            }
          : null,
    },
  })

  focusAndScrollField('target-field')
  reduceMotion = false
  focusAndScrollField('target-field')
  focusAndScrollField('missing-field')

  assert.deepEqual(calls, [
    { behavior: 'auto' },
    { focused: true },
    { behavior: 'smooth' },
    { focused: true },
  ])
})

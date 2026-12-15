import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'

const { seedSyntheticPhase4Fixture, createSyntheticEphemeralKey } =
  await import('../src/testFixtures/syntheticFixtures.ts')
const { createHabit, listHabits, toggleHabitDate, updateHabit } = await import(
  '../src/features/habitService.ts'
)
const {
  applySavedHabitToTodayList,
  executeHomeUndo,
  readSessionScoped,
} = await import('../src/features/homeUndoService.ts')
const { HomeUndoRejectedError, MutationConflictError } = await import(
  '../src/features/mutationGuard.ts'
)
const { msUntilNextLocalMidnight } = await import(
  '../src/hooks/useLocalClock.ts'
)
const { getLocalDateKey } = await import('../src/utils/dateKey.ts')

let originalWindowDescriptor: PropertyDescriptor | undefined

beforeEach(() => {
  originalWindowDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'window'
  )
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      crypto: globalThis.crypto,
      btoa: globalThis.btoa,
      atob: globalThis.atob,
    },
  })
})

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  } else {
    delete (globalThis as Record<string, unknown>).window
  }
})

test('Habit metadata edit in Settings preserves latest completedDates from repository even when UI snapshot is older', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const created = await createHabit({
    vaultKey,
    repository,
    input: { title: 'Đọc sách', activeDays: [1, 3, 5] },
  })
  const seeded = await updateHabit({
    vaultKey,
    repository,
    habit: created.habit,
    completedDates: ['2026-12-08', '2026-12-10'],
  })

  // Home toggles today via toggleHabitDate after Settings loaded an older snapshot
  await toggleHabitDate({
    vaultKey,
    repository,
    habitId: seeded.habit.id,
    dateKey: '2026-12-11',
    targetCompleted: true,
    expectedUpdatedAt: seeded.habit.updatedAt,
  })

  // Settings edits ONLY title & activeDays using habitId (no completedDates snapshot passed)
  const edited = await updateHabit({
    vaultKey,
    repository,
    habitId: seeded.habit.id,
    input: { title: 'Đọc sách 30 phút', activeDays: [1, 2, 3, 4, 5] },
  })

  assert.equal(edited.habit.title, 'Đọc sách 30 phút')
  assert.deepEqual(edited.habit.activeDays, [1, 2, 3, 4, 5])
  assert.deepEqual(edited.habit.completedDates, [
    '2026-12-08',
    '2026-12-10',
    '2026-12-11',
  ])

  const allHabits = await listHabits({ vaultKey, repository })
  const latest = allHabits.find((h) => h.id === seeded.habit.id)
  assert.deepEqual(latest?.completedDates, [
    '2026-12-08',
    '2026-12-10',
    '2026-12-11',
  ])
})

test('Settings and Home Habit toggle use toggleHabitDate, preserve older dates, and detect stale conflicts', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const created = await createHabit({
    vaultKey,
    repository,
    input: { title: 'Uống đủ nước', activeDays: [0, 1, 2, 3, 4, 5, 6] },
  })
  const seeded = await updateHabit({
    vaultKey,
    repository,
    habitId: created.habit.id,
    completedDates: ['2026-12-01', '2026-12-09'],
  })

  // Home marks 2026-12-11 done
  const homeSaved = await toggleHabitDate({
    vaultKey,
    repository,
    habitId: seeded.habit.id,
    dateKey: '2026-12-11',
    targetCompleted: true,
    expectedUpdatedAt: seeded.habit.updatedAt,
  })

  // Settings tries to toggle with stale updatedAt -> rejected cleanly
  await assert.rejects(
    () =>
      toggleHabitDate({
        vaultKey,
        repository,
        habitId: seeded.habit.id,
        dateKey: '2026-12-11',
        targetCompleted: true,
        expectedUpdatedAt: seeded.habit.updatedAt,
      }),
    MutationConflictError
  )

  // After reloading latest record, Settings unticks 2026-12-11 -> older dates remain untouched
  const reloaded = (await listHabits({ vaultKey, repository })).find(
    (h) => h.id === seeded.habit.id
  )!
  assert.deepEqual(reloaded.completedDates, ['2026-12-01', '2026-12-09', '2026-12-11'])

  const settingsToggled = await toggleHabitDate({
    vaultKey,
    repository,
    habitId: reloaded.id,
    dateKey: '2026-12-11',
    targetCompleted: false,
    expectedUpdatedAt: homeSaved.habit.updatedAt,
  })
  assert.deepEqual(settingsToggled.habit.completedDates, [
    '2026-12-01',
    '2026-12-09',
  ])

  const homeView = applySavedHabitToTodayList(
    [],
    settingsToggled.habit,
    new Date('2026-12-11T12:00:00').getDay()
  )
  assert.deepEqual(homeView[0].completedDates, ['2026-12-01', '2026-12-09'])
})

test('Session-scoped busy/error/Undo state unblocks immediately on generation or key change and rejects old Undo', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const key2 = await createSyntheticEphemeralKey()
  const [habit] = await listHabits({ vaultKey, repository })

  const scopedBusy = { value: true as const, vaultKey, generation: 1 }
  assert.equal(readSessionScoped(scopedBusy, vaultKey, 1), true)
  // Generation bumped in place without unmount -> busy flag immediately clears
  assert.equal(readSessionScoped(scopedBusy, vaultKey, 2), null)
  // Key rotated without unmount -> busy flag & error & Undo immediately clear
  assert.equal(readSessionScoped(scopedBusy, key2, 1), null)
  assert.equal(readSessionScoped(scopedBusy, null, 1), null)

  const toggled = await toggleHabitDate({
    vaultKey,
    repository,
    habitId: habit.id,
    dateKey: '2026-12-11',
    targetCompleted: true,
    expectedUpdatedAt: habit.updatedAt,
  })

  // Undo targeting old generation session must reject without touching repository
  await assert.rejects(
    () =>
      executeHomeUndo({
        vaultKey,
        repository,
        currentGeneration: 2,
        undo: {
          kind: 'habit',
          id: toggled.habit.id,
          title: toggled.habit.title,
          dateKey: '2026-12-11',
          previousDoneOnDate: false,
          nextDoneOnDate: true,
          expectedUpdatedAt: toggled.habit.updatedAt,
          expectedGeneration: 1,
        },
      }),
    HomeUndoRejectedError
  )
})

test('Midnight timer helper schedules cleanly for next local midnight and dateKey tracks local day rollover', () => {
  const beforeMidnight = new Date(2026, 11, 11, 23, 59, 40, 0)
  const delayMs = msUntilNextLocalMidnight(beforeMidnight)
  assert.equal(delayMs, 20_050)

  const afterMidnight = new Date(beforeMidnight.getTime() + delayMs)
  assert.equal(getLocalDateKey(beforeMidnight), '2026-12-11')
  assert.equal(getLocalDateKey(afterMidnight), '2026-12-12')
})

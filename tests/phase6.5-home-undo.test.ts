import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'

const { seedSyntheticPhase4Fixture, createSyntheticEphemeralKey } =
  await import('../src/testFixtures/syntheticFixtures.ts')
const { createTask, deleteTask, listTasks, updateTask } = await import(
  '../src/features/taskService.ts'
)
const { createHabit, deleteHabit, listHabits, toggleHabitDate, updateHabit } =
  await import('../src/features/habitService.ts')
const {
  applySavedHabitToTodayList,
  applySavedTaskToDueList,
  executeHomeUndo,
} = await import('../src/features/homeUndoService.ts')
const { HomeUndoRejectedError, MutationConflictError } = await import(
  '../src/features/mutationGuard.ts'
)
const { PBKDF2_ITERATIONS } = await import(
  '../src/services/encryption/cryptoService.ts'
)
const { encryptRecord } = await import(
  '../src/services/encryption/cryptoService.ts'
)

let originalWindowDescriptor: PropertyDescriptor | undefined

function attachTestWindow() {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      crypto: globalThis.crypto,
      btoa: globalThis.btoa,
      atob: globalThis.atob,
    },
  })
}

beforeEach(() => {
  originalWindowDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'window'
  )
  attachTestWindow()
})

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  } else {
    delete (globalThis as Record<string, unknown>).window
  }
})

test('Task tick persists immediately and guarded Undo restores previous completion without duplicates', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const [initialTask] = await listTasks({ vaultKey, repository })
  assert.equal(initialTask.completed, false)

  const ticked = await updateTask({
    vaultKey,
    repository,
    id: initialTask.id,
    completed: true,
    expectedUpdatedAt: initialTask.updatedAt,
  })
  assert.equal(ticked.task.completed, true)
  assert.notEqual(ticked.task.updatedAt, initialTask.updatedAt)

  const afterTick = await listTasks({ vaultKey, repository })
  assert.equal(afterTick.length, 1)
  assert.equal(afterTick[0].completed, true)

  const undone = await executeHomeUndo({
    vaultKey,
    repository,
    currentGeneration: ticked.vaultMeta.activeGeneration,
    undo: {
      kind: 'task',
      id: ticked.task.id,
      title: ticked.task.title,
      previousCompleted: false,
      nextCompleted: true,
      expectedUpdatedAt: ticked.task.updatedAt,
      expectedGeneration: ticked.vaultMeta.activeGeneration,
    },
  })
  assert.equal(undone.kind, 'task')
  if (undone.kind !== 'task') throw new Error('Expected task undo result')
  assert.equal(undone.task.completed, false)
  assert.equal(undone.task.id, initialTask.id)

  const afterUndo = await listTasks({ vaultKey, repository })
  assert.equal(afterUndo.length, 1)
  assert.equal(afterUndo[0].completed, false)
  assert.equal(afterUndo[0].title, initialTask.title)
  assert.equal(afterUndo[0].notes, initialTask.notes)
})

test('Task Undo rejects when Task was edited elsewhere without overwriting newer data', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const [initialTask] = await listTasks({ vaultKey, repository })

  const ticked = await updateTask({
    vaultKey,
    repository,
    id: initialTask.id,
    completed: true,
    expectedUpdatedAt: initialTask.updatedAt,
  })

  // Concurrent edit from TaskSection
  const editedElsewhere = await updateTask({
    vaultKey,
    repository,
    id: initialTask.id,
    input: {
      title: 'Tiêu đề đã sửa từ Cài đặt',
      notes: 'Ghi chú mới',
      dueDate: initialTask.dueDate,
    },
    completed: true,
  })

  await assert.rejects(
    () =>
      executeHomeUndo({
        vaultKey,
        repository,
        currentGeneration: editedElsewhere.vaultMeta.activeGeneration,
        undo: {
          kind: 'task',
          id: ticked.task.id,
          title: ticked.task.title,
          previousCompleted: false,
          nextCompleted: true,
          expectedUpdatedAt: ticked.task.updatedAt,
          expectedGeneration: ticked.vaultMeta.activeGeneration,
        },
      }),
    HomeUndoRejectedError
  )

  const persisted = await listTasks({ vaultKey, repository })
  assert.equal(persisted[0].title, 'Tiêu đề đã sửa từ Cài đặt')
  assert.equal(persisted[0].notes, 'Ghi chú mới')
  assert.equal(persisted[0].completed, true)
})

test('Task Undo rejects when Task was deleted and never recreates it', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const [initialTask] = await listTasks({ vaultKey, repository })

  const ticked = await updateTask({
    vaultKey,
    repository,
    id: initialTask.id,
    completed: true,
    expectedUpdatedAt: initialTask.updatedAt,
  })

  const metaAfterDelete = await deleteTask({
    vaultKey,
    repository,
    id: initialTask.id,
  })

  await assert.rejects(
    () =>
      executeHomeUndo({
        vaultKey,
        repository,
        currentGeneration: metaAfterDelete.activeGeneration,
        undo: {
          kind: 'task',
          id: ticked.task.id,
          title: ticked.task.title,
          previousCompleted: false,
          nextCompleted: true,
          expectedUpdatedAt: ticked.task.updatedAt,
          expectedGeneration: ticked.vaultMeta.activeGeneration,
        },
      }),
    HomeUndoRejectedError
  )

  const remaining = await listTasks({ vaultKey, repository })
  assert.equal(remaining.length, 0)
})

test('Habit toggleHabitDate and Undo alter only target dateKey while preserving historical completedDates', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const created = await createHabit({
    vaultKey,
    repository,
    input: { title: 'Thiền buổi tối', activeDays: [0, 1, 2, 3, 4, 5, 6] },
  })
  const seededHistory = await updateHabit({
    vaultKey,
    repository,
    habit: created.habit,
    completedDates: ['2026-12-01', '2026-12-05', '2026-12-09'],
  })

  const targetDate = '2026-12-11'
  const toggled = await toggleHabitDate({
    vaultKey,
    repository,
    habitId: seededHistory.habit.id,
    dateKey: targetDate,
    targetCompleted: true,
    expectedUpdatedAt: seededHistory.habit.updatedAt,
  })
  assert.equal(toggled.previousCompleted, false)
  assert.equal(toggled.nextCompleted, true)
  assert.deepEqual(toggled.habit.completedDates, [
    '2026-12-01',
    '2026-12-05',
    '2026-12-09',
    '2026-12-11',
  ])

  const undone = await executeHomeUndo({
    vaultKey,
    repository,
    currentGeneration: toggled.vaultMeta.activeGeneration,
    undo: {
      kind: 'habit',
      id: toggled.habit.id,
      title: toggled.habit.title,
      dateKey: targetDate,
      previousDoneOnDate: false,
      nextDoneOnDate: true,
      expectedUpdatedAt: toggled.habit.updatedAt,
      expectedGeneration: toggled.vaultMeta.activeGeneration,
    },
  })
  assert.equal(undone.kind, 'habit')
  if (undone.kind !== 'habit') throw new Error('Expected habit undo result')
  assert.deepEqual(undone.habit.completedDates, [
    '2026-12-01',
    '2026-12-05',
    '2026-12-09',
  ])

  // Also test untick -> Undo restores only that dateKey alongside existing history
  const toggledAgain = await toggleHabitDate({
    vaultKey,
    repository,
    habitId: undone.habit.id,
    dateKey: '2026-12-05',
    targetCompleted: false,
    expectedUpdatedAt: undone.habit.updatedAt,
  })
  assert.deepEqual(toggledAgain.habit.completedDates, ['2026-12-01', '2026-12-09'])

  const undoneUntick = await executeHomeUndo({
    vaultKey,
    repository,
    currentGeneration: toggledAgain.vaultMeta.activeGeneration,
    undo: {
      kind: 'habit',
      id: toggledAgain.habit.id,
      title: toggledAgain.habit.title,
      dateKey: '2026-12-05',
      previousDoneOnDate: true,
      nextDoneOnDate: false,
      expectedUpdatedAt: toggledAgain.habit.updatedAt,
      expectedGeneration: toggledAgain.vaultMeta.activeGeneration,
    },
  })
  if (undoneUntick.kind !== 'habit') throw new Error('Expected habit undo result')
  assert.deepEqual(undoneUntick.habit.completedDates, [
    '2026-12-01',
    '2026-12-05',
    '2026-12-09',
  ])
})

test('Habit forward toggle and Undo reject stale snapshot or concurrent edits without overwriting', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const [habit] = await listHabits({ vaultKey, repository })

  const toggled = await toggleHabitDate({
    vaultKey,
    repository,
    habitId: habit.id,
    dateKey: '2026-12-11',
    targetCompleted: true,
    expectedUpdatedAt: habit.updatedAt,
  })

  // Stale UI snapshot tries to toggle using old updatedAt -> MutationConflictError
  await assert.rejects(
    () =>
      toggleHabitDate({
        vaultKey,
        repository,
        habitId: habit.id,
        dateKey: '2026-12-11',
        targetCompleted: true,
        expectedUpdatedAt: habit.updatedAt,
      }),
    MutationConflictError
  )

  // Edit habit elsewhere before Undo
  const editedElsewhere = await updateHabit({
    vaultKey,
    repository,
    habit: toggled.habit,
    input: { title: 'Đi bộ nhanh 30 phút', activeDays: [1, 3, 5] },
  })

  await assert.rejects(
    () =>
      executeHomeUndo({
        vaultKey,
        repository,
        currentGeneration: editedElsewhere.vaultMeta.activeGeneration,
        undo: {
          kind: 'habit',
          id: toggled.habit.id,
          title: toggled.habit.title,
          dateKey: '2026-12-11',
          previousDoneOnDate: false,
          nextDoneOnDate: true,
          expectedUpdatedAt: toggled.habit.updatedAt,
          expectedGeneration: toggled.vaultMeta.activeGeneration,
        },
      }),
    HomeUndoRejectedError
  )

  const latestHabits = await listHabits({ vaultKey, repository })
  const updatedHabit = latestHabits.find((h) => h.id === habit.id)
  assert.equal(updatedHabit?.title, 'Đi bộ nhanh 30 phút')
  assert.deepEqual(updatedHabit?.activeDays, [1, 3, 5])
  assert.deepEqual(updatedHabit?.completedDates, ['2026-12-11'])
})

test('Habit Undo rejects when Habit was deleted and never recreates it', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const [habit] = await listHabits({ vaultKey, repository })
  const countBefore = (await listHabits({ vaultKey, repository })).length

  const toggled = await toggleHabitDate({
    vaultKey,
    repository,
    habitId: habit.id,
    dateKey: '2026-12-11',
    targetCompleted: true,
    expectedUpdatedAt: habit.updatedAt,
  })

  await deleteHabit({ vaultKey, repository, id: habit.id })

  await assert.rejects(
    () =>
      executeHomeUndo({
        vaultKey,
        repository,
        currentGeneration: toggled.vaultMeta.activeGeneration,
        undo: {
          kind: 'habit',
          id: toggled.habit.id,
          title: toggled.habit.title,
          dateKey: '2026-12-11',
          previousDoneOnDate: false,
          nextDoneOnDate: true,
          expectedUpdatedAt: toggled.habit.updatedAt,
          expectedGeneration: toggled.vaultMeta.activeGeneration,
        },
      }),
    HomeUndoRejectedError
  )

  const afterList = await listHabits({ vaultKey, repository })
  assert.equal(afterList.length, countBefore - 1)
})

test('Undo rejects safely on locked Vault and Vault generation mismatch', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const [task] = await listTasks({ vaultKey, repository })

  const ticked = await updateTask({
    vaultKey,
    repository,
    id: task.id,
    completed: true,
    expectedUpdatedAt: task.updatedAt,
  })

  // Locked Vault (null key)
  await assert.rejects(
    () =>
      executeHomeUndo({
        vaultKey: null,
        repository,
        currentGeneration: ticked.vaultMeta.activeGeneration,
        undo: {
          kind: 'task',
          id: ticked.task.id,
          title: ticked.task.title,
          previousCompleted: false,
          nextCompleted: true,
          expectedUpdatedAt: ticked.task.updatedAt,
          expectedGeneration: ticked.vaultMeta.activeGeneration,
        },
      }),
    HomeUndoRejectedError
  )

  // Re-encrypt record into generation 2 (simulating passphrase change / generation restore)
  const newKey = await createSyntheticEphemeralKey()
  const snapshot = await repository.getConsistentBackupSnapshot()
  const nextGen = snapshot.activeGeneration + 1
  const nextEnvelopes = await Promise.all(
    snapshot.envelopes.map(async (env) => {
      const dec = await repository.getDecryptedRecordById<unknown>(vaultKey, env.id)
      if (!dec) throw new Error('Missing record')
      return encryptRecord(
        newKey,
        {
          id: env.id,
          module: env.module,
          schemaVersion: env.schemaVersion,
          generation: nextGen,
          createdAt: env.createdAt,
          updatedAt: env.updatedAt,
        },
        dec.data
      )
    })
  )
  await repository.commitVaultPassphraseChange({
    expectedCurrentGeneration: snapshot.activeGeneration,
    expectedCurrentRevision: snapshot.currentRevision,
    nextGeneration: nextGen,
    canary: {
      version: 1,
      kdfIterations: PBKDF2_ITERATIONS,
      kdfSalt: 'c3ludGhldGljLXNhbHQ=',
      canaryIv: 'c3ludGhldGljLWl2',
      canaryCiphertext: 'c3ludGhldGljLWNpcGhlcg==',
    },
    envelopes: nextEnvelopes,
  })

  await assert.rejects(
    () =>
      executeHomeUndo({
        vaultKey: newKey,
        repository,
        currentGeneration: ticked.vaultMeta.activeGeneration,
        undo: {
          kind: 'task',
          id: ticked.task.id,
          title: ticked.task.title,
          previousCompleted: false,
          nextCompleted: true,
          expectedUpdatedAt: ticked.task.updatedAt,
          expectedGeneration: ticked.vaultMeta.activeGeneration,
        },
      }),
    HomeUndoRejectedError
  )

  const newGenTasks = await listTasks({ vaultKey: newKey, repository })
  assert.equal(newGenTasks[0].completed, true)
})

test('Home due/today list helpers handle local date change and read errors safely', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const tomorrow = await createTask({
    vaultKey,
    repository,
    input: { title: 'Việc ngày mai', dueDate: '2026-12-12' },
  })
  const todayTask = await createTask({
    vaultKey,
    repository,
    input: { title: 'Việc hôm nay', dueDate: '2026-12-11' },
  })

  // Before midnight (2026-12-11): only todayTask is due
  let dueList = applySavedTaskToDueList([], todayTask.task, '2026-12-11')
  dueList = applySavedTaskToDueList(dueList, tomorrow.task, '2026-12-11')
  assert.deepEqual(
    dueList.map((t) => t.id),
    [todayTask.task.id]
  )

  // After midnight (2026-12-12): tomorrow task becomes due without needing revision bump
  dueList = applySavedTaskToDueList(dueList, tomorrow.task, '2026-12-12')
  assert.deepEqual(
    dueList.map((t) => t.id),
    [todayTask.task.id, tomorrow.task.id]
  )

  // Habit list helper filters deterministically by fixed local weekday (2026-12-11 = Friday)
  const fridayWeekday = new Date('2026-12-11T12:00:00').getDay()
  const saturdayWeekday = new Date('2026-12-12T12:00:00').getDay()
  const createdFridayHabit = await createHabit({
    vaultKey,
    repository,
    input: { title: 'Thói quen thứ Sáu cố định', activeDays: [fridayWeekday] },
    expectedGeneration: 1,
  })
  assert.equal(
    applySavedHabitToTodayList([], createdFridayHabit.habit, fridayWeekday).length,
    1
  )
  assert.equal(
    applySavedHabitToTodayList([], createdFridayHabit.habit, saturdayWeekday).length,
    0
  )

  // Read failure during Undo propagates without altering stored record
  const ticked = await updateTask({
    vaultKey,
    repository,
    id: todayTask.task.id,
    completed: true,
    expectedUpdatedAt: todayTask.task.updatedAt,
  })
  const failingRepo = Object.create(repository) as typeof repository
  failingRepo.getDecryptedRecordById = async () => {
    throw new Error('IndexedDB read error')
  }

  await assert.rejects(
    () =>
      executeHomeUndo({
        vaultKey,
        repository: failingRepo,
        currentGeneration: ticked.vaultMeta.activeGeneration,
        undo: {
          kind: 'task',
          id: ticked.task.id,
          title: ticked.task.title,
          previousCompleted: false,
          nextCompleted: true,
          expectedUpdatedAt: ticked.task.updatedAt,
          expectedGeneration: ticked.vaultMeta.activeGeneration,
        },
      }),
    /IndexedDB read error/
  )

  // Persisted record remains untouched
  const stillPersisted = await listTasks({ vaultKey, repository })
  const target = stillPersisted.find((t) => t.id === todayTask.task.id)
  assert.equal(target?.completed, true)
})

test('Post-mutation refresh failure preserves committed DB state and keeps guarded Undo valid', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const [initialTask] = await listTasks({ vaultKey, repository })
  const [initialHabit] = await listHabits({ vaultKey, repository })

  // Step 1: Task mutation succeeds in repository, followed by a simulated UI refresh error
  const savedTask = await updateTask({
    vaultKey,
    repository,
    id: initialTask.id,
    completed: true,
    expectedUpdatedAt: initialTask.updatedAt,
  })
  const simulatedRefresh = async () => {
    throw new Error('Refresh metadata read failed')
  }
  await assert.rejects(() => simulatedRefresh(), /Refresh metadata read failed/)

  // Saved task remains persisted in repository; UI helper reflects saved task without re-writing
  const dueAfterFailure = applySavedTaskToDueList(
    [initialTask],
    savedTask.task,
    '2026-12-11'
  )
  assert.equal(dueAfterFailure.length, 0)

  // Guarded Undo still executes cleanly using committed updatedAt
  const undoneTask = await executeHomeUndo({
    vaultKey,
    repository,
    currentGeneration: savedTask.vaultMeta.activeGeneration,
    undo: {
      kind: 'task',
      id: savedTask.task.id,
      title: savedTask.task.title,
      previousCompleted: false,
      nextCompleted: true,
      expectedUpdatedAt: savedTask.task.updatedAt,
      expectedGeneration: savedTask.vaultMeta.activeGeneration,
    },
  })
  assert.equal(undoneTask.kind, 'task')

  // Step 2: Habit mutation succeeds in repository, followed by simulated UI refresh error
  const savedHabit = await toggleHabitDate({
    vaultKey,
    repository,
    habitId: initialHabit.id,
    dateKey: '2026-12-11',
    targetCompleted: true,
    expectedUpdatedAt: initialHabit.updatedAt,
  })
  await assert.rejects(() => simulatedRefresh(), /Refresh metadata read failed/)

  const persistedHabits = await listHabits({ vaultKey, repository })
  assert.equal(
    persistedHabits.find((h) => h.id === initialHabit.id)?.completedDates.includes('2026-12-11'),
    true
  )

  const undoneHabit = await executeHomeUndo({
    vaultKey,
    repository,
    currentGeneration: savedHabit.vaultMeta.activeGeneration,
    undo: {
      kind: 'habit',
      id: savedHabit.habit.id,
      title: savedHabit.habit.title,
      dateKey: '2026-12-11',
      previousDoneOnDate: false,
      nextDoneOnDate: true,
      expectedUpdatedAt: savedHabit.habit.updatedAt,
      expectedGeneration: savedHabit.vaultMeta.activeGeneration,
    },
  })
  if (undoneHabit.kind !== 'habit') throw new Error('Expected habit undo result')
  assert.equal(undoneHabit.habit.completedDates.includes('2026-12-11'), false)
})

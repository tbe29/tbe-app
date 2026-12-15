import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'

const { createVaultCanary, encryptRecord, PBKDF2_ITERATIONS } = await import(
  '../src/services/encryption/cryptoService.ts'
)
const { EncryptedRepository } = await import(
  '../src/services/storage/encryptedRepository.ts'
)
const { closeAllActiveConnections } = await import(
  '../src/services/storage/db.ts'
)
const { InMemoryVaultRepository } = await import(
  '../src/testFixtures/inMemoryRepository.ts'
)
const { createSyntheticEphemeralKey } = await import(
  '../src/testFixtures/syntheticFixtures.ts'
)
const { MutationConflictError, HomeUndoRejectedError } = await import(
  '../src/features/mutationGuard.ts'
)
const {
  createTask,
  deleteTask,
  listTasksWithEnvelopeMeta,
  updateTask,
} = await import('../src/features/taskService.ts')
const {
  createHabit,
  deleteHabit,
  listHabitsWithEnvelopeMeta,
  toggleHabitDate,
  updateHabit,
} = await import('../src/features/habitService.ts')
const { executeHomeUndo } = await import('../src/features/homeUndoService.ts')

let originalWindowDescriptor: PropertyDescriptor | undefined
let originalIdbDescriptor: PropertyDescriptor | undefined
let originalKeyRangeDescriptor: PropertyDescriptor | undefined

function setupBrowserGlobals() {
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
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      crypto: globalThis.crypto,
      btoa: globalThis.btoa,
      atob: globalThis.atob,
      indexedDB: fakeIndexedDB,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
}

async function createIsolatedBackends() {
  const inMemory = new InMemoryVaultRepository()
  const memKey = await createSyntheticEphemeralKey()
  await inMemory.initializeVaultMetadata({
    canary: {
      version: 1,
      kdfIterations: PBKDF2_ITERATIONS,
      kdfSalt: 'c3ludGhldGljLXNhbHQ=',
      canaryIv: 'c3ludGhldGljLWl2',
      canaryCiphertext: 'c3ludGhldGljLWNpcGhlcg==',
    },
  })

  const dbName = `mylife_cas_test_${Math.random().toString(36).slice(2)}`
  const indexedDbRepo = new EncryptedRepository(dbName)
  const { canary, key: idbKey } = await createVaultCanary('Phase69Test#Passphrase')
  await indexedDbRepo.initializeVaultMetadata({ canary })

  return [
    { name: 'InMemoryVaultRepository', repository: inMemory, vaultKey: memKey },
    { name: 'EncryptedRepository(IDB)', repository: indexedDbRepo, vaultKey: idbKey },
  ] as const
}

beforeEach(() => {
  originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  originalIdbDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  originalKeyRangeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange')
  setupBrowserGlobals()
})

afterEach(async () => {
  await closeAllActiveConnections()
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  } else {
    delete (globalThis as Record<string, unknown>).window
  }
  if (originalIdbDescriptor) {
    Object.defineProperty(globalThis, 'indexedDB', originalIdbDescriptor)
  } else {
    delete (globalThis as Record<string, unknown>).indexedDB
  }
  if (originalKeyRangeDescriptor) {
    Object.defineProperty(globalThis, 'IDBKeyRange', originalKeyRangeDescriptor)
  } else {
    delete (globalThis as Record<string, unknown>).IDBKeyRange
  }
})

test('Repository CAS: InMemoryVaultRepository and EncryptedRepository share identical Update/Delete CAS semantics', async () => {
  const backends = await createIsolatedBackends()

  for (const { repository, vaultKey } of backends) {
    const created = await createTask({
      vaultKey,
      repository,
      input: { title: 'CAS Base', dueDate: '2026-12-11' },
    })
    const initialRevision = created.vaultMeta.currentRevision

    // 1. Update with matching expectedEnvelopeUpdatedAt succeeds
    const updated1 = await updateTask({
      vaultKey,
      repository,
      id: created.task.id,
      completed: true,
      expectedUpdatedAt: created.task.updatedAt,
      expectedEnvelopeUpdatedAt: created.envelopeUpdatedAt,
    })
    assert.equal(updated1.vaultMeta.currentRevision, initialRevision + 1)
    assert.notEqual(updated1.envelopeUpdatedAt, created.envelopeUpdatedAt)

    // 2. Update with stale expectedEnvelopeUpdatedAt is rejected cleanly
    await assert.rejects(
      () =>
        repository.updateEncryptedRecord(vaultKey, {
          id: created.task.id,
          module: 'tasks',
          schemaVersion: 1,
          data: { ...created.task, title: 'Ghi đè sai phiên bản' },
          expectedEnvelopeUpdatedAt: created.envelopeUpdatedAt,
        }),
      MutationConflictError
    )
    const metaAfterFailedUpdate = await repository.getVaultMetadata()
    assert.equal(metaAfterFailedUpdate?.currentRevision, initialRevision + 1)

    // 3. Two valid sequential updates succeed
    const updated2 = await updateTask({
      vaultKey,
      repository,
      id: created.task.id,
      completed: false,
      expectedUpdatedAt: updated1.task.updatedAt,
      expectedEnvelopeUpdatedAt: updated1.envelopeUpdatedAt,
    })
    assert.equal(updated2.task.completed, false)

    // 4. Delete with stale expectedEnvelopeUpdatedAt is rejected inside TX and preserves record
    await assert.rejects(
      () =>
        repository.deleteRecord(created.task.id, {
          expectedModule: 'tasks',
          expectedEnvelopeUpdatedAt: created.envelopeUpdatedAt,
        }),
      MutationConflictError
    )
    const stillExists = await repository.getEnvelopeById(created.task.id)
    assert.ok(stillExists)

    // 5. Delete with matching expectedEnvelopeUpdatedAt succeeds
    const deletedMeta = await repository.deleteRecord(created.task.id, {
      expectedModule: 'tasks',
      expectedEnvelopeUpdatedAt: updated2.envelopeUpdatedAt,
    })
    assert.equal(deletedMeta.currentRevision, updated2.vaultMeta.currentRevision + 1)
    assert.equal(await repository.getEnvelopeById(created.task.id), null)
  }
})

test('Repository CAS: concurrent Promise.all writers reading same version allow exactly 1 winner and reject the loser', async () => {
  const backends = await createIsolatedBackends()

  for (const { repository, vaultKey } of backends) {
    const created = await createTask({
      vaultKey,
      repository,
      input: { title: 'Race Task', dueDate: '2026-12-11' },
    })

    const results = await Promise.allSettled([
      updateTask({
        vaultKey,
        repository,
        id: created.task.id,
        input: { title: 'Tab A thắng', dueDate: '2026-12-11' },
        completed: true,
        expectedUpdatedAt: created.task.updatedAt,
        expectedEnvelopeUpdatedAt: created.envelopeUpdatedAt,
      }),
      updateTask({
        vaultKey,
        repository,
        id: created.task.id,
        input: { title: 'Tab B thua', dueDate: '2026-12-11' },
        completed: false,
        expectedUpdatedAt: created.task.updatedAt,
        expectedEnvelopeUpdatedAt: created.envelopeUpdatedAt,
      }),
    ])

    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    assert.equal(fulfilled.length, 1)
    assert.equal(rejected.length, 1)
    assert.ok(rejected[0].reason instanceof MutationConflictError)

    const { tasks } = await listTasksWithEnvelopeMeta({ vaultKey, repository })
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].title, fulfilled[0].value.task.title)
  }
})

test('EncryptedRepository transaction aborts cleanly on CAS mismatch or module mismatch without bumping revision', async () => {
  const [, idbBackend] = await createIsolatedBackends()
  const { repository, vaultKey } = idbBackend

  const created = await createTask({
    vaultKey,
    repository,
    input: { title: 'Abort Check', dueDate: '2026-12-11' },
  })
  const env = await repository.getEnvelopeById(created.task.id)
  assert.ok(env)

  await assert.rejects(
    () =>
      repository.updateEnvelope(env, {
        expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
      }),
    MutationConflictError
  )
  await assert.rejects(
    () => repository.updateEnvelope({ ...env, module: 'habits' }),
    /module/i
  )

  const meta = await repository.getVaultMetadata()
  assert.equal(meta?.currentRevision, created.vaultMeta.currentRevision)
})

test('Task CAS: concurrent delete, update after delete, delete after update, and Undo conflict/delete/generation', async () => {
  const backends = await createIsolatedBackends()

  for (const { repository, vaultKey } of backends) {
    const created = await createTask({
      vaultKey,
      repository,
      input: { title: 'Task A', dueDate: '2026-12-11' },
    })

    // Concurrent delete vs update on same initial version -> only 1 succeeds
    const deleteVsUpdate = await Promise.allSettled([
      deleteTask({
        vaultKey,
        repository,
        id: created.task.id,
        expectedEnvelopeUpdatedAt: created.envelopeUpdatedAt,
      }),
      updateTask({
        vaultKey,
        repository,
        id: created.task.id,
        completed: true,
        expectedUpdatedAt: created.task.updatedAt,
        expectedEnvelopeUpdatedAt: created.envelopeUpdatedAt,
      }),
    ])
    assert.equal(deleteVsUpdate.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(deleteVsUpdate.filter((r) => r.status === 'rejected').length, 1)

    // Fresh task: delete after update with stale envelope version fails cleanly
    const t2 = await createTask({
      vaultKey,
      repository,
      input: { title: 'Task B', dueDate: '2026-12-11' },
    })
    const t2Ticked = await updateTask({
      vaultKey,
      repository,
      id: t2.task.id,
      completed: true,
      expectedUpdatedAt: t2.task.updatedAt,
      expectedEnvelopeUpdatedAt: t2.envelopeUpdatedAt,
    })

    await assert.rejects(
      () =>
        deleteTask({
          vaultKey,
          repository,
          id: t2.task.id,
          expectedEnvelopeUpdatedAt: t2.envelopeUpdatedAt,
        }),
      MutationConflictError
    )

    // Undo after another tab updated Task B rejects cleanly
    const t2EditedOtherTab = await updateTask({
      vaultKey,
      repository,
      id: t2.task.id,
      input: { title: 'Task B edited elsewhere', dueDate: '2026-12-11' },
      completed: true,
      expectedUpdatedAt: t2Ticked.task.updatedAt,
      expectedEnvelopeUpdatedAt: t2Ticked.envelopeUpdatedAt,
    })
    await assert.rejects(
      () =>
        executeHomeUndo({
          vaultKey,
          repository,
          currentGeneration: t2EditedOtherTab.vaultMeta.activeGeneration,
          undo: {
            kind: 'task',
            id: t2.task.id,
            title: t2.task.title,
            previousCompleted: false,
            nextCompleted: true,
            expectedUpdatedAt: t2Ticked.task.updatedAt,
            expectedEnvelopeUpdatedAt: t2Ticked.envelopeUpdatedAt,
            expectedGeneration: t2Ticked.vaultMeta.activeGeneration,
          },
        }),
      HomeUndoRejectedError
    )

    // Delete with latest version succeeds; Undo or Update afterward rejects and never recreates
    await deleteTask({
      vaultKey,
      repository,
      id: t2.task.id,
      expectedEnvelopeUpdatedAt: t2EditedOtherTab.envelopeUpdatedAt,
    })
    await assert.rejects(
      () =>
        updateTask({
          vaultKey,
          repository,
          id: t2.task.id,
          completed: false,
        }),
      /Không tìm thấy công việc/
    )
    await assert.rejects(
      () =>
        executeHomeUndo({
          vaultKey,
          repository,
          currentGeneration: t2EditedOtherTab.vaultMeta.activeGeneration,
          undo: {
            kind: 'task',
            id: t2.task.id,
            title: t2.task.title,
            previousCompleted: false,
            nextCompleted: true,
            expectedUpdatedAt: t2Ticked.task.updatedAt,
            expectedEnvelopeUpdatedAt: t2Ticked.envelopeUpdatedAt,
            expectedGeneration: t2Ticked.vaultMeta.activeGeneration,
          },
        }),
      HomeUndoRejectedError
    )
    const { tasks } = await listTasksWithEnvelopeMeta({ vaultKey, repository })
    assert.equal(tasks.some((item) => item.id === t2.task.id), false)

    // Generation switch during in-flight / before Undo rejects cleanly without writing to gen 2
    const t3 = await createTask({
      vaultKey,
      repository,
      input: { title: 'Gen Switch Task', dueDate: '2026-12-11' },
    })
    const t3Ticked = await updateTask({
      vaultKey,
      repository,
      id: t3.task.id,
      completed: true,
      expectedUpdatedAt: t3.task.updatedAt,
      expectedEnvelopeUpdatedAt: t3.envelopeUpdatedAt,
    })
    const nextKey = await createSyntheticEphemeralKey()
    const snapshot = await repository.getConsistentBackupSnapshot()
    const nextGen = snapshot.activeGeneration + 1
    const nextEnvelopes = await Promise.all(
      snapshot.envelopes.map(async (env) => {
        const dec = await repository.getDecryptedRecordById<unknown>(vaultKey, env.id)
        assert.ok(dec)
        return encryptRecord(
          nextKey,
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
          vaultKey: nextKey,
          repository,
          currentGeneration: t3Ticked.vaultMeta.activeGeneration,
          undo: {
            kind: 'task',
            id: t3.task.id,
            title: t3.task.title,
            previousCompleted: false,
            nextCompleted: true,
            expectedUpdatedAt: t3Ticked.task.updatedAt,
            expectedEnvelopeUpdatedAt: t3Ticked.envelopeUpdatedAt,
            expectedGeneration: t3Ticked.vaultMeta.activeGeneration,
          },
        }),
      HomeUndoRejectedError
    )
  }
})

test('Habit CAS: concurrent same-day, different-day, metadata edit, delete, Undo, and Home-Settings parity', async () => {
  const backends = await createIsolatedBackends()

  for (const { repository, vaultKey } of backends) {
    const created = await createHabit({
      vaultKey,
      repository,
      input: { title: 'Thiền định', activeDays: [0, 1, 2, 3, 4, 5, 6] },
    })
    const seeded = await updateHabit({
      vaultKey,
      repository,
      habitId: created.habit.id,
      completedDates: ['2026-12-08'],
      expectedEnvelopeUpdatedAt: created.envelopeUpdatedAt,
    })

    // 1. Concurrent toggle same day -> 1 winner, 1 MutationConflictError
    const sameDayRace = await Promise.allSettled([
      toggleHabitDate({
        vaultKey,
        repository,
        habitId: seeded.habit.id,
        dateKey: '2026-12-11',
        targetCompleted: true,
        expectedUpdatedAt: seeded.habit.updatedAt,
        expectedEnvelopeUpdatedAt: seeded.envelopeUpdatedAt,
      }),
      toggleHabitDate({
        vaultKey,
        repository,
        habitId: seeded.habit.id,
        dateKey: '2026-12-11',
        targetCompleted: true,
        expectedUpdatedAt: seeded.habit.updatedAt,
        expectedEnvelopeUpdatedAt: seeded.envelopeUpdatedAt,
      }),
    ])
    assert.equal(sameDayRace.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(sameDayRace.filter((r) => r.status === 'rejected').length, 1)
    const sameDayWinner = sameDayRace.find((r) => r.status === 'fulfilled')!
    assert.deepEqual(sameDayWinner.value.habit.completedDates, ['2026-12-08', '2026-12-11'])

    // 2. Concurrent toggle different days from same snapshot -> loser rejected, winner preserved; reload + sequential preserves both
    const diffDayRace = await Promise.allSettled([
      toggleHabitDate({
        vaultKey,
        repository,
        habitId: seeded.habit.id,
        dateKey: '2026-12-09',
        targetCompleted: true,
        expectedUpdatedAt: sameDayWinner.value.habit.updatedAt,
        expectedEnvelopeUpdatedAt: sameDayWinner.value.envelopeUpdatedAt,
      }),
      toggleHabitDate({
        vaultKey,
        repository,
        habitId: seeded.habit.id,
        dateKey: '2026-12-10',
        targetCompleted: true,
        expectedUpdatedAt: sameDayWinner.value.habit.updatedAt,
        expectedEnvelopeUpdatedAt: sameDayWinner.value.envelopeUpdatedAt,
      }),
    ])
    assert.equal(diffDayRace.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(diffDayRace.filter((r) => r.status === 'rejected').length, 1)
    const diffDayWinner = diffDayRace.find((r) => r.status === 'fulfilled')!.value

    // Sequential metadata edit preserves newest completedDates
    const metadataUpdated = await updateHabit({
      vaultKey,
      repository,
      habitId: seeded.habit.id,
      input: { title: 'Thiền định 15p', activeDays: [1, 2, 3, 4, 5, 6, 0] },
    })
    assert.deepEqual(metadataUpdated.habit.completedDates, diffDayWinner.habit.completedDates)

    // 3. Concurrent edit metadata and toggle -> 1 succeeds, 1 conflicts without losing completedDates
    const editVsToggle = await Promise.allSettled([
      updateHabit({
        vaultKey,
        repository,
        habitId: seeded.habit.id,
        input: { title: 'Thiền định 20p', activeDays: [0, 1, 2, 3, 4, 5, 6] },
        expectedUpdatedAt: metadataUpdated.habit.updatedAt,
        expectedEnvelopeUpdatedAt: metadataUpdated.envelopeUpdatedAt,
      }),
      toggleHabitDate({
        vaultKey,
        repository,
        habitId: seeded.habit.id,
        dateKey: '2026-12-07',
        targetCompleted: true,
        expectedUpdatedAt: metadataUpdated.habit.updatedAt,
        expectedEnvelopeUpdatedAt: metadataUpdated.envelopeUpdatedAt,
      }),
    ])
    assert.equal(editVsToggle.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(editVsToggle.filter((r) => r.status === 'rejected').length, 1)
    const afterEditVsToggle = await listHabitsWithEnvelopeMeta({ vaultKey, repository })
    assert.ok(afterEditVsToggle.habits[0].completedDates.includes('2026-12-08'))
    assert.ok(afterEditVsToggle.habits[0].completedDates.includes('2026-12-11'))

    // 4. Undo rejected when newer history exists (does not overwrite newer completedDates)
    const latestHabit = afterEditVsToggle.habits[0]
    const latestEnvAt = afterEditVsToggle.envelopeUpdatedAtById[latestHabit.id]
    const newTick = await toggleHabitDate({
      vaultKey,
      repository,
      habitId: latestHabit.id,
      dateKey: '2026-12-06',
      targetCompleted: true,
      expectedUpdatedAt: latestHabit.updatedAt,
      expectedEnvelopeUpdatedAt: latestEnvAt,
    })
    const anotherDateTick = await toggleHabitDate({
      vaultKey,
      repository,
      habitId: latestHabit.id,
      dateKey: '2026-12-05',
      targetCompleted: true,
      expectedUpdatedAt: newTick.habit.updatedAt,
      expectedEnvelopeUpdatedAt: newTick.envelopeUpdatedAt,
    })
    await assert.rejects(
      () =>
        executeHomeUndo({
          vaultKey,
          repository,
          currentGeneration: anotherDateTick.vaultMeta.activeGeneration,
          undo: {
            kind: 'habit',
            id: latestHabit.id,
            title: latestHabit.title,
            dateKey: '2026-12-06',
            previousDoneOnDate: false,
            nextDoneOnDate: true,
            expectedUpdatedAt: newTick.habit.updatedAt,
            expectedEnvelopeUpdatedAt: newTick.envelopeUpdatedAt,
            expectedGeneration: newTick.vaultMeta.activeGeneration,
          },
        }),
      HomeUndoRejectedError
    )

    // 5. Concurrent delete vs toggle on same version -> only 1 succeeds, history preserved if toggle wins
    const beforeDeleteRace = await listHabitsWithEnvelopeMeta({ vaultKey, repository })
    const hRace = beforeDeleteRace.habits[0]
    const hRaceEnv = beforeDeleteRace.envelopeUpdatedAtById[hRace.id]
    const deleteVsToggle = await Promise.allSettled([
      deleteHabit({
        vaultKey,
        repository,
        id: hRace.id,
        expectedEnvelopeUpdatedAt: hRaceEnv,
      }),
      toggleHabitDate({
        vaultKey,
        repository,
        habitId: hRace.id,
        dateKey: '2026-12-04',
        targetCompleted: true,
        expectedUpdatedAt: hRace.updatedAt,
        expectedEnvelopeUpdatedAt: hRaceEnv,
      }),
    ])
    assert.equal(deleteVsToggle.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(deleteVsToggle.filter((r) => r.status === 'rejected').length, 1)

    // Home and Settings listHabitsWithEnvelopeMeta read identical authoritative state
    const viewHome = await listHabitsWithEnvelopeMeta({ vaultKey, repository })
    const viewSettings = await listHabitsWithEnvelopeMeta({ vaultKey, repository })
    assert.deepEqual(viewHome, viewSettings)
  }
})

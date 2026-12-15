import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'

const { createVaultCanary, encryptRecord } = await import(
  '../src/services/encryption/cryptoService.ts'
)
const { changeVaultPassphrase } = await import(
  '../src/services/encryption/vaultPassphraseService.ts'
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

const OLD_PASSPHRASE = 'Phase611#OldPassphrase'
const NEW_PASSPHRASE = 'Phase611#NewPassphrase'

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
  const { canary: memCanary, key: memKey } = await createVaultCanary(OLD_PASSPHRASE)
  await inMemory.initializeVaultMetadata({ canary: memCanary })

  const dbName = `mylife_gen_guard_${Math.random().toString(36).slice(2)}`
  const indexedDbRepo = new EncryptedRepository(dbName)
  const { canary: idbCanary, key: idbKey } = await createVaultCanary(OLD_PASSPHRASE)
  await indexedDbRepo.initializeVaultMetadata({ canary: idbCanary })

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
    delete (globalThis as { window?: unknown }).window
  }
  if (originalIdbDescriptor) {
    Object.defineProperty(globalThis, 'indexedDB', originalIdbDescriptor)
  } else {
    delete (globalThis as { indexedDB?: unknown }).indexedDB
  }
  if (originalKeyRangeDescriptor) {
    Object.defineProperty(globalThis, 'IDBKeyRange', originalKeyRangeDescriptor)
  } else {
    delete (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange
  }
})

test('Repository Generation Guard: InMemory and EncryptedRepository reject update/delete with stale expectedGeneration without mutating gen 2 or revision', async () => {
  for (const backend of await createIsolatedBackends()) {
    const createdTask = await createTask({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      input: { title: 'Keep me across gen 2', notes: 'notes', dueDate: '2026-12-12' },
    })

    const switched = await changeVaultPassphrase(
      backend.repository,
      OLD_PASSPHRASE,
      NEW_PASSPHRASE
    )
    assert.equal(switched.vaultMeta.activeGeneration, 2, `${backend.name}: generation 2 active`)
    const revAfterSwitch = switched.vaultMeta.currentRevision

    // Even when passed exact gen-2 envelopeUpdatedAt, stale expectedGeneration=1 must be rejected atomically!
    await assert.rejects(
      () =>
        backend.repository.deleteRecord(createdTask.task.id, {
          expectedModule: 'tasks',
          expectedEnvelopeUpdatedAt: createdTask.envelopeUpdatedAt,
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: deleteRecord with expectedGeneration=1 must reject`
    )

    await assert.rejects(
      () =>
        backend.repository.updateEncryptedRecord(backend.vaultKey, {
          id: createdTask.task.id,
          module: 'tasks',
          schemaVersion: 1,
          data: { ...createdTask.task, completed: true },
          expectedEnvelopeUpdatedAt: createdTask.envelopeUpdatedAt,
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: updateEncryptedRecord with expectedGeneration=1 must reject`
    )

    const metaAfterRejected = await backend.repository.getVaultMetadata()
    assert.equal(metaAfterRejected?.activeGeneration, 2)
    assert.equal(
      metaAfterRejected?.currentRevision,
      revAfterSwitch,
      `${backend.name}: rejected mutations must not bump currentRevision`
    )

    // Gen 2 record must still be intact and readable using key 2
    const loadedGen2 = await listTasksWithEnvelopeMeta({
      vaultKey: switched.newKey,
      repository: backend.repository,
    })
    assert.equal(loadedGen2.tasks.length, 1)
    assert.equal(loadedGen2.tasks[0]?.title, 'Keep me across gen 2')
    assert.equal(loadedGen2.tasks[0]?.completed, false)

    // Mutation with current expectedGeneration=2 succeeds cleanly
    const updatedGen2 = await updateTask({
      vaultKey: switched.newKey,
      repository: backend.repository,
      id: createdTask.task.id,
      completed: true,
      expectedEnvelopeUpdatedAt: loadedGen2.envelopeUpdatedAtById[createdTask.task.id],
      expectedGeneration: 2,
    })
    assert.equal(updatedGen2.task.completed, true)
    assert.equal(updatedGen2.vaultMeta.activeGeneration, 2)

    await deleteTask({
      vaultKey: switched.newKey,
      repository: backend.repository,
      id: createdTask.task.id,
      expectedEnvelopeUpdatedAt: updatedGen2.envelopeUpdatedAt,
      expectedGeneration: 2,
    })
    const afterDelete = await listTasksWithEnvelopeMeta({
      vaultKey: switched.newKey,
      repository: backend.repository,
    })
    assert.equal(afterDelete.tasks.length, 0)
  }
})

test('HIGH #1 Reproduction (s8): stale Tab B holding gen-1 key/version cannot delete or mutate gen-2 Task or Habit after Tab A passphrase change', async () => {
  for (const backend of await createIsolatedBackends()) {
    const taskRes = await createTask({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      input: { title: 'Vital Task', notes: 'Keep safe', dueDate: '2026-12-12' },
    })
    const habitRes = await createHabit({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      input: { title: 'Vital Habit', activeDays: [0, 1, 2, 3, 4, 5, 6] },
    })
    const habitToggled = await toggleHabitDate({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      habitId: habitRes.habit.id,
      dateKey: '2026-12-11',
      targetCompleted: true,
      expectedEnvelopeUpdatedAt: habitRes.envelopeUpdatedAt,
      expectedGeneration: 1,
    })

    // Tab B loaded snapshot at generation 1
    const tabBTaskEnvelopeAt = taskRes.envelopeUpdatedAt
    const tabBHabitEnvelopeAt = habitToggled.envelopeUpdatedAt
    const tabBGeneration = 1

    // Tab A switches passphrase -> activeGeneration moves from 1 -> 2 while keeping record envelope updatedAt identical!
    const { newKey: key2, vaultMeta: gen2Meta } = await changeVaultPassphrase(
      backend.repository,
      OLD_PASSPHRASE,
      NEW_PASSPHRASE
    )
    assert.equal(gen2Meta.activeGeneration, 2)

    // Verify metadata updatedAt stayed identical in gen 2 (the exact root cause of HIGH #1)
    const gen2TaskEnv = await backend.repository.getEnvelopeById(taskRes.task.id)
    assert.equal(gen2TaskEnv?.generation, 2)
    assert.equal(gen2TaskEnv?.updatedAt, tabBTaskEnvelopeAt)

    // All stale Tab B service calls MUST fail with MutationConflictError
    await assert.rejects(
      () =>
        deleteTask({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: taskRes.task.id,
          expectedEnvelopeUpdatedAt: tabBTaskEnvelopeAt,
          expectedGeneration: tabBGeneration,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: stale deleteTask must reject`
    )

    await assert.rejects(
      () =>
        deleteHabit({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: habitRes.habit.id,
          expectedEnvelopeUpdatedAt: tabBHabitEnvelopeAt,
          expectedGeneration: tabBGeneration,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: stale deleteHabit must reject`
    )

    await assert.rejects(
      () =>
        updateTask({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: taskRes.task.id,
          completed: true,
          expectedUpdatedAt: taskRes.task.updatedAt,
          expectedEnvelopeUpdatedAt: tabBTaskEnvelopeAt,
          expectedGeneration: tabBGeneration,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: stale updateTask must reject`
    )

    await assert.rejects(
      () =>
        updateHabit({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          habitId: habitRes.habit.id,
          input: { title: 'Overwritten', activeDays: [1] },
          expectedGeneration: tabBGeneration,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: stale updateHabit must reject`
    )

    await assert.rejects(
      () =>
        toggleHabitDate({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          habitId: habitRes.habit.id,
          dateKey: '2026-12-10',
          targetCompleted: true,
          expectedEnvelopeUpdatedAt: tabBHabitEnvelopeAt,
          expectedGeneration: tabBGeneration,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: stale toggleHabitDate must reject`
    )

    // Verify all generation 2 records remain completely intact
    const tasksAfter = await listTasksWithEnvelopeMeta({
      vaultKey: key2,
      repository: backend.repository,
    })
    assert.equal(tasksAfter.tasks.length, 1)
    assert.equal(tasksAfter.tasks[0]?.title, 'Vital Task')
    assert.equal(tasksAfter.tasks[0]?.completed, false)

    const habitsAfter = await listHabitsWithEnvelopeMeta({
      vaultKey: key2,
      repository: backend.repository,
    })
    assert.equal(habitsAfter.habits.length, 1)
    assert.equal(habitsAfter.habits[0]?.title, 'Vital Habit')
    assert.deepEqual(habitsAfter.habits[0]?.completedDates, ['2026-12-11'])
  }
})

test('EncryptedRepository atomic in-tx check aborts updateEnvelope when generation changes after encryptRecord (TOCTOU during async WebCrypto)', async () => {
  const dbName = `mylife_tx_race_${Math.random().toString(36).slice(2)}`
  const repo = new EncryptedRepository(dbName)
  const { canary, key } = await createVaultCanary(OLD_PASSPHRASE)
  await repo.initializeVaultMetadata({ canary })

  const created = await createTask({
    vaultKey: key,
    repository: repo,
    input: { title: 'Race target' },
  })
  const existingEnv = await repo.getEnvelopeById(created.task.id)
  assert.ok(existingEnv)

  // Encrypt candidate while generation is 1
  const candidateEnv = await encryptRecord(
    key,
    {
      id: existingEnv.id,
      module: 'tasks',
      schemaVersion: 1,
      generation: 1,
      createdAt: existingEnv.createdAt,
      updatedAt: new Date(Date.parse(existingEnv.updatedAt) + 50).toISOString(),
    },
    { ...created.task, completed: true }
  )

  // Another tab bumps activeGeneration 1 -> 2 BEFORE updateEnvelope commits
  const switched = await changeVaultPassphrase(repo, OLD_PASSPHRASE, NEW_PASSPHRASE)
  const revAtGen2 = switched.vaultMeta.currentRevision

  // updateEnvelope with expectedGeneration=1 must throw MutationConflictError inside tx
  await assert.rejects(
    () =>
      repo.updateEnvelope(candidateEnv, {
        expectedUpdatedAt: existingEnv.updatedAt,
        expectedGeneration: 1,
      }),
    (err) => err instanceof MutationConflictError
  )

  // Even if candidate had generation=2 hypothetically, expectedGeneration=1 must still reject atomically!
  const gen2Envelope = await repo.getEnvelopeById(created.task.id)
  assert.ok(gen2Envelope)
  await assert.rejects(
    () =>
      repo.updateEnvelope(
        { ...gen2Envelope },
        {
          expectedUpdatedAt: gen2Envelope.updatedAt,
          expectedGeneration: 1,
        }
      ),
    (err) => err instanceof MutationConflictError
  )

  const meta = await repo.getVaultMetadata()
  assert.equal(meta?.activeGeneration, 2)
  assert.equal(meta?.currentRevision, revAtGen2)
})

test('Generation Restore transition & Home Undo: stale expectedGeneration rejects restore-era delete and Home Undo', async () => {
  for (const backend of await createIsolatedBackends()) {
    const taskRes = await createTask({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      input: { title: 'Before Restore' },
    })
    const toggledTask = await updateTask({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      id: taskRes.task.id,
      completed: true,
      expectedEnvelopeUpdatedAt: taskRes.envelopeUpdatedAt,
      expectedGeneration: 1,
    })

    // Simulate generation restore (1 -> 2) keeping same key (typical restore into unlocked vault)
    const meta1 = await backend.repository.getVaultMetadata()
    assert.ok(meta1)
    const restoredTask = { ...toggledTask.task, title: 'Restored Task' }
    const restoredEnv = await encryptRecord(
      backend.vaultKey,
      {
        id: restoredTask.id,
        module: 'tasks',
        schemaVersion: 1,
        generation: 2,
        createdAt: restoredTask.createdAt,
        updatedAt: toggledTask.envelopeUpdatedAt,
      },
      restoredTask
    )
    await backend.repository.commitGenerationRestore({
      expectedCurrentGeneration: 1,
      expectedCurrentRevision: meta1.currentRevision,
      nextGeneration: 2,
      envelopes: [restoredEnv],
    })

    // Even when using the SAME Vault key and matching envelope updatedAt, old expectedGeneration=1 must be rejected!
    await assert.rejects(
      () =>
        deleteTask({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: taskRes.task.id,
          expectedEnvelopeUpdatedAt: toggledTask.envelopeUpdatedAt,
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: stale deleteTask after restore must reject`
    )

    // Home Undo expecting generation 1 must reject cleanly (both when currentGeneration is 2 or stale 1)
    await assert.rejects(
      () =>
        executeHomeUndo({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          currentGeneration: 1,
          undo: {
            kind: 'task',
            id: taskRes.task.id,
            title: restoredTask.title,
            previousCompleted: false,
            nextCompleted: true,
            expectedUpdatedAt: toggledTask.task.updatedAt,
            expectedEnvelopeUpdatedAt: toggledTask.envelopeUpdatedAt,
            expectedGeneration: 1,
          },
        }),
      (err) => err instanceof HomeUndoRejectedError,
      `${backend.name}: stale Home Undo must reject`
    )

    const loaded = await listTasksWithEnvelopeMeta({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
    })
    assert.equal(loaded.tasks.length, 1)
    assert.equal(loaded.tasks[0]?.title, 'Restored Task')
    assert.equal(loaded.tasks[0]?.completed, true)
  }
})

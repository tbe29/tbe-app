import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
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
const { MutationConflictError } = await import(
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
const {
  createGoal,
  deleteGoal,
  listGoalsWithEnvelopeMeta,
  updateGoal,
} = await import('../src/features/goalService.ts')
const {
  createStudyNote,
  deleteStudyNote,
  listStudyNotesWithEnvelopeMeta,
  updateStudyNote,
} = await import('../src/features/studyNoteService.ts')
const {
  createJournalEntry,
  deleteJournalEntry,
  listJournalEntriesWithEnvelopeMeta,
  updateJournalEntry,
} = await import('../src/features/journal/journalService.ts')
const {
  loadPersonalProfileWithEnvelopeMeta,
  savePersonalProfile,
} = await import('../src/features/settings/profileService.ts')
const { syncVaultAppearanceSettings } = await import(
  '../src/services/appearancePreferences.ts'
)

let originalWindowDescriptor: PropertyDescriptor | undefined
let originalIdbDescriptor: PropertyDescriptor | undefined
let originalKeyRangeDescriptor: PropertyDescriptor | undefined

const PASS_1 = 'Phase613#OldPass1!'
const PASS_2 = 'Phase613#NewPass2!'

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
  const { canary: memCanary, key: memKey } = await createVaultCanary(PASS_1)
  await inMemory.initializeVaultMetadata({ canary: memCanary })

  const dbName = `mylife_create_guard_${Math.random().toString(36).slice(2)}`
  const indexedDbRepo = new EncryptedRepository(dbName)
  const { canary: idbCanary, key: idbKey } = await createVaultCanary(PASS_1)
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

test('Creation Generation Guard: stale Tab B (gen 1) cannot create Task/Habit encrypted with old key after Passphrase change or Restore', async () => {
  for (const backend of await createIsolatedBackends()) {
    const initialTask = await createTask({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      input: { title: 'Seeded Task Gen 1', dueDate: '2026-12-12' },
      expectedGeneration: 1,
    })

    // Tab A swaps passphrase (gen 1 -> gen 2)
    const { newKey: key2, vaultMeta: metaGen2 } = await changeVaultPassphrase(
      backend.repository,
      PASS_1,
      PASS_2
    )
    assert.equal(metaGen2.activeGeneration, 2)
    const revAtGen2 = metaGen2.currentRevision

    // Stale Tab B holding key1 + expectedGeneration=1 attempts createTask & createHabit
    await assert.rejects(
      () =>
        createTask({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          input: { title: 'Poison Task With Old Key' },
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: stale createTask after passphrase switch must throw MutationConflictError`
    )

    await assert.rejects(
      () =>
        createHabit({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          input: { title: 'Poison Habit With Old Key', activeDays: [1, 3, 5] },
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError,
      `${backend.name}: stale createHabit after passphrase switch must throw MutationConflictError`
    )

    // Verify revision & gen 2 records are completely clean (no key1-encrypted poison record)
    const metaAfterReject = await backend.repository.getVaultMetadata()
    assert.equal(metaAfterReject?.currentRevision, revAtGen2)
    const gen2Tasks = await listTasksWithEnvelopeMeta({
      vaultKey: key2,
      repository: backend.repository,
    })
    const gen2Habits = await listHabitsWithEnvelopeMeta({
      vaultKey: key2,
      repository: backend.repository,
    })
    assert.equal(gen2Tasks.tasks.length, 1)
    assert.equal(gen2Habits.habits.length, 0)

    // Tab B re-unlocks using key2 / gen 2 -> createTask & createHabit succeed cleanly
    const createdTaskGen2 = await createTask({
      vaultKey: key2,
      repository: backend.repository,
      input: { title: 'Clean Gen 2 Task' },
      expectedGeneration: 2,
    })
    const createdHabitGen2 = await createHabit({
      vaultKey: key2,
      repository: backend.repository,
      input: { title: 'Clean Gen 2 Habit', activeDays: [0, 1, 2, 3, 4, 5, 6] },
      expectedGeneration: 2,
    })
    assert.equal(createdTaskGen2.vaultMeta.activeGeneration, 2)
    assert.equal(createdHabitGen2.vaultMeta.activeGeneration, 2)

    // Simulate Restore (gen 2 -> gen 3) keeping same key2
    const latestGen2Meta = await backend.repository.getVaultMetadata()
    assert.ok(latestGen2Meta)
    const seededEnv3 = await encryptRecord(
      key2,
      {
        id: initialTask.task.id,
        module: 'tasks',
        schemaVersion: 1,
        generation: 3,
        createdAt: initialTask.task.createdAt,
        updatedAt: initialTask.envelopeUpdatedAt,
      },
      initialTask.task
    )
    const metaGen3 = await backend.repository.commitGenerationRestore({
      expectedCurrentGeneration: 2,
      expectedCurrentRevision: latestGen2Meta.currentRevision,
      nextGeneration: 3,
      envelopes: [seededEnv3],
    })
    assert.equal(metaGen3.activeGeneration, 3)

    // Stale expectedGeneration=2 (even with matching key2!) must reject createTask & createHabit
    await assert.rejects(
      () =>
        createTask({
          vaultKey: key2,
          repository: backend.repository,
          input: { title: 'Stale Gen 2 Task' },
          expectedGeneration: 2,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        createHabit({
          vaultKey: key2,
          repository: backend.repository,
          input: { title: 'Stale Gen 2 Habit', activeDays: [1] },
          expectedGeneration: 2,
        }),
      (err) => err instanceof MutationConflictError
    )

    // Only restored task exists in gen 3, and currentRevision remained untouched by rejected creates
    const metaAfterRestoreRejects = await backend.repository.getVaultMetadata()
    assert.equal(metaAfterRestoreRejects?.currentRevision, metaGen3.currentRevision)
    const gen3Tasks = await listTasksWithEnvelopeMeta({
      vaultKey: key2,
      repository: backend.repository,
    })
    assert.equal(gen3Tasks.tasks.length, 1)
    assert.equal(gen3Tasks.tasks[0]?.title, 'Seeded Task Gen 1')
  }
})

test('EncryptedRepository atomic in-tx check aborts insertEnvelope on race between encryptRecord and commit (Promise.all)', async () => {
  const dbName = `mylife_create_race_${Math.random().toString(36).slice(2)}`
  const repo = new EncryptedRepository(dbName)
  const { canary, key } = await createVaultCanary(PASS_1)
  await repo.initializeVaultMetadata({ canary })

  // Pre-encrypt candidate record in gen 1 before generation moves 1 -> 2
  const preEncryptedEnv1 = await encryptRecord(
    key,
    {
      id: 'tsk_race_insert',
      module: 'tasks',
      schemaVersion: 1,
      generation: 1,
      createdAt: '2026-12-11T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
    },
    {
      id: 'tsk_race_insert',
      title: 'Race create task',
      completed: false,
      createdAt: '2026-12-11T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
    }
  )

  const switched = await changeVaultPassphrase(repo, PASS_1, PASS_2)
  assert.equal(switched.vaultMeta.activeGeneration, 2)
  const revGen2 = switched.vaultMeta.currentRevision

  // Stale insertEnvelope MUST reject with MutationConflictError and leave gen 2 intact
  await assert.rejects(
    () => repo.insertEnvelope(preEncryptedEnv1, { expectedGeneration: 1 }),
    (err) => err instanceof MutationConflictError
  )

  // Concurrent Promise.all: passphrase switch vs createTask(expectedGeneration: 2)
  // Whichever commits second MUST reject cleanly without corrupting activeGeneration or revision.
  const [switchRes, createRes] = await Promise.allSettled([
    changeVaultPassphrase(repo, PASS_2, 'Phase613#ThirdPass3!'),
    createTask({
      vaultKey: switched.newKey,
      repository: repo,
      input: { title: 'Concurrent Create' },
      expectedGeneration: 2,
    }),
  ])

  const finalMeta = await repo.getVaultMetadata()
  assert.ok(finalMeta)
  if (createRes.status === 'fulfilled' && switchRes.status === 'rejected') {
    assert.equal(createRes.value.vaultMeta.activeGeneration, 2)
    assert.equal(finalMeta.activeGeneration, 2)
    assert.equal(finalMeta.currentRevision, revGen2 + 1)
    const loadedGen2 = await listTasksWithEnvelopeMeta({
      vaultKey: switched.newKey,
      repository: repo,
    })
    assert.equal(loadedGen2.tasks.some((t) => t.title === 'Concurrent Create'), true)
  } else if (switchRes.status === 'fulfilled' && createRes.status === 'rejected') {
    assert.ok(createRes.reason instanceof MutationConflictError)
    assert.equal(finalMeta.activeGeneration, 3)
    const loadedGen3 = await listTasksWithEnvelopeMeta({
      vaultKey: switchRes.value.newKey,
      repository: repo,
    })
    assert.equal(loadedGen3.tasks.some((t) => t.title === 'Concurrent Create'), false)
  } else {
    assert.fail(
      `Unexpected concurrent race outcome: switch=${switchRes.status}, create=${createRes.status}`
    )
  }
})

test('LOW #2 Guard Enforcement: invalid/explicit-undefined expectedGeneration rejects and all src/ Task & Habit callers provide expectedGeneration', async () => {
  const repo = new InMemoryVaultRepository()
  const { canary, key } = await createVaultCanary(PASS_1)
  await repo.initializeVaultMetadata({ canary })
  const createdTask = await createTask({
    vaultKey: key,
    repository: repo,
    input: { title: 'Guard task' },
    expectedGeneration: 1,
  })
  const createdHabit = await createHabit({
    vaultKey: key,
    repository: repo,
    input: { title: 'Guard habit', activeDays: [1] },
    expectedGeneration: 1,
  })

  for (const invalidGen of [undefined, 0, -1, 1.5, Number.NaN] as Array<number>) {
    await assert.rejects(() =>
      createTask({ vaultKey: key, repository: repo, input: { title: 'X' }, expectedGeneration: invalidGen })
    )
    await assert.rejects(() =>
      updateTask({ vaultKey: key, repository: repo, id: createdTask.task.id, completed: true, expectedGeneration: invalidGen })
    )
    await assert.rejects(() =>
      deleteTask({ vaultKey: key, repository: repo, id: createdTask.task.id, expectedGeneration: invalidGen })
    )
    await assert.rejects(() =>
      createHabit({ vaultKey: key, repository: repo, input: { title: 'X', activeDays: [1] }, expectedGeneration: invalidGen })
    )
    await assert.rejects(() =>
      updateHabit({ vaultKey: key, repository: repo, habitId: createdHabit.habit.id, input: { title: 'Y', activeDays: [2] }, expectedGeneration: invalidGen })
    )
    await assert.rejects(() =>
      toggleHabitDate({ vaultKey: key, repository: repo, habitId: createdHabit.habit.id, dateKey: '2026-12-11', expectedGeneration: invalidGen })
    )
    await assert.rejects(() =>
      deleteHabit({ vaultKey: key, repository: repo, id: createdHabit.habit.id, expectedGeneration: invalidGen })
    )
  }

  // Static audit check across src/: every caller of Task/Habit services must explicitly pass expectedGeneration
  function extractBraceBlock(source: string, openBraceIdx: number): string {
    let depth = 0
    for (let i = openBraceIdx; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1
      else if (source[i] === '}') {
        depth -= 1
        if (depth === 0) return source.slice(openBraceIdx, i + 1)
      }
    }
    return source.slice(openBraceIdx)
  }

  const callerFiles = [
    path.resolve('src/features/TaskSection.tsx'),
    path.resolve('src/features/HabitSection.tsx'),
    path.resolve('src/features/DashboardSection.tsx'),
    path.resolve('src/features/homeUndoService.ts'),
    path.resolve('src/testFixtures/syntheticFixtures.ts'),
  ]
  for (const filePath of callerFiles) {
    const text = fs.readFileSync(filePath, 'utf8')
    const callMatches = [
      ...text.matchAll(
        /\b(createTask|updateTask|deleteTask|createHabit|updateHabit|toggleHabitDate|deleteHabit)\s*\(\{/g
      ),
    ]
    assert.ok(callMatches.length > 0, `Expected Task/Habit calls in ${filePath}`)
    for (const m of callMatches) {
      const openBraceIdx = (m.index ?? 0) + m[0].length - 1
      const callArgBlock = extractBraceBlock(text, openBraceIdx)
      assert.ok(
        callArgBlock.includes('expectedGeneration'),
        `${path.basename(filePath)}: call to ${m[1]} must pass expectedGeneration`
      )
    }
  }
})

test('LOW #3 Modules (Goal, StudyNote, Journal, Profile, Appearance): CAS & generation guard protect create/update/delete', async () => {
  for (const backend of await createIsolatedBackends()) {
    const goal1 = await createGoal({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      input: { title: 'Goal 1', milestones: [] },
      expectedGeneration: 1,
    })
    const note1 = await createStudyNote({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      input: { title: 'Note 1', content: 'Body 1' },
      expectedGeneration: 1,
    })
    const entry1 = await createJournalEntry({
      vaultKey: backend.vaultKey,
      repository: backend.repository,
      input: { title: 'Journal 1', content: 'Dear diary' },
      expectedGeneration: 1,
    })
    await savePersonalProfile(
      backend.repository,
      backend.vaultKey,
      { displayName: 'Alice', avatarDataUrl: null },
      { expectedGeneration: 1 }
    )
    const profileMeta1 = await loadPersonalProfileWithEnvelopeMeta(
      backend.repository,
      backend.vaultKey
    )
    assert.ok(profileMeta1.envelopeUpdatedAt)

    await syncVaultAppearanceSettings({
      repository: backend.repository,
      vaultKey: backend.vaultKey,
      appearance: { theme: 'dark', accent: 'indigo' },
      expectedGeneration: 1,
    })

    // Same-generation CAS conflict test on Goal, StudyNote, Journal, Profile
    await assert.rejects(
      () =>
        updateGoal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: goal1.goal.id,
          input: { title: 'Stale Goal', milestones: [] },
          expectedEnvelopeUpdatedAt: '1999-01-01T00:00:00.000Z',
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        updateStudyNote({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: note1.note.id,
          input: { title: 'Stale Note', content: 'X' },
          expectedEnvelopeUpdatedAt: '1999-01-01T00:00:00.000Z',
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        updateJournalEntry({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          input: { id: entry1.entry.id, title: 'Stale', content: 'X' },
          expectedEnvelopeUpdatedAt: '1999-01-01T00:00:00.000Z',
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        savePersonalProfile(
          backend.repository,
          backend.vaultKey,
          { displayName: 'Stale Alice', avatarDataUrl: null },
          {
            expectedEnvelopeUpdatedAt: '1999-01-01T00:00:00.000Z',
            expectedGeneration: 1,
          }
        ),
      (err) => err instanceof MutationConflictError
    )

    // Passphrase swap gen 1 -> gen 2
    const { newKey: key2 } = await changeVaultPassphrase(
      backend.repository,
      PASS_1,
      PASS_2
    )

    // All stale gen-1 creates/updates/deletes MUST throw MutationConflictError without touching gen 2
    await assert.rejects(
      () =>
        createGoal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          input: { title: 'Bad Goal', milestones: [] },
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        deleteGoal({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: goal1.goal.id,
          expectedEnvelopeUpdatedAt: goal1.envelopeUpdatedAt,
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        createStudyNote({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          input: { title: 'Bad Note', content: 'Bad' },
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        deleteStudyNote({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: note1.note.id,
          expectedEnvelopeUpdatedAt: note1.envelopeUpdatedAt,
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        createJournalEntry({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          input: { title: 'Bad Journal', content: 'Bad' },
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        deleteJournalEntry({
          vaultKey: backend.vaultKey,
          repository: backend.repository,
          id: entry1.entry.id,
          expectedEnvelopeUpdatedAt: entry1.envelopeUpdatedAt,
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        savePersonalProfile(
          backend.repository,
          backend.vaultKey,
          { displayName: 'Bad Profile', avatarDataUrl: null },
          {
            expectedEnvelopeUpdatedAt: profileMeta1.envelopeUpdatedAt,
            expectedGeneration: 1,
          }
        ),
      (err) => err instanceof MutationConflictError
    )
    await assert.rejects(
      () =>
        syncVaultAppearanceSettings({
          repository: backend.repository,
          vaultKey: backend.vaultKey,
          appearance: { theme: 'light', accent: 'rose' },
          expectedGeneration: 1,
        }),
      (err) => err instanceof MutationConflictError
    )

    // Verify all gen 2 data remains 100% intact and readable with key2
    const gen2Goals = await listGoalsWithEnvelopeMeta({
      vaultKey: key2,
      repository: backend.repository,
    })
    const gen2Notes = await listStudyNotesWithEnvelopeMeta({
      vaultKey: key2,
      repository: backend.repository,
    })
    const gen2Entries = await listJournalEntriesWithEnvelopeMeta({
      vaultKey: key2,
      repository: backend.repository,
    })
    const gen2Profile = await loadPersonalProfileWithEnvelopeMeta(
      backend.repository,
      key2
    )
    assert.equal(gen2Goals.goals.length, 1)
    assert.equal(gen2Notes.notes.length, 1)
    assert.equal(gen2Entries.entries.length, 1)
    assert.equal(gen2Profile.profile?.displayName, 'Alice')

    // Valid gen 2 update works cleanly
    const updatedGoal2 = await updateGoal({
      vaultKey: key2,
      repository: backend.repository,
      id: goal1.goal.id,
      input: { title: 'Goal Gen 2 Updated', milestones: [] },
      expectedEnvelopeUpdatedAt: gen2Goals.envelopeUpdatedAtById[goal1.goal.id],
      expectedGeneration: 2,
    })
    assert.equal(updatedGoal2.goal.title, 'Goal Gen 2 Updated')
  }
})

import { beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { AI_CLOUD_WORKSPACE_ENABLED } from '../src/services/aiSync/featureFlag.ts'
import {
  buildLocalProjectionEnvelope,
  ProjectionPolicyError,
} from '../src/services/aiSync/projectionBuilder.ts'
import {
  AiSyncCoordinator,
  type SyncTransportClient,
} from '../src/services/aiSync/syncCoordinator.ts'
import type { CloudPullQuestItem } from '../src/services/aiSync/syncTypes.ts'
import {
  applyCloudQuestProposalsToVault,
  type LocalSyncRegistry,
} from '../src/services/aiSync/syncValidator.ts'
import { createStudyNote, listStudyNotes } from '../src/features/studyNoteService.ts'
import { deleteTask, listTasks, updateTask } from '../src/features/taskService.ts'
import { PBKDF2_ITERATIONS } from '../src/services/encryption/cryptoService.ts'
import { seedSyntheticPhase4Fixture } from '../src/testFixtures/syntheticFixtures.ts'

beforeEach(() => {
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

test('Phase AI-2.1 Client: feature flag defaults OFF, blocks Finance/Journal, and enforces Study Notes metadata-only vs per-note opt-in', async () => {
  assert.equal(AI_CLOUD_WORKSPACE_ENABLED, false)

  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const extraStudy = await createStudyNote({
    vaultKey,
    repository,
    input: {
      title: 'Opted-in Study Note',
      subject: 'Hệ điều hành',
      content: 'Nội dung học tập được chọn chia sẻ riêng.',
    },
    expectedGeneration: 1,
  })

  // Feature flag OFF blocks default execution unless explicitly enabled in isolated test harness
  await assert.rejects(
    () =>
      buildLocalProjectionEnvelope({
        vaultKey,
        repository,
        deviceId: 'dev_test',
        syncEpoch: 1,
        grantedScopes: ['tasks'],
        syntheticOnlyFixture: true,
      }),
    ProjectionPolicyError
  )

  // Hard block Finance and Journal in ProjectionBuilder
  await assert.rejects(
    () =>
      buildLocalProjectionEnvelope({
        vaultKey,
        repository,
        deviceId: 'dev_test',
        syncEpoch: 1,
        grantedScopes: ['tasks', 'finance'],
        syntheticOnlyFixture: true,
        allowWhenFeatureFlagOff: true,
      }),
    ProjectionPolicyError
  )
  await assert.rejects(
    () =>
      buildLocalProjectionEnvelope({
        vaultKey,
        repository,
        deviceId: 'dev_test',
        syncEpoch: 1,
        grantedScopes: ['journal'],
        syntheticOnlyFixture: true,
        allowWhenFeatureFlagOff: true,
      }),
    ProjectionPolicyError
  )

  // Study Notes: default metadata-only, opt-in per specific noteId
  const envelope = await buildLocalProjectionEnvelope({
    vaultKey,
    repository,
    deviceId: 'dev_test',
    syncEpoch: 1,
    grantedScopes: ['profile', 'tasks', 'goals', 'habits', 'study_notes', 'progress'],
    studyNoteContentOptInIds: [extraStudy.note.id],
    syntheticOnlyFixture: true,
    allowWhenFeatureFlagOff: true,
  })

  const serialized = JSON.stringify(envelope)
  assert.ok(!serialized.includes('1100000'))
  assert.ok(!serialized.includes('825000'))
  assert.ok(!serialized.includes('Nhật ký fixture'))
  assert.ok(!serialized.includes('Ghi chú tổng hợp trong bộ nhớ RAM'))

  const allNotes = await listStudyNotes({ vaultKey, repository })
  assert.equal(allNotes.length, 2)
  const nonOptIn = envelope.studyNotes.find((n) => n.noteId !== extraStudy.note.id)!
  const optIn = envelope.studyNotes.find((n) => n.noteId === extraStudy.note.id)!
  assert.equal(nonOptIn.contentOptIn, false)
  assert.equal(nonOptIn.content, undefined)
  assert.ok(nonOptIn.noteTitle.length > 0 && nonOptIn.subjectName.length > 0)
  assert.equal(optIn.contentOptIn, true)
  assert.equal(optIn.content, 'Nội dung học tập được chọn chia sẻ riêng.')
})

test('Phase AI-2.1 Client: CAS conflict preserves newer Local Vault, tombstone prevents resurrection, and duplicate Quest is idempotent', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const initialTasks = await listTasks({ vaultKey, repository })
  const targetTask = initialTasks[0]

  // User modifies targetTask locally while offline
  const editedLocally = await updateTask({
    vaultKey,
    repository,
    id: targetTask.id,
    input: { title: 'User edited locally offline', dueDate: targetTask.dueDate },
    completed: false,
    expectedGeneration: 1,
  })

  const registry: LocalSyncRegistry = {
    syncedQuestToLocalId: {},
    tombstoneTaskIds: new Set(['tsk_deleted_earlier']),
    lastAppliedCloudSeq: 0,
  }

  const pullItems: CloudPullQuestItem[] = [
    // 1. New AI L2 Quest
    {
      questId: 'qst_new_1',
      idempotencyKey: 'idem_q_1',
      cloudSeq: 1,
      agentSource: 'quest_master',
      actionKind: 'create_quest',
      guardLevel: 'L2',
      targetLocalId: null,
      expectedBaseUpdatedAt: null,
      expectedVaultGeneration: 1,
      syncStatus: 'pending_pull',
      questPayload: {
        title: 'AI Synthetic Study Quest',
        category: 'study',
        difficulty: 'medium',
        estMinutes: 25,
        reason: 'Synthetic study plan',
      },
    },
    // 2. Stale update targeting task edited locally -> CAS conflict MUST preserve Local Vault
    {
      questId: 'qst_conflict_2',
      idempotencyKey: 'idem_q_2',
      cloudSeq: 2,
      agentSource: 'life_agent',
      actionKind: 'propose_task_update',
      guardLevel: 'L2',
      targetLocalId: targetTask.id,
      expectedBaseUpdatedAt: targetTask.updatedAt, // stale!
      expectedVaultGeneration: 1,
      syncStatus: 'pending_pull',
      questPayload: {
        title: 'Cloud tries to overwrite local edit',
        category: 'life',
        difficulty: 'easy',
        estMinutes: 15,
        reason: 'Outdated plan',
      },
    },
    // 3. Tombstone target -> MUST NOT resurrect
    {
      questId: 'qst_tomb_3',
      idempotencyKey: 'idem_q_3',
      cloudSeq: 3,
      agentSource: 'quest_master',
      actionKind: 'propose_task_update',
      guardLevel: 'L2',
      targetLocalId: 'tsk_deleted_earlier',
      expectedBaseUpdatedAt: '2026-12-10T00:00:00.000Z',
      expectedVaultGeneration: 1,
      syncStatus: 'pending_pull',
      questPayload: {
        title: 'Do not resurrect deleted task',
        category: 'life',
        difficulty: 'easy',
        estMinutes: 10,
        reason: 'Deleted tombstone check',
      },
    },
  ]

  const applied = await applyCloudQuestProposalsToVault({
    vaultKey,
    repository,
    expectedGeneration: 1,
    grantedScopes: ['tasks'],
    items: pullItems,
    registry,
    allowAutoCreateL2Quests: true,
    allowWhenFeatureFlagOff: true,
  })

  assert.deepEqual(
    applied.outcomes.map((o) => [o.questId, o.outcome]),
    [
      ['qst_new_1', 'synced'],
      ['qst_conflict_2', 'conflict'],
      ['qst_tomb_3', 'rejected_deleted_locally'],
    ]
  )

  const tasksAfter = await listTasks({ vaultKey, repository })
  // Original task preserved with user's local title
  assert.equal(tasksAfter.find((t) => t.id === targetTask.id)?.title, editedLocally.task.title)
  // No deleted task resurrected
  assert.equal(tasksAfter.find((t) => t.id === 'tsk_deleted_earlier'), undefined)

  // Re-applying qst_new_1 is idempotent (no duplicate task created)
  const dupRun = await applyCloudQuestProposalsToVault({
    vaultKey,
    repository,
    expectedGeneration: 1,
    grantedScopes: ['tasks'],
    items: [pullItems[0]],
    registry,
    allowAutoCreateL2Quests: true,
    allowWhenFeatureFlagOff: true,
  })
  assert.equal(dupRun.outcomes[0].outcome, 'synced')
  const tasksAfterDup = await listTasks({ vaultKey, repository })
  assert.equal(tasksAfterDup.length, tasksAfter.length)

  // Deleting the synced quest task locally adds tombstone protection against subsequent replays
  const createdId = registry.syncedQuestToLocalId['qst_new_1']
  await deleteTask({ vaultKey, repository, id: createdId, expectedGeneration: 1 })
  registry.tombstoneTaskIds.add(createdId)
  const afterLocalDelete = await applyCloudQuestProposalsToVault({
    vaultKey,
    repository,
    expectedGeneration: 1,
    grantedScopes: ['tasks'],
    items: [pullItems[0]],
    registry,
    allowAutoCreateL2Quests: true,
    allowWhenFeatureFlagOff: true,
  })
  assert.equal(afterLocalDelete.outcomes[0].outcome, 'rejected_deleted_locally')

  // Generation bump (passphrase change / restore) blocks old generation proposals cleanly
  await repository.commitVaultPassphraseChange({
    expectedCurrentGeneration: 1,
    expectedCurrentRevision: (await repository.getVaultMetadata())!.currentRevision,
    nextGeneration: 2,
    canary: {
      version: 1,
      kdfIterations: PBKDF2_ITERATIONS,
      kdfSalt: 'c3ludGhldGljLXNhbHQ=',
      canaryIv: 'c3ludGhldGljLWl2',
      canaryCiphertext: 'c3ludGhldGljLWNpcGhlcg==',
    },
    envelopes: (await repository.getConsistentBackupSnapshot()).envelopes,
  })
  const genMismatch = await applyCloudQuestProposalsToVault({
    vaultKey,
    repository,
    expectedGeneration: 2,
    grantedScopes: ['tasks'],
    items: [
      {
        ...pullItems[0],
        questId: 'qst_gen1_stale',
        expectedVaultGeneration: 1,
      },
    ],
    registry,
    allowAutoCreateL2Quests: true,
    allowWhenFeatureFlagOff: true,
  })
  assert.equal(genMismatch.outcomes[0].outcome, 'conflict')
})

test('Phase AI-2.1 SyncCoordinator: handles flaky network retries, interrupted ack recovery, concurrent sync coalescing & local-only fallback', async () => {
  const { repository, vaultKey } = await seedSyntheticPhase4Fixture()
  const coordinator = new AiSyncCoordinator()
  const registry: LocalSyncRegistry = {
    syncedQuestToLocalId: {},
    tombstoneTaskIds: new Set(),
    lastAppliedCloudSeq: 0,
  }

  let pushCalls = 0
  let pullCalls = 0
  let ackCalls = 0
  let failAckOnce = true
  let gatePushResolve!: () => void
  const pushGate = new Promise<void>((r) => {
    gatePushResolve = r
  })

  const flakyTransport: SyncTransportClient = {
    async pushProjection(env) {
      pushCalls += 1
      if (pushCalls === 1) {
        await pushGate
        throw new Error('Transient network blip')
      }
      return {
        syncEpoch: env.syncEpoch,
        vaultGeneration: env.vaultGeneration,
        lastProjectionRev: env.sourceRevision,
      }
    },
    async pullProposals() {
      pullCalls += 1
      return {
        checkpointSeq: 1,
        syncEpoch: 1,
        items: [
          {
            questId: 'qst_flaky_1',
            idempotencyKey: 'idem_flaky_1',
            cloudSeq: 1,
            agentSource: 'study_agent',
            actionKind: 'create_quest',
            guardLevel: 'L2',
            targetLocalId: null,
            expectedBaseUpdatedAt: null,
            expectedVaultGeneration: 1,
            syncStatus: 'pending_pull',
            questPayload: {
              title: 'Resilient Quest after Retry',
              category: 'study',
              difficulty: 'easy',
              estMinutes: 20,
              reason: 'Retry test',
            },
          },
        ],
      }
    },
    async ackOutcomes(ack) {
      ackCalls += 1
      if (failAckOnce && ackCalls <= 2) {
        if (ackCalls === 2) failAckOnce = false
        throw new Error('Interrupted ack network failure')
      }
      return { lastCloudSeqPulled: ack.appliedCloudSeq }
    },
  }

  // 1. Concurrent syncs on same device coalesce cleanly (1 shared run) + push retries past transient failure,
  // then ack fails after retries (interrupted sync) -> degrades cleanly to local_only_fallback!
  const pA = coordinator.runSyncOnce({
    vaultKey,
    repository,
    deviceId: 'dev_iphone_1',
    grantedScopes: ['tasks'],
    registry,
    transport: flakyTransport,
    allowAutoCreateL2Quests: true,
    maxNetworkRetries: 1,
    allowWhenFeatureFlagOff: true,
  })
  const pB = coordinator.runSyncOnce({
    vaultKey,
    repository,
    deviceId: 'dev_iphone_1',
    grantedScopes: ['tasks'],
    registry,
    transport: flakyTransport,
    allowAutoCreateL2Quests: true,
    maxNetworkRetries: 1,
    allowWhenFeatureFlagOff: true,
  })
  await new Promise((r) => setTimeout(r, 25))
  gatePushResolve()
  const [resA, resB] = await Promise.all([pA, pB])
  assert.equal(resB.deduplicatedConcurrentCaller, true)
  // Retry 1 succeeded push -> pull ran -> ack failed twice (initial + 1 retry) -> safe local_only_fallback
  assert.equal(resA.mode, 'local_only_fallback')

  // Task was applied locally once during interrupted cycle; re-sync must NOT duplicate task and must complete Ack!
  const tasksMid = await listTasks({ vaultKey, repository })
  const countMid = tasksMid.filter((t) => t.title === 'Resilient Quest after Retry').length
  assert.equal(countMid, 1)

  const recovered = await coordinator.runSyncOnce({
    vaultKey,
    repository,
    deviceId: 'dev_iphone_1',
    grantedScopes: ['tasks'],
    registry,
    transport: flakyTransport,
    allowAutoCreateL2Quests: true,
    maxNetworkRetries: 1,
    allowWhenFeatureFlagOff: true,
  })
  assert.equal(recovered.ok, true)
  assert.equal(recovered.mode, 'synced')
  assert.equal(recovered.lastAppliedCloudSeq, 1)
  assert.ok(pullCalls >= 2)

  const tasksFinal = await listTasks({ vaultKey, repository })
  assert.equal(
    tasksFinal.filter((t) => t.title === 'Resilient Quest after Retry').length,
    1
  )

  // Emergency Stop / Gateway 503 outage falls back cleanly without affecting Local Vault
  const outageTransport: SyncTransportClient = {
    async pushProjection() {
      throw new Error('503 EMERGENCY_STOP_ACTIVE')
    },
    async pullProposals() {
      throw new Error('503')
    },
    async ackOutcomes() {
      throw new Error('503')
    },
  }
  const outageRes = await coordinator.runSyncOnce({
    vaultKey,
    repository,
    deviceId: 'dev_iphone_1',
    grantedScopes: ['tasks'],
    registry,
    transport: outageTransport,
    allowAutoCreateL2Quests: true,
    maxNetworkRetries: 0,
    allowWhenFeatureFlagOff: true,
  })
  assert.equal(outageRes.ok, false)
  assert.equal(outageRes.mode, 'local_only_fallback')
  assert.equal((await listTasks({ vaultKey, repository })).length, tasksFinal.length)
})

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { purgeExpiredBudgetCounters } from '../src/cost/costGovernor.ts'
import { resolveKekKeyring } from '../src/crypto/envelopeCrypto.ts'
import { createGatewayHandler } from '../src/index.ts'
import {
  assertContextContainsNoFinanceOrJournal,
  buildAgentScopedAiContext,
} from '../src/workspace/aiContextBuilder.ts'
import {
  createIsolatedMiniflareD1,
  createTestEnv,
  enrollAndAuthenticateTestDevice,
  type LocalD1Context,
} from './d1TestHarness.ts'

describe('Phase AI-2.1: Cloud Workspace D1 Schema, Permissions, Study Notes & Workspace Deletion (Local D1)', () => {
  let d1: LocalD1Context
  let currentNowMs = Date.parse('2026-12-12T06:30:00.000Z')
  const handler = createGatewayHandler({ nowMs: () => currentNowMs })

  beforeAll(async () => {
    d1 = await createIsolatedMiniflareD1()
  })

  beforeEach(async () => {
    currentNowMs = Date.parse('2026-12-12T06:30:00.000Z')
    await d1.resetTables()
  })

  afterAll(async () => {
    if (d1) await d1.dispose()
  })

  it('verifies 0003 migration tables, DB-level Finance/Journal CHECK guard, and dynamic multi-version KEK keyring', async () => {
    const tables = await d1.db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
      .all<{ name: string }>()
    const names = (tables.results ?? []).map((r) => r.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'users',
        'data_permission_grants',
        'context_profiles',
        'study_note_opt_ins',
        'calendar_connections',
        'calendar_projections',
        'quest_workspace',
        'progress_snapshots',
        'ai_memories',
        'sync_metadata',
        'sync_tombstones',
        'budget_month_counters',
      ])
    )

    // Even direct SQL insert of 'finance' or 'journal' fails CHECK constraint
    await d1.db
      .prepare(`INSERT INTO users (user_id, status, created_at, updated_at) VALUES ('usr_chk', 'active', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')`)
      .run()
    await expect(
      d1.db
        .prepare(
          `INSERT INTO data_permission_grants (user_id, scope_key, granted, allow_send_to_gemini, grant_version, updated_at)
           VALUES ('usr_chk', 'finance', 1, 1, 1, '2026-12-12T00:00:00Z')`
        )
        .run()
    ).rejects.toThrow()
    await expect(
      d1.db
        .prepare(
          `INSERT INTO data_permission_grants (user_id, scope_key, granted, allow_send_to_gemini, grant_version, updated_at)
           VALUES ('usr_chk', 'journal', 1, 1, 1, '2026-12-12T00:00:00Z')`
        )
        .run()
    ).rejects.toThrow()

    // Dynamic keyring loads CLOUD_DATA_KEYRING_JSON and CLOUD_DATA_KEK_V3 dynamically
    const dynamicEnv = createTestEnv(d1.db, {
      CLOUD_DATA_KEYRING_JSON: JSON.stringify({
        3: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      }),
      CLOUD_DATA_KEK_V4: 'ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA=',
      ACTIVE_KEK_VERSION: '4',
    })
    const keyring = resolveKekKeyring(dynamicEnv)
    expect(keyring.activeVersion).toBe(4)
    expect(keyring.keysByVersion.has(1)).toBe(true)
    expect(keyring.keysByVersion.has(3)).toBe(true)
    expect(keyring.keysByVersion.has(4)).toBe(true)
  })

  it('enforces multi-layer Finance/Journal denial, Study Notes metadata-only vs per-note opt-in, and agent-scoped AI Context Builder', async () => {
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_study_1',
      label: 'iPhone Study',
      nowMs: currentNowMs,
    })

    // Gateway rejects Finance and Journal grant attempts
    const denyFin = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions',
        body: { grants: [{ scopeKey: 'finance', granted: true, allowSendToGemini: true }] },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(denyFin.status).toBe(403)

    const denyJrn = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions',
        body: { grants: [{ scopeKey: 'journal', granted: true, allowSendToGemini: true }] },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(denyJrn.status).toBe(403)

    // Grant synthetic study_notes, goals, tft, progress
    const grantOk = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions',
        body: {
          grants: [
            { scopeKey: 'goals', granted: true, allowSendToGemini: true },
            { scopeKey: 'study_notes', granted: true, allowSendToGemini: true },
            { scopeKey: 'tft', granted: true, allowSendToGemini: true },
            { scopeKey: 'progress', granted: true, allowSendToGemini: true },
          ],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(grantOk.status).toBe(200)

    // Push synthetic envelope with 1 metadata-only note + 1 opt-in note
    const pushRes = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/sync/push',
        body: {
          schemaVersion: 1,
          synthetic: true,
          deviceId: client.deviceId,
          syncEpoch: 1,
          vaultGeneration: 1,
          sourceRevision: 10,
          idempotencyKey: 'push_10',
          timezone: 'Asia/Ho_Chi_Minh',
          grantedScopes: ['goals', 'study_notes', 'tft', 'progress'],
          contextProfile: {
            focusGoals: ['Goal A Synthetic'],
            studySubjects: ['Algorithms'],
            tftFocusAreas: ['Rolldown'],
          },
          progressSnapshot: {
            snapshotDate: '2026-12-12',
            tasksCompleted7d: 4,
            habitCompletionRates: { hab_1: 0.7 },
            goalProgressPct: { gol_1: 50 },
            studyMinutes7d: 120,
            tftDrillStats: { positioning: 3 },
          },
          studyNotes: [
            {
              noteId: 'std_meta_only',
              subjectId: 'sub_math',
              subjectName: 'Math',
              noteTitle: 'Private Formula Title',
              contentOptIn: false,
              content: 'SHOULD_BE_STRIPPED_BY_SERVER_BECAUSE_OPT_IN_FALSE',
              sourceUpdatedAt: '2026-12-12T06:00:00.000Z',
            },
            {
              noteId: 'std_opt_in',
              subjectId: 'sub_algo',
              subjectName: 'Algorithms',
              noteTitle: 'Graph BFS Notes',
              contentOptIn: true,
              content: 'BFS uses queue FIFO order (synthetic)',
              sourceUpdatedAt: '2026-12-12T06:00:00.000Z',
            },
          ],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(pushRes.status).toBe(200)

    // Verify encrypted in D1: std_meta_only MUST have enc_content IS NULL
    const rowMetaOnly = await d1.db
      .prepare(`SELECT content_opt_in, enc_metadata, enc_content FROM study_note_opt_ins WHERE note_id = 'std_meta_only'`)
      .first<{ content_opt_in: number; enc_metadata: string; enc_content: string | null }>()
    expect(rowMetaOnly?.content_opt_in).toBe(0)
    expect(rowMetaOnly?.enc_content).toBeNull()
    expect(rowMetaOnly?.enc_metadata).not.toContain('Private Formula Title')

    // Layer 4 AI Context Builder: study_agent sees std_meta_only metadata ONLY + std_opt_in content; tft_agent sees ZERO studyNotes
    const studyCtx = await buildAgentScopedAiContext({
      db: d1.db,
      env: d1.env,
      userId: 'usr_study_1',
      agentKey: 'study_agent',
    })
    assertContextContainsNoFinanceOrJournal(studyCtx)
    expect(studyCtx.tftFocusAreas).toBeUndefined()
    expect(studyCtx.studyNotes).toHaveLength(2)
    const metaNote = studyCtx.studyNotes!.find((n) => n.noteId === 'std_meta_only')!
    const optInNote = studyCtx.studyNotes!.find((n) => n.noteId === 'std_opt_in')!
    expect(metaNote.noteTitle).toBe('Private Formula Title')
    expect(metaNote.content).toBeUndefined()
    expect(optInNote.content).toBe('BFS uses queue FIFO order (synthetic)')

    const tftCtx = await buildAgentScopedAiContext({
      db: d1.db,
      env: d1.env,
      userId: 'usr_study_1',
      agentKey: 'tft_agent',
    })
    expect(tftCtx.studyNotes).toBeUndefined()
    expect(tftCtx.tftFocusAreas).toEqual(['Rolldown'])

    // Per-note opt-in revocation wipes content without deleting metadata
    const revokeOneNote = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions/revoke',
        body: { scopeKey: 'study_notes', noteId: 'std_opt_in' },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(revokeOneNote.status).toBe(200)
    const studyCtxAfterPerNoteRevoke = await buildAgentScopedAiContext({
      db: d1.db,
      env: d1.env,
      userId: 'usr_study_1',
      agentKey: 'study_agent',
    })
    expect(studyCtxAfterPerNoteRevoke.studyNotes!.find((n) => n.noteId === 'std_opt_in')!.content).toBeUndefined()

    // Full scope revocation deletes study_note_opt_ins rows
    const revokeScope = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions/revoke',
        body: { scopeKey: 'study_notes' },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(revokeScope.status).toBe(200)
    const remainingNotes = await d1.db
      .prepare(`SELECT COUNT(*) AS cnt FROM study_note_opt_ins WHERE user_id = 'usr_study_1'`)
      .first<{ cnt: number }>()
    expect(Number(remainingNotes?.cnt)).toBe(0)
  })

  it('enforces cross-user isolation on sync push/pull/ack and workspace quests', async () => {
    const userA = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_iso_A',
      label: 'A',
      nowMs: currentNowMs,
    })
    const userB = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_iso_B',
      label: 'B',
      nowMs: currentNowMs,
    })

    const createQuestA = await handler.fetch(
      await userA.signedRequest({
        method: 'POST',
        path: '/v1/workspace/quests',
        body: {
          idempotencyKey: 'q_iso_a_1',
          agentSource: 'quest_master',
          actionKind: 'create_quest',
          guardLevel: 'L2',
          category: 'study',
          difficulty: 'medium',
          estMinutes: 25,
          vaultGeneration: 1,
          title: 'Secret User A Quest',
          reason: 'Synthetic test',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(createQuestA.status).toBe(201)
    const questAId = ((await createQuestA.json()) as { questId: string }).questId

    // User B pull returns 0 items and User B ack cannot update User A's quest
    const pullB = (await (
      await handler.fetch(
        await userB.signedRequest({ method: 'GET', path: '/v1/sync/pull?sinceSeq=0', nowMs: currentNowMs }),
        d1.env
      )
    ).json()) as { items: unknown[] }
    expect(pullB.items).toHaveLength(0)

    const ackB = (await (
      await handler.fetch(
        await userB.signedRequest({
          method: 'POST',
          path: '/v1/sync/ack',
          body: {
            appliedCloudSeq: 1,
            outcomes: [{ questId: questAId, outcome: 'synced', localRecordId: 'tsk_hijack' }],
          },
          nowMs: currentNowMs,
        }),
        d1.env
      )
    ).json()) as { updated: number }
    expect(ackB.updated).toBe(0)
  })

  it('deletes all Cloud Workspace personal data while retaining minimal monthly budget counter until month expiry', async () => {
    const client = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_del_ws',
      label: 'iPhone Delete Test',
      nowMs: currentNowMs,
    })

    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/permissions',
        body: { grants: [{ scopeKey: 'tasks', granted: true, allowSendToGemini: true }] },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/sync/push',
        body: {
          schemaVersion: 1,
          synthetic: true,
          deviceId: client.deviceId,
          syncEpoch: 1,
          vaultGeneration: 1,
          sourceRevision: 5,
          idempotencyKey: 'push_before_del',
          timezone: 'Asia/Ho_Chi_Minh',
          grantedScopes: ['tasks'],
          taskRefs: [{ localId: 'tsk_1', title: 'Secret Synthetic Task', completed: false, updatedAt: '2026-12-12T06:00:00Z' }],
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/workspace/quests',
        body: {
          idempotencyKey: 'q_del_1',
          agentSource: 'quest_master',
          actionKind: 'create_quest',
          guardLevel: 'L2',
          category: 'life',
          difficulty: 'easy',
          estMinutes: 15,
          vaultGeneration: 1,
          title: 'Quest before delete',
          reason: 'Synthetic',
        },
        nowMs: currentNowMs,
      }),
      d1.env
    )

    // Seed usage_ledger with 45000 VND simulated spend in 2026-12
    await d1.db
      .prepare(
        `INSERT INTO budget_policies (user_id, ai_data_mode, billing_mode, paid_api_locked, updated_at)
         VALUES ('usr_del_ws', 'synthetic_only', 'mock_free', 1, '2026-12-12T00:00:00Z')
         ON CONFLICT(user_id) DO NOTHING`
      )
      .run()
    await d1.db
      .prepare(
        `INSERT INTO usage_ledger (
           usage_id, user_id, job_id, attempt_no, provider, model_id, agent_key,
           input_tokens, output_tokens, estimated_cost_vnd, usage_date, usage_month, billing_mode, created_at
         ) VALUES ('usg_del_1', 'usr_del_ws', NULL, 0, 'mock', 'sim', 'quest_master', 500, 200, 45000, '2026-12-12', '2026-12', 'mock_free', '2026-12-12T06:00:00Z')`
      )
      .run()

    // Execute Delete Cloud Workspace
    const delRes = await handler.fetch(
      await client.signedRequest({
        method: 'POST',
        path: '/v1/workspace/delete',
        body: { confirm: true },
        nowMs: currentNowMs,
      }),
      d1.env
    )
    expect(delRes.status).toBe(200)
    const delJson = (await delRes.json()) as {
      deletedWorkspace: boolean
      retainedMonthKey: string
      retainedCostVnd: number
    }
    expect(delJson.deletedWorkspace).toBe(true)
    expect(delJson.retainedMonthKey).toBe('2026-12')
    expect(delJson.retainedCostVnd).toBe(45000)

    // Verify ALL personal workspace/device/usage_ledger/context/quest rows are DELETED
    for (const table of [
      'users',
      'devices',
      'data_permission_grants',
      'context_profiles',
      'quest_workspace',
      'progress_snapshots',
      'ai_memories',
      'study_note_opt_ins',
      'sync_metadata',
      'sync_tombstones',
      'usage_ledger',
    ]) {
      const cntRow = await d1.db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE user_id = 'usr_del_ws'`)
        .first<{ cnt: number }>()
      expect(Number(cntRow?.cnt)).toBe(0)
    }

    // Re-enroll same userId in the same month: Cost Governor MUST STILL enforce retained 45000 VND limit!
    const reEnrolled = await enrollAndAuthenticateTestDevice({
      db: d1.db,
      env: d1.env,
      handler,
      userId: 'usr_del_ws',
      label: 'Re-enrolled iPhone',
      nowMs: currentNowMs + 60_000,
    })
    const blockedJob = (await (
      await handler.fetch(
        await reEnrolled.signedRequest({
          method: 'POST',
          path: '/v1/jobs',
          body: {
            synthetic: true,
            idempotencyKey: 'post-delete-budget-check',
            jobType: 'quest_plan',
            agentKey: 'quest_master',
            priority: 'P2',
            instruction: 'Must still hit retained 45k budget cap',
          },
          nowMs: currentNowMs + 60_000,
        }),
        d1.env
      )
    ).json()) as { job: { status: string; errorCode: string } }
    expect(blockedJob.job.status).toBe('deferred')
    expect(blockedJob.job.errorCode).toBe('INTERNAL_EMERGENCY_STOP_VND')

    // After billing period expiry, purgeExpiredBudgetCounters cleans the retained counter
    const purged = await purgeExpiredBudgetCounters({
      db: d1.db,
      nowMs: Date.parse('2027-02-01T00:00:00.000Z'),
    })
    expect(purged).toBe(1)
  })
})

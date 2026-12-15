import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGoal } from '../src/features/goalService'
import { createHabit } from '../src/features/habitService'
import { loadPermittedQuestVaultContext } from '../src/features/quest/adaptiveDifficultyService'
import { acceptQuestProposalRecord } from '../src/features/quest/questApprovalService'
import { completeQuestRecord, listXpLedgerWithEnvelopeMeta, startQuestRecord } from '../src/features/quest/questExecutionService'
import { previewQuestIntelligencePipeline, runAndStageQuestIntelligencePipeline } from '../src/features/quest/questIntelligencePipeline'
import { listQuestProposalsWithEnvelopeMeta } from '../src/features/quest/questProposalService'
import { createStudyNote } from '../src/features/studyNoteService'
import { createTask, listTasks } from '../src/features/taskService'
import {
  AI_CONTROL_STORAGE_KEY,
  AiPipelineError,
  getAiHubControlSummary,
  loadPersistedAiControlState,
  LocalBackgroundAgentCoordinator,
  LocalCostGovernor,
  mutateAiControlState,
  normalizePermittedAiScopes,
  resolveStrictAiPermissionPolicy,
  runUnifiedAiAssistantPipeline,
  toPlannerCalendarContext,
} from '../src/services/ai'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'

function installBrowserTestGlobals() {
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

async function seedFullSyntheticVault(pass = 'Ai612#Remediation!2026') {
  const { canary, key } = await createVaultCanary(pass)
  const dbName = `mylife_ai612_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const repository = new EncryptedRepository(dbName)
  await repository.initializeVaultMetadata({ canary })

  await createGoal({
    vaultKey: key,
    repository,
    expectedGeneration: 1,
    input: {
      title: 'SECRET_GOAL_RUST_BOOK',
      notes: 'Goal private milestone note',
      milestones: [{ id: 'ms_rust_1', title: 'SECRET_MILESTONE_CH3', completed: false }],
    },
  })
  await createStudyNote({
    vaultKey: key,
    repository,
    expectedGeneration: 1,
    input: {
      title: 'SECRET_STUDY_ALGO',
      subject: 'SECRET_SUBJECT_GRAPHS',
      content: 'Review BFS/DFS shortest path.',
    },
  })
  await createHabit({
    vaultKey: key,
    repository,
    expectedGeneration: 1,
    input: {
      title: 'SECRET_HABIT_STRETCH',
      activeDays: [1, 2, 3, 4, 5],
    },
  })
  await createTask({
    vaultKey: key,
    repository,
    expectedGeneration: 1,
    input: {
      title: 'SECRET_TASK_WRITE_TESTS',
    },
  })

  return { repository, vaultKey: key, dbName }
}

describe('Phase AI-6.12 P2/P3 Remediation & Cross-Cutting Regression', () => {
  const createdDbs: string[] = []

  beforeEach(() => {
    installBrowserTestGlobals()
    window.localStorage.removeItem(AI_CONTROL_STORAGE_KEY)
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

  it('P2.1: Enforces disabled scopes BEFORE Vault decryption across deterministic_engine and questIntelligencePipeline', async () => {
    const { repository, vaultKey, dbName } = await seedFullSyntheticVault()
    createdDbs.push(dbName)

    const listSpy = vi.spyOn(repository, 'listDecryptedRecords')

    // Disable goals, study_notes, habits, tasks, tft, progress -> ZERO Vault module reads!
    const zeroCtx = await loadPermittedQuestVaultContext({
      vaultKey,
      repository,
      expectedGeneration: 1,
      allowedScopes: [],
    })
    expect(zeroCtx.quests).toHaveLength(0)
    expect(zeroCtx.tasks).toHaveLength(0)
    expect(zeroCtx.rpgProfile).toBeNull()
    expect(zeroCtx.xpEntries).toHaveLength(0)
    expect(listSpy).not.toHaveBeenCalled()

    listSpy.mockClear()

    // Disable study_notes, goals, habits, tft while keeping ONLY tasks enabled -> never decrypts study_notes, goals, habits, rpg_profile, xp_ledger!
    const tasksOnlyPreview = await previewQuestIntelligencePipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
      allowedScopes: ['tasks'],
      calendarAvailabilityMinutes: 45,
      calendarContext: { permissionGranted: true, status: 'available', freeMinutes: 45 },
    })

    const calledModules = new Set(listSpy.mock.calls.map((c) => c[1]))
    expect(calledModules.has('goals')).toBe(false)
    expect(calledModules.has('study_notes')).toBe(false)
    expect(calledModules.has('habits')).toBe(false)
    expect(calledModules.has('rpg_profile')).toBe(false)
    expect(calledModules.has('xp_ledger')).toBe(false)
    expect(calledModules.has('finance')).toBe(false)
    expect(calledModules.has('journal')).toBe(false)
    expect(calledModules.has('tasks')).toBe(true)

    // Calendar scope was OFF -> calendar availability MUST NOT leak into planner!
    expect(tasksOnlyPreview.plannerResult.plannedProposals.every((p) => p.availabilityClassification === 'unknown')).toBe(true)
    // TFT and Study proposals MUST NOT appear when tft and study_notes are disabled!
    expect(tasksOnlyPreview.recommendationsResult.recommendations.some((r) => r.category === 'study' || r.category === 'tft')).toBe(false)
    expect(JSON.stringify(tasksOnlyPreview)).not.toContain('SECRET_GOAL_RUST_BOOK')
    expect(JSON.stringify(tasksOnlyPreview)).not.toContain('SECRET_SUBJECT_GRAPHS')
    expect(JSON.stringify(tasksOnlyPreview)).not.toContain('SECRET_HABIT_STRETCH')

    listSpy.mockRestore()
  })

  it('P2.2: Enforces individual permission toggles across mock_provider, deterministic_engine, and GeminiProviderAdapter prompt payload', async () => {
    const { repository, vaultKey, dbName } = await seedFullSyntheticVault()
    createdDbs.push(dbName)

    const capturedPayloads: string[] = []

    // Disable goals, study_notes, tft, calendar; keep ONLY habits enabled
    mutateAiControlState(({ state, permissions }) => {
      permissions.setScopeEnabled('goals', false)
      permissions.setScopeEnabled('study_notes', false)
      permissions.setScopeEnabled('tft', false)
      permissions.setScopeEnabled('tasks', false)
      permissions.setScopeEnabled('progress', false)
      permissions.setScopeEnabled('calendar', false)
      permissions.setScopeEnabled('habits', true)
      return {
        ...state,
        selectedProviderMode: 'mock_provider',
        permissionPolicy: permissions.getPolicy(),
      }
    })

    const resHabitsOnly = await runUnifiedAiAssistantPipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
      calendarSessionStatus: 'authenticated',
      calendarEvents: [
        {
          id: 'evt_secret',
          summary: 'SECRET_CALENDAR_TITLE',
          start: { dateTime: '2026-12-14T10:00:00+07:00' },
          end: { dateTime: '2026-12-14T11:00:00+07:00' },
        },
      ],
      mockTransportOverride: async (req) => {
        capturedPayloads.push(req.bodyJson)
        return {
          status: 200,
          rawJson: {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        summary: 'Gợi ý giữ nhịp thói quen nhẹ nhàng.',
                        calendarHonestyNote: 'Calendar unavailable.',
                        actions: [
                          {
                            actionType: 'propose_quest',
                            guardLevel: 'L2',
                            title: 'Giữ nhịp thói quen 15 phút',
                            description: 'Hoàn thành bước nhỏ an toàn.',
                            category: 'life',
                            difficulty: 'easy',
                            estMinutes: 15,
                            acceptanceCriteria: ['Hoàn thành 15 phút'],
                            reason: 'Chỉ dùng phạm vi habits.',
                            evidenceSummary: ['Scope: habits'],
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40 },
          },
        }
      },
    })

    expect(resHabitsOnly.stagedProposalIds).toHaveLength(1)
    expect(capturedPayloads).toHaveLength(1)
    const sent = capturedPayloads[0]
    expect(sent).not.toContain('SECRET_GOAL_RUST_BOOK')
    expect(sent).not.toContain('SECRET_SUBJECT_GRAPHS')
    expect(sent).not.toContain('Quản lý kinh tế TFT')
    expect(sent).not.toContain('SECRET_CALENDAR_TITLE')
    expect(sent).not.toContain('Open tasks count')
    expect(sent).not.toContain('RPG progress')
    expect(resHabitsOnly.calendarProjection.calendarPermissionGranted).toBe(false)
    expect(resHabitsOnly.calendarProjection.observedScheduledMinutesToday).toBeNull()
    expect(resHabitsOnly.calendarProjection.busyIntervals).toEqual([])
    expect(toPlannerCalendarContext(resHabitsOnly.calendarProjection)).toMatchObject({
      permissionGranted: false,
      status: 'unknown',
      freeMinutes: null,
    })

    // Now test deterministic_engine with ALL scopes revoked -> blocks before Vault read!
    mutateAiControlState(({ state, permissions }) => {
      permissions.setScopeEnabled('habits', false)
      return {
        ...state,
        selectedProviderMode: 'deterministic_engine',
        permissionPolicy: permissions.getPolicy(),
      }
    })

    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'NO_PERMITTED_AI_SCOPES', category: 'permission_denied' })
  })

  it('P2.3: Fails CLOSED when stored permissionPolicy is missing, corrupted, or tampers Finance/Journal', async () => {
    const { repository, vaultKey, dbName } = await seedFullSyntheticVault()
    createdDbs.push(dbName)

    expect(normalizePermittedAiScopes(null)).toEqual([])
    expect(normalizePermittedAiScopes(undefined)).toEqual([])
    expect(resolveStrictAiPermissionPolicy(null)).toMatchObject({ valid: false, reasonCode: 'PERMISSION_POLICY_MISSING', grantedScopes: [] })
    expect(resolveStrictAiPermissionPolicy({ scopes: { finance: true } })).toMatchObject({
      valid: false,
      reasonCode: 'PROTECTED_MODULE_FORBIDDEN',
      grantedScopes: [],
    })

    // Corrupted JSON in control store MUST lock all scopes instead of falling back to defaults!
    window.localStorage.setItem(AI_CONTROL_STORAGE_KEY, '{broken_json')
    const corruptedState = loadPersistedAiControlState()
    expect(corruptedState.permissionPolicyStatus).toBe('corrupted_fail_closed')
    expect(normalizePermittedAiScopes(corruptedState.permissionPolicy)).toEqual([])

    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'PERMISSION_POLICY_INVALID', category: 'permission_denied' })

    // Missing permissionPolicy field in stored JSON -> fail-closed
    window.localStorage.setItem(AI_CONTROL_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, selectedProviderMode: 'deterministic_engine' }))
    const previewFailClosed = await previewQuestIntelligencePipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
    })
    expect(previewFailClosed.recommendationsResult.recommendations).toHaveLength(0)
    expect(previewFailClosed.plannerResult.plannedProposals).toHaveLength(0)
  })

  it('P2.4 & P3: Separates local UX budget estimation from Gateway server authority and verifies passive Background Queue safety', async () => {
    const summary = getAiHubControlSummary()
    expect(summary.costSummary.budgetAuthority).toBe('local_ux_estimate_only')
    expect(summary.costSummary.authoritativeServerConnected).toBe(false)
    expect(summary.costSummary.paidAuthorizationBlockedReason).toBe('PAID_REQUIRES_SERVER_GATEWAY_D1_AUTHORITY')

    // LocalCostGovernor alone CANNOT authorize paid execution over localStorage
    const localGov = new LocalCostGovernor({
      policy: {
        paidProviderLocked: false,
        billingVerified: true,
        fxVndPerUsd: 25_000,
      },
    })
    expect(() =>
      localGov.assertLocalOnlyAuthorityPermitsExecution({ isPaid: true, correlationId: 'corr_local_paid' })
    ).toThrow(AiPipelineError)
    expect(summary.state.backgroundAgent.backgroundExecutionActive).toBe(false)

    // Passive Background Queue enforces pause, Emergency Stop, idempotency dedup & restart recovery
    const bg = new LocalBackgroundAgentCoordinator()
    expect(bg.getSnapshot().backgroundExecutionActive).toBe(false)
    const e1 = bg.enqueue({
      idempotencyKey: 'ai612_bg_dedup',
      inputHash: 'hash_123',
      jobType: 'quest_intelligence_refresh',
      requiredScopes: ['study_notes'],
      expectedVaultGeneration: 1,
      expectedPermissionEpoch: 1,
      nowMs: 1_000,
    })
    const e2 = bg.enqueue({
      idempotencyKey: 'ai612_bg_dedup',
      inputHash: 'hash_123',
      jobType: 'quest_intelligence_refresh',
      requiredScopes: ['study_notes'],
      expectedVaultGeneration: 1,
      expectedPermissionEpoch: 1,
      nowMs: 1_050,
    })
    expect(e2.deduplicated).toBe(true)
    expect(e2.job.jobId).toBe(e1.job.jobId)

    bg.setPaused(true)
    expect(
      bg.claimNextEligible({
        workerId: 'w1',
        currentVaultGeneration: 1,
        currentPermissionEpoch: 1,
        nowMs: 2_000,
      })
    ).toBeNull()
    bg.setPaused(false)
    const claimed = bg.claimNextEligible({
      workerId: 'w1',
      currentVaultGeneration: 1,
      currentPermissionEpoch: 1,
      leaseTtlMs: 5_000,
      nowMs: 2_000,
    })
    expect(claimed?.status).toBe('claimed')
    bg.setEmergencyStop(true)
    expect(bg.getSnapshot().jobs[0].status).toBe('paused')
    expect(bg.getSnapshot().jobs[0].lastErrorCode).toBe('EMERGENCY_STOP_ACTIVE')
  })

  it('Cross-Cutting E2E Trace (Tracks A-D): AI stages pending_approval ONLY -> User accepts -> completes -> XP/RPG updated at 0 VND', async () => {
    const { repository, vaultKey, dbName } = await seedFullSyntheticVault()
    createdDbs.push(dbName)

    const runRes = await runUnifiedAiAssistantPipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
      nowIso: '2026-12-14T10:00:00.000Z',
    })

    expect(runRes.response.estimatedCostVnd).toBe(0)
    expect(runRes.stagedProposalIds.length).toBeGreaterThanOrEqual(1)
    expect((await listTasks({ vaultKey, repository })).length).toBe(1) // Only the initial seeded task, ZERO AI auto-tasks
    expect((await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })).entries).toHaveLength(0)

    const proposals = await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
    const proposal = proposals.proposals[0]
    expect(proposal.status).toBe('pending_approval')

    // Explicit User Accept -> Start -> Complete
    const accepted = await acceptQuestProposalRecord({
      vaultKey,
      repository,
      proposalId: proposal.proposalId,
      expectedGeneration: 1,
      expectedProposalEnvelopeUpdatedAt: proposals.envelopeUpdatedAtById[proposal.proposalId],
      nowIso: '2026-12-14T10:05:00.000Z',
    })
    expect(accepted.quest.status).toBe('accepted')

    const started = await startQuestRecord({
      vaultKey,
      repository,
      questId: accepted.quest.id,
      expectedGeneration: 1,
      expectedQuestEnvelopeUpdatedAt: accepted.questEnvelopeUpdatedAt,
      nowIso: '2026-12-14T10:06:00.000Z',
    })

    const completed = await completeQuestRecord({
      vaultKey,
      repository,
      questId: started.quest.id,
      verifiedCriterionIds: started.quest.acceptanceCriteria.map((c) => c.id),
      expectedGeneration: 1,
      expectedQuestEnvelopeUpdatedAt: started.questEnvelopeUpdatedAt,
      nowIso: '2026-12-14T10:25:00.000Z',
    })
    expect(completed.rpgProfile.totalXp).toBeGreaterThan(0)

    const ledgerAfter = await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })
    expect(ledgerAfter.entries).toHaveLength(1)
    expect(ledgerAfter.entries[0].questId).toBe(accepted.quest.id)

    // Also verify runAndStageQuestIntelligencePipeline respects allowedScopes directly
    const directDenied = await runAndStageQuestIntelligencePipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
      allowedScopes: [],
    })
    expect(directDenied.stagedItems).toHaveLength(0)
  })
})

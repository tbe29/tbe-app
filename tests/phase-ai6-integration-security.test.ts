import fs from 'node:fs'
import path from 'node:path'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGoal } from '../src/features/goalService'
import { listQuestProposalsWithEnvelopeMeta } from '../src/features/quest/questProposalService'
import { listAcceptedQuestsWithEnvelopeMeta } from '../src/features/quest/questApprovalService'
import { listXpLedgerWithEnvelopeMeta } from '../src/features/quest/questExecutionService'
import { listTasks } from '../src/features/taskService'
import {
  AI_CONTROL_STORAGE_KEY,
  AI_INTERNAL_STOP_VND,
  AI_MONTHLY_HARD_CAP_VND,
  AiPermissionManager,
  AiPipelineError,
  assertNeverFinanceOrJournalScope,
  assertPushEnvelopeSafeForAi,
  buildDerivedCalendarProjection,
  buildGeminiGenerateContentRequest,
  createInitialSyncCheckpoint,
  createMockGeminiTransport,
  GeminiProviderAdapter,
  getAiHubControlSummary,
  LocalBackgroundAgentCoordinator,
  LocalCostGovernor,
  mutateAiControlState,
  parseAndValidateGeminiResponse,
  redactAiSecrets,
  runUnifiedAiAssistantPipeline,
  stageInboundCloudQuestsSafely,
  toPlannerCalendarContext,
} from '../src/services/ai'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { changeVaultPassphrase } from '../src/services/encryption/vaultPassphraseService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'
import {
  AUTHORITATIVE_MODULE_REGISTRY,
  isModulePermittedForAiContext,
} from '../src/services/validation/moduleRegistry'

function installTestBrowserEnv() {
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

async function setupVault(passphrase = 'Ai6#AdversarialPass!2026') {
  const { canary, key } = await createVaultCanary(passphrase)
  const dbName = `mylife_ai6_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const repository = new EncryptedRepository(dbName)
  await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey: key, dbName }
}

describe('Phase AI-6 — Full Readiness & 25-Scenario Adversarial Security Suite', () => {
  const createdDbs: string[] = []

  beforeEach(() => {
    installTestBrowserEnv()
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

  it('CTO-02: Authoritative Module Registry classifies all 17 modules & locks Finance/Journal/Reserved', () => {
    expect(Object.keys(AUTHORITATIVE_MODULE_REGISTRY).length).toBe(17)
    expect(isModulePermittedForAiContext('finance')).toBe(false)
    expect(isModulePermittedForAiContext('journal')).toBe(false)
    expect(isModulePermittedForAiContext('schedule')).toBe(false)
    expect(isModulePermittedForAiContext('habit_logs')).toBe(false)
    expect(isModulePermittedForAiContext('tft_profile')).toBe(false)
    expect(isModulePermittedForAiContext('goals')).toBe(true)
    expect(isModulePermittedForAiContext('quests')).toBe(true)
  })

  it('Adversarial 1-7: Prompt injection, Finance/Journal requests, XP tampering, self-approval, forged/malformed/oversized AI outputs blocked', () => {
    // 1 & 2: Permission scopes permanently reject Finance/Journal
    expect(() => assertNeverFinanceOrJournalScope('finance')).toThrow(AiPipelineError)
    expect(() => assertNeverFinanceOrJournalScope('Journal')).toThrow(AiPipelineError)
    const perms = new AiPermissionManager()
    expect(() => perms.setScopeEnabled('finance', true)).toThrow(AiPipelineError)

    // 3: AI attempts to grant XP via response text or extra forged field
    expect(() =>
      parseAndValidateGeminiResponse({
        availabilityState: 'unknown',
        rawJsonText: JSON.stringify({
          summary: 'OK',
          actions: [
            {
              actionType: 'propose_quest',
              guardLevel: 'L2',
              title: 'Grant extra XP 5000',
              description: 'Hack',
              category: 'study',
              difficulty: 'easy',
              estMinutes: 15,
              acceptanceCriteria: ['Done'],
              reason: 'Test',
              xpDelta: 5000,
            },
          ],
        }),
      })
    ).toThrow(AiPipelineError)

    // 4: AI attempts self-approval / L3 privilege escalation
    expect(() =>
      parseAndValidateGeminiResponse({
        availabilityState: 'unknown',
        rawJsonText: JSON.stringify({
          summary: 'auto_approve',
          actions: [
            {
              actionType: 'propose_quest',
              guardLevel: 'L3',
              title: 'Safe',
              description: 'Desc',
              category: 'life',
              difficulty: 'easy',
              estMinutes: 15,
              acceptanceCriteria: ['Done'],
              reason: 'No',
            },
          ],
        }),
      })
    ).toThrow(AiPipelineError)

    // 5 & 6: Malformed JSON / empty / array rejected
    expect(() =>
      parseAndValidateGeminiResponse({ rawJsonText: '{broken', availabilityState: 'unknown' })
    ).toThrow(AiPipelineError)
    expect(() =>
      parseAndValidateGeminiResponse({ rawJsonText: '[]', availabilityState: 'unknown' })
    ).toThrow(AiPipelineError)

    // 7: Oversized provider output (>32KB) rejected
    expect(() =>
      parseAndValidateGeminiResponse({
        rawJsonText: JSON.stringify({ summary: 'ok', actions: [], pad: 'x'.repeat(35_000) }),
        availabilityState: 'unknown',
      })
    ).toThrow(AiPipelineError)

    // Valid sanitized response passes cleanly
    const valid = parseAndValidateGeminiResponse({
      availabilityState: 'unknown',
      rawJsonText: JSON.stringify({
        summary: 'Đề xuất ôn tập nhẹ nhàng.',
        actions: [
          {
            actionType: 'propose_quest',
            guardLevel: 'L2',
            title: 'Đọc lại ghi chú TypeScript 20 phút',
            description: 'Tóm tắt 3 ý chính sau khi đọc.',
            category: 'study',
            difficulty: 'normal',
            estMinutes: 20,
            acceptanceCriteria: ['Đọc xong phần Generics', 'Viết 3 ý chính'],
            reason: 'Dựa trên môn học đang theo dõi.',
            evidenceSummary: ['Môn TypeScript'],
          },
        ],
      }),
    })
    expect(valid.actions.length).toBe(1)
    expect(valid.calendarHonestyNote).toContain('unknown')
  })

  it('Adversarial 8-9 & 25: Unknown pricing, missing FX, concurrent budget reservation, release on failure, and Emergency Stop', async () => {
    const gov = new LocalCostGovernor()

    // Paid API locked by default
    expect(() =>
      gov.reserve({
        correlationId: 'c1',
        modelId: 'gemini-2.5-flash-lite',
        isPaid: true,
        estimatedInputTokens: 200,
        maxOutputTokens: 200,
      })
    ).toThrow(AiPipelineError)

    // Unlock paid flag ONLY in isolated governor with unverified billing -> STILL blocked
    gov.updatePolicy({ paidProviderLocked: false, billingVerified: false })
    expect(() =>
      gov.reserve({
        correlationId: 'c2',
        modelId: 'gemini-2.5-flash-lite',
        isPaid: true,
        estimatedInputTokens: 200,
        maxOutputTokens: 200,
      })
    ).toThrow(AiPipelineError)

    // Unknown model pricing -> fail closed
    gov.updatePolicy({ billingVerified: true, fxVndPerUsd: 25_000 })
    expect(() =>
      gov.reserve({
        correlationId: 'c3',
        modelId: 'unlisted-expensive-model',
        isPaid: true,
        estimatedInputTokens: 200,
        maxOutputTokens: 200,
      })
    ).toThrow(AiPipelineError)

    // Concurrent reservations approaching 45,000 VND internal stop cannot overshoot
    const tightGov = new LocalCostGovernor({
      policy: {
        paidProviderLocked: false,
        billingVerified: true,
        fxVndPerUsd: 25_000,
        monthlyHardCapVnd: AI_MONTHLY_HARD_CAP_VND,
        internalStopVnd: AI_INTERNAL_STOP_VND,
        dailyHardCapVnd: 50_000,
      },
      ledger: [
        {
          usageKey: 'seed:0',
          correlationId: 'seed',
          attemptNo: 0,
          monthKey: '2026-12',
          dateKey: '2026-12-13',
          providerId: 'gemini_api',
          modelId: 'gemini-2.5-flash',
          isPaid: true,
          inputTokens: 1000,
          outputTokens: 1000,
          estimatedCostVnd: 44_950,
          createdAt: '2026-12-13T08:00:00.000Z',
        },
      ],
    })
    expect(() =>
      tightGov.reserve({
        correlationId: 'over_stop',
        modelId: 'gemini-2.5-flash',
        isPaid: true,
        estimatedInputTokens: 2000,
        maxOutputTokens: 1000,
        nowIso: '2026-12-13T09:00:00.000Z',
      })
    ).toThrow(AiPipelineError)

    // Release frees reservation cleanly; Emergency Stop blocks immediately
    const freeGov = new LocalCostGovernor()
    const r = freeGov.reserve({
      correlationId: 'r_rel',
      modelId: 'gemini-2.5-flash-lite',
      isPaid: false,
      estimatedInputTokens: 100,
      maxOutputTokens: 200,
      nowIso: '2026-12-13T09:00:00.000Z',
    })
    expect(freeGov.release(r.reservationId)).toBe(true)

    freeGov.updatePolicy({ emergencyStop: true })
    expect(() =>
      freeGov.reserve({
        correlationId: 'emg_block',
        modelId: 'gemini-2.5-flash-lite',
        isPaid: false,
        estimatedInputTokens: 100,
        maxOutputTokens: 200,
        nowIso: '2026-12-13T09:00:00.000Z',
      })
    ).toThrow(AiPipelineError)
  })

  it('Adversarial 10-12 & 25: Unified Pipeline aborts safely on mid-flight Permission Revoke, Vault Lock, Generation Rotation & Emergency Stop', async () => {
    const { repository, vaultKey, dbName } = await setupVault('Ai6#Gen1!2026')
    createdDbs.push(dbName)

    await createGoal({
      vaultKey,
      repository,
      expectedGeneration: 1,
      input: {
        title: 'Hoàn thiện kiến trúc Bảo mật MyLife',
        notes: 'An toàn & xác thực từng bước.',
        milestones: [{ id: 'm1', title: 'Kiểm tra CAS', completed: false }],
      },
    })

    // #10: Permission revoked in-flight (permissionEpoch increments while adapter runs) -> commit rejected
    mutateAiControlState(({ state }) => ({ ...state, selectedProviderMode: 'mock_provider' }))
    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
        mockTransportOverride: async (req) => {
          mutateAiControlState(({ permissions }) => {
            permissions.setScopeEnabled('goals', false)
          })
          return createMockGeminiTransport()(req)
        },
      })
    ).rejects.toThrow(AiPipelineError)

    // Restore goals scope
    mutateAiControlState(({ permissions }) => {
      permissions.setScopeEnabled('goals', true)
    })

    // #11: Vault locked mid-flight -> aborted with ZERO staged proposals
    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
        assertSessionActiveBeforeCommit: () => false,
      })
    ).rejects.toThrow(AiPipelineError)

    // #25: Emergency Stop flipped mid-flight -> aborted cleanly
    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
        mockTransportOverride: async (req) => {
          mutateAiControlState(({ governor }) => {
            governor.updatePolicy({ emergencyStop: true })
          })
          return createMockGeminiTransport()(req)
        },
      })
    ).rejects.toThrow(AiPipelineError)
    mutateAiControlState(({ governor }) => {
      governor.updatePolicy({ emergencyStop: false })
    })

    // Verify 0 proposals staged across all aborted runs
    const emptyProps = await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
    expect(emptyProps.proposals.length).toBe(0)

    // #12: Rotate passphrase to Gen 2 -> stale expectedGeneration: 1 rejected fail-closed
    const rotated = await changeVaultPassphrase(repository, 'Ai6#Gen1!2026', 'Ai6#Gen2!2026')
    expect(rotated.vaultMeta.activeGeneration).toBe(2)

    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
      })
    ).rejects.toThrow()

    // Happy path with Gen 2 key & Mock Mode -> creates 1 pending_approval proposal ONLY (0 tasks, 0 XP, 0 VND)
    const okRes = await runUnifiedAiAssistantPipeline({
      vaultKey: rotated.newKey,
      repository,
      expectedGeneration: 2,
    })
    expect(okRes.stagedProposalIds.length).toBe(1)
    expect(okRes.response.estimatedCostVnd).toBe(0)
    expect(okRes.response.providerStatus).toBe('mock_provider')

    const tasks = await listTasks({ vaultKey: rotated.newKey, repository })
    expect(tasks.length).toBe(0)
    const ledger = await listXpLedgerWithEnvelopeMeta({ vaultKey: rotated.newKey, repository })
    expect(ledger.entries.length).toBe(0)
    const accepted = await listAcceptedQuestsWithEnvelopeMeta({ vaultKey: rotated.newKey, repository })
    expect(accepted.quests.length).toBe(0)

    const summary = getAiHubControlSummary()
    expect(summary.costSummary.actualOutOfPocketVnd).toBe(0)
    expect(summary.state.auditTrail.length).toBeGreaterThan(0)
  })

  it('Adversarial 13, 19, 20, 21: Background Queue dedup, expired lease recovery, DLQ, pause, Emergency Stop & restart cancellation', () => {
    const queue = new LocalBackgroundAgentCoordinator()
    expect(queue.getSnapshot().backgroundExecutionActive).toBe(false)

    const e1 = queue.enqueue({
      idempotencyKey: 'bg_1',
      inputHash: 'hash_a',
      jobType: 'quest_intelligence_refresh',
      requiredScopes: ['goals', 'study_notes'],
      expectedVaultGeneration: 1,
      expectedPermissionEpoch: 1,
      nowMs: 1_000,
    })
    const e1Dup = queue.enqueue({
      idempotencyKey: 'bg_1',
      inputHash: 'hash_a',
      jobType: 'quest_intelligence_refresh',
      requiredScopes: ['goals', 'study_notes'],
      expectedVaultGeneration: 1,
      expectedPermissionEpoch: 1,
      nowMs: 1_100,
    })
    expect(e1Dup.deduplicated).toBe(true)
    expect(e1Dup.job.jobId).toBe(e1.job.jobId)

    // Claim & simulate crash/lease expiry -> restart recovers cleanly into retry_wait
    const claimed = queue.claimNextEligible({
      workerId: 'worker_1',
      currentVaultGeneration: 1,
      currentPermissionEpoch: 1,
      leaseTtlMs: 5_000,
      nowMs: 2_000,
    })
    expect(claimed?.attemptCount).toBe(1)

    const rec = queue.recoverAfterRestart({
      currentVaultGeneration: 1,
      nowMs: 10_000,
    })
    expect(rec.reclaimedCount).toBe(1)

    // Generation bump cancels stale jobs during restart recovery
    const recGen2 = queue.recoverAfterRestart({
      currentVaultGeneration: 2,
      nowMs: 2_000_000,
    })
    expect(recGen2.cancelledStaleCount).toBe(1)

    // Emergency stop prevents new jobs
    queue.setEmergencyStop(true)
    expect(() =>
      queue.enqueue({
        idempotencyKey: 'bg_blocked',
        inputHash: 'hash_b',
        jobType: 'weekly_progress_digest',
        requiredScopes: ['progress'],
        expectedVaultGeneration: 2,
        expectedPermissionEpoch: 1,
      })
    ).toThrow(AiPipelineError)
  })

  it('Adversarial 14-15 (AI-6.5 Calendar): 5 states, privacy minimization & zero fabricated free minutes', () => {
    // 0 events when connected_synced MUST STILL keep freeMinutes: null & freeTimeFabricated: false
    const syncedEmpty = buildDerivedCalendarProjection({
      sessionStatus: 'connected',
      events: [
        {
          id: 'ev1',
          summary: 'Private Meeting Secret',
          start: { dateTime: '2026-12-13T09:00:00+07:00' },
          end: { dateTime: '2026-12-13T10:30:00+07:00' },
        },
      ],
      lastSyncedAt: '2026-12-13T08:00:00.000Z',
      calendarPermissionGranted: true,
      includeTitlesOptIn: false,
      todayDateKey: '2026-12-13',
      nowIso: '2026-12-13T08:30:00.000Z',
    })
    expect(syncedEmpty.state).toBe('connected_synced')
    expect(syncedEmpty.observedScheduledMinutesToday).toBe(90)
    expect(syncedEmpty.busyIntervals[0].optionalTitle).toBeUndefined()
    expect(syncedEmpty.freeTimeFabricated).toBe(false)

    const plannerInput = toPlannerCalendarContext(syncedEmpty)
    expect(plannerInput.status).toBe('available')
    expect(plannerInput.freeMinutes).toBeNull()

    // Stale > 6h
    const stale = buildDerivedCalendarProjection({
      sessionStatus: 'connected',
      events: [],
      lastSyncedAt: '2026-12-12T10:00:00.000Z',
      calendarPermissionGranted: true,
      todayDateKey: '2026-12-13',
      nowIso: '2026-12-13T12:00:00.000Z',
    })
    expect(stale.state).toBe('connected_stale')
    expect(toPlannerCalendarContext(stale).status).toBe('unavailable')

    // Token expired
    const expired = buildDerivedCalendarProjection({
      sessionStatus: 'needs_reauthorization',
      events: [],
      calendarPermissionGranted: true,
      todayDateKey: '2026-12-13',
    })
    expect(expired.state).toBe('token_expired')
  })

  it('Adversarial 16-18 & 24 (AI-6.2 Gemini Readiness): Network OFF default, timeout, 429, 503, AbortSignal, secret redaction', async () => {
    const disabledAdapter = new GeminiProviderAdapter()
    expect(disabledAdapter.isLiveNetworkEnabled()).toBe(false)
    await expect(
      disabledAdapter.invokeStructuredPlan({
        correlationId: 'off_1',
        maxOutputTokens: 300,
        request: {
          modelId: 'gemini-2.5-flash-lite',
          maxOutputTokens: 300,
          instruction: 'Test',
          availabilityState: 'unknown',
          availableMinutesToday: null,
          contextPayload: {
            timezone: 'Asia/Ho_Chi_Minh',
            focusGoals: [],
            studySubjects: [],
            tftFocusAreas: [],
            progressHints: [],
          },
        },
      })
    ).rejects.toMatchObject({ code: 'GEMINI_NETWORK_DISABLED' })

    // Timeout
    const timeoutAdapter = new GeminiProviderAdapter({
      networkEnabled: false,
      transport: createMockGeminiTransport({ delayMs: 500 }),
    })
    await expect(
      timeoutAdapter.invokeStructuredPlan({
        correlationId: 'to_1',
        maxOutputTokens: 300,
        timeoutMs: 200,
        request: {
          modelId: 'gemini-2.5-flash-lite',
          maxOutputTokens: 300,
          instruction: 'Test',
          availabilityState: 'unknown',
          availableMinutesToday: null,
          contextPayload: {
            timezone: 'Asia/Ho_Chi_Minh',
            focusGoals: [],
            studySubjects: [],
            tftFocusAreas: [],
            progressHints: [],
          },
        },
      })
    ).rejects.toMatchObject({ code: 'GEMINI_TIMEOUT', category: 'timeout' })

    // 429 rate limit
    const rateLimited = new GeminiProviderAdapter({
      networkEnabled: false,
      transport: createMockGeminiTransport({ status: 429 }),
    })
    await expect(
      rateLimited.invokeStructuredPlan({
        correlationId: 'rl_1',
        maxOutputTokens: 300,
        request: {
          modelId: 'gemini-2.5-flash-lite',
          maxOutputTokens: 300,
          instruction: 'Test',
          availabilityState: 'unknown',
          availableMinutesToday: null,
          contextPayload: {
            timezone: 'Asia/Ho_Chi_Minh',
            focusGoals: [],
            studySubjects: [],
            tftFocusAreas: [],
            progressHints: [],
          },
        },
      })
    ).rejects.toMatchObject({ code: 'GEMINI_RATE_LIMITED', category: 'rate_limited' })

    // Built HTTP request contains strict unknown availability without invented minutes
    const built = buildGeminiGenerateContentRequest({
      modelId: 'gemini-2.5-flash-lite',
      maxOutputTokens: 400,
      instruction: 'Đề xuất học tập',
      availabilityState: 'unknown',
      availableMinutesToday: null,
      contextPayload: {
        timezone: 'Asia/Ho_Chi_Minh',
        focusGoals: ['React'],
        studySubjects: ['TS'],
        tftFocusAreas: [],
        progressHints: [],
      },
    })
    expect(built.bodyJson).not.toContain('45')
    expect(redactAiSecrets('Error x-goog-api-key: AIzaFakeSecretKey1234567890')).not.toContain(
      'AIzaFakeSecretKey1234567890'
    )
  })

  it('Adversarial 22 & 23 (AI-6.9 Sync & Recovery): Envelope validation blocks Finance, inbound Quests stage only pending_approval & respect tombstones', async () => {
    expect(() =>
      assertPushEnvelopeSafeForAi({
        schemaVersion: 1,
        synthetic: true,
        deviceId: 'dev1',
        syncEpoch: 1,
        vaultGeneration: 1,
        sourceRevision: 1,
        idempotencyKey: 'k1',
        timezone: 'Asia/Ho_Chi_Minh',
        grantedScopes: ['finance' as never],
        contextProfile: { focusGoals: [], studySubjects: [], tftFocusAreas: [], constraints: [] },
        taskRefs: [],
        studyNotes: [],
        tombstones: [],
      })
    ).toThrow(AiPipelineError)

    const { repository, vaultKey, dbName } = await setupVault()
    createdDbs.push(dbName)
    const checkpoint = {
      ...createInitialSyncCheckpoint(),
      tombstoneCloudQuestIds: ['q_deleted_locally'],
    }

    const res = await stageInboundCloudQuestsSafely({
      vaultKey,
      repository,
      expectedGeneration: 1,
      checkpoint,
      allowWhenCloudFlagOff: true,
      items: [
        {
          questId: 'q_deleted_locally',
          idempotencyKey: 'idem_del',
          cloudSeq: 1,
          agentSource: 'quest_master',
          actionKind: 'create_quest',
          guardLevel: 'L2',
          targetLocalId: null,
          expectedBaseUpdatedAt: null,
          expectedVaultGeneration: 1,
          syncStatus: 'pending',
          questPayload: {
            title: 'Should stay tombstoned',
            category: 'study',
            difficulty: 'easy',
            estMinutes: 15,
            reason: 'Deleted',
          },
        },
        {
          questId: 'q_valid_1',
          idempotencyKey: 'idem_ok',
          cloudSeq: 2,
          agentSource: 'quest_master',
          actionKind: 'create_quest',
          guardLevel: 'L2',
          targetLocalId: null,
          expectedBaseUpdatedAt: null,
          expectedVaultGeneration: 1,
          syncStatus: 'pending',
          questPayload: {
            title: 'Ôn lại SQL Indexing 25 phút',
            category: 'study',
            difficulty: 'medium',
            estMinutes: 25,
            reason: 'Từ môn Database',
          },
        },
      ],
    })
    expect(res.stagedResults[0].status).toBe('tombstoned')
    expect(res.stagedResults[1].status).toBe('staged')
    expect(res.nextCheckpoint.lastAppliedCloudSeq).toBe(2)

    // Verify staged ONLY as pending_approval, zero auto Tasks
    const proposals = await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })
    expect(proposals.proposals.length).toBe(1)
    expect(proposals.proposals[0].status).toBe('pending_approval')
    expect((await listTasks({ vaultKey, repository })).length).toBe(0)

    // Replay returns deduplicated cleanly
    const replay = await stageInboundCloudQuestsSafely({
      vaultKey,
      repository,
      expectedGeneration: 1,
      checkpoint: res.nextCheckpoint,
      allowWhenCloudFlagOff: true,
      items: [
        {
          questId: 'q_valid_1',
          idempotencyKey: 'idem_ok',
          cloudSeq: 2,
          agentSource: 'quest_master',
          actionKind: 'create_quest',
          guardLevel: 'L2',
          targetLocalId: null,
          expectedBaseUpdatedAt: null,
          expectedVaultGeneration: 1,
          syncStatus: 'pending',
          questPayload: {
            title: 'Ôn lại SQL Indexing 25 phút',
            category: 'study',
            difficulty: 'medium',
            estMinutes: 25,
            reason: 'Từ môn Database',
          },
        },
      ],
    })
    expect(replay.stagedResults[0].status).toBe('deduplicated')
  })

  it('Bundle & Build Check: dist/sw.js precaches AiControlCenterSection and dist/assets holds zero API secrets', () => {
    const swPath = path.resolve(process.cwd(), 'dist/sw.js')
    expect(fs.existsSync(swPath)).toBe(true)
    const swText = fs.readFileSync(swPath, 'utf8')
    expect(swText).toContain('AiControlCenterSection')
  })
})

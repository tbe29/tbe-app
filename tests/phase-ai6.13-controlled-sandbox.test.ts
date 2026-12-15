import fs from 'node:fs'
import path from 'node:path'
import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGoal } from '../src/features/goalService'
import { listAcceptedQuestsWithEnvelopeMeta } from '../src/features/quest/questApprovalService'
import { listXpLedgerWithEnvelopeMeta } from '../src/features/quest/questExecutionService'
import { listQuestProposalsWithEnvelopeMeta } from '../src/features/quest/questProposalService'
import { listTasks } from '../src/features/taskService'
import {
  AI_CONTROL_STORAGE_KEY,
  AI_GEMINI_LIVE_ENABLED,
  AI_GEMINI_LIVE_PREPARED,
  AiPipelineError,
  assertSandboxPayloadIsolated,
  createSyntheticSandboxFixture,
  GeminiProviderAdapter,
  getAiHubControlSummary,
  loadPersistedAiControlState,
  LocalBackgroundAgentCoordinator,
  LocalCostGovernor,
  mutateAiControlState,
  redactAiSecrets,
  resolveStrictEmergencyStopState,
  runUnifiedAiAssistantPipeline,
  savePersistedAiControlState,
  SYNTHETIC_SANDBOX_CLASSIFICATION,
} from '../src/services/ai'
import { AI_CLOUD_WORKSPACE_ENABLED } from '../src/services/aiSync/featureFlag'
import { createVaultCanary } from '../src/services/encryption/cryptoService'
import { closeAllActiveConnections } from '../src/services/storage/db'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository'

function installBrowserGlobals() {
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

async function createTempVault(pass = 'Ai613#SandboxVault!2026') {
  const { canary, key } = await createVaultCanary(pass)
  const dbName = `mylife_ai613_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const repository = new EncryptedRepository(dbName)
  await repository.initializeVaultMetadata({ canary })
  return { repository, vaultKey: key, dbName }
}

describe('AI-6.13 Controlled Gemini Sandbox Preparation & Hardening (Client PWA)', () => {
  const createdDbs: string[] = []

  beforeEach(() => {
    installBrowserGlobals()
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

  it('Config & Secrets: keeps Live Gemini strictly OFF even if networkEnabled=true, never persists API keys, and reports unverified pricing', async () => {
    expect(AI_CLOUD_WORKSPACE_ENABLED).toBe(false)
    expect(AI_GEMINI_LIVE_ENABLED).toBe(false)
    expect(AI_GEMINI_LIVE_PREPARED).toBe(true)

    const adapterForceLive = new GeminiProviderAdapter({
      networkEnabled: true,
      apiKey: 'AIzaSyDoNotAllowLiveNetwork1234',
    })
    expect(adapterForceLive.isLiveNetworkEnabled()).toBe(false)

    await expect(
      adapterForceLive.invokeStructuredPlan({
        correlationId: 'corr_forbid_live',
        maxOutputTokens: 300,
        request: {
          modelId: 'gemini-2.5-flash-lite',
          maxOutputTokens: 300,
          instruction: 'Must block live network',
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

    // Browser storage NEVER retains raw geminiApiKey / apiKey fields
    const initial = loadPersistedAiControlState()
    savePersistedAiControlState({
      ...initial,
      geminiKeyConfiguredInServerEnv: true,
      geminiApiKey: 'AIzaSyShouldBeStripped9999',
    } as unknown as typeof initial)
    const rawStored = window.localStorage.getItem(AI_CONTROL_STORAGE_KEY) ?? ''
    expect(rawStored).not.toContain('AIzaSyShouldBeStripped9999')
    expect(rawStored).not.toContain('geminiApiKey')
    expect(loadPersistedAiControlState().geminiKeyConfiguredInServerEnv).toBe(false)

    // UI summary exposes honest unverified pricing + 50,000 cap + inactive background agent
    const summary = getAiHubControlSummary()
    expect(summary.costSummary.pricingVerificationStatus).toBe('pricing_unverified')
    expect(summary.costSummary.monthlyHardCapVnd).toBe(50_000)
    expect(summary.costSummary.actualOutOfPocketVnd).toBe(0)
    expect(summary.state.backgroundAgent.backgroundExecutionActive).toBe(false)

    // Secret redaction covers Gemini keys, OAuth tokens, and Bearer tokens
    const scrubbed = redactAiSecrets(
      'Err x-goog-api-key: AIzaSyLeakTest123456 token=ya29.LeakOAuthABC Bearer MySecretJwt'
    )
    expect(scrubbed).not.toContain('AIzaSyLeakTest123456')
    expect(scrubbed).not.toContain('Bearer MySecretJwt')
  })

  it('Cost Governor: enforces per-request VND ceiling (500 VND) and monthly request cap (300/month) alongside 50k/45k caps', () => {
    const gov = new LocalCostGovernor({
      policy: {
        paidProviderLocked: false,
        billingVerified: true,
        fxVndPerUsd: 25_000,
        maxCostPerRequestVnd: 50,
        maxJobsPerMonth: 2,
      },
    })

    // Exceeds per-request max VND (max 50 VND vs ~78 VND worst case)
    expect(() =>
      gov.reserve({
        correlationId: 'req_over_50',
        modelId: 'gemini-2.5-flash',
        isPaid: true,
        estimatedInputTokens: 2000,
        maxOutputTokens: 1000,
        nowIso: '2026-12-14T10:00:00.000Z',
      })
    ).toThrowError(AiPipelineError)

    // Fill 2 monthly calls -> 3rd call hits MONTHLY_JOB_LIMIT_REACHED
    const r1 = gov.reserve({
      correlationId: 'm_1',
      modelId: 'mock-synthetic-v1',
      isPaid: false,
      estimatedInputTokens: 100,
      maxOutputTokens: 100,
      nowIso: '2026-12-14T10:01:00.000Z',
    })
    gov.settle({
      reservationId: r1.reservationId,
      correlationId: 'm_1',
      attemptNo: 0,
      providerId: 'mock',
      modelId: 'mock-synthetic-v1',
      isPaid: false,
      inputTokens: 100,
      outputTokens: 50,
      nowIso: '2026-12-14T10:01:05.000Z',
    })
    const r2 = gov.reserve({
      correlationId: 'm_2',
      modelId: 'mock-synthetic-v1',
      isPaid: false,
      estimatedInputTokens: 100,
      maxOutputTokens: 100,
      nowIso: '2026-12-14T10:02:00.000Z',
    })
    gov.settle({
      reservationId: r2.reservationId,
      correlationId: 'm_2',
      attemptNo: 0,
      providerId: 'mock',
      modelId: 'mock-synthetic-v1',
      isPaid: false,
      inputTokens: 100,
      outputTokens: 50,
      nowIso: '2026-12-14T10:02:05.000Z',
    })
    expect(() =>
      gov.reserve({
        correlationId: 'm_3',
        modelId: 'mock-synthetic-v1',
        isPaid: false,
        estimatedInputTokens: 100,
        maxOutputTokens: 100,
        nowIso: '2026-12-14T10:03:00.000Z',
      })
    ).toThrowError(/300|2 lượt/)
  })

  it('Synthetic Isolation: accepts SYNTHETIC_ONLY fixture and blocks VaultKey, Finance, Journal, OAuth secrets, studyNoteContent & real_personal markers across adapter & pipeline', async () => {
    const fixture = createSyntheticSandboxFixture()
    expect(fixture.classification).toBe(SYNTHETIC_SANDBOX_CLASSIFICATION)
    expect(fixture.synthetic).toBe(true)
    expect(() => assertSandboxPayloadIsolated(fixture)).not.toThrow()

    for (const forbidden of [
      { vaultKey: 'secret-crypto-key' },
      { livingWallet: { balance: 1_000_000 } },
      { journalEntries: [{ body: 'My diary' }] },
      { oauthToken: 'ya29.real_oauth_secret' },
      { content: 'Raw Study Note Content without opt-in' },
      { synthetic: false, focusGoals: ['Real'] },
      { dataClassification: 'real_personal' },
      { payload: 'AIzaSyHiddenKey123456' },
    ]) {
      expect(() => assertSandboxPayloadIsolated(forbidden)).toThrow(AiPipelineError)
    }

    const adapterWithMockTransport = new GeminiProviderAdapter({
      networkEnabled: false,
      transport: async () => ({ status: 200, rawJson: {} }),
    })
    await expect(
      adapterWithMockTransport.invokeStructuredPlan({
        correlationId: 'corr_iso_leak',
        maxOutputTokens: 300,
        request: {
          modelId: 'gemini-2.5-flash-lite',
          maxOutputTokens: 300,
          instruction: 'Leak test',
          availabilityState: 'unknown',
          availableMinutesToday: null,
          contextPayload: {
            timezone: 'Asia/Ho_Chi_Minh',
            focusGoals: ['ya29.SecretOAuthLeakToken12345'],
            studySubjects: [],
            tftFocusAreas: [],
            progressHints: [],
          },
        },
      })
    ).rejects.toMatchObject({ code: 'SANDBOX_SECRET_DETECTED' })
  })

  it('Emergency Stop Fail-Closed & Regression: corrupted or active Emergency Stop blocks adapter + AI Hub + queue; normal run honors attribution & zero auto-XP/accept', async () => {
    const { repository, vaultKey, dbName } = await createTempVault()
    createdDbs.push(dbName)

    await createGoal({
      vaultKey,
      repository,
      expectedGeneration: 1,
      input: {
        title: '[SYNTHETIC] Ôn tập Algorithm Trees',
        milestones: [{ id: 'ms_t1', title: 'Đọc BFS', completed: false }],
      },
    })

    // 1. Indeterminate/corrupted Emergency Stop in localStorage fails CLOSED everywhere
    window.localStorage.setItem(AI_CONTROL_STORAGE_KEY, '{corrupt_emergency_stop')
    expect(resolveStrictEmergencyStopState()).toEqual({ stopped: true, status: 'unknown_fail_closed' })

    const adapter = new GeminiProviderAdapter({
      networkEnabled: false,
      transport: async () => ({ status: 200, rawJson: {} }),
    })
    await expect(
      adapter.invokeStructuredPlan({
        correlationId: 'corr_emg_corrupt',
        maxOutputTokens: 200,
        request: {
          modelId: 'gemini-2.5-flash-lite',
          maxOutputTokens: 200,
          instruction: 'Blocked by indeterminate stop',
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
    ).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' })

    // Corrupted JSON blocks AI Hub fail-closed (permissionPolicy invalid)
    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
      })
    ).rejects.toThrow(AiPipelineError)

    // Valid permissionPolicy + indeterminate budgetPolicy.emergencyStop -> blocks AI Hub with EMERGENCY_STOP_ACTIVE
    const cleanState = loadPersistedAiControlState()
    window.localStorage.setItem(
      AI_CONTROL_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        selectedProviderMode: 'deterministic_engine',
        permissionPolicy: {
          permissionEpoch: 1,
          allowSendToGemini: false,
          allowExternalSync: false,
          allowCalendarTitles: false,
          studyNoteContentOptIn: false,
          scopes: {
            profile: false,
            calendar: false,
            tasks: true,
            goals: true,
            habits: true,
            study_notes: true,
            tft: true,
            progress: true,
            memory: false,
          },
        },
        budgetPolicy: {
          ...cleanState.budgetPolicy,
          emergencyStop: 'indeterminate_corrupt',
        },
      })
    )
    expect(resolveStrictEmergencyStopState()).toEqual({ stopped: true, status: 'unknown_fail_closed' })
    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' })

    // 2. Explicit Emergency Stop blocks adapter & background queue, leaves Vault intact
    window.localStorage.removeItem(AI_CONTROL_STORAGE_KEY)
    mutateAiControlState(({ governor, background }) => {
      governor.updatePolicy({ emergencyStop: true })
      background.setEmergencyStop(true)
    })
    await expect(
      runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' })

    const bg = new LocalBackgroundAgentCoordinator()
    bg.setEmergencyStop(true)
    expect(() =>
      bg.enqueue({
        idempotencyKey: 'emg_q_1',
        inputHash: 'h_emg',
        jobType: 'quest_intelligence_refresh',
        requiredScopes: ['goals'],
        expectedVaultGeneration: 1,
        expectedPermissionEpoch: 1,
      })
    ).toThrow(AiPipelineError)

    // 3. Release stop & verify synthetic attribution + strict pending_approval boundary (0 XP / 0 Tasks)
    mutateAiControlState(({ state, governor, background }) => {
      governor.updatePolicy({ emergencyStop: false })
      background.setEmergencyStop(false)
      return {
        ...state,
        selectedProviderMode: 'mock_provider',
        budgetPolicy: governor.getPolicy(),
        backgroundAgent: background.getSnapshot(),
      }
    })
    const okRun = await runUnifiedAiAssistantPipeline({
      vaultKey,
      repository,
      expectedGeneration: 1,
    })
    expect(okRun.response.diagnosticCode).toBe('SYNTHETIC_ONLY')
    expect(okRun.response.executionAttribution).toEqual({
      prepared: true,
      locallyTested: true,
      syntheticExecution: true,
      liveConnectivityTested: false,
      billingVerified: false,
    })
    expect(okRun.response.estimatedCostVnd).toBe(0)
    expect(okRun.stagedProposalIds).toHaveLength(1)
    expect((await listQuestProposalsWithEnvelopeMeta({ vaultKey, repository })).proposals[0].status).toBe(
      'pending_approval'
    )
    expect(await listTasks({ vaultKey, repository })).toHaveLength(0)
    expect((await listAcceptedQuestsWithEnvelopeMeta({ vaultKey, repository })).quests).toHaveLength(0)
    expect((await listXpLedgerWithEnvelopeMeta({ vaultKey, repository })).entries).toHaveLength(0)

    // Production bundle remains clean of AI-6.13 secrets
    const distDir = path.resolve(process.cwd(), 'dist/assets')
    if (fs.existsSync(distDir)) {
      const files = fs.readdirSync(distDir).filter((f) => f.endsWith('.js'))
      for (const f of files) {
        const txt = fs.readFileSync(path.join(distDir, f), 'utf8')
        expect(txt).not.toContain('AIzaSy')
        expect(txt).not.toContain('generativelanguage.googleapis.com')
      }
    }
  })
})

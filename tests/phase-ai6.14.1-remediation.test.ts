import { indexedDB as fakeIndexedDB } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadPermittedQuestVaultContext } from '../src/features/quest/adaptiveDifficultyService'
import {
  AI_CONTROL_STORAGE_KEY,
  AI_GEMINI_LIVE_ENABLED,
  AiPipelineError,
  computeFailClosedCostVnd,
  GeminiProviderAdapter,
  loadPersistedAiControlState,
  LocalCostGovernor,
} from '../src/services/ai'
import { AI_CLOUD_WORKSPACE_ENABLED } from '../src/services/aiSync/featureFlag'
import { seedSyntheticPhase4Fixture } from '../src/testFixtures/syntheticFixtures'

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
}

describe('AI-6.14.1 Client Cost Governor Numeric Hardening & Flag Regression', () => {
  beforeEach(() => {
    installBrowserGlobals()
    window.localStorage.removeItem(AI_CONTROL_STORAGE_KEY)
  })

  afterEach(() => {
    window.localStorage.removeItem(AI_CONTROL_STORAGE_KEY)
  })

  it('keeps Gemini Live and Cloud Workspace hard-disabled', () => {
    expect(AI_GEMINI_LIVE_ENABLED).toBe(false)
    expect(AI_CLOUD_WORKSPACE_ENABLED).toBe(false)
  })

  it('HIGH-2B & 2C (Client): fails closed on NaN/Infinity/negative/oversized caps in localStorage and LocalCostGovernor', () => {
    window.localStorage.setItem(
      AI_CONTROL_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        selectedProviderMode: 'mock_provider',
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
            habits: false,
            study_notes: false,
            tft: false,
            progress: false,
            memory: false,
          },
        },
        budgetPolicy: {
          monthlyHardCapVnd: 'not-a-number',
          internalStopVnd: -500,
          dailyHardCapVnd: 99999999,
          maxCostPerRequestVnd: 99999999,
          maxJobsPerDay: 999999,
          maxJobsPerMonth: 999999,
          maxTokensPerCall: 999999,
          maxOutputTokens: 999999,
          paidProviderLocked: false,
          billingVerified: true,
          emergencyStop: false,
          providerKillSwitch: false,
          fxVndPerUsd: 25_000,
        },
        usageLedger: [
          {
            usageKey: 'u1:0',
            correlationId: 'u1',
            attemptNo: 0,
            monthKey: '2026-12',
            dateKey: '2026-12-15',
            providerId: 'mock',
            modelId: 'mock-synthetic-v1',
            isPaid: false,
            inputTokens: 100,
            outputTokens: 50,
            estimatedCostVnd: 60_000,
            createdAt: '2026-12-15T10:00:00.000Z',
          },
        ],
        auditTrail: [],
        backgroundAgent: {
          backgroundExecutionActive: true,
          pausedByUser: false,
          emergencyStop: false,
          jobs: [],
        },
      })
    )

    const loaded = loadPersistedAiControlState()
    expect(loaded.emergencyStopStatus).toBe('unknown_fail_closed')
    expect(loaded.budgetPolicy.emergencyStop).toBe(true)
    expect(loaded.budgetPolicy.monthlyHardCapVnd).toBe(50_000)
    expect(loaded.budgetPolicy.internalStopVnd).toBe(45_000)
    expect(loaded.budgetPolicy.dailyHardCapVnd).toBe(1_600)
    expect(loaded.budgetPolicy.maxCostPerRequestVnd).toBe(500)
    expect(loaded.budgetPolicy.maxJobsPerDay).toBe(25)
    expect(loaded.budgetPolicy.maxJobsPerMonth).toBe(300)
    expect(loaded.budgetPolicy.maxTokensPerCall).toBe(4_000)
    expect(loaded.budgetPolicy.maxOutputTokens).toBe(1_000)
    expect(loaded.backgroundAgent.backgroundExecutionActive).toBe(false)

    // Even if caller resets emergencyStop to false on a direct LocalCostGovernor instance,
    // all caps are clamped AND 60,000 VND ledger blocks reservation at 50,000 VND cap!
    const gov = new LocalCostGovernor({
      policy: { ...loaded.budgetPolicy, emergencyStop: false },
      ledger: loaded.usageLedger,
    })
    expect(() =>
      gov.reserve({
        correlationId: 'c_over_50k',
        modelId: 'gemini-2.5-flash-lite',
        isPaid: true,
        estimatedInputTokens: 100,
        maxOutputTokens: 100,
        nowIso: '2026-12-15T12:00:00.000Z',
      })
    ).toThrowError(AiPipelineError)

    // NaN / Infinity / negative inputs rejected cleanly in updatePolicy, computeFailClosedCostVnd, and reserve
    for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) {
      expect(() => gov.updatePolicy({ maxCostPerRequestVnd: badNum })).toThrowError(AiPipelineError)
      expect(() =>
        computeFailClosedCostVnd({
          modelId: 'gemini-2.5-flash-lite',
          isPaid: true,
          inputTokens: badNum,
          outputTokens: 10,
          fxVndPerUsd: 25_000,
        })
      ).toThrowError(AiPipelineError)
      expect(() =>
        gov.reserve({
          correlationId: `bad_${String(badNum)}`,
          modelId: 'mock-synthetic-v1',
          isPaid: false,
          estimatedInputTokens: badNum,
          maxOutputTokens: 100,
          nowIso: '2026-12-15T12:00:00.000Z',
        })
      ).toThrowError(AiPipelineError)
    }

    // Corrupted usageLedger entry in localStorage triggers unknown_fail_closed
    window.localStorage.setItem(
      AI_CONTROL_STORAGE_KEY,
      JSON.stringify({
        ...loaded,
        emergencyStopStatus: 'inactive',
        budgetPolicy: { ...loaded.budgetPolicy, emergencyStop: false },
        usageLedger: [{ usageKey: 'bad', estimatedCostVnd: null, inputTokens: -1, outputTokens: 0 }],
      })
    )
    const corruptedLedgerLoaded = loadPersistedAiControlState()
    expect(corruptedLedgerLoaded.emergencyStopStatus).toBe('unknown_fail_closed')
    expect(corruptedLedgerLoaded.budgetPolicy.emergencyStop).toBe(true)
  })

  it('D-4 & D-5: skips quests decryption when only non-quest scopes granted and removes unreachable Gemini client fetch', async () => {
    const vault = await seedSyntheticPhase4Fixture({ includeQuestProposals: true })
    const meta = (await vault.repository.getVaultMetadata())!
    const listSpy = vi.spyOn(vault.repository, 'listDecryptedRecords')

    // Grant ONLY profile + calendar + memory (no tasks/goals/habits/study_notes/tft/progress) -> MUST NOT decrypt quests!
    const ctx = await loadPermittedQuestVaultContext({
      vaultKey: vault.vaultKey,
      repository: vault.repository,
      expectedGeneration: meta.activeGeneration,
      allowedScopes: ['profile', 'calendar', 'memory'],
    })
    expect(ctx.quests).toEqual([])
    expect(ctx.proposals).toEqual([])
    expect(listSpy).not.toHaveBeenCalled()

    // GeminiProviderAdapter without explicit mock transport NEVER invokes globalThis.fetch
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const adapter = new GeminiProviderAdapter({
        networkEnabled: true,
        apiKey: 'AIzaSyFakeClientKeyNeverSent123',
      })
      expect(adapter.isLiveNetworkEnabled()).toBe(false)
      await expect(
        adapter.invokeStructuredPlan({
          correlationId: 'd5_no_fetch',
          maxOutputTokens: 200,
          request: {
            modelId: 'gemini-2.5-flash-lite',
            maxOutputTokens: 200,
            instruction: 'Must block without mock transport',
            contextSummary: {
              permittedScopes: ['tasks'],
              focusGoals: [],
              studySubjects: [],
              openTaskCount: 0,
              activeHabitCount: 0,
              calendarAvailabilityState: 'unknown',
              calendarFreeMinutesToday: null,
            },
          },
        })
      ).rejects.toMatchObject({ code: 'GEMINI_NETWORK_DISABLED' })
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

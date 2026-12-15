/**
 * MyLife — Phase AI-6.11 Lightweight Non-Sensitive AI Control Store
 *
 * Kept intentionally dependency-free from Quest/RPG/Execution engines so Home
 * (`DashboardSection`) displays live provider & budget status without bloating
 * the main entry bundle. Lazy Settings chunks (`AiControlCenterSection`,
 * `QuestApprovalSection`) import the full AI orchestration separately.
 */

import type { AiAuditLogEntry, AiProviderRuntimeStatus } from './aiContracts'
import {
  AiPermissionManager,
  createDefaultAiPermissionPolicy,
  createLockedEmptyPermissionPolicy,
  normalizePermittedAiScopes,
  resolveStrictAiPermissionPolicy,
  type AiPermissionPolicy,
} from './aiPermissionService'
import type { AiPermissionScope } from './aiContracts'
import {
  LocalBackgroundAgentCoordinator,
  type LocalBackgroundAgentSnapshot,
} from './backgroundAgentLocal'
import {
  getDefaultLocalBudgetPolicy,
  LocalCostGovernor,
  type CostStatusSummary,
  type LocalBudgetPolicyState,
  type LocalUsageLedgerEntry,
} from './localCostGovernor'

export const AI_CONTROL_STORAGE_KEY = 'mylife_ai_control_v1'
export type SelectedLocalProviderMode = 'deterministic_engine' | 'mock_provider'

export interface PersistedAiControlState {
  schemaVersion: 1
  selectedProviderMode: SelectedLocalProviderMode
  geminiKeyConfiguredInServerEnv: boolean
  permissionPolicyStatus?: 'active' | 'corrupted_fail_closed'
  emergencyStopStatus?: 'inactive' | 'active' | 'unknown_fail_closed'
  permissionPolicy: AiPermissionPolicy
  budgetPolicy: LocalBudgetPolicyState
  usageLedger: LocalUsageLedgerEntry[]
  auditTrail: AiAuditLogEntry[]
  backgroundAgent: LocalBackgroundAgentSnapshot
}

type StateListener = () => void
const stateListeners = new Set<StateListener>()

export function subscribeAiControlState(listener: StateListener): () => void {
  stateListeners.add(listener)
  return () => stateListeners.delete(listener)
}

function notifyAiControlListeners(): void {
  for (const listener of stateListeners) {
    listener()
  }
}

export function createInitialPersistedAiControlState(): PersistedAiControlState {
  return {
    schemaVersion: 1,
    selectedProviderMode: 'deterministic_engine',
    geminiKeyConfiguredInServerEnv: false,
    permissionPolicyStatus: 'active',
    emergencyStopStatus: 'inactive',
    permissionPolicy: createDefaultAiPermissionPolicy(),
    budgetPolicy: getDefaultLocalBudgetPolicy(),
    usageLedger: [],
    auditTrail: [],
    backgroundAgent: {
      backgroundExecutionActive: false,
      pausedByUser: false,
      emergencyStop: false,
      jobs: [],
    },
  }
}

export function loadPersistedAiControlState(): PersistedAiControlState {
  const fallback = createInitialPersistedAiControlState()
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  try {
    const raw = window.localStorage.getItem(AI_CONTROL_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<PersistedAiControlState>
    if (!parsed || parsed.schemaVersion !== 1) {
      return {
        ...fallback,
        permissionPolicyStatus: 'corrupted_fail_closed',
        emergencyStopStatus: 'unknown_fail_closed',
        permissionPolicy: createLockedEmptyPermissionPolicy(),
        budgetPolicy: {
          ...fallback.budgetPolicy,
          emergencyStop: true,
          paidProviderLocked: true,
        },
      }
    }
    const permCheck = resolveStrictAiPermissionPolicy(parsed.permissionPolicy)
    if (!permCheck.valid) {
      return {
        ...fallback,
        permissionPolicyStatus: 'corrupted_fail_closed',
        emergencyStopStatus: 'unknown_fail_closed',
        permissionPolicy: createLockedEmptyPermissionPolicy(),
        budgetPolicy: {
          ...fallback.budgetPolicy,
          emergencyStop: true,
          paidProviderLocked: true,
        },
      }
    }
    const defaultBudget = getDefaultLocalBudgetPolicy()
    const rawBudget = parsed.budgetPolicy as Partial<LocalBudgetPolicyState> | undefined
    const budgetCorrupted =
      !rawBudget ||
      typeof rawBudget !== 'object' ||
      (rawBudget.emergencyStop !== undefined && typeof rawBudget.emergencyStop !== 'boolean')
    const resolvedEmergencyStop = budgetCorrupted ? true : rawBudget?.emergencyStop === true
    const emergencyStopStatus: PersistedAiControlState['emergencyStopStatus'] = budgetCorrupted
      ? 'unknown_fail_closed'
      : resolvedEmergencyStop
        ? 'active'
        : 'inactive'

    return {
      schemaVersion: 1,
      selectedProviderMode:
        parsed.selectedProviderMode === 'mock_provider' ? 'mock_provider' : 'deterministic_engine',
      geminiKeyConfiguredInServerEnv: false,
      permissionPolicyStatus: 'active',
      emergencyStopStatus,
      permissionPolicy: permCheck.policy,
      budgetPolicy: {
        ...defaultBudget,
        ...(rawBudget ?? {}),
        monthlyHardCapVnd: Math.min(50_000, Number(rawBudget?.monthlyHardCapVnd ?? 50_000)),
        internalStopVnd: Math.min(45_000, Number(rawBudget?.internalStopVnd ?? 45_000)),
        paidProviderLocked: rawBudget?.paidProviderLocked !== false,
        emergencyStop: resolvedEmergencyStop,
      },
      usageLedger: Array.isArray(parsed.usageLedger) ? parsed.usageLedger.slice(-100) : [],
      auditTrail: Array.isArray(parsed.auditTrail) ? parsed.auditTrail.slice(-80) : [],
      backgroundAgent: parsed.backgroundAgent
        ? {
            backgroundExecutionActive: false,
            pausedByUser: parsed.backgroundAgent.pausedByUser === true,
            emergencyStop: parsed.backgroundAgent.emergencyStop === true,
            jobs: Array.isArray(parsed.backgroundAgent.jobs) ? parsed.backgroundAgent.jobs.slice(-30) : [],
          }
        : fallback.backgroundAgent,
    }
  } catch {
    return {
      ...fallback,
      permissionPolicyStatus: 'corrupted_fail_closed',
      emergencyStopStatus: 'unknown_fail_closed',
      permissionPolicy: createLockedEmptyPermissionPolicy(),
      budgetPolicy: {
        ...fallback.budgetPolicy,
        emergencyStop: true,
        paidProviderLocked: true,
      },
    }
  }
}

export function resolveStrictEmergencyStopState(): {
  stopped: boolean
  status: 'inactive' | 'active' | 'unknown_fail_closed'
} {
  if (typeof window !== 'undefined' && window.localStorage) {
    const raw = window.localStorage.getItem(AI_CONTROL_STORAGE_KEY)
    if (raw === null) {
      return { stopped: false, status: 'inactive' }
    }
    const state = loadPersistedAiControlState()
    if (state.emergencyStopStatus === 'unknown_fail_closed') {
      return { stopped: true, status: 'unknown_fail_closed' }
    }
    if (state.budgetPolicy.emergencyStop) {
      return { stopped: true, status: 'active' }
    }
    return { stopped: false, status: 'inactive' }
  }
  return { stopped: false, status: 'inactive' }
}

export function resolveEffectivePermittedAiScopes(params?: {
  allowedScopes?: ReadonlyArray<AiPermissionScope>
  permissionPolicy?: Partial<AiPermissionPolicy> | null
}): AiPermissionScope[] {
  if (params?.allowedScopes !== undefined) {
    return params.allowedScopes.filter((scope) => {
      const clean = String(scope).toLowerCase()
      return clean !== 'finance' && clean !== 'journal'
    })
  }
  if (params?.permissionPolicy !== undefined) {
    return normalizePermittedAiScopes(params.permissionPolicy)
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    const raw = window.localStorage.getItem(AI_CONTROL_STORAGE_KEY)
    if (raw !== null) {
      const state = loadPersistedAiControlState()
      if (state.permissionPolicyStatus === 'corrupted_fail_closed') {
        return []
      }
      return normalizePermittedAiScopes(state.permissionPolicy)
    }
  }
  return normalizePermittedAiScopes(createDefaultAiPermissionPolicy())
}

export function savePersistedAiControlState(state: PersistedAiControlState): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const sanitizedRecord: Record<string, unknown> = { ...(state as unknown as Record<string, unknown>) }
      delete sanitizedRecord.geminiApiKey
      delete sanitizedRecord.apiKey
      window.localStorage.setItem(AI_CONTROL_STORAGE_KEY, JSON.stringify(sanitizedRecord))
    } catch {
      // Ignore storage quota issues cleanly
    }
  }
  notifyAiControlListeners()
}

export function resolveHonestProviderStatus(state: PersistedAiControlState): AiProviderRuntimeStatus {
  if (state.budgetPolicy.emergencyStop || state.budgetPolicy.providerKillSwitch) {
    return 'provider_unavailable'
  }
  if (state.geminiKeyConfiguredInServerEnv) {
    return 'gemini_configured_inactive'
  }
  return state.selectedProviderMode === 'mock_provider' ? 'mock_provider' : 'deterministic_engine'
}

export function getAiHubControlSummary(nowIso = new Date().toISOString()): {
  state: PersistedAiControlState
  providerStatus: AiProviderRuntimeStatus
  costSummary: CostStatusSummary
} {
  const state = loadPersistedAiControlState()
  const governor = new LocalCostGovernor({
    policy: state.budgetPolicy,
    ledger: state.usageLedger,
  })
  return {
    state,
    providerStatus: resolveHonestProviderStatus(state),
    costSummary: governor.getSummary(nowIso),
  }
}

export function mutateAiControlState(
  updater: (ctx: {
    state: PersistedAiControlState
    permissions: AiPermissionManager
    governor: LocalCostGovernor
    background: LocalBackgroundAgentCoordinator
  }) => PersistedAiControlState | void
): PersistedAiControlState {
  const current = loadPersistedAiControlState()
  const permissions = new AiPermissionManager({
    policy: current.permissionPolicy,
    auditTrail: current.auditTrail,
  })
  const governor = new LocalCostGovernor({
    policy: current.budgetPolicy,
    ledger: current.usageLedger,
  })
  const background = new LocalBackgroundAgentCoordinator(current.backgroundAgent)

  const maybeNext = updater({ state: current, permissions, governor, background })
  const next: PersistedAiControlState = maybeNext ?? {
    ...current,
    permissionPolicy: permissions.getPolicy(),
    budgetPolicy: governor.getPolicy(),
    usageLedger: governor.getLedger(),
    auditTrail: permissions.getAuditTrail(),
    backgroundAgent: background.getSnapshot(),
  }
  savePersistedAiControlState(next)
  return next
}

/**
 * MyLife – Authoritative Module Registry (Phase AI-6.0 / CTO-02 Remediation)
 *
 * Classifies all 17 declared ModuleKey values explicitly so reserved placeholders
 * cannot imply active persistence or unsupported AI permissions, while preserving
 * 100% compatibility with existing Vault records and Backup/Restore.
 */

import type { ModuleKey } from '../../types/models'

export type ModuleLifecycleState = 'implemented' | 'reserved_inactive'

export interface AuthoritativeModuleDescriptor {
  readonly module: ModuleKey
  readonly status: ModuleLifecycleState
  readonly aiReadable: boolean
  readonly permanentlyProhibitedForAi: boolean
  readonly schemaValidated: boolean
  readonly description: string
}

export const AUTHORITATIVE_MODULE_REGISTRY: Readonly<Record<ModuleKey, AuthoritativeModuleDescriptor>> = {
  settings: {
    module: 'settings',
    status: 'implemented',
    aiReadable: false,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'App appearance & idle auto-lock settings',
  },
  dashboard: {
    module: 'dashboard',
    status: 'implemented',
    aiReadable: false,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Home dashboard widget layout metadata',
  },
  profile: {
    module: 'profile',
    status: 'implemented',
    aiReadable: true,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Personal profile display name metadata (avatar excluded from AI)',
  },
  goals: {
    module: 'goals',
    status: 'implemented',
    aiReadable: true,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Personal goals and milestone progress',
  },
  tasks: {
    module: 'tasks',
    status: 'implemented',
    aiReadable: true,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Task list items',
  },
  habits: {
    module: 'habits',
    status: 'implemented',
    aiReadable: true,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Habit definitions and completion date keys',
  },
  finance: {
    module: 'finance',
    status: 'implemented',
    aiReadable: false,
    permanentlyProhibitedForAi: true,
    schemaValidated: true,
    description: 'Living & Savings Wallets, weekly budgets, legacy transactions — PERMANENTLY LOCKED FROM AI',
  },
  study_notes: {
    module: 'study_notes',
    status: 'implemented',
    aiReadable: true,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Study subject metadata (content requires explicit per-note or scope opt-in)',
  },
  journal: {
    module: 'journal',
    status: 'implemented',
    aiReadable: false,
    permanentlyProhibitedForAi: true,
    schemaValidated: true,
    description: 'Private personal journal entries — PERMANENTLY LOCKED FROM AI',
  },
  quests: {
    module: 'quests',
    status: 'implemented',
    aiReadable: true,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Quest proposals & active/completed Quests',
  },
  rpg_profile: {
    module: 'rpg_profile',
    status: 'implemented',
    aiReadable: true,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Authoritative Personal RPG profile projection',
  },
  xp_ledger: {
    module: 'xp_ledger',
    status: 'implemented',
    aiReadable: true,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Append-only verified XP Ledger entries',
  },
  schedule: {
    module: 'schedule',
    status: 'implemented',
    aiReadable: false,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Encrypted local offline Google Calendar event snapshot (no OAuth tokens persisted; AI still uses RAM session only)',
  },
  habit_logs: {
    module: 'habit_logs',
    status: 'reserved_inactive',
    aiReadable: false,
    permanentlyProhibitedForAi: false,
    schemaValidated: false,
    description: 'Reserved placeholder (habit completions currently stored on HabitItem.completedDates)',
  },
  tft_profile: {
    module: 'tft_profile',
    status: 'reserved_inactive',
    aiReadable: false,
    permanentlyProhibitedForAi: false,
    schemaValidated: false,
    description: 'Reserved placeholder for future local TFT module',
  },
  tft_snapshots: {
    module: 'tft_snapshots',
    status: 'reserved_inactive',
    aiReadable: false,
    permanentlyProhibitedForAi: false,
    schemaValidated: false,
    description: 'Reserved placeholder for future local TFT snapshots',
  },
  tft_matches: {
    module: 'tft_matches',
    status: 'implemented',
    aiReadable: false,
    permanentlyProhibitedForAi: false,
    schemaValidated: true,
    description: 'Encrypted local TFT match reviews and tactical mistake logs (Backup v1 compatible)',
  },
}

export function getModuleDescriptor(module: ModuleKey): AuthoritativeModuleDescriptor {
  return AUTHORITATIVE_MODULE_REGISTRY[module]
}

export function isModulePermittedForAiContext(module: ModuleKey): boolean {
  const entry = AUTHORITATIVE_MODULE_REGISTRY[module]
  return entry.status === 'implemented' && entry.aiReadable && !entry.permanentlyProhibitedForAi
}

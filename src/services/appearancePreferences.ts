import type { AccentChoice, ThemeChoice } from '../features/settings/settingsConstants'
import { MutationConflictError } from '../features/mutationGuard'
import { DEFAULT_IDLE_LOCK_MINUTES } from '../hooks/useAutoLock'
import type { AppSettings } from '../types/models'
import { assertValidUnlockedVaultKey } from './backup/backupService'
import type { VaultRepository } from './storage/vaultRepository'
import { validateAppSettings } from './validation/validators'

export const APPEARANCE_PREFERENCE_KEY = 'mylife.appearance.v1'
const APP_SETTINGS_RECORD_ID = 'app_settings'
const VERSION = 1
const themes = new Set<ThemeChoice>(['light', 'dark'])
const accents = new Set<AccentChoice>(['indigo', 'violet', 'emerald', 'rose', 'amber', 'sky'])

export interface AppearancePreferences {
  theme: ThemeChoice
  accent: AccentChoice
}

export const DEFAULT_APPEARANCE: AppearancePreferences = { theme: 'dark', accent: 'indigo' }

export function parseStoredAppearancePreferences(raw: string | null): AppearancePreferences | null {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object') return null
    const record = value as Record<string, unknown>
    if (record.version !== VERSION || !themes.has(record.theme as ThemeChoice) || !accents.has(record.accent as AccentChoice)) return null
    return { theme: record.theme as ThemeChoice, accent: record.accent as AccentChoice }
  } catch {
    return null
  }
}

export function parseAppearancePreferences(raw: string | null): AppearancePreferences {
  return parseStoredAppearancePreferences(raw) ?? DEFAULT_APPEARANCE
}

export function readStoredAppearancePreferences(): AppearancePreferences | null {
  try { return parseStoredAppearancePreferences(window.localStorage.getItem(APPEARANCE_PREFERENCE_KEY)) }
  catch { return null }
}

export function readAppearancePreferences(): AppearancePreferences {
  return readStoredAppearancePreferences() ?? DEFAULT_APPEARANCE
}

export function saveAppearancePreferences(value: AppearancePreferences): void {
  try { window.localStorage.setItem(APPEARANCE_PREFERENCE_KEY, JSON.stringify({ version: VERSION, ...value })) }
  catch { /* Keep the in-memory appearance if storage is unavailable. */ }
}

export function applyAppearancePreferences(value: AppearancePreferences): void {
  document.documentElement.dataset.theme = value.theme
  document.documentElement.dataset.accent = value.accent
  document.documentElement.style.colorScheme = value.theme
  if (typeof document.querySelector === 'function') {
    const themeColorMeta = document.querySelector('meta[name="theme-color"]')
    if (themeColorMeta) {
      themeColorMeta.setAttribute(
        'content',
        value.theme === 'dark' ? '#11111f' : '#f8fafc'
      )
    }
  }
}

export function resolveUnlockedVaultAppearance(params: {
  current: AppearancePreferences
  stored: AppearancePreferences | null
  decryptedTheme?: string
  decryptedAccent?: string
}): { next: AppearancePreferences; shouldPersist: boolean } {
  // Explicit local preference takes precedence so older Vault settings do not clobber recent choices.
  if (params.stored !== null) {
    return { next: params.stored, shouldPersist: false }
  }
  const nextTheme = themes.has(params.decryptedTheme as ThemeChoice)
    ? (params.decryptedTheme as ThemeChoice)
    : params.current.theme
  const nextAccent = accents.has(params.decryptedAccent as AccentChoice)
    ? (params.decryptedAccent as AccentChoice)
    : params.current.accent
  const hasVaultValue =
    themes.has(params.decryptedTheme as ThemeChoice) ||
    accents.has(params.decryptedAccent as AccentChoice)
  return {
    next: { theme: nextTheme, accent: nextAccent },
    shouldPersist: hasVaultValue,
  }
}

export async function syncVaultAppearanceSettings(params: {
  repository: VaultRepository
  vaultKey: CryptoKey
  appearance: AppearancePreferences
  expectedGeneration?: number
}): Promise<{ changed: boolean; settings: AppSettings }> {
  assertValidUnlockedVaultKey(params.vaultKey)
  if (params.expectedGeneration !== undefined) {
    const meta = await params.repository.getVaultMetadata()
    if (!meta || meta.activeGeneration !== params.expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
  }
  const existingEnvelope = await params.repository.getEnvelopeById(
    APP_SETTINGS_RECORD_ID
  )

  if (existingEnvelope) {
    if (existingEnvelope.module !== 'settings') {
      throw new Error('Bản ghi cấu hình hệ thống có module không hợp lệ.')
    }
    if (
      params.expectedGeneration !== undefined &&
      existingEnvelope.generation !== params.expectedGeneration
    ) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    const existing =
      await params.repository.getDecryptedRecordById<AppSettings>(
        params.vaultKey,
        APP_SETTINGS_RECORD_ID
      )
    if (!existing) {
      throw new Error('Không thể đọc bản ghi cấu hình hệ thống hiện tại.')
    }
    validateAppSettings(existing.data)
    if (
      existing.data.themeMode === params.appearance.theme &&
      existing.data.accentColor === params.appearance.accent
    ) {
      return { changed: false, settings: existing.data }
    }
    const updated: AppSettings = {
      ...existing.data,
      themeMode: params.appearance.theme,
      accentColor: params.appearance.accent,
      updatedAt: new Date().toISOString(),
    }
    validateAppSettings(updated)
    await params.repository.updateEncryptedRecord<AppSettings>(params.vaultKey, {
      id: APP_SETTINGS_RECORD_ID,
      module: 'settings',
      data: updated,
      expectedEnvelopeUpdatedAt: existingEnvelope.updatedAt,
      ...(params.expectedGeneration !== undefined
        ? { expectedGeneration: params.expectedGeneration }
        : {}),
    })
    return { changed: true, settings: updated }
  }

  const created: AppSettings = {
    id: APP_SETTINGS_RECORD_ID,
    themeMode: params.appearance.theme,
    accentColor: params.appearance.accent,
    displayDensity: 'comfortable',
    idleLockMinutes: DEFAULT_IDLE_LOCK_MINUTES,
    backupReminderDays: 7,
    updatedAt: new Date().toISOString(),
  }
  validateAppSettings(created)
  await params.repository.createEncryptedRecord<AppSettings>(params.vaultKey, {
    id: APP_SETTINGS_RECORD_ID,
    module: 'settings',
    data: created,
    ...(params.expectedGeneration !== undefined
      ? { expectedGeneration: params.expectedGeneration }
      : {}),
  })
  return { changed: true, settings: created }
}

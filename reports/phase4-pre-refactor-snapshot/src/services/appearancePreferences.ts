import type { AccentChoice, ThemeChoice } from '../features/settings/settingsConstants'

export const APPEARANCE_PREFERENCE_KEY = 'mylife.appearance.v1'
const VERSION = 1
const themes = new Set<ThemeChoice>(['light', 'dark'])
const accents = new Set<AccentChoice>(['indigo', 'emerald', 'rose', 'amber', 'sky'])

export interface AppearancePreferences {
  theme: ThemeChoice
  accent: AccentChoice
}

export const DEFAULT_APPEARANCE: AppearancePreferences = { theme: 'dark', accent: 'indigo' }

export function parseAppearancePreferences(raw: string | null): AppearancePreferences {
  if (!raw) return DEFAULT_APPEARANCE
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object') return DEFAULT_APPEARANCE
    const record = value as Record<string, unknown>
    if (record.version !== VERSION || !themes.has(record.theme as ThemeChoice) || !accents.has(record.accent as AccentChoice)) return DEFAULT_APPEARANCE
    return { theme: record.theme as ThemeChoice, accent: record.accent as AccentChoice }
  } catch {
    return DEFAULT_APPEARANCE
  }
}

export function readAppearancePreferences(): AppearancePreferences {
  try { return parseAppearancePreferences(window.localStorage.getItem(APPEARANCE_PREFERENCE_KEY)) }
  catch { return DEFAULT_APPEARANCE }
}

export function saveAppearancePreferences(value: AppearancePreferences): void {
  try { window.localStorage.setItem(APPEARANCE_PREFERENCE_KEY, JSON.stringify({ version: VERSION, ...value })) }
  catch { /* Keep the in-memory appearance if storage is unavailable. */ }
}

export function applyAppearancePreferences(value: AppearancePreferences): void {
  document.documentElement.dataset.theme = value.theme
  document.documentElement.dataset.accent = value.accent
  document.documentElement.style.colorScheme = value.theme
}


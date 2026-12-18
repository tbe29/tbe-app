/**
 * MyLife – Personal OS | Settings Navigation & Appearance Constants (Phase 2)
 */

export type ThemeChoice = 'light' | 'dark'
export type AccentChoice = 'indigo' | 'violet' | 'emerald' | 'rose' | 'amber' | 'sky'

export type SettingsModuleId =
  | 'profile'
  | 'rpg'
  | 'appearance'
  | 'tasks'
  | 'quests'
  | 'goals'
  | 'habits'
  | 'finance'
  | 'journal'
  | 'study-notes'
  | 'tft'
  | 'calendar'
  | 'analytics'
  | 'vault-passphrase'
  | 'backup-restore'
  | 'pwa-status'
  | 'ai-center'
  | 'dev-selftests'

export const ACCENT_OPTIONS: Array<{
  id: AccentChoice
  label: string
  swatch: string
}> = [
  { id: 'indigo', label: 'Chàm (Indigo)', swatch: '#4f46e5' },
  { id: 'violet', label: 'Tím đậm (Violet)', swatch: '#7c3aed' },
  { id: 'emerald', label: 'Ngọc lục bảo (Emerald)', swatch: '#059669' },
  { id: 'rose', label: 'Hồng đậm (Rose)', swatch: '#e11d48' },
  { id: 'amber', label: 'Hổ phách (Amber)', swatch: '#d97706' },
  { id: 'sky', label: 'Xanh dương (Sky)', swatch: '#0284c7' },
]

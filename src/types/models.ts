/**
 * MyLife – Personal OS | Core Data Models (Milestone 0.3 – 0.6)
 *
 * Định nghĩa các kiểu dữ liệu nền tảng theo đúng kiến trúc đã thống nhất:
 * - VaultMetadata (lưu trong object store 'meta', không chứa mật khẩu/khóa/plaintext nhạy cảm)
 * - AppSettings & DashboardConfig (kiểm tra bằng runtime validator)
 * - JournalEntry (Nhật ký văn bản tối thiểu - Milestone 0.6)
 */

import type { VaultCanaryBundle } from '../services/encryption/cryptoService'

export const MYLIFE_DB_NAME = 'mylife_db'
export const MYLIFE_DB_VERSION = 1

export const STORE_META = 'meta'
export const STORE_RECORDS = 'records'

export const VAULT_META_ID = 'vault_meta'
export const PERSONAL_PROFILE_RECORD_ID = 'personal_profile'
export const CALENDAR_SNAPSHOT_RECORD_ID = 'calendar_snapshot_v1'
export const RPG_PROFILE_RECORD_ID = 'rpg_profile_v1'
export const INITIAL_ACTIVE_GENERATION = 1
export const INITIAL_REVISION = 0

export type ModuleKey =
  | 'settings'
  | 'dashboard'
  | 'profile'
  | 'schedule'
  | 'goals'
  | 'tasks'
  | 'habits'
  | 'habit_logs'
  | 'finance'
  | 'study_notes'
  | 'journal'
  | 'quests'
  | 'rpg_profile'
  | 'xp_ledger'
  | 'tft_profile'
  | 'tft_snapshots'
  | 'tft_matches'

/**
 * Siêu dữ liệu của Vault lưu trong object store 'meta'.
 * Tuyệt đối không chứa mật khẩu, mã băm mật khẩu, plaintext nhạy cảm hay CryptoKey.
 */
export interface VaultMetadata {
  id: typeof VAULT_META_ID
  schemaVersion: number
  activeGeneration: number
  currentRevision: number
  lastBackedUpRevision: number
  lastBackupAt: string | null
  initializedAt: string
  updatedAt: string
  canary: VaultCanaryBundle
  passphraseHint?: string
}

// ============================================================================
// SCHEMA: AppSettings (Module 9 - Phase 0)
// ============================================================================

export type ThemeMode = 'light' | 'dark' | 'system'
export type AccentColorKey =
  | 'indigo'
  | 'emerald'
  | 'rose'
  | 'amber'
  | 'sky'
  | 'violet'
export type DisplayDensity = 'comfortable' | 'compact'

export interface AppSettings {
  id: 'app_settings'
  themeMode: ThemeMode
  accentColor: AccentColorKey
  customAccentHex?: string
  displayDensity: DisplayDensity
  idleLockMinutes?: number
  backgroundLockDelaySeconds?: number
  autoLockMinutes?: number
  lockOnBackground?: boolean
  backupReminderDays: number
  updatedAt: string
}

// ============================================================================
// SCHEMA: DashboardConfig (Module 1 - Phase 0)
// ============================================================================

export type WidgetId =
  | 'greeting_clock'
  | 'backup_status'
  | 'profile_summary'
  | 'today_schedule'
  | 'tasks_due_today'
  | 'habit_checklist'
  | 'goals_progress'
  | 'tft_summary'

export interface DashboardWidgetItem {
  widgetId: WidgetId
  visible: boolean
  order: number
}

export interface DashboardConfig {
  id: 'dashboard_config'
  greetingCustomText?: string
  widgets: DashboardWidgetItem[]
  updatedAt: string
}

// ============================================================================
// SCHEMA: PersonalProfile (Module 1 - Phase 1)
// ============================================================================

export interface PersonalProfile {
  id: typeof PERSONAL_PROFILE_RECORD_ID
  displayName: string
  avatarDataUrl: string | null
  updatedAt: string
}

// ============================================================================
// SCHEMA: TaskItem (Module 2 - Phase 2)
// ============================================================================

export interface TaskItem {
  id: string
  title: string
  notes?: string
  dueDate?: string
  completed: boolean
  createdAt: string
  updatedAt: string
}

// ============================================================================
// SCHEMA: GoalItem (Module 2 - Phase 2)
// ============================================================================

export interface GoalMilestone {
  id: string
  title: string
  completed: boolean
}

export interface GoalItem {
  id: string
  title: string
  notes?: string
  targetDate?: string
  milestones: GoalMilestone[]
  createdAt: string
  updatedAt: string
}

// ============================================================================
// SCHEMA: HabitItem (Module 2 - Phase 2)
// ============================================================================

export interface HabitItem {
  id: string
  title: string
  /** Días de semana locales: domingo=0, lunes=1, ..., sábado=6. */
  activeDays: number[]
  /** Fechas locales YYYY-MM-DD en las que se marcó completado. */
  completedDates: string[]
  createdAt: string
  updatedAt: string
}

// ============================================================================
// SCHEMA: FinanceTransaction (Phase 3 - personal finance)
// ============================================================================

export interface FinanceTransaction {
  id: string
  type: 'income' | 'expense'
  title: string
  amount: number
  date: string
  category: string
  createdAt: string
  updatedAt: string
}

// Finance v2 records coexist with legacy monthly FinanceTransaction records.
export const FINANCE_MODEL_VERSION = 2 as const
export const FINANCE_WALLET_INIT_ID = 'finance_wallet_initialization' as const
export const FINANCE_WEEK_ID_PREFIX = 'finance_week_' as const

export interface FinanceWalletInitialization {
  id: typeof FINANCE_WALLET_INIT_ID
  financeModelVersion: typeof FINANCE_MODEL_VERSION
  type: 'wallet_initialization'
  livingOpeningBalance: number
  savingsOpeningBalance: 0
  effectiveDate: string
  createdAt: string
  updatedAt: string
}

export type FinanceWalletDestination = 'living' | 'savings'

export interface FinanceWalletTransaction {
  id: string
  financeModelVersion: typeof FINANCE_MODEL_VERSION
  type: 'income' | 'expense' | 'transfer'
  /** Optional on legacy v2 income records; omitted always means `'living'`. Only valid on `'income'`. */
  destinationWallet?: FinanceWalletDestination
  title: string
  amount: number
  date: string
  weekId: string
  category: string
  createdAt: string
  updatedAt: string
}

export interface FinanceWeekRecord {
  id: string
  financeModelVersion: typeof FINANCE_MODEL_VERSION
  type: 'weekly_period'
  weekId: string
  effectiveFromDate: string
  openingLivingBalance: number
  closingLivingBalance: number
  incomeTotal: number
  expenseTotal: number
  transferTotal: number
  isClosed: boolean
  updatedAt: string
}

export type FinanceRecord =
  | FinanceTransaction
  | FinanceWalletInitialization
  | FinanceWalletTransaction
  | FinanceWeekRecord
// ============================================================================
// SCHEMA: StudyNote (Phase 3 - study & notes)
// ============================================================================

export interface StudyNote {
  id: string
  title: string
  subject?: string
  content: string
  createdAt: string
  updatedAt: string
}

// ============================================================================
// SCHEMA: JournalEntry (Module 6 - Milestone 0.6 Minimal Text Journal)
// ============================================================================

export interface JournalEntry {
  id: string
  title?: string
  content: string
  createdAt: string
  updatedAt: string
}

// ============================================================================
// SCHEMA: CalendarScheduleSnapshot (Encrypted Local Offline Snapshot - WS2)
// ============================================================================

export interface CalendarSnapshotDateBoundary {
  dateTime?: string
  date?: string
}

export interface CalendarSnapshotEvent {
  id: string
  summary?: string
  location?: string
  start: CalendarSnapshotDateBoundary
  end: CalendarSnapshotDateBoundary
}

/**
 * Bản chụp read-only các sự kiện Google Calendar trong 14 ngày gần nhất được
 * mã hóa trong Vault cục bộ để xem được khi offline/mở lại PWA.
 * TUYỆT ĐỐI KHÔNG chứa OAuth access token, refresh token hay thông tin xác thực.
 */
export interface CalendarScheduleSnapshot {
  id: typeof CALENDAR_SNAPSHOT_RECORD_ID
  calendarIds: string[]
  events: CalendarSnapshotEvent[]
  syncedAt: string
  updatedAt: string
}

// ============================================================================
// SCHEMA: TftMatchReview (Encrypted Local TFT Practice Log - WS3)
// ============================================================================

export type TftMistakeCategory =
  | 'economy'
  | 'positioning'
  | 'rolling_tempo'
  | 'itemization'
  | 'pivot_transition'
  | 'augment_choice'
  | 'scouting'
  | 'other'

export interface TftMatchReview {
  id: string
  /** Hạng trận TFT từ 1 đến 8. */
  placement: number
  /** Tên đội hình / bài đã chơi (tối đa 100 ký tự). */
  compPlayed: string
  /** Nhóm lỗi chiến thuật chính cần khắc phục sau trận. */
  mistakeCategory: TftMistakeCategory
  /** Ghi chú rút kinh nghiệm hoặc bài học chính (tùy chọn). */
  lessonNote?: string
  /** Thời lượng phiên chơi/review (phút, tùy chọn, 5–180). */
  durationMinutes?: number
  /** Ngày trận đấu YYYY-MM-DD theo múi giờ địa phương. */
  matchDate: string
  createdAt: string
  updatedAt: string
}



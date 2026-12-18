/**
 * MyLife – Personal OS | Runtime Schema Validators (Milestone 0.3 – 0.6)
 *
 * Kiểm tra nghiêm ngặt cấu trúc dữ liệu lúc chạy (runtime) trước khi ghi, xuất hoặc khôi phục.
 * Từ chối mọi trường không nằm trong đặc tả hoặc sai kiểu dữ liệu.
 */

import { PBKDF2_ITERATIONS, type VaultCanaryBundle } from '../encryption/cryptoService'
import {
  validateStoredQuestsModuleRecord,
  validateStoredRpgProfilePayload,
  validateStoredXpEntryPayload,
} from '../../domain/quest/questValidation'
import {
  VAULT_META_ID,
  CALENDAR_SNAPSHOT_RECORD_ID,
  type CalendarScheduleSnapshot,
  type AccentColorKey,
  type AppSettings,
  type DashboardConfig,
  type DashboardWidgetItem,
  type DisplayDensity,
  type JournalEntry,
  type ModuleKey,
  type PersonalProfile,
  type TaskItem,
  type GoalItem,
  type HabitItem,
  type FinanceTransaction,
  type FinanceWalletInitialization,
  type FinanceWalletTransaction,
  type FinanceWeekRecord,
  FINANCE_MODEL_VERSION,
  FINANCE_WALLET_INIT_ID,
  FINANCE_WEEK_ID_PREFIX,
  type StudyNote,
  type TftMatchReview,
  type TftMistakeCategory,
  type ThemeMode,
  type VaultMetadata,
  type WidgetId,
} from '../../types/models'

const VALID_MODULE_KEYS: ReadonlySet<ModuleKey> = new Set<ModuleKey>([
  'settings',
  'dashboard',
  'profile',
  'schedule',
  'goals',
  'tasks',
  'habits',
  'habit_logs',
  'finance',
  'study_notes',
  'journal',
  'quests',
  'rpg_profile',
  'xp_ledger',
  'tft_profile',
  'tft_snapshots',
  'tft_matches',
])

const VALID_THEME_MODES: ReadonlySet<ThemeMode> = new Set<ThemeMode>([
  'light',
  'dark',
  'system',
])

const VALID_ACCENT_COLORS: ReadonlySet<AccentColorKey> = new Set<AccentColorKey>([
  'indigo',
  'emerald',
  'rose',
  'amber',
  'sky',
  'violet',
])

const VALID_DISPLAY_DENSITIES: ReadonlySet<DisplayDensity> =
  new Set<DisplayDensity>(['comfortable', 'compact'])

const VALID_WIDGET_IDS: ReadonlySet<WidgetId> = new Set<WidgetId>([
  'greeting_clock',
  'backup_status',
  'profile_summary',
  'today_schedule',
  'tasks_due_today',
  'habit_checklist',
  'goals_progress',
  'tft_summary',
])

const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function assertOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  contextName: string
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      throw new Error(
        `${contextName} chứa trường không được phép trong schema: "${key}".`
      )
    }
  }
}

export function isValidModuleKey(value: unknown): value is ModuleKey {
  return typeof value === 'string' && VALID_MODULE_KEYS.has(value as ModuleKey)
}

/**
 * Kiểm tra cấu trúc VaultCanaryBundle của M0.2.
 */
export function validateVaultCanaryBundle(
  canary: unknown
): asserts canary is VaultCanaryBundle {
  if (!isPlainObject(canary)) {
    throw new Error('VaultCanaryBundle phải là một đối tượng hợp lệ.')
  }
  const allowedKeys = new Set([
    'version',
    'kdfIterations',
    'kdfSalt',
    'canaryIv',
    'canaryCiphertext',
  ])
  assertOnlyAllowedKeys(canary, allowedKeys, 'VaultCanaryBundle')

  if (canary.version !== 1) {
    throw new Error('VaultCanaryBundle có version không hợp lệ.')
  }
  if (canary.kdfIterations !== PBKDF2_ITERATIONS) {
    throw new Error('VaultCanaryBundle có kdfIterations không hợp lệ.')
  }
  if (
    !isNonEmptyString(canary.kdfSalt) ||
    !isNonEmptyString(canary.canaryIv) ||
    !isNonEmptyString(canary.canaryCiphertext)
  ) {
    throw new Error('VaultCanaryBundle thiếu chuỗi mật mã bắt buộc.')
  }
}

/**
 * Kiểm tra cấu trúc VaultMetadata trước khi lưu hoặc sau khi đọc từ store 'meta'.
 */
export function validateVaultMetadata(
  meta: unknown
): asserts meta is VaultMetadata {
  if (!isPlainObject(meta)) {
    throw new Error('VaultMetadata phải là một đối tượng hợp lệ.')
  }

  const allowedKeys = new Set([
    'id',
    'schemaVersion',
    'activeGeneration',
    'currentRevision',
    'lastBackedUpRevision',
    'lastBackupAt',
    'initializedAt',
    'updatedAt',
    'canary',
    'passphraseHint',
  ])
  assertOnlyAllowedKeys(meta, allowedKeys, 'VaultMetadata')

  if (meta.id !== VAULT_META_ID) {
    throw new Error(`VaultMetadata.id phải là "${VAULT_META_ID}".`)
  }
  if (!isPositiveSafeInteger(meta.schemaVersion)) {
    throw new Error('VaultMetadata.schemaVersion phải là số nguyên dương.')
  }
  if (!isPositiveSafeInteger(meta.activeGeneration)) {
    throw new Error('VaultMetadata.activeGeneration phải là số nguyên dương.')
  }
  if (!isNonNegativeSafeInteger(meta.currentRevision)) {
    throw new Error('VaultMetadata.currentRevision phải là số nguyên không âm.')
  }
  if (!isNonNegativeSafeInteger(meta.lastBackedUpRevision)) {
    throw new Error(
      'VaultMetadata.lastBackedUpRevision phải là số nguyên không âm.'
    )
  }
  if (meta.lastBackedUpRevision > meta.currentRevision) {
    throw new Error(
      'VaultMetadata.lastBackedUpRevision không được lớn hơn currentRevision.'
    )
  }
  if (meta.lastBackupAt !== null && !isNonEmptyString(meta.lastBackupAt)) {
    throw new Error('VaultMetadata.lastBackupAt phải là null hoặc chuỗi ISO.')
  }
  if (
    !isNonEmptyString(meta.initializedAt) ||
    !isNonEmptyString(meta.updatedAt)
  ) {
    throw new Error('VaultMetadata thiếu mốc thời gian initializedAt/updatedAt.')
  }
  if (
    meta.passphraseHint !== undefined &&
    typeof meta.passphraseHint !== 'string'
  ) {
    throw new Error('VaultMetadata.passphraseHint phải là kiểu chuỗi nếu có.')
  }

  validateVaultCanaryBundle(meta.canary)
}

/**
 * Runtime validator cho AppSettings.
 */
export function validateAppSettings(
  settings: unknown
): asserts settings is AppSettings {
  if (!isPlainObject(settings)) {
    throw new Error('AppSettings phải là một đối tượng hợp lệ.')
  }

  const allowedKeys = new Set([
    'id',
    'themeMode',
    'accentColor',
    'customAccentHex',
    'displayDensity',
    'idleLockMinutes',
    'backgroundLockDelaySeconds',
    'autoLockMinutes',
    'lockOnBackground',
    'backupReminderDays',
    'updatedAt',
  ])
  assertOnlyAllowedKeys(settings, allowedKeys, 'AppSettings')

  if (settings.id !== 'app_settings') {
    throw new Error('AppSettings.id phải đúng bằng "app_settings".')
  }
  if (
    typeof settings.themeMode !== 'string' ||
    !VALID_THEME_MODES.has(settings.themeMode as ThemeMode)
  ) {
    throw new Error('AppSettings.themeMode không hợp lệ.')
  }
  if (
    typeof settings.accentColor !== 'string' ||
    !VALID_ACCENT_COLORS.has(settings.accentColor as AccentColorKey)
  ) {
    throw new Error('AppSettings.accentColor không hợp lệ.')
  }
  if (
    settings.customAccentHex !== undefined &&
    (typeof settings.customAccentHex !== 'string' ||
      !HEX_COLOR_REGEX.test(settings.customAccentHex))
  ) {
    throw new Error(
      'AppSettings.customAccentHex phải có định dạng mã màu #RRGGBB.'
    )
  }
  if (
    typeof settings.displayDensity !== 'string' ||
    !VALID_DISPLAY_DENSITIES.has(settings.displayDensity as DisplayDensity)
  ) {
    throw new Error('AppSettings.displayDensity không hợp lệ.')
  }

  const hasRefinedLockFields =
    settings.idleLockMinutes !== undefined ||
    settings.backgroundLockDelaySeconds !== undefined
  const hasInitialLockFields =
    settings.autoLockMinutes !== undefined ||
    settings.lockOnBackground !== undefined

  if (!hasRefinedLockFields && !hasInitialLockFields) {
    throw new Error(
      'AppSettings phải có cấu hình khóa tự động (idleLockMinutes/backgroundLockDelaySeconds hoặc autoLockMinutes/lockOnBackground).'
    )
  }

  if (
    settings.idleLockMinutes !== undefined &&
    !isPositiveSafeInteger(settings.idleLockMinutes)
  ) {
    throw new Error('AppSettings.idleLockMinutes phải là số nguyên dương.')
  }
  if (
    settings.backgroundLockDelaySeconds !== undefined &&
    !isNonNegativeSafeInteger(settings.backgroundLockDelaySeconds)
  ) {
    throw new Error(
      'AppSettings.backgroundLockDelaySeconds phải là số nguyên không âm.'
    )
  }
  if (
    settings.autoLockMinutes !== undefined &&
    !isNonNegativeSafeInteger(settings.autoLockMinutes)
  ) {
    throw new Error('AppSettings.autoLockMinutes phải là số nguyên không âm.')
  }
  if (
    settings.lockOnBackground !== undefined &&
    typeof settings.lockOnBackground !== 'boolean'
  ) {
    throw new Error('AppSettings.lockOnBackground phải là kiểu boolean.')
  }

  if (!isPositiveSafeInteger(settings.backupReminderDays)) {
    throw new Error('AppSettings.backupReminderDays phải là số nguyên dương.')
  }
  if (!isNonEmptyString(settings.updatedAt)) {
    throw new Error('AppSettings.updatedAt phải là chuỗi thời gian hợp lệ.')
  }
}

/**
 * Runtime validator cho từng phần tử widget trong DashboardConfig.
 */
function validateDashboardWidgetItem(
  item: unknown
): asserts item is DashboardWidgetItem {
  if (!isPlainObject(item)) {
    throw new Error('DashboardWidgetItem phải là một đối tượng hợp lệ.')
  }
  const allowedKeys = new Set(['widgetId', 'visible', 'order'])
  assertOnlyAllowedKeys(item, allowedKeys, 'DashboardWidgetItem')

  if (
    typeof item.widgetId !== 'string' ||
    !VALID_WIDGET_IDS.has(item.widgetId as WidgetId)
  ) {
    throw new Error('DashboardWidgetItem.widgetId không hợp lệ.')
  }
  if (typeof item.visible !== 'boolean') {
    throw new Error('DashboardWidgetItem.visible phải là kiểu boolean.')
  }
  if (!isNonNegativeSafeInteger(item.order)) {
    throw new Error('DashboardWidgetItem.order phải là số nguyên không âm.')
  }
}

/**
 * Runtime validator cho DashboardConfig.
 */
export function validateDashboardConfig(
  config: unknown
): asserts config is DashboardConfig {
  if (!isPlainObject(config)) {
    throw new Error('DashboardConfig phải là một đối tượng hợp lệ.')
  }

  const allowedKeys = new Set([
    'id',
    'greetingCustomText',
    'widgets',
    'updatedAt',
  ])
  assertOnlyAllowedKeys(config, allowedKeys, 'DashboardConfig')

  if (config.id !== 'dashboard_config') {
    throw new Error('DashboardConfig.id phải đúng bằng "dashboard_config".')
  }
  if (
    config.greetingCustomText !== undefined &&
    typeof config.greetingCustomText !== 'string'
  ) {
    throw new Error('DashboardConfig.greetingCustomText phải là kiểu chuỗi.')
  }
  if (!Array.isArray(config.widgets)) {
    throw new Error('DashboardConfig.widgets phải là một mảng.')
  }

  const seenWidgetIds = new Set<WidgetId>()
  for (const item of config.widgets) {
    validateDashboardWidgetItem(item)
    if (seenWidgetIds.has(item.widgetId)) {
      throw new Error(
        `DashboardConfig.widgets chứa widgetId bị trùng lặp: "${item.widgetId}".`
      )
    }
    seenWidgetIds.add(item.widgetId)
  }

  if (!isNonEmptyString(config.updatedAt)) {
    throw new Error('DashboardConfig.updatedAt phải là chuỗi thời gian hợp lệ.')
  }
}

/** Runtime validator cho hồ sơ cá nhân được mã hóa trong Vault. */
export function validatePersonalProfile(
  profile: unknown
): asserts profile is PersonalProfile {
  if (!isPlainObject(profile)) {
    throw new Error('Hồ sơ cá nhân phải là một đối tượng hợp lệ.')
  }
  assertOnlyAllowedKeys(
    profile,
    new Set(['id', 'displayName', 'avatarDataUrl', 'updatedAt']),
    'PersonalProfile'
  )
  if (profile.id !== 'personal_profile') {
    throw new Error('ID hồ sơ cá nhân không hợp lệ.')
  }
  if (
    !isNonEmptyString(profile.displayName) ||
    profile.displayName.trim().length > 50
  ) {
    throw new Error('Tên hiển thị phải có từ 1 đến 50 ký tự.')
  }
  if (
    profile.avatarDataUrl !== null &&
    (typeof profile.avatarDataUrl !== 'string' ||
      profile.avatarDataUrl.length > 600_000 ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(
        profile.avatarDataUrl
      ))
  ) {
    throw new Error('Ảnh đại diện không đúng định dạng hoặc vượt quá dung lượng cho phép.')
  }
  if (
    !isNonEmptyString(profile.updatedAt) ||
    Number.isNaN(Date.parse(profile.updatedAt))
  ) {
    throw new Error('Thời điểm cập nhật hồ sơ không hợp lệ.')
  }
}

/** Runtime validator cho một việc cần làm được mã hóa trong Vault. */
export function validateTaskItem(task: unknown): asserts task is TaskItem {
  if (!isPlainObject(task)) {
    throw new Error('Công việc phải là một đối tượng hợp lệ.')
  }
  assertOnlyAllowedKeys(
    task,
    new Set(['id', 'title', 'notes', 'dueDate', 'completed', 'createdAt', 'updatedAt']),
    'TaskItem'
  )
  if (!isNonEmptyString(task.id) || task.id.length > 100) {
    throw new Error('ID công việc không hợp lệ.')
  }
  if (!isNonEmptyString(task.title) || task.title.trim().length > 120) {
    throw new Error('Tiêu đề công việc phải có từ 1 đến 120 ký tự.')
  }
  if (task.notes !== undefined && (typeof task.notes !== 'string' || task.notes.length > 2000)) {
    throw new Error('Ghi chú công việc không được vượt quá 2.000 ký tự.')
  }
  if (
    task.dueDate !== undefined &&
    (typeof task.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(task.dueDate))
  ) {
    throw new Error('Ngày đến hạn phải là ngày hợp lệ.')
  }
  if (typeof task.dueDate === 'string') {
    const [year, month, day] = task.dueDate.split('-').map(Number)
    const parsed = new Date(Date.UTC(year, month - 1, day))
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      throw new Error('Ngày đến hạn không tồn tại trên lịch.')
    }
  }
  if (typeof task.completed !== 'boolean') {
    throw new Error('Trạng thái hoàn thành công việc không hợp lệ.')
  }
  for (const field of ['createdAt', 'updatedAt'] as const) {
    if (
      !isNonEmptyString(task[field]) ||
      Number.isNaN(Date.parse(task[field] as string))
    ) {
      throw new Error(`Mốc thời gian ${field} của công việc không hợp lệ.`)
    }
  }
}

/** Runtime validator cho mục tiêu và các mốc tiến độ được lưu trong Vault. */
export function validateGoalItem(goal: unknown): asserts goal is GoalItem {
  if (!isPlainObject(goal)) {
    throw new Error('Mục tiêu phải là một đối tượng hợp lệ.')
  }
  assertOnlyAllowedKeys(
    goal,
    new Set(['id', 'title', 'notes', 'targetDate', 'milestones', 'createdAt', 'updatedAt']),
    'GoalItem'
  )
  if (!isNonEmptyString(goal.id) || goal.id.length > 100) {
    throw new Error('ID mục tiêu không hợp lệ.')
  }
  if (!isNonEmptyString(goal.title) || goal.title.trim().length > 120) {
    throw new Error('Tên mục tiêu phải có từ 1 đến 120 ký tự.')
  }
  if (goal.notes !== undefined && (typeof goal.notes !== 'string' || goal.notes.length > 2000)) {
    throw new Error('Ghi chú mục tiêu không được vượt quá 2.000 ký tự.')
  }
  if (
    goal.targetDate !== undefined &&
    (typeof goal.targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(goal.targetDate))
  ) {
    throw new Error('Ngày đích phải là ngày hợp lệ.')
  }
  if (typeof goal.targetDate === 'string') {
    const [year, month, day] = goal.targetDate.split('-').map(Number)
    const parsed = new Date(Date.UTC(year, month - 1, day))
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      throw new Error('Ngày đích không tồn tại trên lịch.')
    }
  }
  if (!Array.isArray(goal.milestones) || goal.milestones.length > 100) {
    throw new Error('Danh sách mốc tiến độ không hợp lệ.')
  }
  const seenIds = new Set<string>()
  for (const milestone of goal.milestones) {
    if (!isPlainObject(milestone)) {
      throw new Error('Mốc tiến độ phải là một đối tượng hợp lệ.')
    }
    assertOnlyAllowedKeys(milestone, new Set(['id', 'title', 'completed']), 'GoalMilestone')
    if (!isNonEmptyString(milestone.id) || seenIds.has(milestone.id)) {
      throw new Error('ID mốc tiến độ bị thiếu hoặc trùng lặp.')
    }
    seenIds.add(milestone.id)
    if (!isNonEmptyString(milestone.title) || milestone.title.trim().length > 120) {
      throw new Error('Tên mốc tiến độ phải có từ 1 đến 120 ký tự.')
    }
    if (typeof milestone.completed !== 'boolean') {
      throw new Error('Trạng thái mốc tiến độ không hợp lệ.')
    }
  }
  for (const field of ['createdAt', 'updatedAt'] as const) {
    if (!isNonEmptyString(goal[field]) || Number.isNaN(Date.parse(goal[field] as string))) {
      throw new Error(`Mốc thời gian ${field} của mục tiêu không hợp lệ.`)
    }
  }
}

/** Runtime validator cho lịch và lịch sử hoàn thành thói quen. */
export function validateHabitItem(habit: unknown): asserts habit is HabitItem {
  if (!isPlainObject(habit)) throw new Error('Thói quen phải là một đối tượng hợp lệ.')
  assertOnlyAllowedKeys(habit, new Set(['id', 'title', 'activeDays', 'completedDates', 'createdAt', 'updatedAt']), 'HabitItem')
  if (!isNonEmptyString(habit.id) || habit.id.length > 100) throw new Error('ID thói quen không hợp lệ.')
  if (!isNonEmptyString(habit.title) || habit.title.trim().length > 120) throw new Error('Tên thói quen phải có từ 1 đến 120 ký tự.')
  if (!Array.isArray(habit.activeDays) || habit.activeDays.length < 1 || habit.activeDays.length > 7) throw new Error('Hãy chọn ít nhất một ngày trong tuần.')
  const days = new Set<number>()
  for (const day of habit.activeDays) {
    if (!Number.isInteger(day) || (day as number) < 0 || (day as number) > 6 || days.has(day as number)) throw new Error('Ngày lặp của thói quen không hợp lệ.')
    days.add(day as number)
  }
  if (!Array.isArray(habit.completedDates) || habit.completedDates.length > 5000) throw new Error('Lịch sử thói quen không hợp lệ.')
  const dates = new Set<string>()
  for (const date of habit.completedDates) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Ngày hoàn thành thói quen không hợp lệ.')
    const [year, month, day] = date.split('-').map(Number)
    const parsed = new Date(Date.UTC(year, month - 1, day))
    if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day || dates.has(date)) throw new Error('Ngày hoàn thành bị sai hoặc trùng lặp.')
    dates.add(date)
  }
  for (const field of ['createdAt', 'updatedAt'] as const) {
    if (!isNonEmptyString(habit[field]) || Number.isNaN(Date.parse(habit[field] as string))) throw new Error(`Mốc thời gian ${field} của thói quen không hợp lệ.`)
  }
}

/** Runtime validator cho giao dịch tài chính đã mã hóa trong Vault. */
export function validateFinanceTransaction(value: unknown): asserts value is FinanceTransaction {
  if (!isPlainObject(value)) throw new Error('Giao dịch phải là một đối tượng hợp lệ.')
  assertOnlyAllowedKeys(value, new Set(['id', 'type', 'title', 'amount', 'date', 'category', 'createdAt', 'updatedAt']), 'FinanceTransaction')
  if (!isNonEmptyString(value.id) || value.id.length > 100) throw new Error('ID giao dịch không hợp lệ.')
  if (value.type !== 'income' && value.type !== 'expense') throw new Error('Loại giao dịch không hợp lệ.')
  if (!isNonEmptyString(value.title) || value.title.trim().length > 120) throw new Error('Tên giao dịch phải có từ 1 đến 120 ký tự.')
  if (typeof value.amount !== 'number' || !Number.isFinite(value.amount) || value.amount <= 0 || value.amount > 1_000_000_000_000) throw new Error('Số tiền phải lớn hơn 0 và không vượt quá 1.000 tỷ đồng.')
  if (Math.round(value.amount * 100) !== value.amount * 100) throw new Error('Số tiền chỉ được có tối đa 2 chữ số thập phân.')
  if (typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) throw new Error('Ngày giao dịch không hợp lệ.')
  const [year, month, day] = value.date.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) throw new Error('Ngày giao dịch không tồn tại trên lịch.')
  if (!isNonEmptyString(value.category) || value.category.trim().length > 60) throw new Error('Danh mục phải có từ 1 đến 60 ký tự.')
  for (const field of ['createdAt', 'updatedAt'] as const) {
    if (!isNonEmptyString(value[field]) || Number.isNaN(Date.parse(value[field] as string))) throw new Error(`Mốc thời gian ${field} của giao dịch không hợp lệ.`)
  }
}

function isValidFinanceDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
}

function financeMondayForDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  const weekday = (parsed.getUTCDay() + 6) % 7
  parsed.setUTCDate(parsed.getUTCDate() - weekday)
  return parsed.toISOString().slice(0, 10)
}

function validateFinanceTimestamps(value: Record<string, unknown>): void {
  for (const field of ['createdAt', 'updatedAt'] as const) {
    if (!isNonEmptyString(value[field]) || Number.isNaN(Date.parse(value[field] as string))) throw new Error(`Mốc thời gian ${field} của bản ghi Finance không hợp lệ.`)
  }
}

export function validateFinanceWalletInitialization(value: unknown): asserts value is FinanceWalletInitialization {
  if (!isPlainObject(value)) throw new Error('Cấu hình ví phải là một đối tượng hợp lệ.')
  assertOnlyAllowedKeys(value, new Set(['id', 'financeModelVersion', 'type', 'livingOpeningBalance', 'savingsOpeningBalance', 'effectiveDate', 'createdAt', 'updatedAt']), 'FinanceWalletInitialization')
  if (value.id !== FINANCE_WALLET_INIT_ID || value.financeModelVersion !== FINANCE_MODEL_VERSION || value.type !== 'wallet_initialization') throw new Error('Định danh cấu hình ví không hợp lệ.')
  if (!isNonNegativeSafeInteger(value.livingOpeningBalance) || value.livingOpeningBalance > 1_000_000_000_000) throw new Error('Số dư đầu Ví sinh hoạt phải là VND nguyên không âm và không quá 1.000 tỷ đồng.')
  if (value.savingsOpeningBalance !== 0) throw new Error('Ví tiết kiệm phải bắt đầu từ 0₫.')
  if (!isValidFinanceDate(value.effectiveDate)) throw new Error('Ngày bắt đầu mô hình ví không hợp lệ.')
  validateFinanceTimestamps(value)
}

export function validateFinanceWalletTransaction(value: unknown): asserts value is FinanceWalletTransaction {
  if (!isPlainObject(value)) throw new Error('Giao dịch ví phải là một đối tượng hợp lệ.')
  assertOnlyAllowedKeys(value, new Set(['id', 'financeModelVersion', 'type', 'destinationWallet', 'title', 'amount', 'date', 'weekId', 'category', 'createdAt', 'updatedAt']), 'FinanceWalletTransaction')
  if (!isNonEmptyString(value.id) || value.id.length > 120 || !value.id.startsWith('fin_v2_')) throw new Error('ID giao dịch ví không hợp lệ.')
  if (value.financeModelVersion !== FINANCE_MODEL_VERSION || !['income', 'expense', 'transfer'].includes(String(value.type))) throw new Error('Loại giao dịch ví không hợp lệ.')
  if (value.destinationWallet !== undefined) {
    if (value.type !== 'income') throw new Error('Chỉ giao dịch thu nhập mới có thể chọn ví đích.')
    if (value.destinationWallet !== 'living' && value.destinationWallet !== 'savings') throw new Error('Ví đích thu nhập không hợp lệ.')
  }
  if (!isNonEmptyString(value.title) || value.title.trim().length > 120) throw new Error('Tên giao dịch ví phải có từ 1 đến 120 ký tự.')
  if (!isPositiveSafeInteger(value.amount) || value.amount > 1_000_000_000_000) throw new Error('Số tiền ví phải là VND nguyên dương và không vượt quá 1.000 tỷ đồng.')
  if (!isValidFinanceDate(value.date) || !isValidFinanceDate(value.weekId) || financeMondayForDate(value.weekId) !== value.weekId || financeMondayForDate(value.date) !== value.weekId) throw new Error('Ngày giao dịch và tuần áp dụng không khớp.')
  if (!isNonEmptyString(value.category) || value.category.trim().length > 60) throw new Error('Danh mục giao dịch không hợp lệ.')
  validateFinanceTimestamps(value)
}

export function validateFinanceWeekRecord(value: unknown): asserts value is FinanceWeekRecord {
  if (!isPlainObject(value)) throw new Error('Kỳ tuần Finance phải là một đối tượng hợp lệ.')
  assertOnlyAllowedKeys(value, new Set(['id', 'financeModelVersion', 'type', 'weekId', 'effectiveFromDate', 'openingLivingBalance', 'closingLivingBalance', 'incomeTotal', 'expenseTotal', 'transferTotal', 'isClosed', 'updatedAt']), 'FinanceWeekRecord')
  if (value.financeModelVersion !== FINANCE_MODEL_VERSION || value.type !== 'weekly_period') throw new Error('Phiên bản kỳ tuần Finance không hợp lệ.')
  if (!isValidFinanceDate(value.weekId) || financeMondayForDate(value.weekId) !== value.weekId || value.id !== `${FINANCE_WEEK_ID_PREFIX}${value.weekId}`) throw new Error('ID kỳ tuần phải khớp ngày thứ Hai của tuần.')
  if (!isValidFinanceDate(value.effectiveFromDate) || financeMondayForDate(value.effectiveFromDate) !== value.weekId) throw new Error('Ngày bắt đầu hiệu lực không thuộc kỳ tuần.')
  for (const field of ['openingLivingBalance', 'closingLivingBalance', 'incomeTotal', 'expenseTotal', 'transferTotal'] as const) {
    if (!isNonNegativeSafeInteger(value[field]) || (value[field] as number) > 1_000_000_000_000) throw new Error(`Trường ${field} phải là VND nguyên không âm.`)
  }
  if (value.closingLivingBalance !== (value.openingLivingBalance as number) + (value.incomeTotal as number) - (value.expenseTotal as number) - (value.transferTotal as number) || (value.closingLivingBalance as number) < 0) throw new Error('Số dư đóng tuần không khớp với các tổng thu, chi và chuyển.')
  if (typeof value.isClosed !== 'boolean') throw new Error('Trạng thái chốt tuần không hợp lệ.')
  if (!isNonEmptyString(value.updatedAt) || Number.isNaN(Date.parse(value.updatedAt))) throw new Error('Thời điểm cập nhật kỳ tuần không hợp lệ.')
}

export function validateFinanceRecord(value: unknown): asserts value is FinanceTransaction | FinanceWalletInitialization | FinanceWalletTransaction | FinanceWeekRecord {
  if (isPlainObject(value) && value.financeModelVersion === FINANCE_MODEL_VERSION) {
    if (value.type === 'wallet_initialization') return validateFinanceWalletInitialization(value)
    if (value.type === 'weekly_period') return validateFinanceWeekRecord(value)
    return validateFinanceWalletTransaction(value)
  }
  validateFinanceTransaction(value)
}
/** Runtime validator cho ghi chú học tập đã mã hóa trong Vault. */
export function validateStudyNote(value: unknown): asserts value is StudyNote {
  if (!isPlainObject(value)) throw new Error('Ghi chú học tập phải là một đối tượng hợp lệ.')
  assertOnlyAllowedKeys(value, new Set(['id', 'title', 'subject', 'content', 'createdAt', 'updatedAt']), 'StudyNote')
  if (!isNonEmptyString(value.id) || value.id.length > 100) throw new Error('ID ghi chú không hợp lệ.')
  if (!isNonEmptyString(value.title) || value.title.trim().length > 160) throw new Error('Tiêu đề ghi chú phải có từ 1 đến 160 ký tự.')
  if (value.subject !== undefined && (typeof value.subject !== 'string' || value.subject.trim().length > 120)) throw new Error('Tên môn học không được vượt quá 120 ký tự.')
  if (!isNonEmptyString(value.content) || value.content.length > 50_000) throw new Error('Nội dung ghi chú phải có tối đa 50.000 ký tự và không được để trống.')
  for (const field of ['createdAt', 'updatedAt'] as const) {
    if (!isNonEmptyString(value[field]) || Number.isNaN(Date.parse(value[field] as string))) throw new Error(`Mốc thời gian ${field} của ghi chú không hợp lệ.`)
  }
}

/**
 * Runtime validator cho JournalEntry (Milestone 0.6).
 * Chỉ gồm văn bản: id, createdAt, updatedAt, tiêu đề tùy chọn (title) và nội dung (content).
 */
export function validateJournalEntry(
  entry: unknown
): asserts entry is JournalEntry {
  if (!isPlainObject(entry)) {
    throw new Error('JournalEntry phải là một đối tượng hợp lệ.')
  }

  const allowedKeys = new Set([
    'id',
    'title',
    'content',
    'createdAt',
    'updatedAt',
  ])
  assertOnlyAllowedKeys(entry, allowedKeys, 'JournalEntry')

  if (!isNonEmptyString(entry.id)) {
    throw new Error('JournalEntry.id không được để trống.')
  }
  if (entry.title !== undefined && typeof entry.title !== 'string') {
    throw new Error('JournalEntry.title phải là kiểu chuỗi nếu được cung cấp.')
  }
  if (!isNonEmptyString(entry.content)) {
    throw new Error('JournalEntry.content (nội dung nhật ký) không được để trống.')
  }
  if (
    !isNonEmptyString(entry.createdAt) ||
    Number.isNaN(Date.parse(entry.createdAt))
  ) {
    throw new Error('JournalEntry.createdAt phải là chuỗi ngày giờ ISO hợp lệ.')
  }
  if (
    !isNonEmptyString(entry.updatedAt) ||
    Number.isNaN(Date.parse(entry.updatedAt))
  ) {
    throw new Error('JournalEntry.updatedAt phải là chuỗi ngày giờ ISO hợp lệ.')
  }
}

function validateCalendarDateBoundary(
  boundary: unknown,
  label: string
): void {
  if (!isPlainObject(boundary)) {
    throw new Error(`${label} phải là đối tượng thời gian hợp lệ.`)
  }
  const allowedKeys = new Set(['dateTime', 'date'])
  assertOnlyAllowedKeys(boundary, allowedKeys, label)
  if (boundary.dateTime !== undefined) {
    if (
      typeof boundary.dateTime !== 'string' ||
      boundary.dateTime.length > 64 ||
      Number.isNaN(Date.parse(boundary.dateTime))
    ) {
      throw new Error(`${label}.dateTime không hợp lệ.`)
    }
  }
  if (boundary.date !== undefined) {
    if (
      typeof boundary.date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(boundary.date)
    ) {
      throw new Error(`${label}.date phải có định dạng YYYY-MM-DD.`)
    }
  }
}

export function validateCalendarScheduleSnapshot(
  snapshot: unknown
): asserts snapshot is CalendarScheduleSnapshot {
  if (!isPlainObject(snapshot)) {
    throw new Error('CalendarScheduleSnapshot phải là một đối tượng hợp lệ.')
  }
  const allowedKeys = new Set([
    'id',
    'calendarIds',
    'events',
    'syncedAt',
    'updatedAt',
  ])
  assertOnlyAllowedKeys(snapshot, allowedKeys, 'CalendarScheduleSnapshot')

  if (snapshot.id !== CALENDAR_SNAPSHOT_RECORD_ID) {
    throw new Error(
      `CalendarScheduleSnapshot.id bắt buộc phải là "${CALENDAR_SNAPSHOT_RECORD_ID}".`
    )
  }
  if (
    !Array.isArray(snapshot.calendarIds) ||
    snapshot.calendarIds.length === 0 ||
    snapshot.calendarIds.length > 10
  ) {
    throw new Error('CalendarScheduleSnapshot.calendarIds phải là danh sách 1–10 lịch hợp lệ.')
  }
  for (const calId of snapshot.calendarIds) {
    if (!isNonEmptyString(calId) || calId.length > 256) {
      throw new Error('CalendarScheduleSnapshot.calendarIds chứa mã lịch không hợp lệ.')
    }
  }
  if (!Array.isArray(snapshot.events) || snapshot.events.length > 250) {
    throw new Error('CalendarScheduleSnapshot.events phải là mảng tối đa 250 sự kiện.')
  }
  const allowedEventKeys = new Set(['id', 'summary', 'location', 'start', 'end'])
  for (let i = 0; i < snapshot.events.length; i++) {
    const evt = snapshot.events[i]
    if (!isPlainObject(evt)) {
      throw new Error(`CalendarScheduleSnapshot.events[${i}] phải là đối tượng hợp lệ.`)
    }
    assertOnlyAllowedKeys(evt, allowedEventKeys, `CalendarSnapshotEvent[${i}]`)
    if (!isNonEmptyString(evt.id) || evt.id.length > 256) {
      throw new Error(`CalendarSnapshotEvent[${i}].id không hợp lệ.`)
    }
    if (
      evt.summary !== undefined &&
      (typeof evt.summary !== 'string' || evt.summary.length > 300)
    ) {
      throw new Error(`CalendarSnapshotEvent[${i}].summary không hợp lệ.`)
    }
    if (
      evt.location !== undefined &&
      (typeof evt.location !== 'string' || evt.location.length > 300)
    ) {
      throw new Error(`CalendarSnapshotEvent[${i}].location không hợp lệ.`)
    }
    validateCalendarDateBoundary(evt.start, `CalendarSnapshotEvent[${i}].start`)
    validateCalendarDateBoundary(evt.end, `CalendarSnapshotEvent[${i}].end`)
  }
  if (
    !isNonEmptyString(snapshot.syncedAt) ||
    Number.isNaN(Date.parse(snapshot.syncedAt))
  ) {
    throw new Error('CalendarScheduleSnapshot.syncedAt phải là chuỗi ISO hợp lệ.')
  }
  if (
    !isNonEmptyString(snapshot.updatedAt) ||
    Number.isNaN(Date.parse(snapshot.updatedAt))
  ) {
    throw new Error('CalendarScheduleSnapshot.updatedAt phải là chuỗi ISO hợp lệ.')
  }
}

const VALID_TFT_MISTAKE_CATEGORIES: ReadonlySet<TftMistakeCategory> = new Set([
  'economy',
  'positioning',
  'rolling_tempo',
  'itemization',
  'pivot_transition',
  'augment_choice',
  'scouting',
  'other',
])

export function validateTftMatchReview(
  review: unknown
): asserts review is TftMatchReview {
  if (!isPlainObject(review)) {
    throw new Error('TftMatchReview phải là một đối tượng hợp lệ.')
  }
  const allowedKeys = new Set([
    'id',
    'placement',
    'compPlayed',
    'mistakeCategory',
    'lessonNote',
    'durationMinutes',
    'matchDate',
    'createdAt',
    'updatedAt',
  ])
  assertOnlyAllowedKeys(review, allowedKeys, 'TftMatchReview')

  if (!isNonEmptyString(review.id) || review.id.length > 128) {
    throw new Error('TftMatchReview.id không hợp lệ.')
  }
  if (
    typeof review.placement !== 'number' ||
    !Number.isInteger(review.placement) ||
    review.placement < 1 ||
    review.placement > 8
  ) {
    throw new Error('TftMatchReview.placement phải là số nguyên từ 1 đến 8.')
  }
  if (!isNonEmptyString(review.compPlayed) || review.compPlayed.length > 100) {
    throw new Error('TftMatchReview.compPlayed phải là chuỗi từ 1 đến 100 ký tự.')
  }
  if (
    typeof review.mistakeCategory !== 'string' ||
    !VALID_TFT_MISTAKE_CATEGORIES.has(review.mistakeCategory as TftMistakeCategory)
  ) {
    throw new Error('TftMatchReview.mistakeCategory không hợp lệ.')
  }
  if (
    review.lessonNote !== undefined &&
    (typeof review.lessonNote !== 'string' || review.lessonNote.length > 1000)
  ) {
    throw new Error('TftMatchReview.lessonNote phải là chuỗi tối đa 1000 ký tự.')
  }
  if (
    review.durationMinutes !== undefined &&
    (typeof review.durationMinutes !== 'number' ||
      !Number.isInteger(review.durationMinutes) ||
      review.durationMinutes < 5 ||
      review.durationMinutes > 180)
  ) {
    throw new Error('TftMatchReview.durationMinutes phải là số nguyên từ 5 đến 180.')
  }
  if (
    typeof review.matchDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(review.matchDate)
  ) {
    throw new Error('TftMatchReview.matchDate phải có định dạng YYYY-MM-DD.')
  }
  if (
    !isNonEmptyString(review.createdAt) ||
    Number.isNaN(Date.parse(review.createdAt))
  ) {
    throw new Error('TftMatchReview.createdAt phải là chuỗi ISO hợp lệ.')
  }
  if (
    !isNonEmptyString(review.updatedAt) ||
    Number.isNaN(Date.parse(review.updatedAt))
  ) {
    throw new Error('TftMatchReview.updatedAt phải là chuỗi ISO hợp lệ.')
  }
}

/**
 * Kiểm tra dữ liệu nghiệp vụ sau giải mã dựa theo module và recordId.
 */
export function validateRecordPayloadByModule(
  module: unknown,
  recordId: string,
  data: unknown
): void {
  if (!isValidModuleKey(module)) {
    throw new Error(`Module "${String(module)}" không hợp lệ trong hệ thống.`)
  }
  if (!isNonEmptyString(recordId)) {
    throw new Error('ID của bản ghi không hợp lệ.')
  }
  if (!isPlainObject(data)) {
    throw new Error(
      `Nội dung dữ liệu của bản ghi "${recordId}" phải là một đối tượng.`
    )
  }

  if ('id' in data && data.id !== recordId) {
    throw new Error(
      `Trường id bên trong dữ liệu ("${String(data.id)}") không khớp với ID bản ghi ("${recordId}").`
    )
  }

  if (module === 'settings' || recordId === 'app_settings') {
    if (module !== 'settings' || recordId !== 'app_settings') {
      throw new Error(
        'Bản ghi cấu hình hệ thống bắt buộc phải có module="settings" và id="app_settings".'
      )
    }
    validateAppSettings(data)
    return
  }

  if (module === 'dashboard' || recordId === 'dashboard_config') {
    if (module !== 'dashboard' || recordId !== 'dashboard_config') {
      throw new Error(
        'Bản ghi cấu hình bảng điều khiển bắt buộc phải có module="dashboard" và id="dashboard_config".'
      )
    }
    validateDashboardConfig(data)
    return
  }

  if (module === 'profile' || recordId === 'personal_profile') {
    if (module !== 'profile' || recordId !== 'personal_profile') {
      throw new Error(
        'Hồ sơ cá nhân bắt buộc phải có module="profile" và id="personal_profile".'
      )
    }
    validatePersonalProfile(data)
    return
  }

  if (module === 'tasks') {
    validateTaskItem(data)
    if (data.id !== recordId) {
      throw new Error('TaskItem.id không khớp với ID của bản ghi.')
    }
    return
  }

  if (module === 'goals') {
    validateGoalItem(data)
    if (data.id !== recordId) {
      throw new Error('GoalItem.id không khớp với ID của bản ghi.')
    }
    return
  }

  if (module === 'habits') {
    validateHabitItem(data)
    if (data.id !== recordId) throw new Error('HabitItem.id không khớp với ID của bản ghi.')
    return
  }

  if (module === 'finance') {
    validateFinanceRecord(data)
    if (!isPlainObject(data) || data.id !== recordId) throw new Error('Finance record.id không khớp với ID của bản ghi.')
    return
  }

  if (module === 'study_notes') {
    validateStudyNote(data)
    if (data.id !== recordId) throw new Error('StudyNote.id không khớp với ID của bản ghi.')
    return
  }

  if (module === 'quests') {
    validateStoredQuestsModuleRecord(recordId, data)
    return
  }

  if (module === 'rpg_profile') {
    validateStoredRpgProfilePayload(recordId, data)
    return
  }

  if (module === 'xp_ledger') {
    validateStoredXpEntryPayload(recordId, data)
    return
  }

  if (module === 'schedule' || recordId === CALENDAR_SNAPSHOT_RECORD_ID) {
    if (module !== 'schedule' || recordId !== CALENDAR_SNAPSHOT_RECORD_ID) {
      throw new Error(
        `Bản chụp lịch bắt buộc phải có module="schedule" và id="${CALENDAR_SNAPSHOT_RECORD_ID}".`
      )
    }
    validateCalendarScheduleSnapshot(data)
    return
  }

  if (module === 'tft_matches') {
    validateTftMatchReview(data)
    if (data.id !== recordId) {
      throw new Error('TftMatchReview.id không khớp với ID bản ghi.')
    }
    return
  }

  if (module === 'journal') {
    validateJournalEntry(data)
    if (data.id !== recordId) {
      throw new Error('JournalEntry.id không khớp với ID của vỏ bản ghi.')
    }
  }
}



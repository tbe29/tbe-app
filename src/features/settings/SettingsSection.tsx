/**
 * MyLife – Personal OS | Settings Master-Detail Navigation (Phase 2)
 */

import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type LazyExoticComponent,
} from 'react'
import { useVault } from '../../app/vaultContextInstance'
import {
  ACCENT_OPTIONS,
  type AccentChoice,
  type SettingsModuleId,
  type ThemeChoice,
} from './settingsConstants'
import { SettingsModuleErrorBoundary } from './SettingsModuleErrorBoundary'
import { SettingsNavigationContext } from './SettingsNavigationContext'

type LazyPanelLoader = () => Promise<{ default: ComponentType }>

const LAZY_PANEL_LOADERS: Partial<Record<SettingsModuleId, LazyPanelLoader>> = {
  profile: () => import('./ProfileSection').then((m) => ({ default: m.ProfileSection })),
  rpg: () => import('../rpg/RpgDashboardSection').then((m) => ({ default: m.RpgDashboardSection })),
  tasks: () => import('../TaskSection').then((m) => ({ default: m.TaskSection })),
  quests: () => import('../quest/QuestApprovalSection').then((m) => ({ default: m.QuestApprovalSection })),
  goals: () => import('../GoalSection').then((m) => ({ default: m.GoalSection })),
  habits: () => import('../HabitSection').then((m) => ({ default: m.HabitSection })),
  finance: () => import('../FinanceSection').then((m) => ({ default: m.FinanceSection })),
  journal: () => import('../journal/JournalSection').then((m) => ({ default: m.JournalSection })),
  'study-notes': () => import('../StudyNotesSection').then((m) => ({ default: m.StudyNotesSection })),
  tft: () => import('../tft/TftPracticeSection').then((m) => ({ default: m.TftPracticeSection })),
  analytics: () => import('../AnalyticsSection').then((m) => ({ default: m.AnalyticsSection })),
  'vault-passphrase': () => import('./VaultPassphraseSection').then((m) => ({ default: m.VaultPassphraseSection })),
  'backup-restore': () => import('./BackupRestoreSection').then((m) => ({ default: m.BackupRestoreSection })),
  'pwa-status': () => import('./PwaStatusSection').then((m) => ({ default: m.PwaStatusSection })),
  'ai-center': () => import('../ai/AiControlCenterSection').then((m) => ({ default: m.AiControlCenterSection })),
  ...(import.meta.env.DEV
    ? { 'dev-selftests': () => import('./DevSelfTestsSection').then((m) => ({ default: m.DevSelfTestsSection })) }
    : {}),
}

const lazyPanelCache = new Map<string, LazyExoticComponent<ComponentType>>()

function getLazyPanel(
  id: SettingsModuleId | null,
  retryNonce: number
): LazyExoticComponent<ComponentType> | null {
  if (!id) return null
  const loader = LAZY_PANEL_LOADERS[id]
  if (!loader) return null
  const cacheKey = `${id}:${retryNonce}`
  let comp = lazyPanelCache.get(cacheKey)
  if (!comp) {
    comp = lazy(loader)
    lazyPanelCache.set(cacheKey, comp)
  }
  return comp
}

export interface SettingsSectionProps {
  theme: ThemeChoice
  setTheme: (t: ThemeChoice) => void
  accent: AccentChoice
  setAccent: (a: AccentChoice) => void
  activeModule?: SettingsModuleId | null
  onActiveModuleChange?: (id: SettingsModuleId | null) => void
}

interface SettingsItem {
  id: SettingsModuleId
  label: string
  description: string
  devOnly?: boolean
}

interface SettingsGroup {
  id: string
  label: string
  items: SettingsItem[]
}

const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    id: 'personal',
    label: 'Cá nhân',
    items: [
      { id: 'profile', label: 'Hồ sơ cá nhân', description: 'Tên hiển thị và ảnh đại diện' },
      { id: 'rpg', label: 'Hồ sơ RPG & Kỹ năng', description: 'Nhân vật, cây kỹ năng, thành tích và phần thưởng' },
      { id: 'appearance', label: 'Giao diện & Màu sắc', description: 'Chế độ sáng/tối và màu nhấn' },
    ],
  },
  {
    id: 'data',
    label: 'Dữ liệu & Modules',
    items: [
      { id: 'tasks', label: 'Công việc', description: 'Quản lý danh sách công việc' },
      { id: 'quests', label: 'Đề xuất Quest', description: 'Duyệt, sửa, hoãn hoặc từ chối đề xuất Quest' },
      { id: 'goals', label: 'Mục tiêu', description: 'Mục tiêu và mốc tiến độ' },
      { id: 'habits', label: 'Thói quen', description: 'Theo dõi thói quen hàng ngày' },
      { id: 'finance', label: 'Tài chính', description: 'Ghi lại thu chi cá nhân' },
      { id: 'journal', label: 'Nhật ký cá nhân', description: 'Ghi chép riêng tư hàng ngày' },
      { id: 'study-notes', label: 'Ghi chú học tập', description: 'Lưu ghi chú theo môn & phiên học tập trung' },
      { id: 'tft', label: 'Luyện tập TFT', description: 'Nhật ký trận đấu, soi lỗi chiến thuật & Quest TFT' },
      { id: 'calendar', label: 'Google Calendar', description: 'Kết nối và quản lý lịch' },
    ],
  },
  {
    id: 'analytics',
    label: 'Phân tích',
    items: [
      { id: 'analytics', label: 'Phân tích cá nhân', description: 'Tổng hợp dữ liệu theo tháng' },
    ],
  },
  {
    id: 'system',
    label: 'Hệ thống',
    items: [
      { id: 'vault-passphrase', label: 'Bảo mật Vault', description: 'Đổi mật khẩu Vault' },
      { id: 'backup-restore', label: 'Sao lưu & Khôi phục', description: 'Xuất và nhập dữ liệu' },
      { id: 'pwa-status', label: 'Trạng thái ứng dụng', description: 'Trạng thái PWA và cập nhật' },
      { id: 'ai-center', label: 'Trung tâm AI & Quyền hạn', description: 'Trạng thái provider, quyền truy cập, ngân sách và Emergency Stop' },
      {
        id: 'dev-selftests',
        label: 'Tự kiểm thử (DEV)',
        description: 'Chạy bộ self-test M0.2–M0.6',
        devOnly: true,
      },
    ],
  },
]

function getGroupLabel(id: SettingsModuleId): string {
  for (const group of SETTINGS_GROUPS) {
    if (group.items.some((item) => item.id === id)) {
      return group.label
    }
  }
  return 'Cài đặt'
}

const isDev = import.meta.env.DEV

// ── Appearance Panel ─────────────────────────────────────────────────────────
function AppearancePanel({
  theme,
  setTheme,
  accent,
  setAccent,
}: {
  theme: ThemeChoice
  setTheme: (t: ThemeChoice) => void
  accent: AccentChoice
  setAccent: (a: AccentChoice) => void
}) {
  return (
    <section className="surface-card" aria-labelledby="appearance-heading">
      <div className="card-header">
        <h2 id="appearance-heading" className="card-title">
          Giao diện &amp; Màu sắc
        </h2>
      </div>
      <p className="card-description">
        Chọn chế độ sáng/tối và màu nhấn chủ đạo. Thay đổi có hiệu lực ngay lập tức.
      </p>

      {/* Theme mode selector */}
      <div className="token-control-group">
        <span className="token-label" id="settings-theme-label">
          Chế độ hiển thị:
        </span>
        <div
          className="accent-button-row"
          role="group"
          aria-labelledby="settings-theme-label"
        >
          <button
            type="button"
            className="accent-chip"
            aria-pressed={theme === 'dark'}
            onClick={() => setTheme('dark')}
          >
            <span aria-hidden="true">🌙</span>
            <span>Tối (Dark)</span>
          </button>
          <button
            type="button"
            className="accent-chip"
            aria-pressed={theme === 'light'}
            onClick={() => setTheme('light')}
          >
            <span aria-hidden="true">☀️</span>
            <span>Sáng (Light)</span>
          </button>
        </div>
      </div>

      {/* Accent colour */}
      <div className="token-control-group">
        <span className="token-label" id="settings-accent-label">
          Màu nhấn chủ đạo:
        </span>
        <div
          className="accent-button-row"
          role="group"
          aria-labelledby="settings-accent-label"
        >
          {ACCENT_OPTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="accent-chip"
              aria-pressed={accent === item.id}
              onClick={() => setAccent(item.id)}
            >
              <span
                className="accent-dot"
                style={{ backgroundColor: item.swatch }}
                aria-hidden="true"
              />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}

export function SettingsSection({
  theme,
  setTheme,
  accent,
  setAccent,
  activeModule: controlledModule,
  onActiveModuleChange,
}: SettingsSectionProps) {
  const { autoLockPolicy } = useVault()
  const [uncontrolledModule, setUncontrolledModule] =
    useState<SettingsModuleId | null>(null)
  const [moduleRetryNonce, setModuleRetryNonce] = useState(0)
  const activeModule =
    controlledModule !== undefined ? controlledModule : uncontrolledModule
  const mountedModuleRef = useRef<SettingsModuleId | null | undefined>(undefined)
  const backButtonRef = useRef<HTMLButtonElement | null>(null)
  const itemButtonRefs = useRef<Partial<Record<SettingsModuleId, HTMLButtonElement | null>>>({})

  useEffect(() => {
    const previousModule = mountedModuleRef.current
    if (previousModule === undefined) {
      mountedModuleRef.current = activeModule
      return
    }
    if (previousModule !== activeModule) {
      mountedModuleRef.current = activeModule
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'auto' })
      }
      if (activeModule !== null) {
        backButtonRef.current?.focus({ preventScroll: true })
      } else if (previousModule !== null) {
        itemButtonRefs.current[previousModule]?.focus({ preventScroll: true })
      }
    }
  }, [activeModule])

  const setModule = (next: SettingsModuleId | null) => {
    if (controlledModule === undefined) {
      setUncontrolledModule(next)
    }
    onActiveModuleChange?.(next)
  }

  const ActiveLazyPanel = useMemo(
    () => getLazyPanel(activeModule, moduleRetryNonce),
    [activeModule, moduleRetryNonce]
  )

  const renderModuleContent = (id: SettingsModuleId) => {
    if (id === 'appearance') {
      return (
        <AppearancePanel
          theme={theme}
          setTheme={setTheme}
          accent={accent}
          setAccent={setAccent}
        />
      )
    }
    if (id === 'calendar') {
      return null
    }
    if (id === 'dev-selftests' && !isDev) {
      return null
    }
    if (id === 'vault-passphrase' && ActiveLazyPanel) {
      return (
        <>
          <div className="vault-info-banner">
            Chế độ tự khóa hiện tại: sau{' '}
            <strong>{autoLockPolicy.idleLockMinutes} phút</strong> không tương
            tác; <strong>không tự khóa</strong> khi chuyển sang nền.
          </div>
          <ActiveLazyPanel />
        </>
      )
    }
    return ActiveLazyPanel ? <ActiveLazyPanel /> : null
  }

  if (activeModule !== null) {
    return (
      <div className="settings-module-view">
        <div className="settings-module-header">
          <button
            ref={backButtonRef}
            type="button"
            className="settings-back-btn"
            onClick={() => setModule(null)}
            aria-label="Quay về danh sách cài đặt"
          >
            ← Cài đặt
          </button>
          <span className="settings-module-group">
            {getGroupLabel(activeModule)}
          </span>
        </div>
        {/* GoogleCalendarSection mounts persistently in App.tsx shell to preserve RAM OAuth state */}
        {activeModule !== 'calendar' && (
          <div className="settings-module-content">
            <SettingsModuleErrorBoundary
              key={`${activeModule}:${moduleRetryNonce}`}
              onRetry={() => setModuleRetryNonce((n) => n + 1)}
              onBack={() => setModule(null)}
            >
              <Suspense fallback={<section className="surface-card" aria-busy="true"><p className="brand-subtitle" aria-live="polite">Đang tải…</p></section>}>
                <SettingsNavigationContext.Provider value={setModule}>
                  {renderModuleContent(activeModule)}
                </SettingsNavigationContext.Provider>
              </Suspense>
            </SettingsModuleErrorBoundary>
          </div>
        )}
      </div>
    )
  }

  return (
    <nav className="settings-list" aria-label="Danh mục cài đặt">
      {SETTINGS_GROUPS.map((group) => {
        const visibleItems = group.items.filter(
          (item) => !item.devOnly || isDev,
        )
        if (visibleItems.length === 0) return null
        return (
          <section
            key={group.id}
            className="settings-group"
            aria-labelledby={`settings-group-${group.id}-heading`}
          >
            <h2
              id={`settings-group-${group.id}-heading`}
              className="settings-group-label"
            >
              {group.label}
            </h2>
            <ul className="settings-item-list">
              {visibleItems.map((item) => (
                <li key={item.id} className="settings-item">
                  <button
                    ref={(el) => {
                      itemButtonRefs.current[item.id] = el
                    }}
                    type="button"
                    className="settings-item-btn"
                    onClick={() => setModule(item.id)}
                  >
                    <div className="settings-item-info">
                      <span className="settings-item-label">{item.label}</span>
                      <span className="settings-item-desc">{item.description}</span>
                    </div>
                    <span className="settings-item-chevron" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </nav>
  )
}

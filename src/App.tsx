import {
  useState,
  useEffect,
  useCallback,
  useRef,
  type KeyboardEvent,
} from 'react'
import { LockGuard } from './app/LockGuard'
import { CalendarSessionContext } from './app/CalendarSessionContext'
import { VaultProvider } from './app/VaultContext'
import { useVault } from './app/vaultContextInstance'
import { DashboardSection } from './features/DashboardSection'
import { FloatingAiChatWidget } from './features/ai/FloatingAiChatWidget'
import {
  GoogleCalendarSection,
  type GoogleCalendarEvent,
  type GoogleCalendarSessionStatus,
} from './features/GoogleCalendarSection'
import { loadPersonalProfile } from './features/settings/profileService'
import { listFinanceRecords, reconcileFinanceWeeks } from './features/financeService'
import type {
  AccentChoice,
  SettingsModuleId,
  ThemeChoice,
} from './features/settings/settingsConstants'
import { SettingsSection } from './features/settings/SettingsSection'
import type { AppSettings, PersonalProfile } from './types/models'
import {
  applyPendingServiceWorkerUpdate,
  getPwaState,
  subscribePwaState,
} from './services/pwa/pwaService'
import {
  applyAppearancePreferences,
  readAppearancePreferences,
  readStoredAppearancePreferences,
  resolveUnlockedVaultAppearance,
  saveAppearancePreferences,
  syncVaultAppearanceSettings,
  type AppearancePreferences,
} from './services/appearancePreferences'
import './App.css'

type NavTabId = 'home' | 'settings'

interface NavTabItem {
  id: NavTabId
  label: string
}

const NAV_TABS: NavTabItem[] = [
  { id: 'home', label: 'Trang chủ' },
  { id: 'settings', label: 'Cài đặt' },
]

function NavIcon({ tabId }: { tabId: NavTabId }) {
  switch (tabId) {
    case 'home':
      return (
        <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 10.5L12 3l9 7.5" />
          <path d="M5 9.5V20h14V9.5" />
        </svg>
      )
    case 'settings':
      return (
        <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true">
          <line x1="4" y1="7" x2="20" y2="7" />
          <circle cx="9" cy="7" r="2" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <circle cx="15" cy="12" r="2" />
          <line x1="4" y1="17" x2="20" y2="17" />
          <circle cx="10" cy="17" r="2" />
        </svg>
      )
  }
}

function UnlockedAppShell({
  theme,
  setTheme,
  accent,
  setAccent,
  onHydrateVaultAppearance,
}: {
  theme: ThemeChoice
  setTheme: (t: ThemeChoice) => void
  accent: AccentChoice
  setAccent: (a: AccentChoice) => void
  onHydrateVaultAppearance: (settings: AppSettings | null) => void
}) {
  const {
    lockVault,
    decryptedSettings,
    repository,
    vaultKey,
    vaultMeta,
    refreshVaultState,
  } = useVault()
  const [activeTab, setActiveTab] = useState<NavTabId>('home')
  const [settingsModule, setSettingsModule] =
    useState<SettingsModuleId | null>(null)
  const [headerProfile, setHeaderProfile] = useState<PersonalProfile | null>(
    null
  )
  const [calendarEvents, setCalendarEvents] = useState<GoogleCalendarEvent[]>(
    []
  )
  const [calendarConnected, setCalendarConnected] = useState(false)
  const [calendarNeedsUpdate, setCalendarNeedsUpdate] = useState(false)
  const [calendarSessionStatus, setCalendarSessionStatus] =
    useState<GoogleCalendarSessionStatus>('not_connected')
  const [calendarLastSyncedAt, setCalendarLastSyncedAt] = useState<string | null>(null)
  const [pwaState, setPwaState] = useState(getPwaState)
  const reconciledAppearanceKeyRef = useRef<string | null>(null)

  useEffect(() => subscribePwaState(() => setPwaState(getPwaState())), [])

  const handleCalendarEventsChange = useCallback(
    (events: GoogleCalendarEvent[], syncedAt?: string | null) => {
      setCalendarEvents(events)
      if (syncedAt === null) {
        setCalendarLastSyncedAt(null)
      } else if (typeof syncedAt === 'string') {
        setCalendarLastSyncedAt(syncedAt)
      } else {
        setCalendarLastSyncedAt(new Date().toISOString())
      }
    },
    []
  )
  const handleCalendarConnectionChange = useCallback(
    (connected: boolean) => setCalendarConnected(connected),
    []
  )
  const handleCalendarSessionStatusChange = useCallback(
    (status: GoogleCalendarSessionStatus) => {
      setCalendarSessionStatus(status)
      if (status === 'connected') {
        setCalendarLastSyncedAt(new Date().toISOString())
      }
      setCalendarNeedsUpdate(
        status !== 'connected' &&
          status !== 'not_connected' &&
          status !== 'disconnected'
      )
    },
    []
  )

  useEffect(() => {
    onHydrateVaultAppearance(decryptedSettings)
  }, [decryptedSettings, onHydrateVaultAppearance])

  // Keep Vault app_settings converged idempotently when an explicit local preference differs.
  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const stored = readStoredAppearancePreferences()
    if (!stored) return
    const matchesVault =
      decryptedSettings !== null &&
      decryptedSettings.themeMode === stored.theme &&
      decryptedSettings.accentColor === stored.accent
    if (matchesVault) return

    const syncKey = `${vaultMeta?.activeGeneration ?? 0}:${stored.theme}:${stored.accent}`
    if (reconciledAppearanceKeyRef.current === syncKey) return
    reconciledAppearanceKeyRef.current = syncKey

    void syncVaultAppearanceSettings({
      repository,
      vaultKey,
      appearance: stored,
      expectedGeneration: vaultMeta?.activeGeneration,
    })
      .then((res) => {
        if (!cancelled && res.changed) {
          return refreshVaultState()
        }
      })
      .catch(() => {
        // Keep local preference active if Vault sync cannot run cleanly.
      })

    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    decryptedSettings,
    vaultMeta?.activeGeneration,
    refreshVaultState,
  ])

  const handleThemeSelect = useCallback(
    (nextTheme: ThemeChoice) => {
      setTheme(nextTheme)
      if (!vaultKey) return
      const target: AppearancePreferences = { theme: nextTheme, accent }
      reconciledAppearanceKeyRef.current = `${vaultMeta?.activeGeneration ?? 0}:${target.theme}:${target.accent}`
      void syncVaultAppearanceSettings({
        repository,
        vaultKey,
        appearance: target,
        expectedGeneration: vaultMeta?.activeGeneration,
      })
        .then((res) => {
          if (res.changed) return refreshVaultState()
        })
        .catch(() => {
          // Local appearance preference remains saved cleanly.
        })
    },
    [
      setTheme,
      vaultKey,
      accent,
      vaultMeta?.activeGeneration,
      repository,
      refreshVaultState,
    ]
  )

  const handleAccentSelect = useCallback(
    (nextAccent: AccentChoice) => {
      setAccent(nextAccent)
      if (!vaultKey) return
      const target: AppearancePreferences = { theme, accent: nextAccent }
      reconciledAppearanceKeyRef.current = `${vaultMeta?.activeGeneration ?? 0}:${target.theme}:${target.accent}`
      void syncVaultAppearanceSettings({
        repository,
        vaultKey,
        appearance: target,
        expectedGeneration: vaultMeta?.activeGeneration,
      })
        .then((res) => {
          if (res.changed) return refreshVaultState()
        })
        .catch(() => {
          // Local appearance preference remains saved cleanly.
        })
    },
    [
      setAccent,
      vaultKey,
      theme,
      vaultMeta?.activeGeneration,
      repository,
      refreshVaultState,
    ]
  )

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void listFinanceRecords({ vaultKey, repository })
      .then(async (records) => {
        const initialized = records.some(
          (record) =>
            'financeModelVersion' in record &&
            record.type === 'wallet_initialization'
        )
        if (!initialized || cancelled) return
        const result = await reconcileFinanceWeeks({ vaultKey, repository })
        if (
          !cancelled &&
          result.vaultMeta.currentRevision !== vaultMeta?.currentRevision
        ) {
          await refreshVaultState()
        }
      })
      .catch(() => {
        // Finance surfaces its own storage errors when opened; do not block app startup.
      })
    return () => {
      cancelled = true
    }
  }, [repository, vaultKey, refreshVaultState, vaultMeta?.currentRevision])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void loadPersonalProfile(repository, vaultKey)
      .then((profile) => {
        if (!cancelled) setHeaderProfile(profile)
      })
      .catch(() => {
        if (!cancelled) setHeaderProfile(null)
      })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.activeGeneration,
    vaultMeta?.currentRevision,
  ])

  const activeProfile = vaultKey ? headerProfile : null

  const openSettingsModule = useCallback((moduleId: SettingsModuleId) => {
    setSettingsModule(moduleId)
    setActiveTab('settings')
  }, [])

  const handleSelectNavTab = (tabId: NavTabId) => {
    if (tabId === 'settings') {
      setSettingsModule(null)
    }
    setActiveTab(tabId)
  }

  const handleNavKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') {
      return
    }
    event.preventDefault()
    const direction = event.key === 'ArrowRight' ? 1 : -1
    const nextIndex = (index + direction + NAV_TABS.length) % NAV_TABS.length
    const nextTab = NAV_TABS[nextIndex]
    handleSelectNavTab(nextTab.id)
    const nextButton = document.getElementById(`nav-tab-${nextTab.id}`)
    nextButton?.focus()
  }

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Chuyển đến nội dung chính
      </a>

      <header className="app-header">
        <div className="brand-group">
          <h1 className="brand-title">MyLife</h1>
        </div>

        <div className="header-actions">
          <div
            className="header-user-pill"
            title={activeProfile?.displayName || 'MyLife'}
          >
            {activeProfile?.avatarDataUrl ? (
              <img
                className="header-user-avatar"
                src={activeProfile.avatarDataUrl}
                alt=""
              />
            ) : (
              <span
                className="header-user-avatar header-user-avatar-empty"
                aria-hidden="true"
              >
                {activeProfile?.displayName.trim().slice(0, 1).toUpperCase() ||
                  'M'}
              </span>
            )}
            {activeProfile?.displayName && (
              <span className="header-user-name">
                {activeProfile.displayName}
              </span>
            )}
          </div>

          <button
            type="button"
            className="lock-now-btn"
            onClick={() => lockVault('manual')}
            aria-label="Khóa ứng dụng ngay lập tức"
          >
            <span aria-hidden="true">🔒</span>
            <span>Khóa</span>
          </button>
        </div>
      </header>

      <CalendarSessionContext.Provider
        value={{
          status: calendarSessionStatus,
          events: calendarEvents,
          lastSyncedAt: calendarLastSyncedAt,
        }}
      >
        <main id="main-content" className="app-main" tabIndex={-1}>
        {(!pwaState.online || pwaState.updateAvailable) && (
          <div className="shell-pwa-notices">
            {!pwaState.online && (
              <div className="pwa-offline-banner" role="status">
                <span className="pwa-offline-pill">Ngoại tuyến</span>
                <span className="module-item-desc">
                  Dữ liệu cục bộ vẫn sẵn sàng; các thay đổi được lưu trong Vault trên thiết bị.
                </span>
              </div>
            )}
            {pwaState.updateAvailable && (
              <div className="pwa-status-banner" role="status">
                <span className="module-item-name">Có phiên bản MyLife mới</span>
                <button
                  type="button"
                  className="selftest-action-btn"
                  onClick={() => void applyPendingServiceWorkerUpdate()}
                  disabled={pwaState.isApplyingUpdate}
                >
                  {pwaState.isApplyingUpdate ? 'Đang cập nhật…' : 'Cập nhật ngay'}
                </button>
              </div>
            )}
          </div>
        )}
        {activeTab === 'home' && (
          <DashboardSection
            onOpenModule={openSettingsModule}
            calendarEvents={calendarEvents}
            calendarConnected={calendarConnected}
            calendarNeedsUpdate={calendarNeedsUpdate}
            calendarLastSyncedAt={calendarLastSyncedAt}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsSection
            theme={theme}
            setTheme={handleThemeSelect}
            accent={accent}
            setAccent={handleAccentSelect}
            activeModule={settingsModule}
            onActiveModuleChange={setSettingsModule}
          />
        )}

        {/* Single persistent instance so in-memory Google OAuth token survives navigation */}
        <div
          hidden={!(activeTab === 'settings' && settingsModule === 'calendar')}
        >
          <GoogleCalendarSection
            onEventsChange={handleCalendarEventsChange}
            onConnectionChange={handleCalendarConnectionChange}
            onSessionStatusChange={handleCalendarSessionStatusChange}
          />
        </div>
        </main>

        <FloatingAiChatWidget
          key={`ai_chat_${vaultMeta?.activeGeneration ?? 0}`}
          onOpenModule={openSettingsModule}
        />
      </CalendarSessionContext.Provider>

      <nav className="bottom-nav" aria-label="Điều hướng chính">
        <ul className="bottom-nav-list">
          {NAV_TABS.map((tab, index) => {
            const isActive = activeTab === tab.id
            return (
              <li key={tab.id}>
                <button
                  id={`nav-tab-${tab.id}`}
                  type="button"
                  className="nav-tab-btn"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => handleSelectNavTab(tab.id)}
                  onKeyDown={(event) => handleNavKeyDown(event, index)}
                >
                  <NavIcon tabId={tab.id} />
                  <span>{tab.label}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </nav>
    </div>
  )
}

export function MyLifeRoot() {
  const [initialAppearance] = useState(readAppearancePreferences)
  const [theme, setThemeState] = useState<ThemeChoice>(initialAppearance.theme)
  const [accent, setAccentState] = useState<AccentChoice>(
    initialAppearance.accent
  )
  const appearanceRef = useRef<AppearancePreferences>(initialAppearance)

  useEffect(() => {
    applyAppearancePreferences({ theme, accent })
  }, [theme, accent])

  const updateAppearance = useCallback((next: AppearancePreferences) => {
    appearanceRef.current = next
    setThemeState(next.theme)
    setAccentState(next.accent)
    applyAppearancePreferences(next)
    saveAppearancePreferences(next)
  }, [])

  const setTheme = useCallback(
    (nextTheme: ThemeChoice) => {
      updateAppearance({ ...appearanceRef.current, theme: nextTheme })
    },
    [updateAppearance]
  )

  const setAccent = useCallback(
    (nextAccent: AccentChoice) => {
      updateAppearance({ ...appearanceRef.current, accent: nextAccent })
    },
    [updateAppearance]
  )

  const handleHydrateVaultAppearance = useCallback(
    (decryptedSettings: AppSettings | null) => {
      if (!decryptedSettings) return
      const stored = readStoredAppearancePreferences()
      const resolution = resolveUnlockedVaultAppearance({
        current: appearanceRef.current,
        stored,
        decryptedTheme: decryptedSettings.themeMode,
        decryptedAccent: decryptedSettings.accentColor,
      })
      if (resolution.shouldPersist) {
        updateAppearance(resolution.next)
      }
    },
    [updateAppearance]
  )

  return (
    <LockGuard>
      <UnlockedAppShell
        theme={theme}
        setTheme={setTheme}
        accent={accent}
        setAccent={setAccent}
        onHydrateVaultAppearance={handleHydrateVaultAppearance}
      />
    </LockGuard>
  )
}

export function App() {
  return (
    <VaultProvider>
      <MyLifeRoot />
    </VaultProvider>
  )
}

export default App

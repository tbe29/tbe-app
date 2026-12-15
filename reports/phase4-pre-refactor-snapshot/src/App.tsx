import { useState, useEffect, useCallback } from 'react'
import type { KeyboardEvent } from 'react'
import { LockGuard } from './app/LockGuard'
import { VaultProvider, useVault } from './app/VaultContext'
import { DashboardSection } from './features/DashboardSection'
import {
  GoogleCalendarSection,
  type GoogleCalendarEvent,
  type GoogleCalendarSessionStatus,
} from './features/GoogleCalendarSection'
import { loadPersonalProfile } from './features/settings/profileService'
import { listFinanceRecords, reconcileFinanceWeeks } from './features/financeService'
import {
  ACCENT_OPTIONS,
  type AccentChoice,
  type SettingsModuleId,
  type ThemeChoice,
} from './features/settings/settingsConstants'
import { SettingsSection } from './features/settings/SettingsSection'
import type { PersonalProfile } from './types/models'
import { applyAppearancePreferences, readAppearancePreferences, saveAppearancePreferences } from './services/appearancePreferences'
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
}: {
  theme: ThemeChoice
  setTheme: React.Dispatch<React.SetStateAction<ThemeChoice>>
  accent: AccentChoice
  setAccent: React.Dispatch<React.SetStateAction<AccentChoice>>
}) {
  const { lockVault, decryptedSettings, repository, vaultKey, vaultMeta, refreshVaultState } =
    useVault()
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

  const handleCalendarEventsChange = useCallback(
    (events: GoogleCalendarEvent[]) => setCalendarEvents(events),
    []
  )
  const handleCalendarConnectionChange = useCallback(
    (connected: boolean) => setCalendarConnected(connected),
    []
  )
  const handleCalendarSessionStatusChange = useCallback(
    (status: GoogleCalendarSessionStatus) => {
      setCalendarNeedsUpdate(status !== 'connected' && status !== 'not_connected' && status !== 'disconnected')
    },
    []
  )

  useEffect(() => {
    if (!decryptedSettings) {
      return
    }
    if (
      decryptedSettings.themeMode === 'light' ||
      decryptedSettings.themeMode === 'dark'
    ) {
      setTheme(decryptedSettings.themeMode)
    }
    const validAccent = ACCENT_OPTIONS.find(
      (item) => item.id === decryptedSettings.accentColor
    )
    if (validAccent) {
      setAccent(validAccent.id)
    }
  }, [decryptedSettings, setTheme, setAccent])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void listFinanceRecords({ vaultKey, repository })
      .then(async (records) => {
        const initialized = records.some((record) => 'financeModelVersion' in record && record.type === 'wallet_initialization')
        if (!initialized || cancelled) return
        const result = await reconcileFinanceWeeks({ vaultKey, repository })
        if (!cancelled && result.vaultMeta.currentRevision !== vaultMeta?.currentRevision) await refreshVaultState()
      })
      .catch(() => {
        // Finance surfaces its own storage errors when opened; do not block app startup.
      })
    return () => { cancelled = true }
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

      <main id="main-content" className="app-main" tabIndex={-1}>
        {activeTab === 'home' && (
          <DashboardSection
            onOpenModule={openSettingsModule}
            calendarEvents={calendarEvents}
            calendarConnected={calendarConnected}
            calendarNeedsUpdate={calendarNeedsUpdate}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsSection
            theme={theme}
            setTheme={setTheme}
            accent={accent}
            setAccent={setAccent}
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

export function App() {
  const [initialAppearance] = useState(readAppearancePreferences)
  const [theme, setTheme] = useState<ThemeChoice>(initialAppearance.theme)
  const [accent, setAccent] = useState<AccentChoice>(initialAppearance.accent)

  useEffect(() => {
    const preferences = { theme, accent }
    applyAppearancePreferences(preferences)
    saveAppearancePreferences(preferences)
  }, [theme, accent])

  return (
    <VaultProvider>
      <LockGuard>
        <UnlockedAppShell
          theme={theme}
          setTheme={setTheme}
          accent={accent}
          setAccent={setAccent}
        />
      </LockGuard>
    </VaultProvider>
  )
}

export default App


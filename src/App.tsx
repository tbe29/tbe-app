import {
  lazy,
  Suspense,
  useState,
  useEffect,
  useCallback,
  useRef,
  type TouchEvent,
} from 'react'
import { LockGuard } from './app/LockGuard'
import { CalendarSessionContext } from './app/CalendarSessionContext'
import { VaultProvider } from './app/VaultContext'
import { useVault } from './app/vaultContextInstance'
import { ArcaneHextechBackdrop } from './components/ArcaneHextechBackdrop'
import { TacticianTierGem, UiIcon } from './components/TftVisualIcons'
import { getTacticianTier } from './components/tacticianTier'
import { buildRpgProfileFromLedger } from './domain/quest'
import { DashboardSection } from './features/DashboardSection'
import {
  GoogleCalendarSection,
  type GoogleCalendarEvent,
  type GoogleCalendarSessionStatus,
} from './features/GoogleCalendarSection'

const LazyFloatingAiChatWidget = lazy(() =>
  import('./features/ai/FloatingAiChatWidget').then((m) => ({
    default: m.FloatingAiChatWidget,
  }))
)
import { listXpLedgerWithEnvelopeMeta } from './features/quest/questExecutionService'
import {
  clearRamGeminiFallbackKey,
} from './services/ai/geminiRamKeyStore'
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
import {
  applyBackgroundPreferences,
  normalizeBackgroundPreferences,
  readBackgroundPreferences,
  readCustomWallpaperDataUrl,
  saveBackgroundPreferences,
  saveCustomWallpaperDataUrl,
  type BackgroundPreferences,
} from './services/backgroundPreferences'
import {
  installSoundLifecycleHooks,
  playSoundEffect,
  setSoundVaultUnlocked,
} from './services/soundEngine'
import './App.css'

type AppView = 'home' | 'module' | 'system-hub'

interface QuickShortcutTile {
  readonly id: SettingsModuleId
  readonly label: string
  readonly tone:
    | 'finance'
    | 'tasks'
    | 'habits'
    | 'goals'
    | 'study'
    | 'tft'
    | 'journal'
    | 'calendar'
  readonly icon:
    | 'wallet'
    | 'tasks'
    | 'habit'
    | 'target'
    | 'book'
    | 'crown'
    | 'calendar'
    | 'chart'
}

const AVATAR_SHORTCUT_GRID: readonly QuickShortcutTile[] = [
  { id: 'finance', label: 'Tiết kiệm', tone: 'finance', icon: 'wallet' },
  { id: 'tasks', label: 'Công việc', tone: 'tasks', icon: 'tasks' },
  { id: 'habits', label: 'Thói quen', tone: 'habits', icon: 'habit' },
  { id: 'goals', label: 'Mục tiêu', tone: 'goals', icon: 'target' },
  { id: 'study-notes', label: 'Học tập', tone: 'study', icon: 'book' },
  { id: 'tft', label: 'Luyện TFT', tone: 'tft', icon: 'crown' },
  { id: 'calendar', label: 'Lịch', tone: 'calendar', icon: 'calendar' },
  { id: 'analytics', label: 'Phân tích', tone: 'journal', icon: 'chart' },
]

function UnlockedAppShell({
  theme,
  setTheme,
  accent,
  setAccent,
  background,
  setBackground,
  wallpaperDataUrl,
  onSaveWallpaper,
  onProfileDisplayNameChange,
  onHydrateVaultAppearance,
}: {
  theme: ThemeChoice
  setTheme: (t: ThemeChoice) => void
  accent: AccentChoice
  setAccent: (a: AccentChoice) => void
  background: BackgroundPreferences
  setBackground: (next: BackgroundPreferences) => void
  wallpaperDataUrl: string | null
  onSaveWallpaper: (dataUrl: string | null) => { ok: boolean; error?: string }
  onProfileDisplayNameChange: (displayName: string | null) => void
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
  const [appView, setAppView] = useState<AppView>('home')
  const [navDirection, setNavDirection] = useState<'left' | 'right'>('right')
  const [settingsModule, setSettingsModule] =
    useState<SettingsModuleId | null>(null)
  const [enteredViaSystemHub, setEnteredViaSystemHub] = useState(false)
  const [headerProfile, setHeaderProfile] = useState<PersonalProfile | null>(
    null
  )
  const [headerRpgLevel, setHeaderRpgLevel] = useState(1)
  const [headerRpgXp, setHeaderRpgXp] = useState({ current: 0, next: 100 })
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement | null>(null)
  const touchSwipeStartRef = useRef<{ x: number; y: number } | null>(null)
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
    void Promise.all([
      loadPersonalProfile(repository, vaultKey).catch(() => null),
      listXpLedgerWithEnvelopeMeta({ vaultKey, repository }).catch(() => ({
        entries: [],
        envelopeUpdatedAtById: {},
      })),
    ]).then(([profile, ledger]) => {
      if (cancelled) return
      setHeaderProfile(profile)
      onProfileDisplayNameChange(profile?.displayName ?? null)
      const rpg = buildRpgProfileFromLedger({
        entries: ledger.entries,
        nowIso: new Date().toISOString(),
      })
      setHeaderRpgLevel(rpg.overallLevel)
      setHeaderRpgXp({
        current: rpg.currentLevelXp,
        next: rpg.nextLevelXpRequired,
      })
    })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.activeGeneration,
    vaultMeta?.currentRevision,
    onProfileDisplayNameChange,
  ])

  useEffect(() => {
    setSoundVaultUnlocked(true)
    return () => {
      onProfileDisplayNameChange(null)
      setSoundVaultUnlocked(false)
    }
  }, [onProfileDisplayNameChange])

  useEffect(() => {
    if (!accountMenuOpen) return
    const handlePointerDown = (event: MouseEvent) => {
      if (
        accountMenuRef.current &&
        !accountMenuRef.current.contains(event.target as Node)
      ) {
        setAccountMenuOpen(false)
      }
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAccountMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [accountMenuOpen])

  useEffect(() => {
    if (!vaultKey) {
      clearRamGeminiFallbackKey()
    }
  }, [vaultKey])

  const activeProfile = vaultKey ? headerProfile : null
  const tacticianTier = getTacticianTier(headerRpgLevel)
  const headerXpPercent =
    headerRpgXp.next > 0
      ? Math.min(100, Math.round((headerRpgXp.current / headerRpgXp.next) * 100))
      : 0

  const goHome = useCallback(() => {
    setAccountMenuOpen(false)
    setNavDirection('right')
    setSettingsModule(null)
    setEnteredViaSystemHub(false)
    setAppView('home')
  }, [])

  const openSystemHub = useCallback(() => {
    setAccountMenuOpen(false)
    setNavDirection('left')
    setSettingsModule(null)
    setEnteredViaSystemHub(true)
    setAppView('system-hub')
  }, [])

  const openSettingsModule = useCallback((moduleId: SettingsModuleId) => {
    setAccountMenuOpen(false)
    setNavDirection('left')
    setSettingsModule(moduleId)
    setEnteredViaSystemHub(false)
    setAppView('module')
  }, [])

  const handleSettingsModuleChange = useCallback(
    (nextModule: SettingsModuleId | null) => {
      if (nextModule === null) {
        setNavDirection('right')
        if (enteredViaSystemHub) {
          setSettingsModule(null)
          setAppView('system-hub')
        } else {
          setSettingsModule(null)
          setAppView('home')
        }
        return
      }
      setNavDirection('left')
      setSettingsModule(nextModule)
      setAppView('module')
    },
    [enteredViaSystemHub]
  )

  const handleMainTouchStart = (event: TouchEvent<HTMLElement>) => {
    if (event.touches.length !== 1) return
    const target = event.target as HTMLElement | null
    if (
      target?.closest(
        'input, textarea, select, [role="dialog"], .tft-modal-backdrop, .ai-chat-drawer, .tft-deck-stage'
      )
    ) {
      touchSwipeStartRef.current = null
      return
    }
    const touch = event.touches[0]
    // Guard screen edges (>= 28px) so iOS Safari native swipe-back is never blocked
    const vw = typeof window !== 'undefined' ? window.innerWidth : 430
    if (touch.clientX < 28 || touch.clientX > vw - 28) {
      touchSwipeStartRef.current = null
      return
    }
    touchSwipeStartRef.current = { x: touch.clientX, y: touch.clientY }
  }

  const handleMainTouchEnd = (event: TouchEvent<HTMLElement>) => {
    const start = touchSwipeStartRef.current
    touchSwipeStartRef.current = null
    if (!start || event.changedTouches.length !== 1) return
    const end = event.changedTouches[0]
    const dx = end.clientX - start.x
    const dy = end.clientY - start.y
    if (Math.abs(dx) < 60 || Math.abs(dy) > 38 || Math.abs(dx) < Math.abs(dy) * 1.6) {
      return
    }
    // Swipe right from any module or system hub returns smoothly to Home
    if (dx > 0 && appView !== 'home') {
      playSoundEffect('cardSwipe')
      if (appView === 'module' && enteredViaSystemHub) {
        setNavDirection('right')
        setSettingsModule(null)
        setAppView('system-hub')
      } else {
        goHome()
      }
    }
  }

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Chuyển đến nội dung chính
      </a>

      <header className="app-header">
        <div className="brand-group">
          {appView === 'home' ? (
            <h1 className="brand-title">tbe</h1>
          ) : (
            <button
              type="button"
              className="header-home-back-btn"
              onClick={goHome}
              aria-label="Quay về Trang chủ"
            >
              <UiIcon name="arrow-left" size={18} />
              <span>Home</span>
            </button>
          )}
        </div>

        <div className="header-actions" ref={accountMenuRef}>
          <button
            type="button"
            className="header-avatar-trigger"
            onClick={() => setAccountMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={accountMenuOpen}
            aria-label={`Tài khoản ${activeProfile?.displayName || 'tbe'} — mở menu điều hướng nhanh`}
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
                  'T'}
              </span>
            )}
            <span className="header-tier-gem-badge" aria-hidden="true">
              <TacticianTierGem tier={tacticianTier.id} size={14} />
            </span>
          </button>

          {accountMenuOpen && (
            <div
              className="account-menu-popover account-menu-compact-grid"
              role="menu"
              aria-label="Menu điều hướng nhanh"
            >
              {/* Tier 1: Tactician Crest Card + EXP Micro-Bar + RPG & Theme Icons */}
              <div
                className="account-menu-top-strip"
                data-tier={tacticianTier.id}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="account-identity-btn"
                  onClick={() => openSettingsModule('profile')}
                >
                  <span
                    className={`account-gem-aura account-gem-aura-${tacticianTier.id}`}
                    aria-hidden="true"
                  >
                    <TacticianTierGem tier={tacticianTier.id} size={22} />
                  </span>
                  <div className="account-menu-identity-copy">
                    <strong>{activeProfile?.displayName || 'tbe'}</strong>
                    <span className="account-tier-subline">
                      Lv.{headerRpgLevel} · {tacticianTier.label}
                    </span>
                    <div className="account-mini-xp-track" aria-hidden="true">
                      <span style={{ width: `${headerXpPercent}%` }} />
                    </div>
                  </div>
                </button>
                <div className="account-quick-icon-row">
                  <button
                    type="button"
                    role="menuitem"
                    className="account-icon-pill-btn account-icon-pill-rpg"
                    onClick={() => openSettingsModule('rpg')}
                    aria-label="Mở Hồ sơ RPG & Kỹ năng"
                    title="Hồ sơ RPG & Kỹ năng"
                  >
                    <UiIcon name="shield" size={17} />
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="account-icon-pill-btn account-icon-pill-theme"
                    onClick={() => {
                      handleThemeSelect(theme === 'dark' ? 'light' : 'dark')
                      setAccountMenuOpen(false)
                    }}
                    aria-label={
                      theme === 'dark'
                        ? 'Chuyển sang chế độ Sáng'
                        : 'Chuyển sang chế độ Tối'
                    }
                    title={theme === 'dark' ? 'Chế độ Sáng' : 'Chế độ Tối'}
                  >
                    <UiIcon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
                  </button>
                </div>
              </div>

              {/* Tier 2: Compact 2-Column Jewel-Tinted Hextech Module Grid */}
              <div className="account-shortcut-grid">
                {AVATAR_SHORTCUT_GRID.map((tile) => {
                  const isCurrent =
                    appView === 'module' && settingsModule === tile.id
                  return (
                    <button
                      key={tile.id}
                      type="button"
                      role="menuitem"
                      data-tone={tile.tone}
                      className={
                        isCurrent
                          ? `account-shortcut-tile account-tile-${tile.tone} account-shortcut-tile-active`
                          : `account-shortcut-tile account-tile-${tile.tone}`
                      }
                      onClick={() => openSettingsModule(tile.id)}
                    >
                      <span
                        className={`account-shortcut-orb account-orb-${tile.tone}`}
                        aria-hidden="true"
                      >
                        <UiIcon name={tile.icon} size={15} />
                      </span>
                      <span>{tile.label}</span>
                    </button>
                  )
                })}
              </div>

              {/* Hextech Diamond Ornament Divider */}
              <div className="account-hex-divider" aria-hidden="true">
                <span className="account-hex-divider-line" />
                <span className="account-hex-divider-gem" />
                <span className="account-hex-divider-line" />
              </div>

              {/* Tier 3: System & Lock Vault */}
              <div className="account-menu-footer-row">
                <button
                  type="button"
                  role="menuitem"
                  className="account-footer-btn"
                  onClick={openSystemHub}
                >
                  <UiIcon name="sliders" size={16} />
                  <span>Hệ thống</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="account-footer-btn account-footer-btn-danger"
                  onClick={() => {
                    setAccountMenuOpen(false)
                    clearRamGeminiFallbackKey()
                    lockVault('manual')
                  }}
                  aria-label="Khóa ứng dụng ngay lập tức"
                >
                  <UiIcon name="lock" size={16} />
                  <span>Khóa Vault</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </header>

      <CalendarSessionContext.Provider
        value={{
          status: calendarSessionStatus,
          events: calendarEvents,
          lastSyncedAt: calendarLastSyncedAt,
        }}
      >
        <main
          id="main-content"
          className="app-main"
          tabIndex={-1}
          onTouchStart={handleMainTouchStart}
          onTouchEnd={handleMainTouchEnd}
        >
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
                <span className="module-item-name">Có phiên bản tbe mới</span>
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
        {appView === 'home' && (
          <div
            key="view-home"
            className={`tab-view-stage tab-view-enter-${navDirection}`}
          >
            <DashboardSection
              onOpenModule={openSettingsModule}
              calendarEvents={calendarEvents}
              calendarConnected={calendarConnected}
              calendarNeedsUpdate={calendarNeedsUpdate}
              calendarLastSyncedAt={calendarLastSyncedAt}
            />
          </div>
        )}

        {(appView === 'module' || appView === 'system-hub') && (
          <div
            key={`view-settings-${settingsModule ?? 'hub'}`}
            className={`tab-view-stage tab-view-enter-${navDirection}`}
          >
            <SettingsSection
              theme={theme}
              setTheme={handleThemeSelect}
              accent={accent}
              setAccent={handleAccentSelect}
              background={background}
              setBackground={setBackground}
              wallpaperDataUrl={wallpaperDataUrl}
              onSaveWallpaper={onSaveWallpaper}
              activeModule={appView === 'module' ? settingsModule : null}
              onActiveModuleChange={handleSettingsModuleChange}
              defaultSystemExpanded={appView === 'system-hub'}
              hideBackHeader={appView === 'module' && !enteredViaSystemHub}
              backLabel={enteredViaSystemHub ? '← Hệ thống' : '← Home'}
            />
          </div>
        )}

        {/* Single persistent instance so in-memory Google OAuth token survives navigation */}
        <div
          hidden={!(appView === 'module' && settingsModule === 'calendar')}
        >
          <GoogleCalendarSection
            onEventsChange={handleCalendarEventsChange}
            onConnectionChange={handleCalendarConnectionChange}
            onSessionStatusChange={handleCalendarSessionStatusChange}
          />
        </div>
        </main>

        <Suspense fallback={null}>
          <LazyFloatingAiChatWidget
            key={`ai_chat_${vaultMeta?.activeGeneration ?? 0}`}
            onOpenModule={openSettingsModule}
          />
        </Suspense>
      </CalendarSessionContext.Provider>
    </div>
  )
}

export function MyLifeRoot() {
  const [initialAppearance] = useState(readAppearancePreferences)
  const [theme, setThemeState] = useState<ThemeChoice>(initialAppearance.theme)
  const [accent, setAccentState] = useState<AccentChoice>(
    initialAppearance.accent
  )
  const [background, setBackgroundState] = useState<BackgroundPreferences>(
    readBackgroundPreferences
  )
  const [wallpaperDataUrl, setWallpaperDataUrl] = useState<string | null>(
    readCustomWallpaperDataUrl
  )
  const [collageDisplayName, setCollageDisplayName] = useState<string | null>(
    null
  )
  const appearanceRef = useRef<AppearancePreferences>(initialAppearance)

  useEffect(() => {
    applyAppearancePreferences({ theme, accent })
  }, [theme, accent])

  useEffect(() => {
    applyBackgroundPreferences(background, wallpaperDataUrl !== null)
  }, [background, wallpaperDataUrl])

  useEffect(() => installSoundLifecycleHooks(), [])

  const updateAppearance = useCallback((next: AppearancePreferences) => {
    appearanceRef.current = next
    setThemeState(next.theme)
    setAccentState(next.accent)
    applyAppearancePreferences(next)
    saveAppearancePreferences(next)
  }, [])

  const setBackground = useCallback(
    (next: BackgroundPreferences) => {
      const normalized = normalizeBackgroundPreferences(next)
      setBackgroundState(normalized)
      saveBackgroundPreferences(normalized)
    },
    []
  )

  const handleSaveWallpaper = useCallback((dataUrl: string | null) => {
    const result = saveCustomWallpaperDataUrl(dataUrl)
    if (result.ok) {
      setWallpaperDataUrl(dataUrl)
    }
    return result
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
    <>
      <ArcaneHextechBackdrop
        mode={background.mode}
        wallpaperDataUrl={wallpaperDataUrl}
        collageWord={collageDisplayName}
      />
      <LockGuard>
        <UnlockedAppShell
          theme={theme}
          setTheme={setTheme}
          accent={accent}
          setAccent={setAccent}
          background={background}
          setBackground={setBackground}
          wallpaperDataUrl={wallpaperDataUrl}
          onSaveWallpaper={handleSaveWallpaper}
          onProfileDisplayNameChange={setCollageDisplayName}
          onHydrateVaultAppearance={handleHydrateVaultAppearance}
        />
      </LockGuard>
    </>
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

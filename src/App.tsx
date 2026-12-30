import {
  lazy,
  Suspense,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react'
import { LockGuard } from './app/LockGuard'
import { CalendarSessionContext } from './app/CalendarSessionContext'
import { VaultProvider } from './app/VaultContext'
import { useVault } from './app/vaultContextInstance'
import { ArcaneHextechBackdrop } from './components/ArcaneHextechBackdrop'
import { TacticianTierGem, UiIcon } from './components/TftVisualIcons'
import { getTacticianTier } from './components/tacticianTier'
import { buildRpgProfileFromLedger } from './domain/quest'
import { FocusTimerProvider } from './features/focus/FocusTimerProvider'
import { DashboardSection } from './features/DashboardSection'
import type {
  GoogleCalendarEvent,
  GoogleCalendarSessionStatus,
} from './features/GoogleCalendarSection'

const LazyGoogleCalendarSection = lazy(() =>
  import('./features/GoogleCalendarSection').then((m) => ({
    default: m.GoogleCalendarSection,
  }))
)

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
  setSoundVaultUnlocked,
} from './services/soundEngine'
import {
  createInitialShellNavState,
  evaluateEdgeSwipeMove,
  evaluateEdgeSwipeRelease,
  getShellRouteLabel,
  isStandalonePwaDisplay,
  isTouchInLeftEdgeZone,
  navigateFromTopShortcut,
  peekParentShellRoute,
  popOneShellLevel,
  pushShellRoute,
  SYSTEM_HUB_SHELL_ROUTE,
  type EdgeSwipeAxisLock,
  type ShellNavState,
} from './utils/edgeSwipeBack'
import { DayNightSkySwitch } from './components/LucianMotionPrimitives'
import { triggerCircularThemeTransition } from './utils/circularThemeTransition'
import './App.css'
import './styles/lucianMotion.css'

type AppView = 'home' | 'module' | 'system-hub'
type NavTransitionMode = 'left' | 'right' | 'swipe-pop'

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
  const [navState, setNavState] = useState<ShellNavState>(
    createInitialShellNavState
  )
  const [navDirection, setNavDirection] =
    useState<NavTransitionMode>('right')
  const appView: AppView = navState.current.view
  const settingsModule = navState.current.module
  const enteredViaSystemHub = navState.current.enteredViaSystemHub
  const parentRoute = peekParentShellRoute(navState)
  const parentRouteLabel = parentRoute ? getShellRouteLabel(parentRoute) : null

  const [headerProfile, setHeaderProfile] = useState<PersonalProfile | null>(
    null
  )
  const [headerRpgLevel, setHeaderRpgLevel] = useState(1)
  const [headerRpgXp, setHeaderRpgXp] = useState({ current: 0, next: 100 })
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [accountMenuClosing, setAccountMenuClosing] = useState(false)
  const accountMenuCloseTimerRef = useRef<number | null>(null)
  const accountMenuRef = useRef<HTMLDivElement | null>(null)

  const shellRef = useRef<HTMLDivElement | null>(null)
  const mainRef = useRef<HTMLElement | null>(null)
  const swipeViewportRef = useRef<HTMLDivElement | null>(null)
  const swipeStageRef = useRef<HTMLDivElement | null>(null)
  const swipeUnderlayRef = useRef<HTMLDivElement | null>(null)
  const swipeEdgePillRef = useRef<HTMLDivElement | null>(null)
  const swipeAnimTimerRef = useRef<number | null>(null)
  const swipeAnimatingRef = useRef(false)
  const edgeGestureRef = useRef<{
    startX: number
    startY: number
    startTime: number
    lastX: number
    lastTime: number
    recentVelocity: number
    shellWidth: number
    axisLock: EdgeSwipeAxisLock
    hapticFired: boolean
  } | null>(null)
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

  const closeAccountMenuImmediately = useCallback(() => {
    if (accountMenuCloseTimerRef.current !== null) {
      window.clearTimeout(accountMenuCloseTimerRef.current)
      accountMenuCloseTimerRef.current = null
    }
    setAccountMenuClosing(false)
    setAccountMenuOpen(false)
  }, [])

  const closeAccountMenuSmoothly = useCallback(() => {
    if (!accountMenuOpen || accountMenuClosing) return
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      closeAccountMenuImmediately()
      return
    }
    setAccountMenuClosing(true)
    if (accountMenuCloseTimerRef.current !== null) {
      window.clearTimeout(accountMenuCloseTimerRef.current)
    }
    accountMenuCloseTimerRef.current = window.setTimeout(() => {
      accountMenuCloseTimerRef.current = null
      setAccountMenuClosing(false)
      setAccountMenuOpen(false)
    }, 160)
  }, [accountMenuOpen, accountMenuClosing, closeAccountMenuImmediately])

  const toggleAccountMenu = useCallback(() => {
    if (accountMenuOpen && !accountMenuClosing) {
      closeAccountMenuSmoothly()
      return
    }
    if (accountMenuCloseTimerRef.current !== null) {
      window.clearTimeout(accountMenuCloseTimerRef.current)
      accountMenuCloseTimerRef.current = null
    }
    setAccountMenuClosing(false)
    setAccountMenuOpen(true)
  }, [accountMenuOpen, accountMenuClosing, closeAccountMenuSmoothly])

  useEffect(() => {
    return () => {
      if (accountMenuCloseTimerRef.current !== null) {
        window.clearTimeout(accountMenuCloseTimerRef.current)
      }
      if (swipeAnimTimerRef.current !== null) {
        window.clearTimeout(swipeAnimTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!accountMenuOpen) return
    const handlePointerDown = (event: MouseEvent | globalThis.TouchEvent) => {
      if (
        accountMenuRef.current &&
        !accountMenuRef.current.contains(event.target as Node)
      ) {
        closeAccountMenuSmoothly()
      }
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeAccountMenuSmoothly()
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('touchstart', handlePointerDown, { passive: true })
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('touchstart', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [accountMenuOpen, closeAccountMenuSmoothly])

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
    closeAccountMenuImmediately()
    setNavDirection('right')
    setNavState(createInitialShellNavState())
  }, [closeAccountMenuImmediately])

  const openSystemHub = useCallback(() => {
    closeAccountMenuImmediately()
    setNavDirection('left')
    setNavState(navigateFromTopShortcut(SYSTEM_HUB_SHELL_ROUTE))
  }, [closeAccountMenuImmediately])

  const openSettingsModule = useCallback(
    (moduleId: SettingsModuleId) => {
      closeAccountMenuImmediately()
      setNavDirection('left')
      setNavState(
        navigateFromTopShortcut({
          view: 'module',
          module: moduleId,
          enteredViaSystemHub: false,
        })
      )
    },
    [closeAccountMenuImmediately]
  )

  const handleSettingsModuleChange = useCallback(
    (nextModule: SettingsModuleId | null) => {
      if (nextModule === null) {
        setNavDirection('right')
        setNavState((prev) => popOneShellLevel(prev))
        return
      }
      setNavDirection('left')
      setNavState((prev) =>
        pushShellRoute(prev, {
          view: 'module',
          module: nextModule,
          enteredViaSystemHub:
            prev.current.view === 'system-hub' ||
            prev.current.enteredViaSystemHub,
        })
      )
    },
    []
  )

  const popOneLevelFromSwipe = useCallback(() => {
    closeAccountMenuImmediately()
    setNavDirection('swipe-pop')
    setNavState((prev) => popOneShellLevel(prev))
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
  }, [closeAccountMenuImmediately])

  const canSwipeBackRef = useRef(false)
  const popSwipeCallbackRef = useRef(popOneLevelFromSwipe)
  useEffect(() => {
    canSwipeBackRef.current = parentRoute !== null
    popSwipeCallbackRef.current = popOneLevelFromSwipe
  }, [parentRoute, popOneLevelFromSwipe])

  // iOS/Telegram 60fps finger-tracking left-edge swipe-back (visual-only, zero audio)
  useEffect(() => {
    const mainEl = mainRef.current
    if (!mainEl) return

    const clearSwipeStyles = () => {
      const viewportEl = swipeViewportRef.current
      const stageEl = swipeStageRef.current
      const underlayEl = swipeUnderlayRef.current
      const pillEl = swipeEdgePillRef.current

      if (viewportEl) {
        delete viewportEl.dataset.swiping
      }
      if (stageEl) {
        stageEl.style.transition = ''
        stageEl.style.transform = ''
        stageEl.style.opacity = ''
      }
      if (underlayEl) {
        underlayEl.style.transition = ''
        underlayEl.style.transform = ''
        underlayEl.style.opacity = ''
      }
      if (pillEl) {
        pillEl.style.transition = ''
        pillEl.style.transform = ''
        pillEl.style.opacity = ''
        delete pillEl.dataset.armed
      }
    }

    const prefersReducedMotion = () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    const onTouchStart = (event: globalThis.TouchEvent) => {
      if (
        !canSwipeBackRef.current ||
        swipeAnimatingRef.current ||
        event.touches.length !== 1
      ) {
        edgeGestureRef.current = null
        return
      }
      const target = event.target as HTMLElement | null
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], .tft-modal-backdrop, .ai-chat-drawer, .tft-deck-stage, [data-no-edge-swipe="true"]'
        )
      ) {
        edgeGestureRef.current = null
        return
      }

      const touch = event.touches[0]
      const shellRect = shellRef.current?.getBoundingClientRect()
      const shellLeftOffset = shellRect ? shellRect.left : 0
      const shellWidth =
        shellRect && shellRect.width > 0
          ? shellRect.width
          : window.innerWidth || 390

      if (
        !isTouchInLeftEdgeZone(touch.clientX, {
          shellLeftOffset,
          isStandalonePwa: isStandalonePwaDisplay(window),
        })
      ) {
        edgeGestureRef.current = null
        return
      }

      const nowTime = performance.now()
      edgeGestureRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: nowTime,
        lastX: touch.clientX,
        lastTime: nowTime,
        recentVelocity: 0,
        shellWidth,
        axisLock: 'pending',
        hapticFired: false,
      }
    }

    const onTouchMove = (event: globalThis.TouchEvent) => {
      const gesture = edgeGestureRef.current
      if (!gesture || swipeAnimatingRef.current || event.touches.length !== 1) {
        return
      }

      const touch = event.touches[0]
      const nowTime = performance.now()
      const dt = nowTime - gesture.lastTime
      if (dt >= 12) {
        const instVel = (touch.clientX - gesture.lastX) / dt
        gesture.recentVelocity = gesture.recentVelocity * 0.35 + instVel * 0.65
        gesture.lastX = touch.clientX
        gesture.lastTime = nowTime
      }

      const evalRes = evaluateEdgeSwipeMove({
        startX: gesture.startX,
        startY: gesture.startY,
        currentX: touch.clientX,
        currentY: touch.clientY,
        shellWidth: gesture.shellWidth,
        currentLock: gesture.axisLock,
      })
      gesture.axisLock = evalRes.axisLock

      if (evalRes.axisLock === 'rejected') {
        edgeGestureRef.current = null
        clearSwipeStyles()
        return
      }
      if (evalRes.axisLock === 'pending') {
        return
      }

      if (event.cancelable) {
        event.preventDefault()
      }

      if (evalRes.willCommit && !gesture.hapticFired) {
        gesture.hapticFired = true
        try {
          navigator.vibrate?.(8)
        } catch {
          // Ignore unsupported vibrate
        }
      } else if (!evalRes.willCommit && gesture.hapticFired) {
        gesture.hapticFired = false
      }

      if (prefersReducedMotion()) {
        return
      }

      const viewportEl = swipeViewportRef.current
      const stageEl = swipeStageRef.current
      const underlayEl = swipeUnderlayRef.current
      const pillEl = swipeEdgePillRef.current

      if (viewportEl && viewportEl.dataset.swiping !== 'true') {
        viewportEl.dataset.swiping = 'true'
      }
      if (stageEl) {
        stageEl.style.transition = 'none'
        stageEl.style.transform = `translate3d(${evalRes.translateX}px, 0, 0)`
      }
      if (underlayEl) {
        const parallaxX = Math.round((-26 * (1 - evalRes.screenProgress)) * 10) / 10
        const scale = (0.96 + 0.04 * evalRes.screenProgress).toFixed(3)
        underlayEl.style.transition = 'none'
        underlayEl.style.transform = `translate3d(${parallaxX}px, 0, 0) scale(${scale})`
        underlayEl.style.opacity = (0.35 + 0.65 * evalRes.thresholdProgress).toFixed(3)
      }
      if (pillEl) {
        const pillPullX = Math.min(22, Math.round(evalRes.translateX * 0.2))
        const pillScale = (0.86 + 0.18 * evalRes.thresholdProgress).toFixed(3)
        pillEl.style.transition = 'none'
        pillEl.style.transform = `translate3d(${pillPullX}px, -50%, 0) scale(${pillScale})`
        pillEl.style.opacity = Math.min(1, evalRes.thresholdProgress * 1.25).toFixed(3)
        pillEl.dataset.armed = evalRes.willCommit ? 'true' : 'false'
      }
    }

    const settleBackToRest = () => {
      if (prefersReducedMotion()) {
        clearSwipeStyles()
        return
      }
      const stageEl = swipeStageRef.current
      const underlayEl = swipeUnderlayRef.current
      const pillEl = swipeEdgePillRef.current
      swipeAnimatingRef.current = true

      if (stageEl) {
        stageEl.style.transition =
          'transform 250ms cubic-bezier(0.22, 1, 0.36, 1)'
        stageEl.style.transform = 'translate3d(0px, 0, 0)'
      }
      if (underlayEl) {
        underlayEl.style.transition =
          'transform 250ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease'
        underlayEl.style.transform = 'translate3d(-26px, 0, 0) scale(0.96)'
        underlayEl.style.opacity = '0'
      }
      if (pillEl) {
        pillEl.style.transition = 'opacity 180ms ease, transform 180ms ease'
        pillEl.style.opacity = '0'
      }

      if (swipeAnimTimerRef.current !== null) {
        window.clearTimeout(swipeAnimTimerRef.current)
      }
      swipeAnimTimerRef.current = window.setTimeout(() => {
        swipeAnimTimerRef.current = null
        swipeAnimatingRef.current = false
        clearSwipeStyles()
      }, 255)
    }

    const onTouchEnd = (event: globalThis.TouchEvent) => {
      const gesture = edgeGestureRef.current
      edgeGestureRef.current = null
      if (!gesture || swipeAnimatingRef.current) return

      if (gesture.axisLock !== 'horizontal' || event.changedTouches.length === 0) {
        clearSwipeStyles()
        return
      }

      const endTouch = event.changedTouches[0]
      const elapsedMs = performance.now() - gesture.startTime
      const release = evaluateEdgeSwipeRelease({
        startX: gesture.startX,
        endX: endTouch.clientX,
        elapsedMs,
        shellWidth: gesture.shellWidth,
        axisLock: gesture.axisLock,
        recentVelocityPxPerMs:
          elapsedMs > 140 ? gesture.recentVelocity : undefined,
      })

      if (!release.committed) {
        settleBackToRest()
        return
      }

      if (prefersReducedMotion()) {
        clearSwipeStyles()
        popSwipeCallbackRef.current()
        return
      }

      swipeAnimatingRef.current = true
      const stageEl = swipeStageRef.current
      const underlayEl = swipeUnderlayRef.current
      const pillEl = swipeEdgePillRef.current

      if (stageEl) {
        stageEl.style.transition =
          'transform 205ms cubic-bezier(0.22, 1, 0.36, 1), opacity 205ms ease'
        stageEl.style.transform = `translate3d(${Math.round(gesture.shellWidth * 1.04)}px, 0, 0)`
        stageEl.style.opacity = '0.94'
      }
      if (underlayEl) {
        underlayEl.style.transition =
          'transform 205ms cubic-bezier(0.22, 1, 0.36, 1), opacity 195ms ease'
        underlayEl.style.transform = 'translate3d(0px, 0, 0) scale(1)'
        underlayEl.style.opacity = '1'
      }
      if (pillEl) {
        pillEl.style.transition = 'opacity 140ms ease, transform 140ms ease'
        pillEl.style.opacity = '0'
      }

      if (swipeAnimTimerRef.current !== null) {
        window.clearTimeout(swipeAnimTimerRef.current)
      }
      swipeAnimTimerRef.current = window.setTimeout(() => {
        swipeAnimTimerRef.current = null
        swipeAnimatingRef.current = false
        clearSwipeStyles()
        popSwipeCallbackRef.current()
      }, 200)
    }

    const onTouchCancel = () => {
      const gesture = edgeGestureRef.current
      edgeGestureRef.current = null
      if (!gesture) return
      if (gesture.axisLock === 'horizontal') {
        settleBackToRest()
      } else {
        clearSwipeStyles()
      }
    }

    mainEl.addEventListener('touchstart', onTouchStart, { passive: true })
    mainEl.addEventListener('touchmove', onTouchMove, { passive: false })
    mainEl.addEventListener('touchend', onTouchEnd, { passive: true })
    mainEl.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      mainEl.removeEventListener('touchstart', onTouchStart)
      mainEl.removeEventListener('touchmove', onTouchMove)
      mainEl.removeEventListener('touchend', onTouchEnd)
      mainEl.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [])

  return (
    <div ref={shellRef} className="app-shell">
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
            onClick={toggleAccountMenu}
            aria-haspopup="menu"
            aria-expanded={accountMenuOpen && !accountMenuClosing}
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
              className={[
                'account-menu-popover',
                'account-menu-compact-grid',
                accountMenuClosing ? 'account-menu-popover-closing' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              role="menu"
              aria-hidden={accountMenuClosing || undefined}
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
                  <DayNightSkySwitch
                    role="menuitem"
                    compact
                    isDark={theme === 'dark'}
                    onToggle={(event) => {
                      const nextTheme: ThemeChoice =
                        theme === 'dark' ? 'light' : 'dark'
                      triggerCircularThemeTransition(event, () => {
                        handleThemeSelect(nextTheme)
                      })
                      window.setTimeout(() => {
                        closeAccountMenuSmoothly()
                      }, 140)
                    }}
                  />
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
                    closeAccountMenuImmediately()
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

      <FocusTimerProvider>
        <CalendarSessionContext.Provider
          value={{
            status: calendarSessionStatus,
            events: calendarEvents,
            lastSyncedAt: calendarLastSyncedAt,
          }}
        >
        <main
          ref={mainRef}
          id="main-content"
          className="app-main"
          tabIndex={-1}
        >
          <div ref={swipeViewportRef} className="ios-swipe-viewport">
            {parentRoute !== null && (
              <div
                ref={swipeUnderlayRef}
                className="ios-swipe-underlay"
                aria-hidden="true"
              >
                <div className="ios-swipe-underlay-card">
                  <span className="ios-swipe-underlay-kicker">
                    ← Quay lại 1 bậc
                  </span>
                  <strong className="ios-swipe-underlay-title">
                    {parentRouteLabel}
                  </strong>
                  <div className="ios-swipe-underlay-skeleton" />
                  <div className="ios-swipe-underlay-skeleton ios-swipe-underlay-skeleton-short" />
                </div>
              </div>
            )}

            {parentRoute !== null && (
              <div
                ref={swipeEdgePillRef}
                className="ios-edge-back-pill"
                aria-hidden="true"
              >
                <span className="ios-edge-back-orb">
                  <UiIcon name="arrow-left" size={16} />
                </span>
                <span className="ios-edge-back-label">{parentRouteLabel}</span>
              </div>
            )}

            <div ref={swipeStageRef} className="ios-swipe-active-stage">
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
                  className={`tab-view-stage tab-view-home-cascade tab-view-enter-${navDirection}`}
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
                    defaultSystemExpanded={
                      appView === 'system-hub' || enteredViaSystemHub
                    }
                    hideBackHeader={
                      appView === 'module' && parentRoute?.view === 'home'
                    }
                    backLabel={
                      parentRouteLabel ? `← ${parentRouteLabel}` : '← Home'
                    }
                  />
                </div>
              )}

              {/* Single persistent instance so in-memory Google OAuth token survives navigation */}
              <div
                className={
                  appView === 'module' && settingsModule === 'calendar'
                    ? `tab-view-stage tab-view-enter-${navDirection}`
                    : undefined
                }
                hidden={!(appView === 'module' && settingsModule === 'calendar')}
              >
                <Suspense fallback={null}>
                  <LazyGoogleCalendarSection
                    onEventsChange={handleCalendarEventsChange}
                    onConnectionChange={handleCalendarConnectionChange}
                    onSessionStatusChange={handleCalendarSessionStatusChange}
                  />
                </Suspense>
              </div>
            </div>
          </div>
        </main>

        <Suspense fallback={null}>
          <LazyFloatingAiChatWidget
            key={`ai_chat_${vaultMeta?.activeGeneration ?? 0}`}
            onOpenModule={openSettingsModule}
          />
        </Suspense>
        </CalendarSessionContext.Provider>
      </FocusTimerProvider>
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

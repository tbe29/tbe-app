/**
 * tbe / MyLife – Personal OS | iOS/Telegram Interactive Left-Edge Swipe-Back Engine
 *
 * Thuần tính toán (pure, zero side-effect) cho:
 * 1. Vùng nhận cử chỉ cạnh trái thông minh:
 *    - Safari thường trên iPhone: 22–76px (nhường 0–21px cho cử chỉ lịch sử của Safari).
 *    - PWA toàn màn hình (standalone) hoặc khung căn giữa trên màn rộng: 0–76px.
 * 2. Khóa trục ngang/dọc (axis lock), lực cản cao su (rubber-band damping) và ngưỡng commit.
 * 3. Ngăn xếp điều hướng (navigation stack) để "quay lại bên ngoài đúng 1 bậc".
 */

import type { SettingsModuleId } from '../features/settings/settingsConstants'

export type ShellViewKind = 'home' | 'system-hub' | 'module'

export interface ShellRouteState {
  readonly view: ShellViewKind
  readonly module: SettingsModuleId | null
  readonly enteredViaSystemHub: boolean
}

export const HOME_SHELL_ROUTE: ShellRouteState = {
  view: 'home',
  module: null,
  enteredViaSystemHub: false,
}

export const SYSTEM_HUB_SHELL_ROUTE: ShellRouteState = {
  view: 'system-hub',
  module: null,
  enteredViaSystemHub: true,
}

const MODULE_LABELS: Readonly<Record<SettingsModuleId, string>> = {
  profile: 'Hồ sơ cá nhân',
  rpg: 'Hồ sơ RPG',
  appearance: 'Giao diện & Âm thanh',
  tasks: 'Công việc',
  quests: 'Đề xuất Quest',
  goals: 'Mục tiêu',
  habits: 'Thói quen',
  finance: 'Tiết kiệm',
  journal: 'Nhật ký',
  'study-notes': 'Học tập',
  tft: 'Luyện TFT',
  calendar: 'Lịch',
  analytics: 'Phân tích',
  'vault-passphrase': 'Bảo mật Vault',
  'backup-restore': 'Sao lưu & Khôi phục',
  'pwa-status': 'Trạng thái ứng dụng',
  'ai-center': 'Trung tâm AI',
  'dev-selftests': 'Tự kiểm thử',
}

export function getShellRouteLabel(route: ShellRouteState): string {
  if (route.view === 'home') return 'Trang chủ'
  if (route.view === 'system-hub') return 'Hệ thống'
  if (route.module && MODULE_LABELS[route.module]) {
    return MODULE_LABELS[route.module]
  }
  return 'Hệ thống'
}

export function isSameShellRoute(
  a: ShellRouteState,
  b: ShellRouteState
): boolean {
  return (
    a.view === b.view &&
    a.module === b.module &&
    a.enteredViaSystemHub === b.enteredViaSystemHub
  )
}

export interface ShellNavState {
  readonly current: ShellRouteState
  readonly stack: readonly ShellRouteState[]
}

const MAX_NAV_STACK_DEPTH = 6

export function createInitialShellNavState(): ShellNavState {
  return {
    current: HOME_SHELL_ROUTE,
    stack: [],
  }
}

/**
 * Mở một nhánh cấp 1 từ Trang chủ hoặc từ Menu Avatar góc trên
 * (luôn đặt Trang chủ làm bậc cha trực tiếp để vuốt back 1 lần là về Home).
 */
export function navigateFromTopShortcut(target: ShellRouteState): ShellNavState {
  if (target.view === 'home') {
    return createInitialShellNavState()
  }
  return {
    current: target,
    stack: [HOME_SHELL_ROUTE],
  }
}

/**
 * Đi sâu thêm 1 bậc từ màn hiện tại (ví dụ: Hệ thống → Giao diện & Âm thanh,
 * hoặc Học tập → Công việc).
 */
export function pushShellRoute(
  nav: ShellNavState,
  next: ShellRouteState
): ShellNavState {
  if (next.view === 'home') {
    return createInitialShellNavState()
  }
  if (isSameShellRoute(nav.current, next)) {
    return nav
  }
  const nextStack = [...nav.stack, nav.current].slice(-MAX_NAV_STACK_DEPTH)
  return {
    current: next,
    stack: nextStack,
  }
}

/**
 * Lùi đúng 1 bậc ra bên ngoài. Nếu stack rỗng và không ở Home, lùi an toàn về Home.
 */
export function popOneShellLevel(nav: ShellNavState): ShellNavState {
  if (nav.current.view === 'home') {
    return createInitialShellNavState()
  }
  if (nav.stack.length === 0) {
    return createInitialShellNavState()
  }
  const parent = nav.stack[nav.stack.length - 1]
  const remaining = nav.stack.slice(0, -1)
  if (parent.view === 'home') {
    return createInitialShellNavState()
  }
  return {
    current: parent,
    stack: remaining,
  }
}

export function peekParentShellRoute(nav: ShellNavState): ShellRouteState | null {
  if (nav.current.view === 'home') return null
  return nav.stack.length > 0
    ? nav.stack[nav.stack.length - 1]
    : HOME_SHELL_ROUTE
}

// ============================================================================
// Edge Zone & Touch Physics
// ============================================================================

export const SAFARI_EDGE_GUARD_PX = 22
export const EDGE_SWIPE_MAX_X_PX = 76
export const AXIS_LOCK_DISTANCE_PX = 10
export const COMMIT_WIDTH_RATIO = 0.31
export const MIN_COMMIT_DISTANCE_PX = 96
export const MAX_COMMIT_DISTANCE_PX = 148
export const FLICK_MIN_DISTANCE_PX = 44
export const FLICK_VELOCITY_PX_PER_MS = 0.45

export type EdgeSwipeAxisLock = 'pending' | 'horizontal' | 'rejected'

export interface LeftEdgeZoneParams {
  readonly shellLeftOffset: number
  readonly isStandalonePwa: boolean
}

export interface LeftEdgeZone {
  readonly minRelativeX: number
  readonly maxRelativeX: number
}

export function isStandalonePwaDisplay(win?: Window | null): boolean {
  if (!win) return false
  if (
    win.location?.protocol === 'capacitor:' ||
    win.location?.protocol === 'ionic:' ||
    Boolean(
      (
        win as unknown as {
          Capacitor?: { isNativePlatform?: () => boolean }
        }
      ).Capacitor?.isNativePlatform?.()
    )
  ) {
    return true
  }
  const nav = win.navigator as (Navigator & { standalone?: boolean }) | undefined
  if (nav?.standalone === true) return true
  if (typeof win.matchMedia === 'function') {
    return (
      win.matchMedia('(display-mode: standalone)').matches ||
      win.matchMedia('(display-mode: fullscreen)').matches
    )
  }
  return false
}

export function resolveLeftEdgeSwipeZone(
  params: LeftEdgeZoneParams
): LeftEdgeZone {
  const fullEdgeSafe = params.isStandalonePwa || params.shellLeftOffset >= 16
  return {
    minRelativeX: fullEdgeSafe ? 0 : SAFARI_EDGE_GUARD_PX,
    maxRelativeX: EDGE_SWIPE_MAX_X_PX,
  }
}

export function isTouchInLeftEdgeZone(
  clientX: number,
  params: LeftEdgeZoneParams
): boolean {
  const relativeX = clientX - params.shellLeftOffset
  const zone = resolveLeftEdgeSwipeZone(params)
  return relativeX >= zone.minRelativeX && relativeX <= zone.maxRelativeX
}

export function getEdgeSwipeCommitThreshold(shellWidth: number): number {
  const safeWidth = Number.isFinite(shellWidth) && shellWidth > 0 ? shellWidth : 390
  const scaled = Math.round(safeWidth * COMMIT_WIDTH_RATIO)
  return Math.min(
    MAX_COMMIT_DISTANCE_PX,
    Math.max(MIN_COMMIT_DISTANCE_PX, scaled)
  )
}

export interface EdgeSwipeMoveEvaluation {
  readonly axisLock: EdgeSwipeAxisLock
  readonly translateX: number
  readonly thresholdProgress: number
  readonly screenProgress: number
  readonly willCommit: boolean
}

export function evaluateEdgeSwipeMove(params: {
  readonly startX: number
  readonly startY: number
  readonly currentX: number
  readonly currentY: number
  readonly shellWidth: number
  readonly currentLock: EdgeSwipeAxisLock
}): EdgeSwipeMoveEvaluation {
  const { startX, startY, currentX, currentY, shellWidth, currentLock } = params
  if (currentLock === 'rejected') {
    return {
      axisLock: 'rejected',
      translateX: 0,
      thresholdProgress: 0,
      screenProgress: 0,
      willCommit: false,
    }
  }

  const rawDx = currentX - startX
  const rawDy = currentY - startY
  const safeWidth = Number.isFinite(shellWidth) && shellWidth > 0 ? shellWidth : 390

  if (currentLock === 'pending') {
    const distance = Math.hypot(rawDx, rawDy)
    if (distance < AXIS_LOCK_DISTANCE_PX) {
      return {
        axisLock: 'pending',
        translateX: 0,
        thresholdProgress: 0,
        screenProgress: 0,
        willCommit: false,
      }
    }
    if (rawDx <= 0 || Math.abs(rawDy) > rawDx * 0.82) {
      return {
        axisLock: 'rejected',
        translateX: 0,
        thresholdProgress: 0,
        screenProgress: 0,
        willCommit: false,
      }
    }
  }

  const clampedDx = Math.max(0, rawDx)
  const knee = safeWidth * 0.75
  const dampedDx =
    clampedDx <= knee
      ? clampedDx
      : Math.min(safeWidth, knee + (clampedDx - knee) * 0.45)

  const thresholdPx = getEdgeSwipeCommitThreshold(safeWidth)
  const thresholdProgress = Math.min(1, dampedDx / thresholdPx)
  const screenProgress = Math.min(1, dampedDx / safeWidth)

  return {
    axisLock: 'horizontal',
    translateX: Math.round(dampedDx * 10) / 10,
    thresholdProgress,
    screenProgress,
    willCommit: dampedDx >= thresholdPx,
  }
}

export interface EdgeSwipeReleaseEvaluation {
  readonly committed: boolean
  readonly velocityPxPerMs: number
}

export function evaluateEdgeSwipeRelease(params: {
  readonly startX: number
  readonly endX: number
  readonly elapsedMs: number
  readonly shellWidth: number
  readonly axisLock: EdgeSwipeAxisLock
  readonly recentVelocityPxPerMs?: number
}): EdgeSwipeReleaseEvaluation {
  const {
    startX,
    endX,
    elapsedMs,
    shellWidth,
    axisLock,
    recentVelocityPxPerMs,
  } = params
  if (axisLock !== 'horizontal') {
    return { committed: false, velocityPxPerMs: 0 }
  }

  const dx = Math.max(0, endX - startX)
  const safeElapsed = Math.max(16, elapsedMs)
  const avgVelocity = dx / safeElapsed
  const effectiveVelocity =
    typeof recentVelocityPxPerMs === 'number' && Number.isFinite(recentVelocityPxPerMs)
      ? recentVelocityPxPerMs
      : avgVelocity

  // Nếu người dùng kéo ra rồi lại kéo ngược về bên trái khá nhanh -> hủy back
  if (effectiveVelocity < -0.22) {
    return { committed: false, velocityPxPerMs: effectiveVelocity }
  }

  const thresholdPx = getEdgeSwipeCommitThreshold(shellWidth)
  const committed =
    dx >= thresholdPx ||
    (dx >= FLICK_MIN_DISTANCE_PX && effectiveVelocity >= FLICK_VELOCITY_PX_PER_MS)

  return {
    committed,
    velocityPxPerMs: effectiveVelocity,
  }
}

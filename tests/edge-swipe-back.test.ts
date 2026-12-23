import { describe, expect, it } from 'vitest'
import {
  createInitialShellNavState,
  evaluateEdgeSwipeMove,
  evaluateEdgeSwipeRelease,
  getEdgeSwipeCommitThreshold,
  getShellRouteLabel,
  HOME_SHELL_ROUTE,
  isStandalonePwaDisplay,
  isTouchInLeftEdgeZone,
  navigateFromTopShortcut,
  peekParentShellRoute,
  popOneShellLevel,
  pushShellRoute,
  resolveLeftEdgeSwipeZone,
  SYSTEM_HUB_SHELL_ROUTE,
} from '../src/utils/edgeSwipeBack'

describe('iOS/Telegram Left-Edge Swipe-Back Engine & 1-Level Navigation Stack', () => {
  it('nhường dải 0–21px trên Safari thường nhưng mở sát mép 0–76px trên PWA standalone hoặc khung căn giữa', () => {
    // Mobile Safari full-bleed (shellLeftOffset = 0, isStandalonePwa = false)
    const safariZone = resolveLeftEdgeSwipeZone({
      shellLeftOffset: 0,
      isStandalonePwa: false,
    })
    expect(safariZone).toEqual({ minRelativeX: 22, maxRelativeX: 76 })
    expect(
      isTouchInLeftEdgeZone(12, { shellLeftOffset: 0, isStandalonePwa: false })
    ).toBe(false)
    expect(
      isTouchInLeftEdgeZone(22, { shellLeftOffset: 0, isStandalonePwa: false })
    ).toBe(true)
    expect(
      isTouchInLeftEdgeZone(76, { shellLeftOffset: 0, isStandalonePwa: false })
    ).toBe(true)
    expect(
      isTouchInLeftEdgeZone(80, { shellLeftOffset: 0, isStandalonePwa: false })
    ).toBe(false)

    // Installed PWA standalone on iPhone
    const pwaZone = resolveLeftEdgeSwipeZone({
      shellLeftOffset: 0,
      isStandalonePwa: true,
    })
    expect(pwaZone).toEqual({ minRelativeX: 0, maxRelativeX: 76 })
    expect(
      isTouchInLeftEdgeZone(4, { shellLeftOffset: 0, isStandalonePwa: true })
    ).toBe(true)

    // Centered desktop shell (e.g. left offset 425px)
    expect(
      isTouchInLeftEdgeZone(435, { shellLeftOffset: 425, isStandalonePwa: false })
    ).toBe(true)
    expect(
      isTouchInLeftEdgeZone(410, { shellLeftOffset: 425, isStandalonePwa: false })
    ).toBe(false)
  })

  it('phát hiện đúng chế độ standalone PWA qua navigator.standalone và matchMedia', () => {
    expect(isStandalonePwaDisplay(null)).toBe(false)
    const iosStandaloneWin = {
      navigator: { standalone: true },
    } as unknown as Window
    expect(isStandalonePwaDisplay(iosStandaloneWin)).toBe(true)

    const displayModeWin = {
      navigator: {},
      matchMedia: (q: string) => ({
        matches: q === '(display-mode: standalone)',
      }),
    } as unknown as Window
    expect(isStandalonePwaDisplay(displayModeWin)).toBe(true)
  })

  it('khóa trục ngang chính xác, từ chối cuộn dọc hoặc vuốt sang trái, và áp lực cản cao su mượt', () => {
    // Chưa đủ 10px -> pending
    const pending = evaluateEdgeSwipeMove({
      startX: 30,
      startY: 200,
      currentX: 36,
      currentY: 202,
      shellWidth: 390,
      currentLock: 'pending',
    })
    expect(pending.axisLock).toBe('pending')
    expect(pending.translateX).toBe(0)

    // Cuộn dọc -> rejected ngay lập tức để không cản scroll
    const vertical = evaluateEdgeSwipeMove({
      startX: 30,
      startY: 200,
      currentX: 36,
      currentY: 225,
      shellWidth: 390,
      currentLock: 'pending',
    })
    expect(vertical.axisLock).toBe('rejected')

    // Vuốt sang trái -> rejected
    const leftward = evaluateEdgeSwipeMove({
      startX: 30,
      startY: 200,
      currentX: 12,
      currentY: 201,
      shellWidth: 390,
      currentLock: 'pending',
    })
    expect(leftward.axisLock).toBe('rejected')

    // Kéo sang phải trên khung iPhone 390px -> threshold ~121px
    const threshold = getEdgeSwipeCommitThreshold(390)
    expect(threshold).toBe(121)

    const midDrag = evaluateEdgeSwipeMove({
      startX: 30,
      startY: 200,
      currentX: 90,
      currentY: 205,
      shellWidth: 390,
      currentLock: 'pending',
    })
    expect(midDrag.axisLock).toBe('horizontal')
    expect(midDrag.translateX).toBe(60)
    expect(midDrag.willCommit).toBe(false)
    expect(midDrag.thresholdProgress).toBeGreaterThan(0.45)

    const pastThreshold = evaluateEdgeSwipeMove({
      startX: 30,
      startY: 200,
      currentX: 160,
      currentY: 206,
      shellWidth: 390,
      currentLock: midDrag.axisLock,
    })
    expect(pastThreshold.willCommit).toBe(true)
    expect(pastThreshold.thresholdProgress).toBe(1)

    // Kéo quá 75% chiều rộng (292.5px) -> giảm tốc rubber-band không vượt quá 390px
    const overStretch = evaluateEdgeSwipeMove({
      startX: 10,
      startY: 200,
      currentX: 500,
      currentY: 200,
      shellWidth: 390,
      currentLock: 'horizontal',
    })
    expect(overStretch.translateX).toBeLessThanOrEqual(390)
    expect(overStretch.translateX).toBeGreaterThan(292.5)
  })

  it('xác nhận thả tay commit khi đủ quãng đường hoặc vẩy nhanh (flick), và hủy khi kéo ngược lại', () => {
    // Kéo chậm qua ngưỡng (>= 121px trên màn 390px) -> commit
    const distanceCommit = evaluateEdgeSwipeRelease({
      startX: 28,
      endX: 155,
      elapsedMs: 480,
      shellWidth: 390,
      axisLock: 'horizontal',
      recentVelocityPxPerMs: 0.12,
    })
    expect(distanceCommit.committed).toBe(true)

    // Vẩy nhanh (flick 64px trong 95ms -> ~0.67 px/ms) -> commit dù chưa tới 121px
    const flickCommit = evaluateEdgeSwipeRelease({
      startX: 28,
      endX: 92,
      elapsedMs: 95,
      shellWidth: 390,
      axisLock: 'horizontal',
    })
    expect(flickCommit.committed).toBe(true)

    // Kéo ngắn & chậm -> hủy, đàn hồi về chỗ cũ
    const shortRelease = evaluateEdgeSwipeRelease({
      startX: 28,
      endX: 85,
      elapsedMs: 360,
      shellWidth: 390,
      axisLock: 'horizontal',
      recentVelocityPxPerMs: 0.05,
    })
    expect(shortRelease.committed).toBe(false)

    // Kéo qua ngưỡng rồi kéo ngược nhanh về trái (velocity âm) -> hủy an toàn
    const reversedRelease = evaluateEdgeSwipeRelease({
      startX: 28,
      endX: 155,
      elapsedMs: 400,
      shellWidth: 390,
      axisLock: 'horizontal',
      recentVelocityPxPerMs: -0.35,
    })
    expect(reversedRelease.committed).toBe(false)
  })

  it('lùi đúng 1 bậc qua nhiều tầng: Home → Hệ thống → Giao diện & Âm thanh → Hệ thống → Home', () => {
    const s0 = createInitialShellNavState()
    expect(s0.current).toEqual(HOME_SHELL_ROUTE)
    expect(peekParentShellRoute(s0)).toBeNull()

    // Từ Avatar mở Hệ thống
    const s1 = navigateFromTopShortcut(SYSTEM_HUB_SHELL_ROUTE)
    expect(s1.current.view).toBe('system-hub')
    expect(getShellRouteLabel(peekParentShellRoute(s1)!)).toBe('Trang chủ')

    // Từ Hệ thống mở Giao diện & Âm thanh
    const s2 = pushShellRoute(s1, {
      view: 'module',
      module: 'appearance',
      enteredViaSystemHub: true,
    })
    expect(s2.current.module).toBe('appearance')
    expect(getShellRouteLabel(peekParentShellRoute(s2)!)).toBe('Hệ thống')

    // Vuốt back lần 1 -> lùi 1 bậc về Hệ thống (KHÔNG nhảy thẳng về Home)
    const back1 = popOneShellLevel(s2)
    expect(back1.current).toEqual(SYSTEM_HUB_SHELL_ROUTE)
    expect(getShellRouteLabel(peekParentShellRoute(back1)!)).toBe('Trang chủ')

    // Vuốt back lần 2 -> lùi 1 bậc về Trang chủ
    const back2 = popOneShellLevel(back1)
    expect(back2.current).toEqual(HOME_SHELL_ROUTE)
    expect(peekParentShellRoute(back2)).toBeNull()
  })

  it('hỗ trợ đi sâu giữa hai module (Học tập → Công việc) và lùi từng bậc về Học tập rồi về Home', () => {
    const studyState = navigateFromTopShortcut({
      view: 'module',
      module: 'study-notes',
      enteredViaSystemHub: false,
    })
    const tasksFromStudy = pushShellRoute(studyState, {
      view: 'module',
      module: 'tasks',
      enteredViaSystemHub: false,
    })
    expect(getShellRouteLabel(peekParentShellRoute(tasksFromStudy)!)).toBe(
      'Học tập'
    )

    const backToStudy = popOneShellLevel(tasksFromStudy)
    expect(backToStudy.current.module).toBe('study-notes')
    expect(getShellRouteLabel(peekParentShellRoute(backToStudy)!)).toBe(
      'Trang chủ'
    )

    const backToHome = popOneShellLevel(backToStudy)
    expect(backToHome.current).toEqual(HOME_SHELL_ROUTE)
  })
})

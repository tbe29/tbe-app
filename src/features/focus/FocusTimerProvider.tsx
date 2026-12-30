/**
 * tbe / MyLife – Personal OS | Persistent RAM Focus Timer Provider & Floating Mini-Pill
 *
 * - Sống trong `UnlockedAppShell`: giữ nguyên bộ đếm khi lướt qua lại giữa các màn hình,
 *   và tự giải phóng hoàn toàn khỏi RAM ngay khi người dùng khóa Vault.
 * - Khi thu nhỏ sẽ hiện mini-pill gọn gàng ngay phía trên nút AI góc dưới phải.
 * - Cửa sổ đầy đủ `FocusTimerModal` được tải lười (`React.lazy`) để giữ bundle chính nhẹ.
 */

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { playSoundEffect, primeSoundChannel } from '../../services/soundEngine'
import {
  createIdleFocusTimerState,
  formatFocusCountdown,
  getRemainingFocusMs,
  pauseFocusTimer,
  resetFocusTimer,
  shouldShowFocusMiniPill,
  startFocusTimer,
  tickFocusTimer,
  type FocusTimerState,
} from './focusTimerEngine'
import {
  FocusTimerContext,
  type FocusTimerContextValue,
  type OpenFocusSessionParams,
} from './focusTimerContext'

const LazyFocusTimerModal = lazy(() =>
  import('./FocusTimerModal').then((m) => ({ default: m.FocusTimerModal }))
)

export function FocusTimerProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<FocusTimerState>(() =>
    createIdleFocusTimerState()
  )
  const [nowMs, setNowMs] = useState<number>(() => Date.now())

  // Đồng bộ theo đồng hồ thực (wall-clock) khi đang chạy và khi quay lại từ khóa màn hình iPhone
  useEffect(() => {
    if (state.status !== 'running') return

    const syncTick = () => {
      const current = Date.now()
      setNowMs(current)
      setState((prev) => {
        const { nextState, justCompleted } = tickFocusTimer(prev, current)
        if (justCompleted) {
          playSoundEffect('questComplete')
          try {
            navigator.vibrate?.([80, 40, 120])
          } catch {
            // Ignore unsupported vibrate
          }
        }
        return nextState
      })
    }

    syncTick()
    const intervalId = window.setInterval(syncTick, 500)
    const onVisibilityOrFocus = () => {
      if (!document.hidden) {
        syncTick()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityOrFocus)
    window.addEventListener('focus', onVisibilityOrFocus)
    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', onVisibilityOrFocus)
      window.removeEventListener('focus', onVisibilityOrFocus)
    }
  }, [state.status])

  const openFocusForTarget = useCallback(
    ({ target, minutes, autoStart }: OpenFocusSessionParams) => {
      const current = Date.now()
      setNowMs(current)
      primeSoundChannel()
      setState((prev) => {
        // Nếu đang đếm đúng cùng mục tiêu này, chỉ cần bung cửa sổ lên lại (không mất giờ)
        if (
          prev.status !== 'idle' &&
          target.id &&
          prev.target.id === target.id &&
          prev.target.kind === target.kind
        ) {
          return { ...prev, overlayOpen: true }
        }
        const fresh = createIdleFocusTimerState({
          target,
          minutes,
          overlayOpen: true,
        })
        return autoStart ? startFocusTimer(fresh, current) : fresh
      })
    },
    []
  )

  const openFocusOverlay = useCallback(() => {
    setNowMs(Date.now())
    setState((prev) => ({ ...prev, overlayOpen: true }))
  }, [])

  const minimizeFocusOverlay = useCallback(() => {
    setState((prev) => ({ ...prev, overlayOpen: false }))
  }, [])

  const start = useCallback(() => {
    const current = Date.now()
    setNowMs(current)
    primeSoundChannel()
    setState((prev) => startFocusTimer(prev, current))
  }, [])

  const pause = useCallback(() => {
    const current = Date.now()
    setNowMs(current)
    setState((prev) => pauseFocusTimer(prev, current))
  }, [])

  const finishEarly = useCallback(() => {
    const current = Date.now()
    setNowMs(current)
    primeSoundChannel()
    playSoundEffect('questComplete')
    setState((prev) => ({
      ...prev,
      status: 'completed',
      remainingMs: 0,
      endAtMs: null,
      completedAtMs: current,
      overlayOpen: true,
    }))
  }, [])

  const reset = useCallback((minutes?: number) => {
    setNowMs(Date.now())
    setState((prev) => resetFocusTimer(prev, minutes))
  }, [])

  const stopAndClear = useCallback(() => {
    setNowMs(Date.now())
    setState(createIdleFocusTimerState())
  }, [])

  const markCompletionHandled = useCallback(() => {
    setState((prev) => ({ ...prev, completionHandled: true }))
  }, [])

  const value = useMemo<FocusTimerContextValue>(
    () => ({
      state,
      nowMs,
      openFocusForTarget,
      openFocusOverlay,
      minimizeFocusOverlay,
      start,
      pause,
      finishEarly,
      reset,
      stopAndClear,
      markCompletionHandled,
    }),
    [
      state,
      nowMs,
      openFocusForTarget,
      openFocusOverlay,
      minimizeFocusOverlay,
      start,
      pause,
      finishEarly,
      reset,
      stopAndClear,
      markCompletionHandled,
    ]
  )

  const showMiniPill = shouldShowFocusMiniPill(state)
  const remainingMs = getRemainingFocusMs(state, nowMs)
  const countdownText = formatFocusCountdown(remainingMs)

  return (
    <FocusTimerContext.Provider value={value}>
      {children}

      {showMiniPill && (
        <div
          className="focus-mini-pill-root"
          role="region"
          aria-label="Phiên tập trung đang chạy"
        >
          <div
            className={[
              'focus-mini-pill',
              'lucian-dynamic-island',
              state.status === 'running' ? 'focus-mini-pill-running' : '',
              state.status === 'completed' ? 'focus-mini-pill-completed' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <button
              type="button"
              className="focus-mini-pill-main"
              onClick={openFocusOverlay}
              aria-label={`Mở đồng hồ tập trung — ${state.target.title} còn ${countdownText}`}
            >
              {state.status === 'running' ? (
                <span className="lucian-island-eq" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              ) : (
                <span
                  className={
                    state.status === 'completed'
                      ? 'focus-mini-dot focus-mini-dot-done'
                      : 'focus-mini-dot'
                  }
                  aria-hidden="true"
                />
              )}
              <span className="focus-mini-clock">
                {state.status === 'completed' ? 'Xong!' : countdownText}
              </span>
              <span className="focus-mini-title">{state.target.title}</span>
            </button>
            {state.status !== 'completed' && (
              <button
                type="button"
                className="focus-mini-toggle-btn"
                onClick={() => (state.status === 'running' ? pause() : start())}
                aria-label={
                  state.status === 'running'
                    ? 'Tạm dừng phiên tập trung'
                    : 'Tiếp tục phiên tập trung'
                }
              >
                {state.status === 'running' ? '❚❚' : '▶'}
              </button>
            )}
          </div>
        </div>
      )}

      {state.overlayOpen && (
        <Suspense fallback={null}>
          <LazyFocusTimerModal
            key={`${state.target.kind}_${state.target.id ?? 'free'}`}
          />
        </Suspense>
      )}
    </FocusTimerContext.Provider>
  )
}

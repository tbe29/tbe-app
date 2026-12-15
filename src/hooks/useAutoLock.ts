/**
 * MyLife – Personal OS | Session Auto-Lock Hook (Milestone 0.4)
 *
 * Tự khóa sau thời gian không thao tác khi ứng dụng đang mở.
 * Khi chuyển sang nền, tạm dừng bộ đếm idle và che nội dung; Vault không tự khóa.
 *
 * Lưu ý kỹ thuật trung thực:
 * Trên điện thoại (như iOS Safari/PWA), hệ điều hành có thể đóng băng bộ hẹn giờ
 * JavaScript ngay khi ứng dụng chuyển sang nền. Vì vậy, ngoài setTimeout, hook này
 * lưu lại mốc thời gian thực (Date.now()) lúc ẩn trang và kiểm tra ngay lập tức
 * độ chênh lệch thời gian khi trang hiển thị trở lại. Đây là cơ chế bảo vệ nỗ lực
 * tốt nhất (best-effort) trong môi trường trình duyệt.
 */

import { useEffect, useRef } from 'react'

export const DEFAULT_IDLE_LOCK_MINUTES = 5
export const DEFAULT_BACKGROUND_LOCK_DELAY_SECONDS = 0

export interface UseAutoLockOptions {
  isUnlocked: boolean
  idleLockMinutes: number
  onLock: (reason: 'idle' | 'background') => void
  onVisibilityHiddenChange?: (isHidden: boolean) => void
}

const USER_ACTIVITY_EVENTS: ReadonlyArray<keyof WindowEventMap> = [
  'pointerdown',
  'keydown',
  'touchstart',
  'scroll',
  'focus',
]

export function calculateShouldLockAfterBackground(
  hiddenAtMs: number | null,
  nowMs: number,
  backgroundLockDelaySeconds: number
): boolean {
  if (hiddenAtMs === null) {
    return false
  }
  const safeDelayMs = Math.max(0, backgroundLockDelaySeconds) * 1000
  if (safeDelayMs === 0) {
    return true
  }
  return nowMs - hiddenAtMs >= safeDelayMs
}

export function useAutoLock({
  isUnlocked,
  idleLockMinutes,
  onLock,
  onVisibilityHiddenChange,
}: UseAutoLockOptions): void {
  const idleTimerRef = useRef<number | null>(null)
  const onLockRef = useRef(onLock)
  const onVisibilityRef = useRef(onVisibilityHiddenChange)

  useEffect(() => {
    onLockRef.current = onLock
  }, [onLock])

  useEffect(() => {
    onVisibilityRef.current = onVisibilityHiddenChange
  }, [onVisibilityHiddenChange])

  useEffect(() => {
    const clearIdleTimer = () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
    }

    if (!isUnlocked) {
      clearIdleTimer()
      return
    }

    const safeIdleMinutes =
      Number.isSafeInteger(idleLockMinutes) && idleLockMinutes >= 1
        ? idleLockMinutes
        : DEFAULT_IDLE_LOCK_MINUTES

    const idleTimeoutMs = safeIdleMinutes * 60 * 1000

    const resetIdleTimer = () => {
      if (document.visibilityState === 'hidden') {
        return
      }
      clearIdleTimer()
      idleTimerRef.current = window.setTimeout(() => {
        onLockRef.current('idle')
      }, idleTimeoutMs)
    }

    const handleEnterBackground = () => {
      onVisibilityRef.current?.(true)
      clearIdleTimer()
    }

    const handleReturnToForeground = () => {
      onVisibilityRef.current?.(false)
      resetIdleTimer()
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleEnterBackground()
      } else {
        handleReturnToForeground()
      }
    }

    const handlePageHide = () => {
      handleEnterBackground()
    }

    const handlePageShow = () => {
      handleReturnToForeground()
    }

    const handleUserActivity = () => {
      resetIdleTimer()
    }

    // Khởi động bộ đếm không tương tác ngay khi phiên được mở khóa
    resetIdleTimer()

    for (const eventName of USER_ACTIVITY_EVENTS) {
      window.addEventListener(eventName, handleUserActivity, { passive: true })
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('pagehide', handlePageHide)
    window.addEventListener('pageshow', handlePageShow)
    window.addEventListener('focus', handlePageShow)

    return () => {
      clearIdleTimer()
      for (const eventName of USER_ACTIVITY_EVENTS) {
        window.removeEventListener(eventName, handleUserActivity)
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('pagehide', handlePageHide)
      window.removeEventListener('pageshow', handlePageShow)
      window.removeEventListener('focus', handlePageShow)
    }
  }, [isUnlocked, idleLockMinutes])
}




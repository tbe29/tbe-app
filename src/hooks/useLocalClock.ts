import { useCallback, useEffect, useState } from 'react'
import { getLocalDateKey } from '../utils/dateKey'

export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    50
  )
  return Math.max(50, nextMidnight.getTime() - now.getTime())
}

/**
 * Keeps local calendar date/time synchronized across minute ticks, exact midnight
 * rollover, and browser focus/visibility resume using a single shared effect.
 */
export function useLocalClock(): {
  now: Date
  todayKey: string
  todayWeekday: number
  syncNow: () => Date
} {
  const [now, setNow] = useState(() => new Date())
  const todayKey = getLocalDateKey(now)
  const todayWeekday = now.getDay()

  const syncNow = useCallback(() => {
    const current = new Date()
    setNow((prev) =>
      prev.getHours() === current.getHours() &&
      prev.getMinutes() === current.getMinutes() &&
      getLocalDateKey(prev) === getLocalDateKey(current)
        ? prev
        : current
    )
    return current
  }, [])

  useEffect(() => {
    const handleVisibility = () => {
      if (!document.hidden) {
        syncNow()
      }
    }

    const minuteInterval = window.setInterval(syncNow, 60_000)
    let midnightTimer = window.setTimeout(function onMidnight() {
      syncNow()
      midnightTimer = window.setTimeout(
        onMidnight,
        msUntilNextLocalMidnight(new Date())
      )
    }, msUntilNextLocalMidnight(new Date()))

    window.addEventListener('focus', syncNow)
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      window.clearInterval(minuteInterval)
      window.clearTimeout(midnightTimer)
      window.removeEventListener('focus', syncNow)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [syncNow])

  return { now, todayKey, todayWeekday, syncNow }
}

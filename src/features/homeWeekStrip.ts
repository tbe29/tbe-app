/**
 * tbe / MyLife – Personal OS | Home 7-Day Week Strip & Floating Hero Projection
 *
 * Tính toán thuần (pure & timezone-safe) cho dải lịch 7 ngày (T2–CN) trên Trang chủ:
 * - Luôn lấy đúng tuần hiện tại theo múi giờ cục bộ (Thứ Hai → Chủ Nhật).
 * - Đánh dấu ngày có sự kiện Google Calendar (chấm cyan) hoặc Công việc đến hạn (chấm vàng).
 * - Không thực hiện bất kỳ thao tác ghi DB hay gọi mạng nào.
 */

import type { TaskItem } from '../types/models'
import { getLocalDateKey } from '../utils/dateKey'
import type { GoogleCalendarEvent } from './GoogleCalendarSection'

const SHORT_WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'] as const
const FULL_WEEKDAYS = [
  'Thứ Hai',
  'Thứ Ba',
  'Thứ Tư',
  'Thứ Năm',
  'Thứ Sáu',
  'Thứ Bảy',
  'Chủ Nhật',
] as const

export interface HomeWeekDayItem {
  readonly dateKey: string
  readonly shortWeekday: string
  readonly fullLabel: string
  readonly dayNumber: number
  readonly isToday: boolean
  readonly isPast: boolean
  readonly events: readonly GoogleCalendarEvent[]
  readonly tasks: readonly TaskItem[]
  readonly hasEvents: boolean
  readonly hasTasks: boolean
}

export function resolveCalendarEventDateKey(event: GoogleCalendarEvent): string {
  if (event.start.date) return event.start.date
  if (event.start.dateTime) {
    const parsed = new Date(event.start.dateTime)
    if (!Number.isNaN(parsed.getTime())) {
      return getLocalDateKey(parsed)
    }
  }
  return ''
}

export function formatCalendarEventTime(event: GoogleCalendarEvent): string {
  if (event.start.date) return 'Cả ngày'
  if (event.start.dateTime) {
    const parsed = new Date(event.start.dateTime)
    if (!Number.isNaN(parsed.getTime())) {
      return new Intl.DateTimeFormat('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
      }).format(parsed)
    }
  }
  return 'Chưa có giờ'
}

export function formatHomeHeroSubtitle(now: Date): string {
  const jsDay = now.getDay() // 0=CN, 1=T2..6=T7
  const monIdx = jsDay === 0 ? 6 : jsDay - 1
  const weekday = FULL_WEEKDAYS[monIdx]
  const month = now.getMonth() + 1
  const year = now.getFullYear()
  return `${weekday} · Tháng ${month}, ${year}`
}

export function buildHomeWeekStrip(params: {
  now: Date
  calendarEvents: readonly GoogleCalendarEvent[]
  calendarConnected: boolean
  openTasks: readonly TaskItem[]
}): readonly HomeWeekDayItem[] {
  const { now, calendarEvents, calendarConnected, openTasks } = params
  const todayKey = getLocalDateKey(now)
  const jsDay = now.getDay()
  const offsetToMonday = jsDay === 0 ? -6 : 1 - jsDay

  const eventsByDate = new Map<string, GoogleCalendarEvent[]>()
  if (calendarConnected) {
    for (const event of calendarEvents) {
      const key = resolveCalendarEventDateKey(event)
      if (!key) continue
      const bucket = eventsByDate.get(key)
      if (bucket) bucket.push(event)
      else eventsByDate.set(key, [event])
    }
    for (const list of eventsByDate.values()) {
      list.sort((a, b) => {
        const aStart = a.start.dateTime ?? `${a.start.date ?? ''}T00:00:00`
        const bStart = b.start.dateTime ?? `${b.start.date ?? ''}T00:00:00`
        return aStart.localeCompare(bStart)
      })
    }
  }

  const tasksByDate = new Map<string, TaskItem[]>()
  for (const task of openTasks) {
    if (task.completed || !task.dueDate) continue
    const bucket = tasksByDate.get(task.dueDate)
    if (bucket) bucket.push(task)
    else tasksByDate.set(task.dueDate, [task])
  }

  const days: HomeWeekDayItem[] = []
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + offsetToMonday + i
    )
    const dateKey = getLocalDateKey(d)
    const dayNumber = d.getDate()
    const monthNumber = d.getMonth() + 1
    const dayEvents = eventsByDate.get(dateKey) ?? []
    const dayTasks = tasksByDate.get(dateKey) ?? []
    days.push({
      dateKey,
      shortWeekday: SHORT_WEEKDAYS[i],
      fullLabel: `${FULL_WEEKDAYS[i]}, ${String(dayNumber).padStart(2, '0')}/${String(monthNumber).padStart(2, '0')}`,
      dayNumber,
      isToday: dateKey === todayKey,
      isPast: dateKey < todayKey,
      events: dayEvents,
      tasks: dayTasks,
      hasEvents: dayEvents.length > 0,
      hasTasks: dayTasks.length > 0,
    })
  }

  return days
}

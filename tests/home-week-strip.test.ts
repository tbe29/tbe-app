import { describe, expect, it } from 'vitest'
import {
  buildHomeWeekStrip,
  formatCalendarEventTime,
  formatHomeHeroSubtitle,
  resolveCalendarEventDateKey,
} from '../src/features/homeWeekStrip'
import type { GoogleCalendarEvent } from '../src/features/GoogleCalendarSection'
import type { TaskItem } from '../src/types/models'

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: overrides.id ?? 'task-1',
    title: overrides.title ?? 'Ôn tập React',
    completed: overrides.completed ?? false,
    priority: overrides.priority ?? 'medium',
    dueDate: overrides.dueDate,
    tags: overrides.tags ?? [],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  }
}

function makeEvent(
  id: string,
  summary: string,
  start: { date?: string; dateTime?: string }
): GoogleCalendarEvent {
  return {
    id,
    summary,
    start,
    end: start,
  }
}

describe('Home 7-Day Week Strip & Floating Hero Projection', () => {
  it('luôn trả về đúng 7 ngày T2–CN cho ngày giữa tuần và đánh dấu isToday / isPast', () => {
    // Thứ Sáu, 18/12/2026 (local time)
    const friday = new Date(2026, 11, 18, 10, 30, 0)
    const days = buildHomeWeekStrip({
      now: friday,
      calendarEvents: [],
      calendarConnected: false,
      openTasks: [],
    })

    expect(days).toHaveLength(7)
    expect(days.map((d) => d.shortWeekday)).toEqual([
      'T2',
      'T3',
      'T4',
      'T5',
      'T6',
      'T7',
      'CN',
    ])
    expect(days.map((d) => d.dateKey)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ])
    expect(days.map((d) => d.isToday)).toEqual([
      false,
      false,
      false,
      false,
      true,
      false,
      false,
    ])
    expect(days.map((d) => d.isPast)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ])
    expect(days[4].fullLabel).toBe('Thứ Sáu, 18/12')
  })

  it('xử lý đúng Chủ Nhật (getDay() === 0) bằng cách lùi 6 ngày về Thứ Hai cùng tuần', () => {
    // Chủ Nhật, 20/12/2026
    const sunday = new Date(2026, 11, 20, 21, 0, 0)
    const days = buildHomeWeekStrip({
      now: sunday,
      calendarEvents: [],
      calendarConnected: false,
      openTasks: [],
    })

    expect(days[0].dateKey).toBe('2026-12-14')
    expect(days[0].shortWeekday).toBe('T2')
    expect(days[6].dateKey).toBe('2026-12-20')
    expect(days[6].shortWeekday).toBe('CN')
    expect(days[6].isToday).toBe(true)
    expect(days.slice(0, 6).every((d) => d.isPast)).toBe(true)
  })

  it('xử lý tuần giao giữa hai năm / hai tháng (30/12/2026 → 03/01/2027)', () => {
    // Thứ Tư, 30/12/2026 -> tuần từ T2 28/12/2026 đến CN 03/01/2027
    const dec30 = new Date(2026, 11, 30, 8, 0, 0)
    const days = buildHomeWeekStrip({
      now: dec30,
      calendarEvents: [],
      calendarConnected: false,
      openTasks: [],
    })

    expect(days.map((d) => d.dateKey)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ])
    expect(days[4].dayNumber).toBe(1)
    expect(days[4].fullLabel).toBe('Thứ Sáu, 01/01')
  })

  it('gắn chấm sự kiện và công việc đúng ngày, bỏ qua task hoàn thành hoặc không có hạn, và ẩn sự kiện khi chưa kết nối Calendar', () => {
    const thursday = new Date(2026, 11, 17, 9, 0, 0)
    const events: GoogleCalendarEvent[] = [
      makeEvent('ev-late', 'Họp nhóm', { dateTime: '2026-12-17T15:30:00' }),
      makeEvent('ev-early', 'Học sáng', { dateTime: '2026-12-17T08:00:00' }),
      makeEvent('ev-allday', 'Ngày nghỉ lễ', { date: '2026-12-19' }),
    ]
    const tasks: TaskItem[] = [
      makeTask({ id: 't-open', title: 'Chơi 2 trận TFT', dueDate: '2026-12-17' }),
      makeTask({
        id: 't-done',
        title: 'Đã xong',
        completed: true,
        dueDate: '2026-12-18',
      }),
      makeTask({ id: 't-nodate', title: 'Không hạn', dueDate: undefined }),
      makeTask({ id: 't-sun', title: 'Tổng kết tuần', dueDate: '2026-12-20' }),
    ]

    const connectedDays = buildHomeWeekStrip({
      now: thursday,
      calendarEvents: events,
      calendarConnected: true,
      openTasks: tasks,
    })

    const thu = connectedDays[3] // 2026-12-17
    expect(thu.hasEvents).toBe(true)
    expect(thu.events.map((e) => e.id)).toEqual(['ev-early', 'ev-late'])
    expect(thu.hasTasks).toBe(true)
    expect(thu.tasks.map((t) => t.id)).toEqual(['t-open'])

    const fri = connectedDays[4] // 2026-12-18 (task completed -> ignored)
    expect(fri.hasTasks).toBe(false)
    expect(fri.hasEvents).toBe(false)

    const sat = connectedDays[5] // 2026-12-19
    expect(sat.hasEvents).toBe(true)
    expect(sat.hasTasks).toBe(false)

    const sun = connectedDays[6] // 2026-12-20
    expect(sun.hasTasks).toBe(true)
    expect(sun.hasEvents).toBe(false)

    // Khi calendarConnected = false -> không hiện chấm sự kiện nào
    const disconnectedDays = buildHomeWeekStrip({
      now: thursday,
      calendarEvents: events,
      calendarConnected: false,
      openTasks: tasks,
    })
    expect(disconnectedDays.every((d) => !d.hasEvents)).toBe(true)
    expect(disconnectedDays[3].hasTasks).toBe(true)
  })

  it('định dạng phụ đề Floating Hero và giờ sự kiện gọn gàng bằng tiếng Việt', () => {
    expect(formatHomeHeroSubtitle(new Date(2026, 11, 24, 9, 0, 0))).toBe(
      'Thứ Năm · Tháng 12, 2026'
    )
    expect(formatHomeHeroSubtitle(new Date(2026, 11, 20, 9, 0, 0))).toBe(
      'Chủ Nhật · Tháng 12, 2026'
    )

    expect(
      formatCalendarEventTime(makeEvent('e1', 'All day', { date: '2026-12-24' }))
    ).toBe('Cả ngày')
    expect(
      formatCalendarEventTime(
        makeEvent('e2', 'Timed', { dateTime: '2026-12-24T14:05:00' })
      )
    ).toMatch(/14:05/)
    expect(
      resolveCalendarEventDateKey(
        makeEvent('e3', 'Invalid', { dateTime: 'not-a-date' })
      )
    ).toBe('')
  })
})

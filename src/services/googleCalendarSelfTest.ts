import {
  GoogleCalendarError,
  fetchCalendarEvents,
  reconnectAndSyncCalendars,
  retainSessionAfterCalendarError,
  type CalendarFetcher,
  type GoogleCalendarEvent,
  type GoogleCalendarSessionSnapshot,
} from './googleCalendarService'
import type { SelfTestItemResult, SelfTestSuiteReport } from './encryption/cryptoSelfTest'

const SAMPLE_EVENT: GoogleCalendarEvent = {
  id: 'mock-event-1',
  summary: 'Sự kiện kiểm thử',
  start: { dateTime: '2026-12-10T09:00:00Z' },
  end: { dateTime: '2026-12-10T10:00:00Z' },
}

function makeResponse(status: number, items: unknown[] = []): Response {
  return new Response(JSON.stringify({ items }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export async function runGoogleCalendarSelfTest(): Promise<SelfTestSuiteReport> {
  const started = performance.now()
  const results: SelfTestItemResult[] = []
  const run = async (name: string, action: () => Promise<void>) => {
    try {
      await action()
      results.push({ id: results.length + 1, name, passed: true, detail: 'Đạt' })
    } catch (error) {
      results.push({
        id: results.length + 1,
        name,
        passed: false,
        detail: error instanceof Error ? error.message : 'Lỗi không xác định',
      })
    }
  }
  const startingSession = (): GoogleCalendarSessionSnapshot => ({
    status: 'connected',
    events: [SAMPLE_EVENT],
    selectedCalendarIds: ['primary', 'work@example.test'],
  })

  await run('401 sau đồng bộ giữ sự kiện cũ và calendar IDs', async () => {
    const session = startingSession()
    const oldEvents = session.events
    const oldIds = session.selectedCalendarIds
    try {
      await fetchCalendarEvents('expired-token', 'primary', async () => makeResponse(401))
      throw new Error('401 không được nhận diện.')
    } catch (error) {
      assert(error instanceof GoogleCalendarError && error.kind === 'unauthorized', 'Phân loại 401 sai.')
      const retained = retainSessionAfterCalendarError(session, error)
      assert(retained.status === 'needs_reauthorization', 'Trạng thái 401 chưa chuyển sang cần cấp quyền lại.')
      assert(retained.events === oldEvents && retained.events.length === 1, 'Sự kiện cũ đã bị xóa hoặc thay thế.')
      assert(retained.selectedCalendarIds === oldIds, 'Calendar IDs đã bị thay đổi.')
    }
  })

  await run('403 được phân biệt và giữ cache sự kiện', async () => {
    const session = startingSession()
    try {
      await fetchCalendarEvents('mock-token', 'primary', async () => makeResponse(403))
      throw new Error('403 không được nhận diện.')
    } catch (error) {
      assert(error instanceof GoogleCalendarError && error.kind === 'forbidden', 'Phân loại 403 sai.')
      const retained = retainSessionAfterCalendarError(session, error)
      assert(retained.status === 'permission_error', 'Trạng thái quyền chưa đúng.')
      assert(retained.events === session.events && retained.selectedCalendarIds === session.selectedCalendarIds, 'Cache hoặc selection bị thay đổi.')
    }
  })

  await run('Lỗi mạng được phân biệt và giữ cache sự kiện', async () => {
    const session = startingSession()
    const offlineFetcher: CalendarFetcher = async () => { throw new TypeError('offline mock') }
    try {
      await fetchCalendarEvents('mock-token', 'primary', offlineFetcher)
      throw new Error('Lỗi mạng không được nhận diện.')
    } catch (error) {
      assert(error instanceof GoogleCalendarError && error.kind === 'network', 'Phân loại lỗi mạng sai.')
      const retained = retainSessionAfterCalendarError(session, error)
      assert(retained.status === 'network_error', 'Trạng thái mạng chưa đúng.')
      assert(retained.events === session.events && retained.selectedCalendarIds === session.selectedCalendarIds, 'Cache hoặc selection bị thay đổi.')
    }
  })

  await run('Kết nối lại đồng bộ đúng selection một lần, không nhân bản IDs', async () => {
    const calendarIds = ['primary', 'work@example.test']
    const calls: string[] = []
    let tokenRequests = 0
    const mockFetcher: CalendarFetcher = async (input) => {
      const url = new URL(String(input))
      const calendarId = decodeURIComponent(url.pathname.split('/calendars/')[1]?.split('/events')[0] ?? '')
      calls.push(calendarId)
      return makeResponse(200, [{ ...SAMPLE_EVENT, id: `${calendarId}-event` }])
    }
    const result = await reconnectAndSyncCalendars({
      calendarIds,
      requestToken: async () => { tokenRequests += 1; return 'new-mock-token' },
      fetcher: mockFetcher,
    })
    assert(result.token === 'new-mock-token' && result.events.length === 2, 'Kết nối lại không tải đủ lịch.')
    assert(tokenRequests === 1, 'Đã phát sinh nhiều lần xin token.')
    assert(calls.length === 2 && calendarIds.every((id) => calls.includes(id)), 'IDs không được giữ nguyên khi đồng bộ.')
    assert(new Set(calendarIds).size === calendarIds.length, 'Selection chứa ID trùng.')
  })

  await run('ID lịch không còn tồn tại được báo riêng, không lặp OAuth', async () => {
    const calendarIds = ['primary', 'removed@example.test']
    const session: GoogleCalendarSessionSnapshot = {
      ...startingSession(),
      selectedCalendarIds: calendarIds,
    }
    const oldEvents = session.events
    let tokenRequests = 0
    let fetchCalls = 0
    const mockFetcher: CalendarFetcher = async (input) => {
      fetchCalls += 1
      const url = String(input)
      return makeResponse(url.includes('removed%40example.test') ? 404 : 200, [SAMPLE_EVENT])
    }
    try {
      await reconnectAndSyncCalendars({
        calendarIds,
        requestToken: async () => { tokenRequests += 1; return 'new-mock-token' },
        fetcher: mockFetcher,
      })
      throw new Error('Calendar ID đã mất không được phát hiện.')
    } catch (error) {
      assert(error instanceof GoogleCalendarError && error.kind === 'calendar_missing', 'Không nhận diện lịch đã mất.')
      const retained = retainSessionAfterCalendarError(session, error)
      assert(retained.status === 'calendar_unavailable', 'Không chuyển sang trạng thái lịch cần chọn lại.')
      assert(retained.selectedCalendarIds === calendarIds && retained.selectedCalendarIds[1] === 'removed@example.test', 'Selection bị tự xóa.')
      assert(retained.events === oldEvents, 'Cache sự kiện bị xóa khi một lịch không còn tồn tại.')
      assert(tokenRequests === 1 && fetchCalls === 2, 'Có vòng lặp xin quyền hoặc gọi lại API.')
    }
  })

  const passedCount = results.filter((item) => item.passed).length
  return {
    allPassed: passedCount === results.length,
    passedCount,
    totalCount: results.length,
    durationMs: Math.round(performance.now() - started),
    results,
  }
}

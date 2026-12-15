export interface GoogleCalendarEvent {
  id: string
  summary?: string
  description?: string
  location?: string
  start: { dateTime?: string; date?: string }
  end: { dateTime?: string; date?: string }
}

export type GoogleCalendarFailure =
  | 'unauthorized'
  | 'forbidden'
  | 'network'
  | 'calendar_missing'
  | 'other'

export type GoogleCalendarSessionStatus =
  | 'not_connected'
  | 'connected'
  | 'needs_reauthorization'
  | 'permission_error'
  | 'network_error'
  | 'calendar_unavailable'
  | 'disconnected'

export function statusForCalendarError(
  error: GoogleCalendarError,
  current: GoogleCalendarSessionStatus
): GoogleCalendarSessionStatus {
  return error.kind === 'unauthorized'
    ? 'needs_reauthorization'
    : error.kind === 'forbidden'
      ? 'permission_error'
      : error.kind === 'network'
        ? 'network_error'
        : error.kind === 'calendar_missing'
          ? 'calendar_unavailable'
          : current
}

export interface GoogleCalendarSessionSnapshot {
  status: GoogleCalendarSessionStatus
  events: GoogleCalendarEvent[]
  selectedCalendarIds: string[]
}

export class GoogleCalendarError extends Error {
  readonly kind: GoogleCalendarFailure
  readonly status?: number

  constructor(kind: GoogleCalendarFailure, status?: number) {
    super(
      kind === 'unauthorized'
        ? 'Phiên Google đã hết hạn hoặc không hợp lệ. Hãy cấp quyền lại để cập nhật lịch.'
        : kind === 'forbidden'
          ? 'Google chưa cấp đủ quyền xem lịch này. Hãy kiểm tra quyền Google.'
          : kind === 'network'
            ? 'Không thể kết nối tạm thời đến Google Calendar. Hãy thử lại khi có mạng.'
            : kind === 'calendar_missing'
              ? 'Google không còn cung cấp một lịch đã chọn. Hãy chọn lại lịch đó.'
              : 'Không tải được lịch Google. Hãy thử cập nhật lại.'
    )
    this.name = 'GoogleCalendarError'
    this.kind = kind
    this.status = status
  }
}

export function retainSessionAfterCalendarError(
  session: GoogleCalendarSessionSnapshot,
  error: GoogleCalendarError
): GoogleCalendarSessionSnapshot {
  return { ...session, status: statusForCalendarError(error, session.status) }
}

export type CalendarFetcher = typeof fetch

export async function fetchCalendarEvents(
  token: string,
  calendarId: string,
  fetcher: CalendarFetcher = fetch
): Promise<GoogleCalendarEvent[]> {
  const now = new Date()
  const limit = new Date(now)
  limit.setDate(limit.getDate() + 14)
  const params = new URLSearchParams({
    timeMin: now.toISOString(),
    timeMax: limit.toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '50',
  })

  let response: Response
  try {
    response = await fetcher(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )
  } catch {
    throw new GoogleCalendarError('network')
  }

  if (response.status === 401) throw new GoogleCalendarError('unauthorized', 401)
  if (response.status === 403) throw new GoogleCalendarError('forbidden', 403)
  if (response.status === 404) throw new GoogleCalendarError('calendar_missing', 404)
  if (!response.ok) throw new GoogleCalendarError('other', response.status)

  let payload: { items?: unknown }
  try {
    payload = (await response.json()) as { items?: unknown }
  } catch {
    throw new GoogleCalendarError('network')
  }
  if (!Array.isArray(payload.items)) return []
  return payload.items.filter((item): item is GoogleCalendarEvent => {
    if (typeof item !== 'object' || item === null) return false
    const event = item as Partial<GoogleCalendarEvent>
    return (
      typeof event.id === 'string' &&
      typeof event.start === 'object' &&
      event.start !== null &&
      typeof event.end === 'object' &&
      event.end !== null &&
      (typeof event.start.dateTime === 'string' ||
        typeof event.start.date === 'string')
    )
  })
}

export async function reconnectAndSyncCalendars({
  calendarIds,
  requestToken,
  fetcher = fetch,
}: {
  calendarIds: readonly string[]
  requestToken: () => Promise<string>
  fetcher?: CalendarFetcher
}): Promise<{ token: string; events: GoogleCalendarEvent[] }> {
  const token = await requestToken()
  const eventGroups = await Promise.all(
    calendarIds.map((calendarId) => fetchCalendarEvents(token, calendarId, fetcher))
  )
  return { token, events: eventGroups.flat() }
}

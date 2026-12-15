/**
 * MyLife — Phase AI-6.5: Calendar-Aware Intelligence (Zero OAuth Changes)
 *
 * Safely wraps the existing in-memory Google Calendar session & event snapshot:
 * - Produces 5 honest lifecycle states (`connected_synced`, `connected_stale`, `token_expired`, `disconnected`, `unknown`).
 * - Projects privacy-minimized busy intervals only (never raw titles/descriptions unless explicitly permitted).
 * - NEVER fabricates free time from missing events ("0 events" != free time).
 */

import type { CalendarAvailabilityClassification, PlannerCalendarContext } from '../../domain/quest'
import type {
  GoogleCalendarEvent,
  GoogleCalendarSessionStatus,
} from '../googleCalendarService'

export const CALENDAR_STALE_THRESHOLD_MS = 6 * 60 * 60 * 1000

export type CalendarIntelligenceState =
  | 'connected_synced'
  | 'connected_stale'
  | 'token_expired'
  | 'disconnected'
  | 'unknown'

export interface DerivedBusyInterval {
  dateKey: string
  startIso: string
  endIso: string
  durationMinutes: number
  isAllDay: boolean
  optionalTitle?: string
}

export interface DerivedCalendarProjection {
  state: CalendarIntelligenceState
  rawSessionStatus: GoogleCalendarSessionStatus | 'unknown'
  calendarPermissionGranted: boolean
  timezone: string
  lastSyncedAt: string | null
  dateRangeStart: string
  dateRangeEnd: string
  busyIntervals: DerivedBusyInterval[]
  observedScheduledMinutesToday: number | null
  availabilityConfidence: 'high' | 'low' | 'none'
  freeTimeFabricated: false
  uncertaintyReason: string
}

function getDateKeyFromEvent(event: GoogleCalendarEvent): string {
  const raw = event.start.dateTime ?? event.start.date ?? ''
  return raw.slice(0, 10)
}

function computeIntervalMinutes(event: GoogleCalendarEvent): {
  durationMinutes: number
  isAllDay: boolean
} {
  if (event.start.date && !event.start.dateTime) {
    return { durationMinutes: 0, isAllDay: true }
  }
  if (event.start.dateTime && event.end.dateTime) {
    const startMs = Date.parse(event.start.dateTime)
    const endMs = Date.parse(event.end.dateTime)
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
      return {
        durationMinutes: Math.min(1440, Math.round((endMs - startMs) / 60_000)),
        isAllDay: false,
      }
    }
  }
  return { durationMinutes: 0, isAllDay: false }
}

export function classifyCalendarIntelligenceState(params: {
  sessionStatus?: GoogleCalendarSessionStatus | null
  lastSyncedAt?: string | null
  nowIso?: string
}): CalendarIntelligenceState {
  const status = params.sessionStatus
  if (!status) return 'unknown'
  if (status === 'not_connected' || status === 'disconnected') return 'disconnected'
  if (status === 'needs_reauthorization' || status === 'permission_error') return 'token_expired'
  if (status === 'network_error' || status === 'calendar_unavailable') return 'connected_stale'

  // status === 'connected'
  if (!params.lastSyncedAt) return 'connected_stale'
  const syncedMs = Date.parse(params.lastSyncedAt)
  const nowMs = Date.parse(params.nowIso ?? new Date().toISOString())
  if (Number.isNaN(syncedMs) || Number.isNaN(nowMs) || nowMs - syncedMs > CALENDAR_STALE_THRESHOLD_MS) {
    return 'connected_stale'
  }
  return 'connected_synced'
}

export function buildDerivedCalendarProjection(params: {
  sessionStatus?: GoogleCalendarSessionStatus | null
  events?: ReadonlyArray<GoogleCalendarEvent>
  lastSyncedAt?: string | null
  calendarPermissionGranted: boolean
  includeTitlesOptIn?: boolean
  timezone?: string
  todayDateKey: string
  nowIso?: string
}): DerivedCalendarProjection {
  const nowIso = params.nowIso ?? new Date().toISOString()
  const state = classifyCalendarIntelligenceState({
    sessionStatus: params.sessionStatus,
    lastSyncedAt: params.lastSyncedAt,
    nowIso,
  })
  const tz = params.timezone ?? 'Asia/Ho_Chi_Minh'
  const rangeEndMs = Date.parse(nowIso) + 14 * 24 * 60 * 60 * 1000
  const dateRangeEnd = Number.isNaN(rangeEndMs)
    ? params.todayDateKey
    : new Date(rangeEndMs).toISOString().slice(0, 10)

  if (!params.calendarPermissionGranted) {
    return {
      state,
      rawSessionStatus: params.sessionStatus ?? 'unknown',
      calendarPermissionGranted: false,
      timezone: tz,
      lastSyncedAt: params.lastSyncedAt ?? null,
      dateRangeStart: params.todayDateKey,
      dateRangeEnd,
      busyIntervals: [],
      observedScheduledMinutesToday: null,
      availabilityConfidence: 'none',
      freeTimeFabricated: false,
      uncertaintyReason: 'Quyền đọc ngữ cảnh Lịch cho AI đang tắt.',
    }
  }

  const events = params.events ?? []
  const canInspectEvents = state === 'connected_synced' || state === 'connected_stale' || state === 'token_expired'
  const busyIntervals: DerivedBusyInterval[] = canInspectEvents
    ? events
        .filter((ev) => Boolean(ev.start?.dateTime || ev.start?.date))
        .slice(0, 50)
        .map((ev) => {
          const { durationMinutes, isAllDay } = computeIntervalMinutes(ev)
          return {
            dateKey: getDateKeyFromEvent(ev),
            startIso: ev.start.dateTime ?? ev.start.date ?? params.todayDateKey,
            endIso: ev.end.dateTime ?? ev.end.date ?? params.todayDateKey,
            durationMinutes,
            isAllDay,
            ...(params.includeTitlesOptIn && ev.summary
              ? { optionalTitle: ev.summary.slice(0, 100) }
              : {}),
          }
        })
    : []

  const observedScheduledMinutesToday =
    state === 'connected_synced' || state === 'connected_stale'
      ? busyIntervals
          .filter((b) => b.dateKey === params.todayDateKey && !b.isAllDay)
          .reduce((sum, b) => sum + b.durationMinutes, 0)
      : null

  const availabilityConfidence: 'high' | 'low' | 'none' =
    state === 'connected_synced' ? 'low' : 'none'

  const uncertaintyReason =
    state === 'connected_synced'
      ? 'Lịch chính chỉ phản ánh các sự kiện đã ghi trên Google Calendar; khoảng trống không đồng nghĩa chắc chắn rảnh hoàn toàn.'
      : state === 'connected_stale'
        ? 'Dữ liệu lịch đồng bộ đã cũ hoặc đang ngoại tuyến; chỉ dùng bản chụp gần nhất để tham khảo.'
        : state === 'token_expired'
          ? 'Phiên Google Calendar đã hết hạn; cần người dùng cấp quyền lại nếu muốn cập nhật mới.'
          : state === 'disconnected'
            ? 'Google Calendar chưa được kết nối trong phiên làm việc này.'
            : 'Chưa có trạng thái lịch xác thực.'

  return {
    state,
    rawSessionStatus: params.sessionStatus ?? 'unknown',
    calendarPermissionGranted: true,
    timezone: tz,
    lastSyncedAt: params.lastSyncedAt ?? null,
    dateRangeStart: params.todayDateKey,
    dateRangeEnd,
    busyIntervals,
    observedScheduledMinutesToday,
    availabilityConfidence,
    freeTimeFabricated: false,
    uncertaintyReason,
  }
}

export function toPlannerCalendarContext(
  projection: DerivedCalendarProjection
): PlannerCalendarContext {
  if (!projection.calendarPermissionGranted) {
    return {
      permissionGranted: false,
      status: 'unknown',
      freeMinutes: null,
      capturedAtIso: projection.lastSyncedAt,
      calendarEventsCount: null,
    }
  }

  let domainStatus: CalendarAvailabilityClassification
  switch (projection.state) {
    case 'connected_synced':
      domainStatus = 'available'
      break
    case 'connected_stale':
    case 'token_expired':
    case 'disconnected':
      domainStatus = 'unavailable'
      break
    default:
      domainStatus = 'unknown'
  }

  return {
    permissionGranted: true,
    status: domainStatus,
    // Strictly NEVER fabricate freeMinutes solely from missing Calendar events!
    freeMinutes: null,
    capturedAtIso: projection.lastSyncedAt,
    calendarEventsCount: projection.busyIntervals.length,
  }
}

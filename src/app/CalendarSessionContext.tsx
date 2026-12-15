import { createContext, useContext } from 'react'
import type {
  GoogleCalendarEvent,
  GoogleCalendarSessionStatus,
} from '../services/googleCalendarService'

export interface CalendarSessionContextValue {
  status: GoogleCalendarSessionStatus
  events: GoogleCalendarEvent[]
  lastSyncedAt: string | null
}

const DEFAULT_CALENDAR_SESSION: CalendarSessionContextValue = {
  status: 'not_connected',
  events: [],
  lastSyncedAt: null,
}

export const CalendarSessionContext = createContext<CalendarSessionContextValue>(
  DEFAULT_CALENDAR_SESSION
)

export function useCalendarSession(): CalendarSessionContextValue {
  return useContext(CalendarSessionContext)
}

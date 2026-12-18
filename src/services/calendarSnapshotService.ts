/**
 * MyLife – Personal OS | Encrypted Local Calendar Snapshot Service (WS2)
 *
 * Lưu bản chụp read-only các sự kiện Google Calendar (tối đa 14 ngày / 250 sự kiện)
 * được mã hóa bằng VaultKey trong IndexedDB (module='schedule', id='calendar_snapshot_v1')
 * để người dùng vẫn xem được lịch hôm nay khi mở lại PWA hoặc ngoại tuyến.
 *
 * NGUYÊN TẮC BẢO MẬT:
 * - TUYỆT ĐỐI KHÔNG lưu OAuth access token, refresh token hay thông tin phiên Google.
 * - Chỉ giữ 5 trường tối thiểu (id, summary, location, start, end) đã kiểm soát độ dài.
 * - Khi người dùng bấm "Ngắt kết nối", bản chụp trong Vault được xóa sạch.
 */

import { assertValidUnlockedVaultKey } from './backup/backupService'
import type { VaultRepository } from './storage/vaultRepository'
import { validateCalendarScheduleSnapshot } from './validation/validators'
import {
  CALENDAR_SNAPSHOT_RECORD_ID,
  type CalendarScheduleSnapshot,
  type CalendarSnapshotEvent,
} from '../types/models'
import {
  assertProvidedExpectedGeneration,
  MutationConflictError,
  nextMonotonicIsoTimestamp,
} from '../features/mutationGuard'
import type { GoogleCalendarEvent } from './googleCalendarService'

export const CALENDAR_SNAPSHOT_SCHEMA_VERSION = 1
const MAX_SNAPSHOT_EVENTS = 250
const MAX_TEXT_LENGTH = 300

function trimText(value: string | undefined, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed
}

export function sanitizeCalendarEventsForSnapshot(
  events: readonly GoogleCalendarEvent[]
): CalendarSnapshotEvent[] {
  const result: CalendarSnapshotEvent[] = []
  for (const event of events) {
    if (result.length >= MAX_SNAPSHOT_EVENTS) break
    if (!event || typeof event.id !== 'string' || !event.id.trim()) continue
    const start: CalendarSnapshotEvent['start'] = {}
    if (
      typeof event.start?.dateTime === 'string' &&
      !Number.isNaN(Date.parse(event.start.dateTime))
    ) {
      start.dateTime = event.start.dateTime
    } else if (
      typeof event.start?.date === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(event.start.date)
    ) {
      start.date = event.start.date
    }

    const end: CalendarSnapshotEvent['end'] = {}
    if (
      typeof event.end?.dateTime === 'string' &&
      !Number.isNaN(Date.parse(event.end.dateTime))
    ) {
      end.dateTime = event.end.dateTime
    } else if (
      typeof event.end?.date === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(event.end.date)
    ) {
      end.date = event.end.date
    }

    const summary = trimText(event.summary, MAX_TEXT_LENGTH)
    const location = trimText(event.location, MAX_TEXT_LENGTH)
    const sanitized: CalendarSnapshotEvent = {
      id: event.id.trim().slice(0, 256),
      ...(summary !== undefined ? { summary } : {}),
      ...(location !== undefined ? { location } : {}),
      start,
      end,
    }
    result.push(sanitized)
  }
  return result
}

export async function loadCalendarScheduleSnapshot(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<CalendarScheduleSnapshot | null> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const record = await params.repository.getDecryptedRecordById<CalendarScheduleSnapshot>(
    params.vaultKey,
    CALENDAR_SNAPSHOT_RECORD_ID
  )
  if (!record) return null
  if (record.metadata.module !== 'schedule') {
    throw new Error('Bản chụp lịch trong Vault có module không hợp lệ.')
  }
  validateCalendarScheduleSnapshot(record.data)
  return record.data
}

export async function saveCalendarScheduleSnapshot(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  events: readonly GoogleCalendarEvent[]
  calendarIds: readonly string[]
  syncedAt?: string
  expectedGeneration: number
}): Promise<CalendarScheduleSnapshot> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)

  const meta = await params.repository.getVaultMetadata()
  if (!meta || meta.activeGeneration !== expectedGeneration) {
    throw new MutationConflictError(
      'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
    )
  }

  const syncedAt = params.syncedAt ?? new Date().toISOString()
  const calendarIds = params.calendarIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
    .slice(0, 10)
  const normalizedCalendarIds = calendarIds.length > 0 ? calendarIds : ['primary']
  const sanitizedEvents = sanitizeCalendarEventsForSnapshot(params.events)

  const existingEnvelope = await params.repository.getEnvelopeById(
    CALENDAR_SNAPSHOT_RECORD_ID
  )

  if (existingEnvelope) {
    if (existingEnvelope.module !== 'schedule') {
      throw new Error('Bản chụp lịch hiện tại có module không hợp lệ.')
    }
    if (existingEnvelope.generation !== expectedGeneration) {
      throw new MutationConflictError(
        'Xung đột phiên bản Vault: dữ liệu đang ở thế hệ khác, vui lòng tải lại phiên làm việc.'
      )
    }
    const snapshot: CalendarScheduleSnapshot = {
      id: CALENDAR_SNAPSHOT_RECORD_ID,
      calendarIds: normalizedCalendarIds,
      events: sanitizedEvents,
      syncedAt,
      updatedAt: nextMonotonicIsoTimestamp(existingEnvelope.updatedAt),
    }
    validateCalendarScheduleSnapshot(snapshot)
    await params.repository.updateEncryptedRecord<CalendarScheduleSnapshot>(
      params.vaultKey,
      {
        id: CALENDAR_SNAPSHOT_RECORD_ID,
        module: 'schedule',
        schemaVersion: CALENDAR_SNAPSHOT_SCHEMA_VERSION,
        data: snapshot,
        expectedEnvelopeUpdatedAt: existingEnvelope.updatedAt,
        expectedGeneration,
      }
    )
    return snapshot
  }

  const snapshot: CalendarScheduleSnapshot = {
    id: CALENDAR_SNAPSHOT_RECORD_ID,
    calendarIds: normalizedCalendarIds,
    events: sanitizedEvents,
    syncedAt,
    updatedAt: syncedAt,
  }
  validateCalendarScheduleSnapshot(snapshot)
  await params.repository.createEncryptedRecord<CalendarScheduleSnapshot>(
    params.vaultKey,
    {
      id: CALENDAR_SNAPSHOT_RECORD_ID,
      module: 'schedule',
      schemaVersion: CALENDAR_SNAPSHOT_SCHEMA_VERSION,
      data: snapshot,
      expectedGeneration,
    }
  )
  return snapshot
}

export async function clearCalendarScheduleSnapshot(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  expectedGeneration: number
}): Promise<boolean> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  const existingEnvelope = await params.repository.getEnvelopeById(
    CALENDAR_SNAPSHOT_RECORD_ID
  )
  if (!existingEnvelope) return false
  if (existingEnvelope.module !== 'schedule') {
    throw new Error('Bản chụp lịch hiện tại có module không hợp lệ.')
  }
  await params.repository.deleteRecord(CALENDAR_SNAPSHOT_RECORD_ID, {
    expectedModule: 'schedule',
    expectedEnvelopeUpdatedAt: existingEnvelope.updatedAt,
    expectedGeneration,
  })
  return true
}

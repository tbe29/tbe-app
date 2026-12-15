import { useCallback, useEffect, useState } from 'react'
import {
  GoogleCalendarError,
  fetchCalendarEvents,
  reconnectAndSyncCalendars,
  retainSessionAfterCalendarError,
  type GoogleCalendarEvent,
  type GoogleCalendarSessionSnapshot,
  type GoogleCalendarSessionStatus,
} from '../services/googleCalendarService'
import './GoogleCalendarSection.css'

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() ?? ''

export type { GoogleCalendarEvent } from '../services/googleCalendarService'
export type { GoogleCalendarSessionStatus } from '../services/googleCalendarService'

const SELECTED_CALENDAR_IDS = ['primary'] as const

interface GoogleTokenResponse {
  access_token?: string
  expires_in?: number
  error?: string
}

interface GoogleTokenClient {
  requestAccessToken: () => void
}

interface GoogleIdentityApi {
  accounts: {
    oauth2: {
      initTokenClient: (params: {
        client_id: string
        scope: string
        callback: (response: GoogleTokenResponse) => void
        error_callback?: () => void
      }) => GoogleTokenClient
      revoke: (token: string, callback?: () => void) => void
    }
  }
}

declare global {
  interface Window {
    google?: GoogleIdentityApi
  }
}

let googleScriptPromise: Promise<void> | null = null

function loadGoogleIdentityServices(): Promise<void> {
  if (window.google?.accounts.oauth2) return Promise.resolve()
  if (googleScriptPromise) return googleScriptPromise

  googleScriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.defer = true
    script.onload = () => {
      if (window.google?.accounts.oauth2) resolve()
      else reject(new Error('Không thể khởi tạo kết nối Google.'))
    }
    script.onerror = () => {
      googleScriptPromise = null
      reject(new Error('Không tải được dịch vụ đăng nhập Google.'))
    }
    document.head.appendChild(script)
  })
  return googleScriptPromise
}

async function requestCalendarToken(clientId: string): Promise<{
  token: string
  expiresAt: number
}> {
  await loadGoogleIdentityServices()
  const google = window.google
  if (!google) throw new Error('Dịch vụ đăng nhập Google chưa sẵn sàng.')

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      reject(new Error('Chưa hoàn tất cửa sổ cấp quyền Google. Bạn có thể thử kết nối lại.'))
    }, 120_000)
    const finish = (action: () => void) => {
      window.clearTimeout(timeout)
      action()
    }
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/calendar.events.owned.readonly',
      callback: (response) => {
        if (response.error || !response.access_token) {
          finish(() => reject(new Error('Bạn chưa cấp quyền xem lịch Google cho MyLife.')))
          return
        }
        finish(() => resolve({
            token: response.access_token!,
            expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
          }))
      },
      error_callback: () => finish(() => reject(new Error('Cửa sổ cấp quyền Google không mở được.'))),
    })
    client.requestAccessToken()
  })
}

function formatEventStart(event: GoogleCalendarEvent): string {
  if (event.start.date) {
    const [year, month, day] = event.start.date.split('-').map(Number)
    return new Intl.DateTimeFormat('vi-VN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(new Date(year, month - 1, day))
  }
  if (!event.start.dateTime) return 'Chưa có giờ'
  return new Intl.DateTimeFormat('vi-VN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(event.start.dateTime))
}

export function GoogleCalendarSection({
  onEventsChange,
  onConnectionChange,
  onSessionStatusChange,
}: {
  onEventsChange?: (events: GoogleCalendarEvent[]) => void
  onConnectionChange?: (connected: boolean) => void
  onSessionStatusChange?: (status: GoogleCalendarSessionStatus) => void
}) {
  const [token, setToken] = useState<string | null>(null)
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const [session, setSession] = useState<GoogleCalendarSessionSnapshot>({
    status: 'not_connected' as GoogleCalendarSessionStatus,
    events: [] as GoogleCalendarEvent[],
    selectedCalendarIds: [...SELECTED_CALENDAR_IDS],
  })
  const [isConnecting, setIsConnecting] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const { status: connectionStatus, events } = session

  const updateStatus = useCallback((status: GoogleCalendarSessionStatus) => {
    setSession((previous) => ({ ...previous, status }))
    onSessionStatusChange?.(status)
    onConnectionChange?.(status === 'connected' || status === 'needs_reauthorization' || status === 'permission_error' || status === 'network_error' || status === 'calendar_unavailable')
  }, [onConnectionChange, onSessionStatusChange])

  const expireSession = useCallback(() => {
    setToken(null)
    setExpiresAt(null)
    updateStatus('needs_reauthorization')
  }, [updateStatus])

  useEffect(() => {
    if (!expiresAt) return
    const timeout = window.setTimeout(() => {
      expireSession()
      setNotice('Phiên đọc Google Calendar đã hết hạn. Kết nối lại để xem lịch.')
    }, Math.max(0, expiresAt - Date.now()))
    return () => window.clearTimeout(timeout)
  }, [expiresAt, expireSession])

  const handleConnect = async () => {
    if (!GOOGLE_CLIENT_ID) {
      setError('Cần thiết lập Google OAuth Client ID trước khi kết nối lịch.')
      return
    }
    setIsConnecting(true)
    setError(null)
    setNotice(null)
    try {
      setIsRefreshing(true)
      const { events: nextEvents } = await reconnectAndSyncCalendars({
        calendarIds: session.selectedCalendarIds,
        requestToken: async () => {
          const authorization = await requestCalendarToken(GOOGLE_CLIENT_ID)
          setToken(authorization.token)
          setExpiresAt(authorization.expiresAt)
          return authorization.token
        },
      })
      setSession((previous) => ({ ...previous, status: 'connected', events: nextEvents }))
      onEventsChange?.(nextEvents)
      updateStatus('connected')
      setNotice('Đã tải lịch chính trong 14 ngày tới. MyLife chỉ có quyền xem.')
    } catch (err) {
      if (err instanceof GoogleCalendarError) {
        setSession((previous) => retainSessionAfterCalendarError(previous, err))
        updateStatus(retainSessionAfterCalendarError(session, err).status)
      }
      if (err instanceof GoogleCalendarError && err.kind === 'unauthorized') {
        expireSession()
        setNotice('Phiên đã hết hạn. Sự kiện bên dưới là lần đồng bộ gần nhất; hãy cấp quyền lại để cập nhật.')
      }
      setError(err instanceof Error ? err.message : 'Không thể kết nối Google Calendar.')
    } finally {
      setIsConnecting(false)
      setIsRefreshing(false)
    }
  }

  const handleRefresh = async () => {
    if (!token || !expiresAt) return
    if (Date.now() >= expiresAt) {
      expireSession()
      setNotice('Phiên đọc Google Calendar đã hết hạn. Hãy kết nối lại.')
      return
    }
    setIsRefreshing(true)
    setError(null)
    setNotice(null)
    try {
      const nextEvents = await Promise.all(session.selectedCalendarIds.map((id) => fetchCalendarEvents(token, id)))
        .then((groups) => groups.flat())
      setSession((previous) => ({ ...previous, status: 'connected', events: nextEvents }))
      onEventsChange?.(nextEvents)
      updateStatus('connected')
      setNotice('Lịch Google đã được cập nhật.')
    } catch (err) {
      if (err instanceof GoogleCalendarError) {
        setSession((previous) => retainSessionAfterCalendarError(previous, err))
        updateStatus(retainSessionAfterCalendarError(session, err).status)
      }
      if (err instanceof GoogleCalendarError && err.kind === 'unauthorized') {
        expireSession()
        setNotice('Phiên đã hết hạn. Sự kiện bên dưới là lần đồng bộ gần nhất; hãy cấp quyền lại để cập nhật.')
      }
      setError(err instanceof Error ? err.message : 'Không thể cập nhật lịch.')
    } finally {
      setIsRefreshing(false)
    }
  }

  const handleDisconnect = () => {
    const currentToken = token
    setToken(null)
    setExpiresAt(null)
    setSession((previous) => ({ ...previous, status: 'disconnected', events: [] }))
    onEventsChange?.([])
    updateStatus('disconnected')
    setError(null)
    setNotice('Đã ngắt kết nối lịch trong MyLife.')
    if (currentToken && window.google?.accounts.oauth2) {
      window.google.accounts.oauth2.revoke(currentToken)
    }
  }

  return (
    <section className="surface-card" aria-labelledby="google-calendar-heading">
      <div className="card-header">
        <h2 id="google-calendar-heading" className="card-title">Lịch trình</h2>
        <span className="phase-tag">Google · {connectionStatus === 'connected' ? 'Đã kết nối' : connectionStatus === 'needs_reauthorization' ? 'Cần cấp quyền lại' : connectionStatus === 'permission_error' ? 'Thiếu quyền' : connectionStatus === 'network_error' ? 'Lỗi mạng' : connectionStatus === 'calendar_unavailable' ? 'Lịch không còn' : connectionStatus === 'disconnected' ? 'Đã ngắt' : 'Cần kết nối'}</span>
      </div>
      <p className="card-description">
        Hiển thị sự kiện từ lịch chính trong 14 ngày tới. Mã truy cập chỉ nằm
        trong bộ nhớ và không được lưu vào Vault hay trình duyệt. Sau khi tải lại
        app, hãy bấm kết nối để Google cấp phiên mới.
      </p>

      {!token ? (
        <button
          type="button"
          className="selftest-action-btn"
          onClick={() => void handleConnect()}
          disabled={isConnecting}
        >
          {isConnecting ? 'Đang kết nối Google…' : connectionStatus === 'needs_reauthorization' ? 'Cấp quyền lại và cập nhật lịch' : 'Kết nối Google Calendar'}
        </button>
      ) : (
        <div className="selftest-button-row">
          <button
            type="button"
            className="selftest-action-btn"
            onClick={() => void handleRefresh()}
            disabled={isRefreshing}
          >
            {isRefreshing ? 'Đang tải lịch…' : 'Cập nhật lịch'}
          </button>
          {connectionStatus === 'permission_error' && (
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={() => void handleConnect()}
              disabled={isConnecting}
            >
              {isConnecting ? 'Đang xin quyền…' : 'Yêu cầu quyền lại'}
            </button>
          )}
          <button
            type="button"
            className="theme-toggle-btn"
            onClick={handleDisconnect}
          >
            Ngắt kết nối
          </button>
        </div>
      )}

      {error && <div className="vault-error-banner" role="alert">{error}</div>}
      {notice && <div className="vault-info-banner" role="status">{notice}</div>}

      {token && events.length === 0 && !isRefreshing && (
        <div className="journal-empty-state">
          <span className="module-item-name">Chưa có sự kiện sắp tới</span>
          <span className="module-item-desc">Không tìm thấy sự kiện trong 14 ngày tới.</span>
        </div>
      )}

      {events.length > 0 && (
        <>
        {connectionStatus !== 'connected' && <div className="vault-info-banner" role="status">Đang hiển thị sự kiện từ lần đồng bộ gần nhất; chưa được cập nhật.</div>}
        <ul className="calendar-event-list">
          {events.map((event) => (
            <li key={event.id} className="calendar-event">
              <div className="calendar-event-heading">
                <span className="module-item-name">{event.summary || 'Sự kiện không có tiêu đề'}</span>
                <span className="phase-tag">{formatEventStart(event)}</span>
              </div>
              {event.location && <span className="module-item-desc">{event.location}</span>}
            </li>
          ))}
        </ul>
        </>
      )}

      {!GOOGLE_CLIENT_ID && (
        <p className="pwa-note">
          Chưa cấu hình kết nối Google. Sau khi tạo OAuth Client ID, MyLife mới
          có thể yêu cầu quyền xem lịch.
        </p>
      )}
    </section>
  )
}

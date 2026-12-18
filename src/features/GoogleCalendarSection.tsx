import { useCallback, useEffect, useRef, useState } from 'react'
import { useVault } from '../app/vaultContextInstance'
import {
  clearCalendarScheduleSnapshot,
  loadCalendarScheduleSnapshot,
  saveCalendarScheduleSnapshot,
} from '../services/calendarSnapshotService'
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

function formatSyncedTimestamp(iso: string | null): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  }).format(new Date(iso))
}

export function GoogleCalendarSection({
  onEventsChange,
  onConnectionChange,
  onSessionStatusChange,
}: {
  onEventsChange?: (events: GoogleCalendarEvent[], syncedAt?: string | null) => void
  onConnectionChange?: (connected: boolean) => void
  onSessionStatusChange?: (status: GoogleCalendarSessionStatus) => void
}) {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const [token, setToken] = useState<string | null>(null)
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null)
  const [hasEncryptedSnapshot, setHasEncryptedSnapshot] = useState(false)
  const [session, setSession] = useState<GoogleCalendarSessionSnapshot>({
    status: 'not_connected' as GoogleCalendarSessionStatus,
    events: [] as GoogleCalendarEvent[],
    selectedCalendarIds: [...SELECTED_CALENDAR_IDS],
  })
  const [isConnecting, setIsConnecting] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const hydratedGenerationRef = useRef<number | null>(null)
  const { status: connectionStatus, events } = session

  const updateStatus = useCallback((status: GoogleCalendarSessionStatus) => {
    setSession((previous) => ({ ...previous, status }))
    onSessionStatusChange?.(status)
    onConnectionChange?.(status === 'connected' || status === 'needs_reauthorization' || status === 'permission_error' || status === 'network_error' || status === 'calendar_unavailable')
  }, [onConnectionChange, onSessionStatusChange])

  // Hydrate encrypted local read-only snapshot from Vault on unlock (no OAuth token stored).
  useEffect(() => {
    let cancelled = false
    const activeGen = vaultMeta?.activeGeneration
    if (!vaultKey || typeof activeGen !== 'number') return
    if (token || hydratedGenerationRef.current === activeGen) return
    hydratedGenerationRef.current = activeGen

    void loadCalendarScheduleSnapshot({ vaultKey, repository })
      .then((snapshot) => {
        if (cancelled || !snapshot) return
        setHasEncryptedSnapshot(true)
        setLastSyncedAt(snapshot.syncedAt)
        if (snapshot.events.length > 0) {
          setSession({
            status: 'needs_reauthorization',
            events: snapshot.events,
            selectedCalendarIds: snapshot.calendarIds,
          })
          onEventsChange?.(snapshot.events, snapshot.syncedAt)
          onSessionStatusChange?.('needs_reauthorization')
          onConnectionChange?.(true)
        }
      })
      .catch(() => {
        // Ignore corrupted or unavailable snapshot safely; live connect remains available.
      })

    return () => {
      cancelled = true
    }
  }, [
    vaultKey,
    vaultMeta?.activeGeneration,
    repository,
    token,
    onEventsChange,
    onSessionStatusChange,
    onConnectionChange,
  ])

  const persistSnapshotSafely = useCallback(
    (nextEvents: GoogleCalendarEvent[], calendarIds: string[], syncedAt: string) => {
      const generation = vaultMeta?.activeGeneration
      if (!vaultKey || typeof generation !== 'number') return
      void saveCalendarScheduleSnapshot({
        vaultKey,
        repository,
        events: nextEvents,
        calendarIds,
        syncedAt,
        expectedGeneration: generation,
      })
        .then(() => {
          setHasEncryptedSnapshot(true)
          return refreshVaultState()
        })
        .catch(() => {
          // Live RAM events remain visible even if offline snapshot save is skipped.
        })
    },
    [vaultKey, vaultMeta?.activeGeneration, repository, refreshVaultState]
  )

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
      const syncedAt = new Date().toISOString()
      setLastSyncedAt(syncedAt)
      setSession((previous) => ({ ...previous, status: 'connected', events: nextEvents }))
      onEventsChange?.(nextEvents, syncedAt)
      updateStatus('connected')
      persistSnapshotSafely(nextEvents, session.selectedCalendarIds, syncedAt)
      setNotice('Đã tải lịch chính trong 14 ngày tới và lưu bản chụp mã hóa cục bộ để xem khi ngoại tuyến.')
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
      const syncedAt = new Date().toISOString()
      setLastSyncedAt(syncedAt)
      setSession((previous) => ({ ...previous, status: 'connected', events: nextEvents }))
      onEventsChange?.(nextEvents, syncedAt)
      updateStatus('connected')
      persistSnapshotSafely(nextEvents, session.selectedCalendarIds, syncedAt)
      setNotice('Lịch Google đã được cập nhật và làm mới bản chụp ngoại tuyến.')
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
    setLastSyncedAt(null)
    setSession((previous) => ({ ...previous, status: 'disconnected', events: [] }))
    onEventsChange?.([], null)
    updateStatus('disconnected')
    setError(null)
    setNotice('Đã ngắt kết nối lịch và xóa bản chụp ngoại tuyến trong Vault.')
    if (currentToken && window.google?.accounts.oauth2) {
      window.google.accounts.oauth2.revoke(currentToken)
    }
    const generation = vaultMeta?.activeGeneration
    if (vaultKey && typeof generation === 'number') {
      void clearCalendarScheduleSnapshot({
        vaultKey,
        repository,
        expectedGeneration: generation,
      })
        .then((deleted) => {
          setHasEncryptedSnapshot(false)
          if (deleted) return refreshVaultState()
        })
        .catch(() => {
          // RAM state is already disconnected cleanly.
        })
    } else {
      setHasEncryptedSnapshot(false)
    }
  }

  const syncedLabel = formatSyncedTimestamp(lastSyncedAt)

  return (
    <section className="surface-card" aria-labelledby="google-calendar-heading">
      <div className="card-header">
        <h2 id="google-calendar-heading" className="card-title">Lịch trình</h2>
        <span className="phase-tag">Google · {connectionStatus === 'connected' ? 'Đã kết nối' : connectionStatus === 'needs_reauthorization' ? 'Cần cấp quyền lại' : connectionStatus === 'permission_error' ? 'Thiếu quyền' : connectionStatus === 'network_error' ? 'Lỗi mạng' : connectionStatus === 'calendar_unavailable' ? 'Lịch không còn' : connectionStatus === 'disconnected' ? 'Đã ngắt' : 'Cần kết nối'}</span>
      </div>
      <p className="card-description">
        Hiển thị sự kiện từ lịch chính trong 14 ngày tới (chỉ quyền xem). Mã truy
        cập Google chỉ nằm trong bộ nhớ, tuyệt đối không lưu vào Vault; danh sách
        sự kiện gần nhất được mã hóa cục bộ trong Vault để xem khi ngoại tuyến và
        tự xóa khi bạn ngắt kết nối.
      </p>

      {!token ? (
        <div className="selftest-button-row">
          <button
            type="button"
            className="selftest-action-btn"
            onClick={() => void handleConnect()}
            disabled={isConnecting}
          >
            {isConnecting ? 'Đang kết nối Google…' : connectionStatus === 'needs_reauthorization' ? 'Cấp quyền lại và cập nhật lịch' : 'Kết nối Google Calendar'}
          </button>
          {(hasEncryptedSnapshot || events.length > 0) && (
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={handleDisconnect}
              disabled={isConnecting}
            >
              Xóa bản chụp ngoại tuyến
            </button>
          )}
        </div>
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
        {connectionStatus !== 'connected' && (
          <div className="vault-info-banner" role="status">
            Đang hiển thị bản chụp đã lưu cục bộ
            {syncedLabel ? ` lúc ${syncedLabel}` : ''}; chưa được đồng bộ mới.
            Bấm &ldquo;Cấp quyền lại và cập nhật lịch&rdquo; khi có mạng để làm mới.
          </div>
        )}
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

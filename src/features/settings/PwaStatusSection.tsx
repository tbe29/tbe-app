import { useEffect, useState } from 'react'
import {
  applyPendingServiceWorkerUpdate,
  checkForServiceWorkerUpdateStatus,
  getPwaState,
  subscribePwaState,
} from '../../services/pwa/pwaService'
import { runPwaSelfTest } from '../../services/pwa/pwaSelfTest'
import type { SelfTestSuiteReport } from '../../services/encryption/cryptoSelfTest'

export function PwaStatusSection() {
  const [state, setState] = useState(getPwaState())
  useEffect(() => subscribePwaState(() => setState(getPwaState())), [])
  const [report, setReport] = useState<SelfTestSuiteReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [updateNotice, setUpdateNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)

  const check = async () => {
    setBusy(true)
    setError(null)
    try {
      setReport(await runPwaSelfTest())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể kiểm tra PWA.')
    } finally {
      setBusy(false)
    }
  }

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    setError(null)
    setUpdateNotice(null)
    try {
      const outcome = await checkForServiceWorkerUpdateStatus()
      if (outcome === 'update_ready') {
        setUpdateNotice('Đã tìm thấy bản cập nhật mới — hãy bấm "Cập nhật ứng dụng".')
      } else if (outcome === 'installing') {
        setUpdateNotice('Đang tải bản cập nhật mới trong nền…')
      } else if (outcome === 'up_to_date') {
        setUpdateNotice('Ứng dụng đang ở phiên bản mới nhất.')
      } else if (outcome === 'unavailable') {
        setUpdateNotice('Service Worker chưa sẵn sàng để kiểm tra cập nhật.')
      } else {
        setError('Không thể kiểm tra bản cập nhật lúc này. Hãy thử lại khi có mạng ổn định.')
      }
    } finally {
      setCheckingUpdate(false)
    }
  }

  return (
    <section className="surface-card" aria-labelledby="pwa-status-heading">
      <div className="card-header">
        <h2 id="pwa-status-heading" className="card-title">
          PWA &amp; Hỗ trợ ngoại tuyến
        </h2>
        <span className={state.online ? 'status-pill' : 'pwa-offline-pill'}>
          {state.online ? 'Trực tuyến' : 'Ngoại tuyến'}
        </span>
      </div>
      <p className="card-description">
        {!state.production
          ? 'Service Worker tắt trong dev để bảo vệ HMR. Hãy dùng bản preview để kiểm tra offline.'
          : state.registered
            ? 'Service Worker đã đăng ký. Cache chỉ giữ App Shell và tài nguyên tĩnh; dữ liệu cá nhân vẫn ở IndexedDB.'
            : 'Service Worker chưa sẵn sàng hoặc trình duyệt không hỗ trợ.'}
      </p>
      {state.production && (
        <p className="card-description">
          Cache hiện hành: <code>{state.activeCacheName ?? 'đang kiểm tra'}</code>
        </p>
      )}
      {state.updateAvailable && (
        <div className="pwa-status-banner" role="status">
          <span className="module-item-name">Có bản MyLife mới</span>
          <button
            type="button"
            className="selftest-action-btn"
            onClick={() => void applyPendingServiceWorkerUpdate()}
            disabled={state.isApplyingUpdate}
          >
            {state.isApplyingUpdate ? 'Đang cập nhật…' : 'Cập nhật ứng dụng'}
          </button>
        </div>
      )}
      <div className="selftest-button-row">
        <button
          type="button"
          className="selftest-action-btn"
          onClick={() => void check()}
          disabled={busy || checkingUpdate || state.isApplyingUpdate || !state.production}
        >
          {busy ? 'Đang kiểm tra…' : 'Kiểm tra PWA (M0.7)'}
        </button>
        {state.production && (
          <button
            type="button"
            className="theme-toggle-btn"
            onClick={() => void handleCheckUpdate()}
            disabled={busy || checkingUpdate || state.isApplyingUpdate || !state.online}
          >
            {checkingUpdate ? 'Đang kiểm tra…' : 'Kiểm tra bản cập nhật'}
          </button>
        )}
      </div>
      {error && <div className="vault-error-banner" role="alert">{error}</div>}
      {updateNotice && <div className="vault-info-banner" role="status">{updateNotice}</div>}
      {report && (
        <>
          <div className="selftest-summary-bar" role="status">
            <span>
              Tự kiểm thử: {report.passedCount}/{report.totalCount}
            </span>
            <span className={report.allPassed ? 'status-pill' : 'status-pill-fail'}>
              {report.allPassed ? 'ĐẠT' : 'CÒN LỖI'}
            </span>
          </div>
          <ul className="module-grid">
            {report.results.map((item) => (
              <li className="module-item" key={item.id}>
                <div className="module-item-info">
                  <span className="module-item-name">{item.name}</span>
                  <span className="module-item-desc">{item.detail}</span>
                </div>
                <span className={item.passed ? 'status-pill' : 'status-pill-fail'}>
                  {item.passed ? 'ĐẠT' : 'CHƯA ĐẠT'}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="pwa-note">
        Cache Storage có tài nguyên không đồng nghĩa với việc offline đã được xác nhận.
        Hãy ngắt mạng rồi tải lại trang trong bản preview để thử thực tế.
      </p>
    </section>
  )
}





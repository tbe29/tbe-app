/**
 * MyLife – Personal OS | Application Lock Guard & Vault Screens (Milestone 0.4)
 *
 * Đảm bảo không hiển thị bất kỳ dữ liệu riêng tư hay màn hình chính nào
 * khi Vault chưa khởi tạo hoặc đang ở trạng thái khóa.
 */

import { useState, type FormEvent, type ReactNode } from 'react'
import { runVaultLockSelfTest } from '../services/encryption/vaultLockSelfTest'
import { runBackupSelfTest } from '../services/backup/backupSelfTest'
import type { SelfTestSuiteReport } from '../services/encryption/cryptoSelfTest'
import { useVault } from './vaultContextInstance'
import { MIN_PASSPHRASE_LENGTH } from './vaultPolicy'

function VaultLockSelfTestPanel() {
  const [isRunning, setIsRunning] = useState(false)
  const [report, setReport] = useState<SelfTestSuiteReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isBackupRunning, setIsBackupRunning] = useState(false)
  const [backupReport, setBackupReport] = useState<SelfTestSuiteReport | null>(null)
  const [backupError, setBackupError] = useState<string | null>(null)

  if (!import.meta.env.DEV) return null

  const handleRun = async () => {
    setIsRunning(true)
    setError(null)
    try {
      setReport(await runVaultLockSelfTest())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể chạy tự kiểm thử M0.4.')
    } finally {
      setIsRunning(false)
    }
  }

  const handleBackupRun = async () => {
    setIsBackupRunning(true)
    setBackupError(null)
    try {
      setBackupReport(await runBackupSelfTest())
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Không thể chạy tự kiểm thử M0.5.')
    } finally {
      setIsBackupRunning(false)
    }
  }
  return (
    <section className="surface-card lock-card" aria-labelledby="vault-selftest-heading">
      <div className="card-header">
        <h2 id="vault-selftest-heading" className="card-title">Kiểm thử M0.4</h2>
        <span className="phase-tag">Chỉ bật ở DEV</span>
      </div>
      <p className="card-description">Chạy trên DB tạm riêng; không tạo hay đổi mật khẩu Vault thật.</p>
      <button type="button" className="selftest-action-btn vault-submit-btn" onClick={handleRun} disabled={isRunning}>
        {isRunning ? 'Đang kiểm thử...' : 'Chạy tự kiểm thử M0.4 (DB tạm)'}
      </button>
      {error && <div className="vault-error-banner" role="alert">{error}</div>}
      {report && (
        <div className="selftest-summary-bar" role="status">
          <span>Kết quả: {report.passedCount}/{report.totalCount} phép kiểm tra</span>
          <span className={report.allPassed ? 'status-pill' : 'status-pill-fail'}>
            {report.allPassed ? 'ĐẠT' : 'CÓ LỖI'}
          </span>
        </div>
      )}
      <button
        type="button"
        className="selftest-action-btn vault-submit-btn"
        onClick={handleBackupRun}
        disabled={isBackupRunning}
      >
        {isBackupRunning ? 'Đang kiểm thử M0.5...' : 'Chạy tự kiểm thử M0.5 (DB tạm)'}
      </button>
      {backupError && <div className="vault-error-banner" role="alert">{backupError}</div>}
      {backupReport && (
        <div className="selftest-summary-bar" role="status">
          <span>Kết quả M0.5: {backupReport.passedCount}/{backupReport.totalCount}</span>
          <span className={backupReport.allPassed ? 'status-pill' : 'status-pill-fail'}>
            {backupReport.allPassed ? 'ĐẠT' : 'CÓ LỖI'}
          </span>
        </div>
      )}
    </section>
  )
}
export function LockGuard({ children }: { children: ReactNode }) {
  const {
    status,
    vaultKey,
    isDocumentHidden,
    lastLockReason,
    setupError,
    unlockError,
    isBusy,
    setupVault,
    unlockVault,
    clearErrors,
  } = useVault()

  const [newPassphrase, setNewPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [unlockPassphrase, setUnlockPassphrase] = useState('')

  const handleSetupSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const pass = newPassphrase
    const confirm = confirmPassphrase
    try {
      await setupVault(pass, confirm)
    } finally {
      setNewPassphrase('')
      setConfirmPassphrase('')
    }
  }

  const handleUnlockSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const pass = unlockPassphrase
    setUnlockPassphrase('')
    await unlockVault(pass)
  }

  // 1. Trạng thái đang kiểm tra VaultMetadata lúc mới mở trang
  if (status === 'loading') {
    return (
      <div className="app-shell">
        <main className="lock-screen-container" aria-busy="true">
          <section className="surface-card lock-card">
            <h1 className="brand-title">tbe – Personal OS</h1>
            <p className="card-description">
              Đang kiểm tra trạng thái bảo mật cục bộ...
            </p>
          </section>
        </main>
      </div>
    )
  }

  // 2. Khi chưa có Vault: Màn hình tạo mật khẩu chính và xác nhận mật khẩu
  if (status === 'uninitialized') {
    return (
      <div className="app-shell">
        <a href="#main-content" className="skip-link">
          Chuyển đến nội dung chính
        </a>
        <header className="app-header">
          <div className="brand-group">
            <div className="brand-title-row">
              <h1 className="brand-title">tbe</h1>
              <span className="milestone-badge">Thiết lập Vault</span>
            </div>
            <p className="brand-subtitle">
              Cuộc sống của bạn, theo cách của bạn.
            </p>
          </div>
        </header>

        <main id="main-content" className="lock-screen-container" tabIndex={-1}>
          <section
            className={
              setupError
                ? 'surface-card lock-card lucian-card-shake'
                : 'surface-card lock-card'
            }
            aria-labelledby="vault-setup-heading"
          >
            <div className="card-header">
              <h2 id="vault-setup-heading" className="card-title">
                Tạo Mật Khẩu Bảo Vệ Vault
              </h2>
              <span className="status-pill">Mã hóa cục bộ</span>
            </div>

            <p className="card-description">
              Dữ liệu cá nhân của bạn được mã hóa trên thiết bị bằng AES-GCM
              256-bit (PBKDF2 600.000 vòng lặp). Mật khẩu không bao giờ được lưu
              trữ hay gửi đi đâu.
            </p>

            <div className="vault-warning-box" role="note">
              <strong>Lưu ý quan trọng:</strong> Vì ứng dụng không có máy chủ
              khôi phục mật khẩu, nếu bạn quên mật khẩu này, dữ liệu đã mã hóa
              trên máy sẽ không thể giải mã.
            </div>

            <form className="vault-form" onSubmit={handleSetupSubmit} noValidate>
              <div className="form-field">
                <label htmlFor="new-vault-passphrase" className="form-label">
                  Mật khẩu mới (tối thiểu {MIN_PASSPHRASE_LENGTH} ký tự)
                </label>
                <input
                  id="new-vault-passphrase"
                  type="password"
                  className="form-input"
                  autoComplete="new-password"
                  value={newPassphrase}
                  onChange={(e) => {
                    if (setupError) clearErrors()
                    setNewPassphrase(e.target.value)
                  }}
                  disabled={isBusy}
                  aria-invalid={Boolean(setupError)}
                  aria-describedby={setupError ? 'setup-vault-error' : undefined}
                  required
                />
              </div>

              <div className="form-field">
                <label
                  htmlFor="confirm-vault-passphrase"
                  className="form-label"
                >
                  Xác nhận mật khẩu
                </label>
                <input
                  id="confirm-vault-passphrase"
                  type="password"
                  className="form-input"
                  autoComplete="new-password"
                  value={confirmPassphrase}
                  onChange={(e) => {
                    if (setupError) clearErrors()
                    setConfirmPassphrase(e.target.value)
                  }}
                  disabled={isBusy}
                  aria-invalid={Boolean(setupError)}
                  aria-describedby={setupError ? 'setup-vault-error' : undefined}
                  required
                />
              </div>

              {setupError && (
                <div id="setup-vault-error" className="vault-error-banner" role="alert">
                  {setupError}
                </div>
              )}

              <button
                type="submit"
                className="selftest-action-btn vault-submit-btn"
                disabled={isBusy}
              >
                {isBusy
                  ? 'Đang dẫn xuất khóa & khởi tạo Vault...'
                  : 'Khởi tạo Vault Bảo Mật'}
              </button>
            </form>
          </section>
          <VaultLockSelfTestPanel />
        </main>
      </div>
    )
  }

  // 3. Khi đã có Vault nhưng đang khóa (hoặc thiếu khóa trong RAM): Chỉ hiện màn hình mở khóa
  if (status !== 'unlocked' || !vaultKey) {
    return (
      <div className="app-shell">
        <a href="#main-content" className="skip-link">
          Chuyển đến nội dung chính
        </a>
        <header className="app-header">
          <div className="brand-group">
            <div className="brand-title-row">
              <h1 className="brand-title">tbe</h1>
              <span className="milestone-badge">Đã khóa</span>
            </div>
            <p className="brand-subtitle">
              Cuộc sống của bạn, theo cách của bạn.
            </p>
          </div>
        </header>

        <main id="main-content" className="lock-screen-container" tabIndex={-1}>
          <section
            className={
              unlockError
                ? 'surface-card lock-card lucian-card-shake'
                : 'surface-card lock-card'
            }
            aria-labelledby="vault-unlock-heading"
          >
            <div className="card-header">
              <h2 id="vault-unlock-heading" className="card-title">
                Mở Khóa tbe Vault
              </h2>
              <span className="phase-tag">🔒 Đang bảo vệ</span>
            </div>

            <p className="card-description">
              Nhập mật khẩu bảo vệ để dẫn xuất khóa giải mã dữ liệu trong phiên
              làm việc này.
            </p>

            {lastLockReason === 'idle' && (
              <div className="vault-info-banner" role="status">
                Phiên làm việc đã tự động khóa do không có thao tác.
              </div>
            )}

            {lastLockReason === 'background' && (
              <div className="vault-info-banner" role="status">
                Phiên làm việc đã tự động khóa khi ứng dụng chuyển sang nền.
              </div>
            )}

            {lastLockReason === 'manual' && (
              <div className="vault-info-banner" role="status">
                Bạn đã khóa ứng dụng thủ công.
              </div>
            )}

            <form
              className="vault-form"
              onSubmit={handleUnlockSubmit}
              noValidate
            >
              <div className="form-field">
                <label htmlFor="unlock-vault-passphrase" className="form-label">
                  Mật khẩu bảo vệ
                </label>
                <input
                  id="unlock-vault-passphrase"
                  type="password"
                  className="form-input"
                  autoComplete="current-password"
                  value={unlockPassphrase}
                  onChange={(e) => {
                    if (unlockError) clearErrors()
                    setUnlockPassphrase(e.target.value)
                  }}
                  disabled={isBusy}
                  aria-invalid={Boolean(unlockError)}
                  aria-describedby={unlockError ? 'unlock-vault-error' : undefined}
                  required
                />
              </div>

              {unlockError && (
                <div id="unlock-vault-error" className="vault-error-banner" role="alert">
                  {unlockError}
                </div>
              )}

              <button
                type="submit"
                className="selftest-action-btn vault-submit-btn"
                disabled={isBusy}
              >
                {isBusy ? 'Đang xác thực mật khẩu...' : 'Mở Khóa'}
              </button>
            </form>
          </section>
          <VaultLockSelfTestPanel />
        </main>
      </div>
    )
  }

  // 4. Khi đã mở khóa thành công: Hiển thị giao diện chính (kèm màn chắn best-effort nếu trang bị ẩn)
  return (
    <>
      {isDocumentHidden && (
        <div className="privacy-shield" aria-hidden="true">
          <div className="privacy-shield-content">
            <span className="brand-title">tbe – Personal OS</span>
            <span className="brand-subtitle">Màn hình đang được bảo vệ</span>
          </div>
        </div>
      )}
      {children}
    </>
  )
}


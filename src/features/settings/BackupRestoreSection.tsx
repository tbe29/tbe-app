/**
 * MyLife – Personal OS | Backup & Restore UI Section (Milestone 0.5)
 *
 * Chỉ hiển thị bên trong giao diện đã mở khóa:
 * - Cho phép xuất tệp sao lưu .mylife.json bằng mật khẩu sao lưu riêng khi người dùng bấm nút.
 * - Khi khôi phục: người dùng chọn tệp, nhập mật khẩu sao lưu, xem thông tin tối thiểu
 *   của bản sao lưu rồi mới bấm xác nhận khôi phục (không tự động ghi dữ liệu khi vừa chọn tệp).
 */

import { useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useVault } from '../../app/vaultContextInstance'
import {
  executePreparedRestore,
  exportEncryptedBackup,
  MIN_BACKUP_PASSWORD_LENGTH,
  prepareBackupRestoreFromFile,
  triggerBackupFileDownload,
  type PreparedBackupRestore,
} from '../../services/backup/backupService'

export function BackupRestoreSection() {
  const { status, vaultKey, vaultMeta, repository, refreshVaultState } =
    useVault()

  // State cho khu vực Xuất bản sao lưu
  const [exportPassword, setExportPassword] = useState('')
  const [exportConfirmPassword, setExportConfirmPassword] = useState('')
  const [isExporting, setIsExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportSuccessMessage, setExportSuccessMessage] = useState<
    string | null
  >(null)

  // State cho khu vực Khôi phục bản sao lưu
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [restorePassword, setRestorePassword] = useState('')
  const [isInspecting, setIsInspecting] = useState(false)
  const [isRestoring, setIsRestoring] = useState(false)
  const [preparedRestore, setPreparedRestore] =
    useState<PreparedBackupRestore | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [restoreSuccessMessage, setRestoreSuccessMessage] = useState<
    string | null
  >(null)

  if (status !== 'unlocked' || !vaultKey) {
    return null
  }

  const currentGeneration = vaultMeta?.activeGeneration ?? 1
  const currentRevision = vaultMeta?.currentRevision ?? 0
  const lastBackedUpRevision = vaultMeta?.lastBackedUpRevision ?? 0
  const unsavedChanges = Math.max(0, currentRevision - lastBackedUpRevision)
  const lastBackupAt = vaultMeta?.lastBackupAt ?? null

  const handleExportSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setExportError(null)
    setExportSuccessMessage(null)

    const pass = exportPassword
    const confirm = exportConfirmPassword
    setIsExporting(true)

    try {
      const result = await exportEncryptedBackup({
        vaultKey,
        repository,
        backupPassword: pass,
        confirmBackupPassword: confirm,
      })

      triggerBackupFileDownload(result.blob, result.fileName)
      setExportPassword('')
      setExportConfirmPassword('')
      await refreshVaultState()

      setExportSuccessMessage(
        `Đã tạo và tải xuống "${result.fileName}" (${result.manifest.recordCount} bản ghi, Generation ${result.manifest.sourceGeneration}, Revision ${result.manifest.sourceRevision}).`
      )
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : 'Không thể xuất bản sao lưu. Vui lòng thử lại.'
      )
    } finally {
      setExportPassword('')
      setExportConfirmPassword('')
      setIsExporting(false)
    }
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    setRestoreError(null)
    setRestoreSuccessMessage(null)
    setPreparedRestore(null)
    setRestorePassword('')
    const file = event.target.files?.[0] ?? null
    setSelectedFile(file)
  }

  const handleInspectBackupSubmit = async (
    event: FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault()
    setRestoreError(null)
    setRestoreSuccessMessage(null)
    setPreparedRestore(null)

    if (!selectedFile) {
      setRestoreError('Vui lòng chọn một tệp sao lưu (.mylife.json).')
      return
    }

    const pass = restorePassword
    setIsInspecting(true)

    try {
      const prepared = await prepareBackupRestoreFromFile(selectedFile, pass)
      setRestorePassword('')
      setPreparedRestore(prepared)
    } catch (err) {
      setPreparedRestore(null)
      setRestoreError(
        err instanceof Error
          ? err.message
          : 'Không thể đọc hoặc xác thực tệp sao lưu.'
      )
    } finally {
      setRestorePassword('')
      setIsInspecting(false)
    }
  }

  const handleConfirmRestore = async () => {
    if (!preparedRestore) {
      return
    }
    setRestoreError(null)
    setRestoreSuccessMessage(null)
    setIsRestoring(true)

    try {
      const nextMeta = await executePreparedRestore({
        vaultKey,
        repository,
        preparedBackup: preparedRestore,
      })

      const restoredCount = preparedRestore.manifest.recordCount
      setPreparedRestore(null)
      setSelectedFile(null)
      setRestorePassword('')
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }

      await refreshVaultState()
      setRestoreSuccessMessage(
        `Khôi phục thành công ${restoredCount} bản ghi sang Generation ${nextMeta.activeGeneration} (Revision ${nextMeta.currentRevision}).`
      )
    } catch (err) {
      setRestoreError(
        err instanceof Error
          ? err.message
          : 'Khôi phục thất bại. Dữ liệu hiện tại của bạn vẫn được giữ nguyên.'
      )
    } finally {
      setIsRestoring(false)
    }
  }

  const handleCancelPreparedRestore = () => {
    setPreparedRestore(null)
    setRestorePassword('')
    setRestoreError(null)
  }

  return (
    <section
      className="surface-card"
      aria-labelledby="backup-restore-heading"
    >
      <div className="card-header">
        <h2 id="backup-restore-heading" className="card-title">
          Sao lưu &amp; Khôi phục (.mylife.json)
        </h2>
        <span
          className={unsavedChanges === 0 ? 'status-pill' : 'phase-tag'}
        >
          {unsavedChanges === 0
            ? 'Đã sao lưu đầy đủ'
            : `${unsavedChanges} thay đổi chưa sao lưu`}
        </span>
      </div>

      <p className="card-description">
        Xuất và nhập tệp sao lưu mã hóa độc lập bằng AES-GCM 256-bit (tối đa 10
        MB / 10.000 bản ghi). Mật khẩu sao lưu tách biệt với mật khẩu mở khóa
        ứng dụng.
      </p>

      <div className="backup-meta-grid" role="region" aria-label="Trạng thái phiên bản dữ liệu">
        <div className="backup-meta-item">
          <span className="token-label">Thế hệ (Generation):</span>
          <strong className="module-item-name">{currentGeneration}</strong>
        </div>
        <div className="backup-meta-item">
          <span className="token-label">Phiên bản (Revision):</span>
          <strong className="module-item-name">{currentRevision}</strong>
        </div>
        <div className="backup-meta-item">
          <span className="token-label">Revision đã sao lưu:</span>
          <strong className="module-item-name">{lastBackedUpRevision}</strong>
        </div>
        <div className="backup-meta-item">
          <span className="token-label">Lần sao lưu gần nhất:</span>
          <strong className="module-item-name">
            {lastBackupAt ? lastBackupAt.slice(0, 19).replace('T', ' ') : 'Chưa có'}
          </strong>
        </div>
      </div>

      {/* Khu vực 1: Xuất bản sao lưu */}
      <div className="backup-subcard">
        <h3 className="module-item-name">1. Xuất tệp sao lưu mã hóa</h3>
        <p className="module-item-desc">
          Đặt mật khẩu sao lưu riêng cho tệp này. Nếu quên mật khẩu sao lưu, tệp
          sẽ không thể khôi phục.
        </p>

        <form className="vault-form" onSubmit={handleExportSubmit} noValidate>
          <div className="form-field">
            <label htmlFor="backup-export-password" className="form-label">
              Mật khẩu sao lưu (tối thiểu {MIN_BACKUP_PASSWORD_LENGTH} ký tự)
            </label>
            <input
              id="backup-export-password"
              type="password"
              className="form-input"
              autoComplete="new-password"
              value={exportPassword}
              onChange={(e) => {
                if (exportError) setExportError(null)
                setExportPassword(e.target.value)
              }}
              disabled={isExporting || isInspecting || isRestoring}
              required
            />
          </div>

          <div className="form-field">
            <label
              htmlFor="backup-export-confirm-password"
              className="form-label"
            >
              Xác nhận mật khẩu sao lưu
            </label>
            <input
              id="backup-export-confirm-password"
              type="password"
              className="form-input"
              autoComplete="new-password"
              value={exportConfirmPassword}
              onChange={(e) => {
                if (exportError) setExportError(null)
                setExportConfirmPassword(e.target.value)
              }}
              disabled={isExporting || isInspecting || isRestoring}
              required
            />
          </div>

          {exportError && (
            <div className="vault-error-banner" role="alert">
              {exportError}
            </div>
          )}

          {exportSuccessMessage && (
            <div className="vault-info-banner" role="status">
              {exportSuccessMessage}
            </div>
          )}

          <button
            type="submit"
            className="selftest-action-btn"
            disabled={isExporting || isInspecting || isRestoring}
          >
            {isExporting
              ? 'Đang mã hóa & tạo tệp .mylife.json...'
              : 'Tạo & Tải xuống bản sao lưu (.mylife.json)'}
          </button>
        </form>
      </div>

      {/* Khu vực 2: Khôi phục từ tệp sao lưu */}
      <div className="backup-subcard">
        <h3 className="module-item-name">2. Khôi phục từ tệp sao lưu</h3>
        <p className="module-item-desc">
          Chọn tệp <code>.mylife.json</code> và nhập mật khẩu sao lưu để kiểm
          tra tính toàn vẹn trước khi xác nhận khôi phục.
        </p>

        <form
          className="vault-form"
          onSubmit={handleInspectBackupSubmit}
          noValidate
        >
          <div className="form-field">
            <label htmlFor="backup-restore-file" className="form-label">
              Chọn tệp sao lưu (.mylife.json, tối đa 10 MB)
            </label>
            <input
              ref={fileInputRef}
              id="backup-restore-file"
              type="file"
              accept=".json,.mylife.json,application/json"
              className="form-input file-input"
              onChange={handleFileChange}
              disabled={isInspecting || isRestoring || isExporting}
            />
          </div>

          <div className="form-field">
            <label htmlFor="backup-restore-password" className="form-label">
              Mật khẩu của tệp sao lưu
            </label>
            <input
              id="backup-restore-password"
              type="password"
              className="form-input"
              autoComplete="current-password"
              value={restorePassword}
              onChange={(e) => {
                if (restoreError) setRestoreError(null)
                setRestorePassword(e.target.value)
              }}
              disabled={isInspecting || isRestoring || isExporting}
              required
            />
          </div>

          {restoreError && (
            <div className="vault-error-banner" role="alert">
              {restoreError}
            </div>
          )}

          {restoreSuccessMessage && (
            <div className="vault-info-banner" role="status">
              {restoreSuccessMessage}
            </div>
          )}

          {!preparedRestore && (
            <button
              type="submit"
              className="theme-toggle-btn backup-inspect-btn"
              disabled={
                !selectedFile || isInspecting || isRestoring || isExporting
              }
            >
              {isInspecting
                ? 'Đang giải mã & kiểm tra tệp sao lưu...'
                : 'Kiểm tra & Xem thông tin bản sao lưu'}
            </button>
          )}
        </form>

        {preparedRestore && (
          <div
            className="restore-confirm-box"
            role="region"
            aria-labelledby="restore-confirm-title"
          >
            <h4 id="restore-confirm-title" className="module-item-name">
              Xác nhận khôi phục bản sao lưu hợp lệ
            </h4>
            <ul className="restore-summary-list">
              <li>
                Phiên bản định dạng:{' '}
                <strong>
                  v{preparedRestore.manifest.backupFormatVersion} (Schema v
                  {preparedRestore.manifest.schemaVersion})
                </strong>
              </li>
              <li>
                Thời điểm tạo:{' '}
                <strong>{preparedRestore.manifest.createdAt}</strong>
              </li>
              <li>
                Nguồn sao lưu:{' '}
                <strong>
                  Generation {preparedRestore.manifest.sourceGeneration},
                  Revision {preparedRestore.manifest.sourceRevision}
                </strong>
              </li>
              <li>
                Số lượng bản ghi hợp lệ:{' '}
                <strong>{preparedRestore.manifest.recordCount} bản ghi</strong>
              </li>
            </ul>
            <p className="module-item-desc">
              Khi xác nhận, toàn bộ bản ghi sẽ được mã hóa lại sang{' '}
              <strong>Generation {currentGeneration + 1}</strong> và tăng
              Revision hiện tại thêm 1. Dữ liệu thuộc Generation cũ vẫn được bảo
              toàn.
            </p>
            <div className="selftest-button-row">
              <button
                type="button"
                className="selftest-action-btn"
                onClick={handleConfirmRestore}
                disabled={isRestoring}
              >
                {isRestoring
                  ? 'Đang khôi phục nguyên tử...'
                  : 'Xác nhận Khôi phục ngay'}
              </button>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={handleCancelPreparedRestore}
                disabled={isRestoring}
              >
                Hủy bỏ
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}


import { useState, type FormEvent } from 'react'
import { useVault } from '../../app/vaultContextInstance'

export function VaultPassphraseSection() {
  const { changeVaultPassphrase, isBusy, passphraseChangeError } = useVault()
  const [currentPassphrase, setCurrentPassphrase] = useState('')
  const [newPassphrase, setNewPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [success, setSuccess] = useState(false)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSuccess(false)
    const changed = await changeVaultPassphrase(
      currentPassphrase,
      newPassphrase,
      confirmPassphrase
    )
    if (changed) {
      setCurrentPassphrase('')
      setNewPassphrase('')
      setConfirmPassphrase('')
      setSuccess(true)
    }
  }

  return (
    <section className="surface-card" aria-labelledby="vault-passphrase-heading">
      <div className="card-header">
        <h2 id="vault-passphrase-heading" className="card-title">
          Đổi mật khẩu Vault
        </h2>
      </div>
      <p className="card-description">
        MyLife sẽ xác thực mật khẩu hiện tại, mã hóa lại dữ liệu đang lưu bằng
        mật khẩu mới và chỉ chuyển sang Vault mới khi toàn bộ thao tác thành
        công. Tệp sao lưu đã xuất dùng mật khẩu sao lưu riêng nên không bị đổi.
      </p>

      <form className="vault-form" onSubmit={(event) => void handleSubmit(event)}>
        <label className="form-field">
          <span className="form-label">Mật khẩu hiện tại</span>
          <input
            className="form-input"
            type="password"
            autoComplete="current-password"
            required
            value={currentPassphrase}
            onChange={(event) => setCurrentPassphrase(event.target.value)}
            disabled={isBusy}
          />
        </label>

        <label className="form-field">
          <span className="form-label">Mật khẩu Vault mới</span>
          <input
            className="form-input"
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
            value={newPassphrase}
            onChange={(event) => setNewPassphrase(event.target.value)}
            disabled={isBusy}
          />
        </label>

        <label className="form-field">
          <span className="form-label">Nhập lại mật khẩu mới</span>
          <input
            className="form-input"
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
            value={confirmPassphrase}
            onChange={(event) => setConfirmPassphrase(event.target.value)}
            disabled={isBusy}
          />
        </label>

        {passphraseChangeError && (
          <div className="vault-error-banner" role="alert">
            {passphraseChangeError}
          </div>
        )}
        {success && (
          <div className="vault-info-banner" role="status">
            Đã đổi mật khẩu Vault. Bạn vẫn đang mở khóa bằng mật khẩu mới.
          </div>
        )}

        <button
          className="selftest-action-btn"
          type="submit"
          disabled={isBusy}
        >
          {isBusy ? 'Đang đổi và bảo vệ lại dữ liệu…' : 'Đổi mật khẩu Vault'}
        </button>
      </form>
    </section>
  )
}

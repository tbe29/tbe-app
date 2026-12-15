import { useEffect, useState, type ChangeEvent } from 'react'
import { useVault } from '../../app/vaultContextInstance'
import type { PersonalProfile } from '../../types/models'
import {
  loadPersonalProfileWithEnvelopeMeta,
  savePersonalProfile,
} from './profileService'
import { MutationConflictError } from '../mutationGuard'

const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_AVATAR_DIMENSION = 512
const MAX_AVATAR_OUTPUT_BYTES = 450_000

async function prepareAvatar(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Ảnh gốc quá lớn. Hãy chọn ảnh nhỏ hơn 12 MB.')
  }
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Hãy chọn ảnh JPEG, PNG hoặc WebP.')
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error('Không thể mở ảnh đã chọn.'))
      element.src = objectUrl
    })

    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > 60_000_000) {
      throw new Error('Kích thước ảnh không được hỗ trợ.')
    }

    const scale = Math.min(1, MAX_AVATAR_DIMENSION / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Không thể xử lý ảnh trên trình duyệt này.')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) =>
          result
            ? resolve(result)
            : reject(new Error('Không thể chuyển đổi ảnh đại diện.')),
        'image/jpeg',
        0.82
      )
    })
    if (blob.size > MAX_AVATAR_OUTPUT_BYTES) {
      throw new Error('Ảnh sau khi thu nhỏ vẫn quá lớn. Hãy chọn ảnh khác.')
    }

    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () =>
        typeof reader.result === 'string'
          ? resolve(reader.result)
          : reject(new Error('Không thể đọc ảnh đã xử lý.'))
      reader.onerror = () => reject(new Error('Không thể đọc ảnh đã xử lý.'))
      reader.readAsDataURL(blob)
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export function ProfileSection() {
  const { repository, status, vaultKey, vaultMeta, refreshVaultState } = useVault()
  const [displayName, setDisplayName] = useState('')
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null)
  const [hasSavedProfile, setHasSavedProfile] = useState(false)
  const [envelopeUpdatedAt, setEnvelopeUpdatedAt] = useState<string | undefined>(undefined)
  const [loadedGeneration, setLoadedGeneration] = useState<number | undefined>(undefined)
  const [isLoading, setIsLoading] = useState(true)
  const [profileLoadFailed, setProfileLoadFailed] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    if (status !== 'unlocked' || !vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    void loadPersonalProfileWithEnvelopeMeta(repository, vaultKey)
      .then((result) => {
        if (cancelled) return
        setProfileLoadFailed(false)
        setError(null)
        setDisplayName(result.profile?.displayName ?? '')
        setAvatarDataUrl(result.profile?.avatarDataUrl ?? null)
        setHasSavedProfile(result.profile !== null)
        setEnvelopeUpdatedAt(result.envelopeUpdatedAt)
        setLoadedGeneration(capturedGeneration)
      })
      .catch(() => {
        if (!cancelled) {
          setDisplayName('')
          setAvatarDataUrl(null)
          setProfileLoadFailed(true)
          setError('Không thể tải hồ sơ. Dữ liệu cũ được giữ nguyên.')
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [repository, status, vaultKey, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const handleAvatarChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    setError(null)
    setNotice(null)
    try {
      setAvatarDataUrl(await prepareAvatar(file))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể xử lý ảnh.')
    }
  }

  const handleSave = async () => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    if (!displayName.trim()) {
      setError('Hãy nhập tên hiển thị trước khi lưu.')
      return
    }
    setIsSaving(true)
    setError(null)
    setNotice(null)
    try {
      const saved: PersonalProfile = await savePersonalProfile(
        repository,
        vaultKey,
        { displayName, avatarDataUrl },
        {
          expectedEnvelopeUpdatedAt: envelopeUpdatedAt,
          expectedGeneration: sessionGeneration,
        }
      )
      setDisplayName(saved.displayName)
      setAvatarDataUrl(saved.avatarDataUrl)
      setHasSavedProfile(true)
      const reloaded = await loadPersonalProfileWithEnvelopeMeta(repository, vaultKey)
      setEnvelopeUpdatedAt(reloaded.envelopeUpdatedAt)
      setLoadedGeneration(sessionGeneration)
      await refreshVaultState()
      setNotice('Đã lưu hồ sơ trong Vault được mã hóa trên thiết bị này.')
    } catch (err) {
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError(
            'Phiên Vault đã thay đổi ở nơi khác. Thao tác lưu hồ sơ đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
          )
        } else {
          setError('Hồ sơ cá nhân đã được cập nhật ở nơi khác. Đang tải lại bản mới nhất.')
          try {
            const reloaded = await loadPersonalProfileWithEnvelopeMeta(repository, vaultKey)
            setDisplayName(reloaded.profile?.displayName ?? '')
            setAvatarDataUrl(reloaded.profile?.avatarDataUrl ?? null)
            setHasSavedProfile(reloaded.profile !== null)
            setEnvelopeUpdatedAt(reloaded.envelopeUpdatedAt)
          } catch {
            // Keep conflict notice visible
          }
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể lưu hồ sơ.')
      }
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <section className="surface-card" aria-labelledby="profile-heading">
      <div className="card-header">
        <h2 id="profile-heading" className="card-title">Hồ sơ cá nhân</h2>
      </div>
      <p className="card-description">
        Tên và ảnh đại diện được lưu cục bộ trên thiết bị này. Ảnh đại diện được thu nhỏ trước khi lưu.
      </p>

      {avatarDataUrl ? (
        <img className="profile-avatar" src={avatarDataUrl} alt="Ảnh đại diện" />
      ) : (
        <div className="profile-avatar profile-avatar-empty" aria-hidden="true">
          {displayName.trim().slice(0, 1).toUpperCase() || 'M'}
        </div>
      )}

      <label className="form-field">
        <span className="form-label">Tên hiển thị</span>
        <input
          className="form-input"
          type="text"
          autoComplete="nickname"
          maxLength={50}
          value={displayName}
          onChange={(event) => {
            setDisplayName(event.target.value)
            setNotice(null)
          }}
          disabled={isLoading || isSaving || profileLoadFailed}
          placeholder="Tên bạn muốn dùng trong MyLife"
        />
      </label>

      <label className="form-field">
        <span className="form-label">Ảnh đại diện</span>
        <input
          className="form-input file-input"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => void handleAvatarChange(event)}
          disabled={isLoading || isSaving || profileLoadFailed}
        />
      </label>

      {avatarDataUrl && (
        <button
          type="button"
          className="theme-toggle-btn"
          onClick={() => {
            setAvatarDataUrl(null)
            setNotice(null)
          }}
          disabled={isSaving}
        >
          Bỏ ảnh đại diện
        </button>
      )}

      {error && <div className="vault-error-banner" role="alert">{error}</div>}
      {notice && <div className="vault-info-banner" role="status">{notice}</div>}
      {isLoading && <p className="brand-subtitle" aria-live="polite">Đang tải hồ sơ…</p>}

      <button
        type="button"
        className="selftest-action-btn"
        onClick={() => void handleSave()}
        disabled={isLoading || isSaving || profileLoadFailed || !vaultKey}
      >
        {isSaving ? 'Đang lưu hồ sơ…' : hasSavedProfile ? 'Lưu thay đổi' : 'Tạo hồ sơ'}
      </button>
    </section>
  )
}

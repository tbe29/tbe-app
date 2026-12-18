/**
 * MyLife – Personal OS | Appearance Background & Custom Wallpaper Controls
 *
 * Cho phép chuyển đổi mượt giữa 3 chế độ nền:
 * - Arcane Hextech (mặc định)
 * - Anime Collage (poster vector xanh navy + nét đứt vàng + lưới ô ly nghiêng)
 * - Ảnh tự chọn từ thiết bị (nén cục bộ, lưu riêng trên từng máy)
 * kèm 3 preset đọc chữ, 3 thanh trượt tinh chỉnh live và căn khung Trên / Giữa / Dưới.
 */

import { useRef, useState, type ChangeEvent } from 'react'
import { UiIcon } from '../../components/TftVisualIcons'
import {
  BACKGROUND_PRESETS,
  detectActiveReadabilityPreset,
  type BackgroundMode,
  type BackgroundPreferences,
  type WallpaperPosition,
} from '../../services/backgroundPreferences'

export interface AppearanceBackgroundControlsProps {
  background: BackgroundPreferences
  wallpaperDataUrl: string | null
  onChangeBackground: (next: BackgroundPreferences) => void
  onSaveWallpaper: (dataUrl: string | null) => { ok: boolean; error?: string }
}

const MODE_OPTIONS: ReadonlyArray<{
  id: BackgroundMode
  label: string
  subtitle: string
  swatchClass: string
}> = [
  {
    id: 'hextech',
    label: 'Arcane Hextech',
    subtitle: 'Bầu trời đêm / sáng mặc định',
    swatchClass: 'bg-mode-swatch-hextech',
  },
  {
    id: 'collage',
    label: 'Anime Collage',
    subtitle: 'Navy · nét đứt vàng · lưới ô ly',
    swatchClass: 'bg-mode-swatch-collage',
  },
  {
    id: 'custom',
    label: 'Ảnh tự chọn',
    subtitle: 'Tải ảnh anime từ máy / iPhone',
    swatchClass: 'bg-mode-swatch-custom',
  },
]

const POSITION_OPTIONS: ReadonlyArray<{ id: WallpaperPosition; label: string }> = [
  { id: 'top', label: 'Trên' },
  { id: 'center', label: 'Giữa' },
  { id: 'bottom', label: 'Dưới' },
]

export function AppearanceBackgroundControls({
  background,
  wallpaperDataUrl,
  onChangeBackground,
  onSaveWallpaper,
}: AppearanceBackgroundControlsProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [isProcessingImage, setIsProcessingImage] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const activePreset = detectActiveReadabilityPreset(background)
  const showTuningControls =
    background.mode === 'collage' ||
    (background.mode === 'custom' && wallpaperDataUrl !== null)

  const handleModeSelect = (nextMode: BackgroundMode) => {
    setErrorMessage(null)
    setStatusMessage(null)
    onChangeBackground({ ...background, mode: nextMode })
  }

  const handleFilePick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setErrorMessage(null)
    setStatusMessage(null)
    setIsProcessingImage(true)
    try {
      const { prepareWallpaperImage } = await import(
        '../../services/backgroundImageProcessor'
      )
      const prepared = await prepareWallpaperImage(file)
      const persisted = onSaveWallpaper(prepared.dataUrl)
      if (!persisted.ok) {
        setErrorMessage(
          persisted.error ?? 'Không thể lưu ảnh nền trên thiết bị này.'
        )
        return
      }
      onChangeBackground({ ...background, mode: 'custom' })
      const sizeKb = Math.max(1, Math.round(prepared.byteSize / 1024))
      setStatusMessage(
        `Đã áp dụng ảnh nền cục bộ (${prepared.width}×${prepared.height}, ~${sizeKb} KB).`
      )
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Không thể xử lý tệp ảnh đã chọn.'
      )
    } finally {
      setIsProcessingImage(false)
    }
  }

  const handleRemoveWallpaper = () => {
    setErrorMessage(null)
    onSaveWallpaper(null)
    if (background.mode === 'custom') {
      onChangeBackground({ ...background, mode: 'hextech' })
    }
    setStatusMessage('Đã xóa ảnh nền tùy chỉnh trên thiết bị này.')
  }

  return (
    <section
      className="surface-card bg-controls-card"
      aria-labelledby="appearance-background-heading"
    >
      <div className="card-header">
        <h2 id="appearance-background-heading" className="card-title">
          Hình nền &amp; Không gian
        </h2>
        <span className="phase-tag">Lưu cục bộ</span>
      </div>
      <p className="card-description">
        Đổi nền sang phong cách Anime Collage hoặc chọn ảnh trực tiếp từ máy /
        iPhone. Ảnh nền chỉ lưu trên thiết bị này và không làm nặng file sao lưu.
      </p>

      {/* 3 Background Modes */}
      <div className="token-control-group">
        <span className="token-label" id="settings-bg-mode-label">
          Phong cách nền:
        </span>
        <div
          className="bg-mode-grid"
          role="group"
          aria-labelledby="settings-bg-mode-label"
        >
          {MODE_OPTIONS.map((option) => {
            const isActive = background.mode === option.id
            return (
              <button
                key={option.id}
                type="button"
                className={`bg-mode-card${isActive ? ' bg-mode-card-active' : ''}`}
                aria-pressed={isActive}
                onClick={() => handleModeSelect(option.id)}
              >
                <span
                  className={`bg-mode-swatch ${option.swatchClass}`}
                  aria-hidden="true"
                >
                  {option.id === 'custom' && wallpaperDataUrl ? (
                    <img
                      src={wallpaperDataUrl}
                      alt=""
                      className="bg-mode-swatch-img"
                    />
                  ) : null}
                </span>
                <span className="bg-mode-card-label">{option.label}</span>
                <span className="bg-mode-card-sub">{option.subtitle}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Custom Wallpaper Uploader & Focal Point */}
      {background.mode === 'custom' && (
        <div className="bg-custom-upload-box">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            aria-label="Chọn ảnh nền từ thiết bị"
            onChange={(e) => void handleFilePick(e)}
          />

          {wallpaperDataUrl ? (
            <div className="bg-wallpaper-preview-row">
              <div className="bg-wallpaper-thumb-frame" aria-hidden="true">
                <img
                  src={wallpaperDataUrl}
                  alt=""
                  className="bg-wallpaper-thumb-img"
                  style={{
                    objectPosition:
                      background.position === 'top'
                        ? '50% 14%'
                        : background.position === 'bottom'
                          ? '50% 86%'
                          : '50% 50%',
                    filter: `blur(${Math.min(6, Math.round(background.blurPx * 0.45))}px)`,
                  }}
                />
                <span
                  className="bg-wallpaper-thumb-scrim"
                  style={{ opacity: background.dimPercent / 100 }}
                />
              </div>

              <div className="bg-wallpaper-preview-actions">
                <button
                  type="button"
                  className="selftest-action-btn bg-upload-btn"
                  disabled={isProcessingImage}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UiIcon name="sparkles" size={16} />
                  <span>{isProcessingImage ? 'Đang tối ưu ảnh...' : 'Đổi ảnh khác'}</span>
                </button>
                <button
                  type="button"
                  className="accent-chip bg-remove-btn"
                  disabled={isProcessingImage}
                  onClick={handleRemoveWallpaper}
                >
                  Xóa ảnh nền
                </button>
              </div>
            </div>
          ) : (
            <div className="bg-wallpaper-empty">
              <button
                type="button"
                className="selftest-action-btn bg-upload-btn"
                disabled={isProcessingImage}
                onClick={() => fileInputRef.current?.click()}
              >
                <UiIcon name="sparkles" size={16} />
                <span>
                  {isProcessingImage
                    ? 'Đang tối ưu ảnh...'
                    : 'Chọn ảnh từ máy / iPhone'}
                </span>
              </button>
              <p className="bg-helper-note">
                Hỗ trợ JPEG, PNG, WebP (tối đa 15 MB). Ảnh dọc 9:16 hiển thị đẹp
                nhất trên iPhone và khung điện thoại PC.
              </p>
            </div>
          )}

          {wallpaperDataUrl && (
            <div className="token-control-group">
              <span className="token-label" id="settings-bg-position-label">
                Căn khung nhân vật:
              </span>
              <div
                className="bg-segment-row"
                role="group"
                aria-labelledby="settings-bg-position-label"
              >
                {POSITION_OPTIONS.map((pos) => (
                  <button
                    key={pos.id}
                    type="button"
                    className="accent-chip bg-segment-btn"
                    aria-pressed={background.position === pos.id}
                    onClick={() =>
                      onChangeBackground({ ...background, position: pos.id })
                    }
                  >
                    {pos.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {background.mode === 'collage' && (
        <p className="bg-helper-note">
          Chữ nền nghiêng tự động lấy theo <strong>Tên hiển thị</strong> trong Hồ sơ
          cá nhân khi đã mở Vault (lúc đang khóa hiện <code>TBE</code>).
        </p>
      )}

      {/* Readability Presets + Live Sliders */}
      {showTuningControls && (
        <div className="bg-tuning-section">
          <div className="token-control-group">
            <span className="token-label" id="settings-bg-preset-label">
              Mức hiển thị nhanh:
            </span>
            <div
              className="bg-segment-row"
              role="group"
              aria-labelledby="settings-bg-preset-label"
            >
              {BACKGROUND_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="accent-chip bg-segment-btn"
                  aria-pressed={activePreset === preset.id}
                  title={preset.description}
                  onClick={() =>
                    onChangeBackground({
                      ...background,
                      dimPercent: preset.dimPercent,
                      blurPx: preset.blurPx,
                      cardOpacityPercent: preset.cardOpacityPercent,
                    })
                  }
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-slider-list">
            <label className="bg-slider-item" htmlFor="bg-dim-slider">
              <span className="bg-slider-header">
                <span>Độ tối lớp phủ</span>
                <strong>{background.dimPercent}%</strong>
              </span>
              <input
                id="bg-dim-slider"
                type="range"
                className="bg-range-input"
                min={0}
                max={85}
                step={1}
                value={background.dimPercent}
                onChange={(e) =>
                  onChangeBackground({
                    ...background,
                    dimPercent: Number(e.target.value),
                  })
                }
              />
            </label>

            <label className="bg-slider-item" htmlFor="bg-blur-slider">
              <span className="bg-slider-header">
                <span>Độ mờ nền (Blur)</span>
                <strong>{background.blurPx}px</strong>
              </span>
              <input
                id="bg-blur-slider"
                type="range"
                className="bg-range-input"
                min={0}
                max={16}
                step={1}
                value={background.blurPx}
                onChange={(e) =>
                  onChangeBackground({
                    ...background,
                    blurPx: Number(e.target.value),
                  })
                }
              />
            </label>

            <label className="bg-slider-item" htmlFor="bg-card-opacity-slider">
              <span className="bg-slider-header">
                <span>Độ đục thẻ kính</span>
                <strong>{background.cardOpacityPercent}%</strong>
              </span>
              <input
                id="bg-card-opacity-slider"
                type="range"
                className="bg-range-input"
                min={55}
                max={94}
                step={1}
                value={background.cardOpacityPercent}
                onChange={(e) =>
                  onChangeBackground({
                    ...background,
                    cardOpacityPercent: Number(e.target.value),
                  })
                }
              />
            </label>
          </div>
        </div>
      )}

      {errorMessage && (
        <div className="vault-error-banner" role="alert">
          {errorMessage}
        </div>
      )}
      {statusMessage && (
        <div className="vault-info-banner" role="status">
          {statusMessage}
        </div>
      )}
    </section>
  )
}

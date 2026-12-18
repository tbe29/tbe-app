/**
 * tbe / MyLife – Personal OS | Appearance Audio & TFT/LMHT Sound Controls
 *
 * Điều khiển toàn bộ âm thanh Web Audio 100% cục bộ trong Cài đặt → Giao diện & Âm thanh:
 * - Bật/Tắt Hiệu ứng âm thanh (SFX) + thanh âm lượng.
 * - Bật/Tắt Âm thanh nền Hextech + thanh âm lượng (tự dừng khi khóa Vault hoặc chuyển nền).
 * - Bảng nghe thử 6 âm thanh đặc trưng TFT / LMHT (Mở Lõi, Roll, Chọn Lõi, Lên cấp, Ping, Ping "?").
 */

import { useEffect, useState } from 'react'
import { UiIcon } from '../../components/TftVisualIcons'
import type { QuestAugmentTier } from '../quest/questAugmentService'
import {
  getSoundPreferencesSnapshot,
  playSoundEffect,
  subscribeSoundPreferences,
  syncAmbientState,
  unlockSoundEngine,
  updateSoundPreferences,
  type SoundEffectName,
  type SoundPreferences,
} from '../../services/soundEngine'

interface SoundPreviewButton {
  readonly id: string
  readonly label: string
  readonly effect: SoundEffectName
  readonly tier?: QuestAugmentTier
}

const SOUND_PREVIEW_BUTTONS: readonly SoundPreviewButton[] = [
  { id: 'open', label: 'Mở Lõi TFT', effect: 'augmentOpen' },
  { id: 'reroll', label: 'Roll Lõi', effect: 'reroll' },
  { id: 'lock_prismatic', label: 'Chọn Lõi Kim Cương', effect: 'augmentLock', tier: 'prismatic' },
  { id: 'levelup', label: 'Lên cấp', effect: 'levelUp' },
  { id: 'ping', label: 'Ping LMHT', effect: 'ping' },
  { id: 'ping_missing', label: 'Ping "?" LMHT', effect: 'pingMissing' },
]

export function AppearanceSoundControls() {
  const [prefs, setPrefs] = useState<SoundPreferences>(getSoundPreferencesSnapshot)
  const [lastPreviewNotice, setLastPreviewNotice] = useState<string | null>(null)

  useEffect(() => subscribeSoundPreferences(setPrefs), [])

  const handleToggleSfx = (enabled: boolean) => {
    unlockSoundEngine()
    const next = updateSoundPreferences({ sfxEnabled: enabled })
    setPrefs(next)
    if (enabled) {
      playSoundEffect('topicSelect')
    }
  }

  const handleToggleAmbient = (enabled: boolean) => {
    unlockSoundEngine()
    const next = updateSoundPreferences({ ambientEnabled: enabled })
    setPrefs(next)
    if (!enabled) {
      setLastPreviewNotice('Đã tắt âm thanh nền Hextech.')
      return
    }
    syncAmbientState((outcome) => {
      setLastPreviewNotice(
        outcome.ok
          ? 'Đang phát âm thanh nền Hextech (tự tạm dừng khi khóa Vault).'
          : `Chưa phát được nhạc nền: ${outcome.reason ?? 'hãy bấm lại 1 lần nữa'}.`
      )
    })
  }

  const handlePreview = (item: SoundPreviewButton) => {
    playSoundEffect(item.effect, {
      tier: item.tier,
      forcePreview: true,
      onOutcome: (outcome) => {
        setLastPreviewNotice(
          outcome.ok
            ? `Đã phát thành công: ${item.label} ✓`
            : `Không phát được ${item.label}: ${outcome.reason ?? 'kiểm tra âm lượng máy'}.`
        )
      },
    })
  }

  return (
    <section
      className="surface-card sound-controls-card"
      aria-labelledby="appearance-sound-heading"
    >
      <div className="card-header">
        <h2 id="appearance-sound-heading" className="card-title">
          Âm thanh TFT &amp; LMHT
        </h2>
        <span className="phase-tag">Web Audio · 0₫</span>
      </div>
      <p className="card-description">
        Hiệu ứng âm thanh chọn Lõi, Roll, lên cấp, Ping LMHT và nhạc nền Hextech
        chạy hoàn toàn cục bộ trên thiết bị.
      </p>

      {/* SFX Toggle */}
      <div className="token-control-group">
        <span className="token-label" id="settings-sfx-label">
          Hiệu ứng thao tác (Roll, Lõi, Lên cấp, Ping):
        </span>
        <div
          className="sound-toggle-row"
          role="group"
          aria-labelledby="settings-sfx-label"
        >
          <button
            type="button"
            className="accent-chip sound-toggle-btn"
            aria-pressed={prefs.sfxEnabled}
            onClick={() => handleToggleSfx(true)}
          >
            Bật hiệu ứng
          </button>
          <button
            type="button"
            className="accent-chip sound-toggle-btn"
            aria-pressed={!prefs.sfxEnabled}
            onClick={() => handleToggleSfx(false)}
          >
            Tắt hiệu ứng
          </button>
        </div>
      </div>

      {prefs.sfxEnabled && (
        <label className="bg-slider-item" htmlFor="sound-sfx-volume">
          <span className="bg-slider-header">
            <span>Âm lượng hiệu ứng</span>
            <strong>{prefs.sfxVolume}%</strong>
          </span>
          <input
            id="sound-sfx-volume"
            type="range"
            className="bg-range-input"
            min={10}
            max={100}
            step={2}
            value={prefs.sfxVolume}
            onChange={(e) => {
              unlockSoundEngine()
              setPrefs(updateSoundPreferences({ sfxVolume: Number(e.target.value) }))
            }}
          />
        </label>
      )}

      {/* Ambient BGM Toggle */}
      <div className="token-control-group">
        <span className="token-label" id="settings-ambient-label">
          Âm thanh nền Hextech dịu nhẹ:
        </span>
        <div
          className="sound-toggle-row"
          role="group"
          aria-labelledby="settings-ambient-label"
        >
          <button
            type="button"
            className="accent-chip sound-toggle-btn"
            aria-pressed={prefs.ambientEnabled}
            onClick={() => handleToggleAmbient(true)}
          >
            Bật nhạc nền
          </button>
          <button
            type="button"
            className="accent-chip sound-toggle-btn"
            aria-pressed={!prefs.ambientEnabled}
            onClick={() => handleToggleAmbient(false)}
          >
            Tắt nhạc nền
          </button>
        </div>
      </div>

      {prefs.ambientEnabled && (
        <label className="bg-slider-item" htmlFor="sound-ambient-volume">
          <span className="bg-slider-header">
            <span>Âm lượng nhạc nền</span>
            <strong>{prefs.ambientVolume}%</strong>
          </span>
          <input
            id="sound-ambient-volume"
            type="range"
            className="bg-range-input"
            min={10}
            max={100}
            step={2}
            value={prefs.ambientVolume}
            onChange={(e) => {
              unlockSoundEngine()
              setPrefs(updateSoundPreferences({ ambientVolume: Number(e.target.value) }))
            }}
          />
        </label>
      )}

      {/* Interactive Soundboard Preview */}
      <div className="sound-preview-block">
        <span className="token-label" id="settings-sound-preview-label">
          Nghe thử âm thanh:
        </span>
        <div
          className="sound-preview-grid"
          role="group"
          aria-labelledby="settings-sound-preview-label"
        >
          {SOUND_PREVIEW_BUTTONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="accent-chip sound-preview-btn"
              onClick={() => handlePreview(item)}
            >
              <UiIcon name="sparkles" size={14} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        {lastPreviewNotice && (
          <div className="vault-info-banner" role="status">
            {lastPreviewNotice}
          </div>
        )}
        <p className="bg-helper-note">
          Âm thanh dùng chuẩn Media Playback WAV cục bộ — chỉ cần tăng âm lượng
          media của iPhone là nghe rõ (kể cả khi bật nút gạt Im lặng trên iOS 17+).
        </p>
      </div>
    </section>
  )
}

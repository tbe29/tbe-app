/**
 * tbe / MyLife – Personal OS | Appearance Audio & Custom Sound Pack Controls
 *
 * Kết hợp cả 2 lớp âm thanh trong Cài đặt → Giao diện & Âm thanh:
 * 1. Mặc định: 11 file âm thanh foley thu âm thực tế phối lớp từ bộ CC0 1.0 (Kenney.nl).
 * 2. Tùy chỉnh trên máy: nút "Chọn file" cho từng mục (MP3 / M4A / WAV / AAC / OGG)
 *    lưu trong IndexedDB riêng (`mylife_custom_audio_db`), không đụng Vault hay Backup.
 */

import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { UiIcon } from '../../components/TftVisualIcons'
import type { QuestAugmentTier } from '../quest/questAugmentService'
import type { CustomSoundMeta, CustomSoundSlotId } from '../../services/customSoundStore'
import {
  getCustomSoundMetasSnapshot,
  getSoundPreferencesSnapshot,
  hydrateCustomSoundsFromDevice,
  playSoundEffect,
  resetCustomSoundForSlot,
  subscribeCustomSoundMetas,
  subscribeSoundPreferences,
  syncAmbientState,
  unlockSoundEngine,
  updateSoundPreferences,
  uploadCustomSoundForSlot,
  type SoundEffectName,
  type SoundPreferences,
} from '../../services/soundEngine'

interface SoundSlotSpec {
  readonly slotId: CustomSoundSlotId
  readonly label: string
  readonly effect?: SoundEffectName
  readonly tier?: QuestAugmentTier
}

const SOUND_SLOTS: readonly SoundSlotSpec[] = [
  { slotId: 'augmentOpen', label: 'Mở Lõi TFT', effect: 'augmentOpen' },
  { slotId: 'reroll', label: 'Roll Lõi (Xu & Bài)', effect: 'reroll' },
  { slotId: 'augmentLock', label: 'Chọn Lõi Kim Cương', effect: 'augmentLock', tier: 'prismatic' },
  { slotId: 'levelUp', label: 'Lên cấp Linh Thú', effect: 'levelUp' },
  { slotId: 'ping', label: 'Ping LMHT', effect: 'ping' },
  { slotId: 'pingMissing', label: 'Ping "?" LMHT', effect: 'pingMissing' },
  { slotId: 'cardSwipe', label: 'Vuốt thẻ bài', effect: 'cardSwipe' },
  { slotId: 'ambient', label: 'Nhạc nền Hextech' },
]

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function AppearanceSoundControls() {
  const [prefs, setPrefs] = useState<SoundPreferences>(getSoundPreferencesSnapshot)
  const [customMetas, setCustomMetas] = useState<
    Partial<Record<CustomSoundSlotId, CustomSoundMeta>>
  >(getCustomSoundMetasSnapshot)
  const [busySlot, setBusySlot] = useState<CustomSoundSlotId | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const pendingSlotRef = useRef<CustomSoundSlotId | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const unsubPrefs = subscribeSoundPreferences(setPrefs)
    const unsubMetas = subscribeCustomSoundMetas(setCustomMetas)
    void hydrateCustomSoundsFromDevice()
    return () => {
      unsubPrefs()
      unsubMetas()
    }
  }, [])

  const handleToggleSfx = (enabled: boolean) => {
    unlockSoundEngine()
    const next = updateSoundPreferences({ sfxEnabled: enabled })
    setPrefs(next)
    setErrorMessage(null)
    if (enabled) {
      playSoundEffect('topicSelect')
    }
  }

  const handleToggleAmbient = (enabled: boolean) => {
    unlockSoundEngine()
    setErrorMessage(null)
    const next = updateSoundPreferences({ ambientEnabled: enabled })
    setPrefs(next)
    if (!enabled) {
      setNotice('Đã tắt âm thanh nền.')
      return
    }
    syncAmbientState((outcome) => {
      setNotice(
        outcome.ok
          ? 'Đang phát âm thanh nền (tự tạm dừng khi khóa Vault).'
          : `Chưa phát được nhạc nền: ${outcome.reason ?? 'hãy bấm lại 1 lần nữa'}.`
      )
    })
  }

  const handlePreviewSlot = (slot: SoundSlotSpec) => {
    setErrorMessage(null)
    if (slot.slotId === 'ambient') {
      const nextEnabled = !prefs.ambientEnabled
      handleToggleAmbient(nextEnabled)
      return
    }
    if (!slot.effect) return
    playSoundEffect(slot.effect, {
      tier: slot.tier,
      forcePreview: true,
      onOutcome: (outcome) => {
        if (outcome.ok) {
          setNotice(`Đã phát: ${slot.label} ✓`)
        } else {
          setErrorMessage(
            `Không phát được ${slot.label}: ${outcome.reason ?? 'kiểm tra âm lượng máy'}.`
          )
        }
      },
    })
  }

  const handleRequestUpload = (slotId: CustomSoundSlotId) => {
    setErrorMessage(null)
    pendingSlotRef.current = slotId
    fileInputRef.current?.click()
  }

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    const slotId = pendingSlotRef.current
    pendingSlotRef.current = null
    if (!file || !slotId) return

    setBusySlot(slotId)
    setErrorMessage(null)
    setNotice(null)
    try {
      const meta = await uploadCustomSoundForSlot(slotId, file)
      const spec = SOUND_SLOTS.find((s) => s.slotId === slotId)
      setNotice(
        `Đã gắn "${meta.fileName}" (${formatFileSize(meta.sizeBytes)}) cho ${spec?.label ?? slotId}.`
      )
      if (spec?.effect) {
        playSoundEffect(spec.effect, { tier: spec.tier, forcePreview: true })
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Không thể gắn tệp âm thanh.'
      )
    } finally {
      setBusySlot(null)
    }
  }

  const handleResetSlot = async (slot: SoundSlotSpec) => {
    setBusySlot(slot.slotId)
    setErrorMessage(null)
    try {
      await resetCustomSoundForSlot(slot.slotId)
      setNotice(`Đã đưa "${slot.label}" về âm thanh foley CC0 mặc định.`)
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Không thể khôi phục âm thanh mặc định.'
      )
    } finally {
      setBusySlot(null)
    }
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
        <span className="phase-tag">CC0 + Tự gắn file</span>
      </div>
      <p className="card-description">
        Mặc định dùng hiệu ứng foley thu âm thực tế chuẩn CC0 (Kenney.nl). Bạn có
        thể chọn file MP3/M4A/WAV riêng trên máy cho từng mục để giống 100% tiếng
        game yêu thích.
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
          Âm thanh nền Hextech:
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

      {/* Interactive Soundboard + Per-Slot Custom Audio File Picker */}
      <div className="sound-preview-block">
        <span className="token-label" id="settings-sound-preview-label">
          Nghe thử &amp; Gắn tệp âm thanh riêng (lưu cục bộ trên máy):
        </span>

        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg"
          className="sr-only"
          aria-label="Chọn tệp âm thanh từ thiết bị"
          onChange={(e) => void handleFileChange(e)}
        />

        <div
          className="sound-slot-list"
          role="list"
          aria-labelledby="settings-sound-preview-label"
        >
          {SOUND_SLOTS.map((slot) => {
            const custom = customMetas[slot.slotId]
            const isBusy = busySlot === slot.slotId
            return (
              <div key={slot.slotId} className="sound-slot-row" role="listitem">
                <button
                  type="button"
                  className="sound-slot-play-btn"
                  onClick={() => handlePreviewSlot(slot)}
                  disabled={isBusy}
                >
                  <span className="sound-slot-play-icon" aria-hidden="true">
                    <UiIcon name="sparkles" size={14} />
                  </span>
                  <span className="sound-slot-copy">
                    <span className="sound-slot-title">{slot.label}</span>
                    <span
                      className={
                        custom
                          ? 'sound-slot-meta sound-slot-meta-custom'
                          : 'sound-slot-meta'
                      }
                    >
                      {custom
                        ? `Tự gắn: ${custom.fileName} (${formatFileSize(custom.sizeBytes)})`
                        : slot.slotId === 'ambient'
                          ? prefs.ambientEnabled
                            ? 'CC0 mặc định · Đang phát (bấm để dừng)'
                            : 'CC0 mặc định · Bấm để phát thử'
                          : 'Foley CC0 mặc định · Bấm nghe thử'}
                    </span>
                  </span>
                </button>

                <div className="sound-slot-actions">
                  <button
                    type="button"
                    className="sound-slot-action-btn"
                    disabled={isBusy}
                    onClick={() => handleRequestUpload(slot.slotId)}
                  >
                    {isBusy ? 'Đang lưu…' : 'Chọn file'}
                  </button>
                  {custom && (
                    <button
                      type="button"
                      className="sound-slot-reset-btn"
                      disabled={isBusy}
                      onClick={() => void handleResetSlot(slot)}
                    >
                      Mặc định
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        {errorMessage && (
          <div className="vault-error-banner" role="alert">
            {errorMessage}
          </div>
        )}
        {notice && (
          <div className="vault-info-banner" role="status">
            {notice}
          </div>
        )}

        <p className="bg-helper-note">
          Hỗ trợ MP3, M4A, WAV, AAC (tối đa 3 MB/hiệu ứng, 12 MB/nhạc nền). Tệp
          chỉ lưu cục bộ trên máy này, không gửi lên mạng và không làm nặng file
          sao lưu <code>.mylife.json</code>.
        </p>
      </div>
    </section>
  )
}

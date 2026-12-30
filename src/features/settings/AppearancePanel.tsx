/**
 * tbe / MyLife – Personal OS | Appearance, Background & Sound Settings Panel
 * Lazy-loaded from SettingsSection to keep the initial shell bundle slim.
 */

import { UiIcon } from '../../components/TftVisualIcons'
import {
  DEFAULT_BACKGROUND_PREFERENCES,
  type BackgroundPreferences,
} from '../../services/backgroundPreferences'
import { AppearanceBackgroundControls } from './AppearanceBackgroundControls'
import { AppearanceSoundControls } from './AppearanceSoundControls'
import {
  ACCENT_OPTIONS,
  type AccentChoice,
  type ThemeChoice,
} from './settingsConstants'

export interface AppearancePanelProps {
  theme: ThemeChoice
  setTheme: (t: ThemeChoice) => void
  accent: AccentChoice
  setAccent: (a: AccentChoice) => void
  background?: BackgroundPreferences
  setBackground?: (next: BackgroundPreferences) => void
  wallpaperDataUrl?: string | null
  onSaveWallpaper?: (dataUrl: string | null) => { ok: boolean; error?: string }
}

export function AppearancePanel({
  theme,
  setTheme,
  accent,
  setAccent,
  background,
  setBackground,
  wallpaperDataUrl,
  onSaveWallpaper,
}: AppearancePanelProps) {
  return (
    <div className="appearance-panel-stack">
      <section className="surface-card" aria-labelledby="appearance-heading">
        <div className="card-header">
          <h2 id="appearance-heading" className="card-title">
            Giao diện &amp; Màu sắc
          </h2>
        </div>
        <p className="card-description">
          Chọn chế độ sáng/tối và màu nhấn chủ đạo. Thay đổi có hiệu lực ngay lập tức.
        </p>

        {/* Theme mode selector */}
        <div className="token-control-group">
          <span className="token-label" id="settings-theme-label">
            Chế độ hiển thị:
          </span>
          <div
            className="accent-button-row"
            role="group"
            aria-labelledby="settings-theme-label"
          >
            <button
              type="button"
              className="accent-chip"
              aria-pressed={theme === 'dark'}
              onClick={() => setTheme('dark')}
            >
              <UiIcon name="moon" size={16} />
              <span>Tối (Hextech)</span>
            </button>
            <button
              type="button"
              className="accent-chip"
              aria-pressed={theme === 'light'}
              onClick={() => setTheme('light')}
            >
              <UiIcon name="sun" size={16} />
              <span>Sáng (Light)</span>
            </button>
          </div>
        </div>

        {/* Accent colour */}
        <div className="token-control-group">
          <span className="token-label" id="settings-accent-label">
            Màu nhấn chủ đạo:
          </span>
          <div
            className="accent-button-row"
            role="group"
            aria-labelledby="settings-accent-label"
          >
            {ACCENT_OPTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="accent-chip"
                aria-pressed={accent === item.id}
                onClick={() => setAccent(item.id)}
              >
                <span
                  className="accent-dot"
                  style={{ backgroundColor: item.swatch }}
                  aria-hidden="true"
                />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      {setBackground && onSaveWallpaper && (
        <AppearanceBackgroundControls
          background={background ?? DEFAULT_BACKGROUND_PREFERENCES}
          wallpaperDataUrl={wallpaperDataUrl ?? null}
          onChangeBackground={setBackground}
          onSaveWallpaper={onSaveWallpaper}
        />
      )}

      <AppearanceSoundControls />
    </div>
  )
}

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APPEARANCE_PREFERENCE_KEY } from '../src/services/appearancePreferences'
import {
  applyBackgroundPreferences,
  BACKGROUND_IMAGE_KEY,
  BACKGROUND_PREFERENCE_KEY,
  BACKGROUND_PRESETS,
  DEFAULT_BACKGROUND_PREFERENCES,
  detectActiveReadabilityPreset,
  isValidWallpaperDataUrl,
  normalizeBackgroundPreferences,
  parseBackgroundPreferences,
  readBackgroundPreferences,
  readCustomWallpaperDataUrl,
  resolveEffectiveBackgroundMode,
  sanitizeCollageWatermark,
  saveBackgroundPreferences,
  saveCustomWallpaperDataUrl,
} from '../src/services/backgroundPreferences'

function createMemoryStorage(options?: { failOnSet?: boolean }) {
  const store = new Map<string, string>()
  return {
    getItem(key: string) {
      return store.get(key) ?? null
    },
    setItem(key: string, value: string) {
      if (options?.failOnSet) {
        throw new Error('QuotaExceededError')
      }
      store.set(key, value)
    },
    removeItem(key: string) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
    dump() {
      return Object.fromEntries(store.entries())
    },
  }
}

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='

describe('Local background & custom wallpaper preferences', () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document

  beforeEach(() => {
    const storage = createMemoryStorage()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: storage },
    })

    const styleMap = new Map<string, string>()
    const dataset: Record<string, string> = {}
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        documentElement: {
          dataset,
          style: {
            setProperty(name: string, value: string) {
              styleMap.set(name, value)
            },
            removeProperty(name: string) {
              styleMap.delete(name)
            },
            getPropertyValue(name: string) {
              return styleMap.get(name) ?? ''
            },
          },
        },
      },
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow,
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: originalDocument,
    })
  })

  it('clamps numeric bounds and safely falls back on invalid inputs', () => {
    expect(
      normalizeBackgroundPreferences({
        mode: 'custom',
        dimPercent: 999,
        blurPx: -5,
        cardOpacityPercent: 10,
        position: 'top',
      })
    ).toEqual({
      mode: 'custom',
      dimPercent: 85,
      blurPx: 0,
      cardOpacityPercent: 55,
      position: 'top',
    })

    expect(parseBackgroundPreferences(null)).toEqual(DEFAULT_BACKGROUND_PREFERENCES)
    expect(parseBackgroundPreferences('{bad json')).toEqual(
      DEFAULT_BACKGROUND_PREFERENCES
    )
    expect(
      parseBackgroundPreferences(JSON.stringify({ version: 99, mode: 'collage' }))
    ).toEqual(DEFAULT_BACKGROUND_PREFERENCES)
  })

  it('strictly validates wallpaper data URLs and blocks SVG/script/oversized inputs', () => {
    expect(isValidWallpaperDataUrl(VALID_PNG_DATA_URL)).toBe(true)
    expect(
      isValidWallpaperDataUrl(
        'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='
      )
    ).toBe(true)

    expect(
      isValidWallpaperDataUrl('data:image/svg+xml;base64,PHN2Zy8+')
    ).toBe(false)
    expect(isValidWallpaperDataUrl('javascript:alert(1)')).toBe(false)
    expect(isValidWallpaperDataUrl('https://evil.example/bg.png')).toBe(false)
    expect(
      isValidWallpaperDataUrl(`data:image/jpeg;base64,${'A'.repeat(1_300_000)}`)
    ).toBe(false)
  })

  it('persists background prefs and wallpaper locally without touching appearance key', () => {
    const saved = saveBackgroundPreferences({
      mode: 'collage',
      dimPercent: 22,
      blurPx: 0,
      cardOpacityPercent: 64,
      position: 'top',
    })
    expect(saved).toBe(true)
    expect(readBackgroundPreferences()).toEqual({
      mode: 'collage',
      dimPercent: 22,
      blurPx: 0,
      cardOpacityPercent: 64,
      position: 'top',
    })

    const imgSave = saveCustomWallpaperDataUrl(VALID_PNG_DATA_URL)
    expect(imgSave.ok).toBe(true)
    expect(readCustomWallpaperDataUrl()).toBe(VALID_PNG_DATA_URL)

    expect(window.localStorage.getItem(BACKGROUND_PREFERENCE_KEY)).toBeTruthy()
    expect(window.localStorage.getItem(BACKGROUND_IMAGE_KEY)).toBe(
      VALID_PNG_DATA_URL
    )
    expect(window.localStorage.getItem(APPEARANCE_PREFERENCE_KEY)).toBeNull()

    const removed = saveCustomWallpaperDataUrl(null)
    expect(removed.ok).toBe(true)
    expect(readCustomWallpaperDataUrl()).toBeNull()
  })

  it('handles storage quota failures gracefully without throwing', () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: createMemoryStorage({ failOnSet: true }) },
    })

    const result = saveCustomWallpaperDataUrl(VALID_PNG_DATA_URL)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Bộ nhớ trình duyệt')
    expect(saveBackgroundPreferences(DEFAULT_BACKGROUND_PREFERENCES)).toBe(false)
  })

  it('applies CSS variables for custom/collage and cleans them up on hextech', () => {
    expect(
      resolveEffectiveBackgroundMode(
        { ...DEFAULT_BACKGROUND_PREFERENCES, mode: 'custom' },
        false
      )
    ).toBe('hextech')

    applyBackgroundPreferences(
      {
        mode: 'custom',
        dimPercent: 45,
        blurPx: 6,
        cardOpacityPercent: 74,
        position: 'top',
      },
      true
    )

    expect(document.documentElement.dataset.bgMode).toBe('custom')
    expect(
      document.documentElement.style.getPropertyValue('--card-glass-alpha')
    ).toBe('0.74')
    expect(
      document.documentElement.style.getPropertyValue('--wallpaper-dim')
    ).toBe('0.45')
    expect(
      document.documentElement.style.getPropertyValue('--wallpaper-blur')
    ).toBe('6px')
    expect(
      document.documentElement.style.getPropertyValue('--wallpaper-scale')
    ).toBe('1.05')
    expect(
      document.documentElement.style.getPropertyValue('--wallpaper-position')
    ).toBe('50% 14%')

    applyBackgroundPreferences(DEFAULT_BACKGROUND_PREFERENCES, true)
    expect(document.documentElement.dataset.bgMode).toBe('hextech')
    expect(
      document.documentElement.style.getPropertyValue('--card-glass-alpha')
    ).toBe('')
  })

  it('detects readability presets and sanitizes collage watermarks safely', () => {
    for (const preset of BACKGROUND_PRESETS) {
      expect(
        detectActiveReadabilityPreset({
          mode: 'custom',
          dimPercent: preset.dimPercent,
          blurPx: preset.blurPx,
          cardOpacityPercent: preset.cardOpacityPercent,
          position: 'center',
        })
      ).toBe(preset.id)
    }
    expect(
      detectActiveReadabilityPreset({
        mode: 'custom',
        dimPercent: 33,
        blurPx: 2,
        cardOpacityPercent: 77,
        position: 'center',
      })
    ).toBeNull()

    expect(sanitizeCollageWatermark(null)).toBe('TBE')
    expect(sanitizeCollageWatermark('   ')).toBe('TBE')
    expect(sanitizeCollageWatermark('Rikka <script> Takanashi')).toBe(
      'RIKKA SCRIPT TAK'
    )
    expect(sanitizeCollageWatermark('Minh Nhật')).toBe('MINH NHẬT')
  })
})

/**
 * MyLife – Personal OS | Local Background & Custom Wallpaper Preferences
 *
 * Lưu trữ độc lập trên từng thiết bị (localStorage) cho 3 chế độ nền:
 * - 'hextech' (mặc định): Bầu trời Arcane Hextech / Anime Daylight Sky.
 * - 'collage': Theme đồ họa vector Anime Collage (navy + nét đứt vàng + lưới ô ly nghiêng).
 * - 'custom': Ảnh nền tự chọn nén cục bộ trên máy (không đụng Vault schema hay Backup v1).
 */

export const BACKGROUND_PREFERENCE_KEY = 'mylife.background.v1'
export const BACKGROUND_IMAGE_KEY = 'mylife.background.image.v1'

const VERSION = 1

export type BackgroundMode = 'hextech' | 'collage' | 'custom'
export type WallpaperPosition = 'top' | 'center' | 'bottom'
export type BackgroundReadabilityPreset = 'showcase' | 'balanced' | 'comfort'

export interface BackgroundPreferences {
  mode: BackgroundMode
  /** Lớp phủ làm dịu nền (0..85%). */
  dimPercent: number
  /** Độ mờ nền (0..16px). */
  blurPx: number
  /** Độ đục thẻ kính phía trước (55..94%). */
  cardOpacityPercent: number
  /** Vị trí căn khung ảnh dọc/ngang. */
  position: WallpaperPosition
}

export interface BackgroundPresetSpec {
  readonly id: BackgroundReadabilityPreset
  readonly label: string
  readonly description: string
  readonly dimPercent: number
  readonly blurPx: number
  readonly cardOpacityPercent: number
}

export const BACKGROUND_PRESETS: readonly BackgroundPresetSpec[] = [
  {
    id: 'showcase',
    label: 'Khoe ảnh',
    description: 'Nền nổi bật tối đa, thẻ mỏng nhẹ',
    dimPercent: 22,
    blurPx: 0,
    cardOpacityPercent: 64,
  },
  {
    id: 'balanced',
    label: 'Cân bằng',
    description: 'Thấy rõ nhân vật, chữ vẫn sắc nét',
    dimPercent: 45,
    blurPx: 0,
    cardOpacityPercent: 74,
  },
  {
    id: 'comfort',
    label: 'Dịu mắt',
    description: 'Mờ nhẹ kiểu kính iOS, ưu tiên đọc chữ',
    dimPercent: 60,
    blurPx: 6,
    cardOpacityPercent: 84,
  },
] as const

export const DEFAULT_BACKGROUND_PREFERENCES: BackgroundPreferences = {
  mode: 'hextech',
  dimPercent: 45,
  blurPx: 0,
  cardOpacityPercent: 74,
  position: 'center',
}

const VALID_MODES = new Set<BackgroundMode>(['hextech', 'collage', 'custom'])
const VALID_POSITIONS = new Set<WallpaperPosition>(['top', 'center', 'bottom'])

const WALLPAPER_DATA_URL_REGEX =
  /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/
const MAX_WALLPAPER_DATA_URL_LENGTH = 1_250_000

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function normalizeBackgroundPreferences(
  input: Partial<BackgroundPreferences> | null | undefined
): BackgroundPreferences {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_BACKGROUND_PREFERENCES }
  }
  return {
    mode: VALID_MODES.has(input.mode as BackgroundMode)
      ? (input.mode as BackgroundMode)
      : DEFAULT_BACKGROUND_PREFERENCES.mode,
    dimPercent: clampInt(input.dimPercent, 0, 85, DEFAULT_BACKGROUND_PREFERENCES.dimPercent),
    blurPx: clampInt(input.blurPx, 0, 16, DEFAULT_BACKGROUND_PREFERENCES.blurPx),
    cardOpacityPercent: clampInt(
      input.cardOpacityPercent,
      55,
      94,
      DEFAULT_BACKGROUND_PREFERENCES.cardOpacityPercent
    ),
    position: VALID_POSITIONS.has(input.position as WallpaperPosition)
      ? (input.position as WallpaperPosition)
      : DEFAULT_BACKGROUND_PREFERENCES.position,
  }
}

export function parseBackgroundPreferences(raw: string | null): BackgroundPreferences {
  if (!raw) return { ...DEFAULT_BACKGROUND_PREFERENCES }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_BACKGROUND_PREFERENCES }
    }
    const record = parsed as Record<string, unknown>
    if (record.version !== VERSION) {
      return { ...DEFAULT_BACKGROUND_PREFERENCES }
    }
    return normalizeBackgroundPreferences({
      mode: record.mode as BackgroundMode,
      dimPercent: record.dimPercent as number,
      blurPx: record.blurPx as number,
      cardOpacityPercent: record.cardOpacityPercent as number,
      position: record.position as WallpaperPosition,
    })
  } catch {
    return { ...DEFAULT_BACKGROUND_PREFERENCES }
  }
}

export function isValidWallpaperDataUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 32 &&
    value.length <= MAX_WALLPAPER_DATA_URL_LENGTH &&
    WALLPAPER_DATA_URL_REGEX.test(value)
  )
}

export function readBackgroundPreferences(): BackgroundPreferences {
  try {
    return parseBackgroundPreferences(
      window.localStorage.getItem(BACKGROUND_PREFERENCE_KEY)
    )
  } catch {
    return { ...DEFAULT_BACKGROUND_PREFERENCES }
  }
}

export function saveBackgroundPreferences(value: BackgroundPreferences): boolean {
  const normalized = normalizeBackgroundPreferences(value)
  try {
    window.localStorage.setItem(
      BACKGROUND_PREFERENCE_KEY,
      JSON.stringify({ version: VERSION, ...normalized })
    )
    return true
  } catch {
    return false
  }
}

export function readCustomWallpaperDataUrl(): string | null {
  try {
    const raw = window.localStorage.getItem(BACKGROUND_IMAGE_KEY)
    return isValidWallpaperDataUrl(raw) ? raw : null
  } catch {
    return null
  }
}

export function saveCustomWallpaperDataUrl(
  dataUrl: string | null
): { ok: boolean; error?: string } {
  try {
    if (dataUrl === null) {
      window.localStorage.removeItem(BACKGROUND_IMAGE_KEY)
      return { ok: true }
    }
    if (!isValidWallpaperDataUrl(dataUrl)) {
      return {
        ok: false,
        error: 'Định dạng ảnh nền không hợp lệ hoặc vượt quá giới hạn dung lượng.',
      }
    }
    window.localStorage.setItem(BACKGROUND_IMAGE_KEY, dataUrl)
    return { ok: true }
  } catch {
    return {
      ok: false,
      error:
        'Bộ nhớ trình duyệt trên thiết bị đã đầy. Hãy chọn ảnh nhẹ hơn hoặc xóa ảnh nền cũ.',
    }
  }
}

export function resolveEffectiveBackgroundMode(
  prefs: BackgroundPreferences,
  hasCustomWallpaper: boolean
): BackgroundMode {
  if (prefs.mode === 'custom' && !hasCustomWallpaper) {
    return 'hextech'
  }
  return prefs.mode
}

export function detectActiveReadabilityPreset(
  prefs: BackgroundPreferences
): BackgroundReadabilityPreset | null {
  for (const preset of BACKGROUND_PRESETS) {
    if (
      prefs.dimPercent === preset.dimPercent &&
      prefs.blurPx === preset.blurPx &&
      prefs.cardOpacityPercent === preset.cardOpacityPercent
    ) {
      return preset.id
    }
  }
  return null
}

export function applyBackgroundPreferences(
  prefs: BackgroundPreferences,
  hasCustomWallpaper: boolean
): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  const normalized = normalizeBackgroundPreferences(prefs)
  const effectiveMode = resolveEffectiveBackgroundMode(normalized, hasCustomWallpaper)
  const root = document.documentElement

  root.dataset.bgMode = effectiveMode

  if (effectiveMode === 'hextech') {
    delete root.dataset.bgBlur
    root.style.removeProperty('--card-glass-alpha')
    root.style.removeProperty('--wallpaper-dim')
    root.style.removeProperty('--wallpaper-blur')
    root.style.removeProperty('--wallpaper-scale')
    root.style.removeProperty('--wallpaper-position')
    return
  }

  const cardAlpha = (normalized.cardOpacityPercent / 100).toFixed(2)
  const dimAlpha = (normalized.dimPercent / 100).toFixed(2)
  const positionCss =
    normalized.position === 'top'
      ? '50% 14%'
      : normalized.position === 'bottom'
        ? '50% 86%'
        : '50% 50%'

  root.dataset.bgBlur = normalized.blurPx > 0 ? 'on' : '0'
  root.style.setProperty('--card-glass-alpha', cardAlpha)
  root.style.setProperty('--wallpaper-dim', dimAlpha)
  root.style.setProperty('--wallpaper-blur', `${normalized.blurPx}px`)
  root.style.setProperty('--wallpaper-scale', normalized.blurPx > 0 ? '1.08' : '1')
  root.style.setProperty('--wallpaper-position', positionCss)
}

export function sanitizeCollageWatermark(displayName?: string | null): string {
  if (!displayName || typeof displayName !== 'string') return 'TBE'
  const cleaned = displayName
    .replace(/[<>"'`\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return 'TBE'
  return cleaned.slice(0, 16).toLocaleUpperCase('vi-VN')
}

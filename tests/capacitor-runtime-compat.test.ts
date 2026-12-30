import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyBackgroundPreferences,
  DEFAULT_BACKGROUND_PREFERENCES,
} from '../src/services/backgroundPreferences'
import {
  getPwaState,
  isNativeCapacitorScheme,
  registerMyLifeServiceWorker,
} from '../src/services/pwa/pwaService'
import {
  __resetSoundEngineForTests,
  playSoundEffect,
  preloadCoreSoundEffects,
} from '../src/services/soundEngine'
import {
  isStandalonePwaDisplay,
  resolveLeftEdgeSwipeZone,
} from '../src/utils/edgeSwipeBack'

describe('Capacitor iOS Runtime Compatibility, Audio Preload & Backdrop Blur', () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  const originalAudio = globalThis.Audio
  const originalNavigator = globalThis.navigator

  beforeEach(() => {
    __resetSoundEngineForTests()
  })

  afterEach(() => {
    __resetSoundEngineForTests()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: originalDocument,
    })
    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: originalAudio,
    })
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: originalNavigator,
    })
  })

  it('recognizes Capacitor native runtime in isStandalonePwaDisplay and unlocks full 0-76px bezel swipe zone', () => {
    const capacitorOriginWin = {
      location: { protocol: 'capacitor:', origin: 'capacitor://localhost' },
      navigator: {},
    } as unknown as Window
    expect(isStandalonePwaDisplay(capacitorOriginWin)).toBe(true)

    const ionicOriginWin = {
      location: { protocol: 'ionic:', origin: 'ionic://localhost' },
      navigator: {},
    } as unknown as Window
    expect(isStandalonePwaDisplay(ionicOriginWin)).toBe(true)

    const capacitorBridgeWin = {
      location: { protocol: 'https:', origin: 'https://localhost' },
      navigator: {},
      Capacitor: { isNativePlatform: () => true },
    } as unknown as Window
    expect(isStandalonePwaDisplay(capacitorBridgeWin)).toBe(true)

    const regularBrowserWin = {
      location: { protocol: 'https:', origin: 'https://example.com' },
      navigator: {},
      matchMedia: () => ({ matches: false }),
    } as unknown as Window
    expect(isStandalonePwaDisplay(regularBrowserWin)).toBe(false)

    const nativeZone = resolveLeftEdgeSwipeZone({
      shellLeftOffset: 0,
      isStandalonePwa: isStandalonePwaDisplay(capacitorOriginWin),
    })
    expect(nativeZone).toEqual({ minRelativeX: 0, maxRelativeX: 76 })
  })

  it('skips Service Worker registration cleanly on capacitor:// native scheme', async () => {
    const registerSpy = vi.fn()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        location: { protocol: 'capacitor:', origin: 'capacitor://localhost' },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        visibilityState: 'visible',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    })
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        onLine: true,
        serviceWorker: {
          register: registerSpy,
          addEventListener: vi.fn(),
        },
      },
    })

    expect(isNativeCapacitorScheme()).toBe(true)
    await registerMyLifeServiceWorker()
    expect(registerSpy).not.toHaveBeenCalled()
    expect(getPwaState().supported).toBe(false)
    expect(getPwaState().registered).toBe(false)
  })

  it('plays static /sounds/augment-open.wav on capacitor: protocol, supports warm preloading, and falls back gracefully', async () => {
    const instances: Array<{
      src: string
      paused: boolean
      ended: boolean
      volume: number
      currentTime: number
      preload: string
      load: ReturnType<typeof vi.fn>
      play: ReturnType<typeof vi.fn>
      pause: ReturnType<typeof vi.fn>
    }> = []
    let failStaticOnce = false

    class CapacitorFakeAudio {
      src: string
      paused = true
      ended = false
      volume = 1
      currentTime = 0
      preload = 'auto'
      load = vi.fn()
      pause = vi.fn(() => {
        this.paused = true
      })
      play = vi.fn(() => {
        if (failStaticOnce && this.src === '/sounds/augment-open.wav') {
          failStaticOnce = false
          return Promise.reject(new Error('Simulated WKWebView static load failure'))
        }
        this.paused = false
        return Promise.resolve()
      })
      constructor(src = '') {
        this.src = src
        instances.push(this)
      }
    }

    const storage = new Map<string, string>()
    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: CapacitorFakeAudio,
    })
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: { audioSession: { type: 'ambient' } },
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        location: { protocol: 'capacitor:', origin: 'capacitor://localhost' },
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, v),
          removeItem: (k: string) => storage.delete(k),
        },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    })

    // Warm preload initializes studio asset audio elements once
    preloadCoreSoundEffects()
    const preloadedAugmentOpen = instances.find(
      (el) => el.src === '/sounds/augment-open.wav'
    )
    expect(preloadedAugmentOpen).toBeDefined()
    expect(preloadedAugmentOpen?.load).toHaveBeenCalledTimes(1)

    let firstOutcome: { ok: boolean; reason?: string } | null = null
    expect(
      playSoundEffect('augmentOpen', {
        onOutcome: (res) => {
          firstOutcome = res
        },
      })
    ).toBe(true)
    await Promise.resolve()
    expect(firstOutcome).toEqual({ ok: true })
    expect(preloadedAugmentOpen?.play).toHaveBeenCalledTimes(1)

    // Simulate static playback rejection -> lazily synthesizes PCM WAV fallback and succeeds
    __resetSoundEngineForTests()
    instances.length = 0
    failStaticOnce = true

    let fallbackOutcome: { ok: boolean; reason?: string } | null = null
    expect(
      playSoundEffect('augmentOpen', {
        onOutcome: (res) => {
          fallbackOutcome = res
        },
      })
    ).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fallbackOutcome).toEqual({ ok: true })
    const usedPlayer = instances.find((el) => el.play.mock.calls.length >= 2)
    expect(usedPlayer).toBeDefined()
    expect(
      usedPlayer?.src.startsWith('blob:') ||
        usedPlayer?.src.startsWith('data:audio/wav;base64,')
    ).toBe(true)
  })

  it('sets data-bg-blur="0" at 0px blur, data-bg-blur="on" + --wallpaper-scale 1.08 when blurred, and cleans up in hextech', () => {
    const styleMap = new Map<string, string>()
    const dataset: Record<string, string> = {}
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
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

    // Zero blur -> data-bg-blur="0" and scale "1"
    applyBackgroundPreferences(
      {
        mode: 'custom',
        dimPercent: 40,
        blurPx: 0,
        cardOpacityPercent: 74,
        position: 'center',
      },
      true
    )
    expect(document.documentElement.dataset.bgMode).toBe('custom')
    expect(document.documentElement.dataset.bgBlur).toBe('0')
    expect(
      document.documentElement.style.getPropertyValue('--wallpaper-scale')
    ).toBe('1')

    // Positive blur -> data-bg-blur="on" and scale "1.08" (halo-free at up to 16px)
    applyBackgroundPreferences(
      {
        mode: 'custom',
        dimPercent: 55,
        blurPx: 16,
        cardOpacityPercent: 80,
        position: 'top',
      },
      true
    )
    expect(document.documentElement.dataset.bgBlur).toBe('on')
    expect(
      document.documentElement.style.getPropertyValue('--wallpaper-blur')
    ).toBe('16px')
    expect(
      document.documentElement.style.getPropertyValue('--wallpaper-scale')
    ).toBe('1.08')

    // Hextech mode removes data-bg-blur and wallpaper CSS vars
    applyBackgroundPreferences(DEFAULT_BACKGROUND_PREFERENCES, true)
    expect(document.documentElement.dataset.bgMode).toBe('hextech')
    expect(document.documentElement.dataset.bgBlur).toBeUndefined()
    expect(
      document.documentElement.style.getPropertyValue('--wallpaper-scale')
    ).toBe('')
  })
})

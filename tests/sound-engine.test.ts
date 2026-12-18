import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetSoundEngineForTests,
  DEFAULT_SOUND_PREFERENCES,
  getSoundPreferencesSnapshot,
  normalizeSoundPreferences,
  parseSoundPreferences,
  playSoundEffect,
  readSoundPreferences,
  saveSoundPreferences,
  setSoundVaultUnlocked,
  SOUND_PREFERENCE_KEY,
  updateSoundPreferences,
  type SoundEffectName,
} from '../src/services/soundEngine'

function createFakeAudioContextClass() {
  const createdOscillators: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = []
  const createdBuffers: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = []

  class FakeAudioParam {
    value = 0.01
    setValueAtTime = vi.fn()
    linearRampToValueAtTime = vi.fn()
    exponentialRampToValueAtTime = vi.fn()
    setTargetAtTime = vi.fn()
    cancelScheduledValues = vi.fn()
  }

  class FakeNode {
    connect = vi.fn()
    disconnect = vi.fn()
  }

  class FakeGainNode extends FakeNode {
    gain = new FakeAudioParam()
  }

  class FakeBiquadFilterNode extends FakeNode {
    type: BiquadFilterType = 'lowpass'
    frequency = new FakeAudioParam()
    Q = new FakeAudioParam()
  }

  class FakeOscillatorNode extends FakeNode {
    type: OscillatorType = 'sine'
    frequency = new FakeAudioParam()
    detune = new FakeAudioParam()
    start = vi.fn()
    stop = vi.fn()
    constructor() {
      super()
      createdOscillators.push(this)
    }
  }

  class FakeBufferSourceNode extends FakeNode {
    buffer: unknown = null
    start = vi.fn()
    stop = vi.fn()
    constructor() {
      super()
      createdBuffers.push(this)
    }
  }

  class FakeAudioContext {
    state: AudioContextState = 'running'
    currentTime = 1.0
    sampleRate = 44100
    destination = new FakeNode()
    resume = vi.fn().mockResolvedValue(undefined)
    createGain = () => new FakeGainNode()
    createOscillator = () => new FakeOscillatorNode()
    createBiquadFilter = () => new FakeBiquadFilterNode()
    createBufferSource = () => new FakeBufferSourceNode()
    createBuffer = (_channels: number, length: number, sampleRate: number) => ({
      sampleRate,
      getChannelData: () => new Float32Array(length),
    })
  }

  return { FakeAudioContext, createdOscillators, createdBuffers }
}

describe('Offline Web Audio Hextech & LMHT Sound Engine', () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document

  beforeEach(() => {
    __resetSoundEngineForTests()
    const storage = new Map<string, string>()
    const { FakeAudioContext } = createFakeAudioContextClass()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        AudioContext: FakeAudioContext,
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, v),
          removeItem: (k: string) => storage.delete(k),
        },
        setInterval: vi.fn(() => 42),
        clearInterval: vi.fn(),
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
  })

  it('normalizes and persists sound preferences safely', () => {
    expect(
      normalizeSoundPreferences({
        sfxEnabled: false,
        ambientEnabled: true,
        sfxVolume: 180,
        ambientVolume: -20,
      })
    ).toEqual({
      sfxEnabled: false,
      ambientEnabled: true,
      sfxVolume: 100,
      ambientVolume: 0,
    })

    expect(parseSoundPreferences(null)).toEqual(DEFAULT_SOUND_PREFERENCES)
    expect(parseSoundPreferences('{invalid')).toEqual(DEFAULT_SOUND_PREFERENCES)

    expect(
      saveSoundPreferences({
        sfxEnabled: true,
        ambientEnabled: true,
        sfxVolume: 82,
        ambientVolume: 44,
      })
    ).toBe(true)
    expect(window.localStorage.getItem(SOUND_PREFERENCE_KEY)).toBeTruthy()
    expect(readSoundPreferences()).toEqual({
      sfxEnabled: true,
      ambientEnabled: true,
      sfxVolume: 82,
      ambientVolume: 44,
    })
  })

  it('synthesizes all 9 TFT/LMHT sound effects and honors sfxEnabled & forcePreview', () => {
    const allEffects: SoundEffectName[] = [
      'augmentOpen',
      'reroll',
      'augmentLock',
      'levelUp',
      'ping',
      'pingMissing',
      'cardSwipe',
      'topicSelect',
      'questComplete',
    ]

    for (const effect of allEffects) {
      expect(playSoundEffect(effect, { tier: 'prismatic' })).toBe(true)
    }

    // Muting SFX stops normal triggers while preview buttons still work when explicitly clicked
    updateSoundPreferences({ sfxEnabled: false })
    expect(getSoundPreferencesSnapshot().sfxEnabled).toBe(false)
    expect(playSoundEffect('reroll')).toBe(false)
    expect(playSoundEffect('reroll', { forcePreview: true })).toBe(true)
  })

  it('starts ambient pad only when unlocked + enabled and stops cleanly on Vault lock', () => {
    updateSoundPreferences({ ambientEnabled: true, ambientVolume: 40 })
    // Vault still locked -> interval not started yet
    expect(window.setInterval).not.toHaveBeenCalled()

    setSoundVaultUnlocked(true)
    expect(window.setInterval).toHaveBeenCalledTimes(1)

    // Locking Vault cleans up ambient chime interval cleanly
    setSoundVaultUnlocked(false)
    expect(window.clearInterval).toHaveBeenCalledWith(42)
  })
})

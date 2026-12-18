import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetSoundEngineForTests,
  DEFAULT_SOUND_PREFERENCES,
  getSoundPreferencesSnapshot,
  normalizeSoundPreferences,
  parseSoundPreferences,
  playSoundEffect,
  primeSoundChannel,
  readSoundPreferences,
  saveSoundPreferences,
  setSoundVaultUnlocked,
  SOUND_PREFERENCE_KEY,
  synthesizeAmbientLoopWavBytes,
  synthesizeEffectWavBytes,
  updateSoundPreferences,
  type SoundEffectName,
} from '../src/services/soundEngine'

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.slice(offset, offset + length))
}

describe('iOS-Proof Offline PCM WAV TFT & LMHT Sound Engine', () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  const originalAudio = globalThis.Audio
  const originalNavigator = globalThis.navigator

  let createdAudioInstances: Array<{
    src: string
    loop: boolean
    paused: boolean
    volume: number
    currentTime: number
    preload: string
    play: ReturnType<typeof vi.fn>
    pause: ReturnType<typeof vi.fn>
  }> = []
  let fakeAudioSession: { type?: string }

  beforeEach(() => {
    __resetSoundEngineForTests()
    createdAudioInstances = []
    fakeAudioSession = { type: 'ambient' }

    class FakeAudio {
      src: string
      loop = false
      paused = true
      volume = 1
      currentTime = 0
      preload = 'auto'
      play = vi.fn(() => {
        this.paused = false
        return Promise.resolve()
      })
      pause = vi.fn(() => {
        this.paused = true
      })
      constructor(src = '') {
        this.src = src
        createdAudioInstances.push(this)
      }
    }

    const storage = new Map<string, string>()
    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: FakeAudio,
    })
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: { audioSession: fakeAudioSession },
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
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

  it('synthesizes valid non-silent 16-bit PCM WAV bytes for all 9 effects and 10s ambient loop', () => {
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
      const wav = synthesizeEffectWavBytes(effect, 'prismatic')
      expect(asciiAt(wav, 0, 4)).toBe('RIFF')
      expect(asciiAt(wav, 8, 4)).toBe('WAVE')
      expect(asciiAt(wav, 12, 4)).toBe('fmt ')
      expect(asciiAt(wav, 36, 4)).toBe('data')
      expect(wav.byteLength).toBeGreaterThan(4000)

      // Verify waveform actually has audible PCM energy (not all zeros!)
      const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
      let maxSample = 0
      for (let off = 44; off < Math.min(wav.byteLength - 2, 16000); off += 2) {
        const s = Math.abs(view.getInt16(off, true))
        if (s > maxSample) maxSample = s
      }
      expect(maxSample).toBeGreaterThan(8000)
    }

    const ambientWav = synthesizeAmbientLoopWavBytes()
    expect(asciiAt(ambientWav, 0, 4)).toBe('RIFF')
    expect(asciiAt(ambientWav, 8, 4)).toBe('WAVE')
    expect(ambientWav.byteLength).toBeGreaterThan(400_000)
  })

  it('requests iOS playback AudioSession, plays via HTML5 Audio, honors mute & forcePreview', async () => {
    primeSoundChannel()
    expect(fakeAudioSession.type).toBe('playback')

    let lastOutcome: { ok: boolean; reason?: string } | null = null
    expect(
      playSoundEffect('ping', {
        onOutcome: (res) => {
          lastOutcome = res
        },
      })
    ).toBe(true)
    await Promise.resolve()
    expect(lastOutcome).toEqual({ ok: true })
    expect(createdAudioInstances.some((el) => el.play.mock.calls.length > 0)).toBe(true)

    updateSoundPreferences({ sfxEnabled: false })
    expect(getSoundPreferencesSnapshot().sfxEnabled).toBe(false)
    expect(playSoundEffect('reroll')).toBe(false)
    expect(playSoundEffect('reroll', { forcePreview: true })).toBe(true)
  })

  it('loops ambient WAV only when Vault is unlocked and pauses immediately on lock', () => {
    updateSoundPreferences({ ambientEnabled: true, ambientVolume: 60 })
    // Vault locked -> ambient Audio not created/playing
    expect(createdAudioInstances.filter((el) => el.loop)).toHaveLength(0)

    setSoundVaultUnlocked(true)
    const ambientPlayers = createdAudioInstances.filter((el) => el.loop)
    expect(ambientPlayers).toHaveLength(1)
    expect(ambientPlayers[0].play).toHaveBeenCalledTimes(1)
    expect(ambientPlayers[0].paused).toBe(false)

    setSoundVaultUnlocked(false)
    expect(ambientPlayers[0].pause).toHaveBeenCalledTimes(1)
    expect(ambientPlayers[0].paused).toBe(true)
  })
})

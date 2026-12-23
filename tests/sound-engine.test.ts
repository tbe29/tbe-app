import fs from 'node:fs'
import path from 'node:path'
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteCustomSound,
  loadAllCustomSoundRecords,
  saveCustomSoundRecord,
  validateCustomAudioFile,
} from '../src/services/customSoundStore'
import {
  __resetSoundEngineForTests,
  DEFAULT_SOUND_ASSET_PATHS,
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

  it('ships all 11 studio-mastered CC0 WAV assets in public/sounds/ with valid RIFF headers', () => {
    const paths = Object.values(DEFAULT_SOUND_ASSET_PATHS)
    expect(paths.length).toBe(11)
    for (const relPath of paths) {
      const absPath = path.resolve('D:/MyLife/public', relPath.replace(/^\//, ''))
      expect(fs.existsSync(absPath), `Missing CC0 asset ${relPath}`).toBe(true)
      const bytes = new Uint8Array(fs.readFileSync(absPath))
      expect(asciiAt(bytes, 0, 4)).toBe('RIFF')
      expect(asciiAt(bytes, 8, 4)).toBe('WAVE')
      expect(bytes.byteLength).toBeGreaterThan(5000)
    }
  })

  it('validates custom audio files (incl. empty iOS MIME) and persists them in isolated IndexedDB', async () => {
    // iOS Files sometimes provides empty MIME type for .m4a/.mp3
    expect(
      validateCustomAudioFile({ name: 'tft-reroll.m4a', type: '', size: 42_000 }, 'reroll')
    ).toEqual({ ok: true, mimeType: 'audio/mp4' })

    expect(
      validateCustomAudioFile({ name: 'bad.svg', type: 'image/svg+xml', size: 500 }, 'ping').ok
    ).toBe(false)

    expect(
      validateCustomAudioFile({ name: 'huge.mp3', type: 'audio/mpeg', size: 4 * 1024 * 1024 }, 'reroll').ok
    ).toBe(false)

    // Ambient allows up to 12 MB
    expect(
      validateCustomAudioFile({ name: 'bgm.mp3', type: 'audio/mpeg', size: 6 * 1024 * 1024 }, 'ambient')
    ).toEqual({ ok: true, mimeType: 'audio/mpeg' })

    const origIdb = globalThis.indexedDB
    const testDb = `mylife_custom_audio_test_${Date.now()}_${Math.random().toString(36).slice(2)}`
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: fakeIndexedDB,
    })

    try {
      const sampleBytes = synthesizeEffectWavBytes('reroll')
      const saved = await saveCustomSoundRecord(
        {
          slotId: 'reroll',
          fileName: 'my-reroll.wav',
          mimeType: 'audio/wav',
          sizeBytes: sampleBytes.byteLength,
          updatedAt: '2026-12-24T01:55:00.000Z',
          data: sampleBytes.buffer.slice(0) as ArrayBuffer,
        },
        testDb
      )
      expect(saved.slotId).toBe('reroll')
      expect(saved.fileName).toBe('my-reroll.wav')

      const rows = await loadAllCustomSoundRecords(testDb)
      expect(rows).toHaveLength(1)
      expect(rows[0].fileName).toBe('my-reroll.wav')
      expect(rows[0].data.byteLength).toBe(sampleBytes.byteLength)

      await deleteCustomSound('reroll', testDb)
      expect(await loadAllCustomSoundRecords(testDb)).toHaveLength(0)
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: origIdb,
      })
    }
  })

  it('prefers static CC0 asset paths on https origins', () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        ...globalThis.window,
        location: { protocol: 'https:', origin: 'https://lucent-chebakia-a74962.netlify.app' },
      },
    })
    expect(playSoundEffect('reroll')).toBe(true)
    expect(createdAudioInstances.some((el) => el.src === '/sounds/reroll.wav')).toBe(true)

    expect(playSoundEffect('augmentLock', { tier: 'prismatic' })).toBe(true)
    expect(
      createdAudioInstances.some((el) => el.src === '/sounds/augment-lock-prismatic.wav')
    ).toBe(true)
  })
})

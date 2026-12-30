/**
 * tbe / MyLife – Personal OS | iOS-Proof Offline TFT & LMHT Sound Engine
 *
 * Thiết kế chuyên biệt cho iPhone Safari (kể cả khi đang bật nút gạt Im lặng) & Desktop:
 * - Tổng hợp sóng âm thanh 16-bit PCM WAV thuần TypeScript ngay trong RAM (0₫, 100% offline,
 *   không chứa file bản quyền bên thứ ba), chuẩn hóa âm lượng rõ nét cho loa điện thoại.
 * - Phát qua HTML5 `<audio>` + `navigator.audioSession.type = 'playback'` (iOS 17+) để đi
 *   vào kênh Media Playback thay vì bị iOS tắt tiếng theo công tắc chuông (Silent Switch).
 * - Có cơ chế `primeSoundChannel()` mở khóa kênh âm thanh đồng bộ ngay trong cú chạm đầu tiên
 *   để các hiệu ứng sau khi ghi IndexedDB (`levelUp`, `questComplete`, `ping`) vẫn vang rõ.
 * - Nhạc nền Hextech 10 giây nối vòng mượt (crossfade), tự dừng ngay khi khóa Vault / ẩn tab.
 */

import type { QuestAugmentTier } from '../features/quest/questAugmentService'
import {
  deleteCustomSound,
  loadAllCustomSoundRecords,
  saveCustomSoundFile,
  type CustomSoundMeta,
  type CustomSoundSlotId,
} from './customSoundStore'

export const DEFAULT_SOUND_ASSET_PATHS: Readonly<
  Record<SoundEffectName | 'augmentLockPrismatic' | 'ambient', string>
> = {
  augmentOpen: '/sounds/augment-open.wav',
  reroll: '/sounds/reroll.wav',
  augmentLock: '/sounds/augment-lock.wav',
  augmentLockPrismatic: '/sounds/augment-lock-prismatic.wav',
  levelUp: '/sounds/level-up.wav',
  ping: '/sounds/ping.wav',
  pingMissing: '/sounds/ping-missing.wav',
  cardSwipe: '/sounds/card-swipe.wav',
  topicSelect: '/sounds/topic-select.wav',
  questComplete: '/sounds/quest-complete.wav',
  ambient: '/sounds/ambient.wav',
}

export const SOUND_PREFERENCE_KEY = 'mylife.sound.v1'
const VERSION = 1
const SAMPLE_RATE = 22050

export type SoundEffectName =
  | 'augmentOpen'
  | 'reroll'
  | 'augmentLock'
  | 'levelUp'
  | 'ping'
  | 'pingMissing'
  | 'cardSwipe'
  | 'topicSelect'
  | 'questComplete'

export interface SoundPreferences {
  sfxEnabled: boolean
  ambientEnabled: boolean
  /** 0..100 */
  sfxVolume: number
  /** 0..100 */
  ambientVolume: number
}

export const DEFAULT_SOUND_PREFERENCES: SoundPreferences = {
  sfxEnabled: true,
  ambientEnabled: false,
  sfxVolume: 85,
  ambientVolume: 55,
}

export interface PlaySoundResult {
  readonly ok: boolean
  readonly reason?: string
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function normalizeSoundPreferences(
  input: Partial<SoundPreferences> | null | undefined
): SoundPreferences {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_SOUND_PREFERENCES }
  }
  return {
    sfxEnabled:
      typeof input.sfxEnabled === 'boolean'
        ? input.sfxEnabled
        : DEFAULT_SOUND_PREFERENCES.sfxEnabled,
    ambientEnabled:
      typeof input.ambientEnabled === 'boolean'
        ? input.ambientEnabled
        : DEFAULT_SOUND_PREFERENCES.ambientEnabled,
    sfxVolume: clampInt(input.sfxVolume, 0, 100, DEFAULT_SOUND_PREFERENCES.sfxVolume),
    ambientVolume: clampInt(
      input.ambientVolume,
      0,
      100,
      DEFAULT_SOUND_PREFERENCES.ambientVolume
    ),
  }
}

export function parseSoundPreferences(raw: string | null): SoundPreferences {
  if (!raw) return { ...DEFAULT_SOUND_PREFERENCES }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_SOUND_PREFERENCES }
    }
    const record = parsed as Record<string, unknown>
    if (record.version !== VERSION) {
      return { ...DEFAULT_SOUND_PREFERENCES }
    }
    return normalizeSoundPreferences({
      sfxEnabled: record.sfxEnabled as boolean,
      ambientEnabled: record.ambientEnabled as boolean,
      sfxVolume: record.sfxVolume as number,
      ambientVolume: record.ambientVolume as number,
    })
  } catch {
    return { ...DEFAULT_SOUND_PREFERENCES }
  }
}

export function readSoundPreferences(): SoundPreferences {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_SOUND_PREFERENCES }
    }
    return parseSoundPreferences(window.localStorage.getItem(SOUND_PREFERENCE_KEY))
  } catch {
    return { ...DEFAULT_SOUND_PREFERENCES }
  }
}

export function saveSoundPreferences(prefs: SoundPreferences): boolean {
  const normalized = normalizeSoundPreferences(prefs)
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false
    window.localStorage.setItem(
      SOUND_PREFERENCE_KEY,
      JSON.stringify({ version: VERSION, ...normalized })
    )
    return true
  } catch {
    return false
  }
}

// ── Pure TypeScript 16-bit PCM WAV Synthesizer ───────────────────────────────

function encodeMonoWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const numSamples = samples.length
  const dataBytes = numSamples * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i))
    }
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // Linear PCM
  view.setUint16(22, 1, true) // Mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // Byte rate
  view.setUint16(32, 2, true) // Block align
  view.setUint16(34, 16, true) // Bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)

  let offset = 44
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, Math.round(clamped * 32767), true)
    offset += 2
  }

  return new Uint8Array(buffer)
}

function normalizePeak(samples: Float32Array, targetPeak = 0.88): void {
  let maxAbs = 0
  for (let i = 0; i < samples.length; i += 1) {
    const a = Math.abs(samples[i])
    if (a > maxAbs) maxAbs = a
  }
  if (maxAbs < 0.0001) return
  const scale = targetPeak / maxAbs
  for (let i = 0; i < samples.length; i += 1) {
    // Gentle soft-clip warmth + peak normalization
    samples[i] = Math.tanh(samples[i] * scale * 1.08) * targetPeak
  }
}

function addEchoTail(samples: Float32Array, delaySec: number, decay: number): void {
  const delaySamples = Math.max(1, Math.round(delaySec * SAMPLE_RATE))
  for (let i = delaySamples; i < samples.length; i += 1) {
    samples[i] += samples[i - delaySamples] * decay
  }
}

function waveSample(
  phase: number,
  shape: 'sine' | 'triangle' | 'saw' | 'bell'
): number {
  if (shape === 'sine') return Math.sin(phase)
  if (shape === 'triangle') {
    const t = (phase / (2 * Math.PI)) % 1
    const wrapped = t < 0 ? t + 1 : t
    return 4 * Math.abs(wrapped - 0.5) - 1
  }
  if (shape === 'saw') {
    const t = (phase / (2 * Math.PI)) % 1
    const wrapped = t < 0 ? t + 1 : t
    return 2 * wrapped - 1
  }
  // Crystalline Hextech bell harmonic mix (fundamental + 2x + 2.98x bright partial)
  return (
    Math.sin(phase) * 0.65 +
    Math.sin(phase * 2.0) * 0.24 +
    Math.sin(phase * 2.985) * 0.11
  )
}

function addTone(
  buf: Float32Array,
  opts: {
    startSec: number
    durationSec: number
    freqStart: number
    freqEnd?: number
    amp: number
    shape: 'sine' | 'triangle' | 'saw' | 'bell'
    attackSec?: number
    decayPower?: number
  }
): void {
  const startIdx = Math.max(0, Math.floor(opts.startSec * SAMPLE_RATE))
  const len = Math.max(1, Math.floor(opts.durationSec * SAMPLE_RATE))
  const endIdx = Math.min(buf.length, startIdx + len)
  const attackSec = opts.attackSec ?? 0.006
  const decayPower = opts.decayPower ?? 2.2
  const f0 = opts.freqStart
  const f1 = opts.freqEnd ?? f0
  let phase = 0

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE
    const progress = t / opts.durationSec
    const freq = f0 * Math.pow(Math.max(20, f1) / Math.max(20, f0), progress)
    phase += (2 * Math.PI * freq) / SAMPLE_RATE

    const attackEnv = t < attackSec ? t / Math.max(0.0005, attackSec) : 1
    const decayEnv = Math.pow(Math.max(0, 1 - progress), decayPower)
    buf[i] += waveSample(phase, opts.shape) * opts.amp * attackEnv * decayEnv
  }
}

/** Deterministic PRNG for crisp reproducible metallic noise transients. */
function makePrng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return (s / 0xffffffff) * 2 - 1
  }
}

function addFilteredNoiseBurst(
  buf: Float32Array,
  opts: {
    startSec: number
    durationSec: number
    amp: number
    cutoffStart: number
    cutoffEnd: number
    seed: number
  }
): void {
  const rand = makePrng(opts.seed)
  const startIdx = Math.max(0, Math.floor(opts.startSec * SAMPLE_RATE))
  const len = Math.max(1, Math.floor(opts.durationSec * SAMPLE_RATE))
  const endIdx = Math.min(buf.length, startIdx + len)
  let lp = 0
  let hpPrev = 0

  for (let i = startIdx; i < endIdx; i += 1) {
    const progress = (i - startIdx) / len
    const cutoff =
      opts.cutoffStart + (opts.cutoffEnd - opts.cutoffStart) * progress
    const alpha = Math.min(0.95, Math.max(0.04, (2 * Math.PI * cutoff) / SAMPLE_RATE))
    const white = rand()
    lp += alpha * (white - lp)
    const band = lp - hpPrev * 0.65
    hpPrev = lp

    const env = Math.sin(Math.min(1, progress) * Math.PI) * Math.pow(1 - progress, 1.3)
    buf[i] += band * opts.amp * env
  }
}

export function synthesizeEffectWavBytes(
  name: SoundEffectName,
  tier: QuestAugmentTier = 'gold'
): Uint8Array {
  let durationSec = 0.65
  if (name === 'augmentOpen') durationSec = 0.8
  else if (name === 'reroll') durationSec = 0.48
  else if (name === 'augmentLock') durationSec = 0.95
  else if (name === 'levelUp') durationSec = 1.3
  else if (name === 'ping') durationSec = 0.68
  else if (name === 'pingMissing') durationSec = 0.62
  else if (name === 'cardSwipe') durationSec = 0.16
  else if (name === 'topicSelect') durationSec = 0.22
  else if (name === 'questComplete') durationSec = 0.8

  const buf = new Float32Array(Math.floor(durationSec * SAMPLE_RATE))

  switch (name) {
    case 'augmentOpen': {
      // Hextech Augment offer swell: warm rising fifth + crystalline arpeggio
      addTone(buf, {
        startSec: 0,
        durationSec: 0.4,
        freqStart: 293.66, // D4 (audible on iPhone speakers!)
        freqEnd: 440.0, // A4
        amp: 0.28,
        shape: 'triangle',
        attackSec: 0.05,
        decayPower: 1.8,
      })
      const notes = [587.33, 739.99, 880.0, 1174.66] // D5 F#5 A5 D6
      notes.forEach((f, idx) => {
        addTone(buf, {
          startSec: 0.025 + idx * 0.055,
          durationSec: 0.45,
          freqStart: f,
          amp: 0.36 - idx * 0.03,
          shape: 'bell',
          attackSec: 0.005,
          decayPower: 2.3,
        })
      })
      addFilteredNoiseBurst(buf, {
        startSec: 0.01,
        durationSec: 0.26,
        amp: 0.18,
        cutoffStart: 1800,
        cutoffEnd: 4800,
        seed: 101,
      })
      addEchoTail(buf, 0.11, 0.28)
      break
    }

    case 'reroll': {
      // TFT Reroll: crisp brass latch clack -> 3-tick mechanical gear ratchet -> crystal pop
      addFilteredNoiseBurst(buf, {
        startSec: 0,
        durationSec: 0.045,
        amp: 0.55,
        cutoffStart: 3200,
        cutoffEnd: 1500,
        seed: 202,
      })
      addTone(buf, {
        startSec: 0,
        durationSec: 0.055,
        freqStart: 980,
        freqEnd: 340,
        amp: 0.52,
        shape: 'triangle',
        attackSec: 0.002,
        decayPower: 2.0,
      })
      ;[1280, 1620, 2040].forEach((f, idx) => {
        addTone(buf, {
          startSec: 0.035 + idx * 0.032,
          durationSec: 0.032,
          freqStart: f,
          freqEnd: f * 0.62,
          amp: 0.34,
          shape: 'saw',
          attackSec: 0.001,
          decayPower: 2.4,
        })
      })
      addFilteredNoiseBurst(buf, {
        startSec: 0.035,
        durationSec: 0.13,
        amp: 0.32,
        cutoffStart: 1100,
        cutoffEnd: 3800,
        seed: 209,
      })
      addTone(buf, {
        startSec: 0.14,
        durationSec: 0.28,
        freqStart: 880,
        amp: 0.38,
        shape: 'bell',
        attackSec: 0.004,
      })
      addTone(buf, {
        startSec: 0.175,
        durationSec: 0.28,
        freqStart: 1318.51,
        amp: 0.42,
        shape: 'bell',
        attackSec: 0.004,
      })
      addEchoTail(buf, 0.08, 0.22)
      break
    }

    case 'augmentLock': {
      // TFT Augment Lock: punchy phone-audible thump + crystal snap + tier chord
      addTone(buf, {
        startSec: 0,
        durationSec: 0.2,
        freqStart: 220,
        freqEnd: 78,
        amp: 0.62,
        shape: 'triangle',
        attackSec: 0.003,
        decayPower: 2.2,
      })
      addFilteredNoiseBurst(buf, {
        startSec: 0,
        durationSec: 0.08,
        amp: 0.42,
        cutoffStart: 3600,
        cutoffEnd: 1100,
        seed: 303,
      })
      const chordByTier: Record<QuestAugmentTier, number[]> = {
        silver: [523.25, 659.25, 783.99, 1046.5],
        gold: [587.33, 739.99, 880.0, 1174.66],
        prismatic: [587.33, 739.99, 880.0, 1108.73, 1479.98, 2217.46],
      }
      chordByTier[tier].forEach((f, idx) => {
        addTone(buf, {
          startSec: 0.015 + idx * 0.026,
          durationSec: 0.68,
          freqStart: f,
          amp: 0.34 - idx * 0.025,
          shape: 'bell',
          attackSec: 0.004,
          decayPower: 2.1,
        })
      })
      addEchoTail(buf, 0.12, 0.32)
      break
    }

    case 'levelUp': {
      // TFT Tactician Level-Up radiant ascending fanfare + golden chimes
      addTone(buf, {
        startSec: 0,
        durationSec: 0.55,
        freqStart: 261.63, // C4 warm base
        amp: 0.32,
        shape: 'triangle',
        attackSec: 0.02,
      })
      addTone(buf, {
        startSec: 0.2,
        durationSec: 0.65,
        freqStart: 392.0, // G4
        amp: 0.3,
        shape: 'triangle',
        attackSec: 0.02,
      })
      const fanfare = [523.25, 659.25, 783.99, 987.77, 1046.5, 1318.51, 1567.98]
      fanfare.forEach((f, idx) => {
        const isClimax = idx >= fanfare.length - 2
        addTone(buf, {
          startSec: idx * 0.072,
          durationSec: isClimax ? 0.72 : 0.36,
          freqStart: f,
          amp: isClimax ? 0.42 : 0.3,
          shape: 'bell',
          attackSec: 0.004,
          decayPower: isClimax ? 2.0 : 2.5,
        })
      })
      ;[2093.0, 2637.02, 3135.96].forEach((f, idx) => {
        addTone(buf, {
          startSec: 0.44 + idx * 0.08,
          durationSec: 0.5,
          freqStart: f,
          amp: 0.2,
          shape: 'sine',
          attackSec: 0.003,
          decayPower: 2.6,
        })
      })
      addEchoTail(buf, 0.13, 0.34)
      break
    }

    case 'ping': {
      // Iconic LMHT Crystal Sonar Ping (crisp resonant 2-pulse bell sonar)
      addTone(buf, {
        startSec: 0,
        durationSec: 0.34,
        freqStart: 1318.51, // E6
        amp: 0.55,
        shape: 'bell',
        attackSec: 0.002,
        decayPower: 2.5,
      })
      addTone(buf, {
        startSec: 0,
        durationSec: 0.24,
        freqStart: 1975.53, // B6 metallic sonar overtone
        amp: 0.3,
        shape: 'sine',
        attackSec: 0.002,
        decayPower: 2.8,
      })
      // Resonant second echo pulse (+92ms)
      addTone(buf, {
        startSec: 0.092,
        durationSec: 0.44,
        freqStart: 1760.0, // A6
        amp: 0.46,
        shape: 'bell',
        attackSec: 0.003,
        decayPower: 2.2,
      })
      addTone(buf, {
        startSec: 0.092,
        durationSec: 0.32,
        freqStart: 2637.02, // E7 crystal halo
        amp: 0.24,
        shape: 'sine',
        attackSec: 0.003,
        decayPower: 2.6,
      })
      addEchoTail(buf, 0.11, 0.3)
      break
    }

    case 'pingMissing': {
      // Iconic LMHT "?" Missing Ping (rising inquisitive dual-tone sonar)
      addTone(buf, {
        startSec: 0,
        durationSec: 0.12,
        freqStart: 987.77, // B5
        freqEnd: 1244.51, // D#6
        amp: 0.52,
        shape: 'sine',
        attackSec: 0.003,
        decayPower: 1.8,
      })
      addTone(buf, {
        startSec: 0.1,
        durationSec: 0.42,
        freqStart: 1479.98, // F#6 inquisitive peak
        freqEnd: 1661.22, // slight upward question bend
        amp: 0.52,
        shape: 'bell',
        attackSec: 0.003,
        decayPower: 2.2,
      })
      addEchoTail(buf, 0.1, 0.28)
      break
    }

    case 'cardSwipe': {
      addFilteredNoiseBurst(buf, {
        startSec: 0,
        durationSec: 0.11,
        amp: 0.48,
        cutoffStart: 1200,
        cutoffEnd: 3400,
        seed: 707,
      })
      addTone(buf, {
        startSec: 0,
        durationSec: 0.055,
        freqStart: 560,
        freqEnd: 280,
        amp: 0.32,
        shape: 'sine',
        attackSec: 0.003,
      })
      break
    }

    case 'topicSelect': {
      addTone(buf, {
        startSec: 0,
        durationSec: 0.09,
        freqStart: 820,
        freqEnd: 1240,
        amp: 0.4,
        shape: 'triangle',
        attackSec: 0.003,
      })
      addTone(buf, {
        startSec: 0.02,
        durationSec: 0.18,
        freqStart: 1318.51,
        amp: 0.34,
        shape: 'bell',
        attackSec: 0.003,
      })
      break
    }

    case 'questComplete': {
      addTone(buf, {
        startSec: 0,
        durationSec: 0.3,
        freqStart: 659.25,
        amp: 0.35,
        shape: 'bell',
        attackSec: 0.004,
      })
      addTone(buf, {
        startSec: 0.068,
        durationSec: 0.34,
        freqStart: 880.0,
        amp: 0.38,
        shape: 'bell',
        attackSec: 0.004,
      })
      addTone(buf, {
        startSec: 0.135,
        durationSec: 0.52,
        freqStart: 1318.51,
        amp: 0.48,
        shape: 'bell',
        attackSec: 0.004,
      })
      addTone(buf, {
        startSec: 0.14,
        durationSec: 0.36,
        freqStart: 2637.02,
        amp: 0.22,
        shape: 'sine',
        attackSec: 0.003,
      })
      addEchoTail(buf, 0.11, 0.3)
      break
    }
  }

  normalizePeak(buf, name === 'cardSwipe' ? 0.65 : 0.88)
  return encodeMonoWav(buf, SAMPLE_RATE)
}

/** Synthesize a seamless 10-second Arcane Hextech Night Sky ambient loop (speaker-friendly). */
export function synthesizeAmbientLoopWavBytes(): Uint8Array {
  const durationSec = 10.0
  const len = Math.floor(durationSec * SAMPLE_RATE)
  const buf = new Float32Array(len)

  // Seamless integer-cycle frequencies over 10s (every partial completes exact cycles -> zero loop click!)
  const padVoices: ReadonlyArray<{ freq: number; amp: number; lfoCycles: number }> = [
    { freq: 293.6, amp: 0.28, lfoCycles: 1 }, // D4
    { freq: 349.2, amp: 0.18, lfoCycles: 2 }, // F4
    { freq: 440.0, amp: 0.22, lfoCycles: 1 }, // A4
    { freq: 523.2, amp: 0.15, lfoCycles: 2 }, // C5
    { freq: 659.2, amp: 0.1, lfoCycles: 3 },  // E5
  ]

  for (let i = 0; i < len; i += 1) {
    const t = i / SAMPLE_RATE
    let sum = 0
    for (const v of padVoices) {
      const lfo = 0.72 + 0.28 * Math.sin((2 * Math.PI * v.lfoCycles * t) / durationSec)
      sum += Math.sin(2 * Math.PI * v.freq * t) * v.amp * lfo
    }
    buf[i] = sum
  }

  // Gentle Arcane music-box crystal chimes spaced across the 10-second sky
  const chimes: ReadonlyArray<{ start: number; freq: number }> = [
    { start: 0.8, freq: 880.0 },
    { start: 3.2, freq: 1046.5 },
    { start: 5.8, freq: 1174.66 },
    { start: 8.1, freq: 659.25 },
  ]
  for (const chime of chimes) {
    addTone(buf, {
      startSec: chime.start,
      durationSec: 1.5,
      freqStart: chime.freq,
      amp: 0.2,
      shape: 'bell',
      attackSec: 0.02,
      decayPower: 2.4,
    })
  }

  addEchoTail(buf, 0.24, 0.25)
  normalizePeak(buf, 0.72)
  return encodeMonoWav(buf, SAMPLE_RATE)
}

/** Tiny 10ms silent WAV used to unlock iOS Safari Playback Audio Session on first tap. */
function synthesizeSilentUnlockWavBytes(): Uint8Array {
  return encodeMonoWav(new Float32Array(220), SAMPLE_RATE)
}

// ── Playback Engine Singleton ────────────────────────────────────────────────

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: {
    type?: 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record'
  }
}

const wavUrlCache = new Map<string, string>()
const customSoundUrlMap = new Map<CustomSoundSlotId, string>()
const preloadedSfxMap = new Map<string, HTMLAudioElement>()
const assignedAudioSrcMap = new WeakMap<HTMLAudioElement, string>()
let coreSfxPreloaded = false
let customSoundMetas: Partial<Record<CustomSoundSlotId, CustomSoundMeta>> = {}
let customSoundsHydrated = false
let silentUnlockUrl: string | null = null
let sfxPool: HTMLAudioElement[] = []
let sfxPoolCursor = 0
let ambientAudioEl: HTMLAudioElement | null = null
let cachedPrefs: SoundPreferences | null = null
let isVaultUnlockedForAmbient = false
let lifecycleHookInstalled = false

const prefListeners = new Set<(prefs: SoundPreferences) => void>()
const customMetaListeners = new Set<
  (metas: Partial<Record<CustomSoundSlotId, CustomSoundMeta>>) => void
>()

function emitCustomSoundMetas(): void {
  const copy = { ...customSoundMetas }
  for (const listener of customMetaListeners) {
    listener(copy)
  }
}

export function getCustomSoundMetasSnapshot(): Partial<
  Record<CustomSoundSlotId, CustomSoundMeta>
> {
  return { ...customSoundMetas }
}

export function subscribeCustomSoundMetas(
  listener: (metas: Partial<Record<CustomSoundSlotId, CustomSoundMeta>>) => void
): () => void {
  customMetaListeners.add(listener)
  return () => {
    customMetaListeners.delete(listener)
  }
}

function revokeBlobUrl(url: string | undefined): void {
  if (url && url.startsWith('blob:') && typeof URL !== 'undefined' && URL.revokeObjectURL) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      // Ignore revoke errors
    }
  }
}

function arrayBufferToAudioUrl(data: ArrayBuffer, mimeType: string): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    return URL.createObjectURL(new Blob([data], { type: mimeType }))
  }
  const bytes = new Uint8Array(data)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return `data:${mimeType};base64,${btoa(binary)}`
}

/** Tải danh sách tệp âm thanh tự gắn từ IndexedDB cục bộ vào bộ nhớ RAM. */
export async function hydrateCustomSoundsFromDevice(): Promise<
  Partial<Record<CustomSoundSlotId, CustomSoundMeta>>
> {
  if (customSoundsHydrated) return getCustomSoundMetasSnapshot()
  customSoundsHydrated = true
  try {
    const records = await loadAllCustomSoundRecords()
    const nextMetas: Partial<Record<CustomSoundSlotId, CustomSoundMeta>> = {}
    for (const rec of records) {
      revokeBlobUrl(customSoundUrlMap.get(rec.slotId))
      customSoundUrlMap.set(rec.slotId, arrayBufferToAudioUrl(rec.data, rec.mimeType))
      invalidatePreloadedSlot(rec.slotId)
      nextMetas[rec.slotId] = {
        slotId: rec.slotId,
        fileName: rec.fileName,
        mimeType: rec.mimeType,
        sizeBytes: rec.sizeBytes,
        updatedAt: rec.updatedAt,
      }
    }
    customSoundMetas = nextMetas
    emitCustomSoundMetas()
    if (customSoundUrlMap.has('ambient') && ambientAudioEl) {
      reloadAmbientSource()
    }
  } catch {
    // Keep CC0 defaults if IndexedDB is unavailable
  }
  return getCustomSoundMetasSnapshot()
}

export async function uploadCustomSoundForSlot(
  slotId: CustomSoundSlotId,
  file: File
): Promise<CustomSoundMeta> {
  const { meta, record } = await saveCustomSoundFile(slotId, file)
  revokeBlobUrl(customSoundUrlMap.get(slotId))
  customSoundUrlMap.set(slotId, arrayBufferToAudioUrl(record.data, record.mimeType))
  invalidatePreloadedSlot(slotId)
  customSoundMetas = { ...customSoundMetas, [slotId]: meta }
  customSoundsHydrated = true
  emitCustomSoundMetas()
  if (slotId === 'ambient') {
    reloadAmbientSource()
  }
  return meta
}

export async function resetCustomSoundForSlot(
  slotId: CustomSoundSlotId
): Promise<void> {
  await deleteCustomSound(slotId)
  revokeBlobUrl(customSoundUrlMap.get(slotId))
  customSoundUrlMap.delete(slotId)
  invalidatePreloadedSlot(slotId)
  const next = { ...customSoundMetas }
  delete next[slotId]
  customSoundMetas = next
  emitCustomSoundMetas()
  if (slotId === 'ambient') {
    reloadAmbientSource()
  }
}

function reloadAmbientSource(): void {
  const wasPlaying = Boolean(ambientAudioEl && !ambientAudioEl.paused)
  pauseAmbientAudio()
  ambientAudioEl = null
  if (wasPlaying || getActivePrefs().ambientEnabled) {
    syncAmbientState()
  }
}

function getActivePrefs(): SoundPreferences {
  if (!cachedPrefs) {
    cachedPrefs = readSoundPreferences()
  }
  return cachedPrefs
}

export function getSoundPreferencesSnapshot(): SoundPreferences {
  return { ...getActivePrefs() }
}

export function subscribeSoundPreferences(
  listener: (prefs: SoundPreferences) => void
): () => void {
  prefListeners.add(listener)
  return () => {
    prefListeners.delete(listener)
  }
}

export function updateSoundPreferences(next: Partial<SoundPreferences>): SoundPreferences {
  const merged = normalizeSoundPreferences({ ...getActivePrefs(), ...next })
  cachedPrefs = merged
  saveSoundPreferences(merged)
  for (const listener of prefListeners) {
    listener({ ...merged })
  }
  syncAmbientState()
  return { ...merged }
}

/** Switch iOS 17+ Safari AudioSession to 'playback' so audio plays even when Silent Switch is ON. */
function requestIosPlaybackAudioSession(): void {
  if (typeof navigator === 'undefined') return
  try {
    const nav = navigator as NavigatorWithAudioSession
    if (nav.audioSession && nav.audioSession.type !== 'playback') {
      nav.audioSession.type = 'playback'
    }
  } catch {
    // Ignore on browsers without navigator.audioSession
  }
}

function bytesToAudioUrl(bytes: Uint8Array): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return URL.createObjectURL(new Blob([copy], { type: 'audio/wav' }))
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return `data:audio/wav;base64,${btoa(binary)}`
}

function getEffectWavUrl(name: SoundEffectName, tier: QuestAugmentTier = 'gold'): string {
  const key = name === 'augmentLock' ? `${name}:${tier}` : name
  const cached = wavUrlCache.get(key)
  if (cached) return cached
  const url = bytesToAudioUrl(synthesizeEffectWavBytes(name, tier))
  wavUrlCache.set(key, url)
  return url
}

function getAmbientWavUrl(): string {
  const cached = wavUrlCache.get('__ambient__')
  if (cached) return cached
  const url = bytesToAudioUrl(synthesizeAmbientLoopWavBytes())
  wavUrlCache.set('__ambient__', url)
  return url
}

function getSilentUnlockUrl(): string {
  if (!silentUnlockUrl) {
    silentUnlockUrl = bytesToAudioUrl(synthesizeSilentUnlockWavBytes())
  }
  return silentUnlockUrl
}

function canUseHtmlAudio(): boolean {
  return typeof Audio !== 'undefined'
}

function ensureSfxPool(): HTMLAudioElement[] {
  if (!canUseHtmlAudio()) return []
  if (sfxPool.length === 0) {
    for (let i = 0; i < 4; i += 1) {
      const el = new Audio()
      el.preload = 'auto'
      sfxPool.push(el)
    }
  }
  return sfxPool
}

type PreloadableSfxSlotKey = Exclude<
  keyof typeof DEFAULT_SOUND_ASSET_PATHS,
  'ambient'
>

const CORE_PRELOAD_SLOTS: readonly PreloadableSfxSlotKey[] = [
  'augmentOpen',
  'reroll',
  'augmentLock',
  'augmentLockPrismatic',
  'levelUp',
  'ping',
  'pingMissing',
  'cardSwipe',
  'topicSelect',
  'questComplete',
]

function getEffectSlotKey(
  name: SoundEffectName,
  tier: QuestAugmentTier = 'gold'
): PreloadableSfxSlotKey {
  return name === 'augmentLock' && tier === 'prismatic'
    ? 'augmentLockPrismatic'
    : name
}

function invalidatePreloadedSlot(slotId: CustomSoundSlotId): void {
  if (slotId === 'ambient') return
  const keys: PreloadableSfxSlotKey[] =
    slotId === 'augmentLock'
      ? ['augmentLock', 'augmentLockPrismatic']
      : [slotId]
  for (const key of keys) {
    const existing = preloadedSfxMap.get(key)
    if (existing) {
      try {
        existing.pause()
      } catch {
        // Ignore
      }
      preloadedSfxMap.delete(key)
    }
  }
}

function canUseStaticAssets(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.location !== 'undefined' &&
    typeof window.location.protocol === 'string' &&
    /^(?:https?|capacitor|ionic):$/.test(window.location.protocol)
  )
}

function resolveEffectAudioSources(
  name: SoundEffectName,
  tier: QuestAugmentTier = 'gold'
): { primary: string; getFallback: () => string } {
  const getFallback = () => getEffectWavUrl(name, tier)

  // 1. User custom uploaded audio file takes highest priority
  const customSlot = name as CustomSoundSlotId
  const customUrl = customSoundUrlMap.get(customSlot)
  if (customUrl) {
    return { primary: customUrl, getFallback }
  }

  // 2. Studio-mastered CC0 static WAV asset in public/sounds/
  if (canUseStaticAssets()) {
    const assetPath = DEFAULT_SOUND_ASSET_PATHS[getEffectSlotKey(name, tier)]
    return { primary: assetPath, getFallback }
  }

  // 3. Offline synth WAV fallback (e.g. Node/Vitest or file://)
  const synthUrl = getFallback()
  return { primary: synthUrl, getFallback }
}

function resolveAmbientAudioSources(): { primary: string; getFallback: () => string } {
  const getFallback = () => getAmbientWavUrl()
  const customUrl = customSoundUrlMap.get('ambient')
  if (customUrl) return { primary: customUrl, getFallback }
  if (canUseStaticAssets()) {
    return { primary: DEFAULT_SOUND_ASSET_PATHS.ambient, getFallback }
  }
  const synthUrl = getFallback()
  return { primary: synthUrl, getFallback }
}

/**
 * Tải ấm trước toàn bộ hiệu ứng SFX tĩnh vào bộ nhớ <audio> để lần bấm đầu phát tức thì 0ms.
 * Chỉ chạy một lần duy nhất trên môi trường Web/Capacitor hỗ trợ HTML5 Audio.
 */
export function preloadCoreSoundEffects(): void {
  if (coreSfxPreloaded) return
  if (!canUseStaticAssets() || !canUseHtmlAudio()) return
  coreSfxPreloaded = true

  for (const slotKey of CORE_PRELOAD_SLOTS) {
    if (preloadedSfxMap.has(slotKey)) continue
    const customSlot = (
      slotKey === 'augmentLockPrismatic' ? 'augmentLock' : slotKey
    ) as CustomSoundSlotId
    const src =
      customSoundUrlMap.get(customSlot) ?? DEFAULT_SOUND_ASSET_PATHS[slotKey]
    try {
      const el = new Audio(src)
      el.preload = 'auto'
      assignedAudioSrcMap.set(el, src)
      if (typeof el.load === 'function') {
        el.load()
      }
      preloadedSfxMap.set(slotKey, el)
    } catch {
      // Ignore preload errors on restricted browsers
    }
  }
}

export function getSoundEngineStatus(): 'ready' | 'unavailable' {
  return canUseHtmlAudio() ? 'ready' : 'unavailable'
}

/**
 * Mở khóa kênh Media Playback trên iOS Safari ngay trong cú chạm đồng bộ.
 * Nên gọi trước các hàm `async` (VD hoàn thành Quest ghi IndexedDB) để âm thanh
 * phát ngay sau khi `await` hoàn tất không bị iOS Safari chặn!
 */
export function unlockSoundEngine(): void {
  requestIosPlaybackAudioSession()
  const pool = ensureSfxPool()
  if (pool.length === 0) return
  const el = pool[0]
  if (!el.src) {
    const unlockUrl = getSilentUnlockUrl()
    el.src = unlockUrl
    assignedAudioSrcMap.set(el, unlockUrl)
    el.volume = 0.01
    try {
      const p = el.play()
      if (p && typeof p.catch === 'function') {
        void p.catch(() => {
          // Wait for direct click gesture
        })
      }
    } catch {
      // Ignore
    }
  }
  preloadCoreSoundEffects()
  syncAmbientState()
}

export function primeSoundChannel(): void {
  requestIosPlaybackAudioSession()
  const pool = ensureSfxPool()
  if (pool.length === 0) return
  const el = pool[sfxPoolCursor % pool.length]
  const unlockUrl = getSilentUnlockUrl()
  el.src = unlockUrl
  assignedAudioSrcMap.set(el, unlockUrl)
  el.volume = 0.01
  try {
    const p = el.play()
    if (p && typeof p.catch === 'function') {
      void p.catch(() => {
        // Ignore
      })
    }
  } catch {
    // Ignore
  }
}

export function installSoundLifecycleHooks(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {}
  }
  if (lifecycleHookInstalled) return () => {}
  lifecycleHookInstalled = true

  const onUserGesture = () => {
    requestIosPlaybackAudioSession()
    preloadCoreSoundEffects()
    syncAmbientState()
  }
  const onVisibilityChange = () => {
    if (document.hidden) {
      pauseAmbientAudio()
    } else {
      syncAmbientState()
    }
  }

  window.addEventListener('pointerdown', onUserGesture, { passive: true })
  window.addEventListener('touchstart', onUserGesture, { passive: true })
  document.addEventListener('visibilitychange', onVisibilityChange)
  void hydrateCustomSoundsFromDevice()

  return () => {
    lifecycleHookInstalled = false
    window.removeEventListener('pointerdown', onUserGesture)
    window.removeEventListener('touchstart', onUserGesture)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

export function setSoundVaultUnlocked(unlocked: boolean): void {
  isVaultUnlockedForAmbient = unlocked
  if (!unlocked) {
    pauseAmbientAudio()
  } else {
    syncAmbientState()
  }
}

export function playSoundEffect(
  name: SoundEffectName,
  options?: {
    tier?: QuestAugmentTier
    forcePreview?: boolean
    onOutcome?: (result: PlaySoundResult) => void
  }
): boolean {
  const prefs = getActivePrefs()
  if (!options?.forcePreview && (!prefs.sfxEnabled || prefs.sfxVolume <= 0)) {
    options?.onOutcome?.({ ok: false, reason: 'Hiệu ứng âm thanh đang tắt.' })
    return false
  }

  requestIosPlaybackAudioSession()
  if (!canUseHtmlAudio()) {
    options?.onOutcome?.({ ok: false, reason: 'Trình duyệt không hỗ trợ HTML5 Audio.' })
    return false
  }

  const tier = options?.tier ?? 'gold'
  const slotKey = getEffectSlotKey(name, tier)
  const { primary, getFallback } = resolveEffectAudioSources(name, tier)

  const preloadedEl = preloadedSfxMap.get(slotKey)
  const preloadedSrc = preloadedEl
    ? (assignedAudioSrcMap.get(preloadedEl) ?? preloadedEl.src)
    : undefined
  const canUsePreloaded =
    preloadedEl !== undefined &&
    preloadedSrc === primary &&
    (preloadedEl.paused || Boolean(preloadedEl.ended))

  let el: HTMLAudioElement
  if (canUsePreloaded) {
    el = preloadedEl
  } else {
    const pool = ensureSfxPool()
    if (pool.length === 0) {
      options?.onOutcome?.({ ok: false, reason: 'Trình duyệt không hỗ trợ HTML5 Audio.' })
      return false
    }
    el = pool[sfxPoolCursor % pool.length]
    sfxPoolCursor = (sfxPoolCursor + 1) % pool.length
  }

  const vol = Math.max(
    0.1,
    Math.min(
      1,
      (options?.forcePreview ? Math.max(prefs.sfxVolume, 75) : prefs.sfxVolume) / 100
    )
  )

  const attemptPlay = (srcUrl: string, allowFallback: boolean) => {
    try {
      el.pause()
      const currentAssigned = assignedAudioSrcMap.get(el)
      if (currentAssigned !== srcUrl && el.src !== srcUrl) {
        el.src = srcUrl
        assignedAudioSrcMap.set(el, srcUrl)
      }
      try {
        el.currentTime = 0
      } catch {
        // Ignore InvalidStateError before media metadata loads
      }
      el.volume = vol
      const playPromise = el.play()
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            options?.onOutcome?.({ ok: true })
          })
          .catch((err: unknown) => {
            if (allowFallback) {
              const fallbackUrl = getFallback()
              if (fallbackUrl !== srcUrl) {
                attemptPlay(fallbackUrl, false)
                return
              }
            }
            const msg =
              err instanceof Error ? `${err.name}: ${err.message}` : 'Trình duyệt chặn phát âm thanh'
            options?.onOutcome?.({ ok: false, reason: msg })
          })
      } else {
        options?.onOutcome?.({ ok: true })
      }
    } catch (err) {
      if (allowFallback) {
        const fallbackUrl = getFallback()
        if (fallbackUrl !== srcUrl) {
          attemptPlay(fallbackUrl, false)
          return
        }
      }
      const msg = err instanceof Error ? err.message : 'Lỗi phát âm thanh'
      options?.onOutcome?.({ ok: false, reason: msg })
    }
  }

  attemptPlay(primary, true)
  return true
}

// ── Seamless Loop Ambient Audio ──────────────────────────────────────────────

function pauseAmbientAudio(): void {
  if (!ambientAudioEl) return
  try {
    ambientAudioEl.pause()
  } catch {
    // Ignore
  }
}

export function syncAmbientState(onOutcome?: (result: PlaySoundResult) => void): void {
  const prefs = getActivePrefs()
  const isDocVisible = typeof document === 'undefined' ? true : !document.hidden
  const shouldPlay =
    prefs.ambientEnabled &&
    prefs.ambientVolume > 0 &&
    isVaultUnlockedForAmbient &&
    isDocVisible

  if (!shouldPlay) {
    pauseAmbientAudio()
    return
  }

  if (!canUseHtmlAudio()) {
    onOutcome?.({ ok: false, reason: 'Trình duyệt không hỗ trợ HTML5 Audio.' })
    return
  }

  requestIosPlaybackAudioSession()
  const { primary, getFallback } = resolveAmbientAudioSources()
  if (!ambientAudioEl) {
    ambientAudioEl = new Audio(primary)
    ambientAudioEl.loop = true
    ambientAudioEl.preload = 'auto'
    assignedAudioSrcMap.set(ambientAudioEl, primary)
  }
  ambientAudioEl.volume = Math.max(0.05, Math.min(1, (prefs.ambientVolume / 100) * 0.6))

  if (ambientAudioEl.paused) {
    try {
      const p = ambientAudioEl.play()
      if (p && typeof p.then === 'function') {
        void p
          .then(() => onOutcome?.({ ok: true }))
          .catch((err: unknown) => {
            if (ambientAudioEl) {
              const fallback = getFallback()
              const currentSrc =
                assignedAudioSrcMap.get(ambientAudioEl) ?? ambientAudioEl.src
              if (currentSrc !== fallback && ambientAudioEl.src !== fallback) {
                ambientAudioEl.src = fallback
                assignedAudioSrcMap.set(ambientAudioEl, fallback)
                const fallbackPlay = ambientAudioEl.play()
                if (fallbackPlay && typeof fallbackPlay.then === 'function') {
                  void fallbackPlay
                    .then(() => onOutcome?.({ ok: true }))
                    .catch(() => {
                      const msg =
                        err instanceof Error
                          ? `${err.name}: ${err.message}`
                          : 'Cần chạm màn hình để bật nhạc nền'
                      onOutcome?.({ ok: false, reason: msg })
                    })
                } else {
                  onOutcome?.({ ok: true })
                }
                return
              }
            }
            const msg =
              err instanceof Error ? `${err.name}: ${err.message}` : 'Cần chạm màn hình để bật nhạc nền'
            onOutcome?.({ ok: false, reason: msg })
          })
      } else {
        onOutcome?.({ ok: true })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lỗi phát nhạc nền'
      onOutcome?.({ ok: false, reason: msg })
    }
  } else {
    onOutcome?.({ ok: true })
  }
}

/** Test-only reset helper. */
export function __resetSoundEngineForTests(): void {
  pauseAmbientAudio()
  ambientAudioEl = null
  for (const el of preloadedSfxMap.values()) {
    try {
      el.pause()
    } catch {
      // Ignore
    }
  }
  preloadedSfxMap.clear()
  coreSfxPreloaded = false
  sfxPool = []
  sfxPoolCursor = 0
  for (const url of wavUrlCache.values()) {
    revokeBlobUrl(url)
  }
  wavUrlCache.clear()
  for (const url of customSoundUrlMap.values()) {
    revokeBlobUrl(url)
  }
  customSoundUrlMap.clear()
  customSoundMetas = {}
  customSoundsHydrated = false
  revokeBlobUrl(silentUnlockUrl ?? undefined)
  silentUnlockUrl = null
  cachedPrefs = null
  isVaultUnlockedForAmbient = false
  prefListeners.clear()
  customMetaListeners.clear()
}

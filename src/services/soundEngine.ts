/**
 * MyLife / tbe – Personal OS | Offline Web Audio Hextech & LMHT Sound Engine
 *
 * Tổng hợp âm thanh 100% bằng Web Audio API (chạy offline trên PWA, 0₫,
 * không chứa file âm thanh bản quyền, tự mở khóa AudioContext trên iOS Safari):
 * - augmentOpen: Mở khay chọn Lõi TFT (hòa âm Hextech ngân mở)
 * - reroll: Đổi lại Lõi (tiếng cơ khí bánh răng + xoạch xúc xắc)
 * - augmentLock: Khóa chọn Lõi (va chạm trầm lực + hợp âm pha lê theo bậc Bạc/Vàng/Kim Cương)
 * - levelUp: Lên cấp Linh Thú (fanfare arpeggio + chuông vàng lấp lánh)
 * - ping: Ping LMHT (tiếng sonar pha lê đặc trưng 2 nhịp)
 * - pingMissing: Ping "?" LMHT (tiếng sonar vút lên 2 nốt hỏi)
 * - cardSwipe: Lướt thẻ bài gọn tay
 * - topicSelect: Chạm chọn chủ đề Hextech
 * - questComplete: Hoàn thành Lõi (+XP chime kết hợp sonar sắc nét)
 * - Ambient BGM: Không gian Arcane Hextech êm dịu, tự dừng khi khóa Vault hoặc chuyển nền.
 */

import type { QuestAugmentTier } from '../features/quest/questAugmentService'

export const SOUND_PREFERENCE_KEY = 'mylife.sound.v1'
const VERSION = 1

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
  ambientVolume: 50,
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

// ── Web Audio Engine Singleton ───────────────────────────────────────────────

type AudioContextCtor = typeof AudioContext

interface WindowWithWebkitAudio extends Window {
  AudioContext?: AudioContextCtor
  webkitAudioContext?: AudioContextCtor
}

interface AmbientRig {
  masterGain: GainNode
  oscillators: OscillatorNode[]
  lfo: OscillatorNode
  sparkleTimerId: number | null
}

let audioCtx: AudioContext | null = null
let noiseBuffer: AudioBuffer | null = null
let ambientRig: AmbientRig | null = null
let cachedPrefs: SoundPreferences | null = null
let isVaultUnlockedForAmbient = false
let lifecycleHookInstalled = false

const prefListeners = new Set<(prefs: SoundPreferences) => void>()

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

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as WindowWithWebkitAudio
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

function ensureAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor()
  if (!Ctor) return null
  if (!audioCtx) {
    try {
      audioCtx = new Ctor()
    } catch {
      return null
    }
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {
      // Browser may require a direct user gesture before resuming
    })
  }
  return audioCtx
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) {
    return noiseBuffer
  }
  const length = Math.floor(ctx.sampleRate * 0.6)
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1
  }
  noiseBuffer = buffer
  return buffer
}

/** Mở khóa Web Audio trên iOS Safari ngay khi người dùng chạm lần đầu. */
export function unlockSoundEngine(): void {
  const ctx = ensureAudioContext()
  if (!ctx) return
  if (ctx.state === 'suspended') {
    void ctx.resume().then(() => {
      syncAmbientState()
    }).catch(() => {
      // Ignore until next user gesture
    })
  } else {
    syncAmbientState()
  }
}

/** Gắn bộ lắng nghe lifecycle (ẩn tab / chạm lần đầu iOS) một lần duy nhất. */
export function installSoundLifecycleHooks(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {}
  }
  if (lifecycleHookInstalled) return () => {}
  lifecycleHookInstalled = true

  const onUserGesture = () => {
    unlockSoundEngine()
  }
  const onVisibilityChange = () => {
    if (document.hidden) {
      stopAmbientNodes(true)
    } else {
      syncAmbientState()
    }
  }

  window.addEventListener('pointerdown', onUserGesture, { passive: true })
  window.addEventListener('touchstart', onUserGesture, { passive: true })
  window.addEventListener('keydown', onUserGesture, { passive: true })
  document.addEventListener('visibilitychange', onVisibilityChange)

  return () => {
    lifecycleHookInstalled = false
    window.removeEventListener('pointerdown', onUserGesture)
    window.removeEventListener('touchstart', onUserGesture)
    window.removeEventListener('keydown', onUserGesture)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

export function setSoundVaultUnlocked(unlocked: boolean): void {
  isVaultUnlockedForAmbient = unlocked
  if (!unlocked) {
    stopAmbientNodes(false)
  } else {
    syncAmbientState()
  }
}

// ── Synth Primitives ─────────────────────────────────────────────────────────

function playTone(
  ctx: AudioContext,
  dest: AudioNode,
  opts: {
    type: OscillatorType
    freqStart: number
    freqEnd?: number
    startTime: number
    duration: number
    peakGain: number
    attack?: number
    detuneCents?: number
    filterFreq?: number
  }
): void {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  const attack = Math.min(opts.attack ?? 0.008, opts.duration * 0.4)
  const endTime = opts.startTime + opts.duration

  osc.type = opts.type
  osc.frequency.setValueAtTime(opts.freqStart, opts.startTime)
  if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(20, opts.freqEnd),
      endTime
    )
  }
  if (opts.detuneCents) {
    osc.detune.setValueAtTime(opts.detuneCents, opts.startTime)
  }

  gain.gain.setValueAtTime(0.0001, opts.startTime)
  gain.gain.linearRampToValueAtTime(
    Math.max(0.0002, opts.peakGain),
    opts.startTime + attack
  )
  gain.gain.exponentialRampToValueAtTime(0.0001, endTime)

  if (opts.filterFreq) {
    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.setValueAtTime(opts.filterFreq, opts.startTime)
    osc.connect(filter)
    filter.connect(gain)
  } else {
    osc.connect(gain)
  }

  gain.connect(dest)
  osc.start(opts.startTime)
  osc.stop(endTime + 0.02)
}

function playFilteredNoise(
  ctx: AudioContext,
  dest: AudioNode,
  opts: {
    startTime: number
    duration: number
    peakGain: number
    filterType: BiquadFilterType
    freqStart: number
    freqEnd?: number
    q?: number
  }
): void {
  const src = ctx.createBufferSource()
  src.buffer = getNoiseBuffer(ctx)

  const filter = ctx.createBiquadFilter()
  filter.type = opts.filterType
  filter.Q.setValueAtTime(opts.q ?? 2.2, opts.startTime)
  filter.frequency.setValueAtTime(opts.freqStart, opts.startTime)
  if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(60, opts.freqEnd),
      opts.startTime + opts.duration
    )
  }

  const gain = ctx.createGain()
  const endTime = opts.startTime + opts.duration
  gain.gain.setValueAtTime(0.0001, opts.startTime)
  gain.gain.linearRampToValueAtTime(
    Math.max(0.0002, opts.peakGain),
    opts.startTime + Math.min(0.012, opts.duration * 0.25)
  )
  gain.gain.exponentialRampToValueAtTime(0.0001, endTime)

  src.connect(filter)
  filter.connect(gain)
  gain.connect(dest)
  src.start(opts.startTime)
  src.stop(endTime + 0.02)
}

/** Synthesize crystal bell strike (fundamental + crisp metallic 2.75x partial). */
function playCrystalBell(
  ctx: AudioContext,
  dest: AudioNode,
  freq: number,
  startTime: number,
  duration: number,
  peakGain: number
): void {
  playTone(ctx, dest, {
    type: 'sine',
    freqStart: freq,
    startTime,
    duration,
    peakGain,
    attack: 0.005,
  })
  playTone(ctx, dest, {
    type: 'triangle',
    freqStart: freq * 2,
    startTime,
    duration: duration * 0.62,
    peakGain: peakGain * 0.28,
    attack: 0.004,
    detuneCents: 6,
  })
  playTone(ctx, dest, {
    type: 'sine',
    freqStart: freq * 2.99,
    startTime,
    duration: duration * 0.35,
    peakGain: peakGain * 0.14,
    attack: 0.003,
  })
}

// ── Iconic Sound Effects ─────────────────────────────────────────────────────

export function getSoundEngineStatus(): 'running' | 'suspended' | 'unavailable' {
  if (!getAudioContextConstructor()) return 'unavailable'
  if (!audioCtx) return 'suspended'
  return audioCtx.state === 'running' ? 'running' : 'suspended'
}

export function playSoundEffect(
  name: SoundEffectName,
  options?: { tier?: QuestAugmentTier; forcePreview?: boolean }
): boolean {
  const prefs = getActivePrefs()
  if (!options?.forcePreview && (!prefs.sfxEnabled || prefs.sfxVolume <= 0)) {
    return false
  }

  const ctx = ensureAudioContext()
  if (!ctx) return false

  const volumeScale = Math.max(
    0.08,
    (options?.forcePreview ? Math.max(prefs.sfxVolume, 65) : prefs.sfxVolume) / 100
  )

  const dispatch = () => {
    renderSoundEffectNodes(ctx, name, volumeScale, options?.tier)
  }

  if (ctx.state === 'suspended') {
    void ctx.resume().then(dispatch).catch(() => {
      // Ignore if browser autoplay policy still blocks audio
    })
  } else {
    dispatch()
  }

  return true
}

function renderSoundEffectNodes(
  ctx: AudioContext,
  name: SoundEffectName,
  volumeScale: number,
  tierOption?: QuestAugmentTier
): void {
  const master = ctx.createGain()
  master.gain.setValueAtTime(volumeScale * 0.95, ctx.currentTime)
  master.connect(ctx.destination)

  const now = ctx.currentTime + 0.008

  switch (name) {
    case 'augmentOpen': {
      // Hextech Augment offer swell: warm low resonant base + rising golden chimes
      playTone(ctx, master, {
        type: 'triangle',
        freqStart: 146.83, // D3
        freqEnd: 220,      // A3
        startTime: now,
        duration: 0.34,
        peakGain: 0.22,
        attack: 0.06,
        filterFreq: 760,
      })
      const notes = [587.33, 739.99, 880, 1174.66] // D5 F#5 A5 D6
      notes.forEach((f, i) => {
        playCrystalBell(ctx, master, f, now + 0.03 + i * 0.052, 0.38, 0.24 - i * 0.02)
      })
      playFilteredNoise(ctx, master, {
        startTime: now + 0.02,
        duration: 0.28,
        peakGain: 0.07,
        filterType: 'bandpass',
        freqStart: 2200,
        freqEnd: 5600,
        q: 1.8,
      })
      break
    }

    case 'reroll': {
      // TFT Reroll: crisp brass latch clack -> 3-tick mechanical gear ratchet -> sparkle pop
      playFilteredNoise(ctx, master, {
        startTime: now,
        duration: 0.04,
        peakGain: 0.36,
        filterType: 'bandpass',
        freqStart: 2600,
        freqEnd: 1400,
        q: 3.2,
      })
      playTone(ctx, master, {
        type: 'triangle',
        freqStart: 920,
        freqEnd: 310,
        startTime: now,
        duration: 0.045,
        peakGain: 0.34,
        attack: 0.002,
      })
      // Ratchet ticks + card shuffle whoosh
      const ticks = [1320, 1660, 2090]
      ticks.forEach((f, i) => {
        const t = now + 0.032 + i * 0.026
        playTone(ctx, master, {
          type: 'square',
          freqStart: f,
          freqEnd: f * 0.65,
          startTime: t,
          duration: 0.022,
          peakGain: 0.14,
          attack: 0.002,
          filterFreq: 3200,
        })
      })
      playFilteredNoise(ctx, master, {
        startTime: now + 0.035,
        duration: 0.11,
        peakGain: 0.16,
        filterType: 'bandpass',
        freqStart: 900,
        freqEnd: 3400,
        q: 2.0,
      })
      // Clean fresh-card landing sparkle
      playCrystalBell(ctx, master, 880, now + 0.115, 0.22, 0.2)
      playCrystalBell(ctx, master, 1318.51, now + 0.145, 0.24, 0.22)
      break
    }

    case 'augmentLock': {
      // Iconic TFT Augment lock: deep sub-thump + crystal snap + tier-tuned resonant chord
      const tier = tierOption ?? 'gold'
      playTone(ctx, master, {
        type: 'sine',
        freqStart: 142,
        freqEnd: 46,
        startTime: now,
        duration: 0.22,
        peakGain: 0.56,
        attack: 0.004,
      })
      playFilteredNoise(ctx, master, {
        startTime: now,
        duration: 0.075,
        peakGain: 0.24,
        filterType: 'bandpass',
        freqStart: 3200,
        freqEnd: 900,
        q: 2.4,
      })
      const chordByTier: Record<QuestAugmentTier, number[]> = {
        silver: [523.25, 659.25, 783.99, 1046.5],             // C5 E5 G5 C6
        gold: [587.33, 739.99, 880.0, 1174.66],               // D5 F#5 A5 D6
        prismatic: [587.33, 739.99, 880.0, 1108.73, 1479.98], // D5 F#5 A5 C#6 F#6 Lydian shimmer
      }
      const chord = chordByTier[tier]
      chord.forEach((f, idx) => {
        playCrystalBell(ctx, master, f, now + 0.012 + idx * 0.022, 0.62, 0.26 - idx * 0.02)
      })
      if (tier === 'prismatic') {
        playCrystalBell(ctx, master, 2349.32, now + 0.11, 0.5, 0.16)
      }
      break
    }

    case 'levelUp': {
      // TFT Tactician Level-Up radiant fanfare arpeggio + golden sparkle cascade
      playTone(ctx, master, {
        type: 'triangle',
        freqStart: 130.81, // C3
        startTime: now,
        duration: 0.55,
        peakGain: 0.3,
        attack: 0.02,
        filterFreq: 640,
      })
      playTone(ctx, master, {
        type: 'triangle',
        freqStart: 196.0, // G3
        startTime: now + 0.16,
        duration: 0.55,
        peakGain: 0.26,
        attack: 0.02,
        filterFreq: 760,
      })
      const fanfare = [523.25, 659.25, 783.99, 987.77, 1046.5, 1318.51] // C5 E5 G5 B5 C6 E6
      fanfare.forEach((f, idx) => {
        const isClimax = idx >= fanfare.length - 2
        playCrystalBell(
          ctx,
          master,
          f,
          now + idx * 0.068,
          isClimax ? 0.72 : 0.32,
          isClimax ? 0.3 : 0.22
        )
      })
      // Radiant golden sparkles
      ;[2093.0, 2637.02, 3135.96].forEach((f, idx) => {
        playCrystalBell(ctx, master, f, now + 0.36 + idx * 0.075, 0.45, 0.14)
      })
      break
    }

    case 'ping': {
      // Iconic LMHT Crystal Sonar Ping ("On My Way / Alert" resonant bell sonar)
      const baseFreq = 1318.51 // E6 crisp sonar
      playCrystalBell(ctx, master, baseFreq, now, 0.32, 0.38)
      playTone(ctx, master, {
        type: 'sine',
        freqStart: 1975.53, // B6 metallic sonar overtone
        startTime: now,
        duration: 0.24,
        peakGain: 0.2,
        attack: 0.002,
      })
      // Second resonant echo pulse (+92ms)
      playCrystalBell(ctx, master, 1760.0, now + 0.092, 0.38, 0.3)
      playTone(ctx, master, {
        type: 'sine',
        freqStart: 2637.02, // E7 shimmer halo
        startTime: now + 0.092,
        duration: 0.28,
        peakGain: 0.14,
        attack: 0.003,
      })
      break
    }

    case 'pingMissing': {
      // Iconic LMHT "?" Missing Ping (inquisitive rising dual-tone sonar)
      playTone(ctx, master, {
        type: 'sine',
        freqStart: 987.77, // B5
        freqEnd: 1174.66,  // D6
        startTime: now,
        duration: 0.11,
        peakGain: 0.34,
        attack: 0.004,
      })
      playCrystalBell(ctx, master, 1479.98, now + 0.095, 0.34, 0.34) // F#6 inquisitive peak
      playTone(ctx, master, {
        type: 'triangle',
        freqStart: 1479.98,
        freqEnd: 1661.22,
        startTime: now + 0.095,
        duration: 0.18,
        peakGain: 0.16,
        attack: 0.004,
      })
      break
    }

    case 'cardSwipe': {
      // Crisp satin card-deck flick
      playFilteredNoise(ctx, master, {
        startTime: now,
        duration: 0.075,
        peakGain: 0.2,
        filterType: 'bandpass',
        freqStart: 1100,
        freqEnd: 2900,
        q: 1.9,
      })
      playTone(ctx, master, {
        type: 'sine',
        freqStart: 480,
        freqEnd: 240,
        startTime: now,
        duration: 0.036,
        peakGain: 0.12,
        attack: 0.003,
      })
      break
    }

    case 'topicSelect': {
      // Subtle crisp Hextech glass click + crystal blip
      playTone(ctx, master, {
        type: 'triangle',
        freqStart: 784,
        freqEnd: 1174.66,
        startTime: now,
        duration: 0.085,
        peakGain: 0.22,
        attack: 0.003,
      })
      playCrystalBell(ctx, master, 1174.66, now + 0.02, 0.18, 0.14)
      break
    }

    case 'questComplete': {
      // Rewarding completion chord + bright LMHT-inspired confirmation ping
      playCrystalBell(ctx, master, 659.25, now, 0.26, 0.24)
      playCrystalBell(ctx, master, 880.0, now + 0.065, 0.3, 0.26)
      playCrystalBell(ctx, master, 1318.51, now + 0.13, 0.45, 0.34)
      playTone(ctx, master, {
        type: 'sine',
        freqStart: 2637.02,
        startTime: now + 0.135,
        duration: 0.32,
        peakGain: 0.14,
        attack: 0.004,
      })
      break
    }
  }
}

// ── Ambient Hextech Night Sky Pad ────────────────────────────────────────────

function computeAmbientTargetGain(prefs: SoundPreferences): number {
  return Math.max(0.0001, (prefs.ambientVolume / 100) * 0.28)
}

function stopAmbientNodes(immediate: boolean): void {
  if (!ambientRig) return
  const rig = ambientRig
  ambientRig = null

  if (rig.sparkleTimerId !== null && typeof window !== 'undefined') {
    window.clearInterval(rig.sparkleTimerId)
  }

  const ctx = audioCtx
  if (!ctx) return

  const now = ctx.currentTime
  const fadeSec = immediate ? 0.05 : 0.35
  try {
    rig.masterGain.gain.cancelScheduledValues(now)
    rig.masterGain.gain.setValueAtTime(
      Math.max(0.0001, rig.masterGain.gain.value),
      now
    )
    rig.masterGain.gain.exponentialRampToValueAtTime(0.0001, now + fadeSec)
    const stopAt = now + fadeSec + 0.04
    for (const osc of rig.oscillators) {
      osc.stop(stopAt)
    }
    rig.lfo.stop(stopAt)
  } catch {
    // Ignore already-stopped nodes
  }
}

function startAmbientNodes(): void {
  if (ambientRig) return
  const ctx = ensureAudioContext()
  if (!ctx) return
  if (ctx.state === 'suspended') {
    void ctx.resume().then(() => {
      if (!ambientRig) syncAmbientState()
    }).catch(() => {
      // Wait for next user gesture
    })
    return
  }

  const prefs = getActivePrefs()
  const masterGain = ctx.createGain()
  const now = ctx.currentTime
  masterGain.gain.setValueAtTime(0.0001, now)
  masterGain.gain.linearRampToValueAtTime(
    computeAmbientTargetGain(prefs),
    now + 0.85
  )

  const lowpass = ctx.createBiquadFilter()
  lowpass.type = 'lowpass'
  lowpass.frequency.setValueAtTime(560, now)
  lowpass.Q.setValueAtTime(0.8, now)

  // Gentle breathing LFO modulating filter warmth
  const lfo = ctx.createOscillator()
  const lfoGain = ctx.createGain()
  lfo.type = 'sine'
  lfo.frequency.setValueAtTime(0.11, now) // ~9s gentle breath cycle
  lfoGain.gain.setValueAtTime(170, now)
  lfo.connect(lfoGain)
  lfoGain.connect(lowpass.frequency)
  lfo.start(now)

  // Warm Arcane D-minor9 / F-maj7 floating chord pad
  const padVoices: ReadonlyArray<{ freq: number; detune: number; type: OscillatorType; vol: number }> = [
    { freq: 146.83, detune: -4, type: 'sine', vol: 0.42 },     // D3
    { freq: 220.0, detune: 5, type: 'triangle', vol: 0.24 },   // A3
    { freq: 261.63, detune: -6, type: 'sine', vol: 0.22 },     // C4
    { freq: 329.63, detune: 4, type: 'sine', vol: 0.16 },      // E4
    { freq: 349.23, detune: -3, type: 'sine', vol: 0.14 },     // F4
  ]

  const oscillators: OscillatorNode[] = []
  for (const voice of padVoices) {
    const osc = ctx.createOscillator()
    const g = ctx.createGain()
    osc.type = voice.type
    osc.frequency.setValueAtTime(voice.freq, now)
    osc.detune.setValueAtTime(voice.detune, now)
    g.gain.setValueAtTime(voice.vol, now)
    osc.connect(g)
    g.connect(lowpass)
    osc.start(now)
    oscillators.push(osc)
  }

  lowpass.connect(masterGain)
  masterGain.connect(ctx.destination)

  // Soft distant pentatonic crystal chime every ~4.5s
  const chimeNotes = [587.33, 659.25, 698.46, 880.0, 1046.5, 1174.66]
  let chimeStep = 0
  const sparkleTimerId =
    typeof window !== 'undefined'
      ? window.setInterval(() => {
          if (!audioCtx || audioCtx.state !== 'running' || !ambientRig) return
          const note = chimeNotes[chimeStep % chimeNotes.length]
          chimeStep += 1
          playCrystalBell(
            audioCtx,
            ambientRig.masterGain,
            note,
            audioCtx.currentTime + 0.02,
            1.4,
            0.16
          )
        }, 4600)
      : null

  ambientRig = { masterGain, oscillators, lfo, sparkleTimerId }
}

export function syncAmbientState(): void {
  const prefs = getActivePrefs()
  const isDocVisible = typeof document === 'undefined' ? true : !document.hidden
  const shouldPlay =
    prefs.ambientEnabled &&
    prefs.ambientVolume > 0 &&
    isVaultUnlockedForAmbient &&
    isDocVisible

  if (!shouldPlay) {
    stopAmbientNodes(false)
    return
  }

  if (!ambientRig) {
    startAmbientNodes()
  } else if (audioCtx) {
    const now = audioCtx.currentTime
    ambientRig.masterGain.gain.cancelScheduledValues(now)
    ambientRig.masterGain.gain.setTargetAtTime(
      computeAmbientTargetGain(prefs),
      now,
      0.15
    )
  }
}

/** Test-only reset helper. */
export function __resetSoundEngineForTests(): void {
  stopAmbientNodes(true)
  cachedPrefs = null
  isVaultUnlockedForAmbient = false
  prefListeners.clear()
}

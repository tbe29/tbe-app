/**
 * tbe / MyLife – Personal OS | Curated Lucian UX/UI Motion Primitives
 *
 * Adapted cleanly from lucianlabs.dev/uxui-prompt (zero external dependencies,
 * GPU-composited transforms/opacity, Dark+Light safe, prefers-reduced-motion safe,
 * preserves exact textContent & ARIA semantics for accessibility & regression tests).
 */

import { useState, type MouseEvent } from 'react'

export interface RollingDigitsProps {
  /** Formatted display string, e.g. "500.000₫" or "65" */
  readonly value: string
  readonly className?: string
}

/**
 * #035 / #098 — Per-digit rolling odometer.
 * Keeps `textContent === value` identically while rolling only changed digits from below.
 */
export function RollingDigits({ value, className }: RollingDigitsProps) {
  const [history, setHistory] = useState<{ current: string; prev: string }>(() => ({
    current: value,
    prev: '',
  }))

  if (history.current !== value) {
    setHistory({ current: value, prev: history.current })
  }

  const chars = Array.from(value)
  const prevChars = Array.from(history.prev)
  const hasPrior = prevChars.length > 0

  return (
    <span className={className ? `lucian-roll-wrap ${className}` : 'lucian-roll-wrap'}>
      {chars.map((ch, idx) => {
        const isDigit = ch >= '0' && ch <= '9'
        const prevIdx = prevChars.length - (chars.length - idx)
        const prevCh = prevIdx >= 0 ? prevChars[prevIdx] : undefined
        const changed = hasPrior && isDigit && prevCh !== ch
        const key = isDigit
          ? `d_${chars.length - idx}_${ch}`
          : `s_${idx}_${ch}`
        return (
          <span
            key={key}
            className={
              changed
                ? 'lucian-roll-char lucian-roll-char-pop'
                : 'lucian-roll-char'
            }
          >
            {ch}
          </span>
        )
      })}
    </span>
  )
}

export interface DayNightSkySwitchProps {
  readonly isDark: boolean
  readonly onToggle: (event: MouseEvent<HTMLButtonElement>) => void
  readonly ariaLabel?: string
  readonly title?: string
  readonly role?: 'switch' | 'menuitem'
  readonly compact?: boolean
}

/**
 * #447 — Day–Night Sky Switch.
 * Self-contained painted sky capsule: sun with soft halo rolls into cratered moon,
 * clouds sink away, midnight navy sky and twinkling stars fade in.
 */
export function DayNightSkySwitch({
  isDark,
  onToggle,
  ariaLabel,
  title,
  role = 'switch',
  compact = true,
}: DayNightSkySwitchProps) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === 'switch' ? isDark : undefined}
      aria-pressed={role === 'menuitem' ? isDark : undefined}
      data-dark={isDark ? 'true' : 'false'}
      className={
        compact
          ? 'lucian-sky-switch lucian-sky-switch-compact'
          : 'lucian-sky-switch'
      }
      onClick={onToggle}
      aria-label={
        ariaLabel ??
        (isDark ? 'Chuyển sang chế độ Sáng' : 'Chuyển sang chế độ Tối')
      }
      title={title ?? (isDark ? 'Chế độ Sáng' : 'Chế độ Tối')}
    >
      <span className="lucian-sky-day" aria-hidden="true" />
      <span className="lucian-sky-night" aria-hidden="true" />
      <svg
        className="lucian-sky-stars"
        viewBox="0 0 90 58"
        aria-hidden="true"
      >
        <path d="M14 9Q14 14 19 14Q14 14 14 19Q14 14 9 14Q14 14 14 9Z" />
        <path d="M42 6Q42 10 46 10Q42 10 42 14Q42 10 38 10Q42 10 42 6Z" />
        <path d="M28 31Q28 35 32 35Q28 35 28 39Q28 35 24 35Q28 35 28 31Z" />
        <circle cx="8" cy="34" r="1.6" />
        <circle cx="52" cy="40" r="1.4" />
        <circle cx="64" cy="14" r="1.5" />
      </svg>
      <span className="lucian-sky-halo" aria-hidden="true">
        <i />
        <i />
      </span>
      <svg
        className="lucian-sky-clouds"
        viewBox="0 0 136 68"
        aria-hidden="true"
      >
        <g fill="#CFE7FF">
          <circle cx="34" cy="46" r="18" />
          <circle cx="58" cy="36" r="20" />
          <circle cx="86" cy="40" r="18" />
          <circle cx="110" cy="28" r="21" />
        </g>
        <g fill="#FFFFFF">
          <circle cx="22" cy="60" r="16" />
          <circle cx="46" cy="52" r="18" />
          <circle cx="74" cy="56" r="18" />
          <circle cx="98" cy="46" r="19" />
          <circle cx="124" cy="54" r="19" />
        </g>
      </svg>
      <span className="lucian-sky-thumb" aria-hidden="true">
        <svg viewBox="0 0 62 62">
          <circle cx="22" cy="24" r="6.5" />
          <circle cx="40" cy="38" r="8" />
          <circle cx="39" cy="18" r="3.6" />
        </svg>
      </span>
    </button>
  )
}

/**
 * #379 — 3-Layer Swaying Streak Flame SVG for Habit streaks.
 */
export function StreakFlame({
  active = true,
  size = 16,
}: {
  readonly active?: boolean
  readonly size?: number
}) {
  return (
    <span
      className={
        active
          ? 'lucian-streak-flame lucian-streak-flame-active'
          : 'lucian-streak-flame'
      }
      style={{ width: size, height: Math.round(size * 1.15) }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 28" fill="none">
        <path
          className="lucian-flame-outer"
          d="M12.4 2C14.8 6.4 20 9.6 20 16.4C20 21.8 16.4 26 12 26C7.6 26 4 21.8 4 16.4C4 12.6 6.2 9.4 8.2 7.4C7.9 9.7 8.9 11.4 10.3 12C9.5 8.5 10.6 4.8 12.4 2Z"
        />
        <path
          className="lucian-flame-mid"
          d="M12.3 8.2C14 11.2 17 13.4 17 17.6C17 21.4 14.8 24.4 12 24.4C9.2 24.4 7 21.4 7 17.6C7 15.1 8.4 12.9 9.8 11.7C9.7 13.1 10.4 14.2 11.4 14.6C10.9 12.4 11.4 10 12.3 8.2Z"
        />
        <path
          className="lucian-flame-core"
          d="M12 14.6C13.2 16.6 14.6 18 14.6 20.3C14.6 22.3 13.5 23.6 12 23.6C10.5 23.6 9.4 22.3 9.4 20.3C9.4 18.2 10.7 16.6 12 14.6Z"
        />
      </svg>
    </span>
  )
}

/**
 * #453 — Shimmering AI Thinking Indicator (spinning 4-point star + light sweep).
 */
export function AiThinkingShimmer({
  label = 'Đang suy nghĩ…',
}: {
  readonly label?: string
}) {
  return (
    <div className="lucian-thinking-row" role="status" aria-live="polite">
      <span className="lucian-thinking-star" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M12 1.6c.8 5.3 5.1 9.6 10.4 10.4-5.3.8-9.6 5.1-10.4 10.4C11.2 17.1 6.9 12.8 1.6 12 6.9 11.2 11.2 6.9 12 1.6Z" />
        </svg>
      </span>
      <span className="lucian-thinking-text">{label}</span>
    </div>
  )
}

/**
 * #458 — Luminous AI Voice Orb mark inside the floating AI FAB.
 */
export function AiVoiceOrbMark({
  state = 'idle',
}: {
  readonly state?: 'idle' | 'open' | 'thinking' | 'stopped'
}) {
  return (
    <span className={`lucian-ai-orb lucian-ai-orb-${state}`} aria-hidden="true">
      <span className="lucian-ai-orb-ripples">
        <i />
        <i />
      </span>
      <span className="lucian-ai-orb-core">
        <i className="lucian-ai-orb-blob lucian-ai-orb-blob-1" />
        <i className="lucian-ai-orb-blob lucian-ai-orb-blob-2" />
        <i className="lucian-ai-orb-blob lucian-ai-orb-blob-3" />
        <b className="lucian-ai-orb-specular" />
      </span>
    </span>
  )
}

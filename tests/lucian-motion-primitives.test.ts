import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  AiThinkingShimmer,
  AiVoiceOrbMark,
  DayNightSkySwitch,
  RollingDigits,
  StreakFlame,
} from '../src/components/LucianMotionPrimitives'
import { triggerCircularThemeTransition } from '../src/utils/circularThemeTransition'

describe('LucianMotionPrimitives', () => {
  it('RollingDigits preserves exact textContent without duplicating digits', () => {
    const html = renderToStaticMarkup(
      createElement(RollingDigits, { value: '500.000₫' })
    )
    const stripped = html.replace(/<[^>]+>/g, '')
    expect(stripped).toBe('500.000₫')
    expect(html).toContain('lucian-roll-wrap')
    expect(html).not.toContain('lucian-roll-char-pop')
  })

  it('DayNightSkySwitch renders dark and light sky switch states cleanly', () => {
    const darkHtml = renderToStaticMarkup(
      createElement(DayNightSkySwitch, { isDark: true, onToggle: () => {} })
    )
    expect(darkHtml).toContain('data-dark="true"')
    expect(darkHtml).toContain('aria-checked="true"')
    expect(darkHtml).toContain('lucian-sky-stars')
    expect(darkHtml).toContain('lucian-sky-clouds')

    const lightHtml = renderToStaticMarkup(
      createElement(DayNightSkySwitch, {
        isDark: false,
        role: 'menuitem',
        onToggle: () => {},
      })
    )
    expect(lightHtml).toContain('data-dark="false"')
    expect(lightHtml).toContain('role="menuitem"')
    expect(lightHtml).toContain('aria-pressed="false"')
  })

  it('triggerCircularThemeTransition falls back cleanly when View Transitions API is unavailable', () => {
    const apply = vi.fn()
    triggerCircularThemeTransition(null, apply)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('renders StreakFlame, AiThinkingShimmer, and AiVoiceOrbMark cleanly', () => {
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(StreakFlame, { active: true, size: 16 }),
        createElement(AiThinkingShimmer, { label: 'Gemini đang suy nghĩ…' }),
        createElement(AiVoiceOrbMark, { state: 'thinking' })
      )
    )

    expect(html).toContain('lucian-streak-flame-active')
    expect(html).toContain('lucian-thinking-row')
    expect(html).toContain('Gemini đang suy nghĩ…')
    expect(html).toContain('lucian-ai-orb-thinking')
  })
})

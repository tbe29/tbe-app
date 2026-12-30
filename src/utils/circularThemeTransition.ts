/**
 * #219 — Circular-Reveal Dark/Light Theme Switch using the native View Transitions API.
 * Gracefully executes `applyTheme()` immediately when unsupported or reduced-motion is enabled.
 */

import type { MouseEvent } from 'react'

export function triggerCircularThemeTransition(
  event: MouseEvent<HTMLElement> | null,
  applyTheme: () => void
): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    applyTheme()
    return
  }

  const reducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => {
      ready: Promise<void>
      finished: Promise<void>
    }
  }

  if (reducedMotion || typeof doc.startViewTransition !== 'function') {
    applyTheme()
    return
  }

  const rect = event?.currentTarget?.getBoundingClientRect()
  const x =
    rect && rect.width > 0
      ? rect.left + rect.width / 2
      : event?.clientX ?? window.innerWidth - 44
  const y =
    rect && rect.height > 0
      ? rect.top + rect.height / 2
      : event?.clientY ?? 44

  const maxRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  )

  try {
    document.documentElement.classList.add('lucian-theme-vt-active')
    const transition = doc.startViewTransition(() => {
      applyTheme()
    })

    void transition.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${Math.ceil(maxRadius)}px at ${x}px ${y}px)`,
            ],
          },
          {
            duration: 520,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)',
          }
        )
      })
      .catch(() => {
        // Fallback silently if transition animation is interrupted
      })

    void transition.finished.finally(() => {
      document.documentElement.classList.remove('lucian-theme-vt-active')
    })
  } catch {
    document.documentElement.classList.remove('lucian-theme-vt-active')
    applyTheme()
  }
}

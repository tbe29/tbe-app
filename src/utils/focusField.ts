/**
 * Focuses an input/field by ID and scrolls it smoothly into the viewport center
 * when motion is allowed, improving edit-mode affordance on iPhone Safari.
 */
export function focusAndScrollField(id: string): void {
  if (typeof document === 'undefined') {
    return
  }

  const element = document.getElementById(id)
  if (!element) {
    return
  }

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (typeof element.scrollIntoView === 'function') {
    element.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'center',
    })
  }

  if (typeof (element as HTMLElement).focus === 'function') {
    try {
      ;(element as HTMLElement).focus({ preventScroll: true })
    } catch {
      ;(element as HTMLElement).focus()
    }
  }
}

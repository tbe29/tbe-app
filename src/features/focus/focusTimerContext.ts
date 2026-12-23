import { createContext, useContext } from 'react'
import type { FocusTimerState, FocusTimerTarget } from './focusTimerEngine'

export interface OpenFocusSessionParams {
  readonly target: FocusTimerTarget
  readonly minutes?: number
  readonly autoStart?: boolean
}

export interface FocusTimerContextValue {
  readonly state: FocusTimerState
  readonly nowMs: number
  readonly openFocusForTarget: (params: OpenFocusSessionParams) => void
  readonly openFocusOverlay: () => void
  readonly minimizeFocusOverlay: () => void
  readonly start: () => void
  readonly pause: () => void
  readonly finishEarly: () => void
  readonly reset: (minutes?: number) => void
  readonly stopAndClear: () => void
  readonly markCompletionHandled: () => void
}

export const FocusTimerContext = createContext<FocusTimerContextValue | null>(null)

export function useFocusTimer(): FocusTimerContextValue {
  const ctx = useContext(FocusTimerContext)
  if (!ctx) {
    throw new Error('useFocusTimer phải được dùng bên trong FocusTimerProvider.')
  }
  return ctx
}

export function useOptionalFocusTimer(): FocusTimerContextValue | null {
  return useContext(FocusTimerContext)
}

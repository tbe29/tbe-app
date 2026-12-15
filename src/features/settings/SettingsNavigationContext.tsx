import { createContext, useContext } from 'react'
import type { SettingsModuleId } from './settingsConstants'

export type OpenSettingsModuleFn = (moduleId: SettingsModuleId) => void

export const SettingsNavigationContext = createContext<OpenSettingsModuleFn | null>(null)

export function useOpenSettingsModule(): OpenSettingsModuleFn | null {
  return useContext(SettingsNavigationContext)
}

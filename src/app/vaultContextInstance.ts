import { createContext, useContext } from 'react'
import type { VaultContextValue } from './VaultContext'

export const VaultContext = createContext<VaultContextValue | null>(null)

export function useVault(): VaultContextValue {
  const ctx = useContext(VaultContext)
  if (!ctx) {
    throw new Error('useVault phải được sử dụng bên trong VaultProvider.')
  }
  return ctx
}

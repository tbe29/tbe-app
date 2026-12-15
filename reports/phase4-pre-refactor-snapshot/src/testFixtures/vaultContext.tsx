import { createContext, useContext, type ReactNode } from 'react'

const value = {
  status: 'unlocked', vaultKey: {} as CryptoKey,
  vaultMeta: { activeGeneration: 1, currentRevision: 3, lastBackedUpRevision: 3 },
  decryptedSettings: { id: 'app_settings', themeMode: 'dark', accentColor: 'indigo', idleLockMinutes: 5, backgroundLockDelaySeconds: 0 },
  autoLockPolicy: { idleLockMinutes: 5, backgroundLockDelaySeconds: 0 },
  repository: { fixtureOnly: true }, isDocumentHidden: false, lastLockReason: null,
  setupError: null, unlockError: null, passphraseChangeError: null, isBusy: false,
  setupVault: async () => false, unlockVault: async () => false,
  changeVaultPassphrase: async () => false, lockVault: () => {},
  refreshVaultState: async () => {}, clearErrors: () => {},
}
const Context = createContext(value)
export const MIN_PASSPHRASE_LENGTH = 8
export function validateNewVaultPassphrase(passphrase: string, confirm: string) { return { valid: passphrase.length >= MIN_PASSPHRASE_LENGTH && passphrase === confirm, errorMessage: null } }
export function resolveAutoLockPolicy(settings: typeof value.decryptedSettings | null) { return { idleLockMinutes: settings?.idleLockMinutes ?? 5, backgroundLockDelaySeconds: settings?.backgroundLockDelaySeconds ?? 0 } }
export function useVault() { return useContext(Context) }
export function VaultProvider({ children }: { children: ReactNode }) { return <Context.Provider value={value}>{children}</Context.Provider> }

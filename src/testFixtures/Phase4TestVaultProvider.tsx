import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { VaultContextValue } from '../app/VaultContext'
import { VaultContext } from '../app/vaultContextInstance'
import { resolveAutoLockPolicy } from '../app/vaultPolicy'
import { validateAppSettings } from '../services/validation/validators'
import type { AppSettings, VaultMetadata } from '../types/models'
import { InMemoryVaultRepository } from './inMemoryRepository'
import { seedSyntheticPhase4Fixture } from './syntheticFixtures'

export function Phase4TestVaultProvider({ children }: { children: ReactNode }) {
  const [repository, setRepository] = useState<InMemoryVaultRepository | null>(
    null
  )
  const [vaultKey, setVaultKey] = useState<CryptoKey | null>(null)
  const [vaultMeta, setVaultMeta] = useState<VaultMetadata | null>(null)
  const [decryptedSettings, setDecryptedSettings] =
    useState<AppSettings | null>(null)

  useEffect(() => {
    let cancelled = false
    const search =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
    const vaultSettingsFixture = search?.get('vaultAppearance')
    const includeQuestProposals = search?.get('questFixture') === '1'
    const appSettings =
      vaultSettingsFixture === 'light-emerald'
        ? ({ themeMode: 'light', accentColor: 'emerald' } as const)
        : vaultSettingsFixture === 'dark-sky'
          ? ({ themeMode: 'dark', accentColor: 'sky' } as const)
          : undefined

    void seedSyntheticPhase4Fixture({
      appSettings,
      includeQuestProposals,
    }).then(async (bundle) => {
      if (cancelled) return
      const meta = await bundle.repository.getVaultMetadata()
      const settingsRecord = await bundle.repository.getDecryptedRecordById<AppSettings>(
        bundle.vaultKey,
        'app_settings'
      )
      if (settingsRecord) {
        validateAppSettings(settingsRecord.data)
      }
      if (cancelled) return
      setRepository(bundle.repository)
      setVaultKey(bundle.vaultKey)
      setVaultMeta(meta)
      setDecryptedSettings(settingsRecord?.data ?? null)
    })

    return () => {
      cancelled = true
    }
  }, [])

  const refreshVaultState = useCallback(async () => {
    if (!repository || !vaultKey) return
    const nextMeta = await repository.getVaultMetadata()
    const settingsRecord = await repository.getDecryptedRecordById<AppSettings>(
      vaultKey,
      'app_settings'
    )
    if (settingsRecord) {
      validateAppSettings(settingsRecord.data)
    }
    setVaultMeta(nextMeta)
    setDecryptedSettings(settingsRecord?.data ?? null)
  }, [repository, vaultKey])

  const autoLockPolicy = useMemo(
    () => resolveAutoLockPolicy(decryptedSettings),
    [decryptedSettings]
  )

  const contextValue = useMemo<VaultContextValue | null>(() => {
    if (!repository || !vaultKey) return null
    return {
      status: 'unlocked',
      vaultKey,
      vaultMeta,
      decryptedSettings,
      autoLockPolicy,
      repository,
      isDocumentHidden: false,
      lastLockReason: null,
      setupError: null,
      unlockError: null,
      passphraseChangeError: null,
      isBusy: false,
      setupVault: async () => false,
      unlockVault: async () => false,
      changeVaultPassphrase: async () => false,
      lockVault: () => {},
      refreshVaultState,
      clearErrors: () => {},
    }
  }, [
    repository,
    vaultKey,
    vaultMeta,
    decryptedSettings,
    autoLockPolicy,
    refreshVaultState,
  ])

  if (!contextValue) {
    return null
  }

  return (
    <VaultContext.Provider value={contextValue}>
      {children}
    </VaultContext.Provider>
  )
}

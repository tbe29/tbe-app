/**
 * MyLife – Personal OS | In-Memory Vault Session Manager (Milestone 0.4 – 0.5)
 *
 * Nguyên tắc bảo mật:
 * - Chỉ giữ CryptoKey trong state bộ nhớ RAM của phiên đang mở.
 * - Tuyệt đối không lưu mật khẩu hay khóa vào IndexedDB, localStorage, sessionStorage hay console.
 * - Khi khóa thủ công hoặc tự động khóa, xóa ngay tham chiếu CryptoKey và mọi dữ liệu
 *   đã giải mã trong state.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { VaultContext } from './vaultContextInstance'
import {
  resolveAutoLockPolicy,
  validateNewVaultPassphrase,
  type AutoLockPolicy,
} from './vaultPolicy'
import {
  createVaultCanary,
  verifyVaultCanary,
} from '../services/encryption/cryptoService'
import { changeVaultPassphrase as changeVaultPassphraseInService } from '../services/encryption/vaultPassphraseService'
import { EncryptedRepository } from '../services/storage/encryptedRepository'
import type { VaultRepository } from '../services/storage/vaultRepository'
import { validateAppSettings } from '../services/validation/validators'
import {
  MYLIFE_DB_NAME,
  type AppSettings,
  type VaultMetadata,
} from '../types/models'
import { useAutoLock } from '../hooks/useAutoLock'

export type VaultStatus = 'loading' | 'uninitialized' | 'locked' | 'unlocked'

export type { AutoLockPolicy }

export interface VaultContextValue {
  status: VaultStatus
  vaultKey: CryptoKey | null
  vaultMeta: VaultMetadata | null
  decryptedSettings: AppSettings | null
  autoLockPolicy: AutoLockPolicy
  repository: VaultRepository
  isDocumentHidden: boolean
  lastLockReason: 'manual' | 'idle' | 'background' | null
  setupError: string | null
  unlockError: string | null
  passphraseChangeError: string | null
  isBusy: boolean
  setupVault: (passphrase: string, confirmPassphrase: string) => Promise<boolean>
  unlockVault: (passphrase: string) => Promise<boolean>
  changeVaultPassphrase: (
    currentPassphrase: string,
    newPassphrase: string,
    confirmPassphrase: string
  ) => Promise<boolean>
  lockVault: (reason?: 'manual' | 'idle' | 'background') => void
  refreshVaultState: () => Promise<void>
  clearErrors: () => void
}

// VaultContext instance and useVault() live in vaultContextInstance.ts; pure helpers live in vaultPolicy.ts.

export function VaultProvider({
  children,
  dbName = MYLIFE_DB_NAME,
}: {
  children: ReactNode
  dbName?: string
}) {
  const repository = useMemo(() => new EncryptedRepository(dbName), [dbName])

  const [status, setStatus] = useState<VaultStatus>('loading')
  const [vaultKey, setVaultKey] = useState<CryptoKey | null>(null)
  const [vaultMeta, setVaultMeta] = useState<VaultMetadata | null>(null)
  const [decryptedSettings, setDecryptedSettings] =
    useState<AppSettings | null>(null)
  const [isDocumentHidden, setIsDocumentHidden] = useState<boolean>(false)
  const [lastLockReason, setLastLockReason] = useState<
    'manual' | 'idle' | 'background' | null
  >(null)
  const [setupError, setSetupError] = useState<string | null>(null)
  const [unlockError, setUnlockError] = useState<string | null>(null)
  const [passphraseChangeError, setPassphraseChangeError] =
    useState<string | null>(null)
  const [isBusy, setIsBusy] = useState<boolean>(false)
  const sessionEpoch = useRef(0)

  useEffect(() => {
    let cancelled = false

    const checkVaultInitialization = async () => {
      try {
        const meta = await repository.getVaultMetadata()
        if (cancelled) {
          return
        }
        if (meta) {
          setVaultMeta(meta)
          setStatus('locked')
        } else {
          setVaultMeta(null)
          setStatus('uninitialized')
        }
      } catch {
        if (!cancelled) {
          setVaultKey(null)
          setDecryptedSettings(null)
          setStatus('uninitialized')
          setSetupError(
            'Không thể kiểm tra trạng thái dữ liệu cục bộ. Vui lòng thử tải lại trang.'
          )
        }
      }
    }

    void checkVaultInitialization()

    return () => {
      cancelled = true
    }
  }, [repository])

  const loadSavedAppSettings = useCallback(
    async (key: CryptoKey): Promise<AppSettings | null> => {
      try {
        const record = await repository.getDecryptedRecordById<AppSettings>(
          key,
          'app_settings'
        )
        if (!record) {
          return null
        }
        validateAppSettings(record.data)
        return record.data
      } catch {
        return null
      }
    },
    [repository]
  )

  const lockVault = useCallback(
    (reason: 'manual' | 'idle' | 'background' = 'manual') => {
      sessionEpoch.current += 1
      setVaultKey(null)
      setDecryptedSettings(null)
      setSetupError(null)
      setUnlockError(null)
      setPassphraseChangeError(null)
      setLastLockReason(reason)
      setStatus((prev) => (prev === 'uninitialized' ? 'uninitialized' : 'locked'))
    },
    []
  )

  const refreshVaultState = useCallback(async (): Promise<void> => {
    if (status !== 'unlocked' || !vaultKey) {
      return
    }
    const latestMeta = await repository.getVaultMetadata()
    if (!latestMeta) {
      lockVault('manual')
      return
    }
    const latestSettings = await loadSavedAppSettings(vaultKey)
    setVaultMeta(latestMeta)
    setDecryptedSettings(latestSettings)
  }, [status, vaultKey, repository, loadSavedAppSettings, lockVault])

  const setupVault = useCallback(
    async (passphrase: string, confirmPassphrase: string): Promise<boolean> => {
      setSetupError(null)
      setUnlockError(null)

      const validation = validateNewVaultPassphrase(
        passphrase,
        confirmPassphrase
      )
      if (!validation.valid) {
        setSetupError(validation.errorMessage)
        return false
      }

      setIsBusy(true)
      try {
        const { canary, key } = await createVaultCanary(passphrase)
        const initializedMeta = await repository.initializeVaultMetadata({
          canary,
        })

        setVaultMeta(initializedMeta)
        setVaultKey(key)
        setDecryptedSettings(null)
        setLastLockReason(null)
        setStatus('unlocked')
        return true
      } catch {
        setVaultKey(null)
        setDecryptedSettings(null)
        setSetupError(
          'Không thể khởi tạo Vault bảo mật. Vui lòng kiểm tra trình duyệt và thử lại.'
        )
        return false
      } finally {
        setIsBusy(false)
      }
    },
    [repository]
  )

  const unlockVault = useCallback(
    async (passphrase: string): Promise<boolean> => {
      setUnlockError(null)
      setSetupError(null)

      if (typeof passphrase !== 'string' || passphrase.trim().length === 0) {
        setUnlockError('Vui lòng nhập mật khẩu để mở khóa.')
        return false
      }

      setIsBusy(true)
      try {
        const currentMeta = await repository.getVaultMetadata()
        if (!currentMeta) {
          setVaultKey(null)
          setDecryptedSettings(null)
          setStatus('uninitialized')
          return false
        }

        const verification = await verifyVaultCanary(
          passphrase,
          currentMeta.canary
        )
        if (!verification.verified || !verification.key) {
          setVaultKey(null)
          setDecryptedSettings(null)
          setStatus('locked')
          setUnlockError('Mật khẩu không chính xác. Vui lòng thử lại.')
          return false
        }

        const savedSettings = await loadSavedAppSettings(verification.key)

        setVaultMeta(currentMeta)
        setVaultKey(verification.key)
        setDecryptedSettings(savedSettings)
        setLastLockReason(null)
        setIsDocumentHidden(false)
        setStatus('unlocked')
        return true
      } catch {
        setVaultKey(null)
        setDecryptedSettings(null)
        setStatus('locked')
        setUnlockError('Mật khẩu không chính xác hoặc không thể mở khóa.')
        return false
      } finally {
        setIsBusy(false)
      }
    },
    [repository, loadSavedAppSettings]
  )

  const changeVaultPassphrase = useCallback(
    async (
      currentPassphrase: string,
      newPassphrase: string,
      confirmPassphrase: string
    ): Promise<boolean> => {
      setPassphraseChangeError(null)
      const validation = validateNewVaultPassphrase(
        newPassphrase,
        confirmPassphrase
      )
      if (!validation.valid) {
        setPassphraseChangeError(validation.errorMessage)
        return false
      }
      if (!currentPassphrase.trim()) {
        setPassphraseChangeError('Vui lòng nhập mật khẩu Vault hiện tại.')
        return false
      }

      setIsBusy(true)
      const operationEpoch = sessionEpoch.current
      try {
        const result = await changeVaultPassphraseInService(
          repository,
          currentPassphrase,
          newPassphrase
        )
        if (sessionEpoch.current === operationEpoch) {
          setVaultKey(result.newKey)
          setVaultMeta(result.vaultMeta)
          setDecryptedSettings(await loadSavedAppSettings(result.newKey))
          setLastLockReason(null)
          setStatus('unlocked')
        }
        return true
      } catch (err) {
        if (sessionEpoch.current === operationEpoch) {
          setPassphraseChangeError(
            err instanceof Error
              ? err.message
              : 'Không thể đổi mật khẩu Vault. Dữ liệu cũ vẫn được giữ nguyên.'
          )
        }
        return false
      } finally {
        setIsBusy(false)
      }
    },
    [repository, loadSavedAppSettings]
  )

  const clearErrors = useCallback(() => {
    setSetupError(null)
    setUnlockError(null)
    setPassphraseChangeError(null)
  }, [])

  const autoLockPolicy = useMemo(
    () => resolveAutoLockPolicy(decryptedSettings),
    [decryptedSettings]
  )

  const handleAutoLock = useCallback(
    (reason: 'idle' | 'background') => {
      lockVault(reason)
    },
    [lockVault]
  )

  useAutoLock({
    isUnlocked: status === 'unlocked' && vaultKey !== null,
    idleLockMinutes: autoLockPolicy.idleLockMinutes,
    onLock: handleAutoLock,
    onVisibilityHiddenChange: setIsDocumentHidden,
  })

  const contextValue = useMemo<VaultContextValue>(
    () => ({
      status,
      vaultKey,
      vaultMeta,
      decryptedSettings,
      autoLockPolicy,
      repository,
      isDocumentHidden,
      lastLockReason,
      setupError,
      unlockError,
      passphraseChangeError,
      isBusy,
      setupVault,
      unlockVault,
      changeVaultPassphrase,
      lockVault,
      refreshVaultState,
      clearErrors,
    }),
    [
      status,
      vaultKey,
      vaultMeta,
      decryptedSettings,
      autoLockPolicy,
      repository,
      isDocumentHidden,
      lastLockReason,
      setupError,
      unlockError,
      passphraseChangeError,
      isBusy,
      setupVault,
      unlockVault,
      changeVaultPassphrase,
      lockVault,
      refreshVaultState,
      clearErrors,
    ]
  )

  return (
    <VaultContext.Provider value={contextValue}>
      {children}
    </VaultContext.Provider>
  )
}




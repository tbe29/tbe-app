import {
  DEFAULT_BACKGROUND_LOCK_DELAY_SECONDS,
  DEFAULT_IDLE_LOCK_MINUTES,
} from '../hooks/useAutoLock'
import type { AppSettings } from '../types/models'

export const MIN_PASSPHRASE_LENGTH = 8

export interface AutoLockPolicy {
  idleLockMinutes: number
  backgroundLockDelaySeconds: number
}

export function validateNewVaultPassphrase(
  passphrase: string,
  confirmPassphrase: string
): { valid: boolean; errorMessage: string | null } {
  if (typeof passphrase !== 'string' || passphrase.trim().length === 0) {
    return {
      valid: false,
      errorMessage: 'Mật khẩu không được để trống.',
    }
  }
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return {
      valid: false,
      errorMessage: `Mật khẩu phải có ít nhất ${MIN_PASSPHRASE_LENGTH} ký tự.`,
    }
  }
  if (passphrase !== confirmPassphrase) {
    return {
      valid: false,
      errorMessage: 'Mật khẩu xác nhận không khớp.',
    }
  }
  return { valid: true, errorMessage: null }
}

export function resolveAutoLockPolicy(
  settings: AppSettings | null
): AutoLockPolicy {
  if (!settings) {
    return {
      idleLockMinutes: DEFAULT_IDLE_LOCK_MINUTES,
      backgroundLockDelaySeconds: DEFAULT_BACKGROUND_LOCK_DELAY_SECONDS,
    }
  }

  const idleLockMinutes =
    typeof settings.idleLockMinutes === 'number' &&
    Number.isSafeInteger(settings.idleLockMinutes) &&
    settings.idleLockMinutes >= 1
      ? settings.idleLockMinutes
      : typeof settings.autoLockMinutes === 'number' &&
          Number.isSafeInteger(settings.autoLockMinutes) &&
          settings.autoLockMinutes >= 1
        ? settings.autoLockMinutes
        : DEFAULT_IDLE_LOCK_MINUTES

  const backgroundLockDelaySeconds =
    typeof settings.backgroundLockDelaySeconds === 'number' &&
    Number.isSafeInteger(settings.backgroundLockDelaySeconds) &&
    settings.backgroundLockDelaySeconds >= 0
      ? settings.backgroundLockDelaySeconds
      : settings.lockOnBackground === false
        ? 60
        : DEFAULT_BACKGROUND_LOCK_DELAY_SECONDS

  return {
    idleLockMinutes,
    backgroundLockDelaySeconds,
  }
}

/**
 * MyLife — AI-6.13 Sandbox Synthetic-Data Isolation Guard & Fixtures
 *
 * Ensures AI sandbox pipelines and adapters ONLY accept synthetic / explicitly permitted
 * non-sensitive context and reject real Vault keys, passphrases, Finance/Journal structures,
 * OAuth secrets, raw study-note contents (without opt-in), or real-personal classification markers.
 */

import { AiPipelineError } from './aiContracts'

export const SYNTHETIC_SANDBOX_CLASSIFICATION = 'SYNTHETIC_ONLY' as const

export interface SyntheticSandboxFixture {
  readonly classification: typeof SYNTHETIC_SANDBOX_CLASSIFICATION
  readonly synthetic: true
  readonly timezone: string
  readonly focusGoals: string[]
  readonly studySubjects: string[]
  readonly tftFocusAreas: string[]
  readonly progressHints: string[]
  readonly availabilityState: 'unknown' | 'unavailable' | 'available'
  readonly availableMinutesToday: number | null
  readonly instruction: string
}

export function createSyntheticSandboxFixture(
  overrides?: Partial<Omit<SyntheticSandboxFixture, 'classification' | 'synthetic'>>
): SyntheticSandboxFixture {
  const availabilityState = overrides?.availabilityState ?? 'unknown'
  const availableMinutesToday =
    availabilityState === 'available' ? (overrides?.availableMinutesToday ?? 30) : null
  return {
    classification: SYNTHETIC_SANDBOX_CLASSIFICATION,
    synthetic: true,
    timezone: overrides?.timezone ?? 'Asia/Ho_Chi_Minh',
    focusGoals: overrides?.focusGoals ?? ['[SYNTHETIC] Hoàn thành chương 1 giải thuật'],
    studySubjects: overrides?.studySubjects ?? ['[SYNTHETIC] Algorithms'],
    tftFocusAreas: overrides?.tftFocusAreas ?? ['[SYNTHETIC] Quản lý kinh tế đầu trận'],
    progressHints: overrides?.progressHints ?? ['[SYNTHETIC] XP giả lập cấp 1'],
    availabilityState,
    availableMinutesToday,
    instruction: overrides?.instruction ?? '[SYNTHETIC] Đề xuất 1 Quest học tập ngắn cho sandbox test.',
  }
}

const SECRET_OR_SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{10,}/,
  /ya29\.[0-9A-Za-z._-]+/,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b(pbkdf2|aes-gcm|vaultkey|backuppassword)\b/i,
]

const FORBIDDEN_SANDBOX_OBJECT_KEYS = new Set<string>([
  'vaultkey',
  'backuppassword',
  'passphrase',
  'canary',
  'ciphertext',
  'enc_profile',
  'enc_input',
  'enc_output',
  'finance',
  'financerecords',
  'livingwallet',
  'savingswallet',
  'walletbalance',
  'journal',
  'journalentries',
  'oauthtoken',
  'accesstoken',
  'refreshtoken',
  'access_token',
  'refresh_token',
  'apikey',
  'api_key',
  'indexeddbdump',
  'rawstudynotecontent',
])

export function assertSandboxPayloadIsolated(
  payload: unknown,
  options?: { studyNoteContentOptIn?: boolean; correlationId?: string }
): void {
  const seen = new WeakSet<object>()

  const inspectValue = (val: unknown, keyName?: string, depth = 0): void => {
    if (depth > 10 || val === null || val === undefined) return

    if (keyName) {
      const lowerKey = keyName.toLowerCase()
      if (FORBIDDEN_SANDBOX_OBJECT_KEYS.has(lowerKey)) {
        throw new AiPipelineError({
          code: 'SANDBOX_ISOLATION_VIOLATION',
          category: 'permission_denied',
          correlationId: options?.correlationId,
          message: `Từ chối trường nhạy cảm "${keyName}" trong luồng AI sandbox.`,
        })
      }
      if (lowerKey === 'studynotecontent' || (lowerKey === 'content' && !options?.studyNoteContentOptIn)) {
        throw new AiPipelineError({
          code: 'SANDBOX_ISOLATION_VIOLATION',
          category: 'permission_denied',
          correlationId: options?.correlationId,
          message: 'Không được phép đưa nội dung Study Notes vào sandbox khi chưa opt-in.',
        })
      }
    }

    if (typeof val === 'string') {
      if (SECRET_OR_SENSITIVE_VALUE_PATTERNS.some((p) => p.test(val))) {
        throw new AiPipelineError({
          code: 'SANDBOX_SECRET_DETECTED',
          category: 'permission_denied',
          correlationId: options?.correlationId,
          message: 'Phát hiện chuỗi bí mật / khóa mã hóa / OAuth token trong sandbox payload.',
        })
      }
      const lowerVal = val.trim().toLowerCase()
      if (lowerVal === 'real_personal' || lowerVal === 'real_vault') {
        throw new AiPipelineError({
          code: 'SYNTHETIC_REQUIRED',
          category: 'permission_denied',
          correlationId: options?.correlationId,
          message: 'Sandbox chỉ chấp nhận dữ liệu giả lập (SYNTHETIC_ONLY), từ chối nhãn dữ liệu thật.',
        })
      }
      return
    }

    if (typeof val !== 'object') return
    if (seen.has(val)) return
    seen.add(val)

    if (Array.isArray(val)) {
      for (const item of val) inspectValue(item, keyName, depth + 1)
      return
    }

    const obj = val as Record<string, unknown>
    if (obj.synthetic === false) {
      throw new AiPipelineError({
        code: 'SYNTHETIC_REQUIRED',
        category: 'permission_denied',
        correlationId: options?.correlationId,
        message: 'Payload đánh dấu synthetic=false bị từ chối ở sandbox.',
      })
    }
    for (const [k, v] of Object.entries(obj)) {
      inspectValue(v, k, depth + 1)
    }
  }

  inspectValue(payload)
}

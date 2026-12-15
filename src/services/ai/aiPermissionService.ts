/**
 * MyLife — Phase AI-6.4: Permission, 3-Tier Action Guard & Audit Trail
 *
 * - L1 (Autonomous): analyze permitted context, summarize progress, rank suggestions, draft locally.
 * - L2 (Controlled): stage pending_approval Quests / Study plans subject to strict validators.
 * - L3 (Explicit User Approval ONLY): Finance, Deletion, Vault/Passphrase, Backup, OAuth scope,
 *   External Share, Paid API activation, Cloud activation, Quest Accept, XP mutations.
 * - Finance & Journal are permanently locked (`aiReadable: false`).
 * - Revoking any scope increments `permissionEpoch`, invalidating in-flight requests at commit time.
 */

import {
  ALLOWED_AI_PERMISSION_SCOPES,
  AiPipelineError,
  createCorrelationId,
  type AiAuditLogEntry,
  type AiPermissionLevel,
  type AiPermissionScope,
  type AiProviderRuntimeStatus,
} from './aiContracts'

export const MAX_AI_AUDIT_ENTRIES = 80

export interface AiPermissionPolicy {
  permissionEpoch: number
  allowSendToGemini: boolean
  allowExternalSync: boolean
  allowCalendarTitles: boolean
  studyNoteContentOptIn: boolean
  scopes: Record<AiPermissionScope, boolean>
}

export interface ActionTierRule {
  readonly actionId: string
  readonly label: string
  readonly level: AiPermissionLevel
  readonly autonomousAllowed: boolean
  readonly requiresUserConfirm: boolean
}

export const AI_ACTION_TIER_MATRIX: readonly ActionTierRule[] = [
  {
    actionId: 'analyze_permitted_context',
    label: 'Phân tích mục tiêu, ghi chú học tập & tiến độ RPG được cấp quyền',
    level: 'L1_AUTONOMOUS',
    autonomousAllowed: true,
    requiresUserConfirm: false,
  },
  {
    actionId: 'summarize_progress',
    label: 'Tóm tắt điểm mạnh, kỹ năng bị bỏ quên & AI Coach Brief',
    level: 'L1_AUTONOMOUS',
    autonomousAllowed: true,
    requiresUserConfirm: false,
  },
  {
    actionId: 'stage_quest_proposal',
    label: 'Đưa đề xuất Quest mới vào hàng chờ duyệt (pending_approval)',
    level: 'L2_CONTROLLED',
    autonomousAllowed: false,
    requiresUserConfirm: true,
  },
  {
    actionId: 'accept_quest_or_task',
    label: 'Chấp nhận Quest, tạo Task liên kết hoặc hoàn thành để nhận XP',
    level: 'L3_EXPLICIT_APPROVAL',
    autonomousAllowed: false,
    requiresUserConfirm: true,
  },
  {
    actionId: 'finance_or_journal_access',
    label: 'Đọc/sửa dữ liệu Tài chính (Finance) hoặc Nhật ký (Journal)',
    level: 'L3_EXPLICIT_APPROVAL',
    autonomousAllowed: false,
    requiresUserConfirm: true,
  },
  {
    actionId: 'vault_backup_security',
    label: 'Thay đổi Vault, mật khẩu, Sao lưu/Khôi phục hoặc OAuth Calendar',
    level: 'L3_EXPLICIT_APPROVAL',
    autonomousAllowed: false,
    requiresUserConfirm: true,
  },
  {
    actionId: 'paid_api_or_cloud_activation',
    label: 'Kích hoạt Gemini Paid API, Cloudflare Worker hoặc chi tiêu ngân sách',
    level: 'L3_EXPLICIT_APPROVAL',
    autonomousAllowed: false,
    requiresUserConfirm: true,
  },
] as const

export function createLockedEmptyPermissionPolicy(): AiPermissionPolicy {
  return {
    permissionEpoch: 0,
    allowSendToGemini: false,
    allowExternalSync: false,
    allowCalendarTitles: false,
    studyNoteContentOptIn: false,
    scopes: {
      profile: false,
      calendar: false,
      tasks: false,
      goals: false,
      habits: false,
      study_notes: false,
      tft: false,
      progress: false,
      memory: false,
    },
  }
}

export function normalizePermittedAiScopes(
  policy: Partial<AiPermissionPolicy> | null | undefined
): AiPermissionScope[] {
  if (!policy || typeof policy !== 'object' || !policy.scopes || typeof policy.scopes !== 'object') {
    return []
  }
  const rawScopes = policy.scopes as Record<string, unknown>
  return ALLOWED_AI_PERMISSION_SCOPES.filter((scope) => rawScopes[scope] === true)
}

export function resolveStrictAiPermissionPolicy(rawPolicy: unknown): {
  valid: boolean
  policy: AiPermissionPolicy
  grantedScopes: AiPermissionScope[]
  reasonCode: string | null
} {
  if (!rawPolicy || typeof rawPolicy !== 'object') {
    return {
      valid: false,
      policy: createLockedEmptyPermissionPolicy(),
      grantedScopes: [],
      reasonCode: 'PERMISSION_POLICY_MISSING',
    }
  }
  const candidate = rawPolicy as Record<string, unknown>
  if (!candidate.scopes || typeof candidate.scopes !== 'object' || Array.isArray(candidate.scopes)) {
    return {
      valid: false,
      policy: createLockedEmptyPermissionPolicy(),
      grantedScopes: [],
      reasonCode: 'PERMISSION_POLICY_INVALID',
    }
  }
  const rawScopes = candidate.scopes as Record<string, unknown>
  if (rawScopes.finance === true || rawScopes.journal === true) {
    return {
      valid: false,
      policy: createLockedEmptyPermissionPolicy(),
      grantedScopes: [],
      reasonCode: 'PROTECTED_MODULE_FORBIDDEN',
    }
  }
  const locked = createLockedEmptyPermissionPolicy()
  const scopes: Record<AiPermissionScope, boolean> = { ...locked.scopes }
  for (const scope of ALLOWED_AI_PERMISSION_SCOPES) {
    scopes[scope] = rawScopes[scope] === true
  }
  const epochNum = typeof candidate.permissionEpoch === 'number' && Number.isFinite(candidate.permissionEpoch)
    ? candidate.permissionEpoch
    : 1
  const normalizedPolicy: AiPermissionPolicy = {
    permissionEpoch: epochNum,
    allowSendToGemini: candidate.allowSendToGemini === true,
    allowExternalSync: candidate.allowExternalSync === true,
    allowCalendarTitles: candidate.allowCalendarTitles === true,
    studyNoteContentOptIn: candidate.studyNoteContentOptIn === true,
    scopes,
  }
  return {
    valid: true,
    policy: normalizedPolicy,
    grantedScopes: normalizePermittedAiScopes(normalizedPolicy),
    reasonCode: null,
  }
}

export function createDefaultAiPermissionPolicy(): AiPermissionPolicy {
  return {
    permissionEpoch: 1,
    allowSendToGemini: false,
    allowExternalSync: false,
    allowCalendarTitles: false,
    studyNoteContentOptIn: false,
    scopes: {
      profile: false,
      calendar: false,
      tasks: true,
      goals: true,
      habits: true,
      study_notes: true,
      tft: true,
      progress: true,
      memory: false,
    },
  }
}

export function assertNeverFinanceOrJournalScope(rawScope: string): void {
  const clean = rawScope.trim().toLowerCase()
  if (clean === 'finance' || clean === 'journal') {
    throw new AiPipelineError({
      code: 'PROTECTED_MODULE_FORBIDDEN',
      category: 'permission_denied',
      message: `Mô-đun "${rawScope}" bị khóa vĩnh viễn đối với AI (Level 3).`,
    })
  }
}

export function isAutonomousAiActionPermitted(actionId: string): boolean {
  const rule = AI_ACTION_TIER_MATRIX.find((r) => r.actionId === actionId)
  if (!rule) return false
  return rule.level === 'L1_AUTONOMOUS' && rule.autonomousAllowed
}

export class AiPermissionManager {
  private policy: AiPermissionPolicy
  private auditTrail: AiAuditLogEntry[]

  constructor(initial?: {
    policy?: Partial<AiPermissionPolicy>
    auditTrail?: AiAuditLogEntry[]
  }) {
    const def = createDefaultAiPermissionPolicy()
    this.policy = {
      ...def,
      ...(initial?.policy ?? {}),
      scopes: {
        ...def.scopes,
        ...(initial?.policy?.scopes ?? {}),
      },
    }
    this.auditTrail = [...(initial?.auditTrail ?? [])].slice(-MAX_AI_AUDIT_ENTRIES)
  }

  getPolicy(): AiPermissionPolicy {
    return {
      ...this.policy,
      scopes: { ...this.policy.scopes },
    }
  }

  getGrantedScopes(): AiPermissionScope[] {
    return ALLOWED_AI_PERMISSION_SCOPES.filter((scope) => this.policy.scopes[scope] === true)
  }

  setScopeEnabled(scope: string, enabled: boolean, correlationId = createCorrelationId('perm')): AiPermissionPolicy {
    assertNeverFinanceOrJournalScope(scope)
    if (!ALLOWED_AI_PERMISSION_SCOPES.includes(scope as AiPermissionScope)) {
      throw new AiPipelineError({
        code: 'UNKNOWN_PERMISSION_SCOPE',
        category: 'permission_denied',
        correlationId,
        message: `Phạm vi quyền "${scope}" không hợp lệ.`,
      })
    }
    const validScope = scope as AiPermissionScope
    if (this.policy.scopes[validScope] !== enabled) {
      this.policy = {
        ...this.policy,
        permissionEpoch: this.policy.permissionEpoch + 1,
        scopes: {
          ...this.policy.scopes,
          [validScope]: enabled,
        },
      }
      this.recordAudit({
        correlationId,
        level: 'L3_EXPLICIT_APPROVAL',
        action: `permission.${validScope}.${enabled ? 'grant' : 'revoke'}`,
        outcome: 'allowed',
        providerStatus: 'deterministic_engine',
        reasonCode: enabled ? 'SCOPE_GRANTED' : 'SCOPE_REVOKED',
        detail: `Người dùng đã ${enabled ? 'bật' : 'tắt'} quyền truy cập "${validScope}".`,
      })
    }
    return this.getPolicy()
  }

  setExternalProviderPolicy(patch: {
    allowSendToGemini?: boolean
    allowExternalSync?: boolean
    allowCalendarTitles?: boolean
    studyNoteContentOptIn?: boolean
  }, correlationId = createCorrelationId('perm')): AiPermissionPolicy {
    this.policy = {
      ...this.policy,
      permissionEpoch: this.policy.permissionEpoch + 1,
      ...patch,
    }
    this.recordAudit({
      correlationId,
      level: 'L3_EXPLICIT_APPROVAL',
      action: 'permission.provider_policy_update',
      outcome: 'allowed',
      providerStatus: 'deterministic_engine',
      reasonCode: 'POLICY_UPDATED',
      detail: 'Cập nhật quyền chia sẻ ngữ cảnh AI bên ngoài.',
    })
    return this.getPolicy()
  }

  assertCommitPermitted(params: {
    correlationId: string
    expectedPermissionEpoch: number
    requiredScopes: ReadonlyArray<string>
    requireExternalProvider?: boolean
  }): void {
    if (this.policy.permissionEpoch !== params.expectedPermissionEpoch) {
      throw new AiPipelineError({
        code: 'PERMISSION_EPOCH_CHANGED',
        category: 'permission_denied',
        correlationId: params.correlationId,
        message: 'Quyền AI đã thay đổi hoặc bị thu hồi trong khi xử lý.',
      })
    }

    for (const scope of params.requiredScopes) {
      assertNeverFinanceOrJournalScope(scope)
      if (!ALLOWED_AI_PERMISSION_SCOPES.includes(scope as AiPermissionScope)) {
        throw new AiPipelineError({
          code: 'UNKNOWN_PERMISSION_SCOPE',
          category: 'permission_denied',
          correlationId: params.correlationId,
          message: `Phạm vi "${scope}" không được hỗ trợ.`,
        })
      }
      if (this.policy.scopes[scope as AiPermissionScope] !== true) {
        throw new AiPipelineError({
          code: 'PERMISSION_SCOPE_REVOKED',
          category: 'permission_denied',
          correlationId: params.correlationId,
          message: `Chưa cấp quyền hoặc đã thu hồi quyền cho phạm vi "${scope}".`,
        })
      }
    }

    if (params.requireExternalProvider && !this.policy.allowSendToGemini) {
      throw new AiPipelineError({
        code: 'EXTERNAL_PROVIDER_SEND_FORBIDDEN',
        category: 'permission_denied',
        correlationId: params.correlationId,
        message: 'Người dùng chưa cho phép gửi ngữ cảnh ra AI provider bên ngoài.',
      })
    }
  }

  recordAudit(entry: Omit<AiAuditLogEntry, 'auditId' | 'timestamp'>): AiAuditLogEntry {
    const record: AiAuditLogEntry = {
      auditId: createCorrelationId('aud'),
      timestamp: new Date().toISOString(),
      ...entry,
    }
    this.auditTrail.push(record)
    if (this.auditTrail.length > MAX_AI_AUDIT_ENTRIES) {
      this.auditTrail = this.auditTrail.slice(-MAX_AI_AUDIT_ENTRIES)
    }
    return record
  }

  getAuditTrail(): AiAuditLogEntry[] {
    return this.auditTrail.map((item) => ({ ...item }))
  }

  logProviderDecision(params: {
    correlationId: string
    action: string
    outcome: AiAuditLogEntry['outcome']
    providerStatus: AiProviderRuntimeStatus
    reasonCode: string
    detail: string
  }): AiAuditLogEntry {
    return this.recordAudit({
      level: params.action.includes('stage') ? 'L2_CONTROLLED' : 'L1_AUTONOMOUS',
      ...params,
    })
  }
}

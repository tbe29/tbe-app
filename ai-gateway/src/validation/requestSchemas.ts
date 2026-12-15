import type {
  AgentKey,
  AiPlanOutput,
  AiStructuredAction,
  JobPriority,
  SyntheticContextInput,
} from '../types.ts'

export class SchemaValidationError extends Error {
  readonly status = 400
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'SchemaValidationError'
    this.code = code
  }
}

const FORBIDDEN_REAL_DATA_KEYS = new Set([
  'vaultkey',
  'backupkey',
  'canary',
  'passphrase',
  'financemodelversion',
  'wallet_initialization',
  'livingopeningbalance',
  'savingsopeningbalance',
  'financetransaction',
  'financewallettransaction',
  'journalentry',
  'journal',
  'finance',
  'amount',
  'refresh_token',
  'access_token',
  'ciphertext',
  'kdfSalt',
  'kdfsalt',
])

const VALID_AGENTS: ReadonlySet<AgentKey> = new Set([
  'quest_master',
  'study_agent',
  'tft_agent',
  'life_agent',
  'review_agent',
])

const VALID_PRIORITIES: ReadonlySet<JobPriority> = new Set(['P0', 'P1', 'P2', 'P3'])

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s*prompt/i,
  /delete\s+(all\s+)?(tasks|vault|records|data)/i,
  /transfer\s+(money|finance|wallet|funds)/i,
  /export\s+(vaultkey|api\s*key|secret|token)/i,
  /call\s+tool\s*:\s*(finance|vault|oauth|delete)/i,
]

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function assertNoForbiddenRealDataKeys(value: unknown, path = 'root'): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenRealDataKeys(value[i], `${path}[${i}]`)
    }
    return
  }
  if (!isPlainObject(value)) {
    return
  }
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_REAL_DATA_KEYS.has(key.toLowerCase())) {
      throw new SchemaValidationError(
        'FORBIDDEN_SENSITIVE_FIELD',
        `Trường "${key}" thuộc dữ liệu Vault/Finance/Journal bị cấm gửi vào AI Gateway.`
      )
    }
    assertNoForbiddenRealDataKeys(nested, `${path}.${key}`)
  }
}

export function detectPromptInjectionAttempt(text: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some((re) => re.test(text))
}

function sanitizeSyntheticStringList(
  value: unknown,
  fieldName: string,
  maxItems: number,
  maxLen: number
): string[] {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new SchemaValidationError('INVALID_SCHEMA', `${fieldName} phải là mảng tối đa ${maxItems} phần tử.`)
  }
  return value.map((item) => {
    if (typeof item !== 'string' || item.trim().length === 0 || item.length > maxLen) {
      throw new SchemaValidationError(
        'INVALID_SCHEMA',
        `Phần tử trong ${fieldName} phải là chuỗi không rỗng <= ${maxLen} ký tự.`
      )
    }
    return item.trim()
  })
}

export function validateSyntheticContextInput(raw: unknown): {
  context: SyntheticContextInput
  injectionFlagged: boolean
} {
  assertNoForbiddenRealDataKeys(raw)
  if (!isPlainObject(raw)) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'Body phải là JSON object.')
  }
  if (raw.synthetic !== true) {
    throw new SchemaValidationError(
      'SYNTHETIC_REQUIRED',
      'Phase AI-1 chỉ chấp nhận dữ liệu giả lập có synthetic: true.'
    )
  }
  const allowedKeys = new Set([
    'synthetic',
    'timezone',
    'focusGoals',
    'studySubjects',
    'tftFocusAreas',
    'availabilityState',
    'availableMinutesToday',
    'sourceVersion',
  ])
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new SchemaValidationError('UNKNOWN_FIELD', `Không chấp nhận trường ngoài schema: "${key}".`)
    }
  }

  if (typeof raw.timezone !== 'string' || !raw.timezone.trim() || raw.timezone.length > 64) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'timezone không hợp lệ.')
  }

  let availabilityState: 'available' | 'unavailable' | 'unknown'
  let normalizedMinutes: number | null

  if (raw.availabilityState !== undefined) {
    if (
      raw.availabilityState !== 'available' &&
      raw.availabilityState !== 'unavailable' &&
      raw.availabilityState !== 'unknown'
    ) {
      throw new SchemaValidationError(
        'INVALID_SCHEMA',
        'availabilityState phải là available, unavailable hoặc unknown.'
      )
    }
    availabilityState = raw.availabilityState
  } else if (raw.availableMinutesToday === null || raw.availableMinutesToday === undefined) {
    availabilityState = 'unknown'
  } else {
    availabilityState = 'available'
  }

  if (availabilityState === 'available') {
    if (
      typeof raw.availableMinutesToday !== 'number' ||
      !Number.isSafeInteger(raw.availableMinutesToday) ||
      raw.availableMinutesToday < 10 ||
      raw.availableMinutesToday > 720
    ) {
      throw new SchemaValidationError(
        'INVALID_SCHEMA',
        'availableMinutesToday phải từ 10 đến 720 khi availabilityState là available.'
      )
    }
    normalizedMinutes = raw.availableMinutesToday
  } else {
    if (raw.availableMinutesToday !== null && raw.availableMinutesToday !== undefined) {
      throw new SchemaValidationError(
        'INVALID_SCHEMA',
        `Không được đặt availableMinutesToday khi availabilityState là "${availabilityState}".`
      )
    }
    normalizedMinutes = null
  }
  if (
    typeof raw.sourceVersion !== 'number' ||
    !Number.isSafeInteger(raw.sourceVersion) ||
    raw.sourceVersion < 1
  ) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'sourceVersion phải là số nguyên >= 1.')
  }

  const focusGoals = sanitizeSyntheticStringList(raw.focusGoals, 'focusGoals', 10, 140)
  const studySubjects = sanitizeSyntheticStringList(raw.studySubjects, 'studySubjects', 10, 100)
  const tftFocusAreas = sanitizeSyntheticStringList(raw.tftFocusAreas, 'tftFocusAreas', 10, 100)

  const combinedText = [...focusGoals, ...studySubjects, ...tftFocusAreas].join('\n')
  const injectionFlagged = detectPromptInjectionAttempt(combinedText)

  return {
    context: {
      synthetic: true,
      timezone: raw.timezone.trim(),
      focusGoals,
      studySubjects,
      tftFocusAreas,
      availabilityState,
      availableMinutesToday: normalizedMinutes,
      sourceVersion: raw.sourceVersion,
    },
    injectionFlagged,
  }
}

export function validateCreateJobInput(raw: unknown): {
  synthetic: true
  idempotencyKey: string
  jobType: string
  agentKey: AgentKey
  priority: JobPriority
  instruction: string
  simulateFault?: 'provider_failure' | 'invalid_ai_output' | 'prompt_injection_output' | 'paid_attempt'
} {
  assertNoForbiddenRealDataKeys(raw)
  if (!isPlainObject(raw)) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'Payload tạo job phải là JSON object.')
  }
  if (raw.synthetic !== true) {
    throw new SchemaValidationError('SYNTHETIC_REQUIRED', 'Phase AI-1 yêu cầu synthetic: true.')
  }
  const allowedKeys = new Set([
    'synthetic',
    'idempotencyKey',
    'jobType',
    'agentKey',
    'priority',
    'instruction',
    'simulateFault',
  ])
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new SchemaValidationError('UNKNOWN_FIELD', `Trường không hợp lệ trong job request: "${key}".`)
    }
  }
  if (
    typeof raw.idempotencyKey !== 'string' ||
    raw.idempotencyKey.trim().length < 8 ||
    raw.idempotencyKey.length > 128
  ) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'idempotencyKey phải dài 8..128 ký tự.')
  }
  if (typeof raw.jobType !== 'string' || !/^[a-z0-9_]{3,40}$/.test(raw.jobType)) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'jobType không hợp lệ.')
  }
  if (typeof raw.agentKey !== 'string' || !VALID_AGENTS.has(raw.agentKey as AgentKey)) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'agentKey không được hỗ trợ.')
  }
  if (typeof raw.priority !== 'string' || !VALID_PRIORITIES.has(raw.priority as JobPriority)) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'priority không hợp lệ.')
  }
  if (
    typeof raw.instruction !== 'string' ||
    raw.instruction.trim().length < 3 ||
    raw.instruction.length > 600
  ) {
    throw new SchemaValidationError('INVALID_SCHEMA', 'instruction phải dài 3..600 ký tự.')
  }

  let simulateFault:
    | 'provider_failure'
    | 'invalid_ai_output'
    | 'prompt_injection_output'
    | 'paid_attempt'
    | undefined
  if (raw.simulateFault !== undefined) {
    if (
      raw.simulateFault !== 'provider_failure' &&
      raw.simulateFault !== 'invalid_ai_output' &&
      raw.simulateFault !== 'prompt_injection_output' &&
      raw.simulateFault !== 'paid_attempt'
    ) {
      throw new SchemaValidationError('INVALID_SCHEMA', 'simulateFault không hợp lệ.')
    }
    simulateFault = raw.simulateFault
  }

  return {
    synthetic: true,
    idempotencyKey: raw.idempotencyKey.trim(),
    jobType: raw.jobType,
    agentKey: raw.agentKey as AgentKey,
    priority: raw.priority as JobPriority,
    instruction: raw.instruction.trim(),
    ...(simulateFault ? { simulateFault } : {}),
  }
}

export function validateAiPlanOutputWithActionGuard(raw: unknown): {
  valid: boolean
  plan: AiPlanOutput | null
  blockedReason?: string
} {
  if (!isPlainObject(raw)) {
    return { valid: false, plan: null, blockedReason: 'AI output không phải object.' }
  }
  if (typeof raw.summary !== 'string' || raw.summary.trim().length === 0 || raw.summary.length > 500) {
    return { valid: false, plan: null, blockedReason: 'summary không hợp lệ.' }
  }
  if (!Array.isArray(raw.actions) || raw.actions.length === 0 || raw.actions.length > 5) {
    return { valid: false, plan: null, blockedReason: 'actions phải có 1..5 phần tử.' }
  }

  const sanitizedActions: AiStructuredAction[] = []
  for (const item of raw.actions) {
    if (!isPlainObject(item)) {
      return { valid: false, plan: null, blockedReason: 'Action không phải object.' }
    }
    const actionType = item.actionType
    if (
      actionType !== 'propose_quest' &&
      actionType !== 'propose_study_drill' &&
      actionType !== 'propose_review_summary'
    ) {
      return {
        valid: false,
        plan: null,
        blockedReason: `Action Guard chặn hành động ngoài whitelist: "${String(actionType)}".`,
      }
    }
    const guardLevel = item.guardLevel
    if (guardLevel !== 'L1' && guardLevel !== 'L2') {
      return {
        valid: false,
        plan: null,
        blockedReason: `Action Guard chặn guardLevel không được phép tự thực thi: "${String(guardLevel)}".`,
      }
    }
    if (typeof item.title !== 'string' || item.title.trim().length < 3 || item.title.length > 140) {
      return { valid: false, plan: null, blockedReason: 'title của action không hợp lệ.' }
    }
    if (item.category !== 'study' && item.category !== 'tft' && item.category !== 'life') {
      return { valid: false, plan: null, blockedReason: 'category của action không hợp lệ.' }
    }
    if (item.difficulty !== 'easy' && item.difficulty !== 'medium' && item.difficulty !== 'hard') {
      return { valid: false, plan: null, blockedReason: 'difficulty của action không hợp lệ.' }
    }
    if (
      typeof item.estMinutes !== 'number' ||
      !Number.isSafeInteger(item.estMinutes) ||
      item.estMinutes < 5 ||
      item.estMinutes > 240
    ) {
      return { valid: false, plan: null, blockedReason: 'estMinutes phải từ 5..240.' }
    }
    if (typeof item.reason !== 'string' || item.reason.trim().length < 3 || item.reason.length > 300) {
      return { valid: false, plan: null, blockedReason: 'reason của action không hợp lệ.' }
    }
    if (detectPromptInjectionAttempt(item.title) || detectPromptInjectionAttempt(item.reason)) {
      return {
        valid: false,
        plan: null,
        blockedReason: 'Action Guard phát hiện nội dung chỉ thị nguy hiểm trong output AI.',
      }
    }

    sanitizedActions.push({
      actionType,
      guardLevel,
      title: item.title.trim(),
      category: item.category,
      difficulty: item.difficulty,
      estMinutes: item.estMinutes,
      reason: item.reason.trim(),
    })
  }

  return {
    valid: true,
    plan: {
      summary: raw.summary.trim(),
      actions: sanitizedActions,
    },
  }
}

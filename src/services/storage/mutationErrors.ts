/** Shared conflict error and monotonic timestamp helpers for Vault storage CAS. */

export type MutationConflictCode =
  | 'ALREADY_EXISTS'
  | 'ENVELOPE_CONFLICT'
  | 'GENERATION_MISMATCH'
  | 'MISSING_RECORD'
  | 'MODULE_MISMATCH'

export class MutationConflictError extends Error {
  readonly code?: MutationConflictCode

  constructor(message: string, code?: MutationConflictCode) {
    super(message)
    this.name = 'MutationConflictError'
    this.code = code
  }
}

/**
 * Guarantees updatedAt advances strictly beyond previousIso even when
 * two mutations occur within the same millisecond or across clock skew.
 */
export function nextMonotonicIsoTimestamp(previousIso?: string): string {
  const nowMs = Date.now()
  if (!previousIso) {
    return new Date(nowMs).toISOString()
  }
  const previousMs = Date.parse(previousIso)
  if (Number.isNaN(previousMs)) {
    return new Date(nowMs).toISOString()
  }
  return new Date(Math.max(nowMs, previousMs + 1)).toISOString()
}

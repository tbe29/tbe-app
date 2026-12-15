/** Shared optimistic-concurrency and monotonic timestamp helpers for Vault mutations. */

export {
  MutationConflictError,
  nextMonotonicIsoTimestamp,
  type MutationConflictCode,
} from '../services/storage/mutationErrors'

export class HomeUndoRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HomeUndoRejectedError'
  }
}

export function assertProvidedExpectedGeneration(params: {
  expectedGeneration?: unknown
}): number | undefined {
  if (!('expectedGeneration' in params)) {
    return undefined
  }
  const value = params.expectedGeneration
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error('expectedGeneration không hợp lệ.')
  }
  return value
}

export class RateLimitExceededError extends Error {
  readonly status = 429
  readonly code = 'RATE_LIMIT_EXCEEDED'
  readonly retryAfterSeconds: number

  constructor(retryAfterSeconds: number) {
    super('Vượt giới hạn tần suất gọi API. Vui lòng thử lại sau.')
    this.name = 'RateLimitExceededError'
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export async function enforceRateLimit(params: {
  db: D1Database
  bucketKey: string
  windowSeconds: number
  maxRequests: number
  nowMs: number
}): Promise<void> {
  const currentWindow = Math.floor(params.nowMs / 1000 / params.windowSeconds)
  const row = await params.db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, window_start, count)
       VALUES (?, ?, 1)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE
           WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1
           ELSE 1
         END,
         window_start = excluded.window_start
       RETURNING count`
    )
    .bind(params.bucketKey, currentWindow)
    .first<{ count: number }>()

  if (Number(row?.count ?? 0) > params.maxRequests) {
    const windowEndSec = (currentWindow + 1) * params.windowSeconds
    const retryAfter = Math.max(1, windowEndSec - Math.floor(params.nowMs / 1000))
    throw new RateLimitExceededError(retryAfter)
  }
}

/**
 * MyLife — Phase AI-6.6: Local Background Agent Readiness & Job Queue Controller
 *
 * Provides deterministic-first local job queue lifecycle readiness:
 * - Disabled / passive by default (`backgroundExecutionActive: false`).
 * - Lease ownership & TTL expiration recovery.
 * - Exponential retry backoff (`maxAttempts = 2`) and Dead-Letter (`failed_dlq`).
 * - Deduplication via `idempotencyKey` + `inputHash` and bounded queue capacity.
 * - Pause, Emergency Stop, permission/budget/generation revalidation, and restart recovery.
 */

import { AiPipelineError, createCorrelationId, type AiPermissionScope } from './aiContracts'

export const MAX_LOCAL_QUEUE_DEPTH = 20
export const MAX_LOCAL_JOB_ATTEMPTS = 2
export const DEFAULT_JOB_LEASE_TTL_MS = 60_000

export type LocalBackgroundJobStatus =
  | 'queued'
  | 'claimed'
  | 'completed'
  | 'retry_wait'
  | 'failed_dlq'
  | 'cancelled'
  | 'paused'

export interface LocalBackgroundJob {
  jobId: string
  idempotencyKey: string
  inputHash: string
  jobType: 'quest_intelligence_refresh' | 'weekly_progress_digest' | 'calendar_sync_evaluate'
  requiredScopes: AiPermissionScope[]
  expectedVaultGeneration: number
  expectedPermissionEpoch: number
  status: LocalBackgroundJobStatus
  attemptCount: number
  maxAttempts: number
  leaseOwner: string | null
  leaseExpiresAtMs: number | null
  nextAttemptAtMs: number | null
  lastErrorCode: string | null
  lastErrorMessage: string | null
  createdAt: string
  updatedAt: string
}

export interface LocalBackgroundAgentSnapshot {
  backgroundExecutionActive: boolean
  pausedByUser: boolean
  emergencyStop: boolean
  jobs: LocalBackgroundJob[]
}

export function computeRetryBackoffMs(attemptCount: number): number {
  if (attemptCount <= 1) return 15 * 60 * 1000
  return 60 * 60 * 1000
}

export class LocalBackgroundAgentCoordinator {
  private backgroundExecutionActive = false
  private pausedByUser = false
  private emergencyStop = false
  private jobs: LocalBackgroundJob[] = []

  constructor(initial?: Partial<LocalBackgroundAgentSnapshot>) {
    this.backgroundExecutionActive = initial?.backgroundExecutionActive === true
    this.pausedByUser = initial?.pausedByUser === true
    this.emergencyStop = initial?.emergencyStop === true
    this.jobs = (initial?.jobs ?? []).map((j) => ({ ...j, requiredScopes: [...j.requiredScopes] }))
  }

  getSnapshot(): LocalBackgroundAgentSnapshot {
    return {
      backgroundExecutionActive: this.backgroundExecutionActive,
      pausedByUser: this.pausedByUser,
      emergencyStop: this.emergencyStop,
      jobs: this.jobs.map((j) => ({ ...j, requiredScopes: [...j.requiredScopes] })),
    }
  }

  setPaused(paused: boolean): void {
    this.pausedByUser = paused
  }

  setEmergencyStop(active: boolean): void {
    this.emergencyStop = active
    if (active) {
      const nowIso = new Date().toISOString()
      // Revoke in-flight leases immediately upon Emergency Stop
      this.jobs = this.jobs.map((job) =>
        job.status === 'claimed'
          ? {
              ...job,
              status: 'paused',
              leaseOwner: null,
              leaseExpiresAtMs: null,
              lastErrorCode: 'EMERGENCY_STOP_ACTIVE',
              lastErrorMessage: 'Đã dừng khẩn cấp bởi Emergency Stop.',
              updatedAt: nowIso,
            }
          : job
      )
    }
  }

  enqueue(params: {
    idempotencyKey: string
    inputHash: string
    jobType: LocalBackgroundJob['jobType']
    requiredScopes: AiPermissionScope[]
    expectedVaultGeneration: number
    expectedPermissionEpoch: number
    nowMs?: number
  }): { job: LocalBackgroundJob; deduplicated: boolean } {
    if (this.emergencyStop) {
      throw new AiPipelineError({
        code: 'EMERGENCY_STOP_ACTIVE',
        category: 'budget_blocked',
        message: 'Emergency Stop đang bật; không thể xếp hàng background job.',
      })
    }

    const existing = this.jobs.find(
      (j) =>
        j.idempotencyKey === params.idempotencyKey ||
        (j.inputHash === params.inputHash &&
          (j.status === 'queued' || j.status === 'claimed' || j.status === 'retry_wait'))
    )
    if (existing) {
      return { job: { ...existing }, deduplicated: true }
    }

    const activeQueueCount = this.jobs.filter(
      (j) => j.status === 'queued' || j.status === 'claimed' || j.status === 'retry_wait'
    ).length
    if (activeQueueCount >= MAX_LOCAL_QUEUE_DEPTH) {
      throw new AiPipelineError({
        code: 'QUEUE_CAPACITY_REACHED',
        category: 'non_retryable',
        message: `Hàng đợi AI cục bộ đã đạt giới hạn ${MAX_LOCAL_QUEUE_DEPTH} công việc.`,
      })
    }

    const nowIso = new Date(params.nowMs ?? Date.now()).toISOString()
    const created: LocalBackgroundJob = {
      jobId: createCorrelationId('bgjob'),
      idempotencyKey: params.idempotencyKey,
      inputHash: params.inputHash,
      jobType: params.jobType,
      requiredScopes: [...params.requiredScopes],
      expectedVaultGeneration: params.expectedVaultGeneration,
      expectedPermissionEpoch: params.expectedPermissionEpoch,
      status: 'queued',
      attemptCount: 0,
      maxAttempts: MAX_LOCAL_JOB_ATTEMPTS,
      leaseOwner: null,
      leaseExpiresAtMs: null,
      nextAttemptAtMs: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    this.jobs.push(created)
    return { job: { ...created }, deduplicated: false }
  }

  claimNextEligible(params: {
    workerId: string
    currentVaultGeneration: number
    currentPermissionEpoch: number
    leaseTtlMs?: number
    nowMs?: number
  }): LocalBackgroundJob | null {
    if (this.pausedByUser || this.emergencyStop) {
      return null
    }
    const nowMs = params.nowMs ?? Date.now()
    const nowIso = new Date(nowMs).toISOString()

    // Stale generation or revoked permission jobs are cancelled automatically before claim
    for (const job of this.jobs) {
      if (job.status === 'queued' || job.status === 'retry_wait') {
        if (job.expectedVaultGeneration !== params.currentVaultGeneration) {
          job.status = 'cancelled'
          job.lastErrorCode = 'STALE_VAULT_GENERATION'
          job.lastErrorMessage = 'Vault đã đổi thế hệ; job cũ bị hủy an toàn.'
          job.updatedAt = nowIso
        } else if (job.expectedPermissionEpoch !== params.currentPermissionEpoch) {
          job.status = 'cancelled'
          job.lastErrorCode = 'PERMISSION_EPOCH_CHANGED'
          job.lastErrorMessage = 'Quyền AI đã thay đổi; job cũ cần khởi tạo lại.'
          job.updatedAt = nowIso
        }
      }
    }

    const candidate = this.jobs.find(
      (j) =>
        (j.status === 'queued' || j.status === 'retry_wait') &&
        (j.nextAttemptAtMs === null || j.nextAttemptAtMs <= nowMs)
    )
    if (!candidate) return null

    const ttl = Math.max(1_000, params.leaseTtlMs ?? DEFAULT_JOB_LEASE_TTL_MS)
    candidate.status = 'claimed'
    candidate.attemptCount += 1
    candidate.leaseOwner = params.workerId
    candidate.leaseExpiresAtMs = nowMs + ttl
    candidate.updatedAt = nowIso
    return { ...candidate, requiredScopes: [...candidate.requiredScopes] }
  }

  recoverAfterRestart(params: {
    currentVaultGeneration: number
    nowMs?: number
  }): { reclaimedCount: number; cancelledStaleCount: number } {
    const nowMs = params.nowMs ?? Date.now()
    const nowIso = new Date(nowMs).toISOString()
    let reclaimedCount = 0
    let cancelledStaleCount = 0

    for (const job of this.jobs) {
      if (
        (job.status === 'queued' || job.status === 'claimed' || job.status === 'retry_wait') &&
        job.expectedVaultGeneration !== params.currentVaultGeneration
      ) {
        job.status = 'cancelled'
        job.leaseOwner = null
        job.leaseExpiresAtMs = null
        job.lastErrorCode = 'STALE_VAULT_GENERATION'
        job.updatedAt = nowIso
        cancelledStaleCount += 1
        continue
      }

      if (job.status === 'claimed' && (job.leaseExpiresAtMs === null || job.leaseExpiresAtMs <= nowMs)) {
        job.leaseOwner = null
        job.leaseExpiresAtMs = null
        if (job.attemptCount >= job.maxAttempts) {
          job.status = 'failed_dlq'
          job.lastErrorCode = 'LEASE_EXPIRED_MAX_ATTEMPTS'
        } else {
          job.status = 'retry_wait'
          job.nextAttemptAtMs = nowMs + computeRetryBackoffMs(job.attemptCount)
          job.lastErrorCode = 'LEASE_EXPIRED_RECOVERED'
        }
        job.updatedAt = nowIso
        reclaimedCount += 1
      }
    }

    return { reclaimedCount, cancelledStaleCount }
  }

  completeJob(params: { jobId: string; workerId: string; nowMs?: number }): boolean {
    const job = this.jobs.find((j) => j.jobId === params.jobId)
    if (!job || job.status !== 'claimed' || job.leaseOwner !== params.workerId) {
      return false
    }
    job.status = 'completed'
    job.leaseOwner = null
    job.leaseExpiresAtMs = null
    job.lastErrorCode = null
    job.lastErrorMessage = null
    job.updatedAt = new Date(params.nowMs ?? Date.now()).toISOString()
    return true
  }

  failClaimedJob(params: {
    jobId: string
    workerId: string
    errorCode: string
    errorMessage: string
    retryable: boolean
    nowMs?: number
  }): LocalBackgroundJobStatus | 'lease_lost' {
    const job = this.jobs.find((j) => j.jobId === params.jobId)
    if (!job || job.status !== 'claimed' || job.leaseOwner !== params.workerId) {
      return 'lease_lost'
    }
    const nowMs = params.nowMs ?? Date.now()
    job.leaseOwner = null
    job.leaseExpiresAtMs = null
    job.lastErrorCode = params.errorCode
    job.lastErrorMessage = params.errorMessage
    job.updatedAt = new Date(nowMs).toISOString()

    if (params.retryable && job.attemptCount < job.maxAttempts) {
      job.status = 'retry_wait'
      job.nextAttemptAtMs = nowMs + computeRetryBackoffMs(job.attemptCount)
    } else {
      job.status = 'failed_dlq'
    }
    return job.status
  }

  cancelJob(jobId: string, reason = 'Cancelled by user'): boolean {
    const job = this.jobs.find((j) => j.jobId === jobId)
    if (!job || job.status === 'completed' || job.status === 'cancelled') {
      return false
    }
    job.status = 'cancelled'
    job.leaseOwner = null
    job.leaseExpiresAtMs = null
    job.lastErrorCode = 'USER_CANCELLED'
    job.lastErrorMessage = reason
    job.updatedAt = new Date().toISOString()
    return true
  }
}

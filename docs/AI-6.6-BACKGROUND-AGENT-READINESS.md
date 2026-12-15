# Phase AI-6.6 — Background Agent Readiness Report

**Status:** IMPLEMENTED · TESTED · PASS (Local Passive Readiness; Production Cron & Background Active Execution Kept OFF)

## 1. Queue & Lifecycle Guarantees

Implemented across [backgroundAgentLocal.ts](file:///D:/MyLife/src/services/ai/backgroundAgentLocal.ts) and [scheduler.ts](file:///D:/MyLife/ai-gateway/src/agent/scheduler.ts):

- **Default Inactive Mode:** `backgroundExecutionActive` defaults strictly to `false`. Zero unsolicited background jobs spawn at runtime.
- **Idempotency & Deduplication:** `enqueue()` deduplicates on both `idempotencyKey` and active `inputHash`, capping queue depth at `MAX_LOCAL_QUEUE_DEPTH = 20`.
- **Lease Safety & Restart Recovery:** `claimNextEligible` attaches `leaseOwner` and `leaseExpiresAtMs`. `recoverAfterRestart()` detects expired leases (transitioning `retry_wait` -> `failed_dlq` after `MAX_LOCAL_JOB_ATTEMPTS = 2`) and cancels stale `expectedVaultGeneration` or `expectedPermissionEpoch` jobs automatically.
- **User Pause & Emergency Stop:** `setEmergencyStop(true)` immediately revokes in-flight claimed leases and blocks new enqueues (`EMERGENCY_STOP_ACTIVE`).
- **Deterministic-First Execution:** Routes deterministic rule evaluation (`0 VND`) before selecting an AI provider adapter.

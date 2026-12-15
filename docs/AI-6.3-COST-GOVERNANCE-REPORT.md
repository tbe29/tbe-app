# Phase AI-6.3 — Cost Governance & Emergency Control Report

**Status:** IMPLEMENTED · TESTED · PASS (Verified 0 VND Actual Spending)

## 1. Enforced Budget Architecture

Implemented across [localCostGovernor.ts](file:///D:/MyLife/src/services/ai/localCostGovernor.ts), [pricing.ts](file:///D:/MyLife/ai-gateway/src/cost/pricing.ts), and [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts):

- **Hard Ceiling & Thresholds:**
  - `0 – 30,000 VND`: `normal`
  - `30,001 – 40,000 VND`: `warning`
  - `40,001 – 44,999 VND`: `strong_warning`
  - `45,000 – 49,999 VND`: `internal_stop` (blocks new reservations fail-closed)
  - `>= 50,000 VND`: `hard_cap_blocked` (absolute monthly hard cap; policy clamps max cap `<= 50,000 VND`)
- **Daily & Per-Request Caps:** `1,600 VND/day`, `25 jobs/day`, `4,000 input tokens/call`, `1,000 output tokens`.
- **Fail-Closed Guarantees:** Blocks unconditionally when:
  - `paidProviderLocked === true` (default)
  - `billingVerified === false` (default)
  - Unknown model ID (`UNKNOWN_MODEL_PRICING`)
  - Missing or invalid `fxVndPerUsd` (`UNKNOWN_FX_CONVERSION`)
  - `emergencyStop === true` (`EMERGENCY_STOP_ACTIVE`)
  - `providerKillSwitch === true` (`PROVIDER_KILL_SWITCH_ACTIVE`)
- **Concurrency & Idempotency:** Synchronous `reserve()` tracks worst-case pending cost in `reservations`; `settle()` records idempotent `usageKey = correlationId:attemptNo`; `release()` immediately returns reserved headroom if an execution aborts or fails.

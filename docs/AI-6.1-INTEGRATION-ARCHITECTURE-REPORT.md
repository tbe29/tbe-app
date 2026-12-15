# Phase AI-6.1 — Integration Architecture Report

**Status:** IMPLEMENTED · TESTED · PASS (Local Integration Ready; Cloud & Paid Providers Kept Disabled)

## 1. Unified Canonical Architecture

Implemented a single cohesive pipeline spanning `src/services/ai/` and connecting directly to existing Vault, Quest Master, and Personal RPG domain engines without duplicating XP, lifecycle, or storage logic:

```text
PWA UI (DashboardSection / AiControlCenterSection / QuestApprovalSection)
  → Local Vault (EncryptedRepository + expectedGeneration + CAS)
  → AiPermissionManager (L1/L2/L3 + permissionEpoch + Finance/Journal LOCKED)
  → DerivedCalendarProjection (calendarIntelligence.ts — 5 honest states)
  → LocalCostGovernor (50,000 VND cap, 45,000 internal stop, Emergency Stop)
  → Provider Adapter (Deterministic Engine default | Mock Gemini Contract | Fail-Closed Gemini Gate)
  → Action Guard (parseAndValidateGeminiResponse + questValidation)
  → Quest Proposal Staging (stageQuestProposal -> pending_approval ONLY)
  → User Approval (acceptQuestProposalRecord -> Task + Quest)
  → Authoritative Execution (completeQuestRecord -> XP Ledger + RPG Profile)
  → RPG Projection (loadRpgProjection)
```

## 2. Implemented Contracts & Guarantees

File: [aiContracts.ts](file:///D:/MyLife/src/services/ai/aiContracts.ts), [aiHubService.ts](file:///D:/MyLife/src/services/ai/aiHubService.ts), [aiControlStore.ts](file:///D:/MyLife/src/services/ai/aiControlStore.ts)
- **Versioned Schemas:** `AI_CONTRACT_SCHEMA_VERSION = 1` across `AiRequestEnvelope`, `AiResponseEnvelope`, and `AiValidatedPlanPayload`.
- **Correlation & Idempotency:** Every run receives a unique `correlationId` (`createCorrelationId`) linked to idempotent `proposalId` / `idempotencyKey` and atomic cost reservation/settlement (`correlationId:attemptNo`).
- **Cancellation & Deadlines:** `AbortSignal` propagation across HTTP transport + timeout timers + commit guard (`assertSessionActiveBeforeCommit`) verifying Vault lock state, `permissionEpoch`, Emergency Stop, and `expectedGeneration` immediately prior to staging.
- **Honest Failure Propagation:** `AiPipelineError` classifies failures into `retryable`, `rate_limited`, `timeout`, `cancelled`, `non_retryable`, `permission_denied`, `budget_blocked`, and `safety_blocked` — UI displays exact errors and never reports false success.

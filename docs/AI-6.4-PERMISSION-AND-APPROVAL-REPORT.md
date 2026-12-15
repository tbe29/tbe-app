# Phase AI-6.4 — Permission & Approval System Report

**Status:** IMPLEMENTED · TESTED · PASS

## 1. Three-Tier Authority Model

Implemented in [aiPermissionService.ts](file:///D:/MyLife/src/services/ai/aiPermissionService.ts) (`AI_ACTION_TIER_MATRIX`, `AiPermissionManager`):

- **Level 1 — Autonomous:** Analyze user-permitted scopes (`goals`, `tasks`, `habits`, `study_notes`, `tft`, `progress`), generate contextual summaries and prioritized drafts without writing state.
- **Level 2 — Controlled Action:** Stage Quest Proposals into the isolated `quests` module strictly as `pending_approval`, enforced by schema validators and `stageQuestProposal`.
- **Level 3 — Explicit User Approval Only:** Accept Quest / create Task, modify Finance, access Journal, delete records, change Vault passphrase / Backup, expand Google Calendar OAuth scope, share externally, or activate Paid/Cloud APIs.

## 2. Enforceable Runtime Invariants

- **Permanent Finance & Journal Lock:** `assertNeverFinanceOrJournalScope` & `AUTHORITATIVE_MODULE_REGISTRY` reject `'finance'` and `'journal'` unconditionally.
- **In-Flight Revocation (`permissionEpoch`):** Toggling any scope or provider setting increments `permissionEpoch`. `runUnifiedAiAssistantPipeline` verifies `expectedPermissionEpoch` both before execution and inside the pre-commit guard immediately before Vault writes.
- **Auditable Trail:** Every scope toggle, Emergency Stop change, and pipeline attempt appends a redacted `AiAuditLogEntry` visible in `Trung tâm AI & Quyền hạn`.

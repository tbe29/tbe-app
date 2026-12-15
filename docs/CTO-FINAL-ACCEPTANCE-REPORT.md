# MYLIFE — CTO FINAL ACCEPTANCE & CROSS-PHASE AUDIT REPORT

**Project:** `D:\MyLife` (MyLife — Personal OS)  
**Date:** `2026-12-13` (local `+07:00`)  
**Audit Role:** Independent CTO & QA Lead  
**Budget / Safety Mode:** Local-only · `0 VND` · Zero production deploy · Zero Cloudflare/Gemini calls · Zero real Vault mutations  

---

## 1. Executive Verdict

**OVERALL VERDICT: `PASS WITH CONDITIONS`**

- **What genuinely works and is verified today:**
  - Local Personal OS core (Vault AES-GCM/PBKDF2, IndexedDB `EncryptedRepository`, per-record CAS, atomic Generation Guard, atomic multi-record batches, encrypted Backup/Restore, Home/Settings 2-tab architecture, Finance two-wallet weekly model + **Direct Savings Income**, Task/Habit/Home Undo, Goals, Study Notes, Journal, Analytics, PWA App Shell Cache-First safety) passes all automated checks (**`23/23` Vitest files, `128/128` tests, `eslint` `0` errors, `tsc -b` + `vite build` clean, bundle isolation clean**).
  - Local Quest & RPG core (`AI-4.1` → `AI-4.8`: Quest lifecycle, SHA-256 deterministic IDs, atomic Quest Approval + `TaskItem` creation, Quest Execution + `xp_ledger` + `rpg_profile_v1`, Adaptive Difficulty, Progress Intelligence, Recommendations, 3-state Calendar Quest Planner) passes all automated domain, concurrency, and `EncryptedRepository(fake-indexeddb)` tests.
  - Local `ai-gateway/` (`AI-1` → `AI-3.4`) passes `tsc --noEmit` and **`7/7` Vitest files, `34/34` tests** against Miniflare local D1 emulator with `MockAiProvider`.
- **Why conditions apply (`PASS WITH CONDITIONS`, not unconditional `PASS`):**
  1. **Live interactive browser verification (`Finance Direct-Income`, `QuestApprovalSection`, `AI-4.8E`, and CTO UI guards) is `BLOCKED`** in this environment (neither Chrome `DevToolsActivePort` nor `playwright` is installed).
  2. **Cloud Workspace, Background Agent Cron, and Gemini Free API live integration are local/synthetic/not-implemented in production**: `AI_CLOUD_WORKSPACE_ENABLED = false`, no Cloudflare Worker/D1 exists remotely, and `GeminiFreeSyntheticProvider` has only been tested with synthetic mock `fetch`, never against the live Gemini API.
  3. **Production stays cleanly on Phase 7.1** (`lucent-chebakia-a74962.netlify.app`), untouched by unverified UI releases.

---

## 2. Evidence Reviewed

- **Reports & Architecture Docs Inspected:**
  - [OVERNIGHT-ENGINEERING-FINAL-REPORT.md](file:///D:/MyLife/docs/OVERNIGHT-ENGINEERING-FINAL-REPORT.md)
  - [AI-4.8-DEEP-HARDENING-REPORT.md](file:///D:/MyLife/docs/AI-4.8-DEEP-HARDENING-REPORT.md)
  - [AI-5-PREIMPLEMENTATION-CHALLENGE-REPORT.md](file:///D:/MyLife/docs/AI-5-PREIMPLEMENTATION-CHALLENGE-REPORT.md)
  - [AI-5-PERSONAL-RPG-ARCHITECTURE-DESIGN.md](file:///D:/MyLife/docs/AI-5-PERSONAL-RPG-ARCHITECTURE-DESIGN.md)
  - [FINANCE-DIRECT-INCOME-IMPLEMENTATION-REPORT.md](file:///D:/MyLife/docs/FINANCE-DIRECT-INCOME-IMPLEMENTATION-REPORT.md)
  - [reports/phase7.1-production-deployment.md](file:///D:/MyLife/reports/phase7.1-production-deployment.md)
- **Source Files Directly Audited:**
  - Core & Vault: [App.tsx](file:///D:/MyLife/src/App.tsx), [models.ts](file:///D:/MyLife/src/types/models.ts), [validators.ts](file:///D:/MyLife/src/services/validation/validators.ts), [backupService.ts](file:///D:/MyLife/src/services/backup/backupService.ts), [SettingsSection.tsx](file:///D:/MyLife/src/features/settings/SettingsSection.tsx), [settingsConstants.ts](file:///D:/MyLife/src/features/settings/settingsConstants.ts), [DashboardSection.tsx](file:///D:/MyLife/src/features/DashboardSection.tsx), [homeUndoService.ts](file:///D:/MyLife/src/features/homeUndoService.ts).
  - Finance: [financeService.ts](file:///D:/MyLife/src/features/financeService.ts), [homeFinanceProjection.ts](file:///D:/MyLife/src/features/homeFinanceProjection.ts), [FinanceSection.tsx](file:///D:/MyLife/src/features/FinanceSection.tsx), [AnalyticsSection.tsx](file:///D:/MyLife/src/features/AnalyticsSection.tsx), [financeSelfTest.ts](file:///D:/MyLife/src/services/finance/financeSelfTest.ts), [App.css](file:///D:/MyLife/src/App.css), [index.css](file:///D:/MyLife/src/index.css).
  - Quest & RPG: [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts), [questValidation.ts](file:///D:/MyLife/src/domain/quest/questValidation.ts), [questProposalService.ts](file:///D:/MyLife/src/features/quest/questProposalService.ts), [questApprovalService.ts](file:///D:/MyLife/src/features/quest/questApprovalService.ts), [questExecutionService.ts](file:///D:/MyLife/src/features/quest/questExecutionService.ts), [questIntelligencePipeline.ts](file:///D:/MyLife/src/features/quest/questIntelligencePipeline.ts), [QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx).
  - AI Sync & Gateway: [featureFlag.ts](file:///D:/MyLife/src/services/aiSync/featureFlag.ts), [syncCoordinator.ts](file:///D:/MyLife/src/services/aiSync/syncCoordinator.ts), [syncValidator.ts](file:///D:/MyLife/src/services/aiSync/syncValidator.ts), [geminiProvider.ts](file:///D:/MyLife/ai-gateway/src/providers/geminiProvider.ts).
  - Build/Config: [vite.config.ts](file:///D:/MyLife/vite.config.ts), [eslint.config.js](file:///D:/MyLife/eslint.config.js), [package.json](file:///D:/MyLife/package.json).

---

## 3. Source-Code Verification & Reconciliation vs Prior Claims

| Prior Claim | Independent Source Evidence | Reconciliation |
|---|---|---|
| Vault & test fixtures isolated from prod bundle | Verified [main.tsx](file:///D:/MyLife/src/main.tsx#L20) and `vite.config.ts#L231` only import `mountTestApp` in `serve && mode === 'phase4-test'`; grep on `dist/assets/*.js` returned `0` matches. | **CONFIRMED** |
| Finance Direct Savings Income preserves Living weekly allowance & rollover | Verified [financeService.ts](file:///D:/MyLife/src/features/financeService.ts) routes `destinationWallet === 'savings'` solely via `calculateSavingsWalletBalance()`; `calculateFinanceWalletProjection()` adds only `living` income to `incomeTotal` & `livingBalance`; [AnalyticsSection.tsx](file:///D:/MyLife/src/features/AnalyticsSection.tsx) uses `summarizeMonthlyFinance()`. | **CONFIRMED** |
| `completeQuestRecord()` TOCTOU snapshot skew fixed (AI-4.8C) | Verified [questExecutionService.ts](file:///D:/MyLife/src/features/quest/questExecutionService.ts#L870-L877) reads `[ledgerSnap, profileSnap, profileEnvAtRead, allQuests]` together in `Promise.all` before CAS commit with `MAX_SHARED_PROFILE_CAS_RETRIES = 2`. | **CONFIRMED** |
| `ach_week_rhythm_5` historical window limitation (AI-5 Red-Team) | Verified [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts#L341-L355) scans only `[referenceDateKey - 6, referenceDateKey]`, not arbitrary historical 7-day spans. Left untouched as scheduled P1 (`AI-5.1`). | **CONFIRMED** |
| Cloud Workspace & Gemini disabled on client | Verified [featureFlag.ts](file:///D:/MyLife/src/services/aiSync/featureFlag.ts#L5) (`AI_CLOUD_WORKSPACE_ENABLED = false`), zero network calls in UI, `ai-gateway` contains local Wrangler/Miniflare scripts + mocked `GeminiFreeSyntheticProvider` unit test only. | **CONFIRMED** |
| Cross-module boundaries enforced (`finance` / `journal` isolated) | Verified [validators.ts](file:///D:/MyLife/src/services/validation/validators.ts#L724-L832) + `questProposalService` / `questExecutionService` / `questIntelligencePipeline` + `projectionBuilder` never read/mix `finance` or `journal`; `finance` never reads/mutates `rpg_profile`/`xp_ledger`/`quests`. | **CONFIRMED** |

---

## 4. Cross-Phase Defects & Observations Identified

### A. Small Scoped Defects Discovered & Fixed Safely
1. **UI Premature Setup Card Flash & Submit Race during Initial Decrypt ([FinanceSection.tsx](file:///D:/MyLife/src/features/FinanceSection.tsx)):**
   - **Defect:** Before first `reload()` completed (`loading === true`, `records === []`), `!initialization` evaluated `true`, briefly flashing `"Bắt đầu Ví sinh hoạt"` and leaving `"Khởi tạo hai ví"` enabled while IndexedDB was still decrypting; async handlers also lacked `mountedRef` / `vaultKeyRef` checks after Vault lock/unmount.
   - **Fix Applied:** Added `hasLoadedOnce` state (`hasLoadedRef` for synchronous check in `runAndReload`) so initial mount renders `"Đang tải dữ liệu tài chính…"` cleanly before checking `!initialization`, plus `mountedRef` + `vaultKeyRef` guards in `reload()` and `runAndReload()`.
2. **Quest UI Action Trigger Window During Initial Load ([QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx)):**
   - **Defect:** `runVaultAction()` checked `!vaultKey || busyRecordId !== null || actionInFlightRef.current`, omitting `isLoading`; RPG rebuild and Smart Proposal buttons omitted `isLoading` from `disabled`.
   - **Fix Applied:** Added `isLoading` check to `runVaultAction()` and `disabled={isLoading || busyRecordId !== null}` to both buttons.

### B. Architectural / Edge Observations Documented (Not Modified per Scope Policy)
1. **`inspectRpgConsistency()` Corrupt-Profile Classification ([questExecutionService.ts](file:///D:/MyLife/src/features/quest/questExecutionService.ts#L510-L595)):** When `entries.length > 0` and an existing `rpg_profile_v1` envelope is present in IndexedDB yet fails `validateStoredRpgProfilePayload()` (`.catch(() => null)`), line 585 reports `'PROFILE_MISSING'` rather than checking `getEnvelopeById` (`'PROFILE_STALE_OR_MISMATCHED'`) as line 562 does when `entries.length === 0`. Low severity (rebuild still verifies every Ledger entry cleanly before overwriting).
2. **`stageQuestProposal()` Cross-Tab Quota Check Window ([questProposalService.ts](file:///D:/MyLife/src/features/quest/questProposalService.ts#L179-L233)):** Quota (`maxPending = 3`, `maxDaily = 3`) is checked prior to `createEncryptedRecord`. Single-tab UI is protected by `actionInFlightRef`; cross-tab creation of *distinct* `proposalId`s right at `2 -> 3` could exceed quota by 1 if fired concurrently.
3. **Unimplemented `ModuleKey` Placeholders in Validator ([models.ts](file:///D:/MyLife/src/types/models.ts#L24-L41), [validators.ts](file:///D:/MyLife/src/services/validation/validators.ts#L724-L832)):** `schedule`, `habit_logs`, `tft_profile`, `tft_snapshots`, `tft_matches` exist in `ModuleKey` without module-specific schema branches in `validateRecordPayloadByModule()` (only `id` equality is verified if present) and without UI/service features.
4. **Vite Bundle Chunk Size Warning:** Production chunk `dist/assets/index-C4Sv2X8x.js` (`646.68 kB`, gzip `167.30 kB`) exceeds Vite's default `500 kB` threshold due to static module imports in `SettingsSection.tsx`. Safe for offline PWA, candidate for P2 code splitting.

---

## 5. Fixes Applied in This Mission

- Modified [FinanceSection.tsx](file:///D:/MyLife/src/features/FinanceSection.tsx#L73-L250) (loading state isolation, `hasLoadedOnce` / `hasLoadedRef`, `mountedRef`, `vaultKeyRef`).
- Modified [QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx#L307-L696) (`isLoading` guard in `runVaultAction` and action buttons).
- Added [phase-cto-crossphase-acceptance.test.ts](file:///D:/MyLife/tests/phase-cto-crossphase-acceptance.test.ts) (`4` comprehensive multi-module regression & adversarial suites).

---

## 6. Observed Test & Build Results (After Final Edit)

| Check | Command | Observed Result | Warnings / Notes |
|---|---|---|---|
| ESLint | `npm.cmd run lint` (`eslint .`) | **PASS** (`0` errors, `0` warnings) | Ignores `dist`, `reports/phase4-pre-refactor-snapshot` per `eslint.config.js` |
| TypeScript & Vite Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** (`90 modules`, `378ms`, `dist/sw.js` `3.33 kB`) | Chunk warning: `index-C4Sv2X8x.js` `646.68 kB > 500 kB` |
| Production Bundle Isolation | `Select-String` on `dist/assets/*.js` | **PASS** (`0` matches for test fixtures/keys/simulators) | Verified after final build |
| Full Root Test Suite | `npm.cmd test` (`vitest run`) | **23/23 files PASSED, 128/128 tests PASSED (`0` failed, `0` skipped)** | `37.65s`; includes Phase 4–7, Finance Direct-Income (`9` tests + `runFinanceSelfTest` `21/21`), AI-4.1→4.8, AI-5 simulator, PWA SW, & CTO Cross-Phase (`4` tests) |
| AI Gateway Checks | `Set-Location D:\MyLife\ai-gateway; npm.cmd run typecheck; npm.cmd test` | **PASS** (`tsc --noEmit` exit `0`; **`7/7` files, `34/34` tests PASSED**, `0` skipped) | Uses Miniflare local D1 emulator & mock AI transport (`76.08s`); no changes made inside `ai-gateway` during CTO mission |
| Live Browser Interactive Check | `DevToolsActivePort` / `playwright` check | **`BLOCKED`** (`Test-Path` returned `False` for both) | Earlier Phase 4–6.5 UI checked prior to AI-4/Finance changes; Phase 7.1 prod check hit Netlify Team Protection `401` |

### Manual Browser Verification Steps (Required Before Any Production Deploy)
1. Run `npm.cmd run dev:phase4` (isolated synthetic Vault, zero real data impact) or `npm.cmd run preview` in `D:\MyLife`, and open in Desktop Chrome (390×844 mobile emulation) and/or local HTTPS Safari.
2. **Finance Direct Income & Loading Guard:** Open **Cài đặt → Dữ liệu & Modules → Tài chính**; verify no flash of `"Bắt đầu Ví sinh hoạt"` on initialized Vault; record direct income to **Ví sinh hoạt** (default) vs **Ví tiết kiệm**, confirm **Ví tiết kiệm** increases while tuần `Thu sinh hoạt` stays unchanged, try spending beyond **Ví sinh hoạt**, edit Savings income to Living / Expense, and reload page to verify persisted balances and Home wallet cards.
3. **Quest Approval & RPG UI:** Open **Cài đặt → Dữ liệu & Modules → Đề xuất Quest**; expand *Phân tích tiến độ & Gợi ý Quest*, click **Tạo 1 đề xuất phù hợp** (double-click to verify in-flight disable), Accept -> Start -> Complete, and reload to verify persisted Level/XP.
4. Confirm offline PWA reload once Service Worker activates.

---

## 7. Final Project Readiness Matrix

| Area | Implementation | Automated Tests | Browser Verified | Data Safety | Status |
|---|---|---|---|---|---|
| Core Personal OS | Real local React 19 UI + services | PASS (`phase4`, `6.5`–`6.13`, `5.2`–`5.3`) | Prior Phase 4–6.5 verified; latest `BLOCKED` | Vault AES-GCM + CAS + Gen Guard | `PASS WITH CONDITIONS` |
| Vault | Real WebCrypto AES-GCM/PBKDF2 + IndexedDB `EncryptedRepository` | PASS (`phase6.9`, `6.11`, `6.13`, `cto`) | Prior verified; latest `BLOCKED` | Atomic tx + passphrase Gen Guard | `PASS WITH CONDITIONS` |
| Backup/Restore | Real encrypted export/restore (`backupFormatVersion = 1`) | PASS (`ai4.3`, `4.4A`, `4.8`, `finance`, `cto`) | Earlier self-tests verified; latest `BLOCKED` | AAD manifest + atomic gen bump + strict validators | `PASS WITH CONDITIONS` |
| Finance | Real v2 two-wallet weekly ledger + v1 legacy isolation | PASS (`phase4`, `finance` self-test `21/21`, `cto`) | Phase 6.1 verified; latest `BLOCKED` | Atomic revision CAS + weekly rollover reconcile | `PASS WITH CONDITIONS` |
| Direct Savings Income | Real local `destinationWallet` (`'living'` / `'savings'`) + UI selector | PASS (`phase-finance-direct-income` `9/9`, `cto`) | **`BLOCKED`** | Backward-compatible optional field; `incomeTotal` isolated | `PASS WITH CONDITIONS` |
| Quest Domain | Real pure TypeScript domain (`src/domain/quest/`) | PASS (`ai4.1`, `4.8`, `ai5`) | N/A (domain) | Deterministic SHA-256 IDs + forbidden content guard | `PASS` |
| Quest Approval | Real Vault service (`questProposalService`, `questApprovalService`) + UI | PASS (`ai4.2`, `4.3`, `cto`) | **`BLOCKED`** (UI click-test unrun cleanly) | Multi-record CAS batch (`Proposal+Quest+Task`), no AI auto-accept | `PASS WITH CONDITIONS` |
| XP/RPG | Real `xp_ledger` + `rpg_profile_v1` + CAS rebuild (`questExecutionService`) | PASS (`ai4.4a`, `4.8`, `cto`) | **`BLOCKED`** (`QuestApprovalSection` UI) | Immutable criteria hash + `MAX_QUEST_XP_V1` + `DAILY_XP_CAP_V1` | `PASS WITH CONDITIONS` |
| Adaptive Difficulty | Real pure evaluator + read-only service (`AI-4.4B`) | PASS (`ai4.4b` `16/16`) | N/A | Read-only; excludes `finance`/`journal` | `PASS` |
| Progress Intelligence | Real pure evaluator + read-only service (`AI-4.4C`) | PASS (`ai4.4c` `11/11`) | N/A | Deterministic order + verified ledger only | `PASS` |
| Recommendation Engine | Real pure candidate scoring engine (`AI-4.4D`) | PASS (`ai4.4d` `3/3`) | N/A | Read-only + filters stale/irrelevant | `PASS` |
| Quest Planner | Real 3-state Calendar (`available`/`unavailable`/`unknown`) planner (`AI-4.5`–`4.8`) | PASS (`ai4.5`, `4.6`, `4.7`, `4.8`, `cto`) | **`BLOCKED`** (UI trigger button) | Stages `pending_approval` only; caps `3`/day & `3` pending | `PASS WITH CONDITIONS` |
| Achievement/Reward | Domain award & restore preservation implemented; runtime redeem & AI-5 UI pending | PASS (`ai4.4a`, `4.8` unlock/preservation) | **`BLOCKED`** | Preserves `redeemed` across restore; `ach_week_rhythm_5` single-window caveat | `PASS WITH CONDITIONS` |
| AI Gateway | Local Hono/Worker code (`ai-gateway/`) using Miniflare local D1 | PASS (`7/7` files, `34/34` synthetic tests) | N/A | Synthetic-only (`MockAiProvider`); no remote Cloudflare deploy | `PASS WITH CONDITIONS` |
| Cloud Workspace | Local D1 migration `0003` + client `aiSync/` (`AI_CLOUD_WORKSPACE_ENABLED = false`) | PASS (`cloud-workspace`, `ai2.1-client-sync`) | **`BLOCKED`** (flag OFF in UI) | Hard Finance/Journal block + tombstone CAS; offline/disabled | `PASS WITH CONDITIONS` |
| Background Agent | Local D1 migration `0004` + `jobQueueStore`/`orchestrator`/`scheduler` | PASS (`ai3-migration`, `ai3-orchestrator`) | N/A | Miniflare local D1 only; no deployed Cron trigger | `PASS WITH CONDITIONS` |
| Gemini integration | Provider class `GeminiFreeSyntheticProvider` + mock `fetch` tests only; no live API/key/UI | Mock `fetch` PASS (`cost-and-agent`) | N/A | Zero real calls, zero billing, disabled in app | **`NOT IMPLEMENTED`** |

---

## 8. Known Blockers

1. **Automated Browser Verification (`BLOCKED`):** Headless/automated Playwright and Chrome DevTools socket are unavailable in this workspace, blocking E2E DOM verification of Finance Direct Income, Quest UI actions, and loading/session UX guards.
2. **Netlify Team Protection (`HTTP 401`):** External unauthenticated verification against `lucent-chebakia-a74962.netlify.app` returns `401` without a team session cookie.
3. **Cloud Infrastructure & External AI Absent (`0 VND` constraint):** Cloudflare Workers/D1/Cron and Gemini API keys/billing are intentionally not provisioned.

---

## 9. Data Safety Assessment

- **Vault Integrity:** Cryptographic key derivation (PBKDF2), AES-GCM per-record encryption, AAD metadata binding, atomic multi-store `readwrite` transactions for Generation Guard + CAS (`EncryptedRepository`), and encrypted Backup/Restore (`generation + 1`) are verified intact across all phases.
- **Cross-Module Isolation:** `finance` and `journal` never sync into AI Cloud projections and cannot enter Quest/RPG modules (`validateRecordPayloadByModule` and service-level checks tested adversarially). `Direct Savings Income` never contaminates `FinanceWeekRecord` living allowances or `expense` affordability checks.
- **Residual Risk (Low / Bounded):** `inspectRpgConsistency()` labeling corrupt non-empty profile envelopes as `PROFILE_MISSING`, `stageQuestProposal()` cross-tab `2->3` quota window, and `ach_week_rhythm_5` single-window limitation are bounded and safe against silent corruption or double XP awards.

---

## 10. Production Deployment Recommendation

**RECOMMENDATION: `HOLD PRODUCTION DEPLOY` until manual local browser verification passes.**

- Keep production Netlify site `lucent-chebakia-a74962` (`Phase 7.1`) unchanged right now.
- Run the 4-step manual UI verification checklist in Section 6 against the current local build (`dist/` / `vite preview`) on Chrome & iPhone Safari without clearing Safari site data.
- Deploy local changes (Phase AI-4 + Finance Direct-Income + CTO loading/session UI fixes) **only after** human sign-off on manual UI behavior and an explicit user deployment authorization.

---

## 11. Next Implementation Sequence

Follow [MYLIFE-POST-OVERNIGHT-ROADMAP.md](file:///D:/MyLife/docs/MYLIFE-POST-OVERNIGHT-ROADMAP.md):
1. Manual Browser/iPhone QA on current local build + optional clean P0/P1 hardening (`inspectRpgConsistency` corrupt envelope distinction, `ach_week_rhythm_5` multi-window scan).
2. `AI-5.1` → `AI-5.4` Personal RPG Core (`redeemRewardUnlockRecord` CAS, Skill Tree DAG derived view, Settings > RPG UI).
3. Bundle code-splitting & UX polish (`P2`), followed by explicitly approved Cloud/Gemini integrations (`P3`).

---

## 12. Explicit Confirmation of What Remains Unimplemented

- **Not Implemented on Client/Production:** Live `AI-5` runtime (`redeemRewardUnlockRecord()`, Skill Tree DAG UI, Personal RPG UI view), Vault schema/UI for `schedule` / `habit_logs` / `tft_profile` / `tft_snapshots` / `tft_matches`, `ach_week_rhythm_5` full-history rolling 7-day scan.
- **Not Implemented / Not Provisioned Externally:** Live Cloudflare Worker, remote D1 database, Cron Trigger execution, user-enabled `AI_CLOUD_WORKSPACE_ENABLED` sync UI, live Google Calendar -> Quest Planner availability bridge in production UI, real Gemini API calls / keys / billing, automated Playwright/Chrome DevTools E2E suite.

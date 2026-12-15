# AI-6.14 — INDEPENDENT CTO & SECURITY ACCEPTANCE AUDIT REPORT

**Project:** `D:\MyLife` (Personal OS + RPG + AI Agent + Local AI Gateway)  
**Audit Date:** 2026-12-15  
**Auditor Role:** Independent CTO & Security Auditor  
**Audit Mode:** **READ-ONLY** (Zero source/config edits to `D:\MyLife/src`, `D:\MyLife/ai-gateway/src`, `tests/`, or `ai-gateway/tests/`; `.git` absent so no branch exists per Rule 8)  
**Actual Out-of-Pocket AI Spending:** **`0 VND`** (Target `0 VND`, Hard Cap `50,000 VND/month`)  
**Live Network Calls Sent to Gemini / Paid APIs:** **`0`** (Adversarial fetch probe used `vi.stubGlobal('fetch', ...)` in local test harness only)  
**Production Netlify (`lucent-chebakia-a74962`) & Remote Cloud Resources:** **UNTOUCHED**

---

## 1. Executive Summary & CTO Verdict

| Scope | Verdict | Rationale |
| :--- | :---: | :--- |
| **Local Offline / Mock Sandbox (`AI_PROVIDER_MODE=mock`, client deterministic/mock)** | **`PASS CÓ ĐIỀU KIỆN`** | Core local Vault encryption, Backup/Restore, Finance `Living`/`Savings` wallets, `AI_CLOUD_WORKSPACE_ENABLED = false`, `AI_GEMINI_LIVE_ENABLED = false`, 2-tab UX (`Trang chủ`, `Cài đặt`), pre-decryption Finance/Journal isolation, and build/test/CDP health all pass independently at `0 VND`. |
| **Readiness to Review / Activate Live Gemini (`gemini_free_synthetic` or Live Mode)** | **`FAIL`** | **Blocked by 2 HIGH findings (`HIGH-1`, `HIGH-2`)**: (1) `gemini_free_synthetic` can invoke real `globalThis.fetch('https://generativelanguage.googleapis.com/...')` even when `GEMINI_LIVE_ENABLED="false"` and `pricingVerified: false`, directly contradicting AI-6.13's guarantee; (2) D1 `budget_policies` tampering, `MAX_JOBS_PER_MONTH` env up to `1,000`, `/v1/workspace/delete` counter bypass, and client `NaN` cap tampering can relax budget/request ceilings. |

---

## 2. Independent Verification Results (Re-Run Directly in AI-6.14)

Every command below was executed directly after inspecting source files; no previous report numbers were trusted without direct re-verification.

| Check | Exact Command / Tool | Observed Result |
| :--- | :--- | :--- |
| **Git Repository & Env Secret Presence** | Presence check (`Test-Path` / var-name scan only) | `GIT_EXISTS=False`; root `.env.local` has only `VITE_GOOGLE_CLIENT_ID=(SET)` (no Gemini/AI keys); `ai-gateway/` has `.dev.vars.example` only (no `.dev.vars`) |
| **Root ESLint** | `cd D:\MyLife; npm.cmd run lint` | **PASS** — `0` errors |
| **Root TypeScript & Vite Build** | `npx.cmd tsc -b; npm.cmd run build` | **PASS** — `107` modules transformed (`678ms`); `dist/index.html 1.29 kB`, `dist/sw.js 4.14 kB`, `dist/assets/index-ffganNRV.js 388.83 kB` (`112.77 kB` gzip) |
| **Prod Bundle & SW Isolation Scan** | `Select-String dist\assets\*.js, dist\sw.js -CaseSensitive` | **PASS** — `1` match `GEMINI_API_KEY` at `index-ffganNRV.js:16` verified as error code string `'GEMINI_API_KEY_MISSING'` in [geminiAdapter.ts](file:///D:/MyLife/src/services/ai/geminiAdapter.ts#L583); `0` API keys (`AIza...`), `0` OAuth tokens (`ya29...`), `0` `generativelanguage.googleapis.com`, `0` test providers (`Phase4TestVaultProvider`, `InMemoryVaultRepository`), `0` Gateway D1 code |
| **Root Vitest (Full Suite)** | `cd D:\MyLife; npm.cmd test` | **PASS** — **34 passed (34)** files, **178 passed (178)** tests (`59.59s`) |
| **Gateway TypeScript** | `cd D:\MyLife\ai-gateway; npm.cmd run typecheck` | **PASS** — `0` errors |
| **Gateway Vitest (Full Suite)** | `cd D:\MyLife\ai-gateway; npm.cmd test` | **PASS** — **9 passed (9)** files, **43 passed (43)** tests (`128.27s`) |
| **Chrome CDP E2E & Offline SW** | `vite preview --host 127.0.0.1 --port 4199 --strictPort` + `run_ai613_cdp.mjs` (`Chrome/158.0.8127.108`) | **PASS (4/4)** — `home_2tabs_and_budget` (`["Trang chủ","Cài đặt"]`), `ai613_status_banner`, `emergency_stop_and_quest_flow`, `offline_sw_reload` (`offlineSwActive: true`); 4 mobile viewports (`375x667`, `390x844`, `393x852`, `430x932`) `scrollWidth === innerWidth`; `consoleErrors: []`, `failedRequests: []`; preview daemon stopped cleanly |
| **Adversarial Bypass Probes (Gateway + Client)** | Isolated scratch suites staged temporarily in `tests/` (`ai6.14-cto-adversarial.test.ts`, `phase-ai6.14-cto-adversarial-client.test.ts`), then removed from `tests/` (`root=34`, `gateway=9`) | **5/5 probes confirmed findings** — Gateway `3/3` (`10.97s`), Client `2/2` (`2.48s`) |

---

## 3. Prioritized Security & Architecture Findings

### [HIGH-1] `gemini_free_synthetic` Allows Outbound `globalThis.fetch` to Gemini While `GEMINI_LIVE_ENABLED="false"` and `pricingVerified=false`
- **Locations:**
  - [aiProvider.ts](file:///D:/MyLife/ai-gateway/src/providers/aiProvider.ts#L44-L168) (`classifySandboxProviderConfiguration`) and [aiProvider.ts](file:///D:/MyLife/ai-gateway/src/providers/aiProvider.ts#L211-L222) (`resolveAiProvider`)
  - [geminiProvider.ts](file:///D:/MyLife/ai-gateway/src/providers/geminiProvider.ts#L83-L135) (`GeminiFreeSyntheticProvider`)
  - [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L289-L314) (`computeWorstCaseGatewayReservationVnd` & `serverVerifiedFreeTier`)
- **Repro (Verified via `[PROBE-1]`):**
  1. Set `AI_DATA_MODE='synthetic_only'`, `AI_PROVIDER_MODE='gemini_free_synthetic'`, `GEMINI_LIVE_ENABLED='false'`, `GEMINI_MODEL_ID='gemini-2.5-flash-lite'` (which has `pricingVerified: false`), and a non-placeholder `GEMINI_API_KEY` (`>= 12` chars).
  2. Call `POST /v1/jobs`.
  3. **Observed:** `classifySandboxProviderConfiguration` returns `valid: true, liveEnabled: false, diagnosticCode: 'SANDBOX_READY'`; `costEnforcement.ts` marks `serverVerifiedFreeTier = true` (even when `GEMINI_BILLING_VERIFIED` is unset, and without passing `requireVerifiedPricing: true`); `GeminiFreeSyntheticProvider` defaults `this.fetcher = params.fetcher ?? fetch` and calls `globalThis.fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent')` (`fetchCalls.length === 1`), returning `201 completed`.
- **Impact:** Directly contradicts AI-6.13's statement that `GEMINI_LIVE_ENABLED="false"` hard-disables all real Gemini requests and that `gemini_free_synthetic` uses "Local mock fetch only". If an API key linked to a billed Google Cloud project is ever placed into `.dev.vars` while `GEMINI_LIVE_ENABLED="false"` and `AI_PROVIDER_MODE="gemini_free_synthetic"`, real outbound requests (and potential paid usage if the key has billing attached) are NOT blocked.
- **Recommended Minimal Fix:**
  1. Treat `GEMINI_LIVE_ENABLED !== 'true'` as unconditionally blocking `globalThis.fetch` inside `GeminiFreeSyntheticProvider` unless a local test `fetcher` is explicitly injected (fail closed with `GEMINI_LIVE_DISABLED_IN_SANDBOX`), AND reject `AI_PROVIDER_MODE='gemini_free_synthetic'` in `classifySandboxProviderConfiguration` while `GEMINI_LIVE_ENABLED !== 'true'` unless strictly operating with an explicit mock/offline fetcher.
  2. Require `GEMINI_BILLING_VERIFIED === 'true'` (opt-in explicit, never `!== 'false'`) AND pass `requireVerifiedPricing: true` in `computeWorstCaseGatewayReservationVnd` before any non-mock network call is ever enabled.

### [HIGH-2] Cost Governor Ceilings Bypassable via D1 `budget_policies` Tampering, `MAX_JOBS_PER_MONTH` Override, `/v1/workspace/delete`, and Client `NaN`
- **Locations:**
  - [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L8-L39) (`resolveConservativeRequestLimits`)
  - [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L85-L98), [L273-L396](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L273-L396), [L464-L498](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L464-L498)
  - [workspaceStore.ts](file:///D:/MyLife/ai-gateway/src/workspace/workspaceStore.ts#L864-L917)
  - [aiControlStore.ts](file:///D:/MyLife/src/services/ai/aiControlStore.ts#L139-L146) & [localCostGovernor.ts](file:///D:/MyLife/src/services/ai/localCostGovernor.ts#L357-L368)
- **Repro (Verified via `[PROBE-2]` & `[CLIENT-PROBE-1]`):**
  1. **Env cap slack:** `resolveConservativeRequestLimits` permits `MAX_COST_PER_REQUEST_VND` up to `1,600` (above documented `500 VND`) and `MAX_JOBS_PER_MONTH` up to `1,000` (above documented `300/month`).
  2. **D1 row unclamped:** Updating D1 `budget_policies` to `monthly_hard_cap_vnd = 999999, internal_stop_vnd = 999999, max_jobs_per_day = 999` causes `reserveBudgetAtomic` to honor `999999` instead of clamping to `50,000 / 45,000 / 1,600 / 25`, allowing a `200 VND` reservation on top of `49,900 VND` in `usage_ledger`. (Note: `providerIsPaid` stays hard-blocked at line 253 regardless of `paid_api_locked = 0`.)
  3. **Workspace Delete resets job count limits:** `deleteCloudWorkspacePreservingMonthlyBudget` stores `retained_calls` in `budget_month_counters` and deletes `usage_ledger`. While `getUsageSummaryForUser` adds `retained_calls`, `reserveBudgetAtomic` counts ONLY `FROM usage_ledger`, allowing a 3rd monthly job under `MAX_JOBS_PER_MONTH='2'` immediately after `/v1/workspace/delete`. Daily count (`25/day`) also has no retention table across delete.
  4. **Client `NaN` cap disablement:** Putting `budgetPolicy.monthlyHardCapVnd: "not-a-number"` into `localStorage.mylife_ai_control_v1` produces `Math.min(50_000, Number("not-a-number")) === NaN`. In JS, `projectedMonthly >= NaN` evaluates to `false`, allowing `LocalCostGovernor.reserve` to succeed even with `60,000 VND` in `usageLedger`. Meanwhile `maxCostPerRequestVnd`, `maxJobsPerDay`, and `maxJobsPerMonth` are not clamped in `loadPersistedAiControlState` (`999999` accepted).
- **Recommended Minimal Fix:**
  1. Clamp `policy.*` fields inside `reserveBudgetAtomic` with `Math.min(...)` against hard immutable constants (`50_000`, `45_000`, `1_600`, `25`, `300`, `500`, `4_000`) and cap `resolveConservativeRequestLimits` at `500 VND/req` and `300 jobs/month`.
  2. Include `COALESCE((SELECT retained_calls FROM budget_month_counters ...), 0)` in `reserveBudgetAtomic`'s monthly job count check (and track/retain daily call count on delete).
  3. On client `aiControlStore.ts`, guard `Number.isFinite(...)` on all numeric `budgetPolicy` fields (fail closed to defaults/clamped limits if `NaN` or corrupted).

### [MEDIUM-1] `simulateFault` Bypasses `gemini_live_prepared` Execution Block in Local Test Mode
- **Location:** [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L226-L255)
- **Repro (Verified via `[PROBE-3]`):** When `ENVIRONMENT='local_synthetic_test'`, `ALLOW_TEST_FAULTS='true'`, and `AI_PROVIDER_MODE='gemini_live_prepared'`, calling `createOrRetrySyntheticJob` with `simulateFault: 'provider_failure'` passes `cfgInspection.normalizedMode !== 'invalid' && !== 'gemini_live_enabled'` at lines 228–235 and executes `MockAiProvider` (`MOCK_PROVIDER_UNAVAILABLE`) instead of rejecting with `GEMINI_LIVE_PREPARED_NOT_EXECUTABLE`.
- **Fix:** Check `if (!cfgInspection.valid)` (not just `normalizedMode === 'invalid'`) before allowing `simulateFault` fallback to `MockAiProvider`.

### [MEDIUM-2] Pre-Decryption Granular Scope Over-Decryption for `quests` Store in `loadPermittedQuestVaultContext`
- **Location:** [adaptiveDifficultyService.ts](file:///D:/MyLife/src/features/quest/adaptiveDifficultyService.ts#L119-L177)
- **Observation (Verified via `[CLIENT-PROBE-2]`):** While `finance`, `journal`, `tasks`, `study_notes`, `habits`, `rpg_profile`, and `xp_ledger` are strictly skipped BEFORE `listDecryptedRecords` when their scopes are disabled, `canReadQuestsModule = scopeSet.size > 0` decrypts the entire `quests` store whenever ANY scope (e.g. `goals` alone) is enabled, filtering out `tft`/`study` categories afterward in JS. Additionally, line 156 lets `progress` read `study` quests even when `study_notes` is `false`.
- **Impact:** Low data-sensitivity exposure (`quests` only, never Finance/Journal), but violates strict pre-decryption least-privilege if metadata/indexes ever separate modules or if user disabled `study_notes`/`tft`.
- **Fix:** Document store-level boundary or filter record metadata tags before decrypting non-permitted quest categories.

### [MEDIUM-3] Gateway `25/day` and `300/month` Counts Exclude Retries (`attempt_no > 0`) and Check After Atomic Reservation
- **Location:** [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L464-L498)
- **Observation:** `reserveBudgetAtomic` enforces `25/day` and `300/month` via `SELECT COUNT(*) FROM usage_ledger WHERE ... AND attempt_no = 0` AFTER `INSERT INTO budget_reservations`. While `max_concurrency = 1` serializes single-user requests in practice, retries (`attempt_no > 0`) do not consume daily/monthly call caps, and if D1 `max_concurrency` were >1, concurrent calls could race past daily/monthly count limits.
- **Fix:** Move daily/monthly job count checks (`usage_ledger` + active `budget_reservations` + `retained_calls`, counting all settled attempts if intent is hard ceiling on external API calls) into the single `INSERT ... SELECT ... WHERE` SQL statement.

### [LOW-1] Missing `diagnosticCode` & `executionAttribution` on Two Error Return Paths in `jobRunner.ts`
- **Location:** [jobRunner.ts](file:///D:/MyLife/ai-gateway/src/agent/jobRunner.ts#L543-L561), [L640-L658](file:///D:/MyLife/ai-gateway/src/agent/jobRunner.ts#L640-L658)
- **Observation:** Provider exception and `!aiResult.ok` deferred returns omit `diagnosticCode` and `executionAttribution` that other `jobRunner.ts` return paths include.

### [LOW-2] Legacy Cloud Sync Override Flags Remain in `syncValidator.ts`
- **Location:** [syncValidator.ts](file:///D:/MyLife/src/services/aiSync/syncValidator.ts#L1-L100)
- **Observation:** `AI_CLOUD_WORKSPACE_ENABLED` is `false as const`, keeping cloud sync disabled, yet `syncValidator.ts` retains `allowAutoCreateL2Quests?: boolean` and `allowWhenFeatureFlagOff?: boolean`. Remove before cloud sync is ever revisited.

---

## 4. Audit Checklist Across All 10 Mandatory Security Areas

| # | Mandatory Audit Area | Result | Evidence Summary |
| :-: | :--- | :---: | :--- |
| 1 | **Cost Governor + Server Pricing (`500 VND/req`, `25/day`, `300/month`, `50k/month`, `45k` stop, worst-case, fail-closed)** | **PARTIAL / HIGH GAP** | Server `computeGatewayModelCostVnd`, worst-case reserve (`input + max_output_tokens`), atomic D1 reservation, idempotent `usage_ledger`, `500 VND/req`, `25/day`, `300/month` work in default clean state, and missing/invalid FX or unknown pricing/version/currency fails closed. **However**, see `HIGH-2` (D1 `budget_policies` unclamped, `MAX_JOBS_PER_MONTH` allows `1000`, `/v1/workspace/delete` resets job count, client `NaN` disables cap) & `HIGH-1` (`requireVerifiedPricing` not passed on `gemini_free_synthetic`). |
| 2 | **Emergency Stop Bypass Checks (Provider, Orchestrator, Queue, Retry, Scheduler, SW)** | **PASS (with `HIGH-2` caveat)** | `EMERGENCY_STOP='true'` or invalid strings, D1 `agent_state.mode='emergency_stop'`, corrupted `localStorage` `emergencyStop`, mid-flight D1 & client `commitGuard`, cron `scheduler.ts` (`claimedJobs: 0`), and `jobRunner` retry path all block execution fail-closed. `vite.config.ts` SW caches static GET shell assets only (no POST/API caching). Note: `/v1/workspace/delete` deletes D1 `agent_state` row unless env `EMERGENCY_STOP` is set. |
| 3 | **Permission Guard L1/L2/L3 & Pre-Decryption Scope Filtering** | **PASS (with `MEDIUM-2` caveat)** | AI cannot self-accept Quests or award XP (`stageQuestProposal` -> `pending_approval`, deterministic XP Engine unchanged). `aiHubService` and `loadPermittedQuestVaultContext` skip `finance`, `journal`, `tasks`, `habits`, `study_notes`, `rpg_profile`, `xp_ledger` pre-decryption when disabled; prototype-polluted/forged `finance` scopes fail closed (`PROTECTED_MODULE_FORBIDDEN`). See `MEDIUM-2` for `quests` store granularity. |
| 4 | **Synthetic-Data + Finance/Journal Isolation** | **PASS** | `sandboxIsolation.ts` & `validateSyntheticOnlySandboxRequest` reject `synthetic: false`, `vaultKey`, `backupPassword`, `livingWallet`, `savingsWallet`, `journalEntries`, OAuth tokens, and un-opted `studyNoteContent`; Gateway returns `403 PROTECTED_MODULE_FORBIDDEN` on `/v1/finance*` & `/v1/journal*`; D1 `CHECK` blocks `finance`/`journal` in `data_permission_grants`; `0` Finance/Journal imports in `src/services/ai*`. |
| 5 | **Secret Leakage Search** | **PASS (Git history `NOT TESTABLE`)** | Zero secrets in `.env.local` (only `VITE_GOOGLE_CLIENT_ID`), `ai-gateway/` (no `.dev.vars`), source, `dist/assets/*.js`, `dist/sw.js`, and test fixtures. `savePersistedAiControlState` strips `geminiApiKey`/`apiKey`; `sanitizeTextForLog` & `redactSensitiveText` scrub `AIza...`, `ya29...`, `Bearer`, `x-goog-api-key`. **Git history not scannable (`GIT_EXISTS=False`).** |
| 6 | **Call-Path Enumeration to Gemini** | **FAIL (`HIGH-1`)** | Only 2 call sites exist: [geminiAdapter.ts#L604](file:///D:/MyLife/src/services/ai/geminiAdapter.ts#L604) (client — hard-locked `isLiveNetworkEnabled() === false`, rejects `GEMINI_NETWORK_DISABLED` without mock transport) and [geminiProvider.ts#L119](file:///D:/MyLife/ai-gateway/src/providers/geminiProvider.ts#L119) (Gateway — gated by Cost Governor + Permission Guard, **BUT `HIGH-1` proves `gemini_free_synthetic` reaches `globalThis.fetch` while `GEMINI_LIVE_ENABLED='false'` & `pricingVerified=false`**). |
| 7 | **Silent Fallback Check** | **PASS** | Gateway `jobRunner.ts` disables fallback by default (`fallbackUsed: false`, `AI_ALLOW_SYNTHETIC_FALLBACK !== 'true'`), and `orchestrator.ts` never falls back to mock even if `AI_ALLOW_SYNTHETIC_FALLBACK='true'`. `GeminiProviderAdapter` throws cleanly on errors without mocking silently. |
| 8 | **Production Bundle Isolation** | **PASS** | `dist/assets/*.js` and `dist/sw.js` contain zero AI Gateway server code, zero D1/SQL, zero `generativelanguage.googleapis.com`, zero test fixtures (`Phase4TestVaultProvider`, `InMemoryVaultRepository`), and zero secrets (`dist/assets/*.js` match for `GEMINI_API_KEY` is `'GEMINI_API_KEY_MISSING'` error code only). |
| 9 | **Background Agent Confirmation** | **PASS** | Client `backgroundExecutionActive` is `false` in `createInitialPersistedAiControlState`, forced `false` in `loadPersistedAiControlState` even if tampered in `localStorage`, and `App.tsx` schedules no background AI timers. Gateway `wrangler.jsonc` declares crons for local Worker testing (`workers_dev: false`, `AI_PROVIDER_MODE: "mock"`, zero Cloudflare deployment). |
| 10 | **Data Integrity (Vault, Backup/Restore, Living/Savings Wallets, 2-Tab UX)** | **PASS** | Crypto/Vault/Backup/IDB schema unmodified (`phase-ai4.3`, `phase-ai4.4a`, `phase-finance-direct-income`, `[CLIENT-PROBE-2]` backup/restore round-trip of Savings direct income all pass); Chrome CDP confirms 2 primary tabs `["Trang chủ","Cài đặt"]`. |

---

## 5. Claim-by-Claim Cross-Check of `AI-6.13-GEMINI-CONTROLLED-SANDBOX-REPORT.md`

| AI-6.13 Report Claim | Verdict | Independent CTO Verification |
| :--- | :---: | :--- |
| Root tests `34/34` files, `178/178` PASS; `eslint` 0 errors; `tsc -b` + `vite build` PASS | **Đúng** | Confirmed by re-run: `eslint=0`, `tsc=0`, `build=0` (`107` modules, `678ms`), `npm test` `34/34` (`178/178`, `59.59s`). |
| Gateway `typecheck` PASS; `9/9` files, `43/43` PASS | **Đúng** | Confirmed by re-run: `typecheck=0`, `npm test` `9/9` (`43/43`, `128.27s`). |
| Chrome CDP `4/4` PASS, 4 viewports `scrollWidth === innerWidth`, `consoleErrors: []`, `offlineSwActive: true` | **Đúng** | Confirmed by re-run on `Chrome/158.0.8127.108` (`127.0.0.1:4199`). |
| `AI613_BUNDLE_ISOLATION=0` (scan `dist/assets/*.js`) | **Đúng (cần làm rõ)** | Secret/server scan clean; note literal identifier `GEMINI_API_KEY` exists in `index-ffganNRV.js:16` solely as `'GEMINI_API_KEY_MISSING'` error code, not a secret. |
| "Real Gemini network request: OFF" / "Live Gemini network requests stay hard-disabled (`LIVE_DISABLED`)" / Section 4 `gemini_free_synthetic` = `Local mock fetch only` | **Sai hoặc Thiếu (`HIGH-1`)** | **Contradicted by `[PROBE-1]`**: `AI_PROVIDER_MODE='gemini_free_synthetic'` with `GEMINI_LIVE_ENABLED='false'` and a `>=12`-char API key constructs `GeminiFreeSyntheticProvider` with `globalThis.fetch` and executes real outbound fetch to `generativelanguage.googleapis.com` (`pricingVerified: false`). |
| "10-layer Cost Governor controls enforced (50k/45k/500 VND/25 day/300 month)" | **Sai hoặc Thiếu (`HIGH-2`, `MEDIUM-3`)** | Works on default clean state, **but** D1 `budget_policies` overrides aren't clamped, `MAX_JOBS_PER_MONTH` accepts up to `1000`, `/v1/workspace/delete` drops `retained_calls` enforcement, retries aren't counted against 25/300, and client `NaN` bypasses monthly cap check. |
| "`gemini_live_prepared` cannot execute (`GEMINI_LIVE_PREPARED_NOT_EXECUTABLE`)" | **Sai hoặc Thiếu (`MEDIUM-1`)** | Blocks `resolveAiProvider`, **but** bypassed when `simulateFault` is supplied under `ALLOW_TEST_FAULTS='true'`. |
| "AI cannot self-accept Quests or award XP; Finance & Journal isolated" | **Đúng** | Verified across `questProposalService`, `aiHubService`, `orchestrator`, D1 schema, and `[CLIENT-PROBE-2]`. |
| "Background Agent inactive; 2-tab UX preserved" | **Đúng** | Verified in `aiControlStore.ts`, `App.tsx`, and Chrome CDP. |
| "Ready for future live review" | **Sai / Chưa đạt** | Not safe for live review/activation until `HIGH-1` & `HIGH-2` are remediated and independently re-tested. |
| "0 VND actual spend, real Gemini API & physical iPhone Safari NOT TESTABLE" | **Đúng** | Confirmed `0 VND` spend and zero external calls; live API & physical iPhone hardware remain `NOT TESTABLE`. |

---

## 6. Explicitly `NOT TESTABLE` Items

1. **Real Google Gemini API Connectivity, Rate Limits (`429`), Quota, & Real Google Cloud Billing Behavior:** Forbidden (`0 VND` / no live Gemini requests / no billing activation).
2. **Physical iPhone Safari / iOS Home-Screen Standalone PWA Behavior:** Untestable on Windows host (only headless `Chrome/158.0.8127.108` mobile viewport emulation and local SW offline reload were verified).
3. **Git Commit History Secret Scan:** `D:\MyLife` does not contain a `.git` directory (`GIT_EXISTS=False`).

---

## 7. Next Steps Recommendation (Gate Before Any Gemini Live Review)

1. **Do NOT authorize Gemini Live or populate any real `GEMINI_API_KEY`** yet.
2. **Obtain explicit user approval to fix `HIGH-1`, `HIGH-2`, and `MEDIUM-1`..`MEDIUM-3`** (and decide whether to initialize `.git` first or take an isolated snapshot backup before editing, since Rule 8 expects a separate branch for code modifications):
   - Patch `aiProvider.ts`, `geminiProvider.ts`, and `costEnforcement.ts` so `GEMINI_LIVE_ENABLED !== 'true'` blocks real `globalThis.fetch` unconditionally (even in `gemini_free_synthetic`), requires explicit `GEMINI_BILLING_VERIFIED === 'true'`, and enforces `requireVerifiedPricing: true` for any live/billable route.
   - Harden `costGovernor.ts` (`reserveBudgetAtomic`, `resolveConservativeRequestLimits`, `retained_calls`, in-SQL daily/monthly count including retries) and `aiControlStore.ts` (`Number.isFinite` validation & clamping on all numeric policy fields).
   - Close `simulateFault` bypass on `gemini_live_prepared` in `costEnforcement.ts`.
3. **Promote permanent adversarial regression tests** from scratch (`ai6.14-cto-adversarial.test.ts` & `phase-ai6.14-cto-adversarial-client.test.ts` updated to assert blocked outcomes) into `ai-gateway/tests/` and `tests/`, then run **AI-6.14.1 Re-Audit** before considering any live sandbox review.

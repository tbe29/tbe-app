# MyLife — Phase AI-3.1 → AI-3.4 Implementation Report
## Local Background Agent Platform (Local Emulator Only)

- **Workspace:** `D:\MyLife`
- **Scope Implemented:** `AI-3.1` → `AI-3.4` (`ai-gateway/` local backend only; `AI-3.5` UI & feature flag remain OFF)
- **Date:** `2026-12-12`
- **Actual Cost Incurred:** **0 VND**
- **Deployment Status:** **NOT DEPLOYED** (0 Cloudflare resources created, 0 Netlify changes, `workers_dev: false`, `AI_CLOUD_WORKSPACE_ENABLED = false`)

---

## 1. Files đã tạo và chỉnh sửa

### Files tạo mới
1. `ai-gateway/migrations/0004_background_agent_platform.sql` — Migration D1 v4 mở rộng `job_queue` và tạo bảng `job_attempts`.
2. `ai-gateway/src/agent/jobQueueStore.ts` — Quản lý hàng đợi nguyên tử (`enqueueJob`, dedup `idempotency_key`/`input_hash`, debounce 10 phút, `claimNextDueJob`, `renewJobLease`, `reclaimExpiredLeases`, `markExpiredJobs`, `completeClaimedJob`, `scheduleRetryForClaimedJob`, `settleClaimedJobTerminalOrDefer`, `cancelJobById`, `requeueDeferredJobs`, `listBackgroundJobsForUser`, `getJobAttemptsForJob`, `purgeExpiredJobHistory`).
3. `ai-gateway/src/agent/deterministicRules.ts` — Bảng routing `JOB_ROUTING_TABLE`, kiểm tra scope/cấm Finance-Journal, model class throttling (`resolveModelRoute`), thực thi xác định 0-token (`security_revoke_cleanup`, `maintenance_retention`, `sync_delta_evaluate`, anti-spam `>= 5` pending quests, `input_hash` trùng).
4. `ai-gateway/src/agent/orchestrator.ts` — Pipeline điều phối 10 bước có kiểm tra lease/cancel/deadline, Forbidden scope guard, Global & per-agent Emergency Stop, permission grants + `allow_send_to_gemini`, Cost Governor (`reserveBudgetAtomic`), `buildAgentScopedAiContext()`, deterministic-first, Mid-Flight Commit Gate (Emergency Stop + Permission Revoke + Lease check), Action Guard (`validateAiPlanOutputWithActionGuard`), ghi `quest_workspace` idempotent và log JSON đã redact.
5. `ai-gateway/src/agent/scheduler.ts` — Bộ điều phối Cron (`runCronDispatchTick`), hỗ trợ 3 cron triggers Free, `enqueueSyncDeltaAfterPush()` (debounce 10 phút), `enqueueSecurityRevokeCleanupJob()` (P0 ngay lập tức, không debounce), và batch limit cứng (`<= 2` deterministic jobs hoặc `<= 1` LLM job / tick).
6. `ai-gateway/tests/ai3-migration-and-queue.test.ts` — Suite kiểm thử Miniflare D1 cho Migration `0001->0004` và Job Queue concurrency/lease recovery/retry backoff/DLQ/cancel/expire.
7. `ai-gateway/tests/ai3-orchestrator-and-scheduler.test.ts` — Suite kiểm thử Miniflare D1 cho Orchestrator, Security/Cost, Cron Scheduler, 10-minute Debounce, Concurrent Cron+HTTP, và Reliability.

### Files chỉnh sửa (`ai-gateway/` only)
1. `ai-gateway/wrangler.jsonc` — Bổ sung `triggers.crons`: `["*/15 * * * *", "0 17 * * *", "0 12 * * 0"]`; giữ nguyên `workers_dev: false`, `AI_DATA_MODE: "synthetic_only"`, `AI_PROVIDER_MODE: "mock"`.
2. `ai-gateway/src/types.ts` — Bổ sung `EmergencyStopTarget`, `BackgroundJobType`, `JobAttemptExecutionMode`, `JobAttemptOutcome`, `BackgroundJobRow`, `JobAttemptRow`, và mở rộng `JobStatus`.
3. `ai-gateway/src/cost/costGovernor.ts` — Mở rộng `assertAgentStateAllowsExecution()` kiểm tra cả Global `agent_key = '*'` lẫn agent cụ thể; cập nhật truy vấn inflight trong `reserveBudgetAtomic()` nhận diện đúng `claimed` (lease còn hạn) và `gathering_context`.
4. `ai-gateway/src/workspace/workspaceStore.ts` —
   - Cập nhật `revokePermissionScopeAndPurgeData()`: hủy ngay các job chờ (`queued`/`retry_wait`/`deferred`/`idle`/`triggered` -> `cancelled`), còn job đang `claimed` được gắn `cancelled_reason = 'scope_revoked'` giữ nguyên `status = 'claimed'` để Mid-Flight Commit Gate của Worker tự hủy commit và ghi `job_attempts`.
   - Cập nhật `deleteCloudWorkspacePreservingMonthlyBudget()`: xóa `job_attempts` trước `job_queue` để bảo toàn khóa ngoại FK và xóa sạch dữ liệu user.
   - Bổ sung tham số tùy chọn `sourceJobId` cho `createCloudQuestProposal()`.
5. `ai-gateway/src/index.ts` — Bổ sung `scheduled(controller, env, ctx)` handler; nối debounce 10 phút vào `POST /v1/sync/push`; nối P0 `security_revoke_cleanup` (không debounce) vào `POST /v1/permissions/revoke`; hỗ trợ `agentKey: '*'` + chặn ngay job chờ trong `POST /v1/agent/emergency-stop`; bổ sung `GET /v1/jobs`, `POST /v1/jobs/enqueue`, `POST /v1/jobs/:jobId/cancel`, và trả kèm `attempts` trong `GET /v1/jobs/:jobId`.
6. `ai-gateway/tests/d1TestHarness.ts` — Thêm `'job_attempts'` trước `'job_queue'` trong `resetTables()`.

> **Xác nhận không chỉnh sửa root app:** Không có bất kỳ chỉnh sửa nào trong `D:\MyLife\src\`, IndexedDB Vault, AES-GCM/PBKDF2, Backup/Restore, Finance, Google Calendar OAuth, hoặc cấu hình Netlify. `AI_CLOUD_WORKSPACE_ENABLED` trong `src/services/aiSync/featureFlag.ts` vẫn là `false`.

---

## 2. Migration 0004 & Tương thích ngược

- File: `ai-gateway/migrations/0004_background_agent_platform.sql`
- **Cơ chế an toàn trên SQLite/D1:** Do SQLite không hỗ trợ sửa `CHECK` constraint bằng `ALTER TABLE`, migration tạo `job_queue_v4`, sao chép **toàn bộ dữ liệu cũ** sang, xóa `job_queue` cũ, đổi tên `job_queue_v4 -> job_queue`, khôi phục index cũ + tạo 4 index mới (`idx_job_queue_dispatch`, `idx_job_queue_lease`, `idx_job_queue_dedup_hash`, `idx_job_queue_debounce`), rồi tạo bảng `job_attempts` có khóa ngoại `FOREIGN KEY (job_id) REFERENCES job_queue (job_id)`.
- **Bảo toàn & map dữ liệu cũ:**
  - Mọi dòng job từ `0001–0003` (`enc_input`, `enc_output`, `retry_count`, `created_at`, `completed_at`, ...) được giữ nguyên 100%, không xóa lịch sử.
  - Mapping khi nâng cấp từ `0001–0003 -> 0004`: `'triggered' -> 'queued'`, `'failed_dlq' -> 'failed'`. Các giá trị cũ `'idle'`, `'triggered'`, `'gathering'`, `'failed_dlq'` vẫn được cho phép trong `CHECK` constraint để route đồng bộ cũ `POST /v1/jobs` (`jobRunner.ts`) và toàn bộ 27 bài test AI-1/1.1/2.1 tiếp tục tương thích 100%.
- **Các cột mới trên `job_queue`:** `correlation_id`, `input_hash`, `lease_owner`, `lease_expires_at`, `attempt_count`, `next_attempt_at`, `scheduled_for`, `debounce_until`, `deadline_at`, `cancelled_reason`, `last_heartbeat_at`, `updated_at`.

---

## 3. Job Lifecycle thực tế & Atomic Concurrency

1. **Enqueue & Adaptive Debounce (`jobQueueStore.ts`):**
   - Trùng `idempotency_key`: trả về bản ghi hiện có (`deduplicated_idempotency`).
   - Trùng `input_hash` (canonical SHA-256 trên payload không chứa Finance/Journal) với job cùng `(user_id, job_type)` còn hoạt động hoặc đã `completed`: bỏ qua tạo mới (`deduplicated_input_hash`, 0 token).
   - Thay đổi mới trong cửa sổ **10 phút (`600s`)** sau `/v1/sync/push`: gộp vào job `queued` hiện hữu chưa bị claim (`debounced_merged`), đẩy `scheduled_for` + `debounce_until` thêm 10 phút, và dùng `higherJobPriority()` để **không bao giờ hạ cấp priority cao hơn** (ví dụ `P2 -> P1`).
   - Job `P0` (`security_revoke_cleanup`) và thao tác Emergency Stop luôn có `debounceSeconds = 0`, hiệu lực tức thời.
2. **Atomic Claim & Lease (`90s`):**
   - `claimNextDueJob()` dùng 1 câu `UPDATE job_queue SET ... WHERE job_id = (SELECT ... ORDER BY priority, scheduled_for LIMIT 1) ... RETURNING *`. SQLite/D1 tuần tự hóa lệnh ghi nên khi 2 Worker gọi song song (`Promise.all`), tối đa 1 Worker claim thành công.
   - `renewJobLease()`, `completeClaimedJob()`, `scheduleRetryForClaimedJob()`, `settleClaimedJobTerminalOrDefer()` đều ràng buộc `WHERE job_id = ? AND status = 'claimed' AND lease_owner = ?` nên Worker cũ bị treo không thể ghi đè Worker mới sau recovery.
3. **Recovery, Retry & Dead-Letter:**
   - `reclaimExpiredLeases()` thu hồi job `claimed` quá hạn `lease_expires_at <= now`, giải phóng `budget_reservations`, ghi `outcome = 'lease_expired'` vào `job_attempts`, và chuyển sang `retry_wait` (hoặc `failed` nếu hết số lần retry).
   - Lỗi thực thi/provider tạm thời: retry backoff **`15 phút` -> `60 phút`**, vượt quá `max_retries_per_job = 2` chuyển terminal `'failed'` (`MAX_RETRIES_EXCEEDED`).
   - Lỗi schema hoặc Action Guard (`L3` / prompt injection): chuyển thẳng `'failed'` (`INVALID_AI_OUTPUT` / `ACTION_GUARD_BLOCKED`), không retry.
   - Quá `deadline_at`: `markExpiredJobs()` chuyển `'expired'`. Hủy bởi user hoặc thu hồi quyền: chuyển `'cancelled'`.
4. **Orchestrator 10 bước (`orchestrator.ts`):**
   - Check Forbidden scopes (`finance`/`journal` luôn bị hủy `PROTECTED_MODULE_FORBIDDEN`) -> Check Lease/Deadline/Cancel -> Check Emergency Stop (`'*'` & `agentKey`) -> Check Permission Grants -> Check Budget/Billing -> Build Context qua `buildAgentScopedAiContext()` -> **Chạy Deterministic Rules trước (`0` token)** -> Kiểm tra Model Route & `allowSendToGemini` -> Re-check Emergency Stop + `reserveBudgetAtomic()` -> Gọi `AIProvider` (bọc `<untrusted_user_content>`) -> Settle/Release reservation -> **Mid-Flight Commit Gate** (re-check lease, cancel, Emergency Stop, permissions) -> `validateAiPlanOutputWithActionGuard()` -> Ghi `quest_workspace` idempotent theo `${job.idempotency_key}:act:${i}` -> Complete + Redacted Log (`sanitizeTextForLog`).

---

## 4. Scheduler & Cron Configuration (UTC vs Asia/Ho_Chi_Minh)

Khai báo trong `ai-gateway/wrangler.jsonc`:

| Cron (UTC — chuẩn Cloudflare) | Giờ thực tế (`Asia/Ho_Chi_Minh`, `UTC+7`) | Chức năng | Giới hạn mỗi tick |
|---|---|---|---|
| `*/15 * * * *` | Mỗi 15 phút (`:00`, `:15`, `:30`, `:45` ICT) | Housekeeping (`markExpiredJobs`, `reclaimExpiredLeases`, `requeueDeferredJobs`) + Adaptive dispatch | Tối đa **2 deterministic jobs** OR **1 LLM job** |
| `0 17 * * *` | **00:00 ICT hàng ngày** (nửa đêm giờ Việt Nam) | Enqueue `maintenance_retention` (`P3`) + `quest_daily_plan` (`P2`) cho user có `tasks`/`goals` granted, rồi chạy batch dispatcher | Idempotent theo ngày ICT (`daily_plan:${dateKey}`) |
| `0 12 * * 0` | **19:00 Chủ Nhật ICT hàng tuần** | Enqueue `weekly_review_digest` (`P3`) cho user có `progress` granted, rồi chạy batch dispatcher | Idempotent theo tuần (`weekly_review:${dateKey}`) |

- **Ưu tiên deterministic-first:** Mỗi cron tick luôn quét `DETERMINISTIC_ONLY_JOB_TYPES` (`security_revoke_cleanup`, `maintenance_retention`, `sync_delta_evaluate`) trước (tối đa 2 jobs). Chỉ khi chưa chạy deterministic job nào trong tick đó (`deterministicExecuted === 0`), dispatcher mới claim tối đa **1** LLM job (`MAX_LLM_JOBS_PER_CRON = 1`), còn lại giữ an toàn trong D1 (`skippedDueToBatchLimit = true`) cho tick tiếp theo.
- **Chịu trễ/mất tick:** Mọi trạng thái, retry schedule, và deadline nằm hoàn toàn trong D1 (`job_queue`), không dựa vào RAM Worker; nếu 1 cron bị trễ hoặc bỏ lỡ trên Cloudflare Free, tick kế tiếp tự dọn lease quá hạn và nhặt backlog.

---

## 5. Kết quả kiểm thử sau lần chỉnh sửa cuối

Tất cả lệnh dưới đây đều được chạy **sau lần chỉnh sửa code/test cuối cùng** và đạt **0 thất bại, 0 bỏ qua**:

| Nhóm kiểm tra | Lệnh thực thi | Kết quả quan sát được |
|---|---|---|
| Local D1 Migration Reset (`0001 -> 0004`) | `npm.cmd run d1:reset:local` (trong `ai-gateway/`) | **PASS** — Áp dụng sạch `0001`, `0002`, `0003`, `0004` từ DB trống (20 + 6 + 29 + 13 SQL commands) |
| AI Gateway TypeScript | `npm.cmd run typecheck` (`tsc --noEmit` trong `ai-gateway/`) | **PASS** — 0 lỗi TypeScript |
| AI Gateway Miniflare D1 Suite | `npm.cmd test` (`vitest run` trong `ai-gateway/`) | **PASS** — **7/7 test files, 34/34 tests PASS**:<br>- `tests/ai3-migration-and-queue.test.ts`: **3/3 PASS**<br>- `tests/ai3-orchestrator-and-scheduler.test.ts`: **4/4 PASS**<br>- `tests/cost-and-agent.test.ts`: **5/5 PASS**<br>- `tests/audit-repro.test.ts`: **8/8 PASS**<br>- `tests/cloud-workspace.test.ts`: **4/4 PASS**<br>- `tests/auth-and-gateway.test.ts`: **5/5 PASS**<br>- `tests/encryption.test.ts`: **5/5 PASS** |
| Root ESLint | `npm.cmd run lint` (`eslint .` tại `D:\MyLife`) | **PASS** — 0 lỗi lint (kiểm tra cả `src/`, `tests/`, và `ai-gateway/`) |
| Root TypeScript + Production Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** — `✓ 73 modules transformed`, built in `361ms` (`dist/assets/index-XT0En1HE.js 469.38 kB`) |
| Root Vitest Suite | `npm.cmd test` (`vitest run` tại `D:\MyLife`) | **PASS** — **9/9 test files, 47/47 tests PASS** (gồm AI-2.1 client sync, Phase 4–6.13 CAS/Generation/Home Undo/SW/PWA) |
| Production Bundle Isolation | Quét `dist/assets/*.js` | **PASS** — 0 vết của `GEMINI_API_KEY`, `CLOUD_DATA_KEK`, `GATEWAY_JWT_SECRET`, `PAIRING_ADMIN_SECRET`, `InMemoryVaultRepository`, `testFixtures`, `runCronDispatchTick`, `jobQueueStore`, `createCloudQuestProposal`; `AI_CLOUD_WORKSPACE_ENABLED = false` |

### Ghi chú Benchmark & CPU Local
- Trong môi trường Miniflare/Vitest local trên Windows, tổng thời gian wall-clock cho mỗi scenario test (bao gồm khởi tạo test device ECDSA P-256 + nhiều round-trip HTTP PoP + Miniflare D1 IPC) dao động từ **`674ms` – `3.1s`** cho đơn scenario và `~5.9s` cho chuỗi multi-tick Scheduler (`ai3-orchestrator-and-scheduler.test.ts`).
- Do Miniflare/Node đo thời gian cả IPC disk cục bộ và không phải V8 isolate CPU profiler của Cloudflare edge, **chưa có phép đo CPU time thuần `< 10ms` trên runtime `workerd` remote**. Để giảm rủi ro chạm ngưỡng `10ms` khi chạy thật sau này, scheduler đã khóa cứng ở mức `1 LLM job` hoặc `2 deterministic jobs` mỗi cron invocation.

---

## 6. Giới hạn chưa thể xác minh trên Cloudflare thật

1. **Giới hạn CPU `10ms` của Cloudflare Workers Free (`workerd` remote):** Chưa được xác minh trên edge thật với tải giải mã `study_note_opt_ins` (tối đa `20` notes) + WebCrypto HKDF/AES-GCM.
2. **Độ trễ / rớt lịch thực tế của Cron Triggers trên Cloudflare Free:** Chỉ mô phỏng bằng cách gọi trực tiếp `handler.scheduled()` trong Miniflare local.
3. **Google Gemini Free / Google AI Pro Credits & Prepay (`~$5`):** Chưa kết nối API Gemini thật hay AI Studio billing; mọi test sử dụng `MockAiProvider` / stub `fetch` (429/timeout) / key giả lập đỏ redact.
4. **Cloudflare D1 Remote transaction throughput & network latency:** Chỉ xác minh trên SQLite/Miniflare D1 local emulator.

---

## 7. Xác nhận an toàn & chi phí

- **Chi phí thực tế phát sinh:** **0 VND** (không tạo Cloudflare resource, không bật Paid Workers, không bật Cloud Billing, không gọi Gemini API trả phí).
- **Dữ liệu cá nhân thật:** **Không sử dụng, không chạm Vault thật, không đồng bộ Finance hoặc Journal.**
- **Production deployment:** **Không deploy** Cloudflare Worker và **không deploy** Netlify; giữ nguyên ranh giới trước khi chuyển sang bước xem xét/phê duyệt tiếp theo (AI-3.5 / AI-4).

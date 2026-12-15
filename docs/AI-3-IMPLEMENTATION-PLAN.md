# MyLife — Phase AI-3: Implementation Plan & Acceptance Criteria

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Mode:** Phased Local-First Implementation Plan (`0 VND`, Synthetic-Only trước khi có phê duyệt dữ liệu thật)
- **Date:** `2026-12-12`

---

## 1. Thứ tự triển khai từng bước nhỏ

### Bước AI-3.1 — Migration `0004_background_agent_platform.sql` (Local D1)
- **Phạm vi:** Mở rộng `job_queue` (`correlation_id`, `input_hash`, `lease_owner`, `lease_expires_at`, `attempt_no`, `scheduled_for`, `deadline_at`, `cancelled_reason`, chuẩn hóa `status` state machine) và tạo bảng `job_attempts` + index `idx_job_queue_dispatch`, `idx_job_queue_lease`, `idx_job_queue_dedup_hash`.
- **Tiêu chí kiểm thử:**
  - Chạy `reset-local-d1.mjs`: `0001 -> 0002 -> 0003 -> 0004` áp dụng sạch từ con số 0 và tương thích dữ liệu cũ từ `0001–0003`.

### Bước AI-3.2 — Job State Machine, Atomic Lease & Recovery (`ai-gateway/src/agent/`)
- **Phạm vi:**
  - Tách `jobQueueStore.ts`: `enqueueJob()` (với debounce `scheduled_for` & `input_hash` dedup), `claimNextDueJob()` (atomic SQL lease `90s`), `reclaimExpiredLeases()`, `markExpiredJobs()`, `cancelJob()`, `recordJobAttempt()`.
  - Hỗ trợ `GET /v1/jobs` (lọc theo status/user), `POST /v1/jobs/:id/cancel`, và mở rộng Global Emergency Stop (`agent_key: '*'`).
- **Tiêu chí kiểm thử:**
  - 2 Worker gọi `claimNextDueJob()` đồng thời (`Promise.all`) chỉ 1 Worker nhận được job.
  - Giả lập Worker crash để lại job `claimed` -> quá `90s` (`lease_expires_at <= now`), chu kỳ claim kế tiếp thu hồi sạch, tăng `attempt_no`, giải phóng `budget_reservations`, và không tính đúp `usage_ledger`.
  - Test backoff `15m -> 60m` và chuyển `failed` sau 2 lần retry.

### Bước AI-3.3 — Deterministic Rule Engine & Agent Orchestrator
- **Phạm vi:**
  - Viết `orchestrator.ts` + `deterministicRules.ts`: kiểm tra `input_hash` trùng, kiểm tra giới hạn Quest active (`>= 5` -> defer), thực thi `security_revoke_cleanup` & `maintenance_retention` với `0` token.
  - Kết nối `orchestrator.ts` với `buildAgentScopedAiContext()` từ `aiContextBuilder.ts` (thay thế fallback đọc `synthetic_contexts` cũ khi ở mode Workspace).
  - Thêm mid-flight re-check `data_permission_grants` + `agent_state` ngay trước bước ghi `quest_workspace`.
- **Tiêu chí kiểm thử:**
  - Test `input_hash` không đổi sau `sync/push` không tạo job LLM thừa (`0` calls).
  - Test cross-agent isolation (`study_agent` không đọc TFT, `tft_agent` không đọc Study Notes, Finance/Journal = `0` bytes).
  - Test thu hồi permission giữa lúc AI đang chạy -> job hủy commit và chuyển `cancelled` / `deferred`.

### Bước AI-3.4 — Scheduled Cron Dispatcher (`scheduled()` & `wrangler.jsonc`)
- **Phạm vi:**
  - Bổ sung `scheduled(controller, env, ctx)` vào `ai-gateway/src/index.ts` và 3 cron triggers vào `wrangler.jsonc` (`*/15 * * * *`, `0 17 * * *`, `0 12 * * 0`).
  - Giới hạn mỗi tick chạy tối đa `1` LLM job (hoặc `2` rule-only jobs) để giữ CPU `< 10ms`.
  - Tích hợp structured JSON logs (redacted) và `purgeExpiredRetention()`.
- **Tiêu chí kiểm thử:**
  - Test `scheduled()` handler trên Miniflare với cả 3 cron expressions: hết hạn lease tự phục hồi, job `P0/P1` chạy trước `P2/P3`, budget throttling hoãn `P3` khi spend > `50%` và khóa LLM ở `45.000 VND`.
  - Test race condition giữa Cron `scheduled()` và HTTP `POST /v1/jobs` chạy đồng thời cùng user.

### Bước AI-3.5 — UI `AI Control Center` (Trong `Settings`, Sau Feature Flag — Phase riêng sau khi Platform PASS)
- **Phạm vi (chỉ mở khi được phê duyệt):** Thêm panel `AI Control Center` trong `SettingsSection.tsx` (7 khu vực theo `AI-3-BACKGROUND-AGENT-DESIGN.md`), nối với `AiSyncCoordinator` (`src/services/aiSync/`) vẫn giữ mặc định OFF cho đến khi user opt-in.
- **Tiêu chí kiểm thử:** Home không đổi bố cục; PWA vẫn hoạt động 100% khi Offline / Emergency Stop / Gateway `503`.

---

## 2. Cổng phê duyệt trước khi bắt đầu

| Bước | Chạy Local 0 VND (Synthetic) | Cần phê duyệt của người dùng |
|---|---|---|
| **AI-3.1 -> AI-3.4 (Local Emulator)** | Có (Miniflare D1 + `MockAiProvider`, `0 VND`) | Cần lệnh cho phép bắt đầu triển khai AI-3 local |
| **AI-3.5 (UI `Settings > AI Control Center`)** | Cần chỉnh UI `src/features/settings/` (giữ flag OFF) | Phê duyệt riêng trước khi chạm UI & bật flag |
| **Deploy lên Cloudflare Workers + D1 thật** | Chưa ở local step | Phê duyệt riêng + verify không bật Paid |
| **Gọi Gemini với dữ liệu cá nhân thật** | Không dùng Free Tier cho dữ liệu thật | Phê duyệt riêng (Prepay + Auto-Reload OFF / AI Pro credit) |

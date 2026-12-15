# MyLife — Phase AI-3: Security, Cost Governor & Quota Review

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Date:** `2026-12-12`
- **Budget Boundary:** Hard Max **`50.000 VND/tháng`** · Internal Stop **`45.000 VND/tháng`** · Daily Cap **`1.600 VND/ngày`** · `paid_api_locked = 1` mặc định

---

## 1. Permission Guard & Data Isolation trong Background Execution

### 1.1. 3 chốt kiểm tra quyền bắt buộc cho mọi Background Job
1. **Pre-Claim / Validating Gate:** Kiểm tra `data_permission_grants` (bảng D1) còn `granted = 1 AND revoked_at IS NULL` cho tất cả `scope` mà `job_type` yêu cầu. Nếu đã thu hồi -> chuyển `cancelled` (`SCOPE_REVOKED`) trước khi đọc context.
2. **Gathering Gate (`aiContextBuilder.ts`):**
   - **Finance & Journal:** Bị khóa cứng ở cả `ProjectionBuilder`, API Gateway, `CHECK` DB, và `aiContextBuilder` -> **0 byte**.
   - **Cross-Agent Isolation:**
     - `study_agent` **không** được đọc `tftFocusAreas`, `tftDrillStats`.
     - `tft_agent` **không** được đọc `studySubjects`, `studyNotes` (cả metadata lẫn nội dung).
     - `quest_master` / `life_agent` **không** đọc raw `studyNotes.content`.
   - **Untrusted Data Tagging:** Dữ liệu từ `study_note_opt_ins` (và sau này `calendar_projections` ở AI-6) luôn bọc trong `<untrusted_user_content>` + system instruction cố định; output phải qua `validateAiPlanOutputWithActionGuard()`.
3. **Mid-Flight Commit Gate (Ngay trước bước ghi `quest_workspace`):**
   - Kiểm tra lại **cả hai** `agent_state.mode` (Global `*` và `job.agent_key`) và `data_permission_grants.revoked_at`: nếu user bấm Thu hồi quyền hoặc Emergency Stop trên PWA trong khoảng vài trăm mili-giây Worker đang gọi AI -> **hủy bỏ toàn bộ kết quả**, không tạo `quest_workspace`, ghi `action_logs (status='blocked')`, giữ trạng thái job là `cancelled`/`deferred`.

---

## 2. Cost Governor — 3 Điểm Kiểm Soát & Chống Race Đa Worker

### 2.1. Kiểm tra ngân sách ở 3 thời điểm
1. **Trước khi Claim Job (Dispatcher Pre-Filter):** Nếu `monthlySpend >= 45.000 VND` hoặc `dailySpend >= 1.600 VND` hoặc `billing_mode === 'billing_unverified'` hoặc `Global Emergency Stop` bật -> **chỉ claim job P0/P1 deterministic (`0` token)**, để nguyên job cần LLM ở `deferred` mà không mở reservation vô ích.
2. **Trước khi gọi Provider (`reserveBudgetAtomic`):** Thực hiện 1 câu SQL `INSERT INTO budget_reservations ... SELECT ... WHERE` nguyên tử kiểm tra đồng thời:
   - `active_reservations < max_concurrency` (`1`)
   - `(usage_ledger_month + reserved_month + budget_month_counters.retained_cost_vnd + est) <= 45.000` (và `<= 50.000`)
   - `(usage_ledger_day + reserved_day + est) <= 1.600`
   - `paid_api_locked === 1` -> **cấm gọi bất kỳ `AiProvider` nào có `isPaid === true`**.
3. **Trước khi Retry (`retry_wait -> claimed`):** Nếu job thất bại trước đó do lỗi ngân sách hoặc đang trong cửa sổ Circuit Breaker (`>= 3` lỗi `429/5xx` liên tiếp trong 15 phút), không cho retry gọi AI; khi quá `max_retries_per_job = 2`, chuyển `failed` (DLQ).

### 2.2. Bảo vệ Race Condition giữa Cron Worker & HTTP Worker
- Dù Cron `scheduled()` và HTTP `POST /v1/jobs` chạy đồng thời:
  - D1 SQLite tuần tự hóa mọi lệnh ghi trên `job_queue` (nhờ atomic `UPDATE ... WHERE job_id = (...) RETURNING *` có `lease_owner`) và trên `budget_reservations` (nhờ atomic `INSERT ... SELECT`).
  - Vì `max_concurrency = 1` ở mức user, nếu HTTP Worker đang giữ `budget_reservations`, Cron Worker sẽ tự động thấy `reserved = 1` và nhường, không bao giờ chạy song song 2 LLM call cho cùng 1 người dùng.

---

## 3. Threat Model mở rộng cho Background Scheduler (AI-3)

| # | Mối đe dọa đặc thù Background Platform | Ảnh hưởng | Khả năng | Phòng vệ & Xử lý an toàn |
|---|---|---|---|---|
| **T-AI3-1** | **Hai Cron invocation chạy chồng lên nhau thực thi trùng 1 job -> tạo Quest trùng / đốt tiền** | **High** | Trung bình | Atomic SQL claim với `lease_owner` + `lease_expires_at = +90s` + `UNIQUE(user_id, idempotency_key)` trên `quest_workspace` và `usage_ledger(user_id, job_id, attempt_no)`. |
| **T-AI3-2** | **Cron loop vô hạn khi Provider hoặc D1 lỗi liên tục** | **High** | Trung bình | `max_retries_per_job = 2`, backoff `15m -> 60m`, `MAX_JOBS_PER_CRON = 1..2`, Circuit Breaker mở `2 giờ` sau `3` lỗi liên tiếp. |
| **T-AI3-3** | **Worker vượt `10ms CPU` bị `workerd` kill để lại job treo ở `claimed`** | **Medium** | Trung bình nếu context lớn | Giới hạn `MAX_JOBS_PER_CRON = 1` cho LLM job, giới hạn payload `<= 25` items, auto-reclaim khi `lease_expires_at <= now`. |
| **T-AI3-4** | **Prompt Injection từ Study Note opt-in chạy ngầm trong Cron không có mặt user** | **High** | Trung bình | Context Builder gắn tag `<untrusted_user_content>`, `validateAiPlanOutputWithActionGuard()` chặn cứng action ngoài whitelist / `L3`, giữ `guard_level = 'L3'` ở trạng thái chờ user duyệt tay. |
| **T-AI3-5** | **Permission bị thu hồi lúc PWA mở nhưng Cron vừa claim job nền ngay trước đó** | **High** | Thấp–Trung bình | Mid-flight `data_permission_grants` re-check ngay trước khi ghi `quest_workspace` -> hủy commit & xóa dữ liệu scope bị thu hồi. |
| **T-AI3-6** | **Log hệ thống vô tình ghi plaintext ghi chú học tập, token hoặc API key** | **High** | Thấp | Whitelist trường log trong `job_attempts` và console JSON (`jobId`, `errorCode`, `durationMs`, `userIdHash`); redact tự động API key/secrets. |

---

## 4. Cost Model & Cloudflare Free Quota Analysis

### 4.1. Chi phí hạ tầng Background Scheduler (Cloudflare Workers Free + D1 Free)
- **Cron invocations/tháng:** `2.880` (`*/15`) + `30` (daily) + `4` (weekly) = **`2.914` invocations/tháng** (so với hạn mức Workers Free `100.000 req/ngày` ≈ `3.000.000/tháng`, chỉ chiếm **`~0.1%`**).
- **D1 Operations/tháng (ước tính Normal Usage ~13 jobs/ngày + ~100 sync/cron checks/ngày):**
  - Reads: ~`15.000–30.000 rows/ngày` (hạn mức `5.000.000/ngày` -> **`< 0.6%`**).
  - Writes: ~`400–1.500 rows/ngày` (hạn mức `100.000/ngày` -> **`< 1.5%`**).
  - Chi phí Cloudflare Workers + D1 + Cron: **`0 VND/tháng`** (không cần thẻ thanh toán, hard cutoff nếu vượt quota).

### 4.2. Chi phí AI Provider trong AI-3
- **Giai đoạn AI-3 Local / Synthetic (`AI_DATA_MODE = 'synthetic_only'`, `MockAiProvider` mặc định):** **`0 VND`**.
- **Giai đoạn bật Gemini với dữ liệu thật sau này (chỉ khi user duyệt riêng):**
  - Nhờ **Deterministic-First + `input_hash` dedup + Debounce 10 phút + Adaptive Throttling**, số lần gọi Gemini thực tế giảm mạnh so với polling thô:
    - Với tài khoản có **Google AI Pro `$10/tháng` credit** (Prepay + Auto-Reload OFF): **`0 VND/tháng` phát sinh thêm** (lưu ý rủi ro khoản cọc lần đầu ~$5 nếu Google yêu cầu).
    - Nếu **tự trả túi (không credit):** `Cost Governor` cắt cứng ở **`45.000 VND/tháng`** (dưới trần `50.000 VND`), chuyển các job còn lại sang `deferred` / deterministic rule-based, giữ nguyên 100% tính năng Local Vault của MyLife.

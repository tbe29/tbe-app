# MyLife — Phase AI-3: Job State Machine & Persistence Specification

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Database Target:** Cloudflare D1 (`job_queue` & bảng mới đề xuất `job_attempts` cho migration `0004` tương lai)
- **Date:** `2026-12-12`

---

## 1. Job Types & Priority Levels

### 1.1. Danh mục Job Types (AI-3 Platform)
| `job_type` | Agent đích | Trigger nguồn | Priority mặc định |
|---|---|---|---|
| `security_revoke_cleanup` | System (Deterministic `0` token) | Thu hồi quyền / Emergency Stop | **P0** |
| `sync_delta_evaluate` | Orchestrator Rule Engine | Sau `/v1/sync/push` có thay đổi `input_hash` | **P1** (nếu deadline gần) / **P2** |
| `quest_daily_plan` | `quest_master` | Rule Engine thấy thiếu/quá tải Quest | **P2** |
| `study_quest_generate` | `study_agent` | Opt-in Study Note mới hoặc lịch ôn | **P2** |
| `tft_drill_generate` | `tft_agent` | Mục tiêu kỹ năng TFT cập nhật | **P2** |
| `life_schedule_balance` | `life_agent` | Thay đổi khung giờ rảnh / thói quen | **P1** / **P2** |
| `weekly_review_digest` | `review_agent` | Cron Chủ Nhật hàng tuần | **P3** |
| `maintenance_retention` | System (Deterministic `0` token) | Cron hàng ngày (`00:00 ICT`) | **P3** |

### 1.2. Bảng Priority Levels
- **P0:** Xử lý sự cố bảo mật, thu hồi scope, `Safe Mode` -> **luôn chạy bằng logic xác định, KHÔNG gọi Gemini**.
- **P1:** Thay đổi lớn ảnh hưởng lịch/deadline hôm nay-ngày mai (`conflict_check`, rebalance).
- **P2:** Cập nhật Quest học tập/TFT/thói quen thường ngày.
- **P3:** Tổng kết tuần (`review_agent`) và dọn retention TTL; tự động `deferred` trước nếu ngân sách gần chạm ngưỡng.

---

## 2. Job State Machine (Bền vững D1 vs Tạm thời Worker RAM)

### 2.1. Sơ đồ chuyển trạng thái

```mermaid
stateDiagram-v2
    [*] --> queued: Enqueue (idempotency_key + input_hash)

    queued --> claimed: Cron/Dispatcher atomic lease (lease_expires_at = +90s)
    queued --> cancelled: User Cancel / Emergency Stop / Scope Revoked
    queued --> expired: Past deadline_at

    claimed --> validating: Enter Worker RAM pipeline
    claimed --> retry_wait: Lease expired (Worker crash) & retry < max
    claimed --> failed: Lease expired & retry >= max

    validating --> gathering_context: Permission + Cost Governor OK
    validating --> deferred: Budget cap / Billing unknown / Emergency Stop
    validating --> cancelled: Scope revoked permanently

    gathering_context --> planning: Context built (Agent-scoped)
    gathering_context --> cancelled: Scope revoked before read

    planning --> verifying: Deterministic Rule Engine solved (0 tokens)
    planning --> executing: Needs AIProvider call
    planning --> deferred: Unchanged input_hash (no-op) / Circuit open

    executing --> verifying: AIProvider returned structured JSON
    executing --> retry_wait: Provider transient error / timeout & retry < max
    executing --> failed: Max retries exceeded (DLQ)
    executing --> deferred: Budget/Emergency Stop triggered mid-flight

    verifying --> completed: Action Guard PASS + CAS-ready write to quest_workspace
    verifying --> failed: Action Guard blocked / Invalid schema

    retry_wait --> claimed: next_run_at <= now (Cron re-claims)
    retry_wait --> expired: Past deadline_at
    retry_wait --> cancelled: User Cancel / Scope Revoked

    deferred --> queued: Budget reset / Emergency Stop cleared / Re-queued
    deferred --> expired: Past deadline_at
    deferred --> cancelled: User Cancel

    completed --> [*]
    failed --> [*]
    cancelled --> [*]
    expired --> [*]
```

### 2.2. Phân tách trạng thái: Bền vững D1 vs Tạm thời trong Worker RAM

> **Tối ưu 100k D1 writes/ngày & 10ms CPU:** Không ghi D1 cho mọi bước trung gian siêu ngắn trong 1 invocation trừ các điểm chuyển pha cần phục hồi.

| Nhóm trạng thái | Nơi lưu | Lý do thiết kế |
|---|---|---|
| `queued`, `claimed`, `retry_wait`, `deferred`, `completed`, `failed`, `cancelled`, `expired` | **Bền vững trong D1 (`job_queue`)** | Sống qua khi Worker tắt/crash, dùng cho idempotency, atomic lease lock, retry schedule và observability UI |
| `validating`, `gathering_context`, `planning`, `executing`, `verifying` | **Tạm thời trong Worker RAM** (chỉ giữ `status = 'claimed'` + `phase_hint` trong log, chỉ cập nhật `planning`/`executing` nếu tách step) | Giảm từ 6 D1 writes/job xuống còn **2 D1 writes/job** (Claim write + Settle/Finalize write), tiết kiệm quota D1 Free và giữ latency thấp |

*(Ghi chú chuyển tiếp từ `0001`: trong `0001_ai_gateway_init.sql`, `job_queue.status` hiện đang dùng `'idle'`, `'triggered'`, `'failed_dlq'`; ở migration `0004` tương lai sẽ mở rộng `CHECK` constraint chuẩn hóa sang `'queued'`, `'claimed'`, `'retry_wait'`, `'cancelled'`, `'expired'` và map `'triggered' -> 'queued'`, `'failed_dlq' -> 'failed'` để tương thích ngược).*

---

## 3. Đề xuất D1 Schema cho AI-3 (Thiết kế cho `0004_background_agent_platform.sql` tương lai)

*(Không tạo file `.sql` trong phase design này).*

### 3.1. Bổ sung cột cho `job_queue`
| Cột mới | Kiểu | Mô tả & Ràng buộc |
|---|---|---|
| `correlation_id` | `TEXT NOT NULL` | ID theo dõi xuyên suốt push -> job -> action_log |
| `input_hash` | `TEXT NOT NULL` | `sha256` đầu vào sau Allowlist; dùng chống chạy lặp khi dữ liệu không đổi |
| `lease_owner` | `TEXT NULL` | `worker_invocation_id` đang giữ quyền chạy job |
| `lease_expires_at` | `TEXT NULL` | ISO timestamp hết hạn lease (`now + 90s`) |
| `attempt_no` | `INTEGER NOT NULL DEFAULT 0` | Số lần đã claim thực tế |
| `scheduled_for` | `TEXT NOT NULL` | Thời điểm sớm nhất được phép claim (hỗ trợ debounce/adaptive delay) |
| `deadline_at` | `TEXT NULL` | Quá hạn này chuyển thẳng sang `expired` (ví dụ Quest ngày hết hạn cuối ngày) |
| `cancelled_reason` | `TEXT NULL` | Lý do hủy (`user_cancelled`, `scope_revoked`, `emergency_stop`) |

**Index mới đề xuất:**
- `idx_job_queue_dispatch ON job_queue (status, priority, scheduled_for)` — quét job sẵn sàng chạy trong <1ms.
- `idx_job_queue_lease ON job_queue (status, lease_expires_at)` — phát hiện job treo do Worker crash.
- `idx_job_queue_dedup_hash ON job_queue (user_id, job_type, input_hash, status)` — chống tạo job trùng khi dữ liệu không đổi.

### 3.2. Bảng mới `job_attempts` (Observability & Recovery Audit)
- `attempt_id TEXT PRIMARY KEY`
- `job_id TEXT NOT NULL` (FK -> `job_queue`)
- `user_id TEXT NOT NULL`
- `attempt_no INTEGER NOT NULL`
- `correlation_id TEXT NOT NULL`
- `worker_id TEXT NOT NULL`
- `provider TEXT`, `model_id TEXT`
- `outcome TEXT NOT NULL CHECK (outcome IN ('completed','deferred','retry_wait','failed','cancelled','lease_expired'))`
- `error_code TEXT`
- `duration_ms INTEGER NOT NULL`
- `started_at TEXT NOT NULL`, `finished_at TEXT NOT NULL`
- `expires_at TEXT NOT NULL` (TTL `30 ngày`)
- `UNIQUE (job_id, attempt_no)`

---

## 4. Cơ chế chống 2 Worker chạy cùng 1 job & Xử lý sự cố

1. **Atomic Claim & Lease Lock (SQLite Single-Statement Write):**
   ```sql
   UPDATE job_queue
   SET status = 'claimed',
       lease_owner = ?,
       lease_expires_at = ?,
       attempt_no = attempt_no + 1,
       started_at = ?
   WHERE job_id = (
     SELECT job_id FROM job_queue
     WHERE (
       (status = 'queued' AND scheduled_for <= ?)
       OR (status = 'retry_wait' AND next_run_at <= ?)
       OR (status = 'claimed' AND lease_expires_at <= ?)
     )
     AND (deadline_at IS NULL OR deadline_at > ?)
     ORDER BY
       CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END ASC,
       scheduled_for ASC
     LIMIT 1
   )
   RETURNING *;
   ```
   Do SQLite/D1 tuần tự hóa mọi write transaction, nếu hai Worker (ví dụ Cron A và Cron B chạy trễ sát nhau) cùng bắn câu SQL trên, chỉ **1 Worker** nhận dòng đó với `lease_owner` của mình!
2. **Idempotency & Deduplication kép:**
   - Mức 1 (Input unchanged): So sánh `input_hash` với job `completed` hoặc `queued` gần nhất của cùng `(user_id, job_type)` -> nếu trùng, trả job cũ / bỏ qua enqueue (0 token).
   - Mức 2 (Unique key): `UNIQUE(user_id, idempotency_key)` trên `job_queue`, `usage_ledger(user_id, job_id, attempt_no)`, và `quest_workspace(user_id, idempotency_key)`.
3. **Retry Policy, Exponential Backoff & DLQ:**
   - `max_retries_per_job = 2`:
     - Lần lỗi 1 -> `retry_wait`, `next_run_at = now + 15 phút` (+ jitter `0..120s`).
     - Lần lỗi 2 -> `retry_wait`, `next_run_at = now + 60 phút` (+ jitter `0..180s`).
     - Quá 2 lần retry -> `failed` (`error_code = 'MAX_RETRIES_EXCEEDED'`), ghi `action_logs`, dừng tự động chạy.
4. **Job Cancellation & Emergency Stop:**
   - User bấm Cancel / Revoke Scope / Emergency Stop -> `UPDATE job_queue SET status = 'cancelled', cancelled_reason = ? WHERE job_id = ? AND user_id = ? AND status IN ('queued','retry_wait','deferred')`.
   - Nếu job đang `claimed` trong RAM Worker -> kiểm tra `agent_state` + `data_permission_grants` + `job_queue.status` **ngay trước khi commit kết quả** -> nếu bị hủy/thu hồi trong lúc chạy, hủy bỏ output và không ghi `quest_workspace`.

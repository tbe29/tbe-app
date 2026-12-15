# MyLife — Phase AI-3: Background Agent Platform Design

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Phase:** `AI-3` (DESIGN-ONLY — Không sửa code, không tạo D1 migration, không bật billing, không deploy)
- **Baseline Surveyed:** `ai-gateway/src/` (AI-1, AI-1.1, AI-2.1) & `src/services/aiSync/` (AI-2.1)
- **Date:** `2026-12-12`

---

## 1. Hiện trạng khảo sát & Khoảng trống cần giải quyết ở AI-3

| Thành phần đã có (AI-1 / AI-1.1 / AI-2.1) | Hiện trạng thực tế trong code | Khoảng trống cần thiết kế ở AI-3 |
|---|---|---|
| `ai-gateway/src/index.ts` | Chỉ export `fetch(request, env)` (HTTP Gateway); chưa có `scheduled()` | Bổ sung `scheduled(controller, env, ctx)` handler cho Cloudflare Cron Triggers |
| `ai-gateway/wrangler.jsonc` | Chỉ bind `DB` và `vars`; chưa có `triggers.crons` | Khai báo tối đa `3` Cron Triggers Free (15m dispatcher, daily maintenance, weekly review) |
| `ai-gateway/src/agent/jobRunner.ts` | Chạy đồng bộ trong `POST /v1/jobs`; đọc `synthetic_contexts` | Tách thành `enqueue` (HTTP/event) + `claim & execute` (Cron/Worker) nối với `aiContextBuilder.ts` |
| `0001_ai_gateway_init.sql` (`job_queue`) | Đã có `idempotency_key`, `retry_count`, `next_run_at`; chưa có lease/heartbeat | Thêm `lease_owner`, `lease_expires_at`, `input_hash`, `correlation_id`, `scheduled_for`, `deadline_at`, bảng `job_attempts` |
| `src/services/aiSync/` | `AI_CLOUD_WORKSPACE_ENABLED = false`; `AiSyncCoordinator` & `SyncValidator` hoàn chỉnh | Kết nối đồng bộ kéo đề xuất từ Background Agent về Vault khi PWA mở (sau UI opt-in ở phase sau) |

---

## 2. Kiến trúc tổng thể Background Agent Platform

```mermaid
flowchart TB
    subgraph LocalDevice["Layer 1: MyLife PWA (Netlify credit-free)"]
        Vault["Local Vault IndexedDB (Source of Truth)"]
        AISync["ProjectionBuilder + SyncValidator (CAS Phase 6.9-7.1)"]
        CtrlUI["Future Settings > AI Control Center (Not yet built)"]
    end

    subgraph CFWorker["Layer 2 & 4: Cloudflare Worker Free (mylife-ai-gateway)"]
        HTTP["fetch() Gateway (Auth PoP, Enqueue, Sync, Control)"]
        Cron["scheduled() Cron Triggers (3 Free Crons)"]
        Orch["Agent Orchestrator + Deterministic Rule Engine"]
        Guard["Permission Guard + Cost Governor (Fail-Closed) + Action Guard"]
        Provider["AIProvider (Mock Default / Gemini Synthetic / Future Approved Paid)"]
    end

    subgraph D1["Layer 3: Cloudflare D1 Free (Encrypted Workspace)"]
        JQ["job_queue + job_attempts (Lease & Idempotency)"]
        WS["context_profiles, study_note_opt_ins, quest_workspace, ai_memories, progress_snapshots"]
        Cost["budget_policies, budget_reservations, usage_ledger, budget_month_counters"]
        Audit["action_logs, security_audit_logs, agent_state, sync_metadata"]
    end

    Vault <-->|"Unlocked RAM only"| AISync
    AISync <-->|"Push/Pull/Ack (JWT + ECDSA PoP)"| HTTP
    HTTP --> JQ
    HTTP --> WS
    Cron -->|"Poll due/stale-lease batch <= 2"| Orch
    Orch --> Guard
    Guard <--> Cost
    Guard <--> WS
    Orch -->|"Only when rules insufficient"| Provider
    Orch -->|"Write proposed quests & logs"| WS
    Orch --> Audit
```

---

## 3. Luồng tương tác chính (Sequence Diagrams)

### 3.1. Event-Driven Sync & Adaptive Background Execution (PWA đóng sau đó)

```mermaid
sequenceDiagram
    participant PWA as MyLife PWA (Unlocked)
    participant GW as Gateway Worker (fetch)
    participant D1 as Cloudflare D1
    participant Cron as Cron Worker (scheduled)
    participant AI as AIProvider

    PWA->>GW: POST /v1/sync/push (Projection + sourceRevision + inputHash)
    GW->>D1: Upsert context_profiles + check if inputHash changed
    alt inputHash changed and Permission+Budget OK
        GW->>D1: INSERT job_queue (status='queued', scheduled_for=now+debounce)
    else No meaningful change
        GW-->>PWA: 200 OK (no new AI job needed - 0 tokens)
    end
    Note over PWA: User closes PWA on iPhone
    Cron->>D1: Claim batch <= 2 (queued/retry_wait/expired-lease)
    Cron->>D1: Validating Permission + reserveBudgetAtomic()
    Cron->>Cron: Run Deterministic Rule Engine first
    alt Rules sufficient
        Cron->>D1: Write quest_workspace + complete job (0 Gemini tokens)
    else Needs AI reasoning & budget allows
        Cron->>AI: Call AIProvider (Mock or Approved Gemini)
        AI-->>Cron: Structured JSON plan + usageMetadata
        Cron->>D1: Re-check Permission & Emergency Stop mid-flight
        Cron->>D1: Validate Action Guard -> save quest_workspace + settle ledger
    end
```

### 3.2. PWA Mở lại & Đồng bộ kết quả về Local Vault (CAS)

```mermaid
sequenceDiagram
    participant User as User (iPhone PWA)
    participant Vault as EncryptedRepository (mylife_db)
    participant Sync as AiSyncCoordinator
    participant GW as Gateway Worker

    User->>Vault: Unlock Vault (vaultKey in RAM)
    Sync->>GW: POST /v1/sync/push (latest local rev + tombstones)
    Sync->>GW: GET /v1/sync/pull?sinceSeq=N&generation=G
    GW-->>Sync: Quest proposals (pending_pull)
    Sync->>Vault: Check activeGeneration, tombstones, idempotencyKey
    alt New L2 Quest (not in tombstones, gen matches)
        Sync->>Vault: createTask(..., expectedGeneration=G)
    else Update proposal & Local edited earlier
        Sync->>Vault: Detect MutationConflictError -> Keep Local Vault 100%
    end
    Sync->>GW: POST /v1/sync/ack (appliedCloudSeq + outcomes)
```

---

## 4. Hoạt động khi MyLife PWA đóng (Offline / Background Boundaries)

1. **Dữ liệu Agent ĐƯỢC phép đọc khi PWA đóng:**
   - Bản chiếu đã đồng bộ gần nhất trong D1 (`context_profiles`, `study_note_opt_ins` theo rule metadata vs opt-in content, `progress_snapshots`, `quest_workspace`, `ai_memories`, và `calendar_projections` *chỉ sau khi AI-6 triển khai OAuth server-side*).
   - **Tuyệt đối không** đọc được Task/Goal/Study Note người dùng mới tạo trên iPhone khi chưa mở lại PWA để push lên Cloud; **tuyệt đối không** đọc Finance hay Journal.
2. **Dữ liệu CHỈ có thể cập nhật khi PWA mở lại & Vault được mở khóa:**
   - Mọi ghi/sửa/xóa vào `IndexedDB mylife_db` (`TaskItem`, `GoalItem`, `EncryptedRecordEnvelope`). Background Agent **không có `VaultKey`** và **không có kết nối trực tiếp xuống trình duyệt**.
3. **Lưu kết quả tạm thời & bảo vệ xung đột:**
   - Agent ghi đề xuất vào `quest_workspace` (`status = 'proposed'`, `sync_status = 'pending_pull'`, gắn `vault_generation` và `base_local_updated_at`).
   - Khi PWA mở lại, `SyncValidator` sử dụng **CAS Phase 6.9–7.1** (`expectedGeneration`, `expectedEnvelopeUpdatedAt`) và `sync_tombstones` để áp dụng kết quả. Nếu Local Vault đã sửa bản ghi đó trong thời gian PWA đóng, Local Vault được giữ nguyên 100% (`conflict_preserved_local`).
4. **Thông báo cho người dùng:**
   - Trong AI-3–AI-5: lưu trạng thái thông báo trong Cloud Workspace (`quest_workspace.sync_status = 'pending_pull'` + `action_logs`) để hiện badge nhẹ trong Settings khi mở app.
   - Web Push (iOS 16.4+ Home Screen PWA) chỉ tích hợp ở Phase AI-6 cùng Calendar; Google Calendar OAuth hiện tại giữ nguyên không thay đổi.

---

## 5. Failure Recovery & Observability Design

### 5.1. Structured Logging & An toàn dữ liệu Log
- Mọi log phát ra từ Cron/Gateway dùng cấu trúc JSON gọn, **cấm tuyệt đối log `API key`, `JWT`, `KEK`, `VaultKey`, nội dung prompt/ghi chú cá nhân**:
  ```json
  {
    "ts": "2026-12-12T13:30:00.000Z",
    "correlationId": "cor_...",
    "jobId": "job_...",
    "attemptNo": 1,
    "userIdHash": "sha256_prefix_8",
    "agentKey": "quest_master",
    "phase": "executing",
    "outcome": "completed",
    "durationMs": 420,
    "cpuEstimate": "low",
    "errorCode": null
  }
  ```
- Lưu lịch sử chạy chi tiết không nhạy cảm vào bảng `job_attempts` (giữ `30` ngày) để phục vụ thống kê `success_rate`, `retry_rate`, `avg_latency_ms` trong AI Control Center.

### 5.2. Phát hiện & Phục hồi sau sự cố
1. **Worker Crash / CPU Timeout (10ms CPU exceeded) giữa lúc chạy job:**
   - Mỗi lần claim job chỉ giữ lease tối đa **`90 giây`** (`lease_expires_at = now + 90s`).
   - Nếu Worker bị `workerd` ngắt giữa chừng -> không có heartbeat gia hạn -> chu kỳ Cron kế tiếp thấy `status = 'claimed' AND lease_expires_at <= nowIso` sẽ thu hồi job (reclaim), giải phóng `budget_reservations` quá hạn, tăng `attempt_no`, và chuyển sang `retry_wait` (hoặc `failed` nếu quá `max_retries_per_job = 2`).
2. **D1 / Network Error tạm thời:**
   - `budget_reservations` tự hết hạn sau `120s` nếu `settle` không kịp chạy.
   - `usage_ledger` có `UNIQUE(user_id, job_id, attempt_no)` nên retry/recovery không bao giờ tính đúp.
3. **Emergency Stop (Hệ thống & Từng Agent):**
   - Hỗ trợ `agent_key = '*'` (Global Emergency Stop) và `agent_key = 'quest_master' | ...` (Per-Agent Stop).
   - Cron Dispatcher kiểm tra bảng `agent_state` **ngay đầu chu kỳ** (nếu Global Stop -> dừng luôn toàn batch với 1 query D1) và kiểm tra lại **mid-flight trước khi commit** mỗi job.

---

## 6. Thiết kế UI tương lai: `AI Control Center` (Trong `Settings`)

> **Ràng buộc:** Giữ nguyên đúng 2 tab chính (`Trang chủ` và `Cài đặt`). **Không chỉnh sửa UI hiện tại ở AI-3 Design.** Trang `Trang chủ` (Home) chỉ giữ tóm tắt gọn nhẹ (ví dụ Quest đã duyệt vào danh sách Task), tuyệt đối không biến Home thành màn hình quản trị kỹ thuật.

Trong `Settings > Hệ thống / AI Hub` (tương lai), thêm mục **AI Control Center** gồm 7 phần gọn theo mô hình master-detail của `SettingsSection.tsx`:

1. **Agent Status:** Trạng thái từng Agent (`Active` / `Paused` / `Safe Mode` / `Emergency Stop`) + lần chạy cuối.
2. **Job Activity:** Danh sách tóm tắt `action_logs` gần đây (chỉ tiêu đề hành động, lý do ngắn, nút `Hoàn tác` / `Từ chối` cho Quest L2).
3. **Pending Jobs & Confirmations:** Các job đang ở `queued` / `retry_wait` / `deferred` và danh sách đề xuất `L3` hoặc `conflict_preserved_local` chờ user xác nhận.
4. **Error & Recovery Status:** Hiển thị rõ lỗi (hết ngân sách ngày/tháng, provider lỗi, permission revoked, sync conflict) kèm hướng xử lý không gây hoang mang.
5. **Usage & Monthly Budget:** Thanh tiến độ chi tiêu ngày (`1.600 VND`) / tháng (`45.000` / `50.000 VND`), số calls theo Agent & Model, chế độ hiện tại (`Mock` / `Gemini Free Synthetic` / `Local-Only`).
6. **Emergency Stop:** Công tắc khẩn cấp 1 chạm (Global Stop) + Pause từng Agent + nút `Delete Cloud Workspace`.
7. **Permission Status:** Công tắc từng scope (`Profile`, `Tasks`, `Goals`, `Habits`, `Study Notes` metadata + danh sách opt-in từng note, `Progress`, `Memory`) với trạng thái khóa cứng `Finance` và `Journal`.

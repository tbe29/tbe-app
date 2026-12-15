# MyLife — Phase AI-2: Cloud Workspace Architecture Design

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Phase:** `AI-2` (Design Only — Chưa sửa code, chưa tạo D1 thật, chưa bật billing)
- **Baseline Dependencies:** `AI-HUB-ARCHITECTURE-v1.1.md`, `AI-DATA-PERMISSIONS-v1.1.md`, `AI-SECURITY-THREAT-MODEL-v1.1.md`, `AI-COST-GOVERNOR-v1.1.md`, `AI-1-IMPLEMENTATION-REPORT.md`, `AI-1.1-SECURITY-AUDIT-REPORT.md`
- **Date:** `2026-12-12`

---

## 1. Kiến trúc 10 thành phần của Cloud Workspace

Cloud Workspace là lớp lưu trữ ngữ cảnh tối thiểu trên **Cloudflare D1 Free** phục vụ Secure AI Gateway và Background Agent, tách biệt hoàn toàn với **Local Vault (`EncryptedRepository` / IndexedDB `mylife_db`)**.

```
[MyLife PWA (Netlify credit-free)]
   ├── Encrypted Local Vault (IndexedDB mylife_db)  <── SOURCE OF TRUTH
   ├── ProjectionBuilder (RAM-only khi Vault unlocked)
   └── SyncValidator (CAS: expectedGeneration + expectedEnvelopeUpdatedAt)
            │  HTTPS + Bearer JWT (15m) + ECDSA P-256 PoP + Timestamp/Nonce
            ▼
[Secure AI Gateway (Cloudflare Workers Free)]
   ├── DeviceAuth + RateLimiter + SchemaGuard + CostGovernor (Fail-Closed)
   ├── PermissionGuard (4-layer enforcement) + HKDF/AES-256-GCM Crypto
            │
            ▼
[Cloud AI Workspace (Cloudflare D1 Free)]
   ├── 1. Identity: users, devices, pairing_codes, auth_nonces, rate_limits
   ├── 2. Permissions: data_permission_grants
   ├── 3. Context Profile: context_profiles (AES-256-GCM)
   ├── 4. Calendar Projection: calendar_connections, calendar_projections (đặt chỗ AI-6)
   ├── 5. Quest Workspace: quest_workspace
   ├── 6. Progress Snapshot: progress_snapshots
   ├── 7. AI Memory: ai_memories
   ├── 8. Agent & Cost State: agent_state, budget_policies, budget_reservations, usage_ledger
   ├── 9. Job Queue: job_queue
   └── 10. Audit & Sync: action_logs, sync_metadata, sync_tombstones, security_audit_logs
```

### 1.1. Chi tiết vai trò từng thành phần

1. **User / Device Identity (`users`, `devices`, `pairing_codes`, `auth_nonces`, `rate_limits`):**
   - Định danh người dùng bằng `user_id` nội bộ (không dùng email/tên thật làm PK).
   - Mỗi thiết bị giữ khóa riêng **ECDSA P-256 (`extractable: false`)**; Gateway kiểm tra `status = 'active'` và `token_version` trong mọi request PoP.
2. **Data Permission Grants (`data_permission_grants`):**
   - Lưu trạng thái cấp quyền/thu hồi quyền theo từng cặp `(user_id, scope_key)` với `version` đơn điệu, là nguồn kiểm tra phía server cho Gateway và Background Agent.
3. **Context Profile (`context_profiles`):**
   - Lưu bản chiếu mục tiêu tập trung (`focusGoals`), môn học (`studySubjects`), định hướng TFT (`tftFocusAreas`), khung giờ rảnh mặc định (`dailyStudyWindow`), `timezone` (`Asia/Ho_Chi_Minh`). Toàn bộ payload cá nhân mã hóa `AES-256-GCM`.
4. **Calendar Projection (`calendar_connections`, `calendar_projections`):**
   - Đặt chỗ thiết kế dữ liệu cho Phase AI-6: `calendar_connections` giữ `enc_refresh_token` (không bao giờ rời server); `calendar_projections` giữ khung giờ `start_at` / `end_at` plaintext tối thiểu để check trùng lịch bằng SQL và `enc_payload` (tiêu đề rút gọn <= 120 ký tự) mã hóa AES-256-GCM với `expires_at <= 30 ngày`.
5. **Quest Workspace (`quest_workspace`):**
   - Lưu các Quest do AI sinh (`proposed` / `active` / `synced` / `rejected` / `done` / `conflict_preserved_local`), tham chiếu `source_job_id`, `goal_ref_id`, `idempotency_key`, `base_local_updated_at`, `vault_generation`.
6. **Progress Snapshot (`progress_snapshots`):**
   - Chỉ số đếm và tỷ lệ phần trăm tổng hợp (`tasksCompleted7d`, `habitCompletionRates`, `goalProgressPct`, `studyMinutes7d`, `tftDrillStats`, `rpgXpSummary`), không chứa chi tiết giao dịch hoặc nhật ký.
7. **AI Memory (`ai_memories`):**
   - Ghi nhớ dài hạn phân tách rõ `source_type` (`user_confirmed` | `inferred` | `ephemeral`), gắn `scope` và `expires_at` để user xem/sửa/xóa và dọn tự động.
8. **Agent State (`agent_state`, `budget_policies`, `budget_reservations`, `usage_ledger`):**
   - Kế thừa toàn bộ cơ chế Fail-Closed Cost Governor + Atomic Budget Reservation từ Phase AI-1.1; điều khiển `active | paused | safe_mode | emergency_stop`.
9. **Job Queue (`job_queue`):**
   - Hàng đợi D1 bền vững với 11 trạng thái chi tiết (`idle`, `triggered`, `validating`, `gathering`, `planning`, `executing`, `verifying`, `completed`, `deferred`, `failed`, `failed_dlq`), khóa `idempotency_key`, giới hạn `retry_count <= 2`, lưu thêm `sync_checkpoint_rev` để phát hiện job dùng dữ liệu lỗi thời.
10. **Action Log & Sync Metadata (`action_logs`, `sync_metadata`, `sync_tombstones`, `security_audit_logs`):**
    - `action_logs`: giải trình từng hành động (mã hóa `enc_detail`).
    - `sync_metadata` & `sync_tombstones`: theo dõi `vault_generation`, `last_projection_rev`, `last_cloud_seq`, và tombstone chống hồi sinh bản ghi đã xóa ở Local.

---

## 2. Phân loại dữ liệu 4 tầng (Data Classification)

| Phân loại | Danh sách cụ thể | Cách lưu & bảo vệ trên D1 | Được gửi cho Gemini? |
|---|---|---|---|
| **1. Public / Non-sensitive Metadata** | `/health`, `schema_version`, tên enum (`agent_key`, `priority`, `guard_level`), timezone mặc định | Plaintext không nhạy cảm | Chỉ tên enum hệ thống |
| **2. Encrypted Personal Data** | `context_profiles.enc_profile`, `calendar_projections.enc_payload`, `quest_workspace.enc_details`, `progress_snapshots.enc_metrics`, `ai_memories.enc_content`, `action_logs.enc_detail`, `job_queue.enc_input`/`enc_output`, `calendar_connections.enc_refresh_token` | **Bắt buộc `AES-256-GCM` + `HKDF-SHA-256` từ `CLOUD_DATA_KEK_Vn`** với `IV` 12 byte ngẫu nhiên + `AAD` gắn `keyVersion\|userId\|table\|recordId` | **Chỉ giải mã trong RAM Worker** nếu `permission_scope` cho phép, bọc `<untrusted_data>`, cắt ngắn & ẩn PII; **`enc_refresh_token` KHÔNG BAO GIỜ gửi cho Gemini** |
| **3. Operational Metadata** | `user_id`, `device_id`, `status`, `start_at`, `end_at`, `expires_at`, `vault_generation`, `source_version`, `idempotency_key`, `budget_policies`, `budget_reservations`, `usage_ledger`, `sync_metadata`, `sync_tombstones` (chỉ ID/hash, không tiêu đề) | Plaintext có kiểm soát để truy vấn trong `<10ms CPU` và chạy atomic SQL constraints | Chỉ truyền số liệu cần cho ngữ cảnh lập kế hoạch (tuyệt đối không gửi `user_id`/`device_id`/`idempotency_key`) |
| **4. Prohibited from Cloud Sync** | `VaultKey`, `BackupKey`, Vault passphrase/canary/salt, full IndexedDB, file `.json` backup, **toàn bộ `FinanceRecord` (v1 & v2)**, **toàn bộ `JournalEntry` mặc định**, `PersonalProfile.avatarDataUrl` | **0 byte trên Cloud.** Cấm ở cả Client `ProjectionBuilder` và Server Gateway Validator | **TUYỆT ĐỐI KHÔNG BAO GIỜ** |

---

## 3. Thực thi Data Permission Matrix tại 4 lớp (Defense in Depth)

Dựa chuẩn theo [AI-DATA-PERMISSIONS-v1.1.md](file:///d:/MyLife/docs/AI-DATA-PERMISSIONS-v1.1.md), mọi truy cập dữ liệu phải vượt qua đủ **4 lớp kiểm soát độc lập**:

### Lớp 1 — Client `ProjectionBuilder` (PWA, chỉ chạy trong RAM khi Vault unlocked)
- Đọc dữ liệu thông qua các service hiện có (`taskService`, `goalService`, `habitService`, `studyNoteService`, `profileService`) — **không gọi đọc `'finance'` hay `'journal'` từ `EncryptedRepository`**.
- Đối chiếu danh sách `enabledScopes` người dùng đã bật trong `Settings > AI Control Center > Data Permissions`.
- Áp dụng **Field Allowlist** và **Window Limit**:
  - `tasks`: chỉ `id`, `title`, `dueDate`, `completed`, `updatedAt` (tối đa 30 task mở hoặc hoàn thành trong 14 ngày; loại bỏ `notes` trừ khi opt-in).
  - `goals`: chỉ `id`, `title`, `targetDate`, `milestones` (`id`, `title`, `completed`), `updatedAt` (loại bỏ `notes`).
  - `habits`: chỉ `id`, `title`, `activeDays`, cửa sổ `completedDates` 30 ngày gần nhất hoặc tỷ lệ %.
  - `study_notes`: chỉ các note được user đánh dấu opt-in, cắt ngắn theo giới hạn ký tự.
  - `profile`: chỉ `displayName` tùy chọn (hoặc alias), `timezone`; loại bỏ `avatarDataUrl`.

### Lớp 2 — API Gateway (`RequestValidator` & `PermissionGuard`)
- Từ chối ngay mọi route `/v1/finance*`, `/v1/journal*` (`403 PROTECTED_MODULE_FORBIDDEN`).
- Quét đệ quy JSON body bằng `FORBIDDEN_REAL_DATA_KEYS` (`vaultKey`, `backupKey`, `canary`, `financeModelVersion`, `livingOpeningBalance`, `savingsOpeningBalance`, `financeTransaction`, `journalEntry`, `amount`, `refresh_token`, `ciphertext`, ...).
- Kiểm tra bảng `data_permission_grants`: nếu `scope` chưa bật (`granted = 0` hoặc `revoked_at IS NOT NULL`) -> trả `403 PERMISSION_SCOPE_REVOKED`, không ghi xuống D1.

### Lớp 3 — Database Access Layer (`WorkspaceStore`)
- Mọi truy vấn D1 bắt buộc dùng prepared statement có `WHERE user_id = ?` lấy từ JWT claims đã xác thực (`authenticatePopRequest`).
- Trước khi giải mã `AES-256-GCM`, xác minh `AAD` gắn đúng `user_id` của phiên đang gọi -> ngăn hoàn toàn lỗi logic trộn dữ liệu giữa hai user.
- Khi có yêu cầu thu hồi quyền (`POST /v1/permissions/revoke`): cập nhật `data_permission_grants.revoked_at`, hủy các `job_queue` đang chờ thuộc scope đó, và xóa bản ghi tương ứng trong D1 (`context_profiles`, `calendar_projections`, `ai_memories`, `progress_snapshots`).

### Lớp 4 — AI Context Builder (Agent-Scoped Least Privilege)
Mỗi Agent chỉ được lắp ráp đúng tập trường tối thiểu phục vụ vai trò của mình trước khi gọi `AIProvider`:

| Agent | Dữ liệu được phép đọc (khi scope đã bật) | Dữ liệu BỊ CẤM đọc dù đã sync |
|---|---|---|
| **Quest Master** | `focusGoals`, `tasks` mở, `goals` tiến độ, `calendar` busy slots + tiêu đề rút gọn, `quest_workspace` active | `study_notes` nội dung đầy đủ, `ai_memories` ngoài scope `quest/life`, Finance, Journal |
| **Study Agent** | `studySubjects`, `study_notes` đã opt-in (bọc `<untrusted_study_data>`), `goals` học tập, `calendar` busy slots | Chi tiết `tft_agent` drills, Finance, Journal |
| **TFT Agent** | `tftFocusAreas`, `progress_snapshots.tftDrillStats`, `calendar` busy slots | `study_notes`, `tasks` công việc ngoài TFT, Finance, Journal |
| **Life Agent** | `dailyStudyWindow`, `habits` tỷ lệ tuần, `goals`, `calendar` busy slots | Chi tiết nội dung `study_notes`, Finance, Journal |
| **Review Agent** | `progress_snapshots` tổng hợp, số đếm hoàn thành/từ chối của `quest_workspace`, `ai_memories` | Raw `calendar` descriptions, raw `study_notes`, Finance, Journal |

---

## 4. Tích hợp Background Agent & Hành vi trong các tình huống biên

1. **Khi PWA đóng, Agent đọc được gì?**
   - Chỉ đọc được **bản chiếu gần nhất đã đồng bộ lên D1** (kèm `sync_metadata.last_projection_rev` và `last_local_sync_at`).
   - Không có kết nối tới IndexedDB `mylife_db` trên iPhone, không có `VaultKey`, không nhìn thấy các sửa đổi offline vừa tạo trên điện thoại.
2. **Dữ liệu mới ở Local chưa sync được xử lý thế nào?**
   - Ngay khi người dùng mở PWA và mở khóa Vault, PWA chạy chu trình **`Push Projection First -> Then Pull Cloud Proposals`**:
     - Đẩy `SyncEnvelope` chứa `lastLocalRev` mới nhất lên Cloud trước khi kéo Quest mới.
     - Nếu `job_queue` có kết quả sinh ra dựa trên `source_version` cũ hơn dữ liệu mới ở Local, bước `SyncValidator` ở client sẽ phát hiện sai lệch phiên bản (`stale_input_version`) và giữ bản Local nguyên vẹn.
3. **Job đang chạy khi quyền bị thu hồi (Mid-flight Revocation):**
   - Áp dụng đúng mẫu *Mid-Flight Guard* đã kiểm chứng cho Emergency Stop ở Phase AI-1.1: trước bước commit `quest_workspace` / `ai_memories` / `action_logs`, Job Runner đọc lại `data_permission_grants` và `agent_state`. Nếu bất kỳ scope đầu vào nào có `revoked_at IS NOT NULL`, **hủy toàn bộ output AI**, chuyển job sang `'deferred'` với `error_code = 'PERMISSION_REVOKED_MID_FLIGHT'`, và xóa dữ liệu thuộc scope đó.
4. **Job tạo Quest trùng hoặc có kết quả cũ hơn dữ liệu hiện tại:**
   - **Tạo trùng trên Cloud:** Bị chặn bởi `UNIQUE(user_id, idempotency_key)` trên `job_queue` và `quest_workspace`.
   - **Tạo trùng khi Sync về Local:** Bị chặn bởi bảng ánh xạ `ai_quest_sync_map` trong Local Vault hoặc kiểm tra trùng `cloudQuestId` / `idempotencyKey`.
   - **Kết quả cũ hơn dữ liệu hiện tại:** Bị chặn bởi CAS (`expectedGeneration` + `expectedEnvelopeUpdatedAt` + `baseLocalUpdatedAt`) — không ghi đè bản ghi Local mới hơn, đưa vào trạng thái `conflict_preserved_local`.

---

## 5. Chi phí & Khả năng mở rộng (0 VND Hard Baseline)

### 5.1. Quota Cloudflare Workers Free & D1 Free vs Nhu cầu AI-2
| Tài nguyên | Giới hạn Free Tier (kiểm tra `2026-12-12`) | Ước tính AI-2 Normal Usage (~1 user, sync 3–5 lần/ngày + 13 AI jobs/ngày) | Hệ số an toàn |
|---|---|---|---|
| **Cloudflare Workers Requests** | `100.000` req/ngày | `~200–400` req/ngày (bao gồm auth, sync, pull, cron) | `< 0.5%` quota ngày |
| **Cloudflare Workers CPU** | `10ms` CPU / invocation | `~1–4ms` / request (WebCrypto HKDF + AES-GCM native + SQL đơn giản) | Cần giữ batch `<= 25` records/request |
| **Cloudflare D1 Reads** | `5.000.000` rows/ngày | `~10.000–25.000` rows/ngày | `< 0.5%` quota ngày |
| **Cloudflare D1 Writes** | `100.000` rows/ngày | `~500–2.000` rows/ngày | `< 2%` quota ngày |
| **Cloudflare D1 Storage** | `5 GB` tài khoản (`500 MB`/DB) | `< 10–30 MB` (nhờ TTL tự động xóa lịch >30d, job >14d, log >90d) | `< 6%` của 500 MB |
| **Cron Triggers Free** | `3` cron / Worker | `3` cron (15–30m dispatch, daily cleanup, weekly review) | `100%` vừa đủ 3 slot |
| **Netlify Hosting (`credit-free`)** | `300` credits/tháng | Tĩnh hoàn toàn (`dist/`), không dùng Netlify Functions | **0 VND** |

### 5.2. Degradation & Hard Budget `<= 50.000 VND/tháng`
- **Không dùng dịch vụ trả phí trong thiết kế mặc định** (`paid_api_locked = 1` ở AI-2 trừ khi người dùng bật và phê duyệt riêng ở giai đoạn sử dụng AI thật; tuyệt đối không tự bật billing/nạp tiền/nâng cấp gói).
- **Nếu vượt quota D1/Workers Free (trả HTTP `429`/`503`):** Gateway ngắt gọn, **không tự nâng cấp Workers Paid**; PWA bắt lỗi sync im lặng hoặc hiện trạng thái "Cloud AI tạm gián đoạn" và tiếp tục chạy **100% Local-Only trên `mylife_db`**.
- **Nếu `CPU > 10ms` khi Sync quá nhiều records cùng lúc:** Giới hạn `SyncEnvelope` tối đa **`25` items / request** (phân trang từ client) và mã hóa/giải mã tuần tự nhỏ gọn.
- **Nếu `budget_policies` thiếu hoặc `billing_mode = 'billing_unverified'`:** **Fail Closed** — từ chối mọi cuộc gọi AI có khả năng phát sinh phí.

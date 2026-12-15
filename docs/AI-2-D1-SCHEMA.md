# MyLife — Phase AI-2: Cloudflare D1 Schema Design

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Database Engine:** Cloudflare D1 (SQLite serverless, Free Tier: `500 MB/DB`, `5M` reads/day, `100k` writes/day)
- **Migration Baseline:** Kế thừa trực tiếp [0001_ai_gateway_init.sql](file:///d:/MyLife/ai-gateway/migrations/0001_ai_gateway_init.sql) & [0002_security_and_budget_hardening.sql](file:///d:/MyLife/ai-gateway/migrations/0002_security_and_budget_hardening.sql); tài liệu này định nghĩa schema mục tiêu để viết `0003_cloud_workspace_v2.sql` ở pha triển khai AI-2.
- **Date:** `2026-12-12`

---

## 1. Quy ước thiết kế D1 & Foreign Keys

1. **D1 Foreign Key Semantics:** Trong Cloudflare D1/SQLite, mọi migration và query xóa vẫn phải tôn trọng thứ tự phụ thuộc tường minh (hoặc dùng `db.batch([...])` từ bảng con lên bảng cha) thay vì chỉ phó mặc `ON DELETE CASCADE`, để đảm bảo nhất quán trên cả local Miniflare lẫn remote D1.
2. **Isolation Key:** Mọi bảng dữ liệu người dùng đều có cột `user_id TEXT NOT NULL`.
3. **Envelope Encryption Columns:** Mọi bảng chứa dữ liệu cá nhân đều dùng bộ ba cột chuẩn `(key_version INTEGER NOT NULL, iv TEXT NOT NULL, enc_* TEXT NOT NULL)` với `HKDF-SHA-256` + `AES-256-GCM` + `AAD = "v1|" || key_version || "|" || user_id || "|" || table_name || "|" || record_id`.

---

## 2. Sơ đồ quan hệ tổng quát (Entity Relationship)

```
users (user_id PK)
 ├──< pairing_codes (user_id FK)
 ├──< devices (device_id PK, user_id FK) ──< auth_nonces (device_id FK)
 ├──< data_permission_grants (user_id FK, scope_key)
 ├──< context_profiles (user_id FK)
 ├──< calendar_connections (connection_id PK, user_id FK) ──< calendar_projections (connection_id FK)
 ├──< quest_workspace (quest_id PK, user_id FK, source_job_id FK)
 ├──< progress_snapshots (snapshot_id PK, user_id FK)
 ├──< ai_memories (memory_id PK, user_id FK)
 ├──< agent_state (user_id FK, agent_key)
 ├──< budget_policies (user_id FK) ──< budget_reservations (user_id FK, job_id FK)
 ├──< job_queue (job_id PK, user_id FK) ──< usage_ledger / action_logs (job_id FK)
 ├──< sync_metadata (user_id FK, device_id FK)
 ├──< sync_tombstones (user_id FK, entity_type, local_id)
 └──< security_audit_logs (user_id, device_id)
```

---

## 3. Đặc tả chi tiết từng bảng

### 3.1. `users` *(Mới ở AI-2 — Root Owner)*
- **Mục đích:** Mỏ neo cô lập danh tính tối thiểu (không lưu email, mật khẩu hay PII).
- **Columns:**
  - `user_id TEXT PRIMARY KEY` (UUID server-generated `usr_<uuid>`)
  - `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleting'))`
  - `created_at TEXT NOT NULL`
  - `updated_at TEXT NOT NULL`
- **Indexes:** PK trên `user_id`.
- **TTL / Retention:** Vĩnh viễn cho tới khi người dùng bấm `Delete Cloud Workspace`.
- **Encryption:** Không chứa PII -> Plaintext operational.

### 3.2. `pairing_codes`, `devices`, `auth_nonces`, `rate_limits` *(Đã có ở `0001`)*
- Giữ nguyên cấu trúc đã audit ở Phase AI-1.1 (`code_hash PK`, `device_id PK`, `(device_id, nonce) PK`, `bucket_key PK`).
- **Bổ sung ở `0003`:** Liên kết logic `devices.user_id -> users.user_id` (tạo user record khi cấp pairing code); thêm cột `push_endpoint_enc TEXT NULL` hoặc bảng `push_subscriptions` riêng ở AI-6.
- **TTL / Retention:**
  - `pairing_codes`: `expires_at` (`5` phút), Cron dọn bản ghi cũ `> 24 giờ`.
  - `auth_nonces`: `expires_at` (`120` giây), tự dọn theo `device_id` khi auth + Cron dọn hàng ngày.
  - `devices`: giữ cho tới khi user xóa/dọn thiết bị cũ (`revoked_at > 90 ngày`).

### 3.3. `data_permission_grants` *(Mới ở AI-2 — Nguồn kiểm soát quyền 11 nhóm)*
- **Mục đích:** Lưu chính sách cho phép/thu hồi từng scope dữ liệu của user ở server.
- **Columns:**
  - `user_id TEXT NOT NULL` (FK -> `users(user_id)`)
  - `scope_key TEXT NOT NULL CHECK (scope_key IN ('profile','calendar','tasks','goals','habits','study_notes','tft','progress','memory'))` *(Lưu ý: `'finance'` và `'journal'` **cố tình loại khỏi CHECK constraint** ở cấp DB nhằm khóa cứng!)*
  - `granted INTEGER NOT NULL DEFAULT 0 CHECK (granted IN (0, 1))`
  - `allow_send_to_gemini INTEGER NOT NULL DEFAULT 0 CHECK (allow_send_to_gemini IN (0, 1))`
  - `grant_version INTEGER NOT NULL DEFAULT 1`
  - `granted_at TEXT`
  - `revoked_at TEXT`
  - `updated_at TEXT NOT NULL`
- **Primary Key:** `(user_id, scope_key)`
- **Indexes:** `idx_perm_user_active ON data_permission_grants (user_id, granted, revoked_at)`
- **TTL / Retention:** Tới khi `Delete Cloud Workspace`.
- **Encryption:** Operational flags only (không chứa nội dung cá nhân).

### 3.4. `context_profiles` *(Mới ở AI-2 — Thay thế dần `synthetic_contexts` ở dữ liệu thật; giữ `synthetic_contexts` cho lab)*
- **Mục đích:** Bản chiếu Context Profile của người dùng (`focusGoals`, `studySubjects`, `tftFocusAreas`, `dailyStudyWindow`, `constraints`).
- **Columns:**
  - `context_id TEXT PRIMARY KEY` (`ctx_<user_id>`)
  - `user_id TEXT NOT NULL UNIQUE` (FK -> `users(user_id)`)
  - `is_synthetic INTEGER NOT NULL DEFAULT 0 CHECK (is_synthetic IN (0, 1))`
  - `key_version INTEGER NOT NULL`
  - `iv TEXT NOT NULL`
  - `enc_profile TEXT NOT NULL`
  - `timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'`
  - `source_revision INTEGER NOT NULL`
  - `vault_generation INTEGER NOT NULL`
  - `updated_at TEXT NOT NULL`
- **Indexes:** `idx_context_profiles_user ON context_profiles (user_id, updated_at)`
- **TTL / Retention:** Ghi đè phiên bản mới nhất; xóa tức thì khi thu hồi `'profile'` hoặc `Delete Cloud Workspace`.
- **Encryption:** **`enc_profile` BẮT BUỘC `AES-256-GCM`** (`AAD` table `'context_profiles'`).

### 3.5. `calendar_connections` & `calendar_projections` *(Schema đặt chỗ AI-2 cho AI-6, chưa bật OAuth ở AI-2)*
- **`calendar_connections`:**
  - `connection_id TEXT PRIMARY KEY`
  - `user_id TEXT NOT NULL` (FK -> `users(user_id)`)
  - `provider TEXT NOT NULL DEFAULT 'google'`
  - `calendar_id TEXT NOT NULL DEFAULT 'primary'`
  - `scope TEXT NOT NULL`
  - `status TEXT NOT NULL CHECK (status IN ('disconnected', 'connected', 'needs_reconnect', 'revoked'))`
  - `key_version INTEGER NOT NULL`
  - `iv TEXT NOT NULL`
  - `enc_tokens TEXT NOT NULL` *(chứa encrypted `refresh_token`, không chứa trong cột khác)*
  - `sync_token TEXT`
  - `last_synced_at TEXT`
  - `updated_at TEXT NOT NULL`
  - `UNIQUE (user_id, provider, calendar_id)`
- **`calendar_projections`:**
  - `projection_id TEXT PRIMARY KEY`
  - `user_id TEXT NOT NULL` (FK -> `users(user_id)`)
  - `connection_id TEXT NOT NULL` (FK -> `calendar_connections(connection_id)`)
  - `external_event_id TEXT NOT NULL`
  - `start_at TEXT NOT NULL` (ISO-8601 UTC để check conflict)
  - `end_at TEXT NOT NULL`
  - `is_all_day INTEGER NOT NULL DEFAULT 0 CHECK (is_all_day IN (0, 1))`
  - `event_status TEXT NOT NULL CHECK (event_status IN ('confirmed', 'tentative', 'cancelled'))`
  - `key_version INTEGER NOT NULL`
  - `iv TEXT NOT NULL`
  - `enc_payload TEXT NOT NULL` *(title rút gọn <= 120 chars; không lưu description/attendees mặc định)*
  - `expires_at TEXT NOT NULL` *(Retention: tối đa `end_at + 30 ngày`)*
  - `updated_at TEXT NOT NULL`
  - `UNIQUE (user_id, connection_id, external_event_id)`
  - `INDEX idx_cal_proj_window ON calendar_projections (user_id, start_at, end_at)`
  - `INDEX idx_cal_proj_expires ON calendar_projections (expires_at)`

### 3.6. `quest_workspace` *(Mới ở AI-2)*
- **Mục đích:** Quản lý Quest/Task do AI tạo hoặc điều chỉnh, đồng bộ hai chiều có kiểm soát với Local Vault.
- **Columns:**
  - `quest_id TEXT PRIMARY KEY` (`qst_<uuid_or_hash>`)
  - `user_id TEXT NOT NULL` (FK -> `users(user_id)`)
  - `source_job_id TEXT` (FK -> `job_queue(job_id)`)
  - `idempotency_key TEXT NOT NULL`
  - `agent_source TEXT NOT NULL`
  - `category TEXT NOT NULL CHECK (category IN ('study', 'tft', 'life'))`
  - `difficulty TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard'))`
  - `est_minutes INTEGER NOT NULL`
  - `suggested_deadline TEXT`
  - `goal_ref_id TEXT`
  - `local_record_id TEXT` *(ID tương ứng sau khi đưa vào Vault, ví dụ `tsk_...`)*
  - `vault_generation INTEGER NOT NULL`
  - `base_local_updated_at TEXT` *(timestamp Local record lúc AI lập kế hoạch, phục vụ check conflict)*
  - `status TEXT NOT NULL CHECK (status IN ('proposed', 'active', 'synced_to_local', 'rejected', 'done', 'conflict_preserved_local'))`
  - `sync_status TEXT NOT NULL CHECK (sync_status IN ('pending_pull', 'synced', 'conflict', 'rejected_deleted_locally'))`
  - `cloud_seq INTEGER NOT NULL` *(tăng đơn điệu theo user để pull incremental)*
  - `key_version INTEGER NOT NULL`
  - `iv TEXT NOT NULL`
  - `enc_details TEXT NOT NULL` *(JSON: `title`, `description`, `creationReason`, `rewardRef`, `inputVersion`)*
  - `expires_at TEXT` *(Quest `done/rejected` tự dọn sau `90 ngày`)*
  - `created_at TEXT NOT NULL`
  - `updated_at TEXT NOT NULL`
- **Constraints & Indexes:**
  - `UNIQUE (user_id, idempotency_key)`
  - `UNIQUE (user_id, cloud_seq)`
  - `INDEX idx_quest_pull ON quest_workspace (user_id, sync_status, cloud_seq)`
  - `INDEX idx_quest_expires ON quest_workspace (expires_at)`
- **Encryption:** `enc_details` bắt buộc `AES-256-GCM`.

### 3.7. `progress_snapshots` *(Mới ở AI-2)*
- **Columns:** `snapshot_id TEXT PK`, `user_id TEXT NOT NULL`, `snapshot_date TEXT NOT NULL` (YYYY-MM-DD local), `source_revision INTEGER NOT NULL`, `vault_generation INTEGER NOT NULL`, `key_version INTEGER NOT NULL`, `iv TEXT NOT NULL`, `enc_metrics TEXT NOT NULL`, `expires_at TEXT NOT NULL` (`+180 ngày`), `created_at TEXT NOT NULL`.
- **Unique & Indexes:** `UNIQUE (user_id, snapshot_date)`, `INDEX idx_progress_expires ON progress_snapshots (expires_at)`.
- **Encryption:** `enc_metrics` bắt buộc `AES-256-GCM`.

### 3.8. `ai_memories` *(Mới ở AI-2)*
- **Columns:**
  - `memory_id TEXT PRIMARY KEY`
  - `user_id TEXT NOT NULL` (FK -> `users(user_id)`)
  - `scope TEXT NOT NULL` (`general | study | tft | life | quest`)
  - `source_type TEXT NOT NULL CHECK (source_type IN ('user_confirmed', 'inferred', 'ephemeral'))`
  - `confidence REAL NOT NULL CHECK (confidence >= 0.0 AND confidence <= 1.0)`
  - `key_version INTEGER NOT NULL`
  - `iv TEXT NOT NULL`
  - `enc_content TEXT NOT NULL` *(JSON: `content`, `originRef`)*
  - `expires_at TEXT` *(`ephemeral`: +14–30 ngày; `user_confirmed`: NULL)*
  - `created_at TEXT NOT NULL`
  - `updated_at TEXT NOT NULL`
- **Indexes:** `idx_memories_user_scope ON ai_memories (user_id, scope, source_type)`, `idx_memories_expires ON ai_memories (expires_at)`.
- **Encryption:** `enc_content` bắt buộc `AES-256-GCM`.

### 3.9. `sync_metadata` & `sync_tombstones` *(Mới ở AI-2)*
- **`sync_metadata`:**
  - `user_id TEXT NOT NULL`
  - `device_id TEXT NOT NULL` (FK -> `devices(device_id)`)
  - `sync_epoch INTEGER NOT NULL DEFAULT 1` *(tăng khi `vault_generation` đổi)*
  - `vault_generation INTEGER NOT NULL DEFAULT 1`
  - `last_projection_rev INTEGER NOT NULL DEFAULT 0`
  - `last_cloud_seq_pulled INTEGER NOT NULL DEFAULT 0`
  - `last_local_sync_at TEXT`
  - `last_cloud_pull_at TEXT`
  - `updated_at TEXT NOT NULL`
  - `PRIMARY KEY (user_id, device_id)`
- **`sync_tombstones`:**
  - `user_id TEXT NOT NULL`
  - `entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'goal', 'quest', 'study_note'))`
  - `local_id TEXT NOT NULL`
  - `deleted_at_local TEXT NOT NULL`
  - `expires_at TEXT NOT NULL` *(TTL `90 ngày`)*
  - `PRIMARY KEY (user_id, entity_type, local_id)`

### 3.10. Mở rộng bảng AI-1 (`job_queue`, `action_logs`, `agent_state`, `budget_policies`, `budget_reservations`, `usage_ledger`, `security_audit_logs`)
- **`job_queue`:** Giữ nguyên cấu trúc `0001`, bổ sung ở `0003`:
  - `base_projection_rev INTEGER NOT NULL DEFAULT 0`
  - `vault_generation INTEGER NOT NULL DEFAULT 1`
  - `expires_at TEXT` (`completed`: +14 ngày, `failed_dlq`: +30 ngày)
- **`action_logs`:** Giữ `0001`, bổ sung `expires_at TEXT` (+90 ngày).
- **`budget_policies` / `budget_reservations` / `usage_ledger` / `agent_state`:** Giữ nguyên toàn bộ thiết kế đã kiểm toán ở AI-1.1 (`0001` + `0002`).

---

## 4. Quy trình xóa dữ liệu theo `device_id` và `user_id`

### 4.1. Thu hồi & xóa theo `device_id`
1. `UPDATE devices SET status = 'revoked', token_version = token_version + 1, revoked_at = ? WHERE device_id = ? AND user_id = ?`
2. `DELETE FROM auth_nonces WHERE device_id = ?`
3. `DELETE FROM sync_metadata WHERE device_id = ? AND user_id = ?`
4. Ghi `security_audit_logs` (`event_type = 'device_revoked'`). *(Dữ liệu `context_profiles` / `quest_workspace` của `user_id` vẫn giữ cho các thiết bị khác của cùng user).*

### 4.2. Xóa toàn bộ Cloud Workspace theo `user_id` (`Delete Cloud Workspace`)
Thực thi tuần tự trong `db.batch([...])` (mỗi bảng lọc `WHERE user_id = ?`, không đụng Local Vault trên thiết bị):
1. Xóa bảng lá phụ thuộc: `auth_nonces` (theo `device_id IN (...)`), `budget_reservations`, `action_logs`, `calendar_projections`, `quest_workspace`, `sync_tombstones`, `sync_metadata`.
2. Xóa bảng ngữ cảnh & queue: `job_queue`, `progress_snapshots`, `ai_memories`, `context_profiles`, `synthetic_contexts`, `calendar_connections`.
3. Xóa cấu hình & định danh: `data_permission_grants`, `agent_state`, `budget_policies`, `pairing_codes`, `devices` (giữ `usage_ledger` ẩn danh hoặc xóa theo yêu cầu GDPR-style cá nhân; giữ tối thiểu `security_audit_logs` chỉ ghi mã sự kiện `'workspace_deleted'` không chứa dữ liệu cá nhân).
4. Đánh dấu/xóa `users`.
5. Nếu trước đó có `calendar_connections`, bắt buộc gọi Google `oauth2/revoke` **trước bước xóa DB** để token không bị mồ côi.

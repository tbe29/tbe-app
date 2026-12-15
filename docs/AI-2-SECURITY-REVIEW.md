# MyLife — Phase AI-2: Cloud Workspace Security Review

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Review Scope:** Thiết kế kiến trúc AI-2 (`AI-2-CLOUD-WORKSPACE-DESIGN.md`, `AI-2-D1-SCHEMA.md`, `AI-2-SYNC-PROTOCOL.md`, `AI-2-MIGRATION-AND-RECOVERY.md`) đối chiếu với chuẩn `v1.1` và kết quả kiểm toán `AI-1.1`.
- **Date:** `2026-12-12`

---

## 1. Kiểm tra 9 trụ cột bảo mật (Section 5 Compliance)

| # | Trụ cột bảo mật | Thiết kế AI-2 | Đánh giá tuân thủ |
|---|---|---|---|
| **1** | **Device Revocation** | `devices.status = 'revoked'` + tăng `token_version`; Gateway kiểm tra D1 trực tiếp cho mọi request PoP (kể cả JWT còn hạn 15 phút); xóa `auth_nonces` & `sync_metadata` gắn `device_id`. Có thể thu hồi từ thiết bị thứ hai hoặc Wrangler D1 CLI. | **Đạt (kế thừa AI-1.1)** |
| **2** | **Data Encryption (Cloud D1)** | Toàn bộ payload cá nhân (`context_profiles`, `calendar_projections`, `quest_workspace.enc_details`, `progress_snapshots`, `ai_memories`, `action_logs`, `job_queue.enc_*`, `calendar_connections.enc_tokens`) mã hóa **AES-256-GCM** bằng `HKDF-SHA-256` dẫn xuất từ `CLOUD_DATA_KEK_Vn` với `IV` 12 byte ngẫu nhiên + `AAD = "v1\|key_version\|user_id\|table\|record_id"`. | **Đạt** |
| **3** | **Key Rotation (`CLOUD_DATA_KEK`)** | Keyring hỗ trợ đa phiên bản (`key_version`). Khi xoay `V1 -> V2`: dữ liệu mới dùng `V2`; Cron bảo trì (batch <= 20 rows để <10ms CPU) re-encrypt bản ghi cũ `V1 -> V2` bằng `reEncryptCloudEnvelope()`; chỉ gỡ `V1` khi count(`key_version = 1`) = 0. | **Đạt (cần đổi `resolveKekKeyring` đọc động thay vì chỉ V1/V2 ở code AI-2)** |
| **4** | **User Isolation** | Root table `users(user_id)`; mọi SQL query bắt buộc `WHERE user_id = ?` lấy từ JWT claims; HKDF salt = `user_id` & AAD chứa `user_id`; cặp thiết bị khác user trả `404` (chống IDOR). | **Đạt** |
| **5** | **Backup / Recovery Cloud Projection** | `wrangler d1 export` chỉ chứa operational metadata + ciphertexts; tách rời hoàn toàn khỏi `VaultKey`, `BackupKey`, và `CLOUD_DATA_KEK`. Nếu mất dữ liệu Cloud hoặc mất KEK -> xóa & tái tạo Projection từ Local Vault (`source of truth`). | **Đạt** |
| **6** | **Data Deletion** | `sync_tombstones` ngăn hồi sinh bản ghi đã xóa ở Local; `POST /v1/permissions/revoke` xóa theo scope; `POST /v1/workspace/delete` thu hồi Google OAuth + xóa batch toàn bộ bảng theo `user_id`. | **Đạt** |
| **7** | **Session Expiry & Anti-Replay** | Short-lived HS256 JWT (`15` phút, check `alg`, `typ`, `iss`, `aud`, `exp`); ECDSA P-256 PoP ký `method + pathWithQuery + sha256(body) + ts + nonce` với `±60s` window và unique `(device_id, nonce)`. | **Đạt (kế thừa AI-1.1)** |
| **8** | **Audit Log** | `security_audit_logs` ghi sự kiện auth, revocation, prompt injection quarantine, permission change, emergency stop, workspace delete; chỉ lưu `reason_code` và IDs — **tuyệt đối không log plaintext nội dung cá nhân, JWT, API key hay `CLOUD_DATA_KEK`**. | **Đạt** |
| **9** | **Tách biệt khóa Vault & Backup** | Không gửi `VaultKey`, `BackupKey`, passphrase, `canary` lên Gateway/D1; không tái sử dụng khóa Vault để mã hóa D1; client keypair `ECDSA P-256` (`mylife_ai_device_auth`) cô lập hoàn toàn với `mylife_db`. | **Đạt tuyệt đối** |

---

## 2. Rà soát đa lớp bảo vệ Finance & Journal

- **Lớp 1 (Client `ProjectionBuilder`):** Allowlist cứng chỉ đọc `tasks`, `goals`, `habits`, `study_notes` (opt-in), `profile`; **không import `financeService` hay `journalService`**.
- **Lớp 2 (API Gateway):** Khóa route `/v1/finance*` & `/v1/journal*` (`403`); bộ lọc `FORBIDDEN_REAL_DATA_KEYS` quét đệ quy mọi JSON input.
- **Lớp 3 (Cloudflare D1 Schema):** `CHECK (scope_key IN ('profile','calendar','tasks','goals','habits','study_notes','tft','progress','memory'))` trên `data_permission_grants` loại bỏ vật lý `'finance'` và `'journal'` ở tầng DB.
- **Lớp 4 (AI Context Builder):** Không có template prompt hoặc tool nào đọc dữ liệu tài chính / nhật ký.

---

## 3. Incident Response Playbook (Xử lý sự cố)

| Kịch bản sự cố | Dấu hiệu phát hiện | Hành động tức thì (Containment) | Khắc phục & Phục hồi (Recovery) |
|---|---|---|---|
| **S1. Lộ `GEMINI_API_KEY` hoặc cảnh báo gọi bất thường** | Usage tăng đột biến / nghi ngờ lộ secret | Thu hồi key trên AI Studio -> bật `agent_state.mode = 'emergency_stop'` -> xác minh `paid_api_locked = 1` / Auto-Reload OFF | Tạo key mới trong Worker Secrets; đối soát `usage_ledger`; giữ trần cứng <= 50k VND |
| **S2. Lộ dump D1 hoặc nghi ngờ lộ `CLOUD_DATA_KEK`** | Cảnh báo truy cập trái phép hoặc rò rỉ DB | Đặt Gateway vào `safe_mode` / tắt route AI -> thu hồi OAuth Google Calendar (nếu có) | Rotate sang `CLOUD_DATA_KEK` mới hoặc chạy `Delete Cloud Workspace`, re-sync sạch từ Local Vault |
| **S3. Mất thiết bị (iPhone/Laptop)** | Người dùng báo mất máy | Thu hồi `device_id` qua thiết bị còn lại hoặc Wrangler D1 CLI (`status = 'revoked'`) | Xoay `GATEWAY_JWT_SECRET` nếu máy bị mất đang mở phiên; Local Vault trên máy mất vẫn bảo vệ bởi `LockGuard` + AES-GCM + PBKDF2 600k |
| **S4. Prompt Injection vượt lọt vào đề xuất Quest** | `Action Guard` chặn hàng loạt hoặc user thấy Quest lạ | Bật `safe_mode` (chỉ đọc, khóa tạo Quest mới) -> chặn nguồn event/note gây lỗi (`untrusted_quarantined`) | Đánh dấu `rejected` toàn bộ Quest từ job nghi ngờ; kiểm tra `action_logs` |
| **S5. Nghi ngờ lỗi logic ghi sai Local Vault khi Sync** | `MutationConflictError` bất thường hoặc Quest sai | Bật feature flag `AI_HUB_ENABLED = false` đưa PWA về Local-Only ngay lập tức | Dữ liệu Vault gốc vẫn có **Backup Milestone 0.5** & **atomic generation**; khôi phục sạch không mất lịch sử cũ |

---

## 4. Điểm lưu ý trước khi viết code AI-2

1. **Keyring động cho `CLOUD_DATA_KEK`:** Khi triển khai AI-2, nâng cấp `resolveKekKeyring()` trong `envelopeCrypto.ts` để hỗ trợ không giới hạn số phiên bản key (`V1..Vn`) thay vì chỉ 2 biến `V1`/`V2`.
2. **Làm sạch bảng `security_audit_logs` & `usage_ledger` theo TTL:** Cần xác định rõ ở bước triển khai AI-2 liệu người dùng muốn xóa cả `usage_ledger` khi `Delete Cloud Workspace` hay giữ lại con số tổng chi tiêu ẩn danh phục vụ Cost Governor tháng đó (khuyến nghị giữ **chỉ tổng số VND chi tiêu trong tháng hiện tại theo hash user** nếu dùng gói có chi phí, hoặc xóa sạch hoàn toàn ở chế độ `0 VND`).
3. **Thứ tự push -> pull khi mở app trên mạng yếu iPhone:** Đảm bảo có lock chống sync chồng chéo trên cùng tab (`inFlightSyncPromise`) và kiểm tra `vaultKey` + `activeGeneration` trước mọi lệnh ghi vào `EncryptedRepository`.

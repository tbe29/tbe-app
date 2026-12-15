# MyLife AI Hub & Background Agent — Architecture Specification v1.1

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Version:** `v1.1` (cập nhật từ `v1.0` dựa trên kết quả kiểm toán Phase AI-0)
- **Status:** Design Baseline Only — **Chưa triển khai code, chưa tạo tài nguyên Cloud, chưa bật billing**
- **Last Verified Date:** `2026-12-12`

---

## 1. Mục tiêu & Những thay đổi chính so với v1.0

Tài liệu `v1.1` hoàn thiện các lỗ hổng kỹ thuật và bảo mật đã phát hiện trong Phase AI-0:

1. **Chốt kiến trúc 0 VND cố định:** Sử dụng **Cloudflare Workers Free + Cloudflare D1 Free + Cron Triggers Free** cho Gateway, Cloud Workspace và Background Agent, trong khi giữ nguyên PWA tĩnh trên **Netlify (`credit-free`)**.
2. **Thiết kế cụ thể Cloud Data Encryption (Application-level):** Bảo vệ dữ liệu nhạy cảm ngay trong D1 bằng AES-256-GCM với server-side KEK, tách bạch trường bắt buộc mã hóa và trường metadata cần index cho Scheduler.
3. **Thiết kế cụ thể Device Authentication:** Dùng cặp khóa bất đối xứng **ECDSA P-256 trên thiết bị + Token ngắn hạn + Chống Replay** mà không cần lưu secret dùng chung trong JS trình duyệt.
4. **Làm rõ ranh giới đồng bộ khi PWA đóng:** Agent chỉ thao tác trên bản chiếu (projection) đã đồng bộ gần nhất; mọi xung đột khi PWA mở lại đều ưu tiên bảo toàn **Local Vault (`EncryptedRepository`)**.
5. **Bổ sung giới hạn thực tế của tầng Free:** Không giả định SLA 24/7 hay miễn phí vĩnh viễn; định nghĩa rõ cơ chế degrade an toàn về Local-Only.

---

## 2. Kiến trúc 6 lớp & Giới hạn hạ tầng miễn phí

| Layer | Thành phần | Nền tảng đề xuất (`0 VND`) | Trách nhiệm & Ranh giới |
|---|---|---|---|
| **Layer 1** | MyLife PWA | **Netlify (`credit-free`)** hiện tại | Home + Settings (`AI Control Center` trong Settings sau này), `EncryptedRepository` (IndexedDB AES-GCM), `ProjectionBuilder`, `SyncValidator`. **Không giữ Gemini key hay OAuth secret.** |
| **Layer 2** | Secure AI Gateway | **Cloudflare Workers Free** | Auth thiết bị, rate limit, schema validation, Cost Governor enforcement, giữ Worker Secrets (`GEMINI_API_KEY`, `CLOUD_DATA_KEK`, `GOOGLE_CLIENT_SECRET`, `VAPID_PRIVATE_KEY`). |
| **Layer 3** | Cloud AI Workspace | **Cloudflare D1 Free** (SQLite serverless) | Lưu 9 domain chiếu tối thiểu + bảng `devices`, `calendar_connections`, `usage_ledger`. Tách theo `user_id` + `device_id`. **Không lưu VaultKey, BackupKey, Finance, Journal mặc định.** |
| **Layer 4** | Background Agent | **Cloudflare Cron Triggers Free** + D1 `job_queue` | Event-driven + lịch nền thưa (tối đa 3 cron/Worker). Rule-based engine chạy trước; chỉ gọi AI khi rule thuần không xử lý được. |
| **Layer 5** | AI Provider | **Gemini API** qua `AIProvider` interface | Model routing tách biệt qua adapter; chặn cứng bởi `AI_DATA_MODE` (`synthetic_only` vs `personal_paid`) và Cost Governor. |
| **Layer 6** | External Integrations | Google Calendar API + Web Push (VAPID) | Server-side OAuth Code + PKCE cho Calendar; Web Push chuẩn VAPID cho iOS 16.4+ Home Screen PWA. |

### 2.1. Giới hạn dịch vụ Free & Cơ chế Degrade An toàn

> **Nguyên tắc bắt buộc:** Không giả định các gói Free sẽ miễn phí vĩnh viễn hoặc luôn đạt SLA 24/7.

| Dịch vụ Free | Giới hạn kỹ thuật thực tế | Rủi ro khi chạm ngưỡng | Hành vi Degrade an toàn của MyLife |
|---|---|---|---|
| **Cloudflare Workers Free** | `100.000` req/ngày; **`10ms` CPU time/invocation**; không hỗ trợ container chạy nền liên tục | Request nặng (SDK lớn/JSON khổng lồ) gây lỗi CPU limit (`Error 1102`); hết quota ngày bị chặn tới `00:00 UTC` | Dùng `fetch()` + Web Crypto native (không bundle SDK nặng); chia job theo step nhỏ; nếu lỗi Worker -> PWA vẫn mở Local Vault bình thường, không mất dữ liệu |
| **Cloudflare D1 Free** | `5 GB` tổng storage (`500 MB`/DB); `5M` rows read/ngày; `100k` rows write/ngày | Hết read/write quota trong ngày -> mọi câu SQL bị từ chối đến `00:00 UTC` | Không auto-charge; Worker ghi log lỗi tạm trên response `503`; Cron bỏ qua chu kỳ đến ngày hôm sau |
| **Cloudflare Cron Triggers Free** | Tối đa **3 cron/Worker**; không tự retry nếu cron thất bại | Mất một chu kỳ quét nếu Workers sự cố tạm thời | Không dùng Cloudflare Queues Free làm nguồn duy nhất (retention chỉ `24h`); dùng bảng `job_queue` trong D1 để chu kỳ Cron tiếp theo tự nhặt lại |
| **Netlify (`credit-free`)** | `300` credits/tháng (account hiện tại tạo `2026-10-23`, không gắn thẻ) | Hết 300 credits -> **dừng cứng toàn bộ site** đến kỳ mới | Chỉ dùng Netlify host file tĩnh `dist/` (không dùng Netlify Functions/Scheduled Functions); dự phòng có thể chuyển static host sang Cloudflare Pages (`0 VND`) nếu cần |
| **Gemini API Free Tier** | Giới hạn RPM/TPM/RPD theo project; **dữ liệu có thể dùng train/review ngoài EEA/UK/CH** | Bị `429` khi gọi dồn; lộ riêng tư nếu gửi dữ liệu thật | **Cấm gửi dữ liệu cá nhân thật lên Free Tier**; chỉ dùng cho dev/test với dữ liệu giả lập (`synthetic_only`); khi `429` -> dừng retry, không tự chuyển sang Paid |

*(Ghi chú: Không đưa Workers Paid `$5/tháng`, Supabase Pro `$25/tháng` hay Netlify trả phí vào thiết kế mặc định).*

---

## 3. Bảo vệ dữ liệu Cloud & Application-Level Encryption

### 3.1. Phân tách dữ liệu cần mã hóa vs dữ liệu điều phối trong D1

| Bảng / Domain trong D1 | Trường lưu **MÃ HÓA AES-256-GCM** (`enc_*`) | Trường lưu dạng **Plaintext cấu trúc tối thiểu** (phục vụ SQL index / Scheduler / Guard) | Lý do thiết kế |
|---|---|---|---|
| `calendar_connections` | `enc_refresh_token`, `enc_access_token_cache` (nếu cần) | `connection_id`, `user_id`, `calendar_id`, `scope`, `status`, `token_expires_at`, `sync_token`, `updated_at` | Refresh token là bí mật cao nhất; không bao giờ lộ ngay cả khi dump DB |
| `calendar_projections` | `enc_payload` (`title`, `description`, `location`, `organizer_hint`) | `user_id`, `event_id`, `calendar_id`, `start_at`, `end_at`, `is_all_day`, `status`, `expires_at` | Cron/Rule Engine kiểm tra trùng giờ bằng `start_at`/`end_at` ở SQL mà không cần giải mã toàn bảng; tiêu đề/mô tả lịch được bảo vệ |
| `context_profiles` | `enc_profile` (`focusGoals`, `studySubjects`, `tftFocusAreas`, `constraints`) | `user_id`, `timezone`, `schema_version`, `source_version`, `updated_at` | Mục tiêu & thói quen cá nhân được bảo vệ ở tầng lưu trữ |
| `quest_workspace` | `enc_details` (`title`, `description`, `creation_reason`, `notes`) | `quest_id`, `user_id`, `category`, `difficulty`, `est_minutes`, `due_at`, `goal_ref_id`, `status`, `sync_status`, `input_version`, `idempotency_key`, `updated_at` | PWA kéo về kiểm tra `sync_status`, `updated_at`, `idempotency_key` nhanh; nội dung mô tả được mã hóa |
| `progress_snapshots` | `enc_metrics` (`habitCompletionRates`, `goalProgressPct`, `tftDrillStats`, `rpgXpSummary`) | `snapshot_id`, `user_id`, `snapshot_date`, `source_version`, `created_at` | Chỉ chứa số liệu tổng hợp; mã hóa nội dung chi tiết |
| `ai_memories` | `enc_content` (`content`, `source_ref`) | `memory_id`, `user_id`, `source_type` (`user_confirmed\|inferred\|ephemeral`), `confidence`, `scope`, `expires_at`, `updated_at` | Cho phép TTL/xóa theo `scope` và `expires_at` mà không giải mã nội dung |
| `agent_state` | *(Không có nội dung cá nhân)* | `user_id`, `agent_key`, `mode`, `last_run_at`, `consecutive_failures`, `updated_at` | Phải đọc nhanh <1ms ở Gateway để thực thi Emergency Stop / Safe Mode |
| `job_queue` | `enc_input_summary` (nếu cần) | `job_id`, `user_id`, `idempotency_key`, `job_type`, `priority`, `status`, `scope`, `retry_count`, `next_run_at`, `error_code`, `created_at` | Scheduler & Dead-letter recovery phải query trạng thái thuần SQL |
| `action_logs` | `enc_detail` (`reason`, `diff_summary`, `result_summary`) | `action_id`, `user_id`, `job_id`, `agent_source`, `action_type`, `guard_level`, `status`, `reversible`, `created_at` | Lọc/thống kê theo `agent_source`, `status`, `guard_level` nhanh; giải trình chữ được mã hóa |
| `sync_metadata` | *(Không có nội dung cá nhân)* | `user_id`, `device_id`, `vault_generation`, `last_projection_rev`, `last_local_sync_at`, `revoked_scopes` | Đối soát phiên bản sync |

### 3.2. Thiết kế Key Management & Mã hóa phía Server
1. **Master Key Encryption Key (`CLOUD_DATA_KEK_V1`):**
   - Khóa 256-bit ngẫu nhiên, lưu **duy nhất trong Cloudflare Worker Secrets** (`wrangler secret put` khi triển khai), **tuyệt đối không xuất hiện trong mã nguồn, git, `localStorage`, IndexedDB hay JS bundle trình duyệt**.
2. **Dẫn xuất khóa theo ngữ cảnh (Context-Bound Key Derivation bằng Web Crypto HKDF):**
   - Vì Cloudflare Workers Free giới hạn `10ms CPU`, dùng **HKDF-SHA-256** (hàm native C++ trong Workers Web Crypto, tốn <0.2ms, không dùng PBKDF2 phía server) từ `CLOUD_DATA_KEK_V{n}` với `salt = user_id` và `info = "mylife-d1-v1:" + table_name + ":" + record_id` để sinh `DEK_record` (256-bit AES-GCM).
   - Mã hóa bằng **AES-256-GCM** với `IV = crypto.getRandomValues(12 bytes)` duy nhất cho mỗi lần ghi.
   - **AAD bắt buộc:** `UTF8("v1|" + key_version + "|" + user_id + "|" + table_name + "|" + record_id)` -> ngăn tấn công hoán đổi ciphertext giữa các bảng hoặc giữa các `user_id`.
3. **Cô lập theo User & Device:**
   - Mọi bảng dữ liệu trong D1 có cột `user_id` (UUID server-assigned, không dùng email thô làm khóa ngoại) và các bảng phiên/đồng bộ gắn thêm `device_id`. Mọi truy vấn SQL phải dùng prepared statement có `WHERE user_id = ?` trích xuất từ token đã xác thực ở Gateway.
4. **Key Rotation, Mất Key & Thu hồi quyền:**
   - **Key Rotation:** Thêm secret `CLOUD_DATA_KEK_V2` song song `V1` (lưu `key_version` trên bản ghi). Bản ghi mới dùng `V2`; Cron bảo trì đọc `V1` và mã hóa lại sang `V2` theo batch nhỏ (ví dụ 20 rows/lần để luôn <5ms CPU); sau khi hết `V1` mới gỡ `CLOUD_DATA_KEK_V1`.
   - **Mất Server Key (`CLOUD_DATA_KEK` bị mất/hỏng):** Dữ liệu mã hóa trong D1 trở nên không thể giải mã -> chạy quy trình `Reset Cloud Workspace`: xóa dữ liệu không giải mã được, thu hồi OAuth token cũ. **Local Vault trên thiết bị người dùng vẫn còn nguyên vẹn 100%** vì `VaultKey`/`BackupKey` chưa từng rời thiết bị; chỉ cần đồng bộ lại Projection từ PWA.
   - **Thu hồi quyền (Revoke):** Đánh dấu `revoked_scopes` ngay lập tức, chặn Gateway đọc/gửi phạm vi đó và xóa các row liên quan theo batch trong transaction D1.

### 3.3. Đánh giá riêng mức độ gửi lên Gemini
- **Calendar titles & descriptions:** **KHÔNG mặc định gửi nguyên văn toàn bộ lịch.** Chỉ gửi khung giờ bận/rảnh (`busy slots`) và tiêu đề đã rút gọn/làm sạch (`<= 120` ký tự) nằm trong cửa sổ lập kế hoạch (ví dụ 3–7 ngày tới), bọc trong khối dữ liệu không đáng tin cậy; **cấm gửi `description` dài hoặc danh sách người tham gia/email** trừ khi người dùng bật riêng cho từng nhu cầu.
- **Goals & Study Progress:** Chỉ gửi tên mục tiêu, mốc gần hạn và % tiến độ tổng hợp trong phạm vi được cấp quyền (`ai.goals:read`, `ai.progress:read`).
- **AI Memory:** Chỉ gửi tối đa top-K (`<= 15` mục) liên quan đến agent đang chạy, đã lọc bỏ mục hết hạn hoặc đang tạm ẩn.
- **Quest Workspace:** Gửi danh sách Quest `active`/`proposed` gần nhất (tối đa ~20 mục) để tránh tạo trùng và cân bằng khối lượng.
- **Agent State & Action Log:** **KHÔNG gửi `agent_state` nội bộ hay chi tiết `action_logs` cho Gemini**, ngoại trừ tóm tắt số lần hoàn thành/bị từ chối gần đây (dạng số đếm tổng hợp) cho Review Agent nếu cần điều chỉnh độ khó.

---

## 4. Device Authentication Design (Cụ thể & Không đặt Shared Secret ở Frontend)

### 4.1. So sánh & Lựa chọn phương án
| Phương án | Điểm mạnh | Điểm yếu cho MyLife | Kết luận |
|---|---|---|---|
| **A. Cloudflare Access (Zero Trust)** | Bảo vệ edge sẵn trước Worker | Phụ thuộc OTP email/IdP màn hình ngoài; khó gọi im lặng từ PWA background sync hoặc test CI | Không chọn làm auth chính |
| **B. Passkey (WebAuthn) thuần** | Rất an toàn ở mức OS | Mỗi lần gia hạn session bắt buộc prompt FaceID/TouchID -> gây phiền khi PWA đồng bộ tự động mỗi lần mở Vault | Chỉ phù hợp bổ sung cho thao tác cấp cao |
| **C. Device Keypair (ECDSA P-256) + Short-lived JWT + PoP Nonce** | **0 VND**, dùng Web Crypto API có sẵn trên iOS Safari & Workers; **không có shared secret ở frontend**; private key không rời thiết bị; hỗ trợ thu hồi từng thiết bị | Cần cơ chế đăng ký thiết bị lần đầu (Pairing Code 1 lần) | **ĐƯỢC CHỌN** |

### 4.2. Quy trình chi tiết phương án C

```
[MyLife PWA (Browser)]                         [Cloudflare Worker AI Gateway]
  1. Sinh cặp khóa ECDSA P-256 (non-extractable)
     Lưu privateKey handle trong IndexedDB riêng ('mylife_ai_device_auth')
     (Tách riêng khỏi VaultKey; không giải mã được Vault)
  2. Gửi publicKey (JWK/SPKI) + Pairing Code (1 lần, TTL 5 phút)
     ------------------------------------------> 3. Xác thực Pairing Code hash
                                                    Lưu device_id, public_key_spki, status='active'
  4. Mỗi khi cần phiên hoặc hết hạn access token:
     Ký challenge/payload: sig = ECDSA_Sign(privKey, deviceId + "." + ts + "." + nonce)
     POST /v1/auth/session --------------------> 5. Verify ECDSA sig bằng public_key_spki từ D1
                                                    Check timestamp (±60s) & nonce chưa dùng
                                                    Cấp JWT Access Token (TTL = 15 phút, ký HMAC HS256 bằng GATEWAY_JWT_SECRET)
  6. Gọi API thường (/v1/projection/sync, /pull):
     Header: Authorization: Bearer <JWT>
           + X-Device-Id + X-Timestamp + X-Nonce
     Thao tác nhạy cảm (Emergency Stop, Revoke, Delete Cloud Workspace):
     Bổ sung X-Device-Signature (Proof-of-Possession trên method+path+bodyHash+ts+nonce)
```

1. **Đăng ký thiết bị (Device Enrollment):**
   - Người dùng bật tính năng AI trong `Settings > AI Control Center`, nhập **Bootstrap / Pairing Token một lần** (được tạo qua CLI admin lúc cài đặt Gateway, lưu dạng `SHA-256` hash trên D1 với `expires_at = +5 phút` và `used_at`).
   - Trình duyệt gọi `crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])` (`extractable = false` -> **không thể export private key ra JS string**). Key handle lưu trong object store riêng trên trình duyệt; **tuyệt đối không lưu secret dùng chung trong code frontend**.
2. **Xác thực & Gia hạn Session:**
   - Access JWT sống **15 phút** (claims: `sub = user_id`, `dev = device_id`, `ver = token_version`, `jti`, `exp`).
   - Không cấp refresh token dạng chuỗi bất biến dài hạn cho PWA; khi JWT sắp hết hạn (hoặc `401`), PWA dùng `privateKey` ký challenge mới tới `/v1/auth/session` để lấy JWT mới (tự động, không cần bấm lại mật khẩu).
3. **Expiration & Revocation:**
   - Bảng `devices` giữ `status ('active' | 'revoked')`, `token_version`, `last_seen_at`.
   - Khi thu hồi thiết bị (`POST /v1/devices/:id/revoke`): set `status = 'revoked'`, tăng `token_version`, xóa Push subscription gắn `device_id`. Gateway kiểm tra bảng `devices` (hoặc cache ngắn `<60s` trên Worker, và **check trực tiếp D1 đối với mọi endpoint ghi/nhạy cảm**) -> từ chối tức thì.
4. **Xử lý thiết bị bị mất / không còn tin cậy:**
   - Từ một thiết bị tin cậy khác (hoặc qua admin CLI `wrangler d1 execute`), thu hồi `device_id` bị mất.
   - Thiết bị bị mất **mất toàn bộ quyền gọi Gateway/AI/Calendar ngay lập tức**. Nếu máy đó đang khóa Vault, kẻ nhặt máy cũng không đọc được Local Vault (nhờ AES-GCM + PBKDF2 600k + `LockGuard`).
5. **Chống Replay, Giả mạo & Rate Limiting:**
   - Mọi request ký PoP hoặc `/v1/auth/session` phải kèm `X-Timestamp` (lệch tối đa `±60 giây` so với giờ server) và `X-Nonce` (UUIDv4). D1/Cache lưu `(device_id, nonce)` với TTL 120 giây; trùng nonce -> `409/401 Replay Detected`.
   - **Rate Limiting:** Bảng `rate_limits` / Workers Rate Limiting binding giới hạn cứng ví dụ: `/v1/auth/session` tối đa `10 req/phút/IP`, `/v1/projection/sync` tối đa `20 req/giờ/device`, tổng toàn bộ Gateway tối đa `60 req/phút` nhằm bảo vệ hạn mức D1 & Workers Free.

---

## 5. Background Agent & Đồng bộ Local ↔ Cloud

### 5.1. Giới hạn bất biến khi PWA đóng
- Khi MyLife PWA đóng (đặc biệt trên iPhone Safari/Standalone PWA), trình duyệt không chạy JS nền và `VaultKey` đã bị hủy khỏi RAM.
- Do đó, **Background Agent chỉ được nhìn thấy bản chiếu gần nhất đã đồng bộ lên D1** (`last_local_sync_at` + `last_projection_rev`). Agent **không bao giờ đọc được Task/Habit/Goal người dùng vừa sửa offline trên iPhone** cho tới khi người dùng mở khóa lại MyLife.

### 5.2. Cơ chế Checkpoint, Versioning, Idempotency & Conflict Resolution
1. **Sync Checkpoint & Generation Binding:**
   - `sync_metadata` lưu `(user_id, device_id, vault_generation, last_projection_rev, last_cloud_seq)`.
   - Khi người dùng mở khóa Vault: nếu `vaultMeta.activeGeneration` thay đổi (do đổi passphrase hoặc Restore Backup), PWA gửi `vault_generation` mới; Cloud đánh dấu các pending sync từ generation cũ cần xác nhận lại trước khi ghi vào Vault mới.
2. **Idempotency (Chống lặp job & Quest):**
   - Mỗi job có `idempotency_key = sha256(user_id + ":" + job_type + ":" + window_key + ":" + input_hash)`.
   - Mỗi Quest do AI tạo có `quest_id = "aiq_" + deterministic_uuid_or_hash` + `source_job_id`.
   - Khi PWA đồng bộ chiều về (`pull`), Local Vault kiểm tra bảng/map ánh xạ `cloudQuestId -> localTaskId` (lưu trong Vault module được phép hoặc trường metadata hợp lệ): nếu `cloudQuestId` đã tồn tại trong Vault -> **bỏ qua tạo mới**, chỉ cập nhật nếu chưa bị người dùng sửa cục bộ.
3. **Retry & Dead-Letter Handling:**
   - Bảng `job_queue` giới hạn `retry_count <= 2`, backoff `15 phút` -> `60 phút`.
   - Quá 2 lần thất bại (hoặc lỗi schema/permission): chuyển `status = 'dead_letter'`, ghi `error_code` vào `action_logs`, dừng retry vĩnh viễn cho job đó cho tới khi có trigger mới hợp lệ hoặc user kiểm tra.
4. **Đưa kết quả AI về Local Vault khi mở lại PWA (Pull Reconciliation):**
   - **Bước 1:** PWA đọc `/v1/workspace/pull?since=last_cloud_seq` khi `status === 'unlocked'`.
   - **Bước 2 (`SyncValidator`):** Kiểm tra `schema_version`, `permission_scope` (user còn bật quyền không?), `guard_level` (`L2` Quest thường vs `L3` cần xác nhận tay), `input_version`.
   - **Bước 3 (Ghi vào Vault qua `VaultRepository`):**
     - **Quest mới thông thường (đã bật auto-sync L2):** Ghi bằng `createEncryptedRecord` với `expectedGeneration: vaultMeta.activeGeneration` và lưu bản ghi nguồn gốc AI. Nếu người dùng không ưng, hỗ trợ nút **Từ chối / Hoàn tác** (xóa khỏi Local & đánh dấu `rejected` lên Cloud để AI học không lặp).
     - **Đề xuất chỉnh sửa bản ghi có sẵn (Task/Goal):** So sánh `base_updated_at` mà Agent dựa vào lúc lập kế hoạch với `record.updatedAt` hiện tại trong Local Vault:
       - Nếu **trùng khớp** và user bật cho phép điều chỉnh L2 -> cập nhật qua `updateEncryptedRecord` kèm `expectedEnvelopeUpdatedAt` + `expectedGeneration`.
       - Nếu **KHÔNG khớp** (user đã tự sửa trong lúc PWA đóng) -> **CONFLICT (`status = 'conflict_preserved_local'`)**: **giữ nguyên 100% bản Local Vault**, hiển thị thẻ "Đề xuất AI đã lỗi thời do bạn vừa cập nhật mục này" để user tự chọn giữ hay áp dụng một phần.
     - **Mọi dữ liệu Finance / Vault / Backup:** **Từ chối tuyệt đối** ở cả Gateway lẫn `SyncValidator` phía client.

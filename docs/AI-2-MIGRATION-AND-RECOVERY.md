# MyLife — Phase AI-2: Migration, Cloud Provisioning & Recovery Plan

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Scope:** Lộ trình chuyển tiếp từ AI-1 Local sang AI-2 (Design Only — Chưa thực thi)
- **Budget Constraint:** `0 VND` mặc định (Cloudflare Workers Free + D1 Free + Netlify `credit-free`; tối đa `<= 50.000 VND/tháng` nếu sau này bật AI trả phí có phê duyệt)
- **Date:** `2026-12-12`

---

## 1. Phân tách 4 nhóm công việc chuyển tiếp AI-1 -> AI-2

### Nhóm A — Có thể triển khai LOCAL MIỄN PHÍ (`0 VND`, không chạm dữ liệu thật)
1. **Database Migration (`0003_cloud_workspace_v2.sql`):** Bổ sung các bảng AI-2 vào `ai-gateway/migrations/`, chạy & kiểm thử với `wrangler d1 migrations apply ... --local` và Miniflare D1.
2. **Workspace Store & 4-Layer Permission Guard:** Viết các module D1 CRUD (`data_permission_grants`, `context_profiles`, `quest_workspace`, `progress_snapshots`, `ai_memories`, `sync_metadata`, `sync_tombstones`) trong `ai-gateway/src/`.
3. **Client `ProjectionBuilder` & `SyncValidator`:** Viết trong `src/services/aiSync/` (đặt sau feature flag `AI_HUB_ENABLED = false` chưa gắn vào UI), kiểm thử 100% với `InMemoryVaultRepository` và `syntheticFixtures` (`seedSyntheticPhase4Fixture`).
4. **Synthetic Seed Data & Integration Suite:** Tạo `ai-gateway/scripts/seed-synthetic-ai2.mjs` dùng 100% dữ liệu giả lập (kết hợp Vitest kiểm thử conflict CAS, tombstone, cross-user isolation, revocation mid-flight).

### Nhóm B — Cần tạo tài nguyên Cloud thật *(CHƯA ĐƯỢC PHÉP TẠO Ở GIAI ĐOẠN NÀY)*
1. Đăng ký/kết nối Cloudflare Workers Free & D1 Free database trên tài khoản Cloudflare thật (vẫn ở Free Tier `0 VND`, **không gắn thẻ hoặc không bật Workers Paid**).
2. Chạy `wrangler d1 migrations apply <db> --remote` trên môi trường **Staging Synthetic** trước.
3. Nạp Worker Secrets qua CLI (`GATEWAY_JWT_SECRET`, `CLOUD_DATA_KEK_V1`, `PAIRING_ADMIN_SECRET`).

### Nhóm C — BẮT BUỘC người dùng phê duyệt riêng trước khi thực hiện
1. Bất kỳ bước nào tạo resource trên Cloudflare thật hoặc cấp quyền truy cập mạng tới Worker từ PWA production (`lucent-chebakia-a74962.netlify.app`).
2. Bật quyền đồng bộ dữ liệu thật từ Local Vault (`Tasks`, `Goals`, `Habits`, `Study Notes` opt-in) lên Cloud D1.
3. Mọi cấu hình Gemini API key gắn với dữ liệu thật, hoặc kích hoạt Prepay / Google AI Pro credit (đặc biệt nếu Google yêu cầu khoản cọc ban đầu `~$5` > `50.000 VND`).
4. Mọi thay đổi deployment lên Netlify production (lưu ý gói `credit-free` `300 credits/tháng`).

### Nhóm D — Kiểm tra bảo mật bổ sung bắt buộc trước khi mở dữ liệu thật
1. Chạy `bundle isolation` kiểm tra `dist/assets/*` xác nhận không chứa secrets, `KEK`, `GEMINI_API_KEY`.
2. Red-team kiểm thử cross-user IDOR trên staging synthetic với 2 tài khoản/device độc lập.
3. Kiểm thử `Delete Cloud Workspace` xóa sạch toàn bộ dữ liệu D1 của `user_id` mà không lỗi khóa ngoại.
4. Kiểm thử thu hồi thiết bị (`device_revoked`) từ thiết bị thứ hai hoặc CLI.
5. Kiểm tra CORS origin chỉ khớp chính xác `https://lucent-chebakia-a74962.netlify.app` (không dùng `*`).

---

## 2. Lộ trình Migration từ AI-1 sang AI-2 (Không làm hỏng dữ liệu cũ)

### Bước 1 — Schema Migration tương thích ngược
- `0001_ai_gateway_init.sql` (AI-1) và `0002_security_and_budget_hardening.sql` (AI-1.1) giữ nguyên lịch sử migration.
- `0003_cloud_workspace_v2.sql` chỉ `CREATE TABLE IF NOT EXISTS` cho các bảng mới (`users`, `data_permission_grants`, `context_profiles`, `calendar_connections`, `calendar_projections`, `quest_workspace`, `progress_snapshots`, `ai_memories`, `sync_metadata`, `sync_tombstones`) và `ALTER TABLE ... ADD COLUMN` an toàn (có giá trị `DEFAULT`) trên `job_queue`, `action_logs`.
- Không `DROP` hay sửa bảng `synthetic_contexts` trong `0003` để mọi test AI-1/1.1 tiếp tục chạy xanh.

### Bước 2 — Synthetic Seed & Local End-to-End Test
- Chạy `reset-local-d1.mjs` -> kiểm tra `0001 -> 0002 -> 0003` áp dụng sạch từ con số 0.
- Seed synthetic user + pairing code + granted scopes (`tasks`, `goals`, `habits`), chạy full loop `Push -> Mock AI Job -> Pull -> InMemoryVaultRepository CAS Commit -> Ack` với `0 VND`.

### Bước 3 — Staging Synthetic trên Cloudflare Free (khi được duyệt)
- Dùng `wrangler.jsonc` tách `env.staging_synthetic` riêng DB `mylife_ai_staging`, chạy smoke test bằng dữ liệu giả trong 48–72 giờ trước khi mở bước tiếp theo.

---

## 3. Cloud Backup, Recovery, Rollback & Data Deletion

### 3.1. Nguyên tắc Backup & Recovery cho Cloud Projection
- **Local Vault (`mylife_db` + file `.json` Backup có mật khẩu riêng ở Milestone 0.5) vẫn là nguồn dự phòng tối thượng.**
- **Cloud Workspace Backup tối thiểu:**
  - Dùng `wrangler d1 export <db> --output=...` (chỉ lưu bản dump các bảng D1 nơi mọi dữ liệu cá nhân đã được mã hóa bởi `CLOUD_DATA_KEK_Vn`).
  - **Không bao giờ gộp `VaultKey`, `BackupKey`, hoặc `CLOUD_DATA_KEK` vào cùng một file dump DB.**
  - File backup D1 chỉ để khôi phục nhanh operational state (`quest_workspace`, `ai_memories`, `usage_ledger`) khi thao tác nhầm ở Cloud; nếu mất `CLOUD_DATA_KEK`, phần ciphertext bỏ qua và tái tạo sạch từ Local Vault!

### 3.2. Kế hoạch Rollback (An toàn tức thì)
1. **Rollback ở Frontend / PWA:** Tắt feature flag `AI_HUB_ENABLED` (hoặc gỡ quyền ở AI Control Center) -> PWA ngừng mọi request tới Gateway và chạy **100% Local-Only**, hoàn toàn không ảnh hưởng `mylife_db`, Task, Habit, Goal hay Finance.
2. **Rollback ở Gateway Worker:** Cloudflare Workers hỗ trợ `wrangler rollback` về deployment phiên bản trước trong vài giây; hoặc đặt `agent_state.mode = 'emergency_stop'` / `safe_mode` trên D1.
3. **Rollback Schema Local:** Chạy `node ./scripts/reset-local-d1.mjs` khôi phục DB emulator sạch. Với D1 thật, tránh rollback phá dữ liệu bằng cách chỉ dùng additive migrations (`0003` chỉ thêm cột nullable/default và bảng mới, nên code cũ AI-1 vẫn đọc được các bảng cũ).

### 3.3. Quy trình Data Deletion (Xóa cục bộ & Xóa Cloud)
- **Xóa 1 scope dữ liệu:** Gọi `POST /v1/permissions/revoke { scopeKey }` -> cập nhật `revoked_at`, hủy `job_queue` chờ liên quan và `DELETE` đúng bảng/scope tương ứng trên D1. Local Vault không bị đụng tới.
- **Xóa toàn bộ Cloud Workspace:** Gọi `POST /v1/workspace/delete` (yêu cầu PoP signature + xác nhận UI hai bước) -> thu hồi Google OAuth nếu có -> `db.batch` xóa sạch dữ liệu user từ bảng con đến `users` -> xóa `mylife_ai_device_auth` key handle trên trình duyệt -> PWA trở về trạng thái thuần Local như Phase 7.1.

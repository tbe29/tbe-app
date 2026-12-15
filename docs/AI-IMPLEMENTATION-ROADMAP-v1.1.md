# MyLife AI Hub — Implementation Roadmap & Approval Gates v1.1

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Version:** `v1.1`
- **Status:** Design Baseline Only (Chưa chuyển sang AI-1)
- **Last Verified Date:** `2026-12-12`

---

## 1. Phân tách ranh giới triển khai (Không dữ liệu thật vs Cần phê duyệt)

### Nhóm A — Có thể triển khai & kiểm thử KHÔNG cần dữ liệu thật (0 VND)
- Dựng bộ code TypeScript cho **Cloudflare Worker Gateway + D1 schema + Cost Governor + Action Guard + Device Auth (ECDSA P-256)** chạy cục bộ bằng **Miniflare / Wrangler dev local** (`0 VND`, không tạo resource cloud thật nếu chưa được phép).
- Dựng module client `ProjectionBuilder`, `SyncValidator`, `AIControlCenter` (UI trong `Settings` sau flag tắt mặc định) và kiểm thử bằng `InMemoryVaultRepository` + `syntheticFixtures`.
- Thử nghiệm prompt engineering, JSON schema output và test phòng thủ **Prompt Injection** trên **Gemini API Free Tier với 100% dữ liệu giả lập (synthetic)** — **cấm gửi bất kỳ tên thật, lịch thật, ghi chú thật nào**.

### Nhóm B — BẮT BUỘC phải có sự phê duyệt riêng của người dùng trước khi thực hiện
1. Tạo tài khoản/resource thật trên Cloudflare (Workers, D1, Secrets) và xác nhận điều khoản gói Free hiện hành.
2. Tạo Gemini API Key gắn với **dữ liệu thật** hoặc bật **Prepay Billing / nạp khoản cọc tối thiểu (~$5 nếu Google yêu cầu)** / redeem **Google AI Pro `$10/tháng` credit**.
3. Kết nối **Sync Projection dữ liệu Vault thật** (Tasks, Goals, Habits, Study Notes) từ MyLife PWA lên Cloud D1.
4. Sửa cấu hình Google OAuth (`client_secret`, redirect URI, scope) để chạy **Server-side Authorization Code Flow** cho Google Calendar.
5. Cấu hình VAPID keys và bật Web Push cho iPhone Home Screen PWA.
6. Mọi thay đổi lên production Netlify (`lucent-chebakia-a74962`).

---

## 2. Lộ trình từng giai đoạn (AI-0.1 -> AI-7)

### Phase AI-0.1 (Hiện tại — Read-Only Docs)
- **Mục tiêu:** Hoàn thiện bộ 5 tài liệu kiến trúc v1.1 (`Architecture`, `Data Permissions`, `Threat Model`, `Cost Governor`, `Roadmap`).
- **Gate sang AI-1:** Người dùng duyệt bộ tài liệu v1.1 và trả lời Open Questions (đặc biệt chế độ AI key cho môi trường lab synthetic vs kiểm tra Google AI Pro credit).

### Phase AI-1 — Secure AI Gateway & Cost Governor (`0 VND`, Synthetic-Only)
- **Phạm vi:**
  - `AIProvider` interface + Gemini REST adapter (không bundle SDK nặng để giữ `<10ms CPU`).
  - Device Enrollment + ECDSA P-256 Auth + Replay Protection + Rate Limiting.
  - `CostGovernor` fail-closed (`reserveBudgetAtomic`, `usage_ledger`, `Emergency Stop`).
- **Kiểm thử bắt buộc:** Unit test replay attack, budget hard-stop, CPU time profiling, bundle check (0 secret trong `dist/`), chạy với **mock LLM hoặc Free Tier synthetic**.

### Phase AI-2 — Cloud AI Workspace & Client Projection Layer
- **Phạm vi:**
  - Schema D1 (`9` domain + `devices`, `calendar_connections`, `usage_ledger`) + Server-side AES-256-GCM encryption (`CLOUD_DATA_KEK_V1` + HKDF).
  - Client `ProjectionBuilder` (allowlist cứng: cấm `Finance`, `Journal`, `VaultKey`) + `SyncValidator`.
- **Kiểm thử bắt buộc:** Kiểm tra AAD/key rotation/revoke; kiểm tra 0 byte Finance/Journal lọt vào projection trên `syntheticFixtures`.

### Phase AI-3 — Background Agent Core & AI Control Center UI
- **Phạm vi:**
  - Cron Triggers + D1 `job_queue` (8 trạng thái, `idempotency_key`, bounded retry <= 2, `dead_letter`).
  - Deterministic Rule Engine chạy trước LLM.
  - Giao diện `Settings > AI Control Center` (8 khu vực theo Spec v1.0 mục 13, mặc định tắt, có nút Emergency Stop & Delete Cloud Workspace).
- **Kiểm thử bắt buộc:** Test job chạy lặp không tạo trùng, test Safe Mode & Emergency Stop chặn tức thì.

### Phase AI-4 — Quest Master & Local-Vault Pull Sync
- **Phạm vi:**
  - Quest Master sinh Quest thông thường (`L2`) + Action Log + Pull sync về `TaskSection` / `EncryptedRepository` với `expectedGeneration` & `expectedEnvelopeUpdatedAt`.
  - Giao diện duyệt/hoàn tác/giải quyết xung đột khi bản Local đã bị sửa lúc offline.
- **Kiểm thử bắt buộc:** Two-tab/offline conflict regression (`MutationConflictError` phải giữ nguyên Local Vault).

### Phase AI-5 — Study Agent & TFT Agent
- **Phạm vi:**
  - Study Agent đọc Study Notes được chọn lọc, sinh Study Quest & lịch ôn tập.
  - TFT Agent (gắn với schema `tft_profile` / `tft_snapshots` / `tft_matches` trong `models.ts` — cần thiết kế UI nhập liệu cục bộ tối giản nếu người dùng muốn dùng).
- **Kiểm thử bắt buộc:** Prompt injection red-team trên nội dung Study Note giả.

### Phase AI-6 — Calendar OAuth Migration & iOS Web Push *(Cần phê duyệt OAuth riêng)*
- **Phạm vi:**
  - Server-side Google OAuth 2.0 Authorization Code + PKCE + `syncToken` + mã hóa `refresh_token` trong D1 + Revoke workflow.
  - VAPID Web Push + xử lý sự kiện `push` trong `vite.config.ts` (`buildServiceWorkerSource`) bảo đảm luôn gọi `showNotification()` cho iOS 16.4+.
- **Kiểm thử bắt buộc:** Test token hết hạn/revoked không xóa sự kiện cũ; test iPhone Home Screen PWA Push & offline fallback không làm hỏng kết quả Phase 5.2/5.3.

### Phase AI-7 — Adaptive Intelligence & AI Memory
- **Phạm vi:**
  - AI Memory UI (xem/sửa/xóa, tách `user_confirmed` vs `inferred`), Review Agent hàng tuần, tối ưu model routing & batching sự kiện.
- **Kiểm thử bắt buộc:** Audit toàn bộ chi phí 30 ngày thực tế nằm trong ngân sách đã duyệt.

---

## 3. Dịch vụ cần kiểm tra lại giá & quota ngay trước khi mở từng Phase

| Thời điểm | Dịch vụ phải kiểm tra lại tài liệu chính thức | Lý do |
|---|---|---|
| Trước **AI-1** | `ai.google.dev/gemini-api/docs/pricing` & `rate-limits` | Giá ưu đãi `gemini-3.8-flash` hết hạn `31/12/2026`; tên model & hạn mức RPD thay đổi theo quý |
| Trước **AI-1** | Màn hình Billing trong `aistudio.google.com` | Xác minh tài khoản Google AI Pro có được claim `$10/tháng` không cần nạp cọc trước hay không |
| Trước **AI-1 / AI-2** | `developers.cloudflare.com/workers/platform/pricing/` & `d1/platform/pricing/` | Xác minh giới hạn `10ms CPU`, `100k req/ngày`, `100k D1 write/ngày` vẫn miễn phí & không cần thẻ |
| Trước **AI-6** | Google Cloud Console OAuth Consent Screen & Apple WebKit Push docs | Xác nhận app không bị giới hạn 7-day refresh token expiration của mode `Testing` và giữ tuân thủ iOS Web Push |
| Mọi lúc deploy | Netlify Billing Dashboard (`credit-free`) | Theo dõi mức tiêu thụ trong `300 credits/tháng` của `lucent-chebakia-a74962` |

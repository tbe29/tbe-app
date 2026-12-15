# MyLife — Phase AI-1.1 Security & Reliability Audit Report

- **Workspace:** `D:\MyLife` (`D:\MyLife\ai-gateway\` & `D:\MyLife\tests\phase6.5-home-undo.test.ts`)
- **Date:** `2026-12-12`
- **Actual Cost Incurred:** **0 VND**
- **Data / Cloud / Deploy Status:** Không dùng dữ liệu thật · Không tạo Cloud resource · Không deploy · Chưa chuyển sang AI-2

---

## 1. Danh sách hạng mục đã kiểm tra

1. **Device Authentication (`ai-gateway/src/auth/deviceAuth.ts`, `src/security/rateLimiter.ts`, `src/index.ts`):**
   - Pairing Code single-use dưới tải đồng thời (`Promise.all`), brute-force & enumeration.
   - Nonce replay check & timestamp window (`±60s`).
   - PoP signature binding (`method`, `path + query`, `sha256(body)`, `timestamp`, `nonce`).
   - JWT header (`alg`, `typ`), signature (`HS256`), `exp`, `iss`, `aud` và `device_id` / `token_version`.
   - Device revocation ngay lập tức với JWT còn hạn.
   - Kiểm tra không rò rỉ secret/key trong frontend bundle (`dist/assets/*`).
2. **Application-Level Cloud Encryption (`ai-gateway/src/crypto/envelopeCrypto.ts`):**
   - AES-256-GCM unique 12-byte IV, AAD verification, HKDF-SHA-256 tách biệt theo `userId / table / recordId / keyVersion`, key rotation `V1 -> V2`, cross-user & cross-record isolation, thông báo lỗi không rò rỉ KEK/plaintext/ciphertext.
3. **Cost Governor (`ai-gateway/src/cost/costGovernor.ts`, `migrations/0002_security_and_budget_hardening.sql`):**
   - Tác động đồng thời (`Promise.all`) lên ngân sách & concurrency limit.
   - Idempotency của `usage_ledger`.
   - Fail-closed khi billing unknown / `AI_DATA_MODE` sai / `paid_api_locked`.
   - Provider exception / timeout không làm mất ghi nhận usage hoặc treo khóa concurrency.
   - Mid-flight Emergency Stop đối với job đang chạy (`POST /v1/agent/emergency-stop`).
   - Chặn client bật Paid API hoặc inject fault ngoài test env.
   - Reset ngân sách theo timezone địa phương (`Asia/Ho_Chi_Minh`) thay vì UTC.
4. **API & Job Runner (`ai-gateway/src/agent/jobRunner.ts`, `src/validation/requestSchemas.ts`):**
   - Cross-user IDOR (`jobId`, `deviceId`), schema allowlist, prompt injection, output whitelist (`Action Guard`), concurrent duplicate `idempotencyKey`, bounded retry `<= 2`, rate limiting.
5. **Root Test Phase 6.5 (`D:\MyLife\tests\phase6.5-home-undo.test.ts`):**
   - Case tại dòng `502–508` thất bại khi đồng hồ chuyển từ `2026-12-11` (Thứ Sáu = `5`) sang `2026-12-12` (Thứ Bảy = `6`).

---

## 2. Phát hiện kiểm toán theo mức độ & Kiểm chứng tái hiện

Toàn bộ các lỗ hổng phát hiện được viết thành test tái hiện trong [audit-repro.test.ts](file:///d:/MyLife/ai-gateway/tests/audit-repro.test.ts) và chạy **trước khi sửa code**: kết quả chạy trước sửa **7/7 test tái hiện đều FAIL đúng như phân tích**, xác nhận lỗi thực tế tồn tại.

| ID | Mức độ | Mô tả lỗ hổng phát hiện | File liên quan | Kết quả tái hiện trước sửa | Trạng thái sau sửa |
|---|---|---|---|---|---|
| **CRIT-1** | **Critical** | Hai job chạy đồng thời (`Promise.all`) có thể vượt giới hạn ngân sách/concurrency hoặc gây mutual livelock (`validating` chèn trước khi khóa); `usage_ledger` thiếu `UNIQUE(user_id, job_id, attempt_no)` idempotency | `costGovernor.ts`, `jobRunner.ts`, `0002_...sql` | **Tái hiện FAIL** (`res2 = 500`, `providerCalls = 0`) | **Đã sửa & PASS** (`reserveBudgetAtomic` dùng bảng `budget_reservations` với 1 câu `INSERT ... SELECT` nguyên tử; `idx_usage_ledger_idempotent`) |
| **HIGH-1** | **High** | (a) Provider throw/timeout chưa bắt khiến job kẹt ở `'planning'`, khóa cứng `max_concurrency = 1` vĩnh viễn và thiếu ghi nhận `usage_ledger`; (b) Job đang chạy bỏ qua `Emergency Stop` bật giữa chừng | `jobRunner.ts`, `index.ts` | **Tái hiện FAIL** (`500`, queue treo) | **Đã sửa & PASS** (`try/catch` giải phóng reservation & `settleBudgetReservation`; kiểm tra lại `agent_state` sau khi AI trả về; thêm `POST /v1/agent/emergency-stop`) |
| **HIGH-2** | **High** | `verifyShortLivedJwt` không kiểm tra header `alg`/`typ` và không gắn/xác thực `iss` (`mylife-ai-gateway`) và `aud` (`mylife-pwa`) | `deviceAuth.ts` | **Tái hiện FAIL** (JWT ngoại lai trả `200` thay vì `401`) | **Đã sửa & PASS** (`JWT_ISSUER`, `JWT_AUDIENCE`, check `alg === 'HS256' && typ === 'JWT'`) |
| **MED-1** | **Medium** | `costGovernor` dùng ngày/tháng UTC thay vì timezone người dùng (`Asia/Ho_Chi_Minh`), gây reset hạn mức lệch `07:00` sáng Việt Nam | `costGovernor.ts`, `0002_...sql` | **Tái hiện FAIL** (`2026-12-12T17:30Z` trả `'2026-12-12'` thay vì `'2026-12-13'`) | **Đã sửa & PASS** (`getDateAndMonthInTimezone`, cột `timezone` mặc định `'Asia/Ho_Chi_Minh'`) |
| **MED-2** | **Medium** | Chữ ký PoP chỉ ký `url.pathname`, bỏ qua `url.search` (query string) | `deviceAuth.ts`, `index.ts` | **Tái hiện FAIL** (`?tampered=1` vẫn trả `200`) | **Đã sửa & PASS** (ký `url.pathname + url.search`) |
| **MED-3** | **Medium** | (a) Hai request đồng thời cùng `idempotencyKey` đụng `UNIQUE` constraint gây `500` thay vì trả `deduplicated: true`; (b) `simulateFault` qua HTTP không có cờ env chặn ở môi trường ngoài test | `jobRunner.ts`, `index.ts` | **Tái hiện FAIL** (`500` và `simulateFault` trả `201`) | **Đã sửa & PASS** (bắt conflict trả `deduplicated: true`; khóa `simulateFault` trừ khi `ENVIRONMENT === 'local_synthetic_test' && ALLOW_TEST_FAULTS === 'true'`) |
| **LOW-1** | **Low** | (a) `/v1/devices/pair` trả chi tiết `INVALID_PAIRING_CODE`/`EXPIRED`/`USED` cho phép dò trạng thái code; (b) `enforceRateLimit` đọc-rồi-ghi không nguyên tử khi burst đồng thời | `deviceAuth.ts`, `rateLimiter.ts`, `index.ts` | **Tái hiện FAIL** (`INVALID_PAIRING_CODE` lộ ra client) | **Đã sửa & PASS** (HTTP trả đồng nhất `PAIRING_FAILED`, giữ lý do chi tiết trong `security_audit_logs`; rate limiter dùng `ON CONFLICT ... RETURNING count`) |
| **TEST-1** | **Low** | `tests/phase6.5-home-undo.test.ts:505` dùng habit seed từ `new Date().getDay()` (Thứ Bảy `6`) nhưng lọc bằng Thứ Sáu `2026-12-11` (`5`) | `tests/phase6.5-home-undo.test.ts` | **FAIL** (`43/44` ở root khi sang `2026-12-12`) | **Đã sửa & PASS** (tạo habit với weekday cố định ngay trong test, kiểm tra cả `2026-12-11` và `2026-12-12`, không sửa code production) |

---

## 3. Những rủi ro còn lại / ngoài phạm vi AI-1.1

1. **Keyring KEK V1/V2 hiện khai báo tĩnh (`CLOUD_DATA_KEK_V1`, `CLOUD_DATA_KEK_V2`):** Đủ cho rotation 2 phiên bản ở AI-1; khi chuẩn bị AI-2/Cloud thật cần chuẩn hóa cấu hình đọc nhiều phiên bản khóa linh hoạt hơn (ví dụ JSON keyring secret).
2. **Dọn dẹp bảng lịch sử dài hạn (`auth_nonces`, `budget_reservations`, `rate_limits`):** `auth_nonces` đã tự xóa dòng hết hạn theo `device_id` khi phát sinh auth; tuy nhiên dọn toàn bảng định kỳ sẽ thuộc Cron bảo trì ở AI-3.
3. **Chưa gọi Gemini API thật qua mạng và chưa dựng schema Phase AI-2 (`calendar_projections`, `quest_workspace`, `ai_memories`):** Được giữ ngoài phạm vi theo đúng quy tắc AI-1.1.

---

## 4. Kết quả kiểm thử toàn diện sau khi sửa

### A. AI Gateway (`D:\MyLife\ai-gateway`)
- `npx.cmd tsc --noEmit`: **PASS** (`0` lỗi).
- `npm.cmd test` (Wrangler `getPlatformProxy` + Miniflare D1 local SQLite): **PASS `4/4` files, `23/23` tests**:
  - [audit-repro.test.ts](file:///d:/MyLife/ai-gateway/tests/audit-repro.test.ts): **8/8 PASS** (JWT `iss/aud/alg`, PoP query binding, concurrent idempotency + concurrency lock, provider exception recovery + mid-flight Emergency Stop, Vietnam timezone budget reset, uniform pairing error + atomic rate limit burst, concurrent pairing race + fault guard, atomic `reserveBudgetAtomic` race + `usage_ledger` idempotency).
  - [cost-and-agent.test.ts](file:///d:/MyLife/ai-gateway/tests/cost-and-agent.test.ts): **5/5 PASS**.
  - [auth-and-gateway.test.ts](file:///d:/MyLife/ai-gateway/tests/auth-and-gateway.test.ts): **5/5 PASS**.
  - [encryption.test.ts](file:///d:/MyLife/ai-gateway/tests/encryption.test.ts): **5/5 PASS** (gồm thêm test cross-record isolation & error non-leakage).
- `node ./scripts/reset-local-d1.mjs`: **PASS** (`0001_ai_gateway_init.sql` `20 commands` ✅ + `0002_security_and_budget_hardening.sql` `6 commands` ✅).

### B. Workspace gốc (`D:\MyLife`)
- `npm.cmd run lint`: **PASS** (`0` lỗi, `0` cảnh báo).
- `npx.cmd tsc -b`: **PASS** (`0` lỗi).
- `npm.cmd test`: **PASS `8/8` files, `44/44` tests** (bao gồm [phase6.5-home-undo.test.ts](file:///d:/MyLife/tests/phase6.5-home-undo.test.ts) `9/9 PASS`).
- `npm.cmd run build`: **PASS** (`✓ 73 modules transformed`, `✓ built in 381ms`).
- Kiểm tra cô lập bundle `dist\assets\*`: **PASS (`BUNDLE_ISOLATION_OK`)** — không chứa `ai-gateway`, `CLOUD_DATA_KEK`, `GATEWAY_JWT_SECRET`, `GEMINI_API_KEY`, `testFixtures`.

---

## 5. Xác nhận tuân thủ & Đánh giá sẵn sàng

- **Chi phí thực tế phát sinh:** **0 VND**.
- **Dữ liệu thật:** **Không sử dụng** (100% synthetic).
- **Cloud Resource & Billing:** **Không tạo** Cloudflare resource thật, không bật billing, không kết nối Gemini thật.
- **Deploy:** **Không deploy**.
- **Hệ thống được bảo vệ:** Vault, IndexedDB, Finance, Google Calendar OAuth và giao diện Home/Settings giữ nguyên 100%.

### Đánh giá cuối cùng: **`READY FOR AI-2 DESIGN`**
*(Đã sẵn sàng để xem xét thiết kế Phase AI-2 khi người dùng cho phép; hiện tại dừng và chờ đánh giá).*

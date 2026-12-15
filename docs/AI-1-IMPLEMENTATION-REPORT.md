# MyLife — Phase AI-1 Implementation Report (Local Synthetic AI Gateway)

- **Workspace:** `D:\MyLife` (`D:\MyLife\ai-gateway\`)
- **Date:** `2026-12-12`
- **Status:** Phase AI-1 Local Implementation & Verification Complete — **Chưa chuyển sang AI-2, chưa deploy, chưa tạo resource Cloud thật**
- **Actual Cost Incurred:** **0 VND**

---

## 1. Danh sách file mới và file được sửa

### File tạo mới trong `D:\MyLife\ai-gateway\`
1. [package.json](file:///d:/MyLife/ai-gateway/package.json) — Sub-project cô lập hoàn toàn khỏi `D:\MyLife\package.json` (`wrangler`, `@cloudflare/workers-types`, `typescript`, `vitest`).
2. [wrangler.jsonc](file:///d:/MyLife/ai-gateway/wrangler.jsonc) — Cấu hình Wrangler local (`AI_DATA_MODE=synthetic_only`, `AI_PROVIDER_MODE=mock`, local D1 binding `mylife_ai_workspace_local`, `workers_dev: false`).
3. [tsconfig.json](file:///d:/MyLife/ai-gateway/tsconfig.json) — TypeScript strict config riêng cho Gateway.
4. [vitest.config.ts](file:///d:/MyLife/ai-gateway/vitest.config.ts) — Cấu hình Vitest chạy trên Node + Miniflare D1 local.
5. [.gitignore](file:///d:/MyLife/ai-gateway/.gitignore) & [.dev.vars.example](file:///d:/MyLife/ai-gateway/.dev.vars.example) — Loại trừ `.wrangler`, `.dev.vars`, `node_modules`; mẫu secret chỉ dùng local.
6. [0001_ai_gateway_init.sql](file:///d:/MyLife/ai-gateway/migrations/0001_ai_gateway_init.sql) — Migration D1 gồm `11` bảng (`pairing_codes`, `devices`, `auth_nonces`, `rate_limits`, `synthetic_contexts`, `agent_state`, `budget_policies`, `usage_ledger`, `job_queue`, `action_logs`, `security_audit_logs`).
7. [reset-local-d1.mjs](file:///d:/MyLife/ai-gateway/scripts/reset-local-d1.mjs) — Script xóa sạch state D1 local emulator và chạy lại migration mà không đụng IndexedDB hay dữ liệu MyLife.
8. [README.md](file:///d:/MyLife/ai-gateway/README.md) — Hướng dẫn cài đặt, migration, reset D1 local và chạy test.
9. [types.ts](file:///d:/MyLife/ai-gateway/src/types.ts) — Kiểu dữ liệu Gateway, JWT, Provider interface, BudgetPolicy, Action/Plan.
10. [envelopeCrypto.ts](file:///d:/MyLife/ai-gateway/src/crypto/envelopeCrypto.ts) — Application-level encryption: `HKDF-SHA-256` + `AES-256-GCM` (IV 12 byte ngẫu nhiên + AAD `v1|keyVersion|userId|table|recordId`) + `reEncryptCloudEnvelope()` cho key rotation.
11. [deviceAuth.ts](file:///d:/MyLife/ai-gateway/src/auth/deviceAuth.ts) — ECDSA P-256 non-extractable keypair, pairing code một lần, short-lived JWT (`15` phút), Proof-of-Possession signature, timestamp skew (`±60s`) + nonce chống replay, device revocation.
12. [rateLimiter.ts](file:///d:/MyLife/ai-gateway/src/security/rateLimiter.ts) — Fixed-window rate limiter trên D1.
13. [requestSchemas.ts](file:///d:/MyLife/ai-gateway/src/validation/requestSchemas.ts) — Allowlist schema validator, chặn trường nhạy cảm (`VaultKey`, `Finance`, `Journal`), phát hiện prompt injection, và `Action Guard` kiểm duyệt output AI.
14. [costGovernor.ts](file:///d:/MyLife/ai-gateway/src/cost/costGovernor.ts) — Fail-closed Cost Governor (`50.000 VND/tháng` hard cap, `45.000 VND` internal stop, `1.600 VND/ngày`, `paid_api_locked = 1`, giới hạn token/job/retry/concurrency, `usage_ledger`).
15. [aiProvider.ts](file:///d:/MyLife/ai-gateway/src/providers/aiProvider.ts), [mockProvider.ts](file:///d:/MyLife/ai-gateway/src/providers/mockProvider.ts), [geminiProvider.ts](file:///d:/MyLife/ai-gateway/src/providers/geminiProvider.ts) — Provider abstraction (`MockAiProvider` mặc định; `GeminiFreeSyntheticProvider` tùy chọn synthetic-only không fallback sang Paid tier).
16. [jobRunner.ts](file:///d:/MyLife/ai-gateway/src/agent/jobRunner.ts) — Tạo/retry job idempotent (`UNIQUE(user_id, idempotency_key)`), giới hạn `retry_count <= 2` -> `failed_dlq`, ghi encrypted output và encrypted `action_logs`.
17. [index.ts](file:///d:/MyLife/ai-gateway/src/index.ts) — Router Gateway cho `/health`, `/v1/devices/pair`, `/v1/auth/session`, `/v1/devices/revoke`, `/v1/synthetic/context`, `/v1/jobs`, `/v1/jobs/:id`, `/v1/usage/summary`, và khóa `403` với `/v1/finance*`, `/v1/journal*`.
18. Test suite: [d1TestHarness.ts](file:///d:/MyLife/ai-gateway/tests/d1TestHarness.ts), [encryption.test.ts](file:///d:/MyLife/ai-gateway/tests/encryption.test.ts), [auth-and-gateway.test.ts](file:///d:/MyLife/ai-gateway/tests/auth-and-gateway.test.ts), [cost-and-agent.test.ts](file:///d:/MyLife/ai-gateway/tests/cost-and-agent.test.ts).

### File hệ thống MyLife gốc được sửa
- **Không có file nào được sửa** trong `D:\MyLife\src\`, `D:\MyLife\package.json`, `D:\MyLife\vite.config.ts`, `D:\MyLife\tsconfig*.json`, `D:\MyLife\public\`, `D:\MyLife\index.html`, hoặc `D:\MyLife\tests\`. Vault, IndexedDB, AES-GCM/PBKDF2, Backup Format, Finance, Google Calendar OAuth và UI Home/Settings được giữ nguyên 100%.

---

## 2. Kiến trúc thực tế đã triển khai

1. **Tách biệt hoàn toàn khỏi frontend bundle:** Toàn bộ code Gateway nằm trong `D:\MyLife\ai-gateway\`; bundle production `dist/` của MyLife không chứa bất kỳ code hay secret nào của AI Gateway (`BUNDLE_ISOLATION_OK`).
2. **Database:** Sử dụng Cloudflare D1 thuần chạy qua Wrangler/Miniflare local SQLite emulator (`.wrangler\state\v3\d1`), migration tường minh ở `0001_ai_gateway_init.sql`, có thể xóa trắng và dựng lại bằng `npm.cmd run d1:reset:local`.
3. **Gateway Request Pipeline:**
   `Request -> Rate Limiter (D1) -> Protected Module Block (/v1/finance*, /v1/journal* -> 403) -> Auth (Short-lived HS256 JWT + ECDSA P-256 PoP + Timestamp ±60s + Nonce Anti-Replay + Revocation check) -> Schema & Synthetic Guard (bắt buộc synthetic: true, cấm trường Vault/Finance/Journal) -> Cost Governor (Fail-closed) -> AI Provider (Mock mặc định / Gemini Free tùy chọn) -> Action Guard -> D1 AES-256-GCM Encrypted Storage + Audit Log`.

---

## 3. Các test đã chạy và kết quả thực tế

### A. Kiểm thử AI-1 (`D:\MyLife\ai-gateway`)
1. `npx.cmd tsc --noEmit` — **PASS** (`0` lỗi).
2. `npm.cmd test` (`vitest run` dùng Wrangler `getPlatformProxy` + Miniflare D1 local SQLite) — **PASS: 3/3 files, 14/14 tests**:
   - `tests/encryption.test.ts` (**4/4 PASS**):
     - Encrypt/decrypt round-trip với IV ngẫu nhiên 12 byte & AAD (`v1|keyVersion|userId|table|recordId`).
     - Từ chối sai AAD (sai `userId`, `table`, hoặc `recordId`).
     - Từ chối sai key, ciphertext bị sửa, IV không hợp lệ (`!= 12 bytes`), và `keyVersion` không tồn tại.
     - Key rotation `V1 -> V2` (`reEncryptCloudEnvelope`).
   - `tests/auth-and-gateway.test.ts` (**5/5 PASS**):
     - `/health` & D1 migration tạo đủ 11 bảng.
     - Ghép nối thiết bị với khóa ECDSA P-256 `extractable: false`, từ chối pairing code hết hạn và pairing code dùng lại.
     - Từ chối JWT hết hạn (`JWT_EXPIRED`), sai chữ ký PoP (`INVALID_SIGNATURE`), replay PoP (`REPLAY_DETECTED`), nonce dùng lại ở `/v1/auth/session` (`REPLAY_DETECTED`), và device bị thu hồi (`DEVICE_REVOKED`).
     - Cross-user isolation: User B không đọc được job hoặc thu hồi được device của User A (`404`); chặn `/v1/finance*` và `/v1/journal*` (`403`); từ chối thiếu `synthetic: true` (`SYNTHETIC_REQUIRED`) và từ chối trường nhạy cảm (`FORBIDDEN_SENSITIVE_FIELD`).
     - Rate limiting theo IP trên `/v1/devices/pair` (`429 RATE_LIMIT_EXCEEDED`).
   - `tests/cost-and-agent.test.ts` (**5/5 PASS**):
     - Idempotency (`idempotencyKey` trùng trả `deduplicated: true`, chỉ 1 row trong `job_queue`), ghi encrypted `synthetic_contexts` + `action_logs`, gắn cờ `injectionFlagged: true` với input chứa lệnh giả, và `usage_ledger` trả `actualOutOfPocketVnd = 0`.
     - Action Guard chặn tool call do prompt injection (`ACTION_GUARD_BLOCKED`) và AI output sai schema (`INVALID_AI_OUTPUT`) -> `failed_dlq`.
     - Provider failure (`provider_failure`) -> chuyển `deferred`, retry tối đa `2` lần, vượt lần `2` chuyển `failed_dlq` (`MAX_RETRIES_EXCEEDED`).
     - Cost Governor fail-closed: chặn `PAID_API_LOCKED`, `FAIL_CLOSED_DATA_MODE`, `FAIL_CLOSED_BILLING_UNKNOWN`, `INTERNAL_EMERGENCY_STOP_VND` (45.000 VND), `EMERGENCY_STOP_ACTIVE`, `DAILY_HARD_CAP_REACHED` (1.600 VND), `TOKEN_LIMIT_EXCEEDED`, và `CONCURRENCY_LIMIT_REACHED`.
     - `GeminiFreeSyntheticProvider`: ẩn `[REDACTED]` API key khỏi thông báo lỗi và Gateway tự fallback an toàn sang `MockAiProvider` khi Gemini Free trả `429` (không fallback sang Paid tier).
3. `node ./scripts/reset-local-d1.mjs` — **PASS** (xóa `.wrangler\state\v3\d1` và chạy `wrangler d1 migrations apply mylife_ai_workspace_local --local`: `20 commands executed successfully ✅`).

### B. Kiểm thử workspace gốc (`D:\MyLife`)
- `npm.cmd run lint` (`eslint .` bao gồm cả `ai-gateway/**/*.ts`) — **PASS** (`0` lỗi, `0` cảnh báo).
- `npx.cmd tsc -b` — **PASS** (exit code `0`).
- `npm.cmd run build` — **PASS** (`✓ 73 modules transformed`, `✓ built in 361ms`).
- Kiểm tra cô lập bundle `dist\assets\*` — **PASS** (`BUNDLE_ISOLATION_OK`, không chứa từ khóa `ai-gateway`, `CLOUD_DATA_KEK`, `GATEWAY_JWT_SECRET`, `GEMINI_API_KEY`, `testFixtures`).
- `npm.cmd test` ở thư mục gốc (`task-2659`, chạy trước lần chỉnh sửa lint duy nhất ở `ai-gateway/src/auth/deviceAuth.ts` và không đụng `src/`/`tests/`): **7/8 files PASS (43/44 tests PASS)**; `tests/phase6.5-home-undo.test.ts:505` thất bại do test cũ từ Phase 6.5 hardcode `new Date('2026-12-11T12:00:00').getDay()` (Thứ Sáu = `5`), trong khi ngày hệ thống đã sang `2026-12-12` (Thứ Bảy = `6`). *(Không tự sửa test Phase 6.5 vì nằm ngoài phạm vi AI-1).*

---

## 4. Các test chưa chạy & Nguyên nhân

1. **Gọi mạng thực tế tới `generativelanguage.googleapis.com` (Gemini API Free Tier):** **Chưa chạy** vì Phase AI-1 giữ nguyên tắc không tạo API key mới, không bật Google Cloud project/billing và chạy hoàn toàn offline/local với `MockAiProvider` + `fetch` giả lập.
2. **Khởi chạy `wrangler dev --local` kết nối từ trình duyệt/PWA thật:** **Chưa chạy** vì phạm vi AI-1 không sửa UI/code frontend `D:\MyLife\src\`; toàn bộ đường HTTP Request/Response đã được kiểm thử qua `createGatewayHandler().fetch()` gắn trực tiếp với Miniflare local `D1Database`.

---

## 5. Xác nhận tuân thủ & An toàn (AI-1 Acceptance)

- **Chi phí thực tế phát sinh:** **0 VND**.
- **Dữ liệu thật:** **Không sử dụng** (100% synthetic fixtures; không đọc Local Vault, Finance, Journal, Google Calendar hay Study Notes thật).
- **Cloud Resource & Billing:** **Không tạo** Cloudflare Worker/D1 thật, không bật Workers Paid, không bật Google Cloud Billing hay Gemini Prepay, không nạp tiền.
- **Deployment:** **Không deploy** Netlify hay Cloudflare production.
- **Trạng thái tiếp theo:** Dừng tại cuối **Phase AI-1**, chờ đánh giá trước khi phê duyệt **Phase AI-2**.

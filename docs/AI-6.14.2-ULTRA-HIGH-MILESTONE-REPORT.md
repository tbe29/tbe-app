# BÁO CÁO MILESTONE — ULTRA-HIGH AUDIT HARDENING (PART D & E)

**Dự án:** `D:\MyLife` · **Nhánh:** `fix/ai-6.14.1` · **Baseline commit:** `e6cdae7`  
**Chế độ:** Local-only · Không commit · Không deploy · **Chi phí API thực tế: 0 VND**

---

## 1. Các cải tiến an toàn đã triển khai trong Part D

Từ kết quả kiểm toán độc lập Part A, đã thực hiện 5 sửa lỗi cục bộ có rủi ro thấp, khả năng hoàn tác sạch, không đụng Finance / Journal / Vault encryption / Backup / UI 2 tab:

1. **D-1 — Quyết toán nguyên tử + Bảo toàn chênh lệch vượt dự toán khi xóa Workspace giữa chừng:**
   - [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L675-L845) & [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L520-L565): Gộp toàn bộ `INSERT usage_ledger`, bù chênh lệch `overageDeltaVnd = max(0, actual - reserved)` (có chống ghi đúp bằng `audit_id = ovg:{userId}:{jobId}:{attemptNo}`), cập nhật `budget_reservations.status = 'settled'`, bật `agent_state '*' = 'emergency_stop'`, đặt `budget_policies.paid_api_locked = 1` và ghi `security_audit_logs` vào **một lệnh `db.batch(...)` nguyên tử duy nhất**.
2. **D-2 — Khớp chính xác điều kiện chẩn đoán ranh giới `45.000 VND` / `50.000 VND`:**
   - [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L590-L618): Khớp nhánh chẩn đoán lỗi với điều kiện `<=` của câu SQL nguyên tử (`reserveVnd > 0 ? monthTotal + reserveVnd > cap : monthTotal >= cap`), tránh báo nhầm `INTERNAL_EMERGENCY_STOP_VND` khi thực chất bị chặn bởi `DAILY_HARD_CAP_REACHED`.
3. **D-3 — Khắc phục `LOW-1` (Đồng bộ `diagnosticCode` & `executionAttribution` trên `jobRunner.ts`):**
   - [jobRunner.ts](file:///D:/MyLife/ai-gateway/src/agent/jobRunner.ts#L550-L715): Bổ sung `diagnosticCode` và `executionAttribution` trên nhánh bắt exception provider, nhánh mid-flight Emergency Stop, và nhánh `!aiResult.ok`.
4. **D-4 — Khắc phục `MEDIUM-2` (Tránh giải mã store `quests` khi chỉ cấp scope không liên quan):**
   - [adaptiveDifficultyService.ts](file:///D:/MyLife/src/features/quest/adaptiveDifficultyService.ts#L117-L125): Chỉ cho phép `canReadQuestsModule = true` khi có ít nhất 1 scope thuộc nhóm quest (`tft`, `study_notes`, `goals`, `habits`, `tasks`, `progress`); khi chỉ bật `profile`/`calendar`/`memory`, bỏ qua hoàn toàn bước `listDecryptedRecords('quests')`.
5. **D-5 — Gỡ bỏ nhánh `fetch(endpoint)` chết trong client bundle:**
   - [geminiAdapter.ts](file:///D:/MyLife/src/services/ai/geminiAdapter.ts#L570-L598): Xóa mã không thể chạm tới (`GEMINI_API_KEY_MISSING` và fallback `fetch(endpoint)`), giúp bản build `dist/assets/*.js` có **`0`** chuỗi `GEMINI_API_KEY` và **`0`** lệnh `fetch` trong `src/services/ai/`.

---

## 2. Kiểm thử đối kháng bổ sung

- [ai-gateway/tests/ai6.14.2-remediation.test.ts](file:///D:/MyLife/ai-gateway/tests/ai6.14.2-remediation.test.ts) (tăng từ 7 -> **9 tests**):
  - `D-1`: Xóa workspace giữa chừng khi mới đặt `100 VND`, sau đó settle thực tế `15.000 VND` (lặp 2 lần) -> giữ đúng `15.000 VND` cả tháng và ngày, `totalCallsThisMonth = 1`, kích hoạt `emergency_stop` nguyên tử và không ghi đúp.
  - `D-2 & D-3`: Xác nhận chẩn đoán `DAILY_HARD_CAP_REACHED` tại biên `44.950 + 50 = 45.000 VND` và kiểm tra `diagnosticCode` / `executionAttribution` trên cả hai đường lỗi của `jobRunner.ts`.
- [tests/phase-ai6.14.1-remediation.test.ts](file:///D:/MyLife/tests/phase-ai6.14.1-remediation.test.ts) (tăng từ 2 -> **3 tests**):
  - `D-4 & D-5`: Xác minh `listDecryptedRecords` không bị gọi (`0` lần) khi chỉ cấp `['profile', 'calendar', 'memory']`, và `GeminiProviderAdapter` không bao giờ gọi `globalThis.fetch` khi thiếu mock transport (`GEMINI_NETWORK_DISABLED`).

---

## 3. Kết quả xác minh toàn phần (Part E — Chạy sau chỉnh sửa cuối cùng)

| Hạng mục | Lệnh thực thi | Kết quả thực tế |
|---|---|---|
| **Root ESLint** | `cd D:\MyLife; npm.cmd run lint` | **PASS** (`0` errors) |
| **Root TypeScript & Vite Build** | `npx.cmd tsc -b; npm.cmd run build` | **PASS** (`107` modules, `1.35s`, `dist/sw.js 4.14 kB`, `dist/assets/index-BhJ92WbV.js 391.95 kB` / `113.36 kB` gzip) |
| **Quét cô lập Bundle & SW** | `Select-String dist\assets\*.js, dist\sw.js` | **PASS** (`generativelanguage.googleapis.com=0`, `GEMINI_API_KEY=0`, `Phase4TestVaultProvider=0`, `createMockVault=0`, `reserveBudgetAtomic=0`, `AIzaSy=0`, `GEMINI_LIVE_ENABLED=0`, `AI_CLOUD_WORKSPACE_ENABLED=0`; `x-goog-api-key=1` là biểu thức regex của `redactAiSecrets`) |
| **Root Vitest (Full)** | `cd D:\MyLife; npm.cmd test` | **PASS** — **`35 passed (35)` files, `181 passed (181)` tests** (`103.99s`) |
| **Gateway TypeScript** | `cd D:\MyLife\ai-gateway; npm.cmd run typecheck` | **PASS** (`0` errors) |
| **Gateway Vitest (Full)** | `cd D:\MyLife\ai-gateway; npm.cmd test` | **PASS** — **`11 passed (11)` files, `56 passed (56)` tests** (`228.30s`) |
| **Chrome CDP UI & Offline SW** | `vite preview 127.0.0.1:4199` + `run_ai613_cdp.mjs` (`Chrome/158.0.8127.108`) | **PASS (4/4)** — `home_2tabs_and_budget`, `ai613_status_banner`, `emergency_stop_and_quest_flow`, `offline_sw_reload` (`offlineSwActive: true`), 4 viewport iPhone (`375x667`, `390x844`, `393x852`, `430x932`) `scrollWidth === innerWidth`, `consoleErrors: []`, `failedRequests: []`; đã dừng preview server sạch |

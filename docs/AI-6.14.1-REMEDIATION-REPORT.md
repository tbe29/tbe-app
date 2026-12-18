# BÁO CÁO KHẮC PHỤC BẢO MẬT AI-6.14.1 — MYLIFE

**Dự án:** `D:\MyLife` (Personal OS + RPG + AI Agent + Local AI Gateway)  
**Ngày hoàn tất:** 2026-12-15  
**Nhánh Git:** `fix/ai-6.14.1`  
**Baseline commit (`HEAD`):** `e6cdae7` (`chore: establish initial MyLife baseline`)  
**Chi phí API thực tế phát sinh:** **`0 VND`** (`0` request mạng thật gửi ra Gemini hoặc API trả phí)  
**Trạng thái triển khai Cloud / Production:** **KHÔNG ĐỤNG CHẠM** (Netlify, Cloudflare Workers/D1 cloud, Vault encryption, Finance/Journal, Backup/Restore, UX 2 tab `Trang chủ` & `Cài đặt` giữ nguyên)

---

## 1. Tóm tắt điều hành & Kết luận cuối cùng

**Kết luận phạm vi AI-6.14.1:** **`PASS`**

Toàn bộ các lỗ hổng bảo mật đã được phê duyệt trong phạm vi AI-6.14.1 (**HIGH-1**, **HIGH-2A**, **HIGH-2B**, **HIGH-2C**, **MEDIUM-1**) đã được khắc phục trực tiếp ở tầng xử lý thấp nhất trên nhánh `fix/ai-6.14.1`, kèm bộ kiểm thử hồi quy mới và tái chạy toàn bộ lint, typecheck, build, quét bundle và Chrome CDP E2E. Các thay đổi được giữ ở trạng thái chưa commit trong working tree để bạn rà soát trước khi duyệt bước tiếp theo.

---

## 2. Nguyên nhân gốc & Cách khắc phục chi tiết

### [HIGH-1] Cô lập hoàn toàn chế độ synthetic khỏi mạng thật
- **Nguyên nhân gốc:**
  1. [GeminiFreeSyntheticProvider](file:///D:/MyLife/ai-gateway/src/providers/geminiProvider.ts#L83-L145) trước đây gán `this.fetcher = params.fetcher ?? fetch` (`globalThis.fetch`).
  2. [classifySandboxProviderConfiguration](file:///D:/MyLife/ai-gateway/src/providers/aiProvider.ts#L44-L180) và [resolveAiProvider](file:///D:/MyLife/ai-gateway/src/providers/aiProvider.ts#L183-L220) coi `AI_PROVIDER_MODE='gemini_free_synthetic'` là `valid: true` ngay cả khi `GEMINI_LIVE_ENABLED='false'` (hoặc bỏ trống), đồng thời không kiểm tra allowlist model cho `gemini_free_synthetic`.
  3. [prepareAndReserveGatewayExecution](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L250-L360) suy diễn hợp lệ miễn phí từ `GEMINI_BILLING_VERIFIED !== 'false'` thay vì yêu cầu opt-in tường minh, và không bật `requireVerifiedPricing: true`.
- **Khắc phục đã triển khai:**
  - Tại [geminiProvider.ts](file:///D:/MyLife/ai-gateway/src/providers/geminiProvider.ts#L83-L145): xóa fallback mặc định sang `globalThis.fetch`; lưu tham chiếu `REAL_GLOBAL_FETCH_REF`. Nếu `!this.liveEnabled` và không có mock `fetcher` được inject tường minh (khác `globalThis.fetch` / `REAL_GLOBAL_FETCH_REF`), hàm `generateStructuredPlan` chặn fail-closed ngay lập tức với `errorCode: 'GEMINI_LIVE_DISABLED_IN_SANDBOX'`, không tạo request mạng.
  - Tại [aiProvider.ts](file:///D:/MyLife/ai-gateway/src/providers/aiProvider.ts#L118-L220): `classifySandboxProviderConfiguration` kiểm tra allowlist `ALLOWED_GEMINI_SANDBOX_MODELS` cho cả `gemini_free_synthetic` lẫn `gemini_live_prepared`, và khi `GEMINI_LIVE_ENABLED` đang khóa `false`, đánh dấu `gemini_free_synthetic` là `valid: false`, `liveEnabled: false`, `diagnosticCode: 'LIVE_DISABLED'`, `blockReasonCode: 'GEMINI_LIVE_DISABLED_IN_SANDBOX'`. `resolveAiProvider` chỉ cho phép `mock` / `synthetic` (chạy hoàn toàn cục bộ bằng `MockAiProvider`, không cần API key), mọi đường external khác đều ném `CostGovernorError`.
  - Tại [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L304-L356): bắt buộc `GEMINI_BILLING_VERIFIED === 'true'` (opt-in tường minh, không suy diễn từ `!== 'false'`) cho mọi route ngoài non-override, và truyền `requireVerifiedPricing: !hasLocalTestOverride` vào `computeWorstCaseGatewayReservationVnd`.

### [HIGH-2A] Xác thực & kẹp trần cấu hình ngân sách phía Server/D1
- **Nguyên nhân gốc:** `resolveConservativeRequestLimits` cho phép `MAX_COST_PER_REQUEST_VND` tới `1.600` và `MAX_JOBS_PER_MONTH` tới `1.000`; `reserveBudgetAtomic` đọc trực tiếp cột từ bảng D1 `budget_policies` mà không clamp.
- **Khắc phục đã triển khai:**
  - Tại [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L1-L162): thêm `parseStrictPositiveIntCap` giới hạn cứng `MAX_COST_PER_REQUEST_VND` trong `1..500` VND/request và `MAX_JOBS_PER_MONTH` trong `1..300` job/tháng (chỉ nhận chuỗi số nguyên dương `/^\d+$/`).
  - Thêm `sanitizeAndClampBudgetPolicy` (gọi trong cả `ensureDefaultBudgetPolicy` lẫn `reserveBudgetAtomic`): từ chối fail-closed (`FAIL_CLOSED_POLICY_INVALID`) với mọi trường âm/NaN/Infinity và kẹp `Math.min` mọi giá trị đọc từ D1 theo hằng số bất biến (`monthly_hard_cap_vnd <= 50.000`, `internal_stop_vnd <= 45.000`, `daily_hard_cap_vnd <= 1.600`, `max_jobs_per_day <= 25`, `max_tokens_per_call <= 4.000`, `max_output_tokens <= 1.000`, `max_concurrency <= 1`).

### [HIGH-2B] Chặn `NaN`, `Infinity`, `-Infinity`, số âm & chuỗi lỗi
- **Nguyên nhân gốc:** Client `aiControlStore.ts` dùng `Math.min(50_000, Number(...))` tạo ra `NaN` làm điều kiện `>= NaN` trả về `false`; client không clamp `maxCostPerRequestVnd`, `maxJobsPerDay`, `maxJobsPerMonth`; một số tham số token/chi phí trên Gateway chỉ dùng `Math.max(0, Math.floor(...))`.
- **Khắc phục đã triển khai:**
  - Server: [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L290-L320), [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L50-L120), [pricing.ts](file:///D:/MyLife/ai-gateway/src/cost/pricing.ts#L205-L235) kiểm tra chặt `Number.isFinite` và `>= 0` / `> 0` trước mọi phép tính hoặc truy vấn SQL.
  - Client: [aiControlStore.ts](file:///D:/MyLife/src/services/ai/aiControlStore.ts#L120-L240) và [localCostGovernor.ts](file:///D:/MyLife/src/services/ai/localCostGovernor.ts#L130-L380) thêm `Number.isFinite`, kiểm tra ledger lỗi/âm, clamp toàn bộ trần `50.000 / 45.000 / 1.600 / 500 / 25 / 300 / 4.000 / 1.000`, và chuyển `emergencyStopStatus = 'unknown_fail_closed'` khi phát hiện dữ liệu số bị hỏng trong `localStorage`.

### [HIGH-2C] Xóa/tạo lại Workspace không được reset bộ đếm sử dụng
- **Nguyên nhân gốc:** `deleteCloudWorkspacePreservingMonthlyBudget` chỉ lưu `budget_month_counters`, trong khi `reserveBudgetAtomic` không cộng `retained_calls` và không có bảng lưu giữ bộ đếm theo ngày (`budget_day_counters`).
- **Khắc phục đã triển khai:**
  - Tạo migration [0005_budget_day_retention.sql](file:///D:/MyLife/ai-gateway/migrations/0005_budget_day_retention.sql) định nghĩa bảng `budget_day_counters (user_id, usage_date, retained_cost_vnd, retained_calls, expires_at, updated_at)`.
  - Cập nhật [workspaceStore.ts](file:///D:/MyLife/ai-gateway/src/workspace/workspaceStore.ts#L835-L980): tổng hợp theo `usage_month` và `usage_date` từ cả `usage_ledger` lẫn `budget_reservations` đang mở (`status = 'reserved'`), ghi `budget_month_counters` + `budget_day_counters` và xóa dữ liệu workspace trong cùng `db.batch(...)`.
  - Cập nhật [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L430-L670): `reserveBudgetAtomic` cộng `budget_day_counters.retained_cost_vnd` vào hạn mức ngày, cộng `retained_calls` từ cả `budget_day_counters` và `budget_month_counters` vào kiểm tra `25/ngày` và `300/tháng`; `getUsageSummaryForUser` và `purgeExpiredBudgetCounters` cập nhật tương ứng.

### [MEDIUM-1] Chặn `simulateFault` vượt rào chế độ `gemini_live_prepared`
- **Nguyên nhân gốc:** `prepareAndReserveGatewayExecution` tại [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L268-L283) chỉ kiểm tra `cfgInspection.normalizedMode === 'invalid'`, khiến `simulateFault` lách qua `gemini_live_prepared` và chạy `MockAiProvider`.
- **Khắc phục đã triển khai:** Tại [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L268-L295), kiểm tra `!cfgInspection.valid` (bắt trọn `gemini_live_prepared`, `gemini_free_synthetic`, `gemini_live_enabled`, `gemini_paid`, `invalid`) và yêu cầu `ENVIRONMENT === 'local_synthetic_test' && ALLOW_TEST_FAULTS === 'true'` ở ngay tầng enforcement trước khi cho chạy fault simulation.

---

## 3. Danh sách file đã thay đổi / tạo mới

| Trạng thái | File | Mục đích |
| :---: | :--- | :--- |
| `M` | [ai-gateway/src/providers/geminiProvider.ts](file:///D:/MyLife/ai-gateway/src/providers/geminiProvider.ts) | HIGH-1: khóa `globalThis.fetch`, bắt buộc stub `fetcher` tường minh |
| `M` | [ai-gateway/src/providers/aiProvider.ts](file:///D:/MyLife/ai-gateway/src/providers/aiProvider.ts) | HIGH-1: khóa `gemini_free_synthetic` & allowlist model khi live tắt |
| `M` | [ai-gateway/src/cost/costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts) | HIGH-1, HIGH-2B, MEDIUM-1: opt-in billing, FX/token finite check, chặn `simulateFault` sai mode |
| `M` | [ai-gateway/src/cost/costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts) | HIGH-2A/B/C: hạ env cap `500`/`300`, clamp D1, cộng `retained_calls` & `budget_day_counters` |
| `M` | [ai-gateway/src/cost/pricing.ts](file:///D:/MyLife/ai-gateway/src/cost/pricing.ts) | HIGH-2B: chặn `maxOutputTokens` không hợp lệ trong preflight |
| `M` | [ai-gateway/src/workspace/workspaceStore.ts](file:///D:/MyLife/ai-gateway/src/workspace/workspaceStore.ts) | HIGH-2C: lưu giữ bộ đếm ngày/tháng + active reservations qua `db.batch` khi xóa workspace |
| `A` | [ai-gateway/migrations/0005_budget_day_retention.sql](file:///D:/MyLife/ai-gateway/migrations/0005_budget_day_retention.sql) | HIGH-2C: bảng `budget_day_counters` tách khỏi dữ liệu workspace xóa được |
| `M` | [src/services/ai/aiControlStore.ts](file:///D:/MyLife/src/services/ai/aiControlStore.ts) | HIGH-2B/A: `Number.isFinite`, sanitize ledger, clamp toàn bộ trần `localStorage` |
| `M` | [src/services/ai/localCostGovernor.ts](file:///D:/MyLife/src/services/ai/localCostGovernor.ts) | HIGH-2A/B: clamp & fail-closed mọi input/policy `NaN`/`Infinity`/âm |
| `M` | [ai-gateway/tests/d1TestHarness.ts](file:///D:/MyLife/ai-gateway/tests/d1TestHarness.ts) | Hỗ trợ reset bảng `budget_day_counters` giữa các test D1 |
| `M` | [ai-gateway/tests/ai6-remediation-readiness.test.ts](file:///D:/MyLife/ai-gateway/tests/ai6-remediation-readiness.test.ts) | Cập nhật test cũ vốn dùng `globalThis.fetch` sang kiểm chứng chặn live + stub injected |
| `M` | [ai-gateway/tests/cost-and-agent.test.ts](file:///D:/MyLife/ai-gateway/tests/cost-and-agent.test.ts) | Cập nhật test cũ vốn dùng `globalThis.fetch` sang kiểm chứng `GEMINI_LIVE_DISABLED_IN_SANDBOX` |
| `M` | [tests/phase-ai6-cto-audit.test.ts](file:///D:/MyLife/tests/phase-ai6-cto-audit.test.ts) | Chuyển bản ghi ledger cũ về `2026-12-01` để test giới hạn tháng `45k` không bị trần ngày `1.600` chặn trước |
| `A` | [ai-gateway/tests/ai6.14.1-remediation.test.ts](file:///D:/MyLife/ai-gateway/tests/ai6.14.1-remediation.test.ts) | 4 test suite hồi quy chuyên biệt cho Gateway (HIGH-1, HIGH-2A/B/C, MEDIUM-1) |
| `A` | [tests/phase-ai6.14.1-remediation.test.ts](file:///D:/MyLife/tests/phase-ai6.14.1-remediation.test.ts) | 2 test hồi quy client (cờ tắt & làm cứng số/NaN phía client) |
| `A` | [docs/AI-6.14.1-REMEDIATION-REPORT.md](file:///D:/MyLife/docs/AI-6.14.1-REMEDIATION-REPORT.md) | Báo cáo hoàn tất AI-6.14.1 |

---

## 4. Kết quả kiểm thử, Lint, Build & CDP E2E (Chạy sau lần sửa code/test cuối cùng)

| Hạng mục | Lệnh thực thi | Kết quả quan sát được |
| :--- | :--- | :--- |
| **Root ESLint** | `cd D:\MyLife; npm.cmd run lint` | **PASS** — `0` lỗi |
| **Root TypeScript & Vite Build** | `npx.cmd tsc -b; npm.cmd run build` | **PASS** — `107` modules (`630ms`), `dist/index.html 1.29 kB`, `dist/sw.js 4.14 kB`, `dist/assets/index-DBq_6_oR.js 392.48 kB` (`113.51 kB` gzip) |
| **Quét cô lập Bundle & SW** | `Select-String dist\assets\*.js, dist\sw.js -CaseSensitive` | **PASS** — `1` match `GEMINI_API_KEY` tại `index-DBq_6_oR.js:16` (là hằng tên mã lỗi `'GEMINI_API_KEY_MISSING'` tại `geminiAdapter.ts:583`). `0` secret (`AIza...`, `ya29...`), `0` URL `generativelanguage.googleapis.com`, `0` code Gateway D1/SQL, `0` test fixture |
| **Root Vitest (Toàn bộ)** | `cd D:\MyLife; npm.cmd test` | **PASS** — **35 passed (35)** files, **180 passed (180)** tests (`54.54s`), gồm [phase-ai6.14.1-remediation.test.ts](file:///D:/MyLife/tests/phase-ai6.14.1-remediation.test.ts) (`2/2`) |
| **Gateway TypeScript** | `cd D:\MyLife\ai-gateway; npm.cmd run typecheck` | **PASS** — `0` lỗi |
| **Gateway Vitest (Toàn bộ)** | `cd D:\MyLife\ai-gateway; npm.cmd test` | **PASS** — **10 passed (10)** files, **47 passed (47)** tests (`122.88s`), gồm [ai6.14.1-remediation.test.ts](file:///D:/MyLife/ai-gateway/tests/ai6.14.1-remediation.test.ts) (`4/4`) |
| **Chrome CDP E2E** | `vite preview --host 127.0.0.1 --port 4199 --strictPort` + `run_ai613_cdp.mjs` (`Chrome/158.0.8127.108`) | **PASS (4/4)** — `home_2tabs_and_budget` (`["Trang chủ","Cài đặt"]`), `ai613_status_banner`, `emergency_stop_and_quest_flow`, `offline_sw_reload` (`offlineSwActive: true`); 4 viewport (`375x667`, `390x844`, `393x852`, `430x932`) `scrollWidth === innerWidth`; `consoleErrors: []`, `failedRequests: []`; đã tắt preview daemon sạch |

---

## 5. Xác nhận các đảm bảo an toàn cốt lõi

1. **Cô lập mạng ở chế độ Synthetic:** `mock` và `synthetic` chạy hoàn toàn cục bộ với `0` API key và `0` `fetch`; `gemini_free_synthetic` bị chặn ở cả `classifySandboxProviderConfiguration`, `resolveAiProvider`, `costEnforcement`, và tầng thấp nhất `GeminiFreeSyntheticProvider` khi `GEMINI_LIVE_ENABLED=false` (`0` lần gọi `globalThis.fetch` được xác nhận).
2. **Sổ cái sử dụng sống sót qua xóa/tạo lại Workspace:** [workspaceStore.ts](file:///D:/MyLife/ai-gateway/src/workspace/workspaceStore.ts) lưu giữ đồng thời `budget_month_counters` và `budget_day_counters` (cộng cả `retained_cost_vnd` và `retained_calls`, bao gồm reservation đang mở) trong cùng batch xóa, và `reserveBudgetAtomic` cộng cả 2 bảng này vào mọi kiểm tra giới hạn.
3. **Ba trần chi phí phía Server (cộng dồn):**
   - Trần chi tiêu tháng tuyệt đối: **`50.000 VND/tháng`** (kèm ngưỡng dừng nội bộ **`45.000 VND`** và trần ngày **`1.600 VND`**).
   - Chi phí tối đa mỗi request: **`500 VND/request`**.
   - Số lượt tối đa mỗi tháng: **`300 job/tháng`** (kèm **`25 job/ngày`**).
   - Mọi giới hạn là điều kiện AND cộng dồn: chạm trần `50.000 VND` luôn chặn thực thi kể cả khi chưa tới `500 VND/request` hay `300 job/tháng`.
4. **Cờ an toàn giữ nguyên TẮT:** `AI_GEMINI_LIVE_ENABLED = false` (`aiContracts.ts:9`), `AI_CLOUD_WORKSPACE_ENABLED = false` (`featureFlag.ts:5`), `GEMINI_LIVE_ENABLED="false"` (`.dev.vars.example:8`), `AI_PROVIDER_MODE="mock"` (`wrangler.jsonc:10`, `.dev.vars.example:7`).
5. **Chi phí thực tế:** **`0 VND`**.

---

## 6. Các vấn đề HOÃN LẠI (Ngoài phạm vi AI-6.14.1 — Không chỉnh sửa)

- **MEDIUM-2:** Giải mã trước khi lọc category trên store `quests` trong `adaptiveDifficultyService.ts` (không ảnh hưởng Finance/Journal).
- **MEDIUM-3:** Số lượt retry (`attempt_no > 0`) và vị trí kiểm tra count sau atomic insert khi `max_concurrency > 1`.
- **LOW-1:** Thiếu `diagnosticCode`/`executionAttribution` ở 2 nhánh trả về lỗi của `jobRunner.ts`.
- **LOW-2:** Cờ legacy `allowAutoCreateL2Quests`/`allowWhenFeatureFlagOff` trong `syncValidator.ts` (đang bị khóa bởi `AI_CLOUD_WORKSPACE_ENABLED = false`).

---

## 7. Giới hạn còn lại & Mốc đề xuất tiếp theo

- **Chưa kiểm chứng được (`NOT TESTABLE`):** Kết nối Gemini API thực tế, hạn mức/billing thực tế trên Google Cloud, và hành vi Safari/PWA trên iPhone vật lý.
- **Đề xuất tiếp theo:**
  1. Bạn rà soát `git diff` trên nhánh `fix/ai-6.14.1` rồi cho phép commit các thay đổi AI-6.14.1.
  2. Chạy một vòng kiểm toán độc lập ngắn (**AI-6.14.2 / Pre-Live Gate**) xác nhận lại trước khi xem xét bất kỳ bước nào liên quan tới Gemini Live hay `MEDIUM-2`/`MEDIUM-3`.

---

## 8. Trạng thái Git hiện tại

- **Nhánh hiện tại:** `fix/ai-6.14.1`
- **Baseline commit (`HEAD`):** `e6cdae7 chore: establish initial MyLife baseline`
- **Working tree:** Chứa đúng 12 file sửa đổi + 3 file mới (`0005_budget_day_retention.sql`, `ai-gateway/tests/ai6.14.1-remediation.test.ts`, `tests/phase-ai6.14.1-remediation.test.ts`) + báo cáo này (`docs/AI-6.14.1-REMEDIATION-REPORT.md`), chưa commit/push/deploy.

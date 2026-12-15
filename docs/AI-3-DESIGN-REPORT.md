# MyLife — Phase AI-3 Design Report (Background Agent Platform)

- **Workspace:** `D:\MyLife`
- **Phase:** `AI-3` (`DESIGN-ONLY` — Chưa sửa source code, chưa chạy migration mới, chưa tạo Cloud resource, chưa deploy)
- **Date:** `2026-12-12`
- **Actual Cost Incurred:** **0 VND**

---

## 1. Những gì đã khảo sát từ codebase thực tế

Đã đọc trực tiếp cấu trúc và mã nguồn hiện có (không suy đoán theo tài liệu cũ):
- `ai-gateway/src/index.ts` & `ai-gateway/wrangler.jsonc`: Hiện chỉ có HTTP `fetch()` handler; chưa có `scheduled()` handler và chưa khai báo `triggers.crons`.
- `ai-gateway/src/agent/jobRunner.ts` *(thư mục thực tế là `agent/`, không phải `agents/`)*: Chạy đồng bộ trong `POST /v1/jobs`, đọc `synthetic_contexts`, chưa có `lease_owner`/`lease_expires_at`, chưa nối với `aiContextBuilder.ts`.
- `ai-gateway/src/cost/costGovernor.ts`: Đã có `reserveBudgetAtomic()` (`budget_reservations`), `budget_month_counters`, `usage_ledger` idempotent, timezone `Asia/Ho_Chi_Minh`, `50k`/`45k`/`1.6k` VND caps, `paid_api_locked = 1`.
- `ai-gateway/src/auth/deviceAuth.ts`: Đã có ECDSA P-256 PoP + JWT (`iss`/`aud`/`alg`/`exp`) + anti-replay nonce + revocation.
- `ai-gateway/src/workspace/workspaceStore.ts` & `aiContextBuilder.ts`: Đã có 4-layer permission enforcement, Study Notes metadata-only/per-note opt-in, agent-scoped context builder, Delete Cloud Workspace giữ bộ đếm tháng.
- `ai-gateway/migrations/0001..0003`: Đã có 23 bảng D1 (`job_queue` hiện dùng 11 status cũ gồm `triggered`, `failed_dlq`).
- `src/services/aiSync/*`: Đã có `featureFlag.ts` (`AI_CLOUD_WORKSPACE_ENABLED = false`), `projectionBuilder.ts`, `syncValidator.ts` (CAS Phase 6.9–7.1 + tombstones), `syncCoordinator.ts` (concurrent coalescing + retry + `local_only_fallback`), chưa import vào `App.tsx` hay UI.

---

## 2. Những gì đã thiết kế (5 tài liệu kiến trúc + báo cáo này)

1. [AI-3-BACKGROUND-AGENT-DESIGN.md](file:///d:/MyLife/docs/AI-3-BACKGROUND-AGENT-DESIGN.md) — Kiến trúc 6 lớp mở rộng cho Cron Background Platform, 2 Sequence Diagrams (Background Adaptive Dispatch & PWA Reopen CAS Pull), ranh giới khi PWA đóng, Observability (`job_attempts`, structured JSON log redacted), Crash/Lease Recovery, và thiết kế tương lai `Settings > AI Control Center` (giữ nguyên Home + Settings).
2. [AI-3-JOB-STATE-MACHINE.md](file:///d:/MyLife/docs/AI-3-JOB-STATE-MACHINE.md) — Danh mục Job Types (`P0–P3`), State Machine chuẩn (`queued -> claimed -> validating -> gathering_context -> planning -> executing -> verifying -> completed` + nhánh `deferred`, `retry_wait`, `failed`, `cancelled`, `expired`), phân tách trạng thái lưu D1 vs RAM Worker, đề xuất mở rộng D1 `job_queue` + `job_attempts` cho `0004` tương lai, và SQLite Atomic Claim/Lease Lock.
3. [AI-3-SCHEDULER-AND-ORCHESTRATOR.md](file:///d:/MyLife/docs/AI-3-SCHEDULER-AND-ORCHESTRATOR.md) — Thiết kế đúng 3 Cloudflare Cron Triggers Free (`*/15 * * * *`, `0 17 * * *`, `0 12 * * 0`), adaptive debouncing bằng `input_hash`, giới hạn `1` LLM job/cron để giữ `< 10ms` CPU, Deterministic Rule Engine chạy trước Gemini, Model Routing Interface và Budget Throttling.
4. [AI-3-SECURITY-AND-COST-REVIEW.md](file:///d:/MyLife/docs/AI-3-SECURITY-AND-COST-REVIEW.md) — Permission Guard 3 chốt (Pre-claim -> Context Builder -> Mid-flight Commit), Cost Governor 3 chốt chống race giữa Cron & HTTP Worker, Threat Model 6 rủi ro đặc thù Background Scheduler, và phân tích quota Cloudflare Free (`~2.914` cron calls/tháng ≈ `0.1%` hạn mức Workers Free, `0 VND`).
5. [AI-3-IMPLEMENTATION-PLAN.md](file:///d:/MyLife/docs/AI-3-IMPLEMENTATION-PLAN.md) — Lộ trình 5 bước nhỏ (`AI-3.1 -> AI-3.5`) kèm tiêu chí test & cổng phê duyệt rõ ràng.

---

## 3. Giả định chưa xác minh, Rủi ro & Điểm cần chốt trước khi triển khai

### Giả định chưa xác minh
1. **Ngân sách CPU thực tế trên Cloudflare Workers Free (`workerd` remote):** Trong local Miniflare, WebCrypto `HKDF + AES-GCM` + SQL D1 chạy rất nhanh, nhưng khi decrypt cùng lúc 20 `study_note_opt_ins` + 1 `context_profiles` + build JSON + `fetch` Gemini trên remote Workers Free, cần benchmark CPU time thực tế dưới ngưỡng `10ms` (có thể cần hạ batch xuống `<= 10` notes nếu sát trần `10ms`).
2. **Google AI Pro Developer Credits (`$10/tháng`):** Vẫn chưa kiểm tra trên màn hình AI Studio thật xem có yêu cầu nạp cọc Prepay `~$5` ban đầu hay không -> giữ mặc định `MockAiProvider` / `paid_api_locked = 1` ở mọi bước AI-3 local.
3. **Google Calendar OAuth & iOS Web Push:** Vẫn giữ nguyên ở AI-3 (hoãn sang Phase AI-6 theo lộ trình).

### Rủi ro còn tồn tại
- **Cloudflare Free Cron Drift / No Infrastructure Retry:** Cron có thể trễ vài chục giây hoặc bị bỏ qua nếu mạng biên sự cố -> đã giảm thiểu bằng thiết kế `job_queue` bền vững trong D1 để tick sau tự nhặt.
- **Lệch trạng thái giữa PWA đóng và Cloud:** Nếu user sửa Task offline trên iPhone rồi đóng app trước khi sync, Quest do Cron sinh đêm đó sẽ dựa trên bản cũ -> được bảo vệ an toàn bởi `base_local_updated_at` + CAS khi PWA mở lại (`conflict_preserved_local`).
- **Tương thích trạng thái `0001` (`triggered`/`failed_dlq`) khi lên `0004`:** Migration `0004` tương lai phải map sạch `triggered -> queued` và `failed_dlq -> failed`, đồng thời cập nhật type `JobStatus` trong `ai-gateway/src/types.ts` và các test AI-1/1.1/2.1 tương ứng.

### Những điểm cần giải quyết trước khi bắt đầu code AI-3
1. Chốt **Debounce window** mặc định sau `/v1/sync/push` (`10 phút` như đề xuất hay khác?).
2. Chốt khi nào bắt đầu **AI-3.1–AI-3.4 (Backend/Cron local trong `ai-gateway/`)** trước, và tạm hoãn **AI-3.5 (UI `AI Control Center` trong `Settings`)** cho tới khi backend AI-3 qua kiểm thử độc lập, đúng không?

---

## 4. Đề xuất thứ tự triển khai AI-3 (khi được phê duyệt)
1. **AI-3.1:** Migration `0004` + map trạng thái tương thích trên D1 local.
2. **AI-3.2:** `jobQueueStore.ts` (Atomic lease, reclaim, exponential retry, cancel) + unit/concurrency tests.
3. **AI-3.3:** `orchestrator.ts` + `deterministicRules.ts` + nối `aiContextBuilder.ts` + mid-flight permission/stop check.
4. **AI-3.4:** `scheduled()` handler + 3 cron triggers trong `wrangler.jsonc` + Miniflare cron/race regression tests.
5. **AI-3.5 (tùy chọn phê duyệt riêng):** UI `Settings > AI Control Center` giữ feature flag OFF mặc định.

---

## 5. Xác nhận tuân thủ ranh giới Design-Only
- **Không sửa code:** `D:\MyLife\src\`, `D:\MyLife\ai-gateway\src\`, `D:\MyLife\tests\`, `package.json`, `wrangler.jsonc` giữ nguyên 100%.
- **Không chạy hoặc tạo migration mới** trong `ai-gateway/migrations/`.
- **Không tạo Cloudflare resource, không bật billing, không gọi Gemini API thật, không bật feature flag, không dùng dữ liệu thật, không thay đổi Vault/Finance/OAuth/Netlify, không deploy.**

**Trạng thái:** Hoàn tất **Phase AI-3 Design**. Đã dừng và chờ đánh giá của bạn trước khi chuyển sang bước implementation nào.

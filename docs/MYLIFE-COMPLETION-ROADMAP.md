# MYLIFE — LỘ TRÌNH HOÀN THIỆN TĂNG TỐC (ACCELERATED COMPLETION ROADMAP)

**Nguyên tắc thiết kế lộ trình:** Gom gọn thành **5 Workstreams lớn**, sắp xếp theo thứ tự phụ thuộc kỹ thuật và độ an toàn dữ liệu; không chia nhỏ vụn vặt; **tách biệt hoàn toàn** lộ trình hoàn thiện & phát hành MyLife Local-First PWA (0 VND, sẵn sàng sớm) khỏi nhánh kích hoạt Cloud/Paid AI (bị chặn bởi `M-1`).

---

## Tổng quan phụ thuộc giữa 5 Workstreams

```
WS-1 (Chốt Security & Git Baseline: AI-6.14.x + Commit/Merge)
  ├──▶ WS-2 (Hoàn thiện Quy trình Học tập & TFT + Kết nối RPG/Quest Local)
  │       └──▶ WS-3 (Trải nghiệm iPhone/PWA, Offline Calendar Snapshot & Phát hành Local PWA v2)
  └──▶ WS-4 (Kiến trúc Danh tính M-1 + Xác minh Bảng giá -> Mở khóa Gemini Controlled Live)
          └──▶ WS-5 (Cloud Workspace & Background Agent Production Rollout — Tùy chọn)
```

---

## Workstream 1 — Chốt Security Hardening & Ổn định Baseline Git *(Ưu tiên #1 — Mốc tốt nhất tiếp theo)*

- **Phạm vi chính xác:**
  - Nghiệm thu toàn bộ thay đổi trên nhánh `fix/ai-6.14.1` (bao gồm `AI-6.14.1`, `AI-6.14.2`, và 5 điểm làm cứng `D-1`..`D-5`).
  - Commit sạch theo nhóm logic (Gateway Cost/Workspace hardening · Client Numeric/Adapter hardening · Tests & Docs), merge về nhánh chính cục bộ sau khi người dùng phê duyệt.
  - Chuẩn hóa `.gitattributes` (LF/CRLF) để loại bỏ cảnh báo CRLF trên Windows.
- **Files / Modules ảnh hưởng:**
  - `ai-gateway/src/cost/*`, `ai-gateway/src/workspace/workspaceStore.ts`, `ai-gateway/src/agent/*`, `ai-gateway/src/providers/*`, `ai-gateway/migrations/0005_budget_day_retention.sql`
  - `src/services/ai/*`, `src/features/quest/adaptiveDifficultyService.ts`
  - `tests/phase-ai6.14.1-remediation.test.ts`, `ai-gateway/tests/ai6.14.1-remediation.test.ts`, `ai-gateway/tests/ai6.14.2-remediation.test.ts`, `.gitattributes`
- **Phụ thuộc:** Đã hoàn tất kiểm toán Ultra-High và 100% test PASS.
- **Rủi ro:** Xung đột dòng kết thúc LF/CRLF khi commit; không được để lộ `.env.local` hay `.dev.vars` vào commit.
- **Tiêu chí nghiệm thu (Acceptance Criteria):**
  - `git diff --cached` đã kiểm tra `0` secret và `0` thay đổi Finance/Journal/Vault/Backup.
  - Toàn bộ Root (`181/181`), Gateway (`56/56`), Lint (`0`), Build (`0`), Bundle Scan (`0` rò rỉ), Chrome CDP (`4/4`) PASS trên commit chốt.
- **Kiểm thử tự động yêu cầu:** Toàn bộ suite Root + Gateway + bundle scan.
- **Yêu cầu người dùng phê duyệt tường minh:** **CÓ** (cho thao tác `git commit` và merge nhánh).

---

## Workstream 2 — Hoàn thiện Quy trình Học tập & TFT gắn chặt RPG/Quest *(Ưu tiên #2 — Local-First, 0 VND)*

- **Phạm vi chính xác:**
  - **Study Session Timer & Reflection (Study Notes + Study Quest):** Thêm bộ đếm phiên tập trung nhẹ (15/25/45 phút) gắn trực tiếp với Study Quest đang chạy (`in_progress`) để ghi nhận `actualMinutes` thật thay vì nhập tay, giúp `Adaptive Difficulty` và `Progress Intelligence` có dữ liệu chuẩn xác.
  - **TFT Practice & Match Review Log (Local Vault, mã hóa AES-GCM):** Thêm màn hình nhật ký luyện TFT gọn nhẹ (comp/bài đánh, xếp hạng 1–8, 1 điểm làm tốt, 1 lỗi cần sửa, mục tiêu bài luyện tiếp theo) lưu trong Vault cục bộ có CAS + Generation Guard + tương thích Backup/Restore, cung cấp dữ liệu đầu vào thật cho nhánh kỹ năng `tft` (6 node Skill Tree) và Quest Master cục bộ.
  - **Tinh gọn luồng RPG -> Quest -> Home:** Cho phép người dùng truy cập nhanh Quest đang chạy (`in_progress`) và đánh dấu hoàn thành / xem tiến độ kỹ năng gọn mà vẫn giữ đúng 2 tab chính `Trang chủ` và `Cài đặt`.
- **Files / Modules ảnh hưởng:**
  - Mới/Mở rộng: `src/features/StudyNotesSection.tsx`, `src/features/quest/QuestApprovalSection.tsx`, `src/features/rpg/RpgDashboardSection.tsx`, `src/features/tft/TftPracticeSection.tsx` + `tftPracticeService.ts`, `src/types/models.ts` (bổ sung module optional tương thích ngược), `src/services/validation/validators.ts`, `src/services/validation/moduleRegistry.ts`, `src/features/settings/SettingsSection.tsx`.
- **Phụ thuộc:** Workstream 1 đã commit sạch baseline.
- **Rủi ro:** Thêm module Vault mới phải bảo đảm tương thích ngược 100% với Backup cũ (file backup không có module mới vẫn restore sạch, không làm hỏng IndexedDB schema v hiện tại).
- **Tiêu chí nghiệm thu:**
  - Backup/Restore round-trip bảo toàn cả dữ liệu cũ (Finance, Tasks, Goals, Habits, Journal, Quests, RPG) lẫn dữ liệu TFT/Study session mới.
  - CAS + Generation Guard bao phủ mọi thao tác tạo/sửa/xóa.
  - Không thay đổi công thức XP v1, không tạo XP tự động nếu người dùng chưa hoàn thành Quest.
- **Kiểm thử tự động yêu cầu:** Unit + integration tests (InMemory & fake-indexeddb parity, CAS/Generation Guard, Backup/Restore backward compatibility, AI scope isolation).
- **Yêu cầu người dùng phê duyệt tường minh:** **KHÔNG** cho triển khai local; **CÓ** trước khi deploy production.

---

## Workstream 3 — Trải nghiệm iPhone/PWA, Offline Calendar Snapshot & Phát hành Local PWA v2 *(Ưu tiên #3)*

- **Phạm vi chính xác:**
  - **Offline Calendar Snapshot (Read-only, mã hóa cục bộ):** Lưu snapshot lịch gần nhất vào Vault (hoặc cache có timestamp rõ ràng) để khi mất mạng hoặc mở lại PWA trên iPhone, lịch vẫn hiển thị trạng thái `connected_stale` trung thực thay vì trống trơn, kèm nút "Đồng bộ lại" 1 chạm.
  - **Tối ưu hiệu năng & Accessibility trên iPhone Safari:** Kiểm tra chunk sizes (`questExecutionService` `128.58 kB`, `index` `391.95 kB`), tap target `>= 44px`, contrast dark/light, safe-area inset trên iOS notch/Dynamic Island, và voiceover/keyboard focus ở RPG Dashboard & AI Control Center.
  - **Kiểm thử thiết bị iPhone thật + Phát hành Netlify Production (Local-Only AI, 0 VND):** Chạy checklist thực tế qua Tailscale Serve trước khi deploy lên `lucent-chebakia-a74962.netlify.app`.
- **Files / Modules ảnh hưởng:**
  - `src/features/GoogleCalendarSection.tsx`, `src/services/googleCalendarService.ts`, `src/App.css`, `src/features/rpg/RpgDashboardSection.tsx`, `src/features/ai/AiControlCenterSection.tsx`, `reports/iphone-device-test-checklist.md`.
- **Phụ thuộc:** Workstream 1 (và tùy chọn Workstream 2 nếu muốn gộp phát hành 1 lần).
- **Rủi ro:** Thay đổi Service Worker hoặc cache có thể ảnh hưởng người dùng iOS đang cài Home Screen PWA -> giữ nguyên cơ chế Cache-First App Shell nguyên tử đã kiểm chứng ở Phase 5.2/5.3.
- **Tiêu chí nghiệm thu:**
  - `0` lỗi console/network trên Safari iPhone thật; reload offline giữ App Shell và mở khóa Vault thật an toàn.
  - Giữ nguyên 100% dữ liệu người dùng thật trên production.
- **Kiểm thử tự động yêu cầu:** `phase5-2-sw-safety.test.ts`, `phase5-3-pwa-readiness.test.ts`, Chrome CDP 4 viewport + offline reload, và manual iPhone Safari sign-off.
- **Yêu cầu người dùng phê duyệt tường minh:** **CÓ** trước khi chạy `netlify deploy --prod`.

---

## Workstream 4 — Đóng Blocker M-1 (Server-Verified Identity) & Chuẩn bị Gemini Controlled Live *(Ưu tiên #4 — Bị chặn cho đến khi duyệt kiến trúc)*

- **Phạm vi chính xác:**
  - **Giải quyết M-1 triệt để:** Thiết kế và triển khai tầng xác thực chủ sở hữu phía server (`owner_principal_id` từ Cloudflare Access JWT hoặc Google OAuth ID token đã xác minh chữ ký phía server — **tuyệt đối không** dùng `device_id`/`publicKeySpki` phía client).
  - Ràng buộc `owner_principal_id` vào `pairing_codes`, `users`, `budget_month_counters`, `budget_day_counters` (migration `0006`) sao cho mọi workspace/tạo lại `user_id` của cùng 1 chủ sở hữu đều cộng dồn vào cùng trần `50.000 VND/tháng`, `45.000 VND stop`, `1.600 VND/ngày`, `25/ngày`, `300/tháng`.
  - **Xác minh bảng giá & gỡ cờ legacy:** Cập nhật quy trình xác minh đơn giá Gemini chính thức (`pricingVerified: true` kèm `pricingVersion` & ngày kiểm tra), gỡ bỏ `allowAutoCreateL2Quests`/`allowWhenFeatureFlagOff` (`LOW-2`) ở đường runtime, và kiểm chứng 1 lượt gọi Gemini Controlled Sandbox với ngân sách vi mô có giới hạn cứng.
- **Files / Modules ảnh hưởng:**
  - `ai-gateway/migrations/0006_owner_principal_accounting.sql`
  - `ai-gateway/src/auth/deviceAuth.ts`, `ai-gateway/src/index.ts`, `ai-gateway/src/cost/costGovernor.ts`, `ai-gateway/src/cost/pricing.ts`, `ai-gateway/src/workspace/workspaceStore.ts`
  - `src/services/aiSync/syncValidator.ts`, `src/services/aiSync/projectionBuilder.ts`, `src/services/aiSync/syncCoordinator.ts`
- **Phụ thuộc:** Workstream 1 + quyết định kiến trúc danh tính (Cloudflare Access vs Google OAuth) & ngân sách của người dùng.
- **Rủi ro:** Sai lệch ranh giới xác thực sẽ mở lỗ hổng vượt ngân sách `50.000 VND/tháng`; kích hoạt Gemini API key có gắn billing có thể phát sinh chi phí thật nếu thiếu guard.
- **Tiêu chí nghiệm thu:**
  - Test đối kháng chứng minh cùng một `owner_principal_id` dù tạo 2 `user_id` hay xóa/tạo lại workspace nhiều lần vẫn dùng chung đúng 1 hạn mức `50k/45k/1.6k/25/300`.
  - Independent Security Audit đóng `M-1` với kết luận **PASS**.
- **Kiểm thử tự động yêu cầu:** Adversarial multi-`user_id` / same-`owner_principal_id` tests trên Miniflare D1 + full Gateway suite.
- **Yêu cầu người dùng phê duyệt tường minh:** **CÓ** (duyệt kiến trúc danh tính, khóa API/Cloudflare, và kích hoạt live).

---

## Workstream 5 — Triển khai Cloud Workspace & Background Agent 24/7 (Cloudflare Production) *(Ưu tiên #5 — Tùy chọn sau WS-4)*

- **Phạm vi chính xác:**
  - Provision Cloudflare Worker + D1 thật (không bật `workers_dev` công khai nếu không qua auth), chạy migrations `0001..0006`, bật Cron Triggers (10-minute debounce, daily/weekly digest).
  - Kết nối `SyncCoordinator` từ PWA sang Gateway thật với `AI_CLOUD_WORKSPACE_ENABLED` chuyển sang opt-in rõ ràng từng người dùng, giữ khóa cứng tuyệt đối Finance và Journal (không bao giờ đồng bộ).
  - Giám sát chi phí thực tế hàng ngày/tháng và kiểm thử End-to-End Emergency Stop từ PWA tắt ngay Cron Background Agent trên Cloudflare.
- **Files / Modules ảnh hưởng:**
  - `ai-gateway/wrangler.jsonc`, `src/services/aiSync/featureFlag.ts`, `src/services/ai/aiControlStore.ts`, `src/features/ai/AiControlCenterSection.tsx`.
- **Phụ thuộc:** Workstream 3 + Workstream 4 đạt **PASS** độc lập.
- **Rủi ro:** Chi phí vận hành/API ngoài dự kiến hoặc lộ cấu hình secret Cloudflare.
- **Tiêu chí nghiệm thu:**
  - Chi phí thực tế hàng tháng <= `50.000 VND` (mục tiêu `0 VND` ở free tier hợp lệ), Emergency Stop ngắt thực thi ngay lập tức, `0` dữ liệu Finance/Journal/Vault key từng rời thiết bị.
- **Kiểm thử tự động yêu cầu:** Synthetic staging E2E + audit log verification + full regression.
- **Yêu cầu người dùng phê duyệt tường minh:** **CÓ** (duyệt tạo tài nguyên Cloudflare, bật billing/free-tier key, và bật feature flag).

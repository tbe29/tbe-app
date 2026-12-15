# PHASE 7 — MYLIFE FINAL STABILIZATION & RELEASE CANDIDATE

**Ngày hoàn tất:** 2026-12-11  
**Workspace:** `D:\MyLife`  
**Trạng thái triển khai local:** **PASS** (Production deployment: **NOT AUTHORIZED**)

---

## 1. Những thay đổi đã thực hiện trong Phase 7

Trong quá trình rà soát an toàn dữ liệu (`Part A`), đã phát hiện và khắc phục triệt để các điểm thiếu đồng bộ nhỏ còn lại sau Phase 6.13, đồng thời tinh gọn trùng lặp logic mà không thay đổi schema, encryption, backup format hay Finance rules:

1. **Chuẩn hóa helper dùng chung (`src/features/mutationGuard.ts`):**
   - Tách `assertProvidedExpectedGeneration(params)` vào `mutationGuard.ts`, thay cho bản sao cục bộ trước đó ở `taskService.ts` và `habitService.ts`.
2. **Bắt buộc `expectedGeneration: number` trên TypeScript cho Goal & Study Notes (`src/features/goalService.ts`, `src/features/studyNoteService.ts`):**
   - Chuyển `expectedGeneration` từ optional sang bắt buộc (`number`) trên `createGoal`, `updateGoal`, `deleteGoal`, `createStudyNote`, `updateStudyNote`, `deleteStudyNote`, đi kèm `assertProvidedExpectedGeneration` tại runtime.
3. **Siết guard UI trước khi gọi service (`GoalSection.tsx`, `StudyNotesSection.tsx`, `journal/JournalSection.tsx`, `settings/ProfileSection.tsx`):**
   - Bổ sung kiểm tra tường minh `if (typeof sessionGeneration !== 'number')` ở tất cả thao tác tạo/sửa/xóa của Goal, Study Notes, Journal và Profile (nhất quán với `TaskSection.tsx` và `HabitSection.tsx`), chặn mọi khả năng truyền `undefined` xuống service.
4. **Rà soát Legacy Finance v1 (`src/features/financeService.ts`, `src/features/FinanceSection.tsx`):**
   - Xác nhận toàn bộ luồng Finance v2 chính (`initializeFinanceWallet`, `createWalletTransaction`, `updateWalletTransaction`, `deleteWalletTransaction`, `reconcileFinanceWeeks`) chạy qua `commitFinanceMutation` có `expectedCurrentGeneration` và `expectedCurrentRevision` trong IndexedDB `'readwrite'` transaction.
   - Đường legacy v1 (`updateFinanceTransaction`, `deleteFinanceTransaction` ở `financeService.ts:279-296`) được **giữ nguyên không chỉnh sửa** để tuân thủ tuyệt đối quy tắc bảo toàn lịch sử Finance cũ; xem mục 4.

---

## 2. Những module và luồng đã kiểm tra

Kiểm tra trực tiếp bằng Chromium Headless CDP (`cdp_phase7_verify.mjs` & `cdp_phase7_pwa_verify.mjs`) và quét tĩnh toàn mã nguồn:

- **Điều hướng chính & Header:** Đúng 2 tab `Home` (`#nav-tab-home`) và `Settings` (`#nav-tab-settings`); header gọn sạch không milestone badge/slogan; nút khóa Vault hoạt động đúng.
- **Home Dashboard (`DashboardSection`):** Hiển thị Ví sinh hoạt (gold) & Ví tiết kiệm (cyan), liên kết nhanh, danh sách thói quen/công việc giới hạn <= 5 mục, tick nhanh + Undo banner (`Hoàn tác` / `✕` 7 giây, tối thiểu 44px) khôi phục đúng trạng thái.
- **Settings — 4 nhóm & toàn bộ 13 module:**
  1. **Cá nhân:** `Hồ sơ cá nhân` (`ProfileSection`), `Giao diện & Màu sắc` (`Appearance` Dark/Light & accent + `localStorage` persistence).
  2. **Dữ liệu & Modules:** `Công việc` (`TaskSection` — List-First), `Mục tiêu` (`GoalSection` — List-First), `Thói quen` (`HabitSection` — List-First), `Tài chính` (`FinanceSection`), `Nhật ký cá nhân` (`JournalSection`), `Ghi chú học tập` (`StudyNotesSection` — bỏ cuộn lồng `.study-note-preview`), `Google Calendar` (`CalendarSection`).
  3. **Phân tích:** `Phân tích cá nhân` (`AnalyticsSection`).
  4. **Hệ thống:** `Bảo mật Vault` (`VaultPassphraseSection`), `Sao lưu & Khôi phục` (`BackupRestoreSection`), `Trạng thái ứng dụng` (`PWAStatus`), và `Tự kiểm thử (DEV)`.
- **Vault Lock/Unlock & Two-Tab UI:** Khởi tạo Vault, tạo Task, khóa Vault, mở khóa lại, đổi mật khẩu (`gen 1 → 2`) ở Tab 1, và xóa trên Tab 2 giữ session `gen 1` đều hoạt động an toàn.

---

## 3. Kết quả từng nhóm kiểm thử (chạy trực tiếp ở Phase 7)

### 3.1 Unit & Integration Tests (`npm.cmd test` — Vitest v5.1.2)
- **Tổng hợp:** **8/8 file PASS — 44/44 tests PASS** (`Duration: 9.60s`):
  - `tests/phase4-independent.test.ts`: **13/13 PASS**
  - `tests/phase5-2-sw-safety.test.ts`: **2/2 PASS**
  - `tests/phase5-3-pwa-readiness.test.ts`: **3/3 PASS**
  - `tests/phase6.5-home-undo.test.ts`: **9/9 PASS**
  - `tests/phase6.7-consistency-hardening.test.ts`: **4/4 PASS**
  - `tests/phase6.9-atomic-cas.test.ts`: **5/5 PASS**
  - `tests/phase6.11-generation-guard.test.ts`: **4/4 PASS**
  - `tests/phase6.13-creation-safety.test.ts`: **4/4 PASS**

### 3.2 TypeScript, Build, ESLint & Bundle Isolation
- **`npx.cmd tsc -b`:** **PASS** (0 lỗi).
- **`npm.cmd run build` (`tsc -b && vite build`):** **PASS** (`72 modules transformed`, `built in 368ms`; `dist/assets/index-TjjXmvQE.js` `469.37 kB`, `dist/assets/index-BQHuZIUZ.css` `48.30 kB`, `dist/sw.js` `3.33 kB`).
- **ESLint trên toàn bộ file Phase 4–7 & `tests/`:** **PASS** (0 lỗi).
- **ESLint toàn repo (`npm.cmd run lint` -> `eslint .`):** Exit code 1 với **12 lỗi có sẵn** ở các file không thuộc phạm vi sửa (xem mục 4).
- **Bundle Isolation (`Select-String` trên `dist\assets\*`):** **`BUNDLE_ISOLATION_OK`** (`0` tham chiếu `testFixtures`, `Phase4Harness`, `InMemoryVaultRepository`, `SyntheticVaultProvider`).

### 3.3 6 DEV Self-Tests (`--mode phase4-test` trên Chromium CDP)
- `M0.6 (Journal)`: **ĐẠT 5/5** (`908 ms`)
- `M0.5 (Backup)`: **ĐẠT 10/10** (`4843 ms`)
- `M0.4 (Lock)`: **ĐẠT 6/6** (`2456 ms`)
- `M0.3 (Storage)`: **ĐẠT 7/7** (`543 ms`)
- `M0.2 (Crypto)`: **ĐẠT 6/6** (`3701 ms`)
- `Phase 3 (Finance)`: **ĐẠT 21/21** (`3057 ms`)

### 3.4 Responsive, Trải nghiệm UI, Console & Network (`cdp_phase7_verify.mjs`)
- **Responsive Home (`375×812`, `390×844`, `430×932`):** `scrollW === innerW` trên cả 3 kích thước (`0` overflow ngang); hiển thị 2 tab nav, 2 ví Finance, Task/Habit `<= 5`.
- **Home Undo trên UI thật:** Tick Task → xuất hiện banner `Hoàn tác` → bấm `Hoàn tác` khôi phục sạch.
- **Tất cả 13 module Settings ở `390×844`:** `scrollW: 390 === innerW: 390`, `hasBack: true`, `hasOpenListFormByDefault: false` (form tạo mới đóng gọn), `nestedPreviewOverflow: false` (không nested scroll), chuyển Light/Dark hoạt động đúng.
- **Two-Tab Real UI Vault (`vite` port 5180):** Lock/Unlock OK; Tab 1 đổi mật khẩu (`gen 1 → 2`), Tab 2 bấm `Xóa công việc` với session `gen 1` → hiển thị `.vault-error-banner` (`"Phiên Vault đã thay đổi ở nơi khác. Thao tác xóa đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault."`), không kẹt nút, Tab 1 vẫn giữ nguyên `'Phase7 Safe Task'`.
- **Console Errors:** `[]` (`0` lỗi).
- **Failed Network Requests (`>= 400` / `loadingFailed`):** `[]` (`0` request lỗi).

### 3.5 PWA Offline & Update Verification trên bản `dist/` mới nhất (`cdp_phase7_pwa_verify.mjs`)
- **`dist/` trên `vite preview` (`127.0.0.1:4176`):**
  - Service Worker `activated`, `hasController: true`.
  - Precache đủ 10/10 asset khớp tuyệt đối HTML: `/`, `/assets/index-BQHuZIUZ.css`, `/assets/index-TjjXmvQE.js`, `/favicon.svg`, `/icons/apple-touch-icon.png`, `/icons/icon-192.png`, `/icons/icon-512.png`, `/icons/icon.svg`, `/index.html`, `/manifest.webmanifest`.
  - Probe tài nguyên thiếu khi offline trả về `503` kèm thông báo tiếng Việt.
- **V1 → V2 Offline & Update Regression:**
  - Cài V1, phát hiện V2 `waiting:ready`, giữ nguyên V1 chạy tiếp, ngắt mạng hoàn toàn và reload → tải V1 + `js-v1` sạch không lỗi (`0` HTTP errors, `0` console errors).
  - Bật mạng lại, bấm nút cập nhật (double-click chỉ chạy 1 lần) → V2 active (`bootCount: 1`), xóa cache V1 sạch, reload offline lần 2 trên V2 chạy bình thường.

---

## 4. Các lỗi đã sửa và vấn đề còn tồn tại

### Đã sửa trong Phase 7
- Loại bỏ tham số `expectedGeneration` bị bỏ sót ở mức TypeScript trên `goalService.ts` & `studyNoteService.ts`.
- Bổ sung kiểm tra sớm `typeof sessionGeneration !== 'number'` ở `GoalSection.tsx`, `StudyNotesSection.tsx`, `JournalSection.tsx`, `ProfileSection.tsx`.
- Gộp helper `assertProvidedExpectedGeneration` vào `mutationGuard.ts` để tránh lặp code.

### Vấn đề / Hạn chế còn tồn tại (ghi nhận rõ, không ảnh hưởng an toàn dữ liệu cốt lõi)
1. **12 lỗi ESLint có sẵn khi chạy `npm.cmd run lint` (`eslint .`):**
   - 6 lỗi trong `reports/phase4-pre-refactor-snapshot/` do `eslint.config.js` chỉ ignore `dist` mà chưa ignore `reports/`.
   - 3 lỗi `react-refresh/only-export-components` trong `src/app/VaultContext.tsx` (không đụng chạm kiến trúc Vault).
   - 3 lỗi `no-useless-assignment` ở `journalSelfTest.ts:121`, `backupSelfTest.ts:175`, `pwaSelfTest.ts:91` (chỉ biến kiểm tra thừa trong self-test DEV, runtime vẫn PASS 100%).
2. **Legacy Finance v1 (`updateFinanceTransaction`, `deleteFinanceTransaction`):** Không có CAS/generation guard riêng để bảo toàn dữ liệu lịch sử cũ trước v2; các giao dịch Finance v2 mới không bị ảnh hưởng.
3. **Chưa có `netlify.toml` hoặc `public/_redirects`:** App hiện chỉ dùng 1 đường dẫn gốc `/` (state-based navigation Home/Settings, không dùng React Router path routing) nên `dist/` đã chạy ổn định trên Netlify/static host; nếu người dùng sau này mở deep URL bất kỳ muốn fallback về `/index.html`, có thể bổ sung `_redirects` khi chuẩn bị deploy.
4. **Đồng bộ chủ động đa tab (`BroadcastChannel` / `storage` observer):** Không triển khai để tránh can thiệp vòng đời `VaultContext`; tab cũ sẽ bị từ chối ghi/tạo/xóa ở tầng repository với thông báo tải lại/mở khóa lại rõ ràng.

---

## 5. Release Readiness Checklist

- [x] `manifest.webmanifest` hợp lệ (`start_url: "/"`, `scope: "/"`, `display: "standalone"`, `orientation: "portrait"`, đủ icons `192`, `512`, `apple-touch-icon` `180`, `icon.svg`).
- [x] `dist/sw.js` Cache-First App Shell nhất quán theo hash asset từng phiên bản, không trộn HTML/JS V1–V2, có offline fallback 503.
- [x] Toàn bộ icon PWA (`apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon.svg`, `favicon.svg`) hiện diện trong `dist/` và nằm trong `PRECACHE`.
- [x] Production bundle sạch 100% (`BUNDLE_ISOLATION_OK`, `__MYLIFE_ENABLE_TEST_HARNESS__ = false` trong `vite build`).
- [x] Liên kết Netlify hiện có (`.netlify/state.json` còn nguyên, chưa deploy bất kỳ thay đổi nào từ Phase 4–7).
- [x] Snapshot gốc `reports/phase4-pre-refactor-snapshot/` và toàn bộ báo cáo Phase 4–7 còn đầy đủ, không xung đột.
- [x] **Việc cần làm khi được phê duyệt phát hành sau kiểm tra thiết bị:** Xem xét bỏ qua `reports/**` hoặc dọn lint self-test nếu cần `npm run lint` exit 0 cho CI; sau đó mới thực hiện production build + deploy Netlify theo lệnh riêng của người dùng.

---

## 6. Danh sách kiểm tra trên iPhone Safari thực tế

Trước khi xác nhận đưa bản Phase 7 lên production, cần kiểm tra trực tiếp trên iPhone Safari thật (qua local preview HTTPS/LAN hoặc bản draft tách riêng không ghi đè dữ liệu production chính):

1. **Add to Home Screen (A2HS) & Standalone Launch:** Kiểm tra icon trên màn hình chính iOS (`apple-touch-icon`), mở ứng dụng full-screen, không flash trắng/sai theme khi khởi động.
2. **Offline Launch từ Home Screen:** Bật Airplane Mode và mở MyLife từ Home Screen icon, xác nhận mở khóa Vault và xem Home/Finance/Tasks bình thường.
3. **Bàn phím ảo iOS & Safe Area:** Kiểm tra form tạo Task, Goal, Habit, Study Note, Nhật ký và Giao dịch Finance khi mở bàn phím ảo iOS không che mất input hoặc nút lưu; phần dưới cùng không bị home indicator che khuất.
4. **Backup Export / Import qua iOS Files App:** Xuất tệp sao lưu mã hóa về Files và thử khôi phục trong môi trường thử nghiệm.
5. **Google Calendar OAuth trên Safari iOS:** Kiểm tra luồng popup/token trong RAM và giữ trạng thái kết nối khi chuyển qua lại Home ↔ Settings.
6. **Idle Auto-Lock & Privacy Shield:** Chuyển app ra nền (đảm bảo không tự khóa Vault ngoài ý muốn) và kiểm tra privacy shield khi vào App Switcher trên iOS, cũng như idle timeout khi mở nguyên app đủ thời gian cài đặt.

---

## 7. Kết luận cuối cùng

**READY FOR FINAL DEVICE TEST**

Toàn bộ an toàn dữ liệu đa thế hệ Vault (`Generation Guard` + `Envelope CAS` cho cả create/update/delete/Undo), toàn bộ module giao diện mobile-first, 6/6 DEV Self-Tests (gồm Finance 21/21), 44/44 Vitest tests, production build isolation, và PWA offline/update V1→V2 đều đã đạt PASS ở mức local. Sẵn sàng để kiểm thử nghiệm thu trên iPhone Safari thực tế trước khi có quyết định deploy production.

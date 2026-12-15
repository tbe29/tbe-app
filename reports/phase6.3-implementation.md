# PHASE 6.3 — UI REFINEMENT & MOBILE-FIRST LAYOUT REPORT

**Workspace:** `D:\MyLife`  
**Trạng thái triển khai:** Hoàn tất local (Chờ đánh giá / Không deploy production)  
**Cơ sở tham chiếu:** `reports/phase6.2-visual-audit.md`, `reports/phase6.1-implementation.md`, `reports/phase5.3-implementation.md`

---

## 1. Tổng quan thực hiện

Phase 6.3 đã triển khai đầy đủ Nhóm A (Visual Consistency) và Nhóm B (Mobile-First List Layout) trên nền tảng giao diện đã được duyệt ở Phase 6.1 và audit ở Phase 6.2, ưu tiên khả năng đọc và thao tác một tay trên màn hình iPhone (`375×812`, `390×844`, `430×932`).

Toàn bộ cơ chế Vault, encryption (PBKDF2 / AES-GCM), IndexedDB, nghiệp vụ Finance, Backup/Restore, Google Calendar OAuth, đồng bộ Appearance Phase 4, Service Worker / PWA lifecycle Phase 5.2–5.3 và cấu trúc 2 tab Home / Settings được giữ nguyên hoàn toàn.

---

## 2. Danh sách file đã thay đổi và tạo mới

### File mã nguồn đã sửa (7 file)
1. `src/App.css`
2. `src/features/settings/SettingsSection.tsx`
3. `src/features/DashboardSection.tsx`
4. `src/features/TaskSection.tsx`
5. `src/features/GoalSection.tsx`
6. `src/features/HabitSection.tsx`
7. `src/features/StudyNotesSection.tsx`

### Báo cáo và minh chứng hình ảnh tạo mới
1. `reports/phase6.3-implementation.md` (báo cáo này)
2. `reports/phase6.3-ui/tasks-after-390x844.png`
3. `reports/phase6.3-ui/goals-after-390x844.png`
4. `reports/phase6.3-ui/habits-after-390x844.png`
5. `reports/phase6.3-ui/study-notes-after-390x844.png`
6. `reports/phase6.3-ui/home-after-375x812.png`
7. `reports/phase6.3-ui/tasks-light-after-390x844.png`

---

## 3. Chi tiết triển khai theo từng nhóm

### Nhóm A — Visual Consistency

1. **Dọn dẹp CSS trùng lặp và class không sử dụng (`src/App.css`):**
   - Hợp nhất 3 khai báo `.app-shell` bị trùng/ghi đè, loại bỏ gradient pha nhạt `#f1eaff` ở đoạn đuôi và giữ phần nền deep-purple tinh gọn.
   - Hợp nhất khai báo trùng lặp của `.dashboard-welcome`, thay bằng ánh sáng nhấn vàng/tím tiết chế (`rgba(230, 191, 104, 0.10)` và `--accent-soft`).
   - Xóa các class Finance cũ đã xác minh 0 lần tham chiếu trong `src/` và `tests/`: `.finance-form`, `.finance-type-fieldset`, `.finance-type-choice`, `.finance-summary-grid`, `.finance-summary-item`.
   - Loại bỏ khai báo trùng `.finance-income`, `.finance-expense` và thuộc tính `font-weight: 700` lặp trong `.task-due-overdue`.

2. **Đồng bộ visual identity (`src/App.css`):**
   - Thay viền hồng lệch tông `rgba(244, 114, 182, 0.42)` trong `.surface-card::before` bằng dải chuyển sắc navy/deep-purple, gold và cyan (`var(--accent-border)`, `rgba(230, 191, 104, 0.34)`, `rgba(75, 197, 213, 0.28)`).
   - Đồng bộ `border-radius: var(--radius-xl)` cho `.finance-hero`, `.finance-setup-card`, `.finance-entry-card`, `.finance-week-summary`, `.finance-history-section`, `.finance-legacy-section`, `.finance-wallet-card`, `.dashboard-wallet` khớp với `.surface-card`.
   - Giữ nguyên accent tokens Phase 6.1, Appearance sync Phase 4 và phân biệt màu Ví sinh hoạt (gold), Ví tiết kiệm (cyan/turquoise), Thu nhập (green), Chi tiêu (red).

3. **Study Notes — bỏ cuộn lồng (`src/features/StudyNotesSection.tsx`, `src/App.css`):**
   - Bỏ `max-height: 16rem; overflow: auto` trên `.study-note-preview` để tránh kẹt vuốt (nested scrolling) trên iOS.
   - Thay bằng `.study-note-preview` kết hợp `.study-note-preview-collapsed` (`-webkit-line-clamp: 4`) và nút `Xem thêm` / `Thu gọn` (kèm `aria-expanded`) cho ghi chú dài (`> 180` ký tự hoặc `> 4` dòng), vẫn cho phép xem toàn bộ nội dung khi mở rộng.
   - Chuyển `resize: vertical` sang `resize: none` cho `.journal-textarea`, `.task-notes`, `.study-note-content`.

### Nhóm B — Mobile-First List Layout

4. **Chuyển 4 module CRUD sang List-First (`TaskSection.tsx`, `GoalSection.tsx`, `HabitSection.tsx`, `StudyNotesSection.tsx`):**
   - Đặt trạng thái form mặc định thu gọn (`isFormOpen = false`), hiển thị ngay danh sách khi mở module (`listTop` đo được trong Chromium là `231px–263px` ở `390×844`).
   - Mở form khi người dùng bấm nút `+ Thêm việc` / `+ Thêm mục tiêu` / `+ Thêm thói quen` / `+ Thêm ghi chú`, hoặc khi chọn `Sửa` một mục hiện có (tự điền đúng dữ liệu và focus vào trường nhập liệu bằng `window.requestAnimationFrame`).
   - Giữ nguyên form mở và dữ liệu đang nhập khi có lỗi validation.
   - Đóng form quay lại danh sách khi lưu mới/cập nhật thành công hoặc khi bấm `Hủy` / `← Danh sách`.
   - Giữ nguyên 100% logic nghiệp vụ, validation, repository và thứ tự danh sách.

5. **Settings — xử lý tiêu đề lặp và chuẩn hóa tên (`SettingsSection.tsx`, `StudyNotesSection.tsx`, `App.css`):**
   - Thay nhãn module lặp trong `.settings-module-header` bằng tên nhóm (`getGroupLabel(activeModule)` với class `.settings-module-group`), giữ duy nhất tiêu đề chính `<h2 className="card-title">` của module.
   - Chuẩn hóa tên hiển thị trong Settings: `Nhật ký cá nhân` (`journal`, mô tả `Ghi chép riêng tư hàng ngày`) và `Ghi chú học tập` (`study-notes`).
   - Đồng bộ tiêu đề `StudyNotesSection.tsx` thành `Ghi chú học tập`.

6. **Đồng bộ chi tiết nhỏ (`App.css`, `DashboardSection.tsx`):**
   - Chuyển `.task-footer` sang `flex-direction: column; align-items: flex-start;` để vị trí nhóm nút `Sửa` / `Xóa` căn trái nhất quán với Habits, Journal và Study Notes.
   - Tăng độ dễ đọc cho `.habit-history-day` (`font-size: 0.72rem; color: var(--text-secondary)`) và trạng thái chọn ngày lặp `.habit-day-option input:checked + span` (`box-shadow: inset 0 0 0 1px var(--accent-primary); color: var(--accent-text)`).
   - Rút gọn badge thói quen trên Home (`DashboardSection.tsx`) từ `0/1 hoàn thành` thành `{completedHabitCount}/{todayHabits.length}` kèm `aria-label` đầy đủ (`"{completedHabitCount} trên {todayHabits.length} thói quen đã hoàn thành"`), giữ header thẻ `Thói quen hôm nay` trên 1 hàng (`44px`) tại cả `375×812`.

---

## 4. Các phần cố ý không thực hiện và lý do

1. **Nút `Hoàn tác` trên Home khi tick xong việc:**
   - **Trạng thái:** Không triển khai (chuyển sang đợt riêng nếu cần).
   - **Lý do:** Đúng theo phạm vi loại trừ của yêu cầu Phase 6.3 (`"Không triển khai nút Hoàn tác trong đợt này; ghi nhận cho một đợt riêng nếu cần thiết."`).
2. **Kiểm thử trên thiết bị iPhone Safari vật lý thật:**
   - **Trạng thái:** `NOT RUN`.
   - **Lý do:** Môi trường hiện tại thực hiện kiểm chứng bằng Google Chrome CDP headless ở các kích thước iPhone (`375×812`, `390×844`, `430×932`), chưa test trên phần cứng iPhone Safari thật.

---

## 5. Kết quả kiểm thử sau lần sửa cuối

### A. Build, Test tự động, ESLint và Production Bundle Isolation

| Hạng mục | Lệnh / Cơ chế | Kết quả | Chi tiết thực tế |
| --- | --- | --- | --- |
| TypeScript & Production Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** | `dist/index.html` 1.04 kB, `dist/sw.js` 3.33 kB, `dist/assets/index-BiU98bnd.css` 46.76 kB, `dist/assets/index-Bz3jDNPM.js` 433.19 kB (built in 342ms) |
| Unit & Regression Tests | `npm.cmd test` (`vitest run`) | **PASS** | **3 test files, 18/18 tests passed**: `tests/phase4-independent.test.ts` (13), `tests/phase5-2-sw-safety.test.ts` (2), `tests/phase5-3-pwa-readiness.test.ts` (3) |
| ESLint các file TS/TSX đã sửa | `npx.cmd eslint src/features/settings/SettingsSection.tsx src/features/DashboardSection.tsx src/features/TaskSection.tsx src/features/GoalSection.tsx src/features/HabitSection.tsx src/features/StudyNotesSection.tsx` | **PASS** | 0 errors, 0 warnings |
| Production Bundle Isolation | Kiểm tra `dist/assets/*.js` | **PASS** | `BUNDLE_ISOLATION_OK` — không xuất hiện `testFixtures`, `Phase4FixtureVaultProvider`, `InMemoryVaultRepository`, `phase4-test` |

### B. Kiểm thử Chromium CDP (`375×812`, `390×844`, `430×932` — chế độ fixture cô lập)

| STT | Kịch bản kiểm thử | Kết quả | Bằng chứng đo thực tế |
| --- | --- | --- | --- |
| 1 | Mở module lần đầu (Tasks, Goals, Habits, Study Notes): danh sách xuất hiện trước form | **PASS** | `390×844`: `hasForm=false`, `noDuplicateTitle=true`, `listTop` lần lượt `231px` (Tasks), `231px` (Goals), `231px` (Habits), `263px` (Study Notes) |
| 2 | Bấm `+ Thêm`: form mở | **PASS** | Form mở đúng sau khi bấm `+ Thêm việc` / `+ Thêm ...`, focus vào trường đầu tiên |
| 3 | Validation lỗi: dữ liệu nhập không mất, form không tự đóng | **PASS** | Nhập khoảng trắng ở tiêu đề + `"Nháp quan trọng không được mất"` ở ghi chú → thông báo `"Tiêu đề công việc không được để trống."`, form giữ nguyên với `titleVal: "   "` và `notesVal: "Nháp quan trọng không được mất"` |
| 4 | Chỉnh sửa mục (`Sửa`): form tự mở đúng dữ liệu | **PASS** | Bấm `Sửa` mở form với banner `"Đang sửa: Kiểm tra responsive Home & Finance"` và đúng dữ liệu mục |
| 5 | Lưu thành công: form đóng, danh sách cập nhật | **PASS** | Thông báo `"Đã thêm công việc mới."`, quay lại trạng thái danh sách với item mới (đã dọn item test bằng nút xóa xác nhận) |
| 6 | Hủy: quay lại danh sách | **PASS** | Bấm `Hủy` đóng form và quay lại trạng thái List-First |
| 7 | Study Notes `Xem thêm` / `Thu gọn` không tạo nested scrolling | **PASS** | Khi thu gọn: `overflowY: "hidden"`, `collapsedHeight: 90` (< `269`); khi bấm `Xem thêm`: `aria-expanded="true"`, `overflowY: "visible"`, `expandedHeight: 269` (đã dọn note test sau kiểm tra) |
| 8 | Dark / Light mode không bị lệch màu | **PASS** | Kiểm tra chuyển Light mode trên Tasks (`tasks-light-after-390x844.png`) và khôi phục Dark mode sạch sẽ |
| 9 | Không overflow ngang, không lỗi console trên `375×812`, `390×844`, `430×932` | **PASS** | Cả 3 kích thước: `scrollWidth === innerWidth` (`0` overflow), `habitHeaderH: 44px` trên 1 dòng tại Home `375×812`, `consoleErrors: []` |
| 10 | Kiểm thử trên thiết bị iPhone Safari vật lý thật | **NOT RUN** | Cần xác minh trực quan trên thiết bị thật sau khi người dùng cho phép deploy |

---

## 6. Ảnh chụp Trước / Sau

- **Tasks (`390×844`):**
  - Trước: `reports/phase6.2-ui/tasks-390x844.png`
  - Sau (Dark): `reports/phase6.3-ui/tasks-after-390x844.png`
  - Sau (Light): `reports/phase6.3-ui/tasks-light-after-390x844.png`
- **Goals (`390×844`):**
  - Trước: `reports/phase6.2-ui/goals-390x844.png`
  - Sau: `reports/phase6.3-ui/goals-after-390x844.png`
- **Habits (`390×844`):**
  - Trước: `reports/phase6.2-ui/habits-390x844.png`
  - Sau: `reports/phase6.3-ui/habits-after-390x844.png`
- **Study Notes (`390×844`):**
  - Trước: `reports/phase6.2-ui/study-notes-390x844.png`
  - Sau: `reports/phase6.3-ui/study-notes-after-390x844.png`
- **Home (`375×812`):**
  - Sau: `reports/phase6.3-ui/home-after-375x812.png` (tham chiếu trước đó ở `reports/phase6.1-ui/home-390x844.png`)

---

## 7. Xác nhận an toàn và trạng thái nền

- **Production deploy / Netlify:** KHÔNG triển khai, giữ nguyên bản production hiện hành.
- **Dữ liệu người dùng & Vault thật:** KHÔNG chạm vào IndexedDB, localStorage người dùng hay Vault thật; toàn bộ kiểm thử trình duyệt chạy trên fixture cô lập và thư mục profile Chrome tạm đã được dọn dẹp sau khi chạy.
- **Toàn vẹn Phase 4–6.2:** Đã xác nhận `reports/phase4-pre-refactor-snapshot/` cùng các báo cáo từ `phase4-implementation.md` đến `phase6.2-visual-audit.md` còn nguyên vẹn, không còn dev server hay background task nào chạy nền.

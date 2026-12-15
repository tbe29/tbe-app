# PHASE 6.2 — BÁO CÁO RÀ SOÁT TÍNH NHẤT QUÁN GIAO DIỆN & TRẢI NGHIỆM MOBILE

**Ngày đánh giá:** 2026-12-11
**Phạm vi:** Audit toàn diện Design System, Home, Settings, từng module CRUD, Responsive (`375×812`, `390×844`, `430×932`) và định hướng thị giác thống nhất cho MyLife (iPhone/PWA).
**Trạng thái:** **CHỈ AUDIT — KHÔNG SỬA CODE ỨNG DỤNG**, không deploy production, không thay đổi dữ liệu người dùng, giữ nguyên toàn bộ snapshot và báo cáo Phase 4 → 6.1.

---

## 1. Tổng quan mức độ nhất quán giao diện

Sau Phase 5–6.1, MyLife đã có nền tảng vững chắc: không tràn ngang ở cả 3 kích thước iPhone (`375×812`, `390×844`, `430×932`), nút bấm đạt tối thiểu `44px`, contrast đạt chuẩn WCAG AA (`>= 4.80:1`) ở mọi màu nhấn, và Home đã hỗ trợ thao tác 1 chạm vào Tài chính/Công việc/Thói quen.

Tuy nhiên, quá trình ghép nối qua nhiều milestone (M0.1 → M0.7 → Phase 2 → Phase 3 → Phase 5/6.1) để lại **hai vết hở lớn về tính nhất quán và trải nghiệm một tay trên iPhone**:
1. **CSS phân tầng chồng chéo (`src/App.css`):** Có 3 lớp style viết nối tiếp đè lẫn nhau (`.app-shell`, `.surface-card`, `.dashboard-welcome`, `.finance-income`/`.finance-expense`), class Finance cũ không còn dùng, và sắc hồng `rgba(244, 114, 182, ...)` ở viền trên `.surface-card::before` lệch khỏi tông **navy/deep purple + gold + cyan**.
2. **Bất đối xứng bố cục giữa Journal với 4 module CRUD còn lại:** `JournalSection` hiển thị danh sách ngay đầu màn hình (kèm nút `+ Viết mục mới`), trong khi `TaskSection`, `GoalSection`, `HabitSection`, `StudyNotesSection` vẫn mở sẵn toàn bộ form tạo mới (`236–430px`) đè lên trên danh sách, kèm tiêu đề bị lặp 2 lần giữa `.settings-module-header` và `.card-title`.

---

## 2. Design System hiện tại & Những phần nên giữ

### Phần đang tốt và NÊN GIỮ NGUYÊN
- **Hệ tokens trong [index.css](file:///d:/MyLife/src/index.css):** Typography hệ thống iOS (`--font-sans`, `--text-base: 1rem` chống auto-zoom Safari), biến safe-area (`--safe-top`, `--safe-bottom`), biến `--touch-target-min: 2.75rem` (`44px`), bộ status semantic (`--status-ok-*`, `--danger-*`, `--warning-*`, `--income-text`, `--savings-text`), và hệ 3-role accent tokens (`--accent-solid-bg`, `--accent-solid-text`, `--accent-text`, `--accent-primary`) vừa tách ở Phase 6.1.
- **Tỷ lệ chữ & Focus Accessibility:** Viền `:focus-visible` `3px`, `scroll-padding`/`scroll-margin` bảo vệ khỏi sticky header (`69px`) & bottom-nav (`60px`), `.skip-link`, `role="alertdialog"`.
- **Khác biệt thiết kế có chủ đích (GIỮ NGUYÊN):**
  - Cặp thẻ ví **Living Wallet** (dark slate/purple + gold `#f6d990`) và **Savings Wallet** (deep ocean navy + cyan `#9be8ee`) ở cả Home lẫn Finance.
  - Bảng màu ngữ nghĩa Finance (xanh thu `--income-text`, đỏ chi `--danger-text`, cyan chuyển tiết kiệm `--savings-text`) và nút CTA `.finance-primary-action` viền gold `#d5b66f`.
  - Hai tab điều hướng đáy (`Trang chủ`, `Cài đặt`) với hiệu ứng kính mờ `.bottom-nav`.

### Bất nhất kỹ thuật trong CSS cần dọn (`src/App.css`)
- **Rule ghi đè chết / chồng chéo:**
  - `.app-shell` bị khai báo 3 lần (`lines 5, 677, 1453`); `background` shorthand ở dòng `1453` vô hiệu hóa `background-image` ở dòng `678` (vốn trộn nhầm `#f1eaff` sáng vào nền tối).
  - `.dashboard-welcome` ở dòng `862` đè mất hiệu ứng radial ở dòng `724`.
  - `.finance-income` / `.finance-expense` khai báo lặp ở `1037–1038` và `1489–1490`.
- **Class thừa từ giai đoạn cũ:** `.finance-form`, `.finance-summary-grid`, `.finance-summary-item` (`1015–1032`) thuộc UI Finance trước Phase 3, hiện không còn module nào dùng.
- **Độ bo góc & chi tiết thẻ lệch pha:** `.surface-card` dùng `border-radius: 1.25rem` kèm đường sáng hairline `::before` ánh hồng (`rgba(244, 114, 182, 0.42)`), trong khi các thẻ `.finance-entry-card`, `.finance-week-summary`, `.finance-history-section`, `.finance-legacy-section` dùng `border-radius: var(--radius-lg)` (`1rem`) và không có viền đỉnh đồng bộ.

---

## 3. Phân tích Home và Settings

### Home (`DashboardSection.tsx`) — Ảnh thực tế: `reports/phase6.1-ui/home-390x844.png`
- **Điểm mạnh:** Thứ tự ưu tiên rõ ràng (Chào → Ví sinh hoạt / Ví tiết kiệm 1 chạm → Thói quen hôm nay → Lịch hôm nay → Việc đến hạn → Mục tiêu → Nhắc sao lưu). Tổng chiều cao gọn (`850px` trên `390×844`, `932px` trên `430×932`), hầu hết nội dung chính nằm gọn trên 1 màn hình đầu.
- **Điểm cần tinh chỉnh nhẹ:**
  1. Ở `.card-header` của `"Thói quen hôm nay"`, do ghép tiêu đề + pill `"0/1 hoàn thành"` + nút `"Quản lý →"`, hàng header bị wrap thành 2 dòng trên `390px` (xem ảnh `home-390x844.png`), trong khi `"Việc đến hạn"` vẫn nằm gọn 1 dòng. Rút badge thành `"0/1"` giúp trả lại header 1 dòng cân xứng.
  2. Thẻ `"Mục tiêu"` trên Home hiện có nút `"Xem chi tiết →"` ở đáy thẻ thay vì `"Quản lý →"` đồng nhất trong `.card-header` như 3 thẻ phía trên.
  3. Khi tick xong một công việc trên Home, item biến mất ngay lập tức mà chưa có thanh thông báo ngắn cho phép `"Hoàn tác"` nếu lỡ chạm nhầm khi cuộn.

### Settings (`SettingsSection.tsx`) — Ảnh thực tế: `reports/phase6.2-ui/settings-hub-390x844.png`
- **Điểm mạnh:** Phân 4 nhóm rõ ràng (`Cá nhân`, `Dữ liệu & Modules`, `Phân tích`, `Hệ thống`), giữ đúng persistent mount cho `GoogleCalendarSection`, scroll-to-top và trả focus hai chiều mượt.
- **Điểm cần cải thiện:**
  1. Tổng chiều cao Hub là `1261px` (vượt `417px` so với `844px`), đẩy tiêu đề `"PHÂN TÍCH"` ngay sát mép kính mờ của `bottom-nav` và ẩn hoàn toàn nhóm `"HỆ THỐNG"` dưới fold.
  2. Dòng mô tả của `Nhật ký` trong `SettingsSection.tsx:65` vẫn còn cụm `"Ghi chép riêng tư được mã hóa"` chưa đồng bộ với Phase 6.1.
  3. **Tiêu đề lặp 2 lần khi mở module:** `.settings-module-header` hiển thị `← Cài đặt | <Tên module>`, ngay dưới đó card lại lặp `<h2 className="card-title"><Tên module></h2>` (và lệch nhẹ tên ở `Ghi chú học tập` vs `Học tập & ghi chú`).

---

## 4. Phân tích từng Module (đo thực tế trên Chromium `390×844`)

| Module | Vị trí Form & Chiều cao | Vị trí List (`listTop`) | Chiều cao toàn trang | Vấn đề chính quan sát được |
|---|---|---|---|---|
| **Tasks** (`tasks-390x844.png`) | Mở sẵn trên đầu (`349px`) | `627px` | `879px` | Lặp tiêu đề `"Công việc"`; trên `375×812` chỉ còn ~`125px` cuối màn cho danh sách; nút `Sửa`/`Xóa` căn phải (khác các module khác căn trái). |
| **Goals** (`goals-390x844.png`) | Mở sẵn trên đầu (`430px`) | `708px` | `1092px` | Form chiếm gần trọn chiều cao hữu dụng (`696px`/`784px`), item mục tiêu đầu tiên bị cắt nửa chữ bởi `bottom-nav`; lặp `"Mục tiêu"`. |
| **Habits** (`habits-390x844.png`) | Mở sẵn trên đầu (`236px`) | `514px` | `854px` | Lặp `"Thói quen"`; chữ ngày trong lịch sử 7 ngày (`0.65rem`) khá nhỏ và nhạt; trạng thái selected của dãy `T2..CN` khi cả 7 ngày được chọn chưa đủ rõ khác biệt bật/tắt bằng dấu hiệu phụ (dot/check). |
| **Finance** (`finance-feedback-390x844.png`) | Sau 2 ví & tổng tuần (`364px`, `formBottom: 1540px`) | `1788px` | `2549px` | Thẻ ví + tổng tuần + form nhất quán cho module tài chính; tuy nhiên `border-radius` (`1rem`) lệch `.surface-card` (`1.25rem`), và khi chỉ xem lịch sử phải cuộn qua ~`1540px` phía trên. |
| **Journal** (`journal-390x844.png`) | **Thu gọn (`0px`)** sau nút `+ Viết mục mới` | `283px` | `844px` | **Bố cục chuẩn mực nhất cho iPhone**: vừa vào thấy ngay toàn bộ thẻ nhật ký + hành động; chỉ còn lỗi nhỏ là tiêu đề `"Nhật ký"` lặp với `"Nhật ký cá nhân"`. |
| **Study Notes** (`study-notes-390x844.png`) | Mở sẵn trên đầu (`429px`) | `707px` | `990px` | Form quá cao (`695px`), ghi chú đầu tiên bị `bottom-nav` che ở `784px`; `.study-note-preview` dùng `max-height: 16rem; overflow: auto` gây **cuộn dọc lồng nhau** trên iPhone Safari; lệch tên (`Ghi chú học tập` vs `Học tập & ghi chú`). |

*Nhận xét chung cho nút hành động chính & form trên mobile:*
- Các ô `<textarea>` hiện để `resize: vertical` (biểu tượng kéo góc thừa trên màn hình cảm ứng iPhone).
- Nút chính trên form tạo mới (`Thêm công việc`, `Thêm mục tiêu`, `Thêm thói quen`, `Thêm ghi chú`) co hẹp ở lề trái, trong khi ở `LockGuard` và `Finance` là full-width — thống nhất độ rộng nút hành động trong form giúp thao tác ngón cái bên phải trên iPhone dễ bấm hơn.

---

## 5. Phân tích Responsive / Mobile (`375×812`, `390×844`, `430×932`)

- **Overflow ngang & Touch target (`>= 44px`):** Đạt **100% (`overflow: false`, `smallButtons: []`)** qua kiểm thử Chromium trực tiếp trên cả 15 màn hình/kích thước đo được (`375×812`, `390×844`, `430×932`).
- **Header & Bottom Navigation:** Chiều cao cố định ổn định (`headerH = 69px`, `navH = 60px`); có khoảng đệm an toàn ở `.app-main` (`padding-bottom: calc(var(--space-6) + 5rem)`) và `scroll-margin`/`scroll-padding` đã thêm ở Phase 5.1.
- **Vấn đề mobile thực tế cần xử lý:**
  1. **Cuộn lồng nhau (`.study-note-preview`):** Bẫy thao tác vuốt trang khi ghi chú học tập dài trên iOS Safari.
  2. **Che khuất danh sách dưới fold do form mở sẵn (`Goals`, `StudyNotes`, `Tasks`):** Ở `375×812`, `formBottom` đạt `696px` trên tổng vùng trống khả dụng `683px` (`812 - 69 - 60`), đẩy toàn bộ danh sách xuống dưới màn hình đầu.
  3. **Lưu ý thiết bị thật:** Toàn bộ đo đạc thực hiện trên Google Chrome headless giả lập mobile (`375/390/430`); hành vi bàn phím ảo iOS WebKit & PWA Home Screen trên iPhone Safari thật vẫn **NOT RUN**.

---

## 6. Danh sách vấn đề theo mức độ ưu tiên

| ID | Mức độ | Module / File | Mô tả vấn đề cụ thể | Ảnh hưởng trải nghiệm | Đề xuất cải thiện | Rủi ro sửa | Phạm vi |
|---|---|---|---|---|---|---|---|
| **V1** | **High** | `TaskSection.tsx`, `GoalSection.tsx`, `HabitSection.tsx`, `StudyNotesSection.tsx` | Form tạo mới mở sẵn trên đầu chiếm `236–430px` (`listTop` rơi xuống `627–708px`, chạm đáy màn hình `375×812` & `390×844`). | Người dùng mở app để xem/tick mục có sẵn luôn phải cuộn qua form trống. | Thu gọn form mặc định sau nút `+ Thêm …` trên header (giống mẫu `JournalSection`), tự động mở khi bấm `+ Thêm` hoặc `Sửa`. | Thấp (cẩn thận khi bấm `Hủy sửa` đóng form gọn) | **Vừa** |
| **V2** | **High** | `StudyNotesSection.tsx`, `App.css:1053` | `.study-note-preview` dùng `max-height: 16rem; overflow: auto` tạo vùng cuộn lồng bên trong trang. | Kẹt cuộn ngón tay trên iPhone Safari khi đọc ghi chú dài. | Cắt gọn preview 4 dòng (`-webkit-line-clamp: 4`) + nút `Xem thêm / Thu gọn` thay cho `overflow: auto`. | Rất thấp | **Nhỏ** |
| **V3** | **Medium** | `SettingsSection.tsx`, `TaskSection`, `GoalSection`, `HabitSection`, `StudyNotesSection`, `JournalSection`, `ProfileSection` | Tiêu đề lặp đôi giữa `.settings-module-header` và `.card-title` + lệch tên `Ghi chú học tập` / `Học tập & ghi chú`, `Nhật ký` / `Nhật ký cá nhân`. | Tốn ~`50–70px` chiều cao đầu trang iPhone và tạo cảm giác lặp thông tin. | Thống nhất tên trong `SETTINGS_GROUPS` và module; trong subview Settings cân nhắc ẩn lặp `<h2>` trùng hoặc biến vùng trên của card thành thanh tóm tắt trạng thái + nút `+ Thêm …` thay vì lặp lại tên màn hình. | Thấp (giữ đúng heading `id` & accessibility) | **Vừa** |
| **V4** | **Medium** | `App.css` (`lines 5–16, 673–760, 1015–1038, 1419–1500`) | 3 lớp CSS đè nhau (`.app-shell` đè chết `#f1eaff`, `.dashboard-welcome` đè chết radial gradient, `.surface-card::before` dùng viền hồng `rgba(244,114,182,.42)`, `.finance-form` thừa, `.finance-setup/entry/week` lệch radius `1rem` vs `1.25rem`). | Khó bảo trì CSS, viền hồng lệch tông navy/purple/gold/cyan, card Finance sắc góc hơn phần còn lại. | Hợp nhất các rule trùng của `.app-shell`, `.surface-card`, `.dashboard-welcome`, `.finance-income`/`.finance-expense`; xóa class legacy không dùng; đổi viền đỉnh `.surface-card::before` từ hồng sang tím/gold/cyan tinh tế; đồng bộ `border-radius: 1.25rem` cho card Finance. | Thấp | **Nhỏ** |
| **V5** | **Medium** | `DashboardSection.tsx`, `SettingsSection.tsx` | (a) Header `Thói quen hôm nay` wrap 2 dòng do `"0/1 hoàn thành"` dài; (b) Thẻ `Mục tiêu` đặt link ở đáy thay vì `"Quản lý →"` ở header; (c) Settings Hub dài `1261px` và dòng `Nhật ký` còn chữ `"được mã hóa"`; (d) Tick việc trên Home biến mất không có nút `"Hoàn tác"`. | Home hơi cao ở thẻ Thói quen, Settings phải cuộn nhiều mới tới Hệ thống, tick nhầm trên Home mất thao tác sửa lại. | (a) Badge gọn `0/1` trên header Thói quen; (b) Đưa `"Quản lý →"` lên header Mục tiêu hoặc giữ gọn nhất quán; (c) Siết padding dọc `.settings-item-btn` nhẹ và sửa mô tả Nhật ký thành `"Ghi chép riêng tư hàng ngày"`; (d) Thêm banner 5s `"Đã xong … · Hoàn tác"` khi tick việc trên Home. | Rất thấp (không đụng logic `taskService`) | **Nhỏ** |
| **V6** | **Medium** | `App.css`, `HabitSection.tsx`, `TaskSection.tsx` | (a) Nút `Sửa`/`Xóa` trong `TaskSection` căn lề khác (`flex-end` trong `.task-footer`) so với `Habits`/`Journal`/`StudyNotes` (căn trái); (b) Chữ lịch sử 7 ngày Habits `0.65rem` (`10.4px`) hơi nhỏ; (c) Nút chính trong form CRUD chưa full-width như Finance/LockGuard; (d) `resize: vertical` trên `textarea` vô dụng trên iOS. | Thiếu nhịp điệu thị giác đồng bộ giữa các thẻ item và nút bấm bằng một tay. | Chuẩn hóa căn lề hành động item, tăng nhãn `.habit-history-day` lên `0.72rem` (`11.5px`), nút chính trong form rộng `100%` trên mobile (`<= 430px`), bỏ `resize: vertical` hoặc giới hạn sạch. | Rất thấp | **Nhỏ** |
| **V7** | **Low** | `LockGuard.tsx`, `AnalyticsSection.tsx` | (a) Header `LockGuard` còn slogan `"Cuộc sống của bạn, theo cách của bạn."` và chưa hiện pill ngoại tuyến; (b) Ô `"Chênh lệch thu – chi"` trong Analytics chưa tô màu dương/âm bằng `--income-text` / `--danger-text`. | Khác biệt nhẹ về tối giản giữa màn khóa và app chính; Analytics thiếu điểm nhấn thị giác nhanh. | Đưa về `LockGuard` header tối giản + pill ngoại tuyến nếu `!online`; áp class `--income-text`/`--danger-text` cho chênh lệch thu–chi trong Analytics. | Rất thấp | **Nhỏ** |

---

## 7. Đề xuất Visual Direction thống nhất cho MyLife

1. **Nền & Bề mặt (Atmosphere & Surface Layering):**
   - **Dark mode (Chủ đạo):** Nền sâu deep midnight navy `#11111f` với ánh tím tinh tế trên đỉnh màn hình (`radial-gradient` nhẹ tím indigo/gold, loại bỏ hoàn toàn tone hồng neon hay `#f1eaff`). Thẻ `.surface-card` thống nhất bo góc `1.25rem` (`20px`), nền `#191a2b`, viền mảnh `1px`, đường sáng đỉnh hairline tím-vàng/cyan rất nhẹ (`opacity <= 0.5`).
   - **Light mode:** Sáng sạch `#f8fafc` + thẻ trắng `#ffffff`, giữ cùng bo góc `1.25rem` và bóng đổ mềm.
2. **Bảng màu định danh (Semantic & Brand Accents):**
   - **Living Wallet:** Nền dark slate-violet + điểm nhấn **Gold** (`#f6d990` / `#e6bf68`).
   - **Savings Wallet:** Nền deep slate-teal + điểm nhấn **Cyan/Turquoise** (`#9be8ee` / `#4bc5d5`).
   - **Thu nhập / Chi tiêu / Chuyển ví:** Xanh ngọc `--income-text` / Đỏ hồng `--danger-text` / Cyan `--savings-text` — đồng nhất cả ở Finance lẫn Analytics.
   - **Hành động chính:** Dùng `--accent-solid-bg` + `--accent-solid-text` (hoặc CTA viền gold riêng ở Finance).
3. **Nhịp bố cục Mobile (`List-First, Form-on-Demand`):**
   - Mọi module quản lý danh sách (`Tasks`, `Goals`, `Habits`, `Journal`, `Study Notes`) mở ra là thấy **ngay dữ liệu và nút thao tác nhanh**, với 1 nút `+ Thêm mới` rõ ràng ở đầu thẻ; riêng `Finance` giữ 2 ví + tổng tuần phía trên và form ghi nhanh ngay tầm tay.
   - Không lặp tiêu đề giữa thanh Back của Settings và tiêu đề card; không có vùng cuộn lồng nhau; nút chính trong form rộng thoáng cho thao tác một tay.

---

## 8. Kế hoạch triển khai đề xuất (Nhóm nhỏ, Độc lập & An toàn)

- **Nhóm 6.3A — Dọn CSS & Thống nhất Design Language (Ưu tiên đầu, Rủi ro cực thấp):**
  - Hợp nhất các rule chồng chéo trong `src/App.css`, xóa class legacy không dùng, đổi viền hairline từ hồng sang tím/gold/cyan, đồng bộ `border-radius: 1.25rem` cho các thẻ Finance, bỏ `resize: vertical`, đồng bộ căn lề `Sửa/Xóa` và kích thước chữ `.habit-history-day`, bỏ `overflow: auto` trong `.study-note-preview` (thay bằng `line-clamp` + `Xem thêm / Thu gọn`).
- **Nhóm 6.3B — List-First UX & Gỡ lặp tiêu đề cho 4 module CRUD (Giá trị iPhone rất cao):**
  - Áp dụng mô hình `+ Thêm …` thu gọn form mặc định (tự mở khi bấm `+ Thêm` hoặc `Sửa`) cho `TaskSection`, `GoalSection`, `HabitSection`, `StudyNotesSection`; chuẩn hóa tên & bỏ lặp tiêu đề giữa `SettingsSection` header và card header.
- **Nhóm 6.3C — Tinh chỉnh Home, Settings Hub & Polish nhỏ:**
  - Rút pill Thói quen Home thành `0/1`, thêm banner `"Đã xong … · Hoàn tác"` khi tick việc trên Home, chỉnh mô tả Nhật ký ở `SettingsSection` và siết padding nhẹ Settings Hub, tô màu chênh lệch trong `AnalyticsSection`.

---

## 9. Những khu vực TUYỆT ĐỐI KHÔNG NÊN THAY ĐỔI

- **Logic tài chính, tuần Mon–Sun, carried balance Living, chuyển ví Savings, lịch sử cũ** (`financeService.ts`, `homeFinanceProjection.ts`).
- **Vault, PBKDF2, AES-GCM, auto-lock nhàn rỗi (không khóa khi chuyển nền), IndexedDB schema** (`VaultContext.tsx`, `useAutoLock.ts`, `cryptoService.ts`, `db.ts`, `encryptedRepository.ts`, `validators.ts`).
- **Backup & Restore `.mylife.json`** (`backupService.ts`).
- **Google Calendar OAuth & persistent mount** (`GoogleCalendarSection.tsx`, vùng render ẩn trong `App.tsx`).
- **Đồng bộ Appearance Phase 4** (`appearancePreferences.ts`, `main.tsx`, `App.tsx`).
- **Service Worker App Shell Cache-First & PWA update flow** (`vite.config.ts`, `pwaService.ts`, `PwaStatusSection.tsx`).
- **Điều hướng chính đúng 2 tab (`Trang chủ`, `Cài đặt`) & 4 nhóm Settings.**

---

## 10. Đề xuất nhóm công việc đầu tiên cho Phase 6.3

**Khuyến nghị triển khai trước: Kết hợp Nhóm 6.3A (Dọn CSS + Sửa cuộn lồng StudyNotes + Thống nhất Visual Surface) + Phần lõi Nhóm 6.3B (Thu gọn form mặc định theo mẫu Journal cho `Tasks`, `Goals`, `Habits`, `Study Notes`)** hoặc tách 6.3A thành bước đầu nếu muốn diff siêu gọn, sau đó làm ngay 6.3B vì đây là **hai điểm cải thiện trực tiếp nhất cho trải nghiệm dùng một tay trên iPhone**.

---

## Xác nhận cuối (Phase 6.2)

- **Không sửa bất kỳ file code ứng dụng hay test nào** (chỉ tạo `reports/phase6.2-visual-audit.md` và ảnh minh chứng trong `reports/phase6.2-ui/`).
- **Không deploy production** hay thay đổi cấu hình Netlify.
- **Không chạm hay xóa dữ liệu người dùng** (`localStorage`, `IndexedDB`, Vault thật).
- **Snapshot Phase 4 và các báo cáo Phase 4 → 6.1 đều nguyên vẹn.**

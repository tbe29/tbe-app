# PHASE 6 — BÁO CÁO ĐÁNH GIÁ TRẢI NGHIỆM TOÀN DIỆN (MYLIFE EXPERIENCE AUDIT)

**Ngày đánh giá:** 2026-12-11
**Phạm vi:** Rà soát toàn bộ giao diện & luồng thao tác trên iPhone/PWA sau Phase 4, Phase 5, Phase 5.1, Phase 5.2 và Phase 5.3.
**Trạng thái:** Chỉ Audit & Lập kế hoạch — **Không chỉnh sửa code**, **không deploy production**, **không chạm dữ liệu thật**.

---

## 1. Tổng quan chất lượng hiện tại

Sau chuỗi hoàn thiện nền tảng từ Phase 4 (DI cô lập, đồng bộ Appearance) đến Phase 5–5.3 (giao diện iPhone, Accessibility, SW App Shell Cache-First nguyên tử và kiểm chứng Chrome CDP offline), MyLife đang ở trạng thái kỹ thuật rất vững:
- Không còn lỗi kiến trúc hoặc dữ liệu: mã hóa Vault AES-GCM, phân tách hai ví tuần Living/Savings, backup nguyên tử và Service Worker Cache-First V1 → V2 đã chứng minh hoạt động nhất quán cả online lẫn offline (`18/18` Vitest, `11/11` Chrome CDP scenarios).
- Giao diện Dark/Light và bộ thẻ ví navy/gold/cyan đạt bản sắc cao cấp, gọn gàng, sạch lỗi tràn ngang ở `375×812`, `390×844` và `430×932`.

Tuy nhiên, khi nhìn dưới góc độ **người dùng cá nhân mở app mỗi ngày trên iPhone**, MyLife vẫn còn một số điểm ma sát rõ rệt về **số bước chạm (tap depth)**, **phản hồi sau thao tác ở Tài chính**, **tương phản màu nhấn ở một số tổ hợp Appearance**, **nội dung chữ kỹ thuật thừa**, và **danh sách bị đẩy xuống dưới biểu mẫu dài** ở một vài module CRUD.

---

## 2. Những phần đã tốt và nên giữ nguyên

1. **Cấu trúc điều hướng 2 tab chính (`Trang chủ`, `Cài đặt`) & Master-Detail 4 nhóm (`src/App.tsx`, `SettingsSection.tsx`):** Gọn gàng, dễ nhớ, giữ persistent mount cho `GoogleCalendarSection` để bảo toàn OAuth token trong RAM.
2. **Bố cục tổng thể Home (`DashboardSection.tsx`, `home-390x844.png`):**
   - Lời chào + ngày giờ + avatar nhỏ gọn, hai ví Finance đặt ở vị trí ưu tiên ngay trên đầu.
   - Không có form nhập thu/chi hay slogan trang trí thừa trên Home.
   - Giới hạn tối đa 5 thói quen và 5 công việc, ẩn thẻ trống thông minh.
3. **Ngôn ngữ thị giác Finance (`FinanceSection.tsx`, `App.css`):** Phân biệt rõ **Ví sinh hoạt** (gold `#f6d990`) và **Ví tiết kiệm** (cyan `#9be8ee`); thu nhập `--income-text` (xanh), chi tiêu `--danger-text` (đỏ), chuyển tiết kiệm `--savings-text` (cyan/turquoise).
4. **Kiến trúc PWA & Đồng bộ Appearance (`vite.config.ts`, `pwaService.ts`, `appearancePreferences.ts`):**
   - App Shell Cache-First nguyên tử không trộn asset V1/V2, phát hiện V2 `waiting` và banner cập nhật ngay trên đầu `<main>`, đồng bộ `meta[name="theme-color"]` và không flash theme mặc định lúc mở app.
5. **Nền tảng Accessibility Phase 5.1 (`index.css`, `LockGuard.tsx`, `SettingsSection.tsx`):** `scroll-padding`/`scroll-margin` chống che bởi sticky header/bottom-nav, `:focus-visible`, `.skip-link`, `role="alertdialog"` cho xác nhận xóa, và quản lý focus hai chiều trong Settings.

---

## 3. Các vấn đề tìm được (sắp xếp theo mức độ ưu tiên)

### 🔴 HIGH #1 — Thông báo kết quả & lỗi trong `FinanceSection` nằm ở cuối trang, bị khuất khỏi màn hình iPhone
- **Màn hình & File liên quan:** `Cài đặt → Tài chính` — [FinanceSection.tsx](file:///d:/MyLife/src/features/FinanceSection.tsx#L226-L276)
- **Vấn đề cụ thể:** Hai banner `{error}` và `{notice}` được đặt ở dòng `274–275` (phía dưới toàn bộ phần `"Lịch sử theo tuần"` và `"Lịch sử thu chi tháng cũ"`). Trong khi đó form nhập/sửa giao dịch nằm ở dòng `226–243` ở phía trên. Khi người dùng bấm `"Thêm khoản chi"` hoặc `"Lưu và tính lại số dư"` (hoặc nhập sai dữ liệu), phản hồi thành công/lỗi xuất hiện cách đó hàng trăm pixel bên dưới vùng nhìn thấy. Ngoài ra `runAndReload()` gọi `reload()` có `setLoading(true)`, làm nháy dòng `"Đang tải dữ liệu tài chính…"` thay thế toàn bộ danh sách lịch sử mỗi lần lưu/xóa.
- **Ảnh hưởng tới người dùng:** Trên iPhone `390×844`, người dùng bấm lưu xong không thấy thông báo xác nhận ngay tại form, dễ tưởng nút chưa ăn hoặc bấm lại lần nữa.
- **Đề xuất sửa:**
  1. Di chuyển `{error}` và `{notice}` (hoặc nhân bản vị trí chuẩn ngay dưới nút submit của form, giống mẫu đã áp dụng tốt ở `TaskSection`, `GoalSection`, `HabitSection`, `StudyNotesSection`) để phản hồi hiện ngay trong vùng nhìn thấy.
  2. Thêm `.edit-mode-banner` ở đầu form Finance khi `editingId !== null` (nhất quán với 4 module CRUD khác).
  3. Giữ nguyên lịch sử tuần hiện có trong lúc `reload()` sau khi `saving` (chỉ hiện `"Đang tải…"` khi `records.length === 0` lần đầu), tránh giật bố cục.
- **Rủi ro & Cách kiểm chứng:** Không chạm tới `financeService.ts` hay công thức ví/tuần; kiểm chứng trên Chromium `phase4-test` ở `390×844` (thêm/sửa/xóa giao dịch và kiểm tra banner nằm ngay dưới nút submit, số dư ví giữ nguyên chuẩn xác).

---

### 🔴 HIGH #2 — Thẻ hai ví & các thẻ tóm tắt trên Home chưa dẫn trực tiếp tới module tương ứng (tốn 3 thao tác để mở Tài chính / Công việc / Thói quen)
- **Màn hình & File liên quan:** `Trang chủ` — [DashboardSection.tsx](file:///d:/MyLife/src/features/DashboardSection.tsx#L294-L460), [App.css](file:///d:/MyLife/src/App.css#L1401-L1409)
- **Vấn đề cụ thể:**
  - Khi hai ví đã được khởi tạo (`DashboardSection.tsx:295-301`), `.dashboard-wallet-living` và `.dashboard-wallet-savings` là `<article>` tĩnh, **không bấm được** (chỉ trạng thái rỗng ở dòng `304` mới có nút `"Thiết lập trong Tài chính →"`). Để vào Tài chính ghi nhanh một khoản chi trên iPhone, người dùng bắt buộc phải bấm tab `Cài đặt` → cuộn qua nhóm `Cá nhân` → bấm `Tài chính` (3 thao tác + cuộn).
  - Tương tự, `"Thói quen hôm nay"` (`line 353`) và `"Việc đến hạn"` (`line 450`) chỉ hiện nút mở module khi số lượng `> 5`. Khi có `1–5` việc hoặc thói quen, hoặc có `"Lịch hôm nay"`, không có đường dẫn 1 chạm sang module tương ứng ngay tại `.card-header`.
- **Ảnh hưởng tới người dùng:** Làm Home mất vai trò cửa ngõ điều phối nhanh trên iPhone; hành động mở Tài chính diễn ra hằng ngày bị chậm không cần thiết.
- **Đề xuất sửa:**
  1. Cho phép bấm trực tiếp vào cặp thẻ ví (hoặc nút trong thẻ ví / tiêu đề gọn `Mở Tài chính →`) để gọi `onOpenModule('finance')`, vẫn **giữ Home 100% read-only (không thêm form thu/chi lên Home)**.
  2. Thêm nút/link phụ gọn `"Quản lý →"` ngay trong `.card-header` của `"Thói quen hôm nay"`, `"Lịch hôm nay"` và `"Việc đến hạn"` (dù số lượng `<= 5`) để mở trực tiếp `'habits'`, `'calendar'`, `'tasks'` chỉ bằng 1 chạm mà không tăng chiều cao thẻ.
- **Rủi ro & Cách kiểm chứng:** Không thay đổi điều hướng 2 tab hay cấu trúc Settings; kiểm chứng focus/touch target `>= 44px`, keyboard activation (`Enter`/`Space`), và chuyển mượt về module + nút `← Cài đặt` hoạt động đúng.

---

### 🔴 HIGH #3 — Tương phản màu chữ trên nút chính (`--accent-contrast: #ffffff` trên `--accent-primary`) không đạt chuẩn WCAG AA ở nhiều tổ hợp Appearance
- **Màn hình & File liên quan:** Toàn ứng dụng (tất cả nút `.selftest-action-btn`, `.skip-link`, `.dashboard-avatar-empty`) — [index.css](file:///d:/MyLife/src/index.css#L57-L185)
- **Vấn đề cụ thể:** Trong `src/index.css`, biến `--accent-primary` vừa được dùng làm **màu chữ trên nền nhạt** (`.vault-info-banner`, `.edit-mode-banner`, `.dashboard-link-btn`), vừa được dùng làm **nền nút đặc với chữ trắng** (`--accent-contrast: #ffffff`). Hệ quả đã xác nhận từ mã hex hiện tại:
  - Ở Dark mode mặc định (`:root[data-theme='dark']`), `--accent-primary: #8c82ed` với chữ `#ffffff` chỉ đạt tương phản khoảng `3.06:1` (nhìn hơi nhạt trong ảnh `dev-selftest-390x844.png`).
  - Khi người dùng chọn Dark mode + `emerald` (`#059669`), `amber` (`#d97706`), hoặc `sky` (`#0284c7`), hoặc Light mode + `amber` (`#d97706`, ~`3.19:1`), chữ trắng `#ffffff` trên nút hành động chính thấp hơn ngưỡng WCAG AA `4.5:1`; đồng thời màu accent đậm (`#059669`, `#4f46e5`) trên nền tối khi làm chữ liên kết/nhãn hơi tối.
- **Ảnh hưởng tới người dùng:** Người dùng chọn màu nhấn Sáng/Tối ngoài Indigo (đặc biệt Amber/Sky/Emerald) gặp chữ nút khó đọc dưới ánh sáng ngoài trời trên iPhone.
- **Đề xuất sửa:** Tách hai vai trò bằng CSS tokens ngay trong `src/index.css` (giữ nguyên tên/ID 5 màu nhấn Phase 4):
  - `--accent-solid-bg` + `--accent-solid-text` (tính riêng cho nền nút chính/skip-link đảm bảo tỷ lệ tương phản `>= 4.5:1` cho cả 5 màu nhấn ở cả Light lẫn Dark, ví dụ nút `#f59e0b`/`#fbbf24` dùng chữ tối `#0f172a` hoặc giữ nền đậm đủ `>= 4.5:1` với `#ffffff`).
  - `--accent-text` (màu chữ liên kết/tiêu điểm đủ sáng trong Dark mode và đủ đậm trong Light mode).
- **Rủi ro & Cách kiểm chứng:** Không đổi cơ chế lưu `theme`/`accent` trong `localStorage` hay Vault `app_settings`; kiểm chứng trực tiếp bằng Chromium screenshots ở đủ 5 màu nhấn × 2 theme (Light/Dark).

---

### 🟠 MEDIUM #4 — Ngôn từ kỹ thuật nội bộ ("Phase 1", "AES-GCM", "RAM", "VaultKey", "Generation/Revision") xuất hiện lộ liễu ở giao diện sử dụng hằng ngày
- **Màn hình & File liên quan:**
  - `Hồ sơ cá nhân`: [ProfileSection.tsx](file:///d:/MyLife/src/features/settings/ProfileSection.tsx#L152-L156) (`Phase 1` tag)
  - `Nhật ký`: [JournalSection.tsx](file:///d:/MyLife/src/features/journal/JournalSection.tsx#L244-L250) (`"Nhật ký cá nhân (Mã hóa AES-GCM)"`, `"Đã giải mã trong RAM"` ở dòng `374`)
  - `Công việc`, `Mục tiêu`, `Thói quen`, `Ghi chú học tập`, `Tài chính`, `Phân tích`: [TaskSection.tsx](file:///d:/MyLife/src/features/TaskSection.tsx#L154-L156), [GoalSection.tsx](file:///d:/MyLife/src/features/GoalSection.tsx#L103), [HabitSection.tsx](file:///d:/MyLife/src/features/HabitSection.tsx#L112), [StudyNotesSection.tsx](file:///d:/MyLife/src/features/StudyNotesSection.tsx#L72), [AnalyticsSection.tsx](file:///d:/MyLife/src/features/AnalyticsSection.tsx#L126)
  - `Trang chủ` nhắc sao lưu: [DashboardSection.tsx](file:///d:/MyLife/src/features/DashboardSection.tsx#L509-L511) (`"Phiên bản 13 (đã sao lưu: 10)"`)
  - `Sao lưu & Khôi phục`: [BackupRestoreSection.tsx](file:///d:/MyLife/src/features/settings/BackupRestoreSection.tsx#L206-L216)
- **Vấn đề cụ thể:** Hầu hết màn hình module lặp lại các cụm từ kỹ thuật cài đặt (`VaultKey`, `AES-GCM`, `trong RAM`, `Phase 1`) ngay tại tiêu đề phụ hoặc badge. Điều này chiếm 2–3 dòng đầu màn hình iPhone và khiến ứng dụng mang cảm giác bản thử nghiệm kỹ thuật thay vì sản phẩm cá nhân hoàn chỉnh.
- **Ảnh hưởng tới người dùng:** Người dùng phải đọc lướt nhiều chữ giải thích trước khi chạm tới dữ liệu hoặc biểu mẫu; thông điệp nhắc sao lưu trên Home (`"Phiên bản 13 (đã sao lưu: 10)"`) kém trực quan hơn `"Có 3 thay đổi mới chưa sao lưu"`.
- **Đề xuất sửa:**
  - Gỡ badge `Phase 1` ở `ProfileSection`.
  - Gọn hóa mô tả dưới tiêu đề trong `TaskSection`, `GoalSection`, `HabitSection`, `StudyNotesSection`, `JournalSection` (đổi `"Nhật ký cá nhân (Mã hóa AES-GCM)"` → `"Nhật ký cá nhân"`, bỏ badge `"Đã giải mã trong RAM"` hoặc đổi thành `"Riêng tư"`, bỏ đoạn lặp `"mã hóa bằng VaultKey"` trên từng module vì người dùng đã mở khóa Vault). Giữ nguyên nội dung cảnh báo an toàn thật sự quan trọng trong `LockGuard` và `BackupRestoreSection`.
  - Ở thẻ nhắc sao lưu trên Home (`DashboardSection.tsx:510`), hiển thị `"Có ${currentRevision - backedUpRevision} thay đổi mới chưa sao lưu"`.
- **Rủi ro & Cách kiểm chứng:** Rất an toàn nếu kiểm tra không test nào phụ thuộc chuỗi chữ đó (hiện chỉ `JournalSelfTest` cần rà xem có bấm nút theo text không — nút giữ nguyên nhãn `+ Viết mục mới`, `Lưu mục nhật ký`). Kiểm chứng bằng Vitest + DEV self-tests M0.6 + Chromium check.

---

### 🟠 MEDIUM #5 — Biểu mẫu tạo mới chiếm trọn màn hình đầu tiên ở `Công việc`, `Mục tiêu`, `Thói quen`, `Ghi chú học tập`
- **Màn hình & File liên quan:** [TaskSection.tsx](file:///d:/MyLife/src/features/TaskSection.tsx#L158-L215), [GoalSection.tsx](file:///d:/MyLife/src/features/GoalSection.tsx#L105-L120), [HabitSection.tsx](file:///d:/MyLife/src/features/HabitSection.tsx#L114-L125), [StudyNotesSection.tsx](file:///d:/MyLife/src/features/StudyNotesSection.tsx#L74-L85)
- **Vấn đề cụ thể:** Khác với `JournalSection` (hiển thị danh sách ngay đầu màn hình + nút `+ Viết mục mới` ở `.card-header`), 4 module trên đặt **toàn bộ form tạo mới mở sẵn phía trên danh sách**. Form của Goals/Study Notes/Tasks cao ~320–460px. Trên iPhone `390×844`, mở `Thói quen` hoặc `Mục tiêu` chỉ thấy form nhập liệu, phải cuộn xuống mới thấy hoặc tick vào danh sách hiện có.
- **Ảnh hưởng tới người dùng:** Người dùng vào để xem hoặc đánh dấu nhanh mục hiện có (use case chiếm đa số khi dùng app cá nhân) luôn phải cuộn qua một biểu mẫu trống dài.
- **Đề xuất sửa:** Thu gọn form tạo mới mặc định phía sau nút `+ Thêm mới` ngay tại `.card-header` (tương tự `+ Viết mục mới` của `JournalSection`), và tự động mở form khi người dùng bấm `+ Thêm mới` hoặc bấm `Sửa` ở một item (vẫn giữ `focusAndScrollField` khi mở). *Ghi chú:* Không áp dụng thu gọn form cho `FinanceSection` trừ khi người dùng muốn, vì form ghi nhanh giao dịch là thao tác chính khi mở Tài chính (hoặc giữ 2 ví + tổng tuần phía trên, form ngay dưới như hiện tại rất hợp lý).
- **Rủi ro & Cách kiểm chứng:** Cần chú ý khi test tự động hoặc người dùng bấm `Hủy sửa` thì form có thể đóng về danh sách sạch; kiểm chứng tạo/sửa/hủy/xóa ở cả 4 module trên Chromium `375×812` và `390×844`.

---

### 🟠 MEDIUM #6 — Ô cuộn lồng nhau trong `StudyNotesSection` & Lựa chọn thao tác nhanh trong `DashboardSection`
- **Màn hình & File liên quan:** [App.css](file:///d:/MyLife/src/App.css#L1053) (`.study-note-preview`), [StudyNotesSection.tsx](file:///d:/MyLife/src/features/StudyNotesSection.tsx#L85), [DashboardSection.tsx](file:///d:/MyLife/src/features/DashboardSection.tsx#L422-L449)
- **Vấn đề cụ thể:**
  1. `.study-note-preview` dùng `max-height: 16rem; overflow: auto;` trên ghi chú dài tới `50.000` ký tự → tạo vùng cuộn dọc lồng bên trong cuộn trang, rất dễ kẹt ngón tay khi vuốt trang trên iPhone Safari.
  2. Trên Home (`DashboardSection.tsx:426-440`), tick hoàn thành một việc đến hạn làm việc đó **biến mất ngay lập tức** khỏi danh sách mà không có nút hoàn tác nhẹ trong phiên (nếu bấm nhầm khi cuộn trên iPhone phải vào Settings → Tasks để bỏ tick lại).
- **Đề xuất sửa:**
  1. Với `StudyNotesSection`, hiển thị đoạn xem trước gọn (`line-clamp` 4 dòng) kèm nút nhỏ `Xem đầy đủ` / `Thu gọn` ngay trên thẻ ghi chú thay vì `overflow: auto`.
  2. Với `DashboardSection`, khi tick xong một việc từ Home, hiện một `.vault-info-banner` nhỏ `"Đã hoàn thành “…”"` kèm nút `"Hoàn tác"` gọi lại `updateTask(..., completed: false)` (hoặc rõ ràng phản hồi đã lưu).
- **Rủi ro & Cách kiểm chứng:** Không đổi schema hay service CRUD; kiểm chứng tick & hoàn tác trên Home ở `phase4-test`, giữ đúng quy tắc `taskService`.

---

### 🟡 LOW #7 — Đồng bộ nhẹ Header màn khóa (`LockGuard`) & Nút đóng/làm mới ở `Finance`
- **Màn hình & File liên quan:** [LockGuard.tsx](file:///d:/MyLife/src/app/LockGuard.tsx#L143-L154), [LockGuard.tsx](file:///d:/MyLife/src/app/LockGuard.tsx#L248-L259), [App.css](file:///d:/MyLife/src/App.css#L897) vs `#L915`
- **Vấn đề cụ thể:**
  1. Header của `LockGuard` khi khóa/chưa thiết lập Vault vẫn còn câu slogan `"Cuộc sống của bạn, theo cách của bạn."` và badge `"Thiết lập Vault"`/`"Đã khóa"`, chưa đồng bộ tối giản như Header đã mở khóa ở Phase 2, và chưa hiển thị badge `"Ngoại tuyến"` nếu người dùng mở app khi mất mạng ở trạng thái khóa.
  2. Ba kiểu avatar rỗng (`.dashboard-avatar-empty`, `.profile-avatar-empty`, `.header-user-avatar-empty`) dùng 2 cách phối nền khác nhau (`--accent-primary` đặc vs `--accent-soft`).
  3. Trong `AnalyticsSection.tsx:107`, thẻ `"Chênh lệch thu – chi"` chưa tô màu dương (`--income-text`) / âm (`--danger-text`), và `App.css:1450` (`.finance-transfer-hint`) vẫn dùng mã hex cứng `#54c7d2` thay vì `var(--savings-text)`.
- **Đề xuất sửa:** Đồng bộ màu `--savings-text` trong `.finance-transfer-hint`, hiển thị pill `"Ngoại tuyến"` gọn ở `LockGuard` khi `!pwaState.online`, thống nhất avatar rỗng dùng `--accent-soft` + `--accent-primary`/`--accent-text` (hoặc giữ nguyên độ rõ).
- **Rủi ro & Cách kiểm chứng:** Rủi ro cực thấp; kiểm chứng trực quan Light/Dark trên Chromium `phase4-test` & `vite preview`.

---

## 4. Danh sách cải thiện đề xuất theo từng bước nhỏ

### Bước 6A — Phản hồi & Truy cập nhanh cốt lõi (High Value, Zero Risk)
1. Đặt `{error}` / `{notice}` của `FinanceSection` ngay dưới form (và ngay vùng setup nếu `!initialization`), thêm `.edit-mode-banner` khi sửa giao dịch Finance, tránh nháy `loading` xóa mất danh sách tuần khi đang lưu/xóa lại.
2. Biến thẻ ví trên Home (`DashboardSection`) thành đường dẫn 1 chạm vào `Tài chính` (`onOpenModule('finance')`), và thêm link gọn `"Quản lý →"` ngay tại `.card-header` của `Thói quen hôm nay`, `Lịch hôm nay`, `Việc đến hạn` (khi `<= 5` vẫn mở thẳng).
3. Sửa bug tương phản chữ nút accent bằng cặp token `--accent-solid-bg` / `--accent-solid-text` và `--accent-text` trong `src/index.css` để 5 màu nhấn × 2 theme đều đạt WCAG AA (`>= 4.5:1`).

### Bước 6B — Tinh gọn ngôn từ & Cắt thao tác cuộn trên iPhone
4. Gỡ nhãn/thuật ngữ kỹ thuật thừa (`Phase 1`, `AES-GCM`, `trong RAM`, `VaultKey`, `"Phiên bản X (đã sao lưu: Y)"` trên Home → `"X thay đổi mới chưa sao lưu"`).
5. Thu gọn mặc định form tạo mới phía sau nút `+ Thêm mới` (tự mở khi bấm thêm hoặc `Sửa`) ở `TaskSection`, `GoalSection`, `HabitSection`, `StudyNotesSection` để ưu tiên hiển thị danh sách ngay màn hình đầu iPhone.

### Bước 6C — Chi tiết hoàn thiện trải nghiệm chạm (Touch & Polish)
6. Thay `overflow: auto` trong `.study-note-preview` bằng `line-clamp` + nút `Xem thêm / Thu gọn` chống kẹt cuộn iOS.
7. Thêm banner ngắn `"Đã hoàn thành … · Hoàn tác"` khi tick công việc ngay trên Home (`DashboardSection`).
8. Dọn mã hex `#54c7d2` trong `.finance-transfer-hint`, tô màu chênh lệch thu–chi trong `AnalyticsSection`, và bổ sung pill ngoại tuyến gọn cho `LockGuard`.

---

## 5. Các hạng mục KHÔNG NÊN ĐỤNG TỚI vì có rủi ro

- **Toàn bộ logic & dữ liệu Finance (`financeService.ts`, `homeFinanceProjection.ts`, tuần Mon–Sun, carried balance Living → Living, manual Transfer → Savings, legacy history):** Đang chạy chuẩn xác và đã qua 21/21 self-test.
- **Kiến trúc Vault, PBKDF2 (600.000 vòng), AES-GCM, IndexedDB schema & migration (`VaultContext.tsx`, `useAutoLock.ts`, `cryptoService.ts`, `db.ts`, `encryptedRepository.ts`, `vaultPassphraseService.ts`):** Tuyệt đối giữ nguyên; giữ nguyên chính sách không tự khóa khi chuyển sang nền.
- **Định dạng Backup/Restore `.mylife.json` (`backupService.ts`):** Đảm bảo tương thích ngược 100% với tệp sao lưu cũ của người dùng.
- **Google Calendar OAuth & persistent mount (`GoogleCalendarSection.tsx`, vùng render ẩn trong `App.tsx`):** Không thay đổi vòng đời token RAM.
- **Cơ chế lưu & đồng bộ hai chiều Appearance Phase 4 (`appearancePreferences.ts`, `App.tsx`):** Giữ nguyên thứ tự ưu tiên localStorage vs Vault `app_settings` và chống flash theme.
- **Kiến trúc Service Worker Cache-First nguyên tử (`vite.config.ts`, `pwaService.ts`):** Đã kiểm chứng 11/11 qua Chrome CDP ở Phase 5.3; không sửa đổi fetch/cache/skipWaiting lifecycle.
- **Cấu trúc 2 tab chính (`Trang chủ`, `Cài đặt`) & 4 nhóm Settings (`Cá nhân`, `Dữ liệu & Modules`, `Phân tích`, `Hệ thống`).**

---

## 6. Đề xuất thứ tự triển khai tiếp theo (Nhóm công việc local an toàn cho Phase 6.1)

**Đề xuất bắt đầu bằng nhóm công việc local an toàn (Bước 6A + Bước 6B):**
1. **Nhóm 6.1 (UI Feedback, Quick-Jump & Contrast Fix — ưu tiên cao nhất, an toàn tuyệt đối):**
   - Di chuyển `{error}` / `{notice}` lên ngay dưới form `FinanceSection` + thêm `.edit-mode-banner` + giữ danh sách tuần khi refresh sau lưu.
   - Bấm thẻ hai ví trên Home mở thẳng `Tài chính`; thêm link gọn trong header các thẻ Home (`Thói quen`, `Lịch`, `Việc đến hạn`).
   - Tách token tương phản `--accent-solid-bg` / `--accent-solid-text` / `--accent-text` trong `src/index.css` cho đủ 5 accent × 2 theme.
   - Làm sạch chữ kỹ thuật thừa (`Phase 1`, `AES-GCM`, `trong RAM`, `VaultKey`) và câu nhắc backup trên Home.
2. Kiểm thử đầy đủ trên `phase4-test` Chromium (`375×812`, `390×844`, `430×932`) ở cả Light/Dark và 5 accent + chạy lại `npm test`, `npm run build`, ESLint và bundle isolation trước khi triển khai Bước 6B (thu gọn form CRUD) hoặc phát hành lên Netlify.

# PHASE 6.1 — BÁO CÁO TRIỂN KHAI CẢI THIỆN UI & TƯƠNG TÁC (LOCAL)

**Ngày hoàn thành:** 2026-12-11
**Trạng thái:** Hoàn tất nhóm công việc an toàn Phase 6.1 ở local và đã kiểm chứng đầy đủ trên Vitest, Vite build, ESLint, bundle isolation và Google Chrome / `webview_browser`. **Không deploy production**, **không sửa Finance business rules, Vault, IndexedDB, Backup/Restore, Google OAuth, Appearance sync hoặc Service Worker**.

---

## 1. Những thay đổi đã thực hiện

### A. Finance — Vị trí phản hồi rõ ràng & Giữ nguyên danh sách khi lưu ([FinanceSection.tsx](file:///d:/MyLife/src/features/FinanceSection.tsx))
1. Đưa `{error}` (`role="alert"`) và `{notice}` (`role="status"`) lên **ngay bên dưới form** (trong `.finance-setup-card` khi chưa khởi tạo và trong `.finance-entry-card` ngay sau nút submit khi đang sử dụng), không còn bị đẩy xuống dưới toàn bộ hai mục lịch sử tuần / lịch sử tháng cũ.
2. Bổ sung `.edit-mode-banner` (`Đang sửa: …`) trong `.finance-entry-form` khi `editingId !== null`.
3. Tối ưu `reload({ silent?: boolean })` kết hợp `hasLoadedRef`: khi thêm/sửa/xóa qua `runAndReload()` hoặc khi `useEffect` nhận `currentRevision` mới, dữ liệu được làm mới âm thầm mà **không bật lại `loading = true`**, giúp:
   - Không nháy chữ `"Đang tải dữ liệu tài chính…"` sau khi bấm lưu.
   - Giữ nguyên `<div className="finance-week-list">` và trạng thái `<details open>` của các tuần hoặc `"Lịch sử thu chi tháng cũ"` đang mở tại chỗ, không thay đổi bất kỳ công thức hay luồng dữ liệu Finance nào.

### B. Home — Thao tác một chạm ([DashboardSection.tsx](file:///d:/MyLife/src/features/DashboardSection.tsx), [App.css](file:///d:/MyLife/src/App.css))
1. Chuyển thẻ **Ví sinh hoạt** và **Ví tiết kiệm** khi đã khởi tạo thành hai `<button type="button" className="dashboard-wallet ... dashboard-wallet-btn">` gọi `onOpenModule('finance')`, kèm nhãn chỉ dẫn `→` và `aria-label` rõ ràng (trạng thái chưa khởi tạo giữ nguyên nút `"Thiết lập trong Tài chính →"` bên trong `<article>`).
2. Bổ sung nút liên kết gọn `"Quản lý →"` (`min-height: var(--touch-target-min)` = `44px`) trong `.card-header-meta` của **Thói quen hôm nay** (`habits`), **Lịch hôm nay** (`calendar`), và **Việc đến hạn** (`tasks`) — hiển thị độc lập với số lượng item (`<= 5` hay `> 5`), tách biệt hoàn toàn với vùng tick checkbox phía dưới.
3. Giữ nguyên Home 100% read-only (không thêm form thu/chi hay nhập liệu).

### C. Accessibility — Tách tokens tương phản màu đạt WCAG AA ([index.css](file:///d:/MyLife/src/index.css), [App.css](file:///d:/MyLife/src/App.css))
1. Tách rõ ba vai trò trong `src/index.css`:
   - `--accent-solid-bg` / `--accent-solid-bg-hover` & `--accent-solid-text`: dùng cho nền nút chính (`.selftest-action-btn`), `.skip-link`, `.dashboard-avatar-empty`.
   - `--accent-text`: dùng cho chữ liên kết, tab đang chọn, nút quay lại, banner thông tin và nhãn nhấn (`.vault-info-banner`, `.edit-mode-banner`, `.dashboard-link-btn`, `.settings-back-btn`, `.lock-now-btn`, `.nav-tab-btn[aria-current='page']`, `.accent-chip[aria-pressed='true']`, `.profile-avatar-empty`, `.header-user-avatar-empty`).
   - `--accent-primary`: giữ cho viền focus ring, thanh tiến độ và nhận diện màu.
2. Thay mã hex cứng `#54c7d2` ở `.finance-transfer-hint` (`src/App.css`) bằng `var(--savings-text)`.

### D. Tinh gọn ngôn từ kỹ thuật không cần thiết
1. [ProfileSection.tsx](file:///d:/MyLife/src/features/settings/ProfileSection.tsx): gỡ nhãn `Phase 1`, bỏ thuật ngữ `VaultKey` ở mô tả phụ.
2. [JournalSection.tsx](file:///d:/MyLife/src/features/journal/JournalSection.tsx): đổi `"Nhật ký cá nhân (Mã hóa AES-GCM)"` → `"Nhật ký cá nhân"`, gỡ badge `"Đã giải mã trong RAM"`, gọn hóa dòng tổng số mục và empty state; đồng thời xử lý cảnh báo ESLint `react-hooks/set-state-in-effect` với `cancelled` guard + `queueMicrotask`.
3. [DashboardSection.tsx](file:///d:/MyLife/src/features/DashboardSection.tsx): thay dòng `"Phiên bản X (đã sao lưu: Y)"` bằng `${pendingBackupCount} thay đổi chưa sao lưu` với `pendingBackupCount = Math.max(0, currentRevision - backedUpRevision)` — khớp 100% logic sẵn có tại [BackupRestoreSection.tsx:54](file:///d:/MyLife/src/features/settings/BackupRestoreSection.tsx#L54) và invariant `lastBackedUpRevision <= currentRevision` tại [validators.ts:191](file:///d:/MyLife/src/services/validation/validators.ts#L191) (không tự suy diễn công thức mới).
4. Rút gọn các đoạn lặp `"mã hóa bằng VaultKey"` ở [TaskSection.tsx](file:///d:/MyLife/src/features/TaskSection.tsx), [GoalSection.tsx](file:///d:/MyLife/src/features/GoalSection.tsx), [HabitSection.tsx](file:///d:/MyLife/src/features/HabitSection.tsx), [StudyNotesSection.tsx](file:///d:/MyLife/src/features/StudyNotesSection.tsx), [AnalyticsSection.tsx](file:///d:/MyLife/src/features/AnalyticsSection.tsx) và [FinanceSection.tsx](file:///d:/MyLife/src/features/FinanceSection.tsx).

---

## 2. Danh sách file thay đổi & tạo mới

### Chỉnh sửa
- `src/index.css`
- `src/App.css`
- `src/features/FinanceSection.tsx`
- `src/features/DashboardSection.tsx`
- `src/features/settings/ProfileSection.tsx`
- `src/features/journal/JournalSection.tsx`
- `src/features/TaskSection.tsx`
- `src/features/GoalSection.tsx`
- `src/features/HabitSection.tsx`
- `src/features/StudyNotesSection.tsx`
- `src/features/AnalyticsSection.tsx`

### Tạo mới
- `reports/phase6.1-implementation.md`
- `reports/phase6.1-ui/home-390x844.png`
- `reports/phase6.1-ui/finance-feedback-390x844.png`
- `reports/phase6.1-ui/appearance-amber-light-390x844.png`

---

## 3. Những mục cố ý KHÔNG sửa

- **Toàn bộ logic nghiệp vụ Finance** (`financeService.ts`, `homeFinanceProjection.ts`), **Vault / encryption / PBKDF2 / AES-GCM**, **IndexedDB / repository / schema**, **Backup / Restore** (`backupService.ts`), **Google Calendar OAuth** (`GoogleCalendarSection.tsx`), **Appearance persistence Phase 4** (`appearancePreferences.ts`, `App.tsx`), **Service Worker & PWA** (`vite.config.ts`, `pwaService.ts`), và **Cấu trúc 2 tab Home/Settings**: giữ nguyên 100%.
- **Các cảnh báo bảo mật & khôi phục quan trọng** tại `LockGuard.tsx`, `VaultPassphraseSection.tsx` và `BackupRestoreSection.tsx` (cảnh báo quên mật khẩu mất dữ liệu, PBKDF2, tách biệt mật khẩu sao lưu): giữ nguyên đầy đủ.
- **Thu gọn mặc định form tạo mới** ở Tasks/Goals/Habits/Study Notes (Bước 6B trong audit Phase 6): chưa gộp vào Phase 6.1 để giữ phạm vi thay đổi gọn, dễ kiểm soát cho từng giai đoạn.

---

## 4. Kết quả kiểm thử & Bảng Contrast Ratio (WCAG AA)

### A. Contrast Ratio đo trực tiếp từ `src/index.css` (ngưỡng WCAG AA chữ thường: `>= 4.50:1`)

| Mode | Accent | `--accent-solid-bg` / `-text` | Tỷ lệ nút đặc | `--accent-text` | Trên nền card | Trên `--accent-soft` | Kết quả |
|---|---|---|---|---|---|---|---|
| Light | `indigo` | `#4f46e5` / `#ffffff` | **6.29:1** | `#4338ca` | **7.90:1** | **7.07:1** | **PASS** |
| Dark (chọn tay) | `indigo` | `#4f46e5` / `#ffffff` | **6.29:1** | `#c4bfff` | **10.00:1** | **7.91:1** | **PASS** |
| Dark (hệ thống) | `indigo` | `#4f46e5` / `#ffffff` | **6.29:1** | `#c4bfff` | **8.53:1** | **7.17:1** | **PASS** |
| Light | `emerald` | `#047857` / `#ffffff` | **5.48:1** | `#047857` | **5.48:1** | **4.80:1** | **PASS** |
| Dark (chọn tay) | `emerald` | `#047857` / `#ffffff` | **5.48:1** | `#6ee7b7` | **11.26:1** | **9.08:1** | **PASS** |
| Dark (hệ thống) | `emerald` | `#047857` / `#ffffff` | **5.48:1** | `#6ee7b7` | **9.60:1** | **7.64:1** | **PASS** |
| Light | `rose` | `#be123c` / `#ffffff` | **6.29:1** | `#be123c` | **6.29:1** | **5.22:1** | **PASS** |
| Dark (chọn tay) | `rose` | `#be123c` / `#ffffff` | **6.29:1** | `#fda4af` | **9.07:1** | **7.88:1** | **PASS** |
| Dark (hệ thống) | `rose` | `#be123c` / `#ffffff` | **6.29:1** | `#fda4af` | **7.74:1** | **6.83:1** | **PASS** |
| Light | `amber` | `#b45309` / `#ffffff` | **5.02:1** | `#92400e` | **7.09:1** | **6.31:1** | **PASS** |
| Dark (chọn tay) | `amber` | `#b45309` / `#ffffff` | **5.02:1** | `#fcd34d` | **11.90:1** | **9.11:1** | **PASS** |
| Dark (hệ thống) | `amber` | `#b45309` / `#ffffff` | **5.02:1** | `#fcd34d` | **10.15:1** | **7.75:1** | **PASS** |
| Light | `sky` | `#0369a1` / `#ffffff` | **5.93:1** | `#0369a1` | **5.93:1** | **5.14:1** | **PASS** |
| Dark (chọn tay) | `sky` | `#0369a1` / `#ffffff` | **5.93:1** | `#7dd3fc` | **10.29:1** | **8.40:1** | **PASS** |
| Dark (hệ thống) | `sky` | `#0369a1` / `#ffffff` | **5.93:1** | `#7dd3fc` | **8.77:1** | **7.08:1** | **PASS** |

### B. Bộ kiểm thử kỹ thuật & Giao diện (`phase4-test` cô lập)

| Hạng mục | Kết quả | Chi tiết quan sát thực tế |
|---|---|---|
| `npm run build` (`tsc -b && vite build`) | **PASS** | Build sạch (`dist/assets/index-XXbz9Oin.js` `430.76 kB`, `dist/assets/index-D1NMhb9_.css` `47.64 kB`, `dist/sw.js` `3.33 kB`) |
| `npm test` (`vitest run`) | **PASS** | **3 test files, 18/18 tests passed** (`phase4-independent.test.ts`: 13, `phase5-2-sw-safety.test.ts`: 2, `phase5-3-pwa-readiness.test.ts`: 3 — toàn bộ test PWA Phase 5.2–5.3 giữ nguyên trạng thái PASS) |
| ESLint (toàn bộ 9 file `.tsx` sửa) | **PASS** | **0 errors, 0 warnings** |
| Production Bundle & Reports/Snapshot Integrity | **PASS** | `BUNDLE_ISOLATION_OK`, `INTEGRITY_OK` (snapshot Phase 4 và báo cáo Phase 4 → 6 còn nguyên vẹn) |
| Home `390×844` (1 chạm & copy) | **PASS** | Hai ví kích thước `167.5×87.23px` bấm mở thẳng `Tài chính`; `"Quản lý →"` cao `44px` tách biệt với checkbox; nhắc backup hiển thị `"1 thay đổi chưa sao lưu"`; `innerWidth: 390, scrollWidth: 390` ([home-390x844.png](file:///d:/MyLife/reports/phase6.1-ui/home-390x844.png)) |
| Finance `390×844` (banner & giữ `<details open>`) | **PASS** | Thông báo `"Đã thêm giao dịch..."` nằm ngay dưới form (`status.top >= form.bottom` & `status.bottom <= history.top`); `<details open>` lịch sử cũ không bị đóng/nháy khi thêm; `.edit-mode-banner` hiện đúng khi bấm `Sửa` ([finance-feedback-390x844.png](file:///d:/MyLife/reports/phase6.1-ui/finance-feedback-390x844.png)) |
| Responsive `375×812`, `390×844`, `430×932` (Home, Settings, Finance) | **PASS** | **0px** horizontal overflow, 0 nút bị cắt, **0** console/page errors |
| Appearance Light + Amber & Profile/Journal copy | **PASS** | Gỡ sạch `Phase 1`, `AES-GCM`, `Đã giải mã trong RAM`; Light + Amber hiển thị sắc nét, dễ đọc ([appearance-amber-light-390x844.png](file:///d:/MyLife/reports/phase6.1-ui/appearance-amber-light-390x844.png)) |
| Kiểm thử trên iPhone Safari thật / Vault thật | **NOT RUN** | Thực hiện sau khi người dùng duyệt bản hoàn thiện trước phát hành |

---

## 5. Rủi ro còn tồn tại & Xác nhận an toàn

1. **Wrap header `Thói quen hôm nay` trên `390px`:** Với tiêu đề card `"Thói quen hôm nay"` kèm badge `"0/1 hoàn thành"` và link `"Quản lý →"`, `.card-header` tự động wrap gọn 2 dòng trên `390px` (không tràn/cắt chữ, nhưng làm thẻ cao hơn khoảng 1 dòng so với trước). Nếu muốn gọn hơn nữa ở phase sau có thể rút badge thành `0/1` thay vì `0/1 hoàn thành`.
2. **Xác nhận an toàn:** Tuyệt đối **không deploy production**, **không thay đổi logic hay dữ liệu người dùng**, không xóa `localStorage`/`IndexedDB`/cache thật, và không tự ý triển khai tiếp Phase kế tiếp.

# MyLife — Báo cáo triển khai Phase 5.1 (PWA Reliability & Accessibility)

**Ngày hoàn thành:** 2026-12-11
**Trạng thái:** Hoàn tất các cải tiến an toàn ở local; một số hạng mục phụ thuộc network/media emulation trong trình duyệt sandbox bị chặn (`BLOCKED`) và được ghi rõ bên dưới. **Không deploy production**, **không tạo/đụng Vault thật**, **không thay đổi cache strategy của Service Worker**.

---

## 1. Đã audit

### A. PWA Lifecycle (`index.html`, `public/manifest.webmanifest`, `vite.config.ts`, `src/services/pwa/pwaService.ts`, `src/features/settings/PwaStatusSection.tsx`, `src/main.tsx`)
1. **Manifest & Biểu tượng:** `manifest.webmanifest` khai báo đầy đủ `id: "/"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, `lang: "vi"`, cùng 4 icon (`/icons/icon.svg`, `/icons/apple-touch-icon.png`, `/icons/icon-192.png`, `/icons/icon-512.png`). `index.html` có đủ `apple-mobile-web-app-capable="yes"`, `apple-mobile-web-app-title="MyLife"`, `apple-touch-icon` và `manifest.webmanifest`.
2. **Thông báo cập nhật & ngoại tuyến trong giao diện:** Trước Phase 5.1, banner `"Có bản MyLife mới"` chỉ nằm sâu trong `Cài đặt → Hệ thống → Trạng thái ứng dụng` (`PwaStatusSection`). Người dùng ở Trang chủ hoặc các màn hình khác không nhận biết được khi có bản cập nhật sẵn sàng hoặc khi ứng dụng chuyển sang ngoại tuyến.
3. **Phản hồi khi kiểm tra cập nhật (`PwaStatusSection` + `pwaService`):** Nút `"Kiểm tra bản cập nhật"` gọi `checkForServiceWorkerUpdate()` không có trạng thái loading, không khóa nút chống bấm đúp khi đang cập nhật, và không hiển thị thông báo kết quả khi ứng dụng đang ở phiên bản mới nhất hoặc SW đang tải ngầm.
4. **Chiến lược cache Service Worker (`vite.config.ts`):** `myLifePwaPlugin` dùng Network-First cho `isNavigation` (có fallback về `cache.match('/index.html') || cache.match('/')` trả `503` plain text nếu chưa cache), và Cache-First cho tài nguyên tĩnh `/assets/*`, `/icons/*`, `/manifest.webmanifest`, `/favicon.svg`. Phát hiện rủi ro lệch phiên bản HTML/JS tiềm ẩn trong lúc SW mới đang `waiting` (chi tiết ở Mục 5 — giữ nguyên không tự sửa theo yêu cầu an toàn).

### B. Accessibility & UX Reliability (`src/index.css`, `src/App.css`, `src/App.tsx`, `src/app/LockGuard.tsx`, `SettingsSection`, các module CRUD)
1. **Che khuất focus bởi Header/Nav dính & bàn phím ảo:** `.app-header` và `.bottom-nav` đều `position: sticky`, nhưng `html` chưa khai báo `scroll-padding-top`/`scroll-padding-bottom` và các phần tử tương tác thiếu `scroll-margin-top`/`scroll-margin-bottom`.
2. **Focus ring bị triệt tiêu trên input:** `.form-input:focus` và `.analytics-month-picker input:focus` đặt `outline: none;` đè lên `:focus-visible`, làm mất viền tương phản cao khi điều hướng bằng bàn phím.
3. **Màn hình Khóa/Thiết lập Vault (`LockGuard.tsx`):** Thiếu `.skip-link`, thiếu `#main-content` target cho bàn phím, và ô mật khẩu chưa gắn `aria-invalid`/`aria-describedby` với thông báo lỗi (`role="alert"`).
4. **Quản lý focus Master-Detail (`SettingsSection.tsx`) & Hộp xác nhận xóa:** Chuyển vào module trong Cài đặt chưa đưa focus lên nút quay lại, và khi quay lại chưa trả focus về đúng mục vừa mở; các hộp xác nhận xóa ở Tasks, Goals, Habits, Study Notes, Finance đang dùng `role="group"` thay vì `role="alertdialog"`; thông báo tải dữ liệu thiếu `aria-live="polite"`; phần tử `disabled` thiếu độ mờ đồng bộ (`.task-check-row`, `.habit-today-check`).

---

## 2. Đã sửa (An toàn, không chạm dữ liệu/encryption/OAuth/SW strategy)

1. **PWA Update & Offline Visibility ([pwaService.ts](file:///d:/MyLife/src/services/pwa/pwaService.ts), [PwaStatusSection.tsx](file:///d:/MyLife/src/features/settings/PwaStatusSection.tsx), [App.tsx](file:///d:/MyLife/src/App.tsx)):**
   - Bổ sung `isApplyingUpdate` vào `PwaState` và hàm `checkForServiceWorkerUpdateStatus()` trả về `'update_ready' | 'installing' | 'up_to_date' | 'unavailable' | 'error'` (giữ nguyên `checkForServiceWorkerUpdate()` tương thích ngược). Đặt cờ bảo vệ chống post `SKIP_WAITING` lặp lại khi đang áp dụng cập nhật.
   - Hiển thị trạng thái `"Đang kiểm tra…"`, `"Đang cập nhật…"` và `role="status"` rõ ràng cho mọi kết quả kiểm tra bản mới trong `PwaStatusSection`.
   - Hiển thị thanh thông báo gọn tại đầu `<main>` trong `UnlockedAppShell` khi `!pwaState.online` (`"Ngoại tuyến — dữ liệu cục bộ vẫn sẵn sàng"`) hoặc khi `pwaState.updateAvailable` (`"Có phiên bản MyLife mới"` + `"Cập nhật ngay"`).

2. **Keyboard Focus, Scroll Clearance & Semantic Accessibility ([index.css](file:///d:/MyLife/src/index.css), [App.css](file:///d:/MyLife/src/App.css), [LockGuard.tsx](file:///d:/MyLife/src/app/LockGuard.tsx), [SettingsSection.tsx](file:///d:/MyLife/src/features/settings/SettingsSection.tsx)):**
   - Thêm `scroll-padding-top` / `scroll-padding-bottom` trên `html` và `scroll-margin-top` / `scroll-margin-bottom` cho các control tương tác & tiêu đề để tránh bị che dưới `.app-header`, `.bottom-nav` hoặc bàn phím ảo iOS.
   - Chỉ tắt `outline` khi `:focus:not(:focus-visible)` trên `.form-input` và `.analytics-month-picker input`, giữ nguyên viền `:focus-visible` `3px solid var(--accent-primary)`.
   - Đồng bộ trạng thái mờ `opacity: 0.65; cursor: not-allowed` cho các input/button/checkbox row đang bị `disabled` hoặc đang lưu.
   - Bổ sung `.skip-link`, `#main-content` (`tabIndex={-1}`), `aria-invalid` và `aria-describedby` vào màn hình tạo/mở khóa Vault ở `LockGuard.tsx`.
   - Thêm quản lý focus hai chiều trong `SettingsSection.tsx` (tập trung `.settings-back-btn` khi mở module và trả focus về nút module tương ứng khi quay lại danh sách).

3. **Semantic Dialogs, Live Regions & Effect Cleanup ([TaskSection.tsx](file:///d:/MyLife/src/features/TaskSection.tsx), [GoalSection.tsx](file:///d:/MyLife/src/features/GoalSection.tsx), [HabitSection.tsx](file:///d:/MyLife/src/features/HabitSection.tsx), [StudyNotesSection.tsx](file:///d:/MyLife/src/features/StudyNotesSection.tsx), [FinanceSection.tsx](file:///d:/MyLife/src/features/FinanceSection.tsx), [AnalyticsSection.tsx](file:///d:/MyLife/src/features/AnalyticsSection.tsx), [ProfileSection.tsx](file:///d:/MyLife/src/features/settings/ProfileSection.tsx)):**
   - Nâng cấp hộp xác nhận xóa từ `role="group"` lên `role="alertdialog"` ở Tasks, Goals, Habits, Study Notes, Finance.
   - Bổ sung `aria-live="polite"` cho toàn bộ trạng thái `"Đang tải…"`.
   - Dọn cảnh báo ESLint `react-hooks/set-state-in-effect` trong `ProfileSection.tsx` với `cancelled` guard.

4. **Unit Tests bổ sung ([phase4-independent.test.ts](file:///d:/MyLife/tests/phase4-independent.test.ts)):**
   - Kiểm tra trạng thái khởi tạo `isApplyingUpdate: false` & `checkForServiceWorkerUpdateStatus()` trả `'unavailable'` an toàn ngoài production SW.
   - Kiểm tra `focusAndScrollField` tôn trọng `prefers-reduced-motion: reduce` (`behavior: 'auto'`) vs bình thường (`behavior: 'smooth'`).

---

## 3. Đã kiểm thử

| Hạng mục kiểm thử | Trạng thái | Kết quả quan sát thực tế |
|---|---|---|
| `npm test` (`vitest run`) | **PASS** | `tests/phase4-independent.test.ts`: **13/13 passed** |
| `npm run build` (`tsc -b && vite build`) | **PASS** | TypeScript + Vite build sạch: `dist/assets/index-DYzORY9V.js` (`429.24 kB`), `dist/assets/index-DeVEquXP.css` (`45.26 kB`), `dist/sw.js` (`3.29 kB`) |
| ESLint (toàn bộ 13 file `.ts`/`.tsx` chỉnh sửa/test) | **PASS** | **0 errors, 0 warnings** |
| Production Bundle & Snapshot Isolation | **PASS** | `BUNDLE_ISOLATION_OK` (0 tham chiếu `testFixtures`, `Phase4FixtureVaultProvider`, `InMemoryVaultRepository`, `phase4-test` trong `dist/assets/*.js`); snapshot Phase 4 và báo cáo Phase 5 nguyên vẹn |
| `dist/sw.js` Syntax & `PRECACHE` Asset Verification (`http://127.0.0.1:4176`) | **PASS** | `SW_SYNTAX_OK`, `PRECACHE_COUNT=10`: tất cả 10 đường dẫn (`/`, `/index.html`, `/manifest.webmanifest`, `/favicon.svg`, `/icons/icon.svg`, `/icons/apple-touch-icon.png`, `/icons/icon-192.png`, `/icons/icon-512.png`, JS bundle, CSS bundle) trả về HTTP `200` với đúng `Content-Type` |
| Manifest & Lock Screen Check (`http://127.0.0.1:4176`) | **PASS** | `MyLife – Personal OS` (`short_name: "MyLife"`, `display: "standalone"`, `4 icons`); Lock/Setup screen hiển thị sạch ở `390×844` (không tạo Vault), `.skip-link` hiện rõ khi nhấn `Tab` ([preview-lock-390x844.png](file:///d:/MyLife/reports/phase5.1-ui/preview-lock-390x844.png)) |
| Keyboard Navigation, Skip-link, Focus Restore & `role="alertdialog"` (`http://127.0.0.1:5175`) | **PASS** | `Tab` hiện `.skip-link` trong viewport (`x=16, y=12, 232×40`); `ArrowRight` trên `#nav-tab-home` chuyển sang `#nav-tab-settings`; mở `Công việc` đưa focus vào `.settings-back-btn`; bấm `Xóa` mở `[role="alertdialog"]` & `Giữ lại` đóng sạch không xóa dữ liệu; bấm `← Cài đặt` trả focus về đúng nút `Công việc` |
| Responsive Viewports `375×812`, `390×844`, `430×932` (`http://127.0.0.1:5175`) | **PASS** | Home, Settings Hub, PwaStatus, Finance: **0px horizontal overflow** trên cả 3 kích thước; **0 console/page errors** |

---

## 4. Chưa thể kiểm thử / Bị chặn môi trường

| Hạng mục | Trạng thái | Lý do cụ thể |
|---|---|---|
| Tải lại trang khi ngoại tuyến thực sự (`offline: true`) & Kiểm tra `.pwa-offline-banner` trên Chromium | **BLOCKED** | Môi trường `webview_browser` sandbox hiện tại không hỗ trợ API ngắt mạng (`context.setOffline()`) và không hỗ trợ `page.evaluate()`, nên chưa thể xác nhận trực tiếp trang tải lại khi mất mạng hay đọc `navigator.serviceWorker.controller` / `caches.keys()` trong Chromium tự động |
| Emulate `prefers-reduced-motion: reduce` trong Chromium | **BLOCKED** | `page.emulateMedia()` và `page.evaluate()` không được hỗ trợ trong `webview_browser` sandbox (đã kiểm tra CSS `@media (prefers-reduced-motion: reduce)` trong `src/App.css` và unit test `focusAndScrollField` trong `tests/phase4-independent.test.ts` — đều PASS) |
| Kiểm thử trên iPhone Safari thật, bàn phím ảo iOS & chế độ Home Screen standalone | **NOT RUN** | Cần chạy thủ công trên thiết bị iPhone thật với Safari sau khi người dùng/ChatGPT quyết định thời điểm preview qua HTTPS hoặc deploy |
| Kiểm thử trên Vault thật / dữ liệu IndexedDB của người dùng | **NOT RUN** | Bị cấm tuyệt đối trong phạm vi Phase 5.1 để bảo toàn dữ liệu người dùng |

---

## 5. Rủi ro cần người dùng quyết định

1. **Nguy cơ lệch phiên bản HTML/JS trong lúc Service Worker mới đang chờ (`waiting`):**
   - *Hiện trạng (`vite.config.ts` dòng 149–167):* Khi `mylife-app-shell-v1` đang kiểm soát tab và người dùng mở lại trang lúc online (trong khi `v2` đang chờ người dùng bấm cập nhật hoặc vừa deploy), `isNavigation` dùng chiến lược Network-First sẽ tải `index.html` của `v2` và ghi đè vào cache `v1` (`cache.put('/', ...)`). Nếu kết nối mạng bị rớt ngay trước khi tải xong file `/assets/index-v2.js`, cache `v1` có thể chứa HTML `v2` đi kèm danh sách JS cũ của `v1` (mất đồng bộ App Shell offline).
   - *Không tự sửa trong Phase 5.1:* Theo đúng giới hạn an toàn, Phase 5.1 giữ nguyên chiến lược cache của `vite.config.ts`. Nếu người dùng muốn xử lý triệt để ở phase tiếp theo, giải pháp khuyến nghị là phục vụ `isNavigation` theo cơ chế không ghi đè HTML mới vào cache của SW cũ khi `self.registration.waiting` đang tồn tại, hoặc dùng App Shell Cache-First gắn với prompt `"Cập nhật ngay"` đã có ở Shell.
2. **Tách `purpose` icon trong `manifest.webmanifest`:**
   - Hiện tại icon `512x512` dùng `"purpose": "any maskable"`. Chạy ổn trên iOS/Android và vượt qua `pwaSelfTest`, nhưng theo khuyến nghị PWA mới nhất nên có hai icon tách riêng `"any"` và `"maskable"` (tối ưu phần vùng an toàn khi cắt hình tròn/bo góc trên Android). Có thể cân nhắc ở lần cập nhật asset kế tiếp.

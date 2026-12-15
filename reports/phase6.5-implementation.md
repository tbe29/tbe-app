# PHASE 6.5 — SAFE HOME UNDO & INTERACTION RELIABILITY REPORT

**Workspace:** `D:\MyLife`  
**Ngày hoàn thành:** 2026-12-11  
**Trạng thái:** Hoàn tất triển khai LOCAL và kiểm chứng đầy đủ — **KHÔNG deploy production**, **KHÔNG chạm dữ liệu Vault thật**.

---

## 1. Danh sách file đã sửa và tạo mới

### Mã nguồn đã sửa / tạo mới (6 file)
1. [DashboardSection.tsx](file:///D:/MyLife/src/features/DashboardSection.tsx) *(sửa)* — Tích hợp Undo banner (7s, 1 slot gần nhất), R2 tách biệt lỗi ghi & lỗi `refreshVaultState()`, R3 gọi `toggleHabitDate`, R4 cập nhật `todayKey` khi sang ngày mới/resume, R5 đưa `"Quản lý →"` lên header thẻ `"Mục tiêu"`.
2. [taskService.ts](file:///D:/MyLife/src/features/taskService.ts) *(sửa)* — Bổ sung `expectedUpdatedAt?: string` (`MutationConflictError`), `input?: TaskInput` tùy chọn, và `nextMonotonicIsoTimestamp()` đảm bảo `updatedAt` tăng đơn điệu.
3. [habitService.ts](file:///D:/MyLife/src/features/habitService.ts) *(sửa)* — Bổ sung `toggleHabitDate()` đọc bản ghi mới nhất từ Vault, kiểm tra `expectedUpdatedAt` và chỉ đảo đúng `dateKey` trên `completedDates`; cập nhật `updateHabit()` dùng `nextMonotonicIsoTimestamp()`.
4. [mutationGuard.ts](file:///D:/MyLife/src/features/mutationGuard.ts) *(tạo mới)* — Định nghĩa `MutationConflictError`, `HomeUndoRejectedError`, và `nextMonotonicIsoTimestamp()`.
5. [homeUndoService.ts](file:///D:/MyLife/src/features/homeUndoService.ts) *(tạo mới)* — Điều phối `executeHomeUndo()`, thông điệp tiếng Việt (`formatHomeUndoMessage()`), và helper cập nhật list Home (`applySavedTaskToDueList()`, `applySavedHabitToTodayList()`).
6. [App.css](file:///D:/MyLife/src/App.css) *(sửa)* — Thêm style `.home-undo-banner`, `.home-undo-message`, `.home-undo-actions`, `.home-undo-btn`, `.home-undo-dismiss-btn`, `.home-sync-banner` bảo đảm touch target `>= 44px` và không tràn ngang.

### Test & minh chứng tạo mới
1. [phase6.5-home-undo.test.ts](file:///D:/MyLife/tests/phase6.5-home-undo.test.ts) *(tạo mới)* — 9 test cases cho Undo Task/Habit, conflict, xóa bản ghi, khóa Vault, lệch generation, đổi ngày địa phương, lỗi đọc DB và lỗi `refreshVaultState`.
2. [home-undo-task-390x844.png](file:///D:/MyLife/reports/phase6.5-ui/home-undo-task-390x844.png)
3. [home-undo-habit-375x812.png](file:///D:/MyLife/reports/phase6.5-ui/home-undo-habit-375x812.png)
4. [home-undo-light-390x844.png](file:///D:/MyLife/reports/phase6.5-ui/home-undo-light-390x844.png)
5. [phase6.5-implementation.md](file:///D:/MyLife/reports/phase6.5-implementation.md) *(báo cáo này)*

*Xác nhận không sửa các module ngoài phạm vi (Finance, Vault/Encryption, IndexedDB schema, Backup/Restore, Google Calendar OAuth, Appearance sync Phase 4, Service Worker/PWA, Navigation 2 tab).*

---

## 2. Cơ chế Undo đã triển khai (Immediate Persist + Guarded Reverse Mutation)

1. **Ghi ngay xuống Vault/IndexedDB:** Khi người dùng chạm checkbox Task hoặc Habit trên Home, ứng dụng gọi `updateTask()` hoặc `toggleHabitDate()` ghi thẳng bản ghi mã hóa xuống repository. Chỉ sau khi ghi thành công mới hiển thị `.home-undo-banner`. Không dùng delayed commit hay chỉ lưu tạm trên RAM.
2. **Banner gọn, 1 slot tại một thời điểm:**
   - Chỉ giữ 1 `HomeUndoPayload` gần nhất (khi tick nhiều mục liên tiếp, thao tác mới thay thế banner cũ và reset timer **7 giây**).
   - Giữ thẻ `"Việc đến hạn"` / `"Thói quen hôm nay"` vẫn hiển thị khi `undoBanner` hoặc lỗi/cảnh báo đồng bộ đang mở (kể cả khi công việc cuối cùng vừa hoàn thành làm `dueTasks.length === 0`).
   - Có nút `Hoàn tác` (chiều cao đo được `44px`) và nút đóng `✕` (`44×44px`), văn bản tiếng Việt rõ ràng (`"Đã hoàn thành “…”."`, `"Đã hoàn thành hôm nay: “…”."`).
3. **Vòng đời sạch trên RAM:**
   - Payload Undo chỉ lưu metadata tối thiểu (`kind`, `id`, `title`, trạng thái trước/sau, `expectedUpdatedAt`, `expectedGeneration`, `dateKey` với Habit) trong state RAM của `DashboardSection`.
   - Khi chuyển tab/module (`DashboardSection` unmount), khóa Vault (`LockGuard` unmount children hoặc `vaultKey` đổi), hay đóng/refresh app: timer bị hủy (`clearTimeout`) và payload RAM bị xóa sạch; dữ liệu đã tick ban đầu vẫn còn nguyên trong IndexedDB.

---

## 3. Cách bảo vệ khỏi Stale Data và Vault Generation Mismatch

1. **Cấp dịch vụ (`taskService.ts`, `habitService.ts`, `homeUndoService.ts`):**
   - `nextMonotonicIsoTimestamp()` bảo đảm `updatedAt` luôn tiến tối thiểu `+1ms` sau mỗi lần sửa dù xảy ra trong cùng một mili-giây.
   - `toggleHabitDate()` **luôn đọc lại bản ghi mới nhất** từ `repository.getDecryptedRecordById`, kiểm tra `expectedUpdatedAt`, và chỉ thêm/bỏ duy nhất `dateKey` mục tiêu — bảo toàn 100% các ngày lịch sử khác trong `completedDates` (loại bỏ hoàn toàn nguy cơ dùng snapshot cũ từ UI).
   - `executeHomeUndo()` kiểm tra: (a) `vaultKey` hợp lệ, (b) `currentGeneration === undo.expectedGeneration` cả ở tham số lẫn `repository.getVaultMetadata()` mới đọc, (c) bản ghi vẫn tồn tại (không bao giờ tạo lại bản ghi đã xóa), và (d) `record.data.updatedAt === undo.expectedUpdatedAt` cùng trạng thái hiện khớp `nextCompleted`/`nextDoneOnDate`. Mọi sai lệch đều ném `HomeUndoRejectedError` với thông báo tiếng Việt rõ ràng và không ghi đè dữ liệu mới.
2. **Cấp component (`DashboardSection.tsx`):**
   - Dùng `mountedRef`, `sessionEpochRef`, `undoSeqRef` và `vaultContextRef` cập nhật trong `useEffect([vaultKey, vaultMeta?.activeGeneration])`.
   - `undoBanner` chỉ có hiệu lực khi `undoState.vaultKey === vaultKey && undoState.generation === vaultMeta?.activeGeneration`, nên mọi callback/timer từ generation cũ hoặc sau unmount không bao giờ cập nhật state hay ghi sang generation mới.

---

## 4. Cách xử lý Mutation thành công nhưng `refreshVaultState()` thất bại (R2) & các sửa lỗi Group B

- **R2 (Tách lỗi ghi & lỗi refresh):** Trong `toggleTaskCompleted()`, `toggleHabitToday()`, và `handleUndo()`, bước ghi repository (`updateTask` / `toggleHabitDate` / `executeHomeUndo`) nằm trong `try/catch` riêng biệt. Ngay khi ghi DB thành công:
  - Cập nhật tức thì danh sách `dueTasks` / `todayHabits` từ bản ghi đã lưu thực tế (`applySavedTaskToDueList`, `applySavedHabitToTodayList`).
  - Cho phép hiển thị Undo banner bình thường vì dữ liệu DB đã thay đổi thật.
  - Thực thi `refreshVaultState()` trong một `try/catch` riêng ở sau: nếu `refreshVaultState()` lỗi, **không báo sai là lưu thất bại** và **không ghi lại DB**, mà hiện `.home-sync-banner` với thông báo rõ ràng kèm nút `"Tải lại trạng thái"` (`handleRetrySync()`).
- **R4 (Ngày địa phương):** Đồng bộ `now` mỗi 60s và khi PWA nhận `focus` / `visibilitychange` (khi `!document.hidden`), giúp `todayKey` và `todayWeekday` kích hoạt `useEffect` tải lại `dueTasks` / `todayHabits` khi sang ngày mới ngay cả khi `currentRevision` không đổi. Ngoài ra, lỗi đọc `listTasks`/`listHabits` hiển thị banner lỗi + nút `"Tải lại trạng thái"` thay vì ẩn thẻ im lặng.
- **R5 (Home Goals):** Đưa nút `"Quản lý →"` lên `.card-header-meta` của thẻ `"Mục tiêu"`, xóa nút `"Xem chi tiết →"` dư thừa ở đáy thẻ.

---

## 5. Kết quả kiểm thử sau lần sửa cuối

### A. Automated Tests, Build, ESLint & Bundle Isolation

| Hạng mục | Lệnh / Phạm vi | Kết quả | Chi tiết đo được |
|---|---|---|---|
| Unit & Regression Tests | `npm.cmd test` (`vitest run`) | **PASS** | **4/4 files, 27/27 tests passed**: `tests/phase4-independent.test.ts` (13), `tests/phase6.5-home-undo.test.ts` (9), `tests/phase5-2-sw-safety.test.ts` (2), `tests/phase5-3-pwa-readiness.test.ts` (3) |
| TypeScript & Production Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** | `dist/index.html` 1.04 kB, `dist/sw.js` 3.33 kB, `dist/assets/index-BQHuZIUZ.css` 48.30 kB, `dist/assets/index-BCZshP82.js` 443.73 kB (built in 361ms) |
| ESLint các file sửa & test mới | `npx.cmd eslint src/features/DashboardSection.tsx src/features/taskService.ts src/features/habitService.ts src/features/mutationGuard.ts src/features/homeUndoService.ts tests/phase6.5-home-undo.test.ts` | **PASS** | 0 errors, 0 warnings |
| Production Bundle Isolation | Kiểm tra `dist/assets/*.js` | **PASS** | `BUNDLE_ISOLATION_OK` (`testFixtures`/`Phase4TestVaultProvider`/`InMemoryVaultRepository`/`phase4-test` không lọt vào bundle) |
| Integrity Snapshot & Audit | `reports/phase4-pre-refactor-snapshot`, `reports/phase6.4-audit.md` | **PASS** | Còn nguyên vẹn (`True`) |

### B. Chromium CDP Live Verification (`phase4-test` cô lập — `375×812`, `390×844`, `430×932`)

| Kịch bản | Kết quả | Bằng chứng đo thực tế |
|---|---|---|
| Tick Task → biến mất ngay + Undo banner → bấm `Hoàn tác` | **PASS** | Banner `"Đã hoàn thành “Kiểm tra responsive Home & Finance”."`; `Hoàn tác` `74×44px`, `✕` `44×44px`; `overlapsNav: false`; bấm `Hoàn tác` khôi phục đúng 1 item |
| Hết 7 giây tự ẩn banner | **PASS** | Sau `7400ms`: `hasBanner: false`, `hasTasksCard: false` (task giữ nguyên trạng thái đã hoàn thành) |
| Tick Habit → Undo → Tick lại → Bấm `✕` → chuyển tab kiểm tra lưu | **PASS** | Banner `"Đã hoàn thành hôm nay: “Đi bộ buổi sáng”."`; Undo đưa về `0/1`; bấm `✕` đóng banner và giữ nguyên `1/1` khi sang Settings rồi quay lại |
| Chuyển tab/unmount hủy Undo đang chờ | **PASS** | Mở Undo banner → chuyển `Cài đặt` → quay lại `Trang chủ` → `hasBanner: false`, dữ liệu đã tick giữ nguyên |
| Thao tác liên tiếp (Habit rồi Task) | **PASS** | `sequentialBannerCount: 1` (banner mới thay thế banner cũ) |
| Home Goals `"Quản lý →"` header | **PASS** | `goalsManage: "Quản lý →"`, `hasOldViewDetails: false`, `goalsBtnH: 44px` |
| Responsive `375×812`, `390×844`, `430×932` & Light/Dark mode | **PASS** | `scrollWidth === innerWidth` ở cả 3 kích thước (`375`, `390`, `430`), Light/Dark rõ nét, `consoleErrors: []` |
| Finance Self-Test trên trình duyệt (profile tạm cô lập) | **PASS** | `"Kết quả Phase 3 (Finance): 21/21 phép kiểm tra (4313 ms) ĐẠT 21/21"` |

---

## 6. Ảnh minh chứng Trước / Sau

- **Home Trước (Phase 6.3, `375×812`):** [home-after-375x812.png](file:///D:/MyLife/reports/phase6.3-ui/home-after-375x812.png)
- **Home Sau — Task Undo (Dark `390×844`):** [home-undo-task-390x844.png](file:///D:/MyLife/reports/phase6.5-ui/home-undo-task-390x844.png)
- **Home Sau — Habit Undo (Dark `375×812`):** [home-undo-habit-375x812.png](file:///D:/MyLife/reports/phase6.5-ui/home-undo-habit-375x812.png)
- **Home Sau — Task Undo + Goals Header (Light `390×844`):** [home-undo-light-390x844.png](file:///D:/MyLife/reports/phase6.5-ui/home-undo-light-390x844.png)

---

## 7. Những trường hợp chưa kiểm thử trực tiếp & Xác nhận an toàn

- **Thiết bị iPhone Safari vật lý thật:** `NOT RUN` (kiểm chứng UI thực hiện trên Google Chrome headless CDP tại `375×812`, `390×844`, `430×932`).
- **Khóa Vault thật khi banner mở:** Trong harness `phase4-test`, `lockVault` là stub nên hành vi khóa Vault & generation change được kiểm chứng qua **Vitest (`vaultKey: null` + re-encrypt sang generation 2)** kết hợp **kiểm thử unmount trên Chromium** và đối chiếu [LockGuard.tsx:252](file:///D:/MyLife/src/app/LockGuard.tsx#L252).
- **Lỗi `refreshVaultState()` giả lập trực tiếp trong DOM trình duyệt:** Được kiểm chứng bằng **code inspection luồng hai pha trong `DashboardSection.tsx`** và **Vitest unit test mô phỏng lỗi refresh sau khi repository đã commit**.
- **Xác nhận an toàn cuối:** Tuyệt đối **không deploy production**, **không đụng tới Vault thật, IndexedDB hay `localStorage` người dùng**, và không còn background task hay dev server nào chạy nền.

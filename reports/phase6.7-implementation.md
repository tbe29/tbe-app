# PHASE 6.7 — TASK/HABIT CONSISTENCY HARDENING REPORT

**Workspace:** `D:\MyLife`  
**Ngày hoàn thành:** 2026-12-11  
**Trạng thái:** Hoàn tất chỉnh sửa LOCAL (Group A–C), điều tra kiến trúc (Group D), và kiểm thử đầy đủ — **KHÔNG deploy production**, **KHÔNG sửa IndexedDB schema / EncryptedRepository**, **KHÔNG đụng dữ liệu Vault thật**.

---

## 1. File đã sửa và tạo mới

### Mã nguồn đã sửa / tạo mới (5 file)
1. [useLocalClock.ts](file:///D:/MyLife/src/hooks/useLocalClock.ts) *(tạo mới)* — Hook đồng bộ thời gian địa phương dùng chung (`msUntilNextLocalMidnight`, timer căn chuẩn mốc `00:00:00.050`, interval 60s, và listener `focus`/`visibilitychange` trong một `useEffect` duy nhất).
2. [habitService.ts](file:///D:/MyLife/src/features/habitService.ts) *(sửa)* — Mở rộng `updateHabit()` nhận tùy chọn `habitId` và `expectedUpdatedAt` (giữ tương thích 100% chữ ký `habit` cũ); bảo đảm sửa metadata luôn đọc `record.data.completedDates` mới nhất từ repository khi không truyền `completedDates`.
3. [HabitSection.tsx](file:///D:/MyLife/src/features/HabitSection.tsx) *(sửa)* — `submit()` truyền `habitId` cho `updateHabit` khi sửa thông tin (bảo toàn `completedDates` mới nhất từ DB); `markToday()` chuyển sang `toggleHabitDate()` theo `dateKey` + `expectedUpdatedAt` (`MutationConflictError`); dùng `useLocalClock()` đồng bộ ngày địa phương với Home.
4. [homeUndoService.ts](file:///D:/MyLife/src/features/homeUndoService.ts) *(sửa)* — Tách và export kiểu `SessionScoped<T>` cùng helper `readSessionScoped()`.
5. [DashboardSection.tsx](file:///D:/MyLife/src/features/DashboardSection.tsx) *(sửa)* — Thay thế effect đồng hồ riêng bằng `useLocalClock()`, căn chỉnh checkbox `todayKey` khớp 100% với `actionDateKey` khi qua nửa đêm, và chuyển toàn bộ cờ busy (`isUpdatingTask`, `isUpdatingHabit`, `isUndoing`, `isRetryingSync`) + error/warning/Undo sang `SessionScoped<T>` để không bao giờ mắc kẹt hoặc rò rỉ khi đổi generation.

### Test & Báo cáo tạo mới
1. [phase6.7-consistency-hardening.test.ts](file:///D:/MyLife/tests/phase6.7-consistency-hardening.test.ts) *(tạo mới — 4 tests)*
2. [phase6.7-implementation.md](file:///D:/MyLife/reports/phase6.7-implementation.md) *(báo cáo này)*

---

## 2. Những vấn đề đã sửa (Group A, Group B, Group C)

### Group A — Habit Settings consistency (xử lý LOW #4 từ Phase 6.6)
- **Chỉnh sửa thông tin Habit (`HabitSection.submit`):** Truyền `habitId: editingId` và `input: { title, activeDays }` (không truyền `completedDates`), khiến `updateHabit()` đọc `record.data` mới nhất từ repository và giữ nguyên toàn bộ `completedDates` mới nhất ngay cả khi Home hoặc nguồn khác vừa cập nhật trước đó.
- **Đánh dấu hoàn thành (`HabitSection.markToday`):** Chuyển hoàn toàn sang `toggleHabitDate({ vaultKey, repository, habitId: habit.id, dateKey: today, targetCompleted, expectedUpdatedAt: habit.updatedAt })`. Nếu xảy ra xung đột `MutationConflictError`, UI báo rõ và gọi `reload()` tải lại dữ liệu mới nhất thay vì ghi đè bằng snapshot cũ.
- **Không đổi model/schema:** `HabitItem` và `validateHabitItem()` giữ nguyên hoàn toàn, tương thích dữ liệu cũ.

### Group B — Vault generation state (xử lý LOW #1 từ Phase 6.6)
- **Khắc phục kẹt cờ busy giữa lúc `await`:** Thay vì cờ boolean trần có thể bị bỏ qua reset trong `finally` nếu `sessionEpochRef` tăng giữa chừng, toàn bộ `updatingTaskState`, `updatingHabitState`, `undoingState`, `retryingSyncState`, các error/warning banner và `undoState` đều bọc bằng `SessionScoped<T>` (`{ value, vaultKey, generation }`) và đọc qua `readSessionScoped()`.
- **Kết quả:** Ngay khoảnh khắc `vaultKey` hoặc `vaultMeta.activeGeneration` thay đổi (kể cả khi `DashboardSection` không unmount), giao diện session mới tự động hết trạng thái `disabled`, hết banner cũ và vô hiệu hóa mọi callback/Undo từ session cũ. Đồng thời `isSameActiveSession()` vẫn chặn tuyệt đối callback cũ cập nhật state hay ghi đè vào generation mới.

### Group C — Midnight synchronization (xử lý LOW #3 từ Phase 6.6)
- **Hook dùng chung `useLocalClock()`:** Kết hợp timer hẹn đúng mốc `00:00:00.050` của ngày địa phương kế tiếp (`msUntilNextLocalMidnight`), interval 60 giây, và sự kiện `focus` + `visibilitychange` trong một `useEffect` duy nhất (cả `DashboardSection` và `HabitSection` cùng dùng, không nhân đôi logic hay tạo interval thừa).
- **Đồng nhất `todayKey` hiển thị và `actionDateKey` ghi DB:** Khi người dùng bấm checkbox Habit trên Home hoặc Settings:
  - Kiểm tra `localDateKey(new Date()) === todayKey`. Nếu đồng hồ vừa bước qua `00:00` trước nhịp render kế tiếp, handler gọi `syncNow()`, làm mới danh sách sang ngày mới và thông báo rõ thay vì ghi nhầm checkbox của hôm qua vào `dateKey` hôm nay.
  - Ở điều kiện bình thường (`liveDateKey === todayKey`), `actionDateKey` chính là `todayKey` đang hiển thị trên checkbox. Sau mỗi mutation/Undo thành công, `syncNow()` cập nhật lại đồng hồ nếu cần.

---

## 3. Những vấn đề chỉ điều tra — Group D (TOCTOU Investigation, LOW #2)

*Tuân thủ giới hạn: **không sửa `encryptedRepository.ts`, `vaultRepository.ts`, hay `inMemoryRepository.ts`**.*

1. **Vị trí chính xác của chuỗi Đọc → Kiểm tra → Ghi:**
   - **Đọc & Giải mã (TX 1 `readonly`):** `getDecryptedRecordById` ([encryptedRepository.ts:1426-1435](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L1426-L1435)) đọc envelope và gọi WebCrypto `decryptRecord`.
   - **Kiểm tra điều kiện (RAM JS):** `updateTask` ([taskService.ts:107-114](file:///D:/MyLife/src/features/taskService.ts#L107-L114)), `toggleHabitDate` ([habitService.ts:106-113](file:///D:/MyLife/src/features/habitService.ts#L106-L113)), và `executeHomeUndo` ([homeUndoService.ts:126-133, 159-167](file:///D:/MyLife/src/features/homeUndoService.ts#L126-L167)) so sánh `record.data.updatedAt === expectedUpdatedAt` trên RAM.
   - **Mã hóa & Ghi (TX 2 `readonly` + WebCrypto RAM + TX 3 `readwrite`):** `updateEncryptedRecord` ([encryptedRepository.ts:1394-1424](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L1394-L1424)) gọi `getEnvelopeById` (TX 2), chạy `await encryptRecord(...)` (WebCrypto AES-GCM `async` ở RAM), rồi gọi `updateEnvelope` ([encryptedRepository.ts:938-1055](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L938-L1055), TX 3), nơi `existingReq.onsuccess` hiện chỉ kiểm tra tồn tại ID, `module`, và `activeGeneration` — **chưa kiểm tra `existingReq.result.updatedAt` hoặc `meta.currentRevision`**.
2. **IndexedDB transaction có bảo đảm compare-and-write an toàn trong kiến trúc mã hóa hiện tại không?**
   - **Không thể đưa `decryptRecord`/`encryptRecord` vào cùng một transaction IndexedDB:** WebCrypto (`crypto.subtle`) trả về `Promise` bất đồng bộ; theo chuẩn trình duyệt, transaction IndexedDB sẽ tự động commit/hết hiệu lực nếu chờ Promise ngoài IDBRequest. Chính `EncryptedRepository` đã áp dụng đúng chuẩn này tại `commitFinanceMutation` ([encryptedRepository.ts:750-780](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L750-L780)): hoàn tất toàn bộ WebCrypto trước, rồi mới mở `readwrite` transaction để kiểm tra điều kiện **đồng bộ** trong callback IDB và `put()` nguyên tử.
   - **Tuy nhiên, IndexedDB HOÀN TOÀN CÓ THỂ bảo đảm compare-and-write nguyên tử ngay trước khi ghi** bằng cách kiểm tra metadata không mã hóa (`existingEnvelope.updatedAt` hoặc `meta.currentRevision`) đồng bộ bên trong callback `onsuccess` của TX 3!
3. **Ảnh hưởng tới WebCrypto async và các module khác:**
   - WebCrypto vẫn giữ nguyên 100% ở ngoài transaction (không đổi khóa, IV, AAD hay định dạng `EncryptedRecordEnvelope`).
   - Nếu chọn CAS theo `currentRevision` toàn cục (như `commitFinanceMutation`), ghi song song vào hai module khác nhau (ví dụ Finance vs Tasks) sẽ báo conflict giả. Nếu chọn CAS theo **từng bản ghi** (`expectedEnvelopeUpdatedAt` so khớp với `existingEnvelope.updatedAt` trong `updateEnvelope`), chỉ xung đột khi hai bên cùng ghi đúng **1 ID bản ghi** — hoàn toàn không ảnh hưởng các module khác và không đổi IndexedDB schema.
4. **Giải pháp tối thiểu đề xuất (dừng ở mức thiết kế, chưa triển khai vì chạm `VaultRepository` / `EncryptedRepository`):**
   - Thêm tham số tùy chọn `expectedEnvelopeUpdatedAt?: string` vào `UpdateEncryptedRecordParams<T>` (`encryptedRepository.ts`, `vaultRepository.ts`, `inMemoryRepository.ts`).
   - `getDecryptedRecordById` trả về thêm hoặc caller truyền `record.metadata.updatedAt` xuống `updateEncryptedRecord`.
   - Trong `updateEnvelope`, ngay tại `existingReq.onsuccess` (trước `recordsStore.put(envelope)`), nếu `expectedEnvelopeUpdatedAt !== undefined && existingReq.result.updatedAt !== expectedEnvelopeUpdatedAt`, gọi `abortWithReason(new MutationConflictError(...))`.
   - Vì việc này sửa contract `VaultRepository` và `EncryptedRepository`, báo cáo ghi rõ và dừng đúng theo giới hạn an toàn của Phase 6.7.

---

## 4. Những vấn đề còn tồn tại & Giới hạn kiểm thử

1. **Cửa sổ TOCTOU đa tab (~2–5ms) khi ghi cùng 1 bản ghi (`LOW #2`):** Vẫn còn ở mức lý thuyết nếu người dùng mở 2 tab cùng sửa 1 bản ghi Task/Habit trong cùng mili-giây, do chưa sửa `EncryptedRepository` (đã phân tích phương án tối thiểu ở mục 3).
2. **Thiết bị iPhone Safari vật lý thật:** `NOT RUN`.
3. **Chuyển qua nửa đêm `23:59 → 00:00` trên browser thật đang mở liên tục:** Đã kiểm chứng logic tính lịch `msUntilNextLocalMidnight` + rollover `getLocalDateKey` bằng Vitest và kiểm tra code `useLocalClock` + boundary guard trong `DashboardSection`/`HabitSection`; chưa để Chromium treo chạy xuyên qua `00:00` giờ hệ thống thật.

---

## 5. Kết quả kiểm thử thực tế sau lần sửa cuối

### A. Vitest, Production Build, ESLint & Bundle Isolation

| Hạng mục | Lệnh | Kết quả | Chi tiết |
|---|---|---|---|
| Unit & Regression Tests | `npm.cmd test` (`vitest run`) | **PASS** | **5/5 files, 31/31 tests passed**: `phase4-independent.test.ts` (13, gồm 3 test Finance), `phase6.5-home-undo.test.ts` (9), `phase6.7-consistency-hardening.test.ts` (4), `phase5-2-sw-safety.test.ts` (2 SW), `phase5-3-pwa-readiness.test.ts` (3 PWA) |
| TypeScript & Vite Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** | `dist/index.html` 1.04 kB, `dist/sw.js` 3.33 kB, `dist/assets/index-BQHuZIUZ.css` 48.30 kB, `dist/assets/index-DIrqX5o8.js` 444.84 kB (built in 485ms) |
| ESLint các file sửa & test mới | `npx.cmd eslint src/hooks/useLocalClock.ts src/features/homeUndoService.ts src/features/habitService.ts src/features/HabitSection.tsx src/features/DashboardSection.tsx tests/phase6.7-consistency-hardening.test.ts` | **PASS** | **0 errors, 0 warnings** |
| Production Bundle Isolation | Kiểm tra `dist/assets/*.js` | **PASS** | `BUNDLE_ISOLATION_OK` (`testFixtures`/`Phase4TestVaultProvider`/`InMemoryVaultRepository`/`phase4-test` không xuất hiện trong bundle) |

### B. Chromium CDP Live Verification (`phase4-test` cô lập tại `390×844`)

| Kịch bản | Kết quả | Bằng chứng đo được |
|---|---|---|
| Tick Habit trên Home (`1/1`) → mở Settings `Thói quen` | **PASS** | `checked: true`, `tag: "Hôm nay 1/1"` |
| Sửa tên Habit trong Settings (`"Đi bộ buổi sáng 20p"`) | **PASS** | `checked: true`, `tag: "Hôm nay 1/1"` (lịch sử hoàn thành hôm nay được giữ nguyên) |
| Bỏ tick Habit trong Settings (`toggleHabitDate`) → quay lại Home | **PASS** | Home hiển thị `title: "Đi bộ buổi sáng 20p"`, `checked: false`, `tag: "0/1"`, `scrollW: 390 === innerW: 390` |
| Finance Regression Self-Test trên browser (profile tạm) | **PASS** | `"Kết quả Phase 3 (Finance): 21/21 phép kiểm tra (2674 ms) ĐẠT 21/21"` |
| Lỗi console / runtime | **PASS** | `consoleErrors: []` |

---

## 6. Xác nhận tuân thủ & An toàn

- **KHÔNG deploy production** lên Netlify; cấu hình domain/production giữ nguyên.
- **KHÔNG thay đổi** Vault/Encryption/PBKDF2/AES-GCM, IndexedDB schema/repository, Backup/Restore, Finance business rules, Google Calendar OAuth, Appearance sync Phase 4, Service Worker/PWA hay cấu trúc 2 tab chính.
- **KHÔNG đụng Vault thật hay dữ liệu cá nhân** và không còn dev server hay background task nào chạy nền.
- Dừng tại đây, không tự triển khai Phase 6.8.

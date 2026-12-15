# PHASE 6.6 — INDEPENDENT DATA SAFETY & REGRESSION AUDIT

**Workspace:** `D:\MyLife`  
**Ngày kiểm tra:** 2026-12-11  
**Phạm vi:** Kiểm tra độc lập sau Phase 6.5 (AUDIT ONLY — **không sửa mã nguồn**, **không refactor**, **không đổi schema/repository**, **không chạm Vault thật**, **không deploy production**).

---

## 1. Tổng kết phân loại phát hiện

| Mức độ | Số lượng | Tóm tắt |
|---|---|---|
| **CRITICAL** | **0** | Không phát hiện lỗi mất dữ liệu, hỏng mã hóa, rò rỉ dữ liệu Undo hay ghi nhầm sang Vault generation mới. |
| **HIGH** | **0** | Không phát hiện lỗi ghi đè dữ liệu mới hơn trong thao tác một tab hay gãy backward compatibility. |
| **MEDIUM** | **0** | Không phát hiện lỗi UI giả mạo trạng thái đã lưu khi thất bại hoặc vỡ regression PWA/Finance. |
| **LOW** | **4** | (L1) Kẹt cờ `disabled` nếu generation đổi ngay lúc đang `await` mà không unmount; (L2) Khe hở TOCTOU ~2–5ms ở kịch bản 2 tab ghi cùng lúc; (L3) Lệch < 60s lúc `00:00` giữa `now` hiển thị và `actionDateKey`; (L4) `HabitSection.tsx` trong Settings chưa chuyển từ `updateHabit` sang `toggleHabitDate`. |

---

## 2. Group A — Undo Correctness (Kiểm tra 10 tiêu chí & Race Condition)

### 2.1. Kiểm tra 10 tình huống độc lập

| STT | Kịch bản kiểm tra | Kết quả | Phân tích bằng chứng mã nguồn & test |
|---|---|---|---|
| 1 | **Tick Task rồi Undo** | **PASS** | `DashboardSection.tsx:460` gọi `updateTask(..., completed: !task.completed, expectedUpdatedAt: task.updatedAt)` lưu ngay vào DB; `executeHomeUndo()` (`homeUndoService.ts:115-147`) đọc lại qua `getDecryptedRecordById`, kiểm tra `updatedAt` + `completed`, gọi `updateTask` đảo lại `previousCompleted`, giữ nguyên `title`/`notes`/`dueDate`/`createdAt` và cùng `id` (không tạo bản ghi trùng). Đã kiểm chứng cả trong `phase6.5-home-undo.test.ts` lẫn Chrome CDP. |
| 2 | **Tick Habit rồi Undo, bảo toàn `completedDates` khác** | **PASS** | `toggleHabitDate()` (`habitService.ts:81-148`) luôn đọc bản ghi mới nhất từ DB và chỉ thêm/lọc đúng `dateKey` được truyền, sau đó `[...new Set(...)].sort()`. Lịch sử ngày cũ (và cả khi test tick rồi untick ở ngày khác nhau trong `phase6.5-home-undo.test.ts`) được giữ nguyên 100%. |
| 3 | **Undo sau khi record bị chỉnh sửa ở nơi khác** | **PASS** | Mọi đường ghi (`updateTask`, `updateHabit`, `toggleHabitDate`) đều nâng `updatedAt` qua `nextMonotonicIsoTimestamp()`. `executeHomeUndo()` kiểm tra `record.data.updatedAt !== undo.expectedUpdatedAt` (`homeUndoService.ts:127, 160`) → ném `HomeUndoRejectedError`, đóng banner và reload danh sách mới nhất, không ghi đè dữ liệu mới. |
| 4 | **Undo sau khi record bị xóa** | **PASS** | `executeHomeUndo()` kiểm tra `!record || record.metadata.module !== ...` (`homeUndoService.ts:120, 153`) trước khi gọi `updateTask`/`toggleHabitDate` → ném `HomeUndoRejectedError` ("không còn tồn tại"), không bao giờ gọi `createEncryptedRecord` để tạo lại bản ghi đã xóa. |
| 5 | **Undo khi `activeGeneration` thay đổi** | **PASS** | Kiểm tra 3 lớp: (a) `DashboardSection.tsx:126-132` ẩn ngay `undoBanner` khi `undoState.generation !== vaultMeta?.activeGeneration`, (b) `sessionEpochRef` + `vaultContextRef` chặn callback cũ (`L402, L490, L567`), (c) `executeHomeUndo()` kiểm tra cả tham số `currentGeneration` lẫn `repository.getVaultMetadata()` mới đọc từ store (`homeUndoService.ts:100-113`). |
| 6 | **Undo khi Vault khóa hoặc component unmount** | **PASS** | Khi khóa Vault, `LockGuard.tsx:252` unmount `UnlockedAppShell` và `DashboardSection`; `useEffect` cleanup (`DashboardSection.tsx:107-110`) đặt `mountedRef.current = false` và `clearTimeout(undoTimerRef)`. Khi Vault đổi `vaultKey` tại chỗ, `useEffect` (`L114-124`) tăng `sessionEpochRef` và `undoBanner` về `null`. Nếu `executeHomeUndo` vẫn bị gọi với `vaultKey: null`, `assertValidUnlockedVaultKey` chặn và ném `HomeUndoRejectedError`. |
| 7 | **Hai thao tác liên tiếp khi banner còn hiệu lực** | **PASS** | State chỉ lưu 1 `undoState` duy nhất (`DashboardSection.tsx:78-82`); `scheduleUndoBanner()` (`L141-148`) gọi `clearUndoTimer()`, tăng `undoSeqRef` và thay thế payload mới nhất. Chrome CDP đo `sequentialBannerCount: 1`. |
| 8 | **Callback/timer cũ chạy sau khi payload Undo bị hủy** | **PASS** | Timer timeout đối chiếu 4 điều kiện: `mountedRef.current`, `undoSeqRef.current === nextSeq`, `sessionEpochRef.current === capturedEpoch`, và `vaultContextRef.current.{vaultKey, activeGeneration}` khớp bản ghi lúc lập lịch (`DashboardSection.tsx:151-159`). |
| 9 | **`updatedAt` có đủ phát hiện mọi mutation cạnh tranh không?** | **PASS (1 tab) / LOW TOCTOU (đa tab)** | Kết quả `Select-String` xác nhận chỉ có duy nhất `taskService.ts` (`L85, L130`) và `habitService.ts` (`L42, L73, L136`) ghi vào module `'tasks'` và `'habits'`. Mọi hàm cập nhật đều dùng `nextMonotonicIsoTimestamp(record.data.updatedAt)`, nên mọi sửa đổi nối tiếp (kể cả trong Settings, qua Restore generation, hay qua `updateHabit`) đều đổi `updatedAt` hoặc `activeGeneration`. Ngoại lệ duy nhất là cửa sổ TOCTOU 2–5ms nếu 2 tab ghi cùng lúc (chi tiết ở mục L2). |
| 10 | **Có trường hợp timestamp trùng nhau hoặc không cập nhật timestamp không?** | **AN TOÀN (đơn tab)** | `nextMonotonicIsoTimestamp()` tính `Math.max(Date.now(), Date.parse(previousIso) + 1)` (`mutationGuard.ts:21-31`), chống trùng cả khi hai thao tác diễn ra trong cùng 1 mili-giây lẫn khi đồng hồ hệ thống lùi giờ (NTP). Chỉ trùng nếu 2 tiến trình song song đọc cùng `previousIso` trước khi bên nào ghi xong (L2). |

### 2.2. Đánh giá riêng nguy cơ Race Condition (Đọc → Kiểm tra → Ghi ngược)

Trong `executeHomeUndo()`, `updateTask()`, và `toggleHabitDate()`:
- **Trong cùng một cửa sổ ứng dụng (single tab):** Các thao tác ghi Task, ghi Habit và Undo bị khóa tuần tự bởi `isUpdatingTask`, `isUpdatingHabit`, `isUndoing` (`DashboardSection.tsx:353, 448, 533-542`), và trong `handleUndo()` timer bị hủy ngay đầu hàm (`L549`). Không có race condition giữa hai thao tác người dùng trong cùng tab.
- **Giữa 2 tab trình duyệt khác nhau (nếu mở song song cùng origin):** Vì IndexedDB không giữ được transaction qua các `await` của WebCrypto (`decryptRecord`/`encryptRecord`), luồng hiện tại tách thành:
  1. `getDecryptedRecordById` (TX 1 readonly — giải mã & kiểm tra `updatedAt`)
  2. `getEnvelopeById` (TX 2 readonly) + `encryptRecord` (RAM)
  3. `updateEnvelope` (TX 3 readwrite — kiểm tra `generation`, tồn tại ID, `module`, rồi `recordsStore.put(envelope)` tại `encryptedRepository.ts:967-1007`).
  Do TX 3 chưa kiểm tra `existingReq.result.updatedAt` của envelope, tồn tại khe hở ~2–5ms giữa bước (1) và (3) nếu hai tab sửa đúng cùng 1 bản ghi trong khoảnh khắc đó (**LOW #2**).

---

## 3. Group B — Task/Habit Data Integrity

- **Backward compatibility & Validators:** Các file `validators.ts` (`validateTaskItem`, `validateHabitItem`) và `models.ts` không hề thay đổi; dữ liệu cũ không có trường mới nào, hoàn toàn tương thích Backup/Restore `.mylife.json` cũ.
- **Lịch sử Habit & trường không liên quan:** `updateTask` khi không truyền `input` lấy lại nguyên vẹn `title`, `notes`, `dueDate` từ `record.data` mới đọc (`taskService.ts:115-119`), giữ nguyên `createdAt`. `toggleHabitDate` giữ nguyên toàn bộ `record.data` (`title`, `activeDays`, `createdAt`) và mọi ngày khác trong `completedDates`.
- **Mutation failure vs Refresh failure:**
  - Khi mutation lỗi (`updateTask` / `toggleHabitDate` reject): danh sách `dueTasks`/`todayHabits` không bị sửa giả, Undo banner không hiện, hiển thị `.vault-error-banner` đúng nguyên nhân (hoặc tải lại nếu `MutationConflictError`).
  - Khi mutation thành công nhưng `refreshVaultState()` lỗi: `dueTasks`/`todayHabits` được cập nhật ngay từ bản ghi đã commit (`applySavedTaskToDueList`, `applySavedHabitToTodayList`), Undo banner vẫn hoạt động đúng, không báo giả rằng lưu thất bại, và `.home-sync-banner` hiện nút `"Tải lại trạng thái"` (`handleRetrySync()`).

---

## 4. Group C — Vault Lifecycle & Storage Isolation

- **Rà soát rò rỉ lưu trữ ngoài Vault:** Quét toàn bộ `src/**/*.ts(x)` với từ khóa `localStorage|sessionStorage` chỉ ghi nhận duy nhất [appearancePreferences.ts:39,48](file:///D:/MyLife/src/services/appearancePreferences.ts#L39-L48) lưu `{ version, theme, accent }` và comment quy tắc tại `VaultContext.tsx:6`. Payload Undo (`HomeUndoPayload` gồm `title`, `id`, trạng thái) hoàn toàn chỉ nằm trong `useState` RAM của `DashboardSection` và bị hủy khi unmount hoặc đổi `vaultKey`/`activeGeneration`.
- **Chuyển Home / Settings & Lock / Unlock:** Rời `Home` sang `Settings` unmount `DashboardSection` (hủy timer, xóa RAM Undo); khóa Vault tại `LockGuard.tsx:252` unmount toàn bộ `UnlockedAppShell`. Không có callback hay timer trễ nào có thể chạm tới Vault sau khi khóa hoặc đổi generation.

---

## 5. Group D — Kết quả kiểm tra hồi quy (chạy thực tế ở lượt audit này)

| Kiểm tra | Lệnh / Phạm vi | Kết quả | Chi tiết thực tế |
|---|---|---|---|
| Automated Vitest suite | `npm.cmd test` (`vitest run`) | **PASS** | **4/4 files, 27/27 tests passed**: `phase4-independent.test.ts` (13, gồm 3 test Finance projection/mutation), `phase6.5-home-undo.test.ts` (9), `phase5-2-sw-safety.test.ts` (2 SW V1/V2), `phase5-3-pwa-readiness.test.ts` (3 PWA) |
| TypeScript & Production build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** | `dist/index.html` 1.04 kB, `dist/sw.js` 3.33 kB, `dist/assets/index-BQHuZIUZ.css` 48.30 kB, `dist/assets/index-BCZshP82.js` 443.73 kB (built in 372ms) |
| ESLint các file liên quan | `npx.cmd eslint DashboardSection.tsx taskService.ts habitService.ts mutationGuard.ts homeUndoService.ts TaskSection.tsx HabitSection.tsx encryptedRepository.ts phase6.5-home-undo.test.ts` | **PASS** | **0 errors, 0 warnings** |
| Production bundle isolation | Quét `dist/assets/*.js` | **PASS** | `BUNDLE_ISOLATION_OK` (không chứa `testFixtures`, `Phase4TestVaultProvider`, `InMemoryVaultRepository`, `phase4-test`) |
| Finance self-test (21/21 IndexedDB browser suite) | `runFinanceSelfTest` trên `phase4-test` | **PASS (ở Phase 6.5) / NOT RE-RUN ở Phase 6.6** | Chưa chạy lại trình duyệt Chrome ở lượt audit 6.6 do không có thay đổi mã nguồn sau lần đạt `21/21 ĐẠT` ở Phase 6.5; 3 test Finance trên `InMemoryVaultRepository` trong Vitest vừa chạy lại PASS. |

---

## 6. Group E — Chi tiết các phát hiện (đều ở mức LOW)

### [LOW #1] Cờ busy có thể bị giữ `true` nếu `vaultKey`/`activeGeneration` đổi giữa lúc `await` mà không unmount `DashboardSection`
- **File & vị trí:** [DashboardSection.tsx:346-348](file:///D:/MyLife/src/features/DashboardSection.tsx#L346-L348), [L441-443](file:///D:/MyLife/src/features/DashboardSection.tsx#L441-L443), [L527-529](file:///D:/MyLife/src/features/DashboardSection.tsx#L527-L529), [L625-627](file:///D:/MyLife/src/features/DashboardSection.tsx#L625-L627).
- **Kịch bản tái hiện:** `toggleTaskCompleted` hoặc `handleUndo` đang chờ Promise repository; nếu provider đổi `vaultKey` hoặc `activeGeneration` tại chỗ (không unmount `DashboardSection`), `sessionEpochRef.current` tăng lên. Khi `finally` chạy, điều kiện `capturedEpoch === sessionEpochRef.current` là `false`, nên `setIsUpdatingTask(false)`/`setIsUndoing(false)` bị bỏ qua, khiến checkbox vẫn `disabled` ở thế hệ mới cho tới khi chuyển tab/remount.
- **Tác động dữ liệu:** Không mất/hỏng dữ liệu; chỉ khóa thao tác tạm thời trên UI trong trường hợp hiếm.
- **Khả năng xảy ra:** Rất thấp trong production (mọi luồng đổi passphrase/restore đều ở `Settings` khi `DashboardSection` đã unmount; khóa Vault cũng unmount toàn bộ shell).
- **Hướng xử lý đề xuất:** Reset `setIsUpdatingTask(false)`, `setIsUpdatingHabit(false)`, `setIsUndoing(false)`, `setIsRetryingSync(false)` trong `useEffect([vaultKey, vaultMeta?.activeGeneration])` (hoặc luôn giải phóng cờ busy theo `mountedRef.current` + ref theo dõi lượt chạy cuối).

### [LOW #2] Khe hở TOCTOU ~2–5ms giữa đọc kiểm tra `updatedAt` và `EncryptedRepository.updateEnvelope` nếu 2 tab ghi cùng lúc
- **File & vị trí:** [taskService.ts:99-131](file:///D:/MyLife/src/features/taskService.ts#L99-L131), [habitService.ts:97-140](file:///D:/MyLife/src/features/habitService.ts#L97-L140), [encryptedRepository.ts:967-1007, 1394-1424](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L1394-L1424).
- **Kịch bản tái hiện:** Hai tab trình duyệt cùng mở một Vault và cùng thao tác lên đúng một bản ghi Task/Habit trong khoảng 2–5ms giữa `getDecryptedRecordById` và `updateEnvelope`.
- **Tác động dữ liệu:** Tab hoàn tất sau có thể ghi đè sửa đổi của tab kia vì `updateEnvelope` chưa kiểm tra `existingEnvelope.updatedAt`.
- **Khả năng xảy ra:** Cực thấp (MyLife là app cá nhân một người dùng trên PWA iPhone).
- **Hướng xử lý đề xuất:** Giữ nguyên kiến trúc hiện tại ở Phase 6; nếu sau này cần chống xung đột đa tab tuyệt đối, bổ sung tham số tùy chọn `expectedEnvelopeUpdatedAt` kiểm tra đồng bộ ngay trong `existingReq.onsuccess` của `updateEnvelope` (không đổi IndexedDB schema).

### [LOW #3] Lệch < 60 giây lúc `00:00` giữa ngày hiển thị trên UI (`now`) và `actionDateKey` lúc bấm Habit
- **File & vị trí:** [DashboardSection.tsx:167-194](file:///D:/MyLife/src/features/DashboardSection.tsx#L167-L194), [L357](file:///D:/MyLife/src/features/DashboardSection.tsx#L357), [L411](file:///D:/MyLife/src/features/DashboardSection.tsx#L411), [L661](file:///D:/MyLife/src/features/DashboardSection.tsx#L661).
- **Kịch bản tái hiện:** Đang mở sẵn màn hình Home ngay lúc qua `00:00` (không chuyển focus/tab) và tick Habit trong vòng tối đa 60 giây trước khi `setInterval(60_000)` cập nhật `now`. `toggleHabitToday` ghi đúng ngày mới `localDateKey(new Date())`, nhưng danh sách trên UI vẫn render theo `todayKey` của `now` cũ thêm vài chục giây.
- **Tác động dữ liệu:** Không mất hoặc sai lệch dữ liệu (DB ghi đúng ngày thực tế).
- **Khả năng xảy ra:** Cực thấp.
- **Hướng xử lý đề xuất:** Gọi đồng bộ `setNow(new Date())` sau khi thao tác thành công hoặc hẹn timer chính xác tới `00:00:01` kế tiếp.

### [LOW #4] `HabitSection.tsx` trong Settings vẫn gọi `updateHabit(..., completedDates)` từ state UI
- **File & vị trí:** [HabitSection.tsx:82-93](file:///D:/MyLife/src/features/HabitSection.tsx#L82-L93).
- **Kịch bản tái hiện:** Tương tự R3 trước đây, nếu bật 2 tab và sửa lịch sử ở nơi khác trước khi tab kia tick hôm nay trong `Cài đặt → Thói quen`, `HabitSection` truyền nguyên mảng `completedDates` từ state UI thay vì dùng `toggleHabitDate()`.
- **Tác động dữ liệu:** Trong 1 tab bình thường không bị mất lịch sử; chỉ có rủi ro nếu sửa chéo giữa 2 tab cùng lúc.
- **Khả năng xảy ra:** Thấp.
- **Hướng xử lý đề xuất:** Chuyển `HabitSection.markToday` sang gọi `toggleHabitDate()` cùng `expectedUpdatedAt` để đồng nhất 100% với Home.

---

## 7. Giới hạn kiểm thử & Xác nhận tuân thủ

- **Giới hạn kiểm thử:** Bộ test tự động Vitest chạy trên `InMemoryVaultRepository` + WebCrypto chuẩn Node (`webcrypto`); kiểm thử trình duyệt thật trên iPhone Safari và giả lập trực tiếp `refreshVaultState()` reject trên DOM sống chưa chạy lại ở lượt audit 6.6 này (chỉ kiểm tra bằng review code + 27 Vitest tests + kết quả Chrome CDP Phase 6.5 trước đó khi mã nguồn không đổi).
- **Xác nhận cuối:**
  - **Chưa sửa bất kỳ dòng code ứng dụng hay test nào.**
  - **Không thay đổi schema, repository, Vault, Finance, OAuth, Backup/Restore, Appearance sync hay PWA.**
  - **Không đụng Vault thật, không xóa/reset dữ liệu, không deploy production.**
  - Dừng tại đây để ChatGPT và người dùng đánh giá.

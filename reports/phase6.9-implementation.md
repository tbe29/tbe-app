# PHASE 6.9 — ATOMIC DATA SAFETY HARDENING REPORT

**Workspace:** `D:\MyLife`  
**Ngày hoàn thành:** 2026-12-11  
**Trạng thái:** Hoàn tất triển khai LOCAL và kiểm chứng đầy đủ — **KHÔNG deploy production**, **KHÔNG thay đổi Vault/Encryption/AAD/IV/IndexedDB schema/Backup/Finance/OAuth/PWA/Navigation**, **KHÔNG chạm Vault thật**.

---

## 1. Tóm tắt thay đổi

Phase 6.9 đã triển khai cơ chế **Per-Record Envelope Compare-And-Swap (CAS)** theo đúng thiết kế đã duyệt từ Phase 6.8 ở cả hai tầng:
- **Tầng Repository (`EncryptedRepository` + `InMemoryVaultRepository`):** Kiểm tra phiên bản `expectedEnvelopeUpdatedAt` **đồng bộ ngay bên trong IndexedDB `readwrite` transaction** trước mọi `put`/`delete`, kết hợp `nextMonotonicIsoTimestamp()` cho `RecordMetadata.updatedAt` để loại bỏ hoàn toàn cửa sổ TOCTOU 2–5ms (kể cả khi hai thao tác xảy ra trong cùng 1 mili-giây).
- **Tầng Service & UI (Task, Habit, Home Undo, Settings):** Toàn bộ đường ghi/xóa của Task và Habit trên Home (`DashboardSection`), Settings (`TaskSection`, `HabitSection`) và Undo (`homeUndoService`) đều mang theo `expectedEnvelopeUpdatedAt`, phân biệt rõ `MutationConflictError` / `HomeUndoRejectedError` với lỗi lưu trữ/mã hóa, tự tải lại dữ liệu mới từ repository khi gặp conflict và không bao giờ retry mù quáng bằng snapshot cũ.

---

## 2. Danh sách file đã sửa và tạo mới

### Mã nguồn đã sửa / tạo mới (11 file)
1. [mutationErrors.ts](file:///D:/MyLife/src/services/storage/mutationErrors.ts) *(tạo mới)* — `MutationConflictError` và `nextMonotonicIsoTimestamp()` ở tầng storage dùng chung.
2. [vaultRepository.ts](file:///D:/MyLife/src/services/storage/vaultRepository.ts) *(sửa)* — Cập nhật interface `deleteRecord(id, options?: DeleteRecordOptions)` và `UpdateEncryptedRecordParams<T>`.
3. [encryptedRepository.ts](file:///D:/MyLife/src/services/storage/encryptedRepository.ts) *(sửa)* — Thêm `expectedEnvelopeUpdatedAt?: string` vào `UpdateEncryptedRecordParams<T>`, `UpdateEnvelopeOptions` vào `updateEnvelope()`, `DeleteRecordOptions` vào `deleteRecord()`, dùng `nextMonotonicIsoTimestamp(existingEnvelope.updatedAt)` trong `updateEncryptedRecord()`, và thực thi CAS đồng bộ trong callback `existingReq.onsuccess` trước `put()`/`delete()`.
4. [inMemoryRepository.ts](file:///D:/MyLife/src/testFixtures/inMemoryRepository.ts) *(sửa)* — Áp dụng parity Update CAS (re-check sau `await encryptRecord`), Delete CAS (`expectedEnvelopeUpdatedAt` & `expectedModule`) và `nextMonotonicIsoTimestamp()` tương đương 100% với `EncryptedRepository`.
5. [mutationGuard.ts](file:///D:/MyLife/src/features/mutationGuard.ts) *(sửa)* — Re-export `MutationConflictError` và `nextMonotonicIsoTimestamp` từ tầng storage cùng `HomeUndoRejectedError`.
6. [taskService.ts](file:///D:/MyLife/src/features/taskService.ts) *(sửa)* — Thêm `listTasksWithEnvelopeMeta()`, trả `envelopeUpdatedAt` ở `createTask`/`updateTask`, kiểm tra & truyền `expectedEnvelopeUpdatedAt` xuống `updateEncryptedRecord` và `deleteRecord(..., { expectedModule: 'tasks', expectedEnvelopeUpdatedAt })`.
7. [habitService.ts](file:///D:/MyLife/src/features/habitService.ts) *(sửa)* — Thêm `listHabitsWithEnvelopeMeta()`, trả `envelopeUpdatedAt` ở `createHabit`/`updateHabit`/`toggleHabitDate`, truyền `expectedEnvelopeUpdatedAt` xuống `updateEncryptedRecord` và `deleteRecord(..., { expectedModule: 'habits', expectedEnvelopeUpdatedAt })`.
8. [homeUndoService.ts](file:///D:/MyLife/src/features/homeUndoService.ts) *(sửa)* — Gắn `expectedEnvelopeUpdatedAt` vào `HomeUndoPayload` & `HomeUndoResult`, kiểm tra cả `record.data.updatedAt` lẫn `record.metadata.updatedAt`, chuyển `MutationConflictError` thành `HomeUndoRejectedError`.
9. [TaskSection.tsx](file:///D:/MyLife/src/features/TaskSection.tsx) *(sửa)* — Lưu `envelopeVersions`, truyền `expectedUpdatedAt` + `expectedEnvelopeUpdatedAt` khi sửa/toggle/xóa Task; xử lý `MutationConflictError` và tách `refreshVaultState()` khỏi lỗi ghi DB.
10. [HabitSection.tsx](file:///D:/MyLife/src/features/HabitSection.tsx) *(sửa)* — Lưu `envelopeVersions`, truyền `expectedEnvelopeUpdatedAt` cho `toggleHabitDate()` (`markToday`) và `deleteHabit()` (`remove`), sửa thông tin dùng `habitId` (bảo toàn `completedDates` mới nhất); xử lý `MutationConflictError` và tách `refreshVaultState()`.
11. [DashboardSection.tsx](file:///D:/MyLife/src/features/DashboardSection.tsx) *(sửa)* — Lưu `taskEnvelopeVersions`/`habitEnvelopeVersions`, truyền `expectedEnvelopeUpdatedAt` khi tick Task/Habit và lưu vào `HomeUndoPayload`.

### Test & Báo cáo tạo mới
1. [phase6.9-atomic-cas.test.ts](file:///D:/MyLife/tests/phase6.9-atomic-cas.test.ts) *(tạo mới — 5 bộ test chạy trên cả `InMemoryVaultRepository` lẫn `EncryptedRepository` + `fake-indexeddb`)*
2. [phase6.9-implementation.md](file:///D:/MyLife/reports/phase6.9-implementation.md) *(báo cáo này)*

---

## 3. Thiết kế CAS thực tế & 4. Cách xử lý IndexedDB transaction

1. **Chuẩn bị mật mã ngoài transaction:** Trước khi mở TX ghi, `updateEncryptedRecord` đọc envelope hiện có, kiểm tra sớm `existingEnvelope.updatedAt !== expectedEnvelopeUpdatedAt`, tính `recordMetadata.updatedAt = nextMonotonicIsoTimestamp(existingEnvelope.updatedAt)` (đảm bảo luôn tiến ít nhất `+1ms`), và hoàn tất `await encryptRecord(key, recordMetadata, params.data)` với IV 12B mới + AAD gốc (`buildCanonicalRecordAadBytes`). **Tuyệt đối không `await` Promise WebCrypto bên trong transaction IndexedDB.**
2. **Update CAS đồng bộ trong `readwrite` transaction (`updateEnvelope`):** Mở TX trên `[STORE_META, STORE_RECORDS]`, đọc `VaultMetadata` (`activeGeneration`), đọc `recordsStore.get([activeGeneration, envelope.id])`. Ngay trong callback đồng bộ `existingReq.onsuccess` (trước `recordsStore.put(envelope)`), kiểm tra `options?.expectedUpdatedAt !== undefined && existingReq.result.updatedAt !== options.expectedUpdatedAt` → nếu lệch, gọi `abortWithReason(new MutationConflictError(...))`, rollback nguyên vẹn không tăng `currentRevision`.
3. **Delete CAS đồng bộ trong `readwrite` transaction (`deleteRecord`):** Không kiểm tra trước trong RAM. Mở TX `[STORE_META, STORE_RECORDS]` → đọc `recordsStore.get([activeGeneration, id])` → trong `existingReq.onsuccess` kiểm tra tồn tại, validate envelope, kiểm tra `expectedModule`, kiểm tra `existingReq.result.updatedAt !== expectedEnvelopeUpdatedAt` → chỉ gọi `recordsStore.delete(key)` khi toàn bộ khớp; nếu sai lệch thì abort với `MutationConflictError` và giữ nguyên bản ghi.
4. **Xử lý abort/error:** `abortWithReason` dùng `if (!failureReason) failureReason = err` để `tx.onerror` không ghi đè lỗi `MutationConflictError` bằng `AbortError` chung.

---

## 5. Những đường ghi Task/Habit đã được bảo vệ

- **Tasks:** `updateTask()` (Home tick, Settings edit, Settings toggle, Home Undo) và `deleteTask()` (Settings delete) đều truyền `expectedEnvelopeUpdatedAt` xuống repository CAS. (`createTask()` dùng ID UUIDv4 mới và `insertEnvelope` chặn trùng ID nguyên tử trong TX.)
- **Habits:** `toggleHabitDate()` (Home tick/untick, Settings `markToday`, Home Undo), `updateHabit()` (metadata edit giữ nguyên `completedDates` mới nhất từ DB và khóa cửa sổ TOCTOU bằng `record.metadata.updatedAt`), và `deleteHabit()` (Settings delete) đều thực thi CAS ở tầng repository.
- **Home Undo:** `executeHomeUndo()` giữ giới hạn 7 giây, chỉ lưu payload trong RAM, kiểm tra `vaultKey`, `activeGeneration`, `record.data.updatedAt`, `record.metadata.updatedAt`, không tạo lại bản ghi đã xóa, và bắt `MutationConflictError` ở bước ghi ngược thành `HomeUndoRejectedError`.

---

## 6. Kết quả Concurrency Tests & 7. Kết quả Undo Tests

Toàn bộ được kiểm chứng tự động trong [phase6.9-atomic-cas.test.ts](file:///D:/MyLife/tests/phase6.9-atomic-cas.test.ts) chạy song song trên **cả `InMemoryVaultRepository` và `EncryptedRepository` (`fake-indexeddb`)** lẫn **2 tab Chromium độc lập (`cdpA` + `cdpB`) dùng chung một IndexedDB**:

1. **Repository CAS (`Update`/`Delete` match & mismatch, abort, parity):** **PASS** trên cả `InMemoryVaultRepository` và `EncryptedRepository(IDB)`.
2. **`Promise.all` concurrent writers cùng version ban đầu (Task update vs update, Task delete vs update, Habit same-day toggle, Habit different-day toggle, Habit metadata edit vs toggle, Habit delete vs toggle):** **PASS** — Đúng **1** thao tác thắng, thao tác còn lại nhận `MutationConflictError`, không lost update và không mất `completedDates`.
3. **Update/Undo sau khi xóa:** **PASS** — Không tạo lại bản ghi đã xóa.
4. **Delete sau khi update ở nơi khác (stale `expectedEnvelopeUpdatedAt`):** **PASS** — Bị từ chối bằng `MutationConflictError`, giữ nguyên dữ liệu vừa cập nhật.
5. **Undo sau khi tab khác sửa/xóa/chuyển generation:** **PASS** — Từ chối bằng `HomeUndoRejectedError`, giữ nguyên dữ liệu mới / generation 2.
6. **Two-Tab Live Browser Simulation (Chromium `cdpA` + `cdpB` dùng chung IndexedDB):** **PASS** — Sau khi Tab A cập nhật Task và tick Habit `'2026-12-11'`, Tab B giữ snapshot cũ gọi `updateTask`, `deleteTask`, `toggleHabitDate`, `deleteHabit` đều nhận `MutationConflictError` (`CONFLICT`); sau khi reload lại bản ghi mới nhất và tick `'2026-12-10'`, IndexedDB giữ nguyên `"Tab A updated Task"` và `["2026-12-09", "2026-12-10", "2026-12-11"]`.

---

## 8. Kết quả Regression Tests & 9. Build, ESLint, Bundle Isolation, CDP

| Hạng mục | Kết quả | Chi tiết thực tế |
|---|---|---|
| **`npm.cmd test` (`vitest run`)** | **PASS** | **6/6 files, 36/36 tests passed**: `phase4-independent.test.ts` (13), `phase6.5-home-undo.test.ts` (9), `phase6.7-consistency-hardening.test.ts` (4), `phase6.9-atomic-cas.test.ts` (5 chạy trên cả 2 backend), `phase5-2-sw-safety.test.ts` (2 SW), `phase5-3-pwa-readiness.test.ts` (3 PWA) |
| **`npm.cmd run build` (`tsc -b && vite build`)** | **PASS** | `348ms`, `dist/index.html` 1.04 kB, `dist/sw.js` 3.33 kB, `dist/assets/index-BQHuZIUZ.css` 48.30 kB, `dist/assets/index-sE9Rnikn.js` 449.71 kB |
| **ESLint 12 file sửa & test mới** | **PASS** | **0 errors, 0 warnings** |
| **Production bundle isolation** | **PASS** | `BUNDLE_ISOLATION_OK` (`testFixtures`/`Phase4TestVaultProvider`/`InMemoryVaultRepository`/`phase4-test` không lọt vào `dist/assets/*.js`) |
| **Chromium CDP Responsive (`375×812`, `390×844`, `430×932`)** | **PASS** | `scrollW === innerW` trên cả 3 kích thước, `smallButtons: []` (tất cả nút `>= 44px`), Home/Settings Task & Habit parity hoạt động bình thường, `consoleErrors: []` |
| **DEV Self-Tests (`M0.2–M0.6` + Finance `21/21` trên Chromium cô lập)** | **PASS** | `M0.2 Crypto: 6/6 ĐẠT`, `M0.3 Storage: 7/7 ĐẠT`, `M0.4 Lock: 6/6 ĐẠT`, `M0.5 Backup: 10/10 ĐẠT`, `M0.6 Journal: 5/5 ĐẠT`, `Phase 3 Finance: 21/21 ĐẠT` |

---

## 10. Các test chưa chạy & Lý do / 11. Rủi ro còn tồn tại

- **Thiết bị iPhone Safari vật lý thật (`NOT RUN`):** Kiểm thử trình duyệt thực hiện trên Google Chrome headless CDP (`375×812`, `390×844`, `430×932`) ở chế độ cô lập, chưa test trực tiếp trên phần cứng iPhone Safari thật.
- **Các module không thuộc phạm vi Phase 6.9 (`Goals`, `Journal`, `Study Notes`, `Profile`, giao dịch tháng cũ Finance):** Theo giới hạn an toàn, giữ nguyên cách gọi `updateEncryptedRecord`/`deleteRecord` cũ (không truyền `expectedEnvelopeUpdatedAt` nên không bị ảnh hưởng ngược; riêng Finance v2 đã có `commitFinanceMutation` nguyên tử sẵn).
- **UI conflict khi đang mở form sửa Task trong `TaskSection`:** Khi `handleSubmit` gặp `MutationConflictError`, form được giữ lại để người dùng không mất chữ vừa gõ đồng thời danh sách nền được reload lại; người dùng cần hủy/mở lại mục mới nhất nếu muốn áp dụng trên phiên bản mới.

---

## 12. Xác nhận an toàn cuối

- **KHÔNG đụng tới Vault thật, IndexedDB hay `localStorage` người dùng.**
- **KHÔNG thay đổi** PBKDF2, AES-GCM, AAD, IV, IndexedDB schema, Backup/Restore format, Finance business logic, Google Calendar OAuth, Appearance persistence, PWA/Service Worker hay Navigation 2 tab.
- **KHÔNG deploy production**, không còn dev server hay background task chạy nền, và dừng tại đây chờ ChatGPT đánh giá (không bắt đầu Phase 7).

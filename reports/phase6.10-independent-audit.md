# PHASE 6.10 — INDEPENDENT CAS & DATA INTEGRITY AUDIT

**Project:** `D:\MyLife`  
**Ngày kiểm toán:** 2026-12-11  
**Phạm vi:** Kiểm toán độc lập toàn bộ thay đổi Phase 6.9 (AUDIT ONLY — **không sửa source code**, **không thay đổi Vault/Encryption/Backup/schema**, **không chạm Vault thật**, **không deploy production**).

---

## 1. Kết luận tổng quát & Phân loại phát hiện

| Mức độ | Số lượng | Tóm tắt |
|---|---|---|
| **CRITICAL** | **0** | Không có lỗi hỏng mã hóa, rò rỉ dữ liệu ngoài Vault, chờ WebCrypto Promise trong IndexedDB transaction, hoặc lost update ở cùng generation. |
| **HIGH** | **1** | **(H1)** `deleteTask` / `deleteHabit` bỏ bước giải mã trước khi xóa và `DeleteRecordOptions` chưa kiểm tra `expectedGeneration` → Tab cũ giữ `vaultKey` của `generation = 1` vẫn xóa được bản ghi của `generation = 2` ngay sau khi Tab khác đổi mật khẩu Vault (`changeVaultPassphrase`). |
| **MEDIUM** | **0** | Không phát hiện lỗi mất `completedDates` hoặc lỗi giao dịch TX abort/error trên các kịch bản cạnh tranh cùng generation. |
| **LOW** | **3** | **(L1)** `TaskSection.handleSubmit` giữ lại `editingTask` & `editingEnvelopeUpdatedAt` cũ trong form sau khi conflict (an toàn dữ liệu nhưng cần bấm Hủy); **(L2)** `HabitSection.submit` cố ý không truyền `expectedUpdatedAt` khi sửa tên/ngày lặp nên tab lưu sau có thể ghi đè `title`/`activeDays` (vẫn bảo toàn `completedDates`); **(L3)** `updateEnvelope` dùng `failureReason = err` thay vì `if (!failureReason) failureReason = err`, và nhánh lỗi `refreshVaultState()` có thể làm một fetch cũ ghi `envelopeVersions` lạc hậu (tối đa gây false-conflict an toàn). |

---

## 2. Kết quả kiểm tra Repository (Mục 1)

Đã kiểm tra trực tiếp [vaultRepository.ts](file:///D:/MyLife/src/services/storage/vaultRepository.ts), [encryptedRepository.ts](file:///D:/MyLife/src/services/storage/encryptedRepository.ts), [inMemoryRepository.ts](file:///D:/MyLife/src/testFixtures/inMemoryRepository.ts), [mutationErrors.ts](file:///D:/MyLife/src/services/storage/mutationErrors.ts) và [cryptoService.ts](file:///D:/MyLife/src/services/encryption/cryptoService.ts):

1. **CAS kiểm tra đúng trong `readwrite` transaction:**
   - `updateEnvelope` ([encryptedRepository.ts:952-1103](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L952-L1103)) kiểm tra `existingReq.result.updatedAt !== options.expectedUpdatedAt` đồng bộ trong `existingReq.onsuccess` trước `recordsStore.put(envelope)` (`L1022-1034`).
   - `deleteRecord` ([encryptedRepository.ts:1280-1423](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L1280-L1423)) kiểm tra tồn tại, module (`expectedModule`) và `existingReq.result.updatedAt !== options.expectedEnvelopeUpdatedAt` đồng bộ trong `existingReq.onsuccess` trước `recordsStore.delete(key)` (`L1312-1355`).
2. **Không có khoảng trống giữa kiểm tra và ghi/xóa & không chờ WebCrypto Promise trong TX:** `encryptRecord` hoàn tất tại `L1488` trước khi mở `updateEnvelope` TX; bên trong TX 100% là IDBRequest callback đồng bộ.
3. **Xử lý `oncomplete` / `onabort` / `onerror`:** Khi mismatch gọi `abortWithReason` → `tx.abort()` → reject đúng `MutationConflictError` và không tăng `currentRevision` hay sửa `recordsStore`.
4. **Timestamp đơn điệu:** `nextMonotonicIsoTimestamp` ([mutationErrors.ts:13-25](file:///D:/MyLife/src/services/storage/mutationErrors.ts#L13-L25)) đảm bảo `updatedAt` tăng ít nhất `+1ms` ở cả `data.updatedAt` lẫn `recordMetadata.updatedAt` (`L1485`), không bị trùng khi 2 thao tác nối tiếp diễn ra trong cùng mili-giây hay khi đồng hồ hệ thống lùi giờ.
5. **Parity giữa `InMemoryVaultRepository` và `EncryptedRepository`:** `InMemoryVaultRepository.updateEncryptedRecord` ([inMemoryRepository.ts:310-379](file:///D:/MyLife/src/testFixtures/inMemoryRepository.ts#L310-L379)) re-check `current.updatedAt` ngay sau `await encryptRecord(...)`, và `deleteRecord` (`L243-274`) kiểm tra đồng bộ tương đương.

---

## 3. Kiểm tra toàn bộ đường ghi trong `src/` (Mục 2)

Kết quả quét đệ quy toàn bộ `src/**/*.ts(x)`:

| Module | Hàm ghi | Cơ chế Repository | Có CAS? | Cần CAS? | Rủi ro còn lại |
|---|---|---|---|---|---|
| **Tasks** (`taskService.ts`) | `createTask` | `createEncryptedRecord` (`insertEnvelope`) | Chống trùng ID trong TX | Đủ cho tạo mới | Không |
| **Tasks** (`taskService.ts`) | `updateTask` | `updateEncryptedRecord` (`updateEnvelope`) | **Có** (`expectedUpdatedAt` + `expectedEnvelopeUpdatedAt`) | Có | Không lost update ở cùng generation |
| **Tasks** (`taskService.ts`) | `deleteTask` | `deleteRecord` | **Có bản ghi, THIẾU `expectedGeneration`** | Có | **HIGH #1:** Tab cũ giữ key gen 1 vẫn xóa được bản ghi gen 2 |
| **Habits** (`habitService.ts`) | `createHabit` | `createEncryptedRecord` (`insertEnvelope`) | Chống trùng ID trong TX | Đủ cho tạo mới | Không |
| **Habits** (`habitService.ts`) | `updateHabit` | `updateEncryptedRecord` (`updateEnvelope`) | **Có trong TX** (`record.metadata.updatedAt`) | Có | **LOW #2:** Sửa metadata từ `HabitSection` giữ `completedDates` mới nhất nhưng có thể đè `title`/`activeDays` nếu 2 tab sửa tên cùng lúc |
| **Habits** (`habitService.ts`) | `toggleHabitDate` | `updateEncryptedRecord` (`updateEnvelope`) | **Có** (`expectedUpdatedAt` + `expectedEnvelopeUpdatedAt`) | Có | Không mất lịch sử `completedDates` |
| **Habits** (`habitService.ts`) | `deleteHabit` | `deleteRecord` | **Có bản ghi, THIẾU `expectedGeneration`** | Có | **HIGH #1:** Tab cũ giữ key gen 1 vẫn xóa được bản ghi gen 2 |
| **Home Undo** (`homeUndoService.ts`) | `executeHomeUndo` | `updateTask` / `toggleHabitDate` | **Có** (`generation` + `updatedAt` + `envelopeUpdatedAt`) | Có | An toàn |
| **Finance v2** (`financeService.ts`) | `commitFinanceMutation` | `commitFinanceMutation` | **Có** (`expectedCurrentGeneration` + `expectedCurrentRevision`) | Có | An toàn |
| **Finance legacy** (`financeService.ts:286,295`) | Sửa/xóa bản ghi tháng cũ | `updateEncryptedRecord` / `deleteRecord` | Không | Ngoài phạm vi Phase 6 | Không đụng (chỉ dữ liệu cũ trước Phase 3) |
| **Goals / Journal / Study Notes / Profile / Appearance** | CRUD / sync tương ứng | `create/updateEncryptedRecord`, `deleteRecord` | Không | Ngoài phạm vi Phase 6.9 | Last-write-wins nếu mở 2 tab cùng sửa cùng mục; không sửa theo giới hạn |
| **Vault / Backup** (`backupService.ts`, `vaultPassphraseService.ts`) | `commitGenerationRestore`, `commitVaultPassphraseChange`, `markBackupExported` | `commitGenerationRestore`, `commitVaultPassphraseChange`, `markBackupExported` | **Có** (`expectedCurrentGeneration`, `expectedCurrentRevision`) | Có | An toàn |

---

## 4. Kiểm tra Task / Habit / Undo & `envelopeVersions` (Mục 3)

- **Tính nhất quán `envelopeVersions` trong UI (`TaskSection`, `HabitSection`, `DashboardSection`):**
  - Mọi `useEffect` đều đọc đồng thời `tasks`/`habits` cùng `envelopeUpdatedAtById` khi `currentRevision` hoặc `activeGeneration` thay đổi.
  - `TaskSection` và `HabitSection` luôn gọi `reloadTasks()` / `reload()` sau khi ghi/xóa (ngay cả khi `refreshVaultState()` thất bại), và `DashboardSection` cập nhật ngay `setTaskEnvelopeVersions`/`setHabitEnvelopeVersions` bằng `envelopeUpdatedAt` vừa lưu.
  - Nếu `envelopeVersions` bị stale do tab khác ghi trước, repo CAS từ chối với `MutationConflictError` và UI tự reload bản ghi mới nhất — **không bao giờ dẫn đến ghi đè dữ liệu mới**.
- **Undo:** Chỉ giữ payload trong RAM của `DashboardSection`, tự hủy sau 7s / unmount / khóa / đổi generation, không tạo lại bản ghi đã xóa.

---

## 5. Kết quả kiểm tra 8 tình huống cạnh tranh trên 2 tab Chromium độc lập & Regression (Mục 4 & 5)

### A. Mô phỏng 2 tab Chromium độc lập (`cdpA` + `cdpB`) dùng chung IndexedDB thật (`mylife_audit_610_*`)

| STT | Kịch bản kiểm tra (Section 4) | Kết quả | Quan sát thực tế |
|---|---|---|---|
| 1 | Hai tab cùng update một Task (`t1`) | **PASS** | `s1_concurrentUpdate: ["CONFLICT", "OK"]` — chỉ 1 tab thắng, tab kia nhận `MutationConflictError` |
| 2 | Update và Delete đồng thời (`t2`) | **PASS** | `s2_updateVsDelete` — Tab B xóa trước (`"OK"`), Tab A cập nhật sau báo lỗi `"Không thể cập nhật: Bản ghi ... không tồn tại."` và không tạo lại bản ghi |
| 3 | Delete sau Update / Update vs Delete ngược lại | **PASS** | Đã kiểm chứng cả trong `phase6.9-atomic-cas.test.ts` lẫn two-tab `CONFLICT` ở Phase 6.9 |
| 4 | Hai Habit toggle khác ngày (`2026-12-10` vs `2026-12-11` trên `h1`) | **PASS** | `s4_habitDiffDayRace: ["CONFLICT", "OK"]` — không bị lost update chéo ngày |
| 5 | Habit metadata edit đồng thời với toggle (`h2`) | **PASS** | `s5_habitMetaVsToggle: ["CONFLICT", "OK"]` — bảo toàn `completedDates` |
| 6 | Undo đồng thời với update ở tab khác (`t3`) | **PASS** | `s6_undoVsEdit: ["REJECTED", "OK"]` — Undo nhận `HomeUndoRejectedError`, giữ bản cập nhật của Tab B |
| 7 | Conflict xảy ra liên tiếp trên snapshot cũ | **PASS** | `s7_consecutiveConflictsBlocked: true` — cả 2 lần thử lại với snapshot cũ đều bị chặn bằng `MutationConflictError` |
| 8 | **Tab cũ thao tác sau khi Vault generation đổi (`1 → 2` qua `changeVaultPassphrase`)** | **PHÁT HIỆN HIGH #1** | `updateTask` bị chặn đúng (`"Giải mã thất bại: Sai khóa bảo mật..."`), **nhưng `deleteTask` (`delErr: ""`) KHÔNG bị chặn và đã xóa bản ghi của `generation = 2` bằng key cũ `generation = 1`!** |

### B. Regression Suite (chạy lại ở Phase 6.10)

| Hạng mục | Kết quả | Chi tiết thực tế |
|---|---|---|
| **`npm.cmd test` (`vitest run`)** | **PASS** | **6/6 files, 36/36 tests passed** (gồm Phase 4, 5.2 SW, 5.3 PWA, 6.5 Undo, 6.7 Consistency, 6.9 CAS) |
| **`npm.cmd run build`** | **PASS** | `tsc -b && vite build` trong `554ms` |
| **ESLint 12 file liên quan** | **PASS** | `0 errors, 0 warnings` |
| **Production bundle isolation** | **PASS** | `BUNDLE_ISOLATION_OK` |
| **Chromium Responsive (`375×812`, `390×844`, `430×932`)** | **PASS** | `scrollW === innerW` (0px overflow), `consoleErrors: []` |
| **6 DEV Self-Tests trên Chromium cô lập** | **PASS** | `M0.2 Crypto: 6/6`, `M0.3 Storage: 7/7`, `M0.4 Lock: 6/6`, `M0.5 Backup: 10/10`, `M0.6 Journal: 5/5`, `Phase 3 Finance: 21/21` — toàn bộ `ĐẠT` |

---

## 6. Chi tiết các phát hiện (Mục 7)

### [HIGH #1] `deleteTask` / `deleteHabit` từ tab cũ giữ `generation = 1` vẫn xóa được bản ghi của `generation = 2` sau khi đổi mật khẩu
- **File & vị trí:** [taskService.ts:177-189](file:///D:/MyLife/src/features/taskService.ts#L177-L189), [habitService.ts:227-239](file:///D:/MyLife/src/features/habitService.ts#L227-L239), [encryptedRepository.ts:70-73, 1280-1355](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L1280-L1355), [inMemoryRepository.ts:243-274](file:///D:/MyLife/src/testFixtures/inMemoryRepository.ts#L243-L274), [vaultPassphraseService.ts:51-54](file:///D:/MyLife/src/services/encryption/vaultPassphraseService.ts#L51-L54).
- **Kịch bản tái hiện:** Tab B giữ khóa `generation = 1` và `envelopeUpdatedAt = E0`. Tab A chạy `changeVaultPassphrase` nâng `activeGeneration` lên `2` (và giữ nguyên `metadata.updatedAt = E0` trên envelope mới theo `vaultPassphraseService.ts:51-54`). Tab B gọi `deleteTask` / `deleteHabit`: `assertValidUnlockedVaultKey(oldKey)` chỉ kiểm tra kiểu `CryptoKey`, rồi `deleteRecord` đọc `meta.activeGeneration` (`2`) và thấy `updatedAt === E0` (hoặc không có `expectedEnvelopeUpdatedAt`) nên **xóa mất bản ghi ở `generation = 2`**.
- **Ảnh hưởng:** Có thể mất 1 Task/Habit ở generation mới nếu thao tác xóa từ một tab cũ chưa reload sau khi đổi mật khẩu hoặc restore.
- **Đề xuất sửa (cho phase vá ngắn trước khi deploy):** Thêm `expectedGeneration?: number` vào `DeleteRecordOptions` (và `UpdateEncryptedRecordParams<T>` để phòng vệ đồng bộ), kiểm tra `meta.activeGeneration !== options.expectedGeneration` ngay trong `readVaultMetadataInTx` của `deleteRecord` (và `updateEnvelope`), truyền `vaultMeta?.activeGeneration` từ `TaskSection` / `HabitSection`.

### [LOW #1] `TaskSection.handleSubmit` giữ `editingTask` & `editingEnvelopeUpdatedAt` cũ sau conflict
- **File & vị trí:** [TaskSection.tsx:111-118](file:///D:/MyLife/src/features/TaskSection.tsx#L111-L118).
- **Ảnh hưởng:** Không gây mất/ghi đè dữ liệu (nhấn lưu lại tiếp tục bị CAS từ chối), chỉ buộc người dùng bấm `Hủy` rồi mở sửa lại mục mới.

### [LOW #2] `HabitSection.submit` sửa metadata giữ nguyên chính sách không khóa chéo sửa tên giữa 2 tab
- **File & vị trí:** [HabitSection.tsx:90-93](file:///D:/MyLife/src/features/HabitSection.tsx#L90-L93), [habitService.ts:99-142](file:///D:/MyLife/src/features/habitService.ts#L99-L142).
- **Ảnh hưởng:** Bảo toàn 100% `completedDates` mới nhất khi sửa tên Habit, nhưng nếu 2 tab mở sẵn form sửa tên cùng 1 thói quen thì tab bấm Lưu sau sẽ thắng phần `title`/`activeDays`.

### [LOW #3] `updateEnvelope.abortWithReason` & cửa sổ hiếm `envelopeVersions` khi `refreshVaultState()` lỗi
- **File & vị trí:** [encryptedRepository.ts:970-977](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L970-L977), [DashboardSection.tsx:314-354](file:///D:/MyLife/src/features/DashboardSection.tsx#L314-L354).
- **Ảnh hưởng:** Nếu một request `list*` cũ phân giải sau một lần ghi mà `refreshVaultState()` vừa lỗi, `envelopeVersions` có thể tạm giữ chuỗi cũ — kết quả tệ nhất chỉ là thao tác kế tiếp nhận conflict an toàn và reload lại.

---

## 7. Trả lời 4 câu hỏi kết luận bắt buộc

1. **Phase 6.9 có thể giữ nguyên hay không?**  
   **Có — toàn bộ kiến trúc Per-Record Envelope CAS của Phase 6.9 đúng và nên giữ nguyên**, không cần hoàn nguyên hay thay đổi thiết kế; chỉ cần bổ sung một bản vá rất nhỏ cho `HIGH #1` (`expectedGeneration` trong `deleteRecord` / `updateEnvelope`).
2. **Có đường ghi nào chưa được bảo vệ không?**  
   - Trong phạm vi Task/Habit: **Còn duy nhất lỗ hổng kiểm tra `expectedGeneration` ở `deleteTask`/`deleteHabit` (`HIGH #1`)** khi tab cũ thao tác sau khi đổi generation.  
   - Ngoài phạm vi Task/Habit (cố ý không đụng trong Phase 6.9): `Goals`, `Journal`, `Study Notes`, `Profile`, `Appearance`, Finance tháng cũ chưa dùng CAS.
3. **Có nguy cơ mất dữ liệu còn tồn tại không?**  
   - Ở chế độ sử dụng bình thường trên 1 PWA / nhiều tab cùng generation: **Không còn nguy cơ lost update hay mất `completedDates`**.  
   - Khi mở 2 tab cùng lúc, đổi mật khẩu (hoặc Restore) ở Tab A rồi bấm xóa ở Tab B cũ chưa reload: **Còn nguy cơ xóa nhầm do `HIGH #1`**.
4. **Những việc nào cần xử lý trước khi deploy:**  
   - **Bắt buộc:** Vá `HIGH #1` (thêm `expectedGeneration` cho `deleteRecord` & truyền `vaultMeta?.activeGeneration` từ UI/Undo, kèm test chứng minh tab cũ giữ key `generation = 1` không thể xóa hay cập nhật bản ghi ở `generation = 2`).  
   - **Khuyến nghị trước release cuối:** Kiểm thử thực tế 1 lượt trên thiết bị iPhone Safari thật (`NOT RUN`).

---

*Xác nhận: Không sửa bất kỳ file mã nguồn hay file test nào trong `D:\MyLife`, không đụng Vault thật, không deploy production, và không tự bắt đầu Phase 6.11.*

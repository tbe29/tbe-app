# PHASE 6.11 — VAULT GENERATION ATOMIC GUARD (IMPLEMENTATION REPORT)

**Ngày hoàn tất:** 2026-12-11  
**Workspace:** `D:\MyLife`  
**Trạng thái triển khai local:** **PASS** (Local implementation complete; Production deployment: **NOT AUTHORIZED**)

---

## 1. Tóm tắt mục tiêu và nguyên nhân gốc (HIGH #1 từ Phase 6.10)

Theo báo cáo `reports/phase6.10-independent-audit.md` (`HIGH #1` — tái lập bởi `s8_oldTabAfterGenChange`), một tab cũ giữ session `generation = 1` vẫn có thể xóa hoặc gây xung đột ngoài ý muốn lên bản ghi thuộc `generation = 2` sau khi tab khác đổi mật khẩu Vault hoặc khôi phục sao lưu (`commitVaultPassphraseChange` / `commitGenerationRestore`) vì:

1. `DeleteRecordOptions`, `UpdateEnvelopeOptions` và `UpdateEncryptedRecordParams<T>` trước Phase 6.11 chưa có `expectedGeneration?: number`.
2. `changeVaultPassphrase` (`src/services/encryption/vaultPassphraseService.ts`) khi mã hóa lại bản ghi sang `nextGeneration` giữ nguyên `{ ...decrypted.metadata, generation: nextGeneration }` — tức giữ nguyên `metadata.updatedAt` của envelope.
3. `deleteTask` và `deleteHabit` gọi thẳng `repository.deleteRecord(id, { expectedModule, expectedEnvelopeUpdatedAt })` mà không giải mã bằng khóa Vault mới; khóa chính của object store bản ghi là `[meta.activeGeneration, id]`, nên nếu `expectedGeneration` không được kiểm tra trong transaction xóa, `deleteRecord` đọc bản ghi ở `activeGeneration = 2`, thấy `existingReq.result.updatedAt === expectedEnvelopeUpdatedAt`, và **xóa nhầm dữ liệu generation 2**.

Phase 6.11 bổ sung **Vault Generation Atomic Guard** ở tầng repository và truyền `expectedGeneration` đồng bộ từ UI -> Service -> Repository.

---

## 2. Mọi đường thay đổi Generation đã rà soát

Qua rà soát toàn bộ `src/`, chỉ có đúng **2** đường thay đổi `activeGeneration`:

1. `EncryptedRepository.commitVaultPassphraseChange` (`src/services/storage/encryptedRepository.ts`), được gọi bởi `changeVaultPassphrase` (`src/services/encryption/vaultPassphraseService.ts`).
2. `EncryptedRepository.commitGenerationRestore` (`src/services/storage/encryptedRepository.ts`), được gọi bởi `backupService.ts`.

Cả hai phương thức trên đều mở transaction IndexedDB `'readwrite'` trên `[STORE_META, STORE_RECORDS]`, trùng khớp với tập object store của `updateEnvelope` và `deleteRecord`. Do IndexedDB tuần tự hóa các `'readwrite'` transaction có tập object store giao nhau, kiểm tra `meta.activeGeneration !== options.expectedGeneration` ngay bên trong `readVaultMetadataInTx` trong `updateEnvelope` và `deleteRecord` loại trừ hoàn toàn khoảng hở race giữa thao tác mutation và chuyển generation.

---

## 3. Thay đổi đã triển khai theo tầng

### A. Tầng Repository

1. **`src/services/storage/encryptedRepository.ts`**
   - Bổ sung `expectedGeneration?: number` vào `UpdateEncryptedRecordParams<T>`, `UpdateEnvelopeOptions`, và `DeleteRecordOptions`.
   - Trong `updateEnvelope`: kiểm tra `options?.expectedGeneration !== undefined && meta.activeGeneration !== options.expectedGeneration` ngay đầu callback `readVaultMetadataInTx` (trước `recordsStore.get`), nếu lệch thì gọi `abortWithReason(new MutationConflictError(...))` và return — không sửa dữ liệu, không tăng `currentRevision`. Đồng thời chuẩn hóa `abortWithReason` (`if (!failureReason) failureReason = err`) và giữ nguyên kiểm tra `envelope.generation !== meta.activeGeneration`.
   - Trong `updateEncryptedRecord`: nếu có `params.expectedGeneration !== undefined`, kiểm tra `vaultMeta.activeGeneration` trước khi gọi `getEnvelopeById` và `encryptRecord`, kiểm tra `existingEnvelope.generation !== params.expectedGeneration`, và truyền `expectedGeneration: params.expectedGeneration` vào `this.updateEnvelope(...)` để bảo vệ cả trường hợp generation đổi trong lúc `await encryptRecord(...)`. Không chờ WebCrypto Promise trong transaction IndexedDB.
   - Trong `deleteRecord`: kiểm tra `options?.expectedGeneration !== undefined && meta.activeGeneration !== options.expectedGeneration` ngay đầu callback `readVaultMetadataInTx` (trước `recordsStore.get(key)`), nếu lệch thì gọi `abortWithReason(new MutationConflictError(...))` và return — không xóa dữ liệu generation mới, không tăng `currentRevision`.

2. **`src/testFixtures/inMemoryRepository.ts`**
   - Đồng bộ ngữ nghĩa hoàn toàn với `EncryptedRepository`:
     - `deleteRecord`: kiểm tra `options?.expectedGeneration !== undefined && meta.activeGeneration !== options.expectedGeneration` trước khi tra `existing`, ném `MutationConflictError`.
     - `updateEncryptedRecord`: kiểm tra `params.expectedGeneration !== undefined` ở cả đầu hàm (trước khi `encryptRecord`) và trên `latestMeta` ngay sau `await encryptRecord(...)`, ném `MutationConflictError`.

### B. Tầng Service

3. **`src/features/taskService.ts`**
   - Bổ sung `expectedGeneration?: number` (tùy chọn để giữ tương thích ngược) cho `updateTask` và `deleteTask`.
   - `updateTask` kiểm tra sớm `getVaultMetadata()` + `record.metadata.generation`, và truyền `expectedGeneration` xuống `repository.updateEncryptedRecord`.
   - `deleteTask` truyền `expectedGeneration` xuống `repository.deleteRecord`.

4. **`src/features/habitService.ts`**
   - Bổ sung `expectedGeneration?: number` (tùy chọn để giữ tương thích ngược) cho `updateHabit`, `toggleHabitDate`, và `deleteHabit`.
   - `updateHabit` và `toggleHabitDate` kiểm tra sớm `getVaultMetadata()` + `record.metadata.generation` và truyền `expectedGeneration` xuống `repository.updateEncryptedRecord`.
   - `deleteHabit` truyền `expectedGeneration` xuống `repository.deleteRecord`.

5. **`src/features/homeUndoService.ts`**
   - `executeHomeUndo` tiếp tục kiểm tra `currentGeneration !== undo.expectedGeneration` và `latestMeta.activeGeneration !== undo.expectedGeneration`, đồng thời truyền thêm `expectedGeneration: params.undo.expectedGeneration` xuống `updateTask` / `toggleHabitDate` để chặn race trong lúc Undo thực thi async. Nếu nhận `MutationConflictError` có thông điệp `'phiên bản Vault'`, chuẩn hóa thành `HomeUndoRejectedError('Không thể hoàn tác vì dữ liệu Vault đã chuyển sang phiên bản khác.')`.

### C. Tầng UI

6. **`src/features/TaskSection.tsx`**
   - Lưu `loadedGeneration` khi tải danh sách và `editingGeneration` khi mở form sửa (`startEditing`).
   - Truyền `expectedGeneration` trong `handleSubmit` (sửa), `handleToggle`, và `handleDelete`.
   - Khi nhận `MutationConflictError` liên quan đến `'phiên bản Vault'`, không gọi `refreshVaultState()` ghi đè `activeGeneration` lệch khóa, không gọi `reloadTasks()` giải mã thất bại làm mất thông báo; hiển thị `.vault-error-banner` hướng dẫn tải lại hoặc mở khóa lại Vault và giải phóng cờ `isSaving`.

7. **`src/features/HabitSection.tsx`**
   - Lưu `loadedGeneration` khi tải danh sách và `editingGeneration` khi mở form sửa (`edit`).
   - Truyền `expectedGeneration` trong `submit` (sửa), `markToday` (`toggleHabitDate`), và `remove` (`deleteHabit`).
   - Xử lý riêng lỗi `'phiên bản Vault'` bằng thông báo `.vault-error-banner` rõ ràng và giải phóng cờ `saving`.

8. **`src/features/DashboardSection.tsx`**
   - Truyền `expectedGeneration: capturedGeneration` từ session lúc thao tác vào `toggleHabitDate` (`toggleHabitToday`) và `updateTask` (`toggleTaskCompleted`).
   - Khi bắt `MutationConflictError` do đổi `'phiên bản Vault'`, hiển thị lỗi hành động rõ ràng và đặt lại trạng thái `updatingHabit` / `updatingTask` về `null`, không làm kẹt nút bấm.

---

## 4. Các ranh giới an toàn được giữ nguyên

- **Không thay đổi:** AES-GCM, PBKDF2, AAD, IV, cấu trúc IndexedDB schema, định dạng Backup/Restore, Finance business rules/wallets/history, Google Calendar OAuth, Appearance sync/persistence, Service Worker/PWA cache, điều hướng 2 tab Home/Settings.
- **Không deploy production**, không động chạm Vault hoặc dữ liệu người dùng thật.

---

## 5. Danh sách file thay đổi / tạo mới

- Sửa mã nguồn:
  - `src/services/storage/encryptedRepository.ts`
  - `src/testFixtures/inMemoryRepository.ts`
  - `src/features/taskService.ts`
  - `src/features/habitService.ts`
  - `src/features/homeUndoService.ts`
  - `src/features/TaskSection.tsx`
  - `src/features/HabitSection.tsx`
  - `src/features/DashboardSection.tsx`
- Test mới:
  - `tests/phase6.11-generation-guard.test.ts`
- Báo cáo mới:
  - `reports/phase6.11-implementation.md`

---

## 6. Kết quả kiểm thử (100% quan sát trực tiếp)

### 6.1 Unit & Integration Tests (`npm.cmd test` — Vitest v5.1.2)
- **Kết quả:** **7/7 test files PASS — 40/40 tests PASS** (`Duration: 9.07s`).
  - `tests/phase4-independent.test.ts`: **13/13 PASS**
  - `tests/phase6.5-home-undo.test.ts`: **9/9 PASS**
  - `tests/phase6.7-consistency-hardening.test.ts`: **4/4 PASS**
  - `tests/phase5-2-sw-safety.test.ts`: **2/2 PASS**
  - `tests/phase5-3-pwa-readiness.test.ts`: **3/3 PASS**
  - `tests/phase6.9-atomic-cas.test.ts`: **5/5 PASS**
  - `tests/phase6.11-generation-guard.test.ts`: **4/4 PASS**:
    1. `Repository Generation Guard`: cả `InMemoryVaultRepository` và `EncryptedRepository(IDB)` đều từ chối `deleteRecord` & `updateEncryptedRecord` với `expectedGeneration = 1` ở generation 2 (`MutationConflictError`) mà không sửa gen 2 hay tăng `currentRevision`, và cho phép mutation với `expectedGeneration = 2`.
    2. `HIGH #1 Reproduction (s8)`: tái lập chính xác trường hợp Tab A đổi mật khẩu (`gen 1 -> gen 2`, `updatedAt` envelope giữ nguyên), Tab B gọi `deleteTask`, `deleteHabit`, `updateTask`, `updateHabit`, `toggleHabitDate` với `expectedGeneration = 1` đều bị từ chối với `MutationConflictError`; dữ liệu gen 2 còn nguyên vẹn.
    3. `EncryptedRepository atomic in-tx check`: chứng minh `updateEnvelope` bắt được chuyển generation xảy ra giữa `await encryptRecord(...)` và `updateEnvelope(...)` (kể cả khi `envelope.generation` khớp `2` nhưng `options.expectedGeneration` là `1`) và abort transaction an toàn.
    4. `Generation Restore transition & Home Undo`: sau `commitGenerationRestore` (`1 -> 2`) dùng cùng Vault key, `deleteTask` với `expectedGeneration = 1` và `executeHomeUndo` đều bị từ chối sạch, dữ liệu restored còn nguyên.

### 6.2 TypeScript, Production Build, ESLint & Bundle Isolation
- **ESLint** (`npx.cmd eslint` trên tất cả 8 file sửa và `tests/phase6.11-generation-guard.test.ts`): **PASS** (exit code 0, 0 errors/warnings).
- **Build & TypeScript** (`npm.cmd run build` -> `tsc -b && vite build`): **PASS** (`72 modules transformed`, built in `337ms`, `dist/index.html`, `dist/sw.js`, `dist/assets/index-D0z7NHw5.js`).
- **Production Bundle Isolation** (`Select-String` trên `dist\assets\*` cho `testFixtures|Phase4Harness|InMemoryVaultRepository|SyntheticVaultProvider`): **BUNDLE_ISOLATION_OK** (0 matches).

### 6.3 Chrome Headless CDP — Two-Tab Real IndexedDB, Real UI E2E, Responsive & DEV Self-Tests
Chạy trên profile Chrome tạm cô lập (`os.tmpdir()`), đã đóng sạch server nền ngay sau khi xong (`No background tasks are currently running`):
- **Responsive (`375x812`, `390x844`, `430x932`):**
  - `scrollWidth === innerWidth` ở cả 3 kích thước (`0` horizontal overflow).
  - Tất cả nút `<button>` đạt `>= 44px` (các phần tử `< 44px` ghi nhận chỉ là link ẩn skip-nav `<a>` `232x40` và checkbox gốc `<input>` `20x20` nằm trong `<label>` chạm lớn hơn).
- **6 DEV Self-Tests (`--mode phase4-test`):**
  - `M0.6 (Journal)`: **ĐẠT 5/5** (`977 ms`)
  - `M0.5 (Backup)`: **ĐẠT 10/10** (`4442 ms`)
  - `M0.4 (Lock)`: **ĐẠT 6/6** (`1205 ms`)
  - `M0.3 (Storage)`: **ĐẠT 7/7** (`439 ms`)
  - `M0.2 (Crypto)`: **ĐẠT 6/6** (`2428 ms`)
  - `Phase 3 (Finance)`: **ĐẠT 21/21** (`3927 ms`)
- **Two-Tab Real Chromium IndexedDB (`pass1` gen 1 -> `pass2` gen 2 -> restore gen 3):**
  - `staleTabBGen1Results`: `deleteTask: "CONFLICT"`, `deleteHabit: "CONFLICT"`, `updateTask: "CONFLICT"`, `toggleHabit: "CONFLICT"`, `updateHabit: "CONFLICT"`, `homeUndo: "REJECTED"`.
  - `gen2VerificationAndRecovery`: gen 2 giữ nguyên `activeGeneration: 2`, `taskCount: 2`, `habitCount: 1`, `h1CompletedDates: ["2026-12-11"]`; sau khi Tab B mở khóa lại với `pass2` và dùng `expectedGeneration: 2`, cập nhật thành công (`recoveredTitle: "Updated cleanly in Gen 2"`).
  - `restoreGuardResult` (`gen 2 -> gen 3`): `deleteTask` với `expectedGeneration: 2` trả `"CONFLICT"`, dữ liệu gen 3 còn nguyên (`remainingTasks: 1`).
- **End-to-End Real React UI Two-Tab Vault Flow (`vite` chuẩn trên port tạm 5180):**
  - Tab 1 khởi tạo Vault (`Gen 1`) và tạo công việc `'UI Task Safeguard'`.
  - Tab 2 mở khóa bằng mật khẩu cũ (`Gen 1`), mở `Cài đặt -> Công việc` và bật bước xác nhận xóa.
  - Tab 1 vào `Cài đặt -> Bảo mật Vault` đổi mật khẩu (`Gen 1 -> Gen 2`).
  - Tab 2 bấm `'Xóa công việc'` trên session cũ: `.vault-error-banner` hiển thị đúng `"Phiên Vault đã thay đổi ở nơi khác. Thao tác xóa đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault."`, `disabledButtons: 0` (UI không bị treo), và Tab 1 xác nhận `'UI Task Safeguard'` vẫn nguyên vẹn (`uiTab1StillIntact: true`).
- **Console / Runtime Errors:** `[]` (0 lỗi trong suốt phiên CDP).

---

## 7. Trạng thái cuối và ghi chú còn lại

- **`HIGH #1` (Phase 6.10):** **RESOLVED** và đã xác minh bằng cả Vitest hai backend (`InMemoryVaultRepository` + `EncryptedRepository`), Chrome CDP service race hai tab, và Chrome CDP Real React UI hai tab.
- **Các mục `LOW` từ Phase 6.10 không thuộc phạm vi sửa Phase 6.11** (như mở rộng CAS cho Journal/Goals/Study Notes/Profile hoặc đồng bộ đa tab tự động bằng `BroadcastChannel` / `storage` event khi Vault đổi generation) vẫn giữ nguyên hiện trạng để đánh giá riêng nếu cần ở Phase tiếp theo.
- **Kết luận nghiệm thu Phase 6.11 local:** **PASS** — không có deploy production.

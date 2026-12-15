# PHASE 6.12 — INDEPENDENT GENERATION GUARD AUDIT

**Ngày thực hiện:** 2026-12-11  
**Workspace:** `D:\MyLife`  
**Chế độ thực hiện:** **AUDIT ONLY** (Không sửa bất kỳ file source hay test nào; không chạm Vault thật hoặc dữ liệu cá nhân; không deploy).

---

## 1. Phạm vi và kết luận tóm tắt

Đợt kiểm toán độc lập xác nhận triển khai **Phase 6.11 — Vault Generation Atomic Guard** đã khắc phục triệt để lỗ hổng `HIGH #1` từ Phase 6.10:

- Không còn đường `update`/`delete` nào của **Task**, **Habit**, hay **Home Undo** trên UI/service có thể xóa hoặc ghi đè dữ liệu ở thế hệ mới (`generation = N+1`) từ một session/tab cũ giữ `generation = N`.
- Mọi kiểm tra `expectedGeneration` và `expectedEnvelopeUpdatedAt` đều diễn ra **bên trong cùng IndexedDB `'readwrite'` transaction** trên `[STORE_META, STORE_RECORDS]`, hoàn toàn tách biệt với WebCrypto async (`encryptRecord` / `decryptRecord`).
- **Kết quả phân loại phát hiện:** **0 CRITICAL · 0 HIGH · 0 MEDIUM · 3 LOW** (các điểm `LOW` là phạm vi mở rộng/phòng thủ sâu cho module khác hoặc thao tác `create`, không chặn nghiệm thu Phase 6.11).

---

## 2. Generation-Changing Paths & Bằng chứng Transaction Serialization

### 2.1 Danh sách toàn bộ đường làm thay đổi `activeGeneration`
Qua quét toàn bộ `src/` cho `activeGeneration`, `nextGeneration`, `commitVaultPassphraseChange`, `commitGenerationRestore`:

| # | Đường nghiệp vụ | Service caller | Repository method | Transaction Object Stores & Mode | Cơ chế chống race trong transaction |
|---|---|---|---|---|---|
| 1 | Đổi mật khẩu Vault (`gen N → N+1`) | `changeVaultPassphrase` (`src/services/encryption/vaultPassphraseService.ts:15-71`) | `commitVaultPassphraseChange` (`src/services/storage/encryptedRepository.ts:148-235`) | `db.transaction([STORE_META, STORE_RECORDS], 'readwrite')` (`L179`) | `readVaultMetadataInTx` kiểm tra `meta.activeGeneration !== params.expectedCurrentGeneration \|\| meta.currentRevision !== params.expectedCurrentRevision` (`L193-196`); lỗi hoặc conflict gọi `abortWithReason` (`tx.abort()`). |
| 2 | Khôi phục bản sao lưu (`gen N → N+1`) | `executePreparedRestore` (`src/services/backup/backupService.ts:806-854`) | `commitGenerationRestore` (`src/services/storage/encryptedRepository.ts:605-760`) | `db.transaction([STORE_META, STORE_RECORDS], 'readwrite')` (`L651`) | `readVaultMetadataInTx` kiểm tra `meta.currentRevision !== expectedCurrentRevision` (`L669`) và `meta.activeGeneration !== expectedCurrentGeneration` (`L673`); lỗi gọi `abortWithReason` (`tx.abort()`). |

*(Các hàm còn lại gồm `initializeVaultMetadata` chỉ khởi tạo lần đầu `activeGeneration = 1` khi `STORE_META` rỗng; không có đường nào khác thay đổi `activeGeneration`.)*

### 2.2 Bằng chứng Transaction Serialization & Atomicity
- **Chuẩn hóa khóa chung object store:**
  - `updateEnvelope` (`encryptedRepository.ts:969`) mở `db.transaction([STORE_META, STORE_RECORDS], 'readwrite')`.
  - `deleteRecord` (`encryptedRepository.ts:1308`) mở `db.transaction([STORE_META, STORE_RECORDS], 'readwrite')`.
  - Theo đặc tả IndexedDB, hai `'readwrite'` transaction có tập object stores giao nhau (`STORE_META` và `STORE_RECORDS`) được engine IndexedDB thực thi tuần tự loại trừ lẫn nhau.
- **Thứ tự kiểm tra trong transaction `updateEnvelope` (`L982-1035`):**
  1. Đọc `VaultMetadata` trong `metaStore` (`readVaultMetadataInTx`).
  2. Kiểm tra `options?.expectedGeneration !== undefined && meta.activeGeneration !== options.expectedGeneration` (`L985-995`) → nếu lệch, `abortWithReason(new MutationConflictError(...))` + `return` (trước mọi thao tác `recordsStore.get` / `put`).
  3. Kiểm tra `envelope.generation !== meta.activeGeneration` (`L997-1004`).
  4. Đọc bản ghi `[meta.activeGeneration, envelope.id]` và kiểm tra `module`, `expectedUpdatedAt` trong cùng `existingReq.onsuccess` rồi mới gọi `recordsStore.put(envelope)` và cập nhật `metaStore.put(nextMeta)`.
- **Thứ tự kiểm tra trong transaction `deleteRecord` (`L1321-1382`):**
  1. Đọc `VaultMetadata` trong `metaStore` (`readVaultMetadataInTx`).
  2. Kiểm tra `options?.expectedGeneration !== undefined && meta.activeGeneration !== options.expectedGeneration` (`L1324-1334`) → nếu lệch, `abortWithReason(new MutationConflictError(...))` + `return` (trước `recordsStore.get([meta.activeGeneration, id])` và `recordsStore.delete`).
  3. Kiểm tra tồn tại, `expectedModule`, `expectedEnvelopeUpdatedAt` rồi mới gọi `recordsStore.delete(key)` và tăng `currentRevision`.
- **Cô lập WebCrypto async:**
  - `updateEncryptedRecord` (`encryptedRepository.ts:1484-1551`) chạy `getVaultMetadata()`, `getEnvelopeById()`, và `await encryptRecord(...)` (`L1532`) hoàn toàn **bên ngoài** transaction IndexedDB. Sau khi `encryptRecord` xong mới mở transaction ở `updateEnvelope(nextEnvelope, { expectedUpdatedAt, expectedGeneration })`. Không có Promise hay `await` nào bên trong các `'readwrite'` transaction.
- **Tương đương trên `InMemoryVaultRepository` (`src/testFixtures/inMemoryRepository.ts`):**
  - `deleteRecord` (`L243-255`) kiểm tra `options?.expectedGeneration !== undefined && meta.activeGeneration !== options.expectedGeneration` → ném `MutationConflictError`.
  - `updateEncryptedRecord` (`L318-385`) kiểm tra `expectedGeneration` cả trước `encryptRecord` (`L323-330`) lẫn trên `latestMeta` ngay sau `await encryptRecord(...)` (`L374-381`) → ném `MutationConflictError`.

---

## 3. Mutation Coverage (`VaultRepository` Implementations & Callers)

### 3.1 Implementations của `VaultRepository`
Chỉ có đúng 2 implementation trong toàn bộ `src/`:
1. `EncryptedRepository` (`src/services/storage/encryptedRepository.ts:130`)
2. `InMemoryVaultRepository` (`src/testFixtures/inMemoryRepository.ts:46`, chỉ dùng trong test/dev isolation)

### 3.2 Toàn bộ đường cập nhật / xóa của Task, Habit & Home Undo

| Module / UI | Hàm & Vị trí | Repository API | Có `expectedEnvelopeUpdatedAt`? | Có `expectedGeneration`? | Nguồn `expectedGeneration` |
|---|---|---|---|---|---|
| Home Undo | `executeHomeUndo` (`homeUndoService.ts:113-238`) | `updateTask` (`L166`), `toggleHabitDate` (`L217`) | Có | **Có** | `params.undo.expectedGeneration` (cộng pre-check `currentGeneration` & `latestMeta.activeGeneration`) |
| Home Dashboard | `toggleHabitToday` (`DashboardSection.tsx:367-484`) | `habitService.toggleHabitDate` (`L407`) | Có | **Có** | `capturedGeneration = vaultMeta.activeGeneration` tại thời điểm thao tác |
| Home Dashboard | `toggleTaskCompleted` (`DashboardSection.tsx:486-580`) | `taskService.updateTask` (`L516`) | Có | **Có** | `capturedGeneration = vaultMeta.activeGeneration` tại thời điểm thao tác |
| Task Service | `updateTask` (`taskService.ts:114-195`) | `updateEncryptedRecord` (`L176`) | Có | **Có** (tùy chọn trên signature; tất cả UI/Undo caller đều truyền) | `params.expectedGeneration` (pre-check `getVaultMetadata` + `record.metadata.generation` + truyền vào repo) |
| Task Service | `deleteTask` (`taskService.ts:197-210`) | `deleteRecord` (`L205`) | Có | **Có** (tùy chọn trên signature; tất cả UI caller đều truyền) | `params.expectedGeneration` |
| Task Settings UI | `handleSubmit` / edit (`TaskSection.tsx:97`) | `taskService.updateTask` | Có (`editingEnvelopeUpdatedAt`) | **Có** | `editingGeneration ?? loadedGeneration ?? vaultMeta?.activeGeneration` |
| Task Settings UI | `handleToggle` (`TaskSection.tsx:152`) | `taskService.updateTask` | Có (`envelopeVersions[task.id]`) | **Có** | `loadedGeneration ?? vaultMeta?.activeGeneration` |
| Task Settings UI | `handleDelete` (`TaskSection.tsx:194`) | `taskService.deleteTask` | Có (`envelopeVersions[id]`) | **Có** | `loadedGeneration ?? vaultMeta?.activeGeneration` |
| Habit Service | `updateHabit` (`habitService.ts:92-168`) | `updateEncryptedRecord` (`L148`) | Có | **Có** (tùy chọn trên signature; tất cả UI caller đều truyền) | `params.expectedGeneration` (pre-check + truyền vào repo) |
| Habit Service | `toggleHabitDate` (`habitService.ts:170-265`) | `updateEncryptedRecord` (`L243`) | Có | **Có** (tùy chọn trên signature; tất cả UI/Undo caller đều truyền) | `params.expectedGeneration` (pre-check + truyền vào repo) |
| Habit Service | `deleteHabit` (`habitService.ts:267-280`) | `deleteRecord` (`L275`) | Có | **Có** (tùy chọn trên signature; tất cả UI caller đều truyền) | `params.expectedGeneration` |
| Habit Settings UI | `submit` / edit (`HabitSection.tsx:103`) | `habitService.updateHabit` | Đọc bản ghi mới nhất từ repo | **Có** | `editingGeneration ?? loadedGeneration ?? vaultMeta?.activeGeneration` |
| Habit Settings UI | `markToday` (`HabitSection.tsx:154`) | `habitService.toggleHabitDate` | Có (`envelopeVersions[habit.id]`) | **Có** | `loadedGeneration ?? vaultMeta?.activeGeneration` |
| Habit Settings UI | `remove` (`HabitSection.tsx:208`) | `habitService.deleteHabit` | Có (`envelopeVersions[id]`) | **Có** | `loadedGeneration ?? vaultMeta?.activeGeneration` |

### 3.3 Toàn bộ đường ghi khác trong `src/` (ngoài Task/Habit update/delete)

| Caller / Service | Thao tác | Có `expectedGeneration`? | Ghi chú đánh giá |
|---|---|---|---|
| `financeService.ts` (`commitFinanceMutation`, `L196-225`) | Tài chính v2 (ví tuần, giao dịch, rollover) | **Có (`expectedCurrentGeneration` + `expectedCurrentRevision` trong tx)** | Đã bảo vệ nguyên tử từ Phase 3. |
| `taskService.createTask`, `habitService.createHabit` | Tạo mới (`createEncryptedRecord`) | Không | Xem mục `LOW #1` (tạo mới sau khi tab khác đổi passphrase). |
| `goalService.ts`, `journalService.ts`, `studyNoteService.ts`, `profileService.ts`, `appearancePreferences.ts` | CRUD các module ngoài Task/Habit | Không | Nằm ngoài phạm vi Task/Habit/Home Undo của Phase 6.11 (`LOW #3`). |
| `financeService.ts` (`updateFinanceTransaction`, `deleteFinanceTransaction` `L279-296`) | Legacy finance model v1 | Không | Đường legacy; app dùng `commitFinanceMutation` (`v2`) (`LOW #3`). |

---

## 4. Kết quả kiểm thử Two-Tab & Regression (chạy trực tiếp trong Phase 6.12)

### 4.1 Unit, Build, ESLint & Bundle Isolation
- **Vitest (`npm.cmd test` — Vitest v5.1.2):** **7/7 file PASS — 40/40 tests PASS** (`Duration: 8.65s`):
  - `tests/phase4-independent.test.ts`: **13/13 PASS**
  - `tests/phase6.5-home-undo.test.ts`: **9/9 PASS**
  - `tests/phase6.7-consistency-hardening.test.ts`: **4/4 PASS**
  - `tests/phase5-2-sw-safety.test.ts`: **2/2 PASS** (PWA SW safety)
  - `tests/phase5-3-pwa-readiness.test.ts`: **3/3 PASS** (PWA readiness)
  - `tests/phase6.9-atomic-cas.test.ts`: **5/5 PASS**
  - `tests/phase6.11-generation-guard.test.ts`: **4/4 PASS**
- **ESLint** (`npx.cmd eslint` trên 8 file nguồn đã sửa ở Phase 6.11 + `tests/phase6.11-generation-guard.test.ts`): **PASS** (exit code 0).
- **TypeScript & Production Build (`npm.cmd run build` → `tsc -b && vite build`):** **PASS** (`72 modules transformed`, `built in 326ms`).
- **Bundle Isolation (`Select-String` trên `dist\assets\*` cho `testFixtures|Phase4Harness|InMemoryVaultRepository|SyntheticVaultProvider`):** **`BUNDLE_ISOLATION_OK`** (`0` kết quả khớp).

### 4.2 Two-Tab Chromium CDP (`cdp_phase6_12_audit.mjs` — IndexedDB cô lập)
Chạy trên Chromium `--headless=new` với profile OS tạm cô lập; kiểm tra xong đã kill toàn bộ server nền (`No background tasks are currently running`):

1. **Kịch bản Đổi Passphrase (`gen 1 → gen 2`):**
   - Tab A và Tab B cùng mở Vault ở `generation = 1`.
   - Tab A chạy `changeVaultPassphrase(pass1 → pass2)` (`activeGeneration: 2, currentRevision: 6`).
   - Tab B giữ session `generation = 1` thử lần lượt cả **6** thao tác:
     - `updateTask` → **`CONFLICT`** (`MutationConflictError`)
     - `deleteTask` → **`CONFLICT`** (`MutationConflictError`)
     - `updateHabit` → **`CONFLICT`** (`MutationConflictError`)
     - `toggleHabitDate` → **`CONFLICT`** (`MutationConflictError`)
     - `deleteHabit` → **`CONFLICT`** (`MutationConflictError`)
     - `executeHomeUndo` → **`REJECTED`** (`HomeUndoRejectedError`)
   - Tab B mở khóa lại với `pass2` kiểm tra `generation = 2`: `activeGeneration: 2`, `taskCount: 2`, `habitCount: 1` (nguyên vẹn).

2. **Kịch bản Restore (`gen 2 → gen 3` giữ nguyên `pass2` key):**
   - Tab A chạy `commitGenerationRestore` (`gen 2 → gen 3`).
   - Tab B giữ session `generation = 2` (kể cả khi `key2` vẫn giải mã được gen 3!) thử cả **6** thao tác:
     - `updateTask`, `deleteTask`, `updateHabit`, `toggleHabitDate`, `deleteHabit` → tất cả **`CONFLICT`** (`MutationConflictError`).
     - `executeHomeUndo` → **`REJECTED`** (`HomeUndoRejectedError`).
   - Tab B nạp lại session `generation = 3` và thực hiện `updateTask` → **thành công** (`recoveredTitle: "Audit Task Gen3 Recovery"`, `activeGeneration: 3`, `taskCount: 2`, `habitCount: 1`).

3. **Kịch bản Real React UI Two-Tab (`vite` chuẩn port 5180):**
   - Tab 1 khởi tạo Vault (`gen 1`) và tạo `'Audit612 Protected Task'`. Tab 2 mở khóa (`gen 1`), vào `Cài đặt → Công việc`, bấm `Xóa` (chờ xác nhận `Xóa công việc`).
   - Tab 1 đổi mật khẩu trong `Cài đặt → Bảo mật Vault` (`gen 1 → gen 2`).
   - Tab 2 bấm `Xóa công việc` với state cũ: UI hiển thị `.vault-error-banner` `"Phiên Vault đã thay đổi ở nơi khác. Thao tác xóa đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault."`, toàn bộ nút không bị kẹt disabled, và Tab 1 xác nhận `'Audit612 Protected Task'` vẫn còn nguyên (`uiTab1TaskIntact: true`).

4. **Responsive, DEV Self-Tests & Console:**
   - **Responsive:** `375×812` (`scrollW: 375 === innerW: 375`), `390×844` (`390 === 390`), `430×932` (`430 === 430`) — `0` overflow ngang.
   - **6 DEV Self-Tests (`--mode phase4-test`):**
     - `M0.6 (Journal)`: **ĐẠT 5/5** (`899 ms`)
     - `M0.5 (Backup)`: **ĐẠT 10/10** (`4300 ms`)
     - `M0.4 (Lock)`: **ĐẠT 6/6** (`1261 ms`)
     - `M0.3 (Storage)`: **ĐẠT 7/7** (`512 ms`)
     - `M0.2 (Crypto)`: **ĐẠT 6/6** (`2686 ms`)
     - `Phase 3 (Finance)`: **ĐẠT 21/21** (`3755 ms`)
   - **Console / Runtime errors:** `[]` (`0` lỗi).

---

## 5. Phân loại phát hiện (Findings)

| Mức độ | Phát hiện | Vị trí code | Kịch bản / Ảnh hưởng |
|---|---|---|---|
| **CRITICAL** | Không phát hiện | — | — |
| **HIGH** | Không phát hiện | — | — |
| **MEDIUM** | Không phát hiện | — | — |
| **LOW #1** | `createEncryptedRecord` / `createTask` / `createHabit` chưa nhận `expectedGeneration` | `src/services/storage/encryptedRepository.ts:1456-1482`, `src/features/taskService.ts:103`, `src/features/habitService.ts:69` | Nếu Tab A đổi passphrase (`key1 → key2`, `gen 1 → 2`), một Tab B cũ đang mở dùng `key1` bấm **tạo mới** Task/Habit có thể ghi bản ghi mới mã hóa bằng `key1` vào `generation = 2` (gây lỗi giải mã cho bản ghi mới tạo đó ở Tab A; **không** sửa hay xóa dữ liệu hiện có). |
| **LOW #2** | Tham số `expectedGeneration` trên `UpdateEncryptedRecordParams`, `DeleteRecordOptions`, `taskService`, `habitService` là optional (`?`) | `encryptedRepository.ts:58-77`, `taskService.ts:114-210`, `habitService.ts:92-280` | Mọi caller UI/Undo hiện tại đều đã truyền `expectedGeneration`; tuy nhiên nếu caller mới được thêm sau này quên truyền `expectedGeneration`, guard ở transaction sẽ bị bỏ qua cho lời gọi mới đó. |
| **LOW #3** | Các module ngoài Task/Habit (`goalService`, `journalService`, `studyNoteService`, `profileService`, `appearancePreferences`, legacy Finance v1) chưa dùng CAS + `expectedGeneration` | `goalService.ts`, `journalService.ts`, `studyNoteService.ts`, `profileService.ts`, `appearancePreferences.ts`, `financeService.ts:279-296` | Giữ nguyên từ Phase 6.10, ngoài phạm vi Task/Habit/Home Undo của Phase 6.11 (Finance v2 chính đã được `commitFinanceMutation` bảo vệ). |

---

## 6. Kết luận

- **Phase 6.11 ĐẠT YÊU CẦU NGHIỆM THU LOCAL (PASS).**
- Lỗ hổng `HIGH #1` từ Phase 6.10 đã được xử lý triệt để tại đúng tầng IndexedDB transaction (`EncryptedRepository`) và đồng bộ đầy đủ lên service (`taskService`, `habitService`, `homeUndoService`), test harness (`InMemoryVaultRepository`) và giao diện (`TaskSection`, `HabitSection`, `DashboardSection`).
- Không cần sửa blocker nào đối với Task/Habit/Home Undo trước khi đánh giá bước phát hành tiếp theo; các điểm `LOW #1–#3` được ghi nhận riêng cho các đợt mở rộng sau nếu cần.

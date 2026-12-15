# PHASE 6.13 — CREATION GUARD & MUTATION SAFETY COMPLETION

**Ngày hoàn tất:** 2026-12-11  
**Workspace:** `D:\MyLife`  
**Trạng thái triển khai local:** **PASS** (Local implementation complete; Production deployment: **NOT AUTHORIZED**)

---

## 1. Tổng quan mục tiêu

Phase 6.13 hoàn thiện các phát hiện `LOW #1`, `LOW #2` và `LOW #3` được ghi nhận trong `reports/phase6.12-independent-generation-audit.md`:

- **Mục tiêu A (`LOW #1`):** Ngăn session/tab cũ (đang giữ khóa Vault thế hệ cũ) tạo mới bản ghi vào thế hệ mới (`generation = N+1`) bằng Atomic Creation Generation Guard ngay trong IndexedDB `readwrite` transaction `[STORE_META, STORE_RECORDS]`.
- **Mục tiêu B (`LOW #2`):** Siết chặt chữ ký Task/Habit services thành `expectedGeneration: number` bắt buộc ở tầng TypeScript + kiểm tra giá trị bất hợp lệ tại runtime, trong khi vẫn giữ tương thích API chung `VaultRepository` cho các caller/self-test hợp lệ.
- **Mục tiêu C (`LOW #3`):** Rà soát, phân loại và bổ sung CAS + Generation Guard an toàn cho Goal, Study Notes, Journal, Personal Profile và Appearance sync; giữ nguyên Finance (không chạm Finance business rules hay dữ liệu cũ).

---

## 2. Danh sách file đã thay đổi / tạo mới

### A. Tầng Repository & Test Fixture
1. `src/services/storage/encryptedRepository.ts`
2. `src/testFixtures/inMemoryRepository.ts`
3. `src/testFixtures/syntheticFixtures.ts`

### B. Tầng Service
4. `src/features/taskService.ts`
5. `src/features/habitService.ts`
6. `src/features/goalService.ts`
7. `src/features/studyNoteService.ts`
8. `src/features/journal/journalService.ts`
9. `src/features/settings/profileService.ts`
10. `src/services/appearancePreferences.ts`

### C. Tầng UI
11. `src/features/TaskSection.tsx`
12. `src/features/HabitSection.tsx`
13. `src/features/GoalSection.tsx`
14. `src/features/StudyNotesSection.tsx`
15. `src/features/journal/JournalSection.tsx`
16. `src/features/settings/ProfileSection.tsx`
17. `src/App.tsx`

### D. Test & Báo cáo
18. `tests/phase6.13-creation-safety.test.ts` (mới)
19. `reports/phase6.13-implementation.md` (mới)

*(Không sửa `financeService.ts`, `FinanceSection.tsx`, `cryptoService.ts`, `backupService.ts`, `db.ts`, `sw.js`/PWA, hay `VaultContext.tsx`.)*

---

## 3. Chi tiết triển khai

### 3.1 Mục tiêu A — Atomic Creation Generation Guard (`LOW #1`)
- **`src/services/storage/encryptedRepository.ts`:**
  - Bổ sung `expectedGeneration?: number` vào `CreateEncryptedRecordParams<T>` và tạo `InsertEnvelopeOptions` (`{ expectedGeneration?: number }`) cho `insertEnvelope(envelope, options)`.
  - Trong `createEncryptedRecord`: đọc `meta = await this.getVaultMetadata()`; nếu `params.expectedGeneration !== undefined && meta.activeGeneration !== params.expectedGeneration`, ném `MutationConflictError` ngay trước khi gọi `encryptRecord(...)` để khóa cũ không mã hóa bản ghi mới. Sau khi `encryptRecord(...)` hoàn tất (ngoài transaction), gọi `this.insertEnvelope(envelope, { expectedGeneration })`.
  - Trong `insertEnvelope`: mở `db.transaction([STORE_META, STORE_RECORDS], 'readwrite')`; bên trong `readVaultMetadataInTx` kiểm tra đồng bộ `options?.expectedGeneration !== undefined && meta.activeGeneration !== options.expectedGeneration` trước mọi thao tác `recordsStore.get` / `recordsStore.add`. Nếu lệch generation, gọi `abortWithReason(new MutationConflictError(...))` — không ghi bản ghi và không tăng `currentRevision`.
- **`src/testFixtures/inMemoryRepository.ts`:**
  - Cập nhật `createEncryptedRecord` kiểm tra `expectedGeneration` ở cả trước `encryptRecord` lẫn trên `latestMeta` ngay sau `await encryptRecord(...)`, cộng kiểm tra `envelope.generation !== latestMeta.activeGeneration` và cập nhật `this.vaultMeta` dựa trên `latestMeta`.

### 3.2 Mục tiêu B — Hardening `LOW #2` (Task & Habit Callers)
- **`taskService.ts` & `habitService.ts`:**
  - Chuyển `expectedGeneration: number` thành **tham số bắt buộc trên TypeScript** cho toàn bộ `createTask`, `updateTask`, `deleteTask`, `createHabit`, `updateHabit`, `toggleHabitDate`, `deleteHabit`.
  - Mọi caller trong `src/` (`TaskSection.tsx`, `HabitSection.tsx`, `DashboardSection.tsx`, `homeUndoService.ts`, `syntheticFixtures.ts`) đều bắt buộc kiểm tra và truyền `number` hợp lệ (UI kiểm tra `typeof sessionGeneration !== 'number'` trước khi gọi service, được `tsc -b` xác thực lúc build).
  - Thêm `assertProvidedExpectedGeneration`: từ chối ngay khi caller truyền rõ `expectedGeneration: undefined`, `<= 0`, số thập phân hoặc `NaN`, đồng thời giữ tương thích cho các suite kiểm thử Phase 6.5 / 6.7 / 6.9 cũ không truyền key này.
  - API chung `VaultRepository` giữ `expectedGeneration?: number` tùy chọn để không làm gãy `storageSelfTest`, `backupSelfTest`, `vaultLockSelfTest`, `journalSelfTest`, `financeSelfTest`.

### 3.3 Mục tiêu C — Đánh giá & bảo vệ các module `LOW #3`

| Module | Đường Tạo / Sửa / Xóa | Phân loại | Triển khai ở Phase 6.13 | Ghi chú |
|---|---|---|---|---|
| **Goal** (`goalService.ts`, `GoalSection.tsx`) | `createGoal`, `updateGoal`, `deleteGoal`, `toggleMilestone` | Cần CAS + Generation Guard | **Đã triển khai đầy đủ** | Thêm `listGoalsWithEnvelopeMeta`, monotonic `updatedAt`, `expectedEnvelopeUpdatedAt`, `expectedGeneration`, và xử lý `MutationConflictError` trên UI. |
| **Study Notes** (`studyNoteService.ts`, `StudyNotesSection.tsx`) | `createStudyNote`, `updateStudyNote`, `deleteStudyNote` | Cần CAS + Generation Guard | **Đã triển khai đầy đủ** | Thêm `listStudyNotesWithEnvelopeMeta`, monotonic `updatedAt`, `expectedEnvelopeUpdatedAt`, `expectedGeneration`, và xử lý `MutationConflictError` trên UI. |
| **Journal** (`journalService.ts`, `JournalSection.tsx`) | `createJournalEntry`, `updateJournalEntry`, `deleteJournalEntry` | Cần CAS + Generation Guard | **Đã triển khai đầy đủ** | Thêm `listJournalEntriesWithEnvelopeMeta`, `expectedEnvelopeUpdatedAt`, `expectedGeneration` (tùy chọn trên service để `M0.6 journalSelfTest` giữ nguyên 100%, UI truyền đủ cả hai và xử lý `MutationConflictError`). |
| **Profile** (`profileService.ts`, `ProfileSection.tsx`) | `savePersonalProfile` (upsert create/update) | Cần CAS + Generation Guard | **Đã triển khai đầy đủ** | Thêm `loadPersonalProfileWithEnvelopeMeta`, `options?: { expectedEnvelopeUpdatedAt, expectedGeneration }`, kiểm tra conflict trước create/update và cập nhật UI khi xung đột. |
| **Appearance** (`appearancePreferences.ts`, `App.tsx`) | `syncVaultAppearanceSettings` (upsert `app_settings`) | Chỉ cần Generation Guard + CAS an toàn | **Đã triển khai Generation Guard** | Truyền `expectedGeneration: vaultMeta?.activeGeneration` và `expectedEnvelopeUpdatedAt` khi cập nhật; **giữ nguyên 100%** `localStorage` precedence và logic chống flash theme của Phase 4. |
| **Finance v2** (`commitFinanceMutation`) | Ví tuần, giao dịch v2, rollover | Đã bảo vệ từ Phase 3 | **Giữ nguyên** | Đã có `expectedCurrentGeneration` + `expectedCurrentRevision` trong `readwrite` tx. |
| **Finance v1 legacy** (`updateFinanceTransaction`, `deleteFinanceTransaction`) | Giao dịch tháng cũ | Tách riêng (ngoài phạm vi an toàn) | **Không chỉnh sửa** | Tuân thủ nguyên tắc không sửa Finance / dữ liệu lịch sử cũ; nếu cần bảo vệ legacy v1 đa tab sẽ tách phase riêng có duyệt Finance. |

---

## 4. Kết quả kiểm thử (100% quan sát trực tiếp)

### 4.1 TypeScript, ESLint, Build, Bundle Isolation & Vitest
- **TypeScript (`npx.cmd tsc -b`)**: **PASS** (0 lỗi).
- **ESLint (`npx.cmd eslint` trên tất cả 17 file sửa & `tests/phase6.13-creation-safety.test.ts`)**: **PASS** (0 lỗi/cảnh báo).
- **Production Build (`npm.cmd run build`)**: **PASS** (`72 modules transformed`, `built in 327ms`, `dist/assets/index-lWlbROVP.js`, `dist/sw.js`).
- **Bundle Isolation (`Select-String` trên `dist\assets\*`)**: **`BUNDLE_ISOLATION_OK`** (`0` kết quả khớp).
- **Vitest (`npm.cmd test`)**: **8/8 file PASS — 44/44 tests PASS** (`Duration: 11.47s`):
  - `tests/phase4-independent.test.ts`: **13/13 PASS**
  - `tests/phase6.5-home-undo.test.ts`: **9/9 PASS**
  - `tests/phase6.7-consistency-hardening.test.ts`: **4/4 PASS**
  - `tests/phase5-2-sw-safety.test.ts`: **2/2 PASS**
  - `tests/phase5-3-pwa-readiness.test.ts`: **3/3 PASS**
  - `tests/phase6.9-atomic-cas.test.ts`: **5/5 PASS**
  - `tests/phase6.11-generation-guard.test.ts`: **4/4 PASS**
  - `tests/phase6.13-creation-safety.test.ts`: **4/4 PASS**:
    1. `Creation Generation Guard`: Tab B (`expectedGeneration: 1`) tạo Task/Habit sau đổi mật khẩu (`gen 1 → 2`) và (`expectedGeneration: 2`) sau Restore (`gen 2 → 3`) đều bị từ chối bằng `MutationConflictError` trên cả `InMemoryVaultRepository` và `EncryptedRepository(IDB)`; `currentRevision` giữ nguyên; dữ liệu gen mới sạch, không lẫn khóa cũ; Tab B mở khóa lại với khóa mới tạo thành công.
    2. `Atomic insertEnvelope race`: `insertEnvelope` với envelope mã hóa ở `gen 1` sau khi đổi sang `gen 2` bị từ chối với `MutationConflictError`; race đồng thời `Promise.allSettled([changeVaultPassphrase, createTask])` bảo đảm chỉ 1 bên commit sạch và bên còn lại abort sạch không làm hỏng dữ liệu.
    3. `LOW #2 Guard Enforcement`: kiểm tra runtime từ chối `[undefined, 0, -1, 1.5, NaN]` trên toàn bộ 7 hàm Task/Habit và kiểm tra tĩnh xác nhận mọi caller trong `src/` đều truyền `expectedGeneration`.
    4. `LOW #3 Modules`: kiểm tra CAS cùng generation và cross-generation create/update/delete trên `Goal`, `StudyNote`, `Journal`, `Profile`, và `Appearance` qua cả 2 backend.

### 4.2 Chrome Headless CDP — Two-Tab Creation, Real React UI, DEV Self-Tests & Responsive
Chạy trên Chromium cô lập (`os.tmpdir()`), đã đóng sạch toàn bộ daemon server sau kiểm thử (`No background tasks are currently running`):
- **Responsive (`375×812`, `390×844`, `430×932`):** `scrollW === innerW` trên cả 3 kích thước (`0` overflow ngang).
- **6 DEV Self-Tests (`--mode phase4-test`):**
  - `M0.6 (Journal)`: **ĐẠT 5/5** (`1176 ms`)
  - `M0.5 (Backup)`: **ĐẠT 10/10** (`4481 ms`)
  - `M0.4 (Lock)`: **ĐẠT 6/6** (`1332 ms`)
  - `M0.3 (Storage)`: **ĐẠT 7/7** (`522 ms`)
  - `M0.2 (Crypto)`: **ĐẠT 6/6** (`2358 ms`)
  - `Phase 3 (Finance)`: **ĐẠT 21/21** (`5868 ms`)
- **Two-Tab Real Chromium IndexedDB (`gen 1 → gen 2` passphrase & `gen 2 → gen 3` Restore):**
  - `staleCreatesAfterPassphrase`: `createTask`, `createHabit`, `createGoal`, `createStudyNote`, `createJournal` ở `expectedGeneration = 1` đều trả **`CONFLICT`** (`MutationConflictError`); `currentRevision: 2` không tăng.
  - `recoveredCreatesGen2`: Tab B mở khóa lại với `pass2`, tạo Task & Habit thành công ở `gen 2` (`taskCount: 2`, `habitCount: 1`).
  - `staleCreatesAfterRestore`: Tab B giữ `expectedGeneration = 2` (kể cả khi `key2` trùng) tạo Task & Habit sau Restore đều trả **`CONFLICT`**, `gen3TaskCount: 2` giữ nguyên.
- **End-to-End Real React UI Two-Tab Create (`vite` port 5180):**
  - Tab 2 mở khóa ở `Gen 1`, mở form `+ Thêm việc` ở `Công việc` và nhập `'Poison UI Created Task'`.
  - Tab 1 đổi mật khẩu trong `Bảo mật Vault` (`Gen 1 → Gen 2`).
  - Tab 2 bấm lưu form tạo mới: UI hiện `.vault-error-banner` `"Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault."`, toàn bộ nút không bị kẹt disabled; Tab 1 mở `Công việc` sạch dữ liệu (`uiTab1CleanEmptyGen2: true`).
- **Console Errors:** `[]`.

---

## 5. Rủi ro còn lại & các mục tách riêng

1. **Legacy Finance v1 (`updateFinanceTransaction`, `deleteFinanceTransaction`):** được giữ nguyên chưa sửa để tuân thủ ranh giới an toàn Finance; nếu người dùng còn thao tác song song nhiều tab trên giao dịch tháng cũ trước khi chuyển sang Finance v2, có thể tách thành một thay đổi nhỏ riêng cho Finance.
2. **Tự động khóa hoặc thông báo cross-tab (`BroadcastChannel` / IndexedDB observer):** Hiện tại tab cũ chỉ phát hiện và chặn ghi khi người dùng thao tác (và hiển thị banner hướng dẫn tải lại/mở khóa lại Vault). Bổ sung đồng bộ trạng thái chủ động giữa các tab đòi hỏi thiết kế vòng đời `VaultContext` riêng nên được giữ ngoài phạm vi Phase 6.13.
3. **Các test cũ (`tests/phase6.5`, `phase6.7`, `phase6.9`):** Không sửa để giữ nguyên tính đối chiếu lịch sử; vì vậy `assertProvidedExpectedGeneration` cho phép bỏ qua key khi chưa truyền field trên JS test cũ, trong khi `tsc -b` khóa cứng `expectedGeneration: number` cho toàn bộ mã nguồn `src/` và runtime chặn mọi `undefined`/giá trị sai.

---

**Kết luận:** **Phase 6.13 hoàn tất và ĐẠT mọi kiểm thử local.** Đã dừng để chờ đánh giá; không deploy production.

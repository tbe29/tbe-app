# MyLife — Phase AI-4.3 Implementation Report
## Quest Approval & Task Integration (Local-Only + Atomic Batch Commit)

- **Workspace:** `D:\MyLife`
- **Phase:** `AI-4.3` — Quest Approval & Task Integration (**LOCAL ONLY**)
- **Date:** `2026-12-12`
- **Outcome:** **COMPLETED (Backend + Repository + Service + Tests + Settings UI)** — toàn bộ kiểm tra lint, `tsc -b`, `vite build`, bundle isolation, `ai-gateway typecheck`, và `12/12` Vitest files (`62/62` tests) **PASS**; chưa chạy kiểm thử click trình duyệt thực tế cho màn Settings mới (ghi rõ ở mục 11).
- **Cloud / Gemini / Production Cost:** **0 VND** (không deploy Netlify, không tạo tài nguyên Cloudflare, không gọi Gemini API).

---

## 1. Files đã tạo và chỉnh sửa

### Files tạo mới
1. [questIds.ts](file:///d:/MyLife/src/domain/quest/questIds.ts) — Hàm dẫn xuất ID tất định full 64-hex SHA-256 (`deriveQuestIdFromProposalId` → `qst_<64hex>`, `deriveTaskIdFromProposalId` → `tsk_q_<64hex>`) và chuẩn hóa deadline (`normalizeQuestDeadlineToTaskDueDate` cho C7).
2. [questApprovalService.ts](file:///d:/MyLife/src/features/quest/questApprovalService.ts) — `acceptQuestProposalRecord`, `editAndAcceptQuestProposalRecord`, `inspectQuestApprovalState`, `listAcceptedQuestsWithEnvelopeMeta`, `QuestApprovalConflictError`.
3. [QuestApprovalSection.tsx](file:///d:/MyLife/src/features/quest/QuestApprovalSection.tsx) — Giao diện duyệt đề xuất Quest trong `Settings > Dữ liệu & Modules > Đề xuất Quest` (xem chi tiết & tiêu chí, Accept, Edit draft, Edit & Accept, Defer, Reopen, Reject, session-lock guard C3).
4. [phase-ai4.3-quest-approval.test.ts](file:///d:/MyLife/tests/phase-ai4.3-quest-approval.test.ts) — Bộ kiểm thử tích hợp + parity + fault-injection bao phủ đầy đủ 19 kịch bản mục 5 trên cả `InMemoryVaultRepository` và `EncryptedRepository (IndexedDB + AES-GCM)`.
5. [AI-4.3-IMPLEMENTATION-REPORT.md](file:///d:/MyLife/docs/AI-4.3-IMPLEMENTATION-REPORT.md) — Báo cáo hoàn thành phase AI-4.3 này.

### Files chỉnh sửa
1. [mutationErrors.ts](file:///d:/MyLife/src/services/storage/mutationErrors.ts) — Bổ sung `MutationConflictCode` (`ALREADY_EXISTS`, `ENVELOPE_CONFLICT`, `GENERATION_MISMATCH`, `MISSING_RECORD`, `MODULE_MISMATCH`) và trường tùy chọn `readonly code` trên `MutationConflictError`.
2. [mutationGuard.ts](file:///d:/MyLife/src/features/mutationGuard.ts) — Export thêm `type MutationConflictCode`.
3. [vaultRepository.ts](file:///d:/MyLife/src/services/storage/vaultRepository.ts) — Bổ sung hợp đồng `commitEncryptedMutationBatch(params: EncryptedMutationBatchParams)`.
4. [encryptedRepository.ts](file:///d:/MyLife/src/services/storage/encryptedRepository.ts) — Triển khai `BatchUpdateEnvelopeEntry`, `EncryptedMutationBatchParams`, `validateEncryptedMutationBatchParams`, và `EncryptedRepository.commitEncryptedMutationBatch()` trong 1 IndexedDB `readwrite` transaction `[STORE_META, STORE_RECORDS]`.
5. [inMemoryRepository.ts](file:///d:/MyLife/src/testFixtures/inMemoryRepository.ts) — Triển khai `InMemoryVaultRepository.commitEncryptedMutationBatch()` theo quy trình check-all-before-mutate đồng bộ (0 `await`, parity C4 với IndexedDB).
6. [index.ts](file:///d:/MyLife/src/domain/quest/index.ts) — Re-export `./questIds`.
7. [settingsConstants.ts](file:///d:/MyLife/src/features/settings/settingsConstants.ts) — Bổ sung `'quests'` vào `SettingsModuleId`.
8. [SettingsSection.tsx](file:///d:/MyLife/src/features/settings/SettingsSection.tsx) — Đăng ký `{ id: 'quests', label: 'Đề xuất Quest' }` trong nhóm `Dữ liệu & Modules` và render `<QuestApprovalSection />`.

---

## 2. Cách triển khai Atomic Batch (`commitEncryptedMutationBatch`)

- **Tách biệt hoàn toàn khỏi `commitFinanceMutation()` (C1):** Không chạm và không dùng lại `commitFinanceMutation()`. Tạo mới `commitEncryptedMutationBatch()` hỗ trợ đa module (`'quests'` + `'tasks'`) với các quy tắc:
  1. `expectedGeneration` là tham số bắt buộc (`>= 1`), kiểm tra trước ở `validateEncryptedMutationBatchParams()` và kiểm tra lại nguyên tử bên trong `readVaultMetadataInTx(metaStore, ...)` (`meta.activeGeneration === params.expectedGeneration`).
  2. Toàn bộ `AES-256-GCM` `encryptRecord()` chạy bất đồng bộ **trước khi** mở IndexedDB transaction.
  3. Bên trong 1 transaction `[STORE_META, STORE_RECORDS]` (`readwrite`), **tất cả các phép kiểm tra precondition (`updates` và `creates`) đều chạy xong trước khi thực hiện `put`/`add`**. Nếu bất kỳ điều kiện nào lỗi, gọi `tx.abort()` cuộn ngược toàn bộ transaction (0 thay đổi một phần, `meta.currentRevision` không đổi).
- **Parity trên `InMemoryVaultRepository` (C4):** Dùng chung `validateEncryptedMutationBatchParams(params)` tại [inMemoryRepository.ts](file:///d:/MyLife/src/testFixtures/inMemoryRepository.ts), đọc kiểm tra hết `updates`, `creates` và `nextMeta` rồi mới đồng loạt cập nhật `this.envelopes` và `this.vaultMeta` với **0 `await`** xen giữa.

---

## 3. Cách CAS và Session Guard hoạt động

- **Per-record CAS bắt buộc (C2):**
  - Mọi phần tử trong `updates` bắt buộc truyền `expectedEnvelopeUpdatedAt` (non-optional) và phải khớp `existing.updatedAt` + `existing.module === envelope.module` trong transaction; sai lệch trả `MutationConflictError` với `code = 'ENVELOPE_CONFLICT'` (`'MISSING_RECORD'` hoặc `'MODULE_MISMATCH'` tương ứng).
  - Mọi phần tử trong `creates` kiểm tra `recordsStore.get([meta.activeGeneration, id]) === undefined`; nếu đã có bản ghi dù ở module nào trong cùng store `'records'` trả `MutationConflictError` với `code = 'ALREADY_EXISTS'`.
  - Lệch `meta.activeGeneration` trả `MutationConflictError` với `code = 'GENERATION_MISMATCH'`.
- **Vault Session Guard sau WebCrypto (C3):**
  - Trong `questApprovalService.ts`, ngay sau `await Promise.all([encryptRecord(...), encryptRecord(...), encryptRecord(...)])` và trước khi gọi `commitEncryptedMutationBatch()`, `assertSessionStillActive()` kiểm tra `abortSignal?.aborted`, `assertSessionActiveBeforeCommit?.()`, và `vaultKey`. Trong `QuestApprovalSection.tsx`, `sessionEpochRef`, `mountedRef`, `vaultRef`, và `AbortController` hủy thao tác ngay nếu Vault khóa hoặc đổi thế hệ giữa lúc mã hóa.
- **Bảo vệ phân quyền User-only & Dữ liệu cấm:**
  - `acceptQuestProposalRecord()` từ chối mọi `actor !== 'user'` (`AUTO_ACCEPT_FORBIDDEN`) và tái sử dụng `editQuestProposal()` + `acceptQuestProposal()` chặn Finance/Journal + chặn AI tự duyệt + không ghi `xp_ledger`/`rpg_profile` tại thời điểm Accept.

---

## 4. Cách xử lý Idempotency

- **Full 256-bit Deterministic IDs (C5):**
  - `questId = 'qst_' + sha256HexSync('mylife:quest:v1:' + proposalId)` (68 ký tự `<= 120` của `validateStoredQuestEntityPayload`).
  - `linkedTaskId = 'tsk_q_' + sha256HexSync('mylife:task:v1:' + proposalId)` (70 ký tự `<= 100` của `validateTaskItem`).
  - Tách biệt hoàn toàn khỏi `tsk_<UUIDv4>` của Task cũ; cùng `proposalId` không thể tạo 2 `Quest` hoặc 2 `TaskItem` vì khóa chính `['generation', 'id']` của `STORE_RECORDS`.
- **Xác minh replay khi trùng / Concurrent `Promise.all` / Edit khác:**
  - Nếu `Proposal` đã ở `'accepted'`, `Quest` tồn tại khớp `sourceProposalId === proposalId && linkedTaskId === expectedTaskId`, và `TaskItem` tồn tại khớp `module === 'tasks'`: trả `{ ..., alreadyAccepted: true }` **khi và chỉ khi** không có `editPatch` mâu thuẫn với bản đã lưu (nếu khác trả `QuestApprovalConflictError('ALREADY_ACCEPTED_DIFFERENT_EDIT')`).
  - Khi `Task` ID trùng nhưng thiếu bằng chứng (`Proposal` chưa `accepted`, sai `module`, hoặc `Quest` không khớp), trả `QuestApprovalConflictError('LINKED_RECORD_CONFLICT')` và giữ nguyên bản ghi hiện có.

---

## 5. Cách phục hồi sau Crash & Trường hợp mơ hồ (C6)

- **`inspectQuestApprovalState()` là read-only hoàn toàn:** không tự động tạo hoặc tự động xóa bất kỳ bản ghi nào.
  1. **Atomic transaction đã commit nhưng mất response / crash + reload:** Đủ cả 3 bản ghi (`Proposal='accepted'`, `Quest` khớp `sourceProposalId`/`linkedTaskId`, `TaskItem` hợp lệ) → `ACCEPTED_COMPLETE`; retry với snapshot cũ nhận diện chính xác và trả `alreadyAccepted: true` mà không tạo Task thứ 2.
  2. **Transaction chưa commit và bị abort:** `Proposal` giữ nguyên trạng thái trước đó, 0 `Quest`, 0 `TaskItem`, `currentRevision` không đổi.
  3. **Proposal `accepted` + `Quest` còn nhưng `Task` không còn (user đã xóa ở `TaskSection` hoặc thiếu trong backup):** Phân loại `ACCEPTED_TASK_MISSING` với `recoveryCode = 'NEEDS_MANUAL_RECOVERY'`; **tuyệt đối không tự tạo lại Task**.
  4. **Proposal `accepted` nhưng thiếu `Quest` (backup/restore không đầy đủ):** Trả `NEEDS_MANUAL_RECOVERY`, giữ nguyên dữ liệu hiện có.
  5. **Task cũ hoặc bản ghi khác trùng ID `tsk_q_<hash>` khi Proposal chưa `accepted`:** Trả `LINKED_RECORD_CONFLICT`, giữ nguyên bản ghi hiện có, không ghi đè hoặc xóa.

---

## 6. Kết quả kiểm thử chi tiết (19/19 tiêu chí trong `phase-ai4.3-quest-approval.test.ts`)

| Nhóm kiểm thử | Kết quả trên `InMemoryVaultRepository` & `EncryptedRepository(IDB)` |
|---|---|
| `1-2 & 17-18`: Happy path Accept, Edit+Accept 1 tx, full 64-hex ID (`68`/`70` chars), C7 deadline ISO → `YYYY-MM-DD`, 0 XP | **PASS** |
| `3 & 4`: Duplicate Accept tuần tự (`alreadyAccepted: true`), Concurrent `Promise.all` (1 winner + 1 replay, 1 Task), `ALREADY_ACCEPTED_DIFFERENT_EDIT` | **PASS** |
| `4 & 12`: Pre-existing colliding Task ID với metadata sai → `LINKED_RECORD_CONFLICT`, giữ nguyên Task cũ & Proposal `pending_approval` | **PASS** |
| `5, 6, 7 & 8`: CAS `ENVELOPE_CONFLICT`, mid-WebCrypto Vault Lock `SESSION_INVALIDATED`, fault-injection abort batch + atomic rollback `ALREADY_EXISTS`, Passphrase change `GENERATION_MISMATCH` | **PASS** |
| `9, 10, 11 & 19`: Lost response sau commit → reload DB & retry idempotent; `deleteTask` không bị resurrect (`ACCEPTED_TASK_MISSING` / `NEEDS_MANUAL_RECOVERY`); thiếu `Quest` → `NEEDS_MANUAL_RECOVERY`; parity InMemory == IDB | **PASS** |
| `13, 14, 15 & 16`: Bảo toàn Legacy Tasks (`updateTask` bình thường), Backup/Restore `.mylife.json` toàn Vault (`tasks`, `goals`, `habits`, `journal`, `quests`), chặn AI Auto-Accept (`AUTO_ACCEPT_FORBIDDEN`), chặn Finance/Journal payload | **PASS** |

---

## 7. Regression, Build & Isolation

| Hạng mục | Lệnh chạy sau chỉnh sửa cuối | Kết quả thực tế |
|---|---|---|
| Root ESLint | `npm.cmd run lint` | **PASS** (0 errors, 0 warnings) |
| Root TypeScript + Vite Build | `npx.cmd tsc -b && npm.cmd run build` | **PASS** (`83 modules transformed`; `dist/assets/index-CKriijhB.js` `516.80 kB`, `dist/sw.js` `3.33 kB`) |
| Root Full Vitest Suite | `npm.cmd test` (`vitest run`) | **PASS — 12/12 files, 62/62 tests PASS** *(so với baseline 11 files / 56 tests trước AI-4.3: toàn bộ 11 files cũ gồm CAS, Generation Guard, Home Undo, PWA/SW, Phase 4 Finance/Backup/Modules, AI-2.1, AI-4.1, AI-4.2 đều giữ nguyên PASS, cộng thêm 6/6 test blocks AI-4.3)* |
| Production Bundle Isolation | Quét `dist/assets/*.js` | **PASS — `BUNDLE_LEAKS=0`** (0 vết `GEMINI_API_KEY`, `CLOUD_DATA_KEK`, `GATEWAY_JWT_SECRET`, `InMemoryVaultRepository`, `testFixtures`, `syntheticFixtures`, `AI_CLOUD_WORKSPACE_ENABLED`) |
| Gateway TypeScript Check | `Set-Location D:\MyLife\ai-gateway; npm.cmd run typecheck` (`tsc --noEmit`) | **PASS** (exit code 0) |

---

## 8. Xác nhận Task cũ & Backup/Restore

- **Task cũ (`TaskItem`):** Giữ nguyên đúng 7 trường trong `src/types/models.ts` và `validateTaskItem()` trong `src/services/validation/validators.ts`. Không thêm trường mới vào `TaskItem`, không migrate, không đổi `TASK_SCHEMA_VERSION = 1`. Các thao tác trên `TaskSection` và `DashboardSection` (`HOME_UNDO`) hoạt động bình thường cho cả Task cũ (`tsk_<uuid>`) lẫn Task từ Quest (`tsk_q_<64hex>`).
- **Backup/Restore (`.mylife.json`):** Định dạng backup giữ nguyên. Đã kiểm thử thực tế xuất backup Vault chứa đồng thời Task cũ + Goal + Habit + Journal + Pending Proposal + Accepted Proposal + Quest + Quest Task và khôi phục sang thế hệ mới (`gen 1 -> gen 2`) thành công trên cả `InMemoryVaultRepository` và `EncryptedRepository`.

---

## 9. Xác nhận ranh giới bảo toàn

- **Không thay đổi ngoài phạm vi:** `db.ts` (`MYLIFE_DB_NAME = 'mylife_db'`, `MYLIFE_DB_VERSION = 1`, stores `'meta'` & `'records'`), `cryptoService.ts` (`AES-256-GCM`, `PBKDF2`, IV, AAD), `backupService.ts`, `financeService.ts`, `FinanceSection.tsx`, `journalService.ts`, `GoogleCalendarSection.tsx`, `DashboardSection.tsx`, `TaskSection.tsx`, `AI_CLOUD_WORKSPACE_ENABLED = false`, `ai-gateway/`.
- **Không deploy production / Không dữ liệu thật.**

---

## 10. Chi phí thực tế

- **0 VND** (toàn bộ chạy local với Vitest + fake-indexeddb + Web Crypto API).

---

## 11. Những phần còn thiếu hoặc giới hạn

1. **Chưa có runtime browser click-test riêng cho `QuestApprovalSection` trên Chromium/iPhone Safari:** `QuestApprovalSection.tsx` đã qua kiểm tra ESLint, `tsc -b`, Vite bundle và tái sử dụng toàn bộ lớp CSS 44px sẵn có của `TaskSection`, nhưng do bộ test dự án chạy trong môi trường Node + Vitest (không có `@testing-library/react` hay Playwright UI spec cho component này), thao tác click thực tế trên trình duyệt chưa được chạy trong đợt này.
2. **Chưa kết nối Sync Cloud (`aiSync`) / AI-4.4 (Start/Complete Quest & XP Persistence) / UI `DashboardSection`:** Đúng giới hạn phạm vi AI-4.3 (chỉ xử lý Proposal Approval & tạo Task liên kết; chưa nối hoàn thành Quest sang `xp_ledger`/`rpg_profile` ở AI-4.4 và chưa thêm thẻ Quest vào Home ở AI-4.5).

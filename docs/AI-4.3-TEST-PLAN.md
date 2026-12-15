# MyLife — Phase AI-4.3: Test Plan & Verification Matrix

- **Document ID:** `AI-4.3-TEST-PLAN`
- **Status:** Design Audit (DESIGN-ONLY — chuẩn bị cho giai đoạn Implement AI-4.3)
- **Môi trường kiểm thử mục tiêu:** Vitest + `InMemoryVaultRepository` + `EncryptedRepository` (fake-indexeddb / WebCrypto `AES-256-GCM`) — **0 VND, hoàn toàn local với dữ liệu tổng hợp (synthetic fixtures)**.

---

## 1. Chiến lược kiểm thử

Bộ test tương lai cho AI-4.3 (`tests/phase-ai4.3-quest-approval.test.ts`) phải kiểm chứng **cả hai khía cạnh**:

1. **Chạy trực tiếp trên `EncryptedRepository` (IndexedDB thật giả lập) và `InMemoryVaultRepository`:**
   - Xác nhận transaction nguyên tử `commitEncryptedMutationBatch()` đạt hành vi tương đương 100% giữa InMemory và IndexedDB.
   - Xác nhận AAD, AES-GCM, CAS (`expectedEnvelopeUpdatedAt`), Generation Guard (`expectedGeneration`), Backup/Restore `.mylife.json`, và tương thích Task cũ.
2. **Chạy trên Fault-Injected / Non-Atomic Repository Wrapper (Test Harness riêng trong test file):**
   - Dùng một wrapper bọc `VaultRepository` (chỉ nằm trong test) để cố tình tiêm lỗi ngắt giữa chừng (abort sau step 1, abort sau step 2, timeout/lost response, stale snapshot) nhằm xác minh cả kịch bản **rollback nguyên tử** của Atomic Batch lẫn **recovery / idempotency** với Deterministic IDs.

---

## 2. Ma trận 13 kịch bản kiểm thử bắt buộc

| # | Kịch bản kiểm thử | Điều kiện đầu (Preconditions) | Cách kích hoạt / Tiêm lỗi | Kỳ vọng DB (`quests` & `tasks`) | Kết quả / Mã lỗi kỳ vọng |
|---|---|---|---|---|---|
| **T1** | **Accept happy path** (`pending_approval` → `accepted`) | 1 `QuestProposal` ở `pending_approval`, `expiresAt` tương lai, Vault unlocked ở `gen = 1`. | User gọi `acceptQuestProposalRecord({ actor: 'user', expectedGeneration: 1, ... })`. | `QuestProposal.status === 'accepted'`; có đúng **1** `Quest` (`linkedTaskId = tsk_q_...`, `sourceProposalId`); có đúng **1** `TaskItem` (`id = linkedTaskId`, chỉ 7 trường chuẩn). | Trả về `{ accepted: true, deduplicated: false, quest, task }`; `xp_ledger` không đổi (0 XP cộng thêm). |
| **T2** | **Edit + Accept trong 1 thao tác** | Proposal ở `pending_approval`, `estMinutes = 30`, `difficulty = 'normal'`. | Gọi `editAndAcceptQuestProposalRecord` đổi `title`, `estMinutes = 60`, `difficulty = 'hard'`. | `QuestProposal` có 2 transition liên tiếp (`-> edited -> accepted`); `Quest.reward` phản ánh mức đã tính lại (`hard`, `60p`); `TaskItem` mang `title` mới. Chỉ 1 Task. | Trả về thành công; nếu patch vi phạm độ dài/cấm Finance thì không bản ghi nào được cập nhật. |
| **T3** | **Double Accept liên tiếp (Sequential Idempotency)** | Proposal đã Accept thành công ở T1 (`status = 'accepted'`). | Gọi lại `acceptQuestProposalRecord` với cùng `proposalId`. | Không tạo `TaskItem` thứ 2; vẫn chỉ có đúng 1 `Quest` và 1 `TaskItem`. | Trả về idempotent `{ alreadyAccepted: true, quest, task }` (hoặc conflict an toàn nếu kèm patch sửa mới khác trước). |
| **T4** | **2 Accept đồng thời (`Promise.all` Double-Click / 2 Tabs)** | Proposal ở `pending_approval` (`updatedAt = T0`). | Gọi `Promise.all([accept(snapshotT0), accept(snapshotT0)])` trên cùng `EncryptedRepository`. | Đúng **1** `Quest` và **1** `TaskItem` tồn tại trong `STORE_RECORDS`; `Proposal.status === 'accepted'`. | 1 nhánh thành công mới (`alreadyAccepted: false`), nhánh còn lại chặn CAS hoặc trả về kết quả replay an toàn mà không ghi đè/nhân đôi. |
| **T5** | **Accept bị từ chối khi AI/system giả danh** | Proposal ở `pending_approval`. | Gọi domain `acceptQuestProposal({ actor: 'ai' as any })` hoặc payload cố giả trạng thái `accepted` qua `stageQuestProposal()`. | `STORE_RECORDS` giữ nguyên `pending_approval`; không có `Quest` hay `TaskItem`. | Ném `QuestLifecycleError('AUTO_ACCEPT_FORBIDDEN')` / `'APPROVAL_NOT_ENABLED_IN_STAGING'`. |
| **T6** | **Reject / Defer / Expired / Cancelled đều không thể Accept** | 4 Proposal tương ứng ở `rejected`, `deferred`, `expired` (hoặc `pending_approval` nhưng `expiresAt <= nowIso`), `cancelled`. | Gọi `acceptQuestProposalRecord` lên từng Proposal. | Không có `Quest` hay `TaskItem` nào được tạo cho cả 4 trường hợp. | Ném `QuestLifecycleError('PROPOSAL_EXPIRED' \| 'INVALID_TRANSITION')`. `deferred` bắt buộc reopen về `pending_approval` trước. |
| **T7** | **Crash / Abort giữa chừng (Atomic Rollback Verification)** | Proposal ở `pending_approval`. Dùng fault-injected `EncryptedRepository` ép lỗi ngay khi ghi phần tử thứ 2 hoặc thứ 3 trong batch. | Bắn lỗi giả lập I/O / QuotaExceeded ở giữa transaction `commitEncryptedMutationBatch`. | `Proposal` **vẫn còn nguyên ở `pending_approval`**, **0 `Quest`** mới, **0 `TaskItem`** mới, `meta.currentRevision` không tăng. | Ném lỗi Storage/Abort rõ ràng; DB nguyên vẹn 100% (all-or-nothing). |
| **T8** | **Chế độ Saga Fault Recovery (Crash sau Task / trước finalize Proposal)** | Giả lập non-atomic adapter (Tạo `Task(tsk_q_...)` xong rồi ngắt kết nối trước khi ghi `Quest` & `Proposal -> accepted`). | Chạy `reconcileInterruptedApprovals()` hoặc retry `acceptQuestProposalRecord(proposalId)`. | Vẫn chỉ có **đúng 1** `Task(tsk_q_...)` (không tạo thêm Task thứ 2); `Quest` và `Proposal('accepted')` được hàn gắn đồng bộ. | Recovery hoàn tất sạch sẽ; số Task trong `tasks` = 1. |
| **T9** | **CAS Conflict khi Proposal đổi trước (Edited / Rejected / Deferred từ tab khác)** | Tab A giữ `expectedEnvelopeUpdatedAt = T0`. Tab B đã gọi `rejectQuestProposalRecord()` hoặc `editStagedQuestProposal()` nâng version lên `T1`. | Tab A bấm Accept dùng snapshot `T0`. | Proposal giữ quyết định mới của Tab B (`rejected` hoặc bản `edited`); **0 `TaskItem`** được tạo từ Tab A. | Ném `MutationConflictError` (hoặc `PROPOSAL_STATE_CHANGED`); Tab A không thể ghi đè Tab B. |
| **T10** | **Generation Guard khi đổi Passphrase hoặc Restore (`gen 1 -> gen 2`)** | Session A mở ở `expectedGeneration = 1`. Tab B thực hiện `changeVaultPassphrase()` nâng `activeGeneration` lên `2`. | Session A cố gọi `acceptQuestProposalRecord({ expectedGeneration: 1 })`. | `STORE_RECORDS` của `gen 2` **không** có `Quest`/`Task` bị mã hóa bằng khóa `gen 1`; `Proposal` ở `gen 2` giữ nguyên `pending_approval`. | Ném `MutationConflictError('GENERATION_MISMATCH')`. |
| **T11** | **Vault Lock giữa thao tác** | User bấm Accept trong lúc `VaultContext` chuyển sang Locked (`vaultKey = null` / `sessionEpoch` đổi). | Kiểm tra guard phiên trước/sau bước WebCrypto hoặc unmount hook. | Không phát sinh ghi dở dang vào IndexedDB; không rò rỉ state sang phiên sau mở lại. | Hủy thao tác an toàn trước commit, không lỗi unhandled rejection. |
| **T12** | **Bảo toàn Legacy Tasks, Home Undo & Backup/Restore** | Vault đang có sẵn 3 Task cũ do user tự tạo (không liên kết Quest, 1 task hoàn thành, 1 task chưa), cộng với 1 Quest vừa Accept ở T1. | (a) Tick hoàn thành & Undo 1 Task cũ và Task từ Quest qua `taskService.updateTask()`.<br>(b) Chạy `exportEncryptedBackup()` + `prepareBackupRestoreFromText()` sang `gen 2`. | Cả Task cũ lẫn Task từ Quest hoạt động bình thường với `validateTaskItem()` (đúng 7 trường); `Quest` và `Proposal('accepted')` giữ nguyên liên kết `linkedTaskId` sau Restore. | Backup & Restore PASS 100%; `TaskItem` cũ không cần migrate; không lỗi validator. |
| **T13** | **Khóa biên bảo mật (Security Boundary & 0 Side-Effect Check)** | Chạy Accept cho Study/TFT/Life Quest trong Vault có dữ liệu Finance & Journal tổng hợp. | Kiểm tra toàn bộ bản ghi `finance`, `journal`, `xp_ledger` (nếu có), và kiểm tra nội dung `TaskItem.notes` vừa sinh ra. | `finance` và `journal` giữ nguyên 100% checksum/revision; `TaskItem.notes` không chứa mã hệ thống hay dữ liệu tài chính/nhật ký; `xp` chưa được cộng. | Mọi assertion bảo mật PASS; 0 chi phí mạng/Gemini (`0 VND`). |

---

## 3. Tiêu chí nghiệm thu khi triển khai AI-4.3 (Exit Criteria cho giai đoạn code sau này)

1. `npm.cmd run lint` — `0 errors, 0 warnings`.
2. `npx.cmd tsc -b && npm.cmd run build` — Build thành công, production bundle không chứa `InMemoryVaultRepository` hay test fixtures.
3. Toàn bộ test cũ (`AI-4.1`, `AI-4.2`, `AI-4.2.1`, Phase 4–7.1, `AI-1`–`AI-3`) + **13/13** kịch bản test mới của AI-4.3 đều PASS trên cả `InMemoryVaultRepository` và `EncryptedRepository`.
4. Kiểm tra thủ công/tự động Backup `.mylife.json` có chứa `tasks` cũ + `tasks` từ Quest + `quests` (`QuestProposal` + `Quest`) đều export và restore sạch sẽ qua `backupService.ts`.

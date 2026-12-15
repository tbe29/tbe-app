# MyLife — Phase AI-4.3: Quest Approval & Task Integration Design Report

- **Phase:** `AI-4.3` — Quest Approval & Task Integration Design Audit (**DESIGN-ONLY**)
- **Workspace:** `D:\MyLife`
- **Baseline:** `AI-4.1` + `AI-4.2` + `AI-4.2.1`
- **Status:** **HOÀN TẤT THIẾT KẾ** — Không sửa source code, không tạo migration, không thay đổi dữ liệu Vault thật, **0 VND**.

---

## 1. Tài liệu thiết kế đã hoàn thành

1. [AI-4.3-APPROVAL-ARCHITECTURE.md](file:///d:/MyLife/docs/AI-4.3-APPROVAL-ARCHITECTURE.md) — Kết quả khảo sát mã nguồn thực tế, so sánh phương án lưu liên kết & commit liên module, kiến trúc Hybrid Defense-in-Depth, cơ chế Deterministic IDs, Sequence Diagram và ranh giới bảo toàn.
2. [AI-4.3-APPROVAL-STATE-MACHINE.md](file:///d:/MyLife/docs/AI-4.3-APPROVAL-STATE-MACHINE.md) — Sơ đồ trạng thái toàn vòng đời Approval, bảng chuyển trạng thái kèm Guard, luồng *Edit + Accept* trong 1 transaction, và ma trận phân quyền chống AI tự chấp nhận / chống cộng XP sớm.
3. [AI-4.3-IDEMPOTENCY-AND-RECOVERY.md](file:///d:/MyLife/docs/AI-4.3-IDEMPOTENCY-AND-RECOVERY.md) — Hợp đồng Idempotency 2 tầng, cơ chế transaction nguyên tử ngoài WebCrypto, phân tích đủ **8 kịch bản lỗi** và thuật toán Reconciliation.
4. [AI-4.3-TEST-PLAN.md](file:///d:/MyLife/docs/AI-4.3-TEST-PLAN.md) — Ma trận **13 kịch bản kiểm thử** trên cả `InMemoryVaultRepository`, `EncryptedRepository`, và Fault-Injected Repository Wrapper cùng tiêu chí nghiệm thu.

---

## 2. Phương án kiến trúc được chọn

### Quyết định chính: **Keep `TaskItem` Unchanged + Deterministic IDs + Atomic Multi-Record CAS Batch (cộng Reconciliation dự phòng)**

1. **Giữ nguyên 100% `TaskItem` và `validateTaskItem()` (Option L1):**
   - Trong `src/services/validation/validators.ts`, `validateTaskItem()` đang áp dụng whitelist chặt (`assertOnlyAllowedKeys`) cho đúng 7 trường: `id`, `title`, `notes`, `dueDate`, `completed`, `createdAt`, `updatedAt`.
   - Mọi metadata liên kết (`sourceProposalId`, `linkedTaskId`, `criteriaHash`, `inputVersion`, `source`, `reward`, `acceptedAt`) được lưu trọn vẹn trong thực thể `Quest` thuộc module `'quests'` (vốn đã được định nghĩa ở `AI-4.1` và đã được `validateStoredQuestsModuleRecord()` ở `AI-4.2.1` hỗ trợ đọc/validate/backup đầy đủ).
2. **ID tất định cho `Quest` và `TaskItem` (`deriveQuestIdFromProposalId`, `deriveTaskIdFromProposalId`):**
   - Dùng `sha256HexSync` dẫn xuất khóa `qst_<hash>` và `tsk_q_<hash>` từ `proposalId`.
   - Khóa chính `['generation', 'id']` của `STORE_RECORDS` bảo đảm **một `proposalId` tối đa chỉ sinh 1 `Quest` và 1 `TaskItem`**, chống trùng lặp cả khi double-click, retry mất phản hồi hay đồng bộ 2 thiết bị trong tương lai.
3. **Commit nguyên tử 3 bản ghi trong 1 transaction IndexedDB (`commitEncryptedMutationBatch` — Option P1):**
   - Tái sử dụng đúng pattern đã kiểm chứng ở `commitFinanceMutation()` trong `src/services/storage/encryptedRepository.ts`: toàn bộ WebCrypto `AES-256-GCM` thực hiện **trước khi** mở transaction; sau đó mở **1** `readwrite` transaction trên `[STORE_META, STORE_RECORDS]` để kiểm tra `meta.activeGeneration === expectedGeneration`, kiểm tra CAS `expectedEnvelopeUpdatedAt` trên `QuestProposal`, kiểm tra chưa tồn tại cho `Quest` & `TaskItem`, rồi ghi đồng thời cả 3 envelope (tăng `meta.currentRevision`).
   - Điều này loại bỏ hoàn toàn trạng thái nửa vời tại local IndexedDB. Đồng thời, thiết kế vẫn định nghĩa sẵn giao thức `reconcileInterruptedApprovals()` để bao phủ tình huống fault-injection non-atomic và khôi phục dữ liệu bất thường.

---

## 3. Các phương án đã cân nhắc và lý do loại bỏ

| Phương án đã xét | Lý do loại |
|---|---|
| **Ghi tuần tự 3 lệnh rời (`createTask` → `createQuest` → `updateProposal`)** | Để hở cửa sổ lỗi (race condition, crash, tab-close, CAS conflict giữa bước) tạo Task mồ côi không gắn Proposal hoặc đẻ Task thứ 2 khi retry bằng `generateTaskId()` ngẫu nhiên. |
| **Mở rộng trực tiếp `TaskItem` thêm `questLink` / `questMeta`** | Làm thay đổi whitelist trong `validateTaskItem()`, buộc chỉnh model core của `tasks`, tăng rủi ro cho task cũ, `TaskSection`, `DashboardSection` và tương thích backup cũ trong khi `Quest.linkedTaskId` + deterministic ID đã đủ thông tin liên kết 1-1. |
| **Gắn tag kỹ thuật vào `TaskItem.notes` (như `[quest:id]`)** | Dễ bị user sửa/xóa nhầm khi biên tập Task và gây lộ nội dung kỹ thuật trên màn hình nhỏ iPhone. |
| **Chỉ dùng Two-Phase Saga (`Option P2`) mà bỏ qua Atomic Multi-Record Transaction của IndexedDB** | Vì `'quests'` và `'tasks'` thực tế nằm chung trong một object store `STORE_RECORDS` của `MYLIFE_DB_NAME`, không tận dụng transaction `[STORE_META, STORE_RECORDS]` sẽ tự tạo thêm độ phức tạp rollback không cần thiết ở local, trong khi pattern `commitFinanceMutation` đã sẵn có ngay trong `encryptedRepository.ts`. |

---

## 4. Câu trả lời trực tiếp cho các câu hỏi trọng tâm

1. **Có cần thay đổi IndexedDB schema không?**
   - **KHÔNG.** `MYLIFE_DB_NAME = 'mylife_db'` và `MYLIFE_DB_VERSION = 1`, cùng 2 object store `'meta'` (`STORE_META`) và `'records'` (`STORE_RECORDS`) giữ nguyên 100%. Không có migration IndexedDB nào.
2. **Task cũ của người dùng có bị ảnh hưởng không?**
   - **KHÔNG.** Tất cả Task cũ (`tsk_<uuid>`) không đổi cấu trúc, không cần migrate dữ liệu, tiếp tục hoạt động bình thường qua `taskService.ts`, `TaskSection.tsx`, `DashboardSection.tsx`, `homeUndoService.ts` (Home Undo 7 giây) và `backupService.ts`. Khi hoàn thành một Task tạo từ Quest ở AI-4.3, `taskService.updateTask()` cũng hoạt động y hệt task thường (chưa tự cộng XP để chờ AI-4.4).
3. **Thay đổi nào với Encryption & Backup Format?**
   - **KHÔNG.** Thuật toán `AES-256-GCM`, `PBKDF2`, IV, AAD và định dạng `.mylife.json` giữ nguyên hoàn toàn.

---

## 5. Danh sách file dự kiến sẽ sửa / tạo ở bước triển khai AI-4.3 (Future Implementation)

*Lưu ý: Ở phase Design Audit hiện tại chưa có file source code nào bị sửa.*

1. **Chỉnh sửa nhỏ & an toàn (tầng Storage Repository):**
   - `src/services/storage/vaultRepository.ts` — Bổ sung kiểu dữ liệu và chữ ký `commitEncryptedMutationBatch()` (tổng quát từ `commitFinanceMutation`, yêu cầu `expectedGeneration`, danh sách `creates` + `updates` có CAS).
   - `src/services/storage/encryptedRepository.ts` — Triển khai `commitEncryptedMutationBatch()` trên 1 transaction `[STORE_META, STORE_RECORDS]`.
   - `src/services/storage/inMemoryRepository.ts` — Triển khai `commitEncryptedMutationBatch()` tương đương ngữ nghĩa all-or-nothing (snapshot & rollback khi conflict).
2. **Tạo mới (tầng Domain/Feature cho Quest Approval):**
   - `src/domain/quest/questIds.ts` (hoặc bổ sung trong `src/domain/quest/`) — `deriveQuestIdFromProposalId()`, `deriveTaskIdFromProposalId()`.
   - `src/features/quest/questApprovalService.ts` — `acceptQuestProposalRecord()`, `editAndAcceptQuestProposalRecord()`, `reconcileInterruptedApprovals()`, khóa UI/idempotency helper. *(Tái sử dụng `acceptQuestProposal` & `editQuestProposal` từ `src/domain/quest/questLifecycle.ts`, `validateTaskItem` từ `src/services/validation/validators.ts`, `TASK_SCHEMA_VERSION` từ `src/features/taskService.ts`).*
3. **Kiểm thử mới:**
   - `tests/phase-ai4.3-quest-approval.test.ts` — Toàn bộ **13 kịch bản** theo `AI-4.3-TEST-PLAN.md` (chạy trên `InMemoryVaultRepository`, `EncryptedRepository`, và test wrapper tiêm lỗi).

---

## 6. Rủi ro còn lại & Cách kiểm soát

| Rủi ro | Mức độ | Cách kiểm soát |
|---|---|---|
| **User xóa `TaskItem` liên kết từ `TaskSection` sau khi đã Accept Quest** | Thấp | Xóa Task không xóa `Quest` trong `'quests'`; khi mở chi tiết Quest (AI-4.5 UI), đối chiếu thấy `linkedTaskId` không còn → hiển thị trạng thái nhẹ nhàng *"Nhiệm vụ công việc đã bị xóa"* kèm tùy chọn tạo lại hoặc hủy Quest. |
| **Hai tab cùng mở trong lúc bấm Accept hoặc vừa đổi passphrase Vault** | Trung bình | Khóa click theo `proposalId` ở UI + `commitEncryptedMutationBatch()` kiểm tra nguyên tử `expectedGeneration` và `expectedEnvelopeUpdatedAt`; nhánh đến sau phát hiện đã `accepted` cùng `linkedTaskId` sẽ trả kết quả idempotent hoặc báo xung đột an toàn nếu bản nháp vừa bị sửa. |
| **User bấm hoàn thành `TaskItem` trên Home trước khi có AI-4.4** | Thấp | Trong AI-4.3, tích `TaskItem` chỉ lưu trạng thái task như bình thường (có Home Undo 7s); **không** cộng XP cho tới khi AI-4.4 (XP/Level Persistence & Verified Completion) được duyệt và triển khai. |
| **Xung đột Accept trên 2 thiết bị offline trong tương lai** | Trung bình | Khóa `questId` và `linkedTaskId` tất định theo `proposalId` ngay từ AI-4.3 để không bao giờ nhân đôi Task khi merge về sau; quy tắc merge cuối do Sync Engine xử lý theo CAS revision. |

---

## 7. Chi phí & Trạng thái dừng

- **Chi phí Cloud / API phát sinh:** **0 VND**.
- **Trạng thái hiện tại:** Đã hoàn tất toàn bộ hồ sơ thiết kế **AI-4.3**. Dừng tại đây theo đúng quy tắc **DESIGN-ONLY**, chờ đánh giá trước khi phê duyệt bước triển khai code.

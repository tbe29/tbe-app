# MyLife — Phase AI-4.3: Quest Approval & Task Integration Architecture

- **Document ID:** `AI-4.3-APPROVAL-ARCHITECTURE`
- **Status:** Design Audit (DESIGN-ONLY — chưa sửa source code)
- **Baseline:** `AI-4.1` (Domain Foundation) + `AI-4.2` (Proposal Staging) + `AI-4.2.1` (Stored Validation Correction)
- **Budget / Cost:** `0 VND` (Local Vault IndexedDB + In-Memory Tests; không Cloud/Gemini)

---

## 1. Khảo sát codebase hiện tại (Verified Findings)

Mọi nhận định kiến trúc dưới đây được đối chiếu trực tiếp từ mã nguồn thực tế trong `D:\MyLife`:

| Thành phần | Vị trí thực tế | Cơ chế & Ràng buộc đã xác minh |
|---|---|---|
| **Task Model & Strict Validation** | `src/types/models.ts`, `src/services/validation/validators.ts` (`validateTaskItem`) | `TaskItem` chỉ có đúng **7 trường**: `id`, `title`, `notes?`, `dueDate?`, `completed`, `createdAt`, `updatedAt`. `validateTaskItem()` gọi `assertOnlyAllowedKeys(task, new Set(['id', 'title', 'notes', 'dueDate', 'completed', 'createdAt', 'updatedAt']), 'TaskItem')` — bất kỳ trường lạ nào gắn trực tiếp vào `TaskItem` đều làm lỗi `listTasks()`, `updateTask()`, và `BackupService`. |
| **Task CRUD & Guard** | `src/features/taskService.ts`, `src/features/TaskSection.tsx`, `src/features/DashboardSection.tsx` | `createTask`, `updateTask`, `deleteTask` dùng `TASK_SCHEMA_VERSION = 1`, sinh ID qua `generateTaskId()` (`tsk_<uuid>`). `updateTask` và `deleteTask` bắt buộc `expectedGeneration` (Generation Guard) và `expectedEnvelopeUpdatedAt` (Envelope CAS). `DashboardSection` chạy `HOME_UNDO` qua `homeUndoService.ts`. |
| **IndexedDB Layout** | `src/services/storage/db.ts`, `src/types/models.ts` | `MYLIFE_DB_NAME = 'mylife_db'`, `MYLIFE_DB_VERSION = 1`. Toàn bộ dữ liệu nằm trong **2 object store**: `STORE_META = 'meta'` và `STORE_RECORDS = 'records'` (`keyPath: ['generation', 'id']`, index `by_generation`, `by_generation_module`, `by_updatedAt`). Khóa chính của bản ghi là `[generation, id]` (duy nhất theo `id` trong một `generation`, bất kể `module`). |
| **Repository API & CAS** | `src/services/storage/vaultRepository.ts`, `src/services/storage/encryptedRepository.ts`, `src/services/storage/inMemoryRepository.ts` | Các thao tác chuẩn (`createEncryptedRecord`, `updateEncryptedRecord`, `deleteRecord`) mỗi lần mở 1 transaction `[STORE_META, STORE_RECORDS]` (`readwrite`) cho **1 envelope**. Trong đó `meta.activeGeneration === expectedGeneration` và `existing.updatedAt === expectedEnvelopeUpdatedAt` được kiểm tra nguyên tử trong transaction. Đáng chú ý: `EncryptedRepository` **đã có tiền lệ ghi đa bản ghi nguyên tử** trong 1 transaction (`commitFinanceMutation` cho `module === 'finance'`, `commitVaultPassphraseChange`, `commitGenerationRestore`) bằng cách mã hóa toàn bộ WebCrypto `AES-GCM` trước khi mở IndexedDB transaction. |
| **Quest Staging & Domain** | `src/domain/quest/questTypes.ts`, `questLifecycle.ts`, `questValidation.ts`, `src/features/quest/questProposalService.ts` | `ModuleKey` đã có `'quests'`. `Quest` đã định nghĩa sẵn `id`, `sourceProposalId`, `linkedTaskId?: string`, `source`, `inputVersion`, `criteriaHash`, `normalizedTitleHash`, `acceptedAt`, `reward`. `acceptQuestProposal()` đã kiểm tra `actor === 'user'`, `ALLOWED_QUEST_TRANSITIONS`, và `expiresAt`. `validateStoredQuestsModuleRecord()` trong `validators.ts` đã xác thực cả `QuestProposal` (`proposalId === recordId`) và `Quest` (`id === recordId`) cho đủ 10 lifecycle status hợp lệ. `questProposalService.ts` đang **khóa** chưa cho chuyển sang `accepted` (`APPROVAL_NOT_ENABLED_IN_STAGING`). |
| **Backup / Restore** | `src/services/backup/backupService.ts` | Khi export và `prepareBackupRestoreFromText`, BackupService lặp qua mọi envelope trong `STORE_RECORDS` và gọi `validateRecordPayloadByModule(item.module, item.id, item.data)`. Không cần đổi định dạng `.mylife.json` nếu `tasks` và `quests` tuân thủ validator hiện hành. |

---

## 2. Phân tích vấn đề cốt lõi: Tính nhất quán liên module (`quests` ↔ `tasks`)

Khi người dùng bấm **Chấp nhận (Accept)** một `QuestProposal`, hệ thống cần đạt đồng thời **3 thay đổi dữ liệu**:

1. Cập nhật `QuestProposal` trong module `'quests'`: chuyển trạng thái sang `'accepted'`, ghi `transitionHistory` (`actor: 'user'`).
2. Tạo bản ghi `Quest` (active entity) trong module `'quests'`: lưu `sourceProposalId`, `linkedTaskId`, `criteriaHash`, `inputVersion`, `source`, `reward`, `acceptedAt`.
3. Tạo bản ghi `TaskItem` tương ứng trong module `'tasks'`: giúp nhiệm vụ hiển thị ngay trên **Tasks** và **Home** (`DashboardSection`), đồng thời vẫn giữ nguyên hành vi task thông thường.

### Vì sao không thể dùng 3 lệnh gọi rời rạc ngây thơ?

Nếu `acceptProposal()` chỉ gọi tuần tự:
- `createTask(...)` rồi `createQuest(...)` rồi `updateProposal(...)`

thì bất kỳ lỗi nào ở giữa (CAS conflict từ tab khác, reload trang, iOS Safari suspend tab, Generation đổi do đổi passphrase, hoặc lỗi quota) sẽ để lại **trạng thái mồ côi**:
- `TaskItem` đã xuất hiện trong `'tasks'` nhưng `QuestProposal` vẫn nằm ở `'pending_approval'`, khiến lần bấm Accept kế tiếp tạo **Task thứ 2 trùng lặp**.
- Hoặc `QuestProposal` đã thành `'accepted'` nhưng chưa có `TaskItem` hoặc chưa có `Quest`.

---

## 3. So sánh các phương án kiến trúc (Architectural Options)

### 3.1. Lưu liên kết Quest ↔ Task (TaskItem Protection)

| Phương án | Mô tả | Tác động tới `TaskItem` & Legacy Data | Đánh giá |
|---|---|---|---|
| **Option L1 (KHUYẾN NGHỊ): Keep `TaskItem` Unchanged + Authoritative Link in `Quest` + Deterministic IDs** | Giữ nguyên 100% 7 trường của `TaskItem` và `validateTaskItem()`. Mọi metadata liên kết (`sourceProposalId`, `linkedTaskId`, `source`, `inputVersion`, `criteriaHash`, `acceptedAt`) nằm hoàn toàn trong bản ghi `Quest` (`module = 'quests'`). `linkedTaskId` và `questId` được sinh **tất định (deterministic)** từ `proposalId`. | **0 rủi ro** cho task cũ, `TaskSection`, `DashboardSection`, `homeUndoService`, `validators.ts`, và `BackupService`. Backup/Restore cũ và mới tương thích hai chiều 100%. | **CHỌN** |
| Option L2: Thêm `questLink?` vào `TaskItem` | Mở rộng `TaskItem` thêm object `questLink?: { questId, proposalId, criteriaHash }`, sửa `assertOnlyAllowedKeys` trong `validateTaskItem()`. | Tăng diện tích thay đổi vào `models.ts`, `validators.ts`, UI test fixtures và buộc kiểm tra lại đường Backup/Restore legacy v1/v2. Không mang lại lợi ích nào mà `Quest.linkedTaskId` + deterministic ID chưa giải được. | **LOẠI** |
| Option L3: Nhúng tag kỹ thuật vào `TaskItem.notes` (ví dụ `[quest:...]`) | Dựa vào chuỗi text trong `notes` để nhận diện task thuộc quest. | Dễ bị người dùng sửa/xóa nhầm khi chỉnh sửa `notes` trong `TaskSection`; gây nhiễu giao diện trên iPhone (vi phạm tiêu chí UX không lộ text kỹ thuật). | **LOẠI** |

### 3.2. Cam kết dữ liệu liên module (`quests` + `tasks`)

Vì trong IndexedDB (`db.ts`), cả `'quests'` và `'tasks'` đều nằm chung trong **1 database (`MYLIFE_DB_NAME`)** và **1 object store (`STORE_RECORDS`)**, ta có hai phương án ghi dữ liệu:

| Phương án | Cơ chế | Ưu điểm | Nhược điểm / Giới hạn |
|---|---|---|---|
| **Option P1 (KHUYẾN NGHỊ CHÍNH): Atomic Multi-Record CAS Batch + Deterministic IDs** | Bổ sung 1 phương thức tổng quát mức repository (mô phỏng trực tiếp `commitFinanceMutation` trong `encryptedRepository.ts`), ví dụ `commitEncryptedMutationBatch()`: mã hóa **tất cả** `EncryptedRecordEnvelope` bằng WebCrypto AES-GCM **trước khi** mở IndexedDB transaction, rồi mở **đúng 1** `readwrite` transaction trên `[STORE_META, STORE_RECORDS]` để kiểm tra đồng thời `activeGeneration === expectedGeneration` và CAS precondition từng bản ghi (`expectedEnvelopeUpdatedAt` hoặc `mustNotExist`) rồi ghi nguyên tử cả 3 envelope (`QuestProposal` + `Quest` + `TaskItem`). | **100% Atomic** trong IndexedDB và `InMemoryVaultRepository` (all-or-nothing, không bao giờ có partial commit cục bộ khi mất điện, reload hay CAS conflict). Tái sử dụng đúng pattern đã chứng minh an toàn ở `commitFinanceMutation` (Phase 4–7.1). | Cần bổ sung 1 method trên `VaultRepository`, `EncryptedRepository`, `InMemoryVaultRepository` (tuy vẫn giữ nguyên `MYLIFE_DB_VERSION = 1` và format mã hóa). |
| **Option P2 (DỰ PHÒNG / BỔ TRỢ): Two-Phase Saga + Trạng thái trung gian `accepting` trên API đơn lẻ hiện tại** | Nếu quy định không sửa interface `VaultRepository`, thực hiện chuỗi ghi đơn lẻ: **(1)** Update `QuestProposal` -> `accepting` (gắn `linkedTaskId`/`questId` tất định) → **(2)** Tạo `TaskItem` với ID tất định `deriveTaskIdFromProposalId` (idempotent vì `keyPath: ['generation', 'id']`) → **(3)** Tạo `Quest` với ID tất định `deriveQuestIdFromProposalId` → **(4)** Finalize `QuestProposal` -> `accepted`. Có hàm `reconcilePendingAcceptance()` chạy khi retry hoặc load danh sách. | Không cần sửa `VaultRepository` hoặc `EncryptedRepository`. Chống duplicate tuyệt đối nhờ khóa `[generation, id]`. | Có khoảng thời gian chuyển tiếp giữa các bước; cần logic `reconcile/rollback` khi đọc hoặc retry nếu tab chết giữa chừng. |

### Kết luận kiến trúc chọn (Hybrid Defense-in-Depth)

AI-4.3 chọn **Option L1 + Option P1 làm cơ chế thực thi chính, kết hợp Deterministic IDs và Saga State Recovery của Option P2 làm lớp dự phòng**:

1. **Ở mức Local IndexedDB / InMemoryVaultRepository:** Thực thi `commitEncryptedMutationBatch()` (1 transaction `[STORE_META, STORE_RECORDS]`, WebCrypto trước transaction, kiểm tra Generation Guard + per-record CAS) để việc chuyển `QuestProposal -> accepted`, tạo `Quest(accepted)`, và tạo `TaskItem` diễn ra **nguyên tử (all-or-nothing)** tại local.
2. **Ở mức Domain & Recovery Protocol:** Dù vậy, `questId` và `linkedTaskId` vẫn luôn được tính **tất định** từ `proposalId`, và thiết kế vẫn quy định đầy đủ Saga Idempotency + Recovery (`accepting` semantics / replay reconciliation) nhằm sẵn sàng cho kịch bản fault-injection test, crash giả lập nếu chạy qua non-atomic mock repository, và đồng bộ 2 thiết bị ở tương lai.

---

## 4. Thiết kế ID tất định (Deterministic IDs) & Hợp đồng liên kết

Thay vì dùng UUID ngẫu nhiên (`generateTaskId()`) mỗi lần bấm Accept (vốn sẽ sinh Task trùng nếu caller thử lại hoặc response bị mất), ID của `Quest` và `TaskItem` sinh ra từ Accept được **dẫn xuất tất định 1-1** từ `proposalId`:

```ts
// Ví dụ công thức chuẩn (dùng sha256HexSync đã audit 16KB limit ở AI-4.2)
questId      = 'qst_'   + sha256HexSync('mylife:quest:v1:' + proposalId).slice(0, 28)
linkedTaskId = 'tsk_q_' + sha256HexSync('mylife:task:v1:'  + proposalId).slice(0, 28)
```

**Tính chất bảo đảm:**
- Cùng một `proposalId` **chỉ có duy nhất 1 `questId` và duy nhất 1 `linkedTaskId`** trên toàn bộ lịch sử.
- Không đụng `tsk_<uuid>` của task do người dùng tự tạo (prefix `tsk_q_` tách biệt rõ nhưng vẫn hoàn toàn hợp lệ với `validateTaskItem()` chỉ yêu cầu chuỗi không rỗng).
- Vì `STORE_RECORDS` có `keyPath: ['generation', 'id']`, nếu đã tồn tại `TaskItem` có `id = linkedTaskId`, không thể chèn thêm bản ghi thứ 2; kiểm tra tồn tại trả về đúng bản ghi đã tạo → **chống duplicate Task bằng toán học khóa chính**.

### Bản đồ dữ liệu sau khi Accept thành công

```
+-------------------------------------+       +-------------------------------------+
| module: 'quests'                    |       | module: 'quests'                    |
| id: proposal.proposalId             |       | id: questId (derived from proposal) |
| status: 'accepted'                  |------>| sourceProposalId: proposalId        |
| (transitionHistory + 'accepted')    |       | linkedTaskId: linkedTaskId (derived)  |
+-------------------------------------+       | status: 'accepted'                  |
                                              | criteriaHash, inputVersion, reward  |
                                              | acceptedAt                          |
                                              +------------------+------------------+
                                                                 |
                                                                 | (1-1 deterministic link;
                                                                 |  no extra fields on Task)
                                                                 v
                                              +-------------------------------------+
                                              | module: 'tasks'                     |
                                              | id: linkedTaskId                    |
                                              | title: proposal.title               |
                                              | notes: proposal.description (clean) |
                                              | dueDate: proposal.suggestedDeadline |
                                              | completed: false                    |
                                              | createdAt / updatedAt: nowIso       |
                                              +-------------------------------------+
```

> **Lưu ý về `notes` trên `TaskItem`:** Chỉ map mô tả người dùng đọc được (`proposal.description`, cắt gọn an toàn nếu cần), **không** chèn mã JSON, hash, `[AI]`, hay badge hệ thống thô vào `TaskItem.notes`. UI hiển thị liên kết Quest bằng cách đối chiếu `quest.linkedTaskId === task.id` từ module `'quests'`.

---

## 5. Luồng thành phần & Sequence Diagram

```
User Clicks "Chấp nhận" (hoặc "Lưu sửa & Chấp nhận")
  │
  ▼
[QuestApprovalService (src/features/quest/questApprovalService.ts)]
  ├─ 1. Kiểm tra UI/Domain Invariant:
  │     - actor === 'user' (cấm tuyệt đối AI/system)
  │     - expectedGeneration >= 1 (bắt buộc)
  │     - expectedEnvelopeUpdatedAt & expectedUpdatedAt (bắt buộc)
  ├─ 2. Đọc trạng thái hiện tại trong Vault (quests + candidate linkedTaskId):
  │     - Nếu Proposal đã ở 'accepted' và Quest + Task tương ứng đã tồn tại -> Idempotent Return!
  │     - Nếu phát hiện trạng thái lửng (Saga non-atomic test/recovery) -> Chạy Recovery Path.
  │     - Nếu Proposal là terminal (rejected/expired/cancelled) hoặc quá hạn expiresAt -> Reject rõ ràng.
  ├─ 3. Domain Purity Check (tái sử dụng questLifecycle.ts):
  │     - (Nếu Edit+Accept): editQuestProposal() -> tạo phiên bản 'edited'
  │     - acceptQuestProposal({ proposal, questId, linkedTaskId, actor: 'user', nowIso })
  │     - Tạo bản ghi TaskItem hợp chuẩn validateTaskItem()
  ├─ 4. Validate toàn bộ 3 payload trước khi mã hóa:
  │     - validateStoredQuestProposalPayload(acceptedProposal)
  │     - validateStoredQuestEntityPayload(questEntity)
  │     - validateTaskItem(taskItem)
  ├─ 5. Mã hóa AES-256-GCM ngoài transaction (WebCrypto):
  │     - encryptJson -> 3 EncryptedRecordEnvelope với AAD ràng buộc generation, module, id
  └─ 6. Commit nguyên tử qua Repository:
        - repository.commitEncryptedMutationBatch({
            expectedGeneration,
            updates: [{ envelope: acceptedProposalEnv, expectedEnvelopeUpdatedAt }],
            creates: [{ envelope: questEnv }, { envelope: taskEnv }]
          })
```

### Quy tắc đồng bộ trạng thái giữa `TaskSection` / `DashboardSection` và `Quest`

- **Trong phạm vi AI-4.3 (Approval & Task Integration):**
  - Hoàn thành `TaskItem` trên Home hoặc Tasks **vẫn dùng 100% `taskService.updateTask()`** hiện có (`completed: true/false`, kèm `HOME_UNDO`).
  - Xóa `TaskItem` trong `TaskSection` **không tự động phá hủy lịch sử `Quest`**; `Quest` vẫn giữ nguyên và UI có thể hiển thị trạng thái *"Task liên kết đã bị xóa"* hoặc cho phép người dùng tự hủy Quest ở tầng ứng dụng.
  - **Không tự động cộng XP** khi người dùng tick `TaskItem.completed = true` trên Home/Tasks — cơ chế xác minh tiêu chí (`acceptanceCriteria`) và cộng XP/Achievement thuộc **AI-4.4**.

---

## 6. Ranh giới bảo toàn dữ liệu & kiến trúc

| Hạng mục | Trạng thái sau thiết kế AI-4.3 |
|---|---|
| `MYLIFE_DB_NAME` & `MYLIFE_DB_VERSION` | Giữ nguyên `mylife_db` version `1`, **0 schema migration** |
| `STORE_META` & `STORE_RECORDS` | Giữ nguyên cấu trúc và index hiện có |
| `TaskItem` (`models.ts`, `validators.ts`) | Giữ nguyên **7 trường**; mọi task cũ không cần migrate |
| Encryption (`AES-256-GCM`, `PBKDF2`, AAD, IV) | Giữ nguyên 100%; WebCrypto luôn chạy trước khi mở IndexedDB transaction |
| Backup / Restore (`.mylife.json`) | Giữ nguyên format; `validateRecordPayloadByModule` xử lý sẵn `'tasks'` và `'quests'` |
| Finance, Journal, Google Calendar OAuth, Appearance, PWA | Bất khả xâm phạm; không chia sẻ dữ liệu sang AI |
| Chi phí Cloud / Gemini | **0 VND** |

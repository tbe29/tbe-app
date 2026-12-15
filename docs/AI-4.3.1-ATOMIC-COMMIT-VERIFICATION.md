# MyLife — Phase AI-4.3.1: Atomic Commit Design Verification Report

- **Phase:** `AI-4.3.1` — Independent Atomic Commit Design Verification (**READ & EVALUATE ONLY**)
- **Workspace:** `D:\MyLife`
- **Targets Audited:**
  - Storage & Concurrency: [vaultRepository.ts](file:///d:/MyLife/src/services/storage/vaultRepository.ts), [encryptedRepository.ts](file:///d:/MyLife/src/services/storage/encryptedRepository.ts), [inMemoryRepository.ts](file:///d:/MyLife/src/testFixtures/inMemoryRepository.ts), [mutationErrors.ts](file:///d:/MyLife/src/services/storage/mutationErrors.ts), [mutationGuard.ts](file:///d:/MyLife/src/features/mutationGuard.ts), [cryptoService.ts](file:///d:/MyLife/src/services/encryption/cryptoService.ts), [validators.ts](file:///d:/MyLife/src/services/validation/validators.ts)
  - Quest & Task Domain/Service: [questProposalService.ts](file:///d:/MyLife/src/features/quest/questProposalService.ts), [taskService.ts](file:///d:/MyLife/src/features/taskService.ts), [hashUtil.ts](file:///d:/MyLife/src/domain/quest/hashUtil.ts), [questLifecycle.ts](file:///d:/MyLife/src/domain/quest/questLifecycle.ts), [questValidation.ts](file:///d:/MyLife/src/domain/quest/questValidation.ts)
  - AI-4.3 Design Docs: [AI-4.3-APPROVAL-ARCHITECTURE.md](file:///d:/MyLife/docs/AI-4.3-APPROVAL-ARCHITECTURE.md), [AI-4.3-APPROVAL-STATE-MACHINE.md](file:///d:/MyLife/docs/AI-4.3-APPROVAL-STATE-MACHINE.md), [AI-4.3-IDEMPOTENCY-AND-RECOVERY.md](file:///d:/MyLife/docs/AI-4.3-IDEMPOTENCY-AND-RECOVERY.md), [AI-4.3-TEST-PLAN.md](file:///d:/MyLife/docs/AI-4.3-TEST-PLAN.md), [AI-4.3-DESIGN-REPORT.md](file:///d:/MyLife/docs/AI-4.3-DESIGN-REPORT.md)
- **Date:** `2026-12-12`
- **Cost:** `0 VND`

---

## Kết luận tổng thể: **PASS WITH CONDITIONS**

Kiến trúc **Atomic Multi-Record CAS Batch + Keep `TaskItem` Unchanged + Deterministic IDs** của **AI-4.3** hoàn toàn **khả thi về mặt kỹ thuật** trên kiến trúc IndexedDB hiện có (`mylife_db` v1, 2 store `'meta'` và `'records'`), tương thích với `AES-256-GCM` + `AAD` trong [cryptoService.ts](file:///d:/MyLife/src/services/encryption/cryptoService.ts), không đòi hỏi thay đổi schema IndexedDB hay Backup Format, và bảo vệ được `TaskItem` cũ.

Tuy nhiên, đối chiếu trực tiếp từng dòng code thật đã phát hiện **7 điều kiện kỹ thuật bắt buộc (C1–C7)** — bao gồm 2 điểm lệch quan trọng trong tài liệu recovery/deadline/path của AI-4.3 — cần bổ sung rõ ràng trước khi viết code triển khai **AI-4.3**.

---

## 1. Kiểm chứng Atomic Multi-Record CAS Batch (8 câu hỏi bắt buộc)

| # | Câu hỏi kiểm chứng | Kết quả kiểm tra trên mã nguồn thật | Phân tích chi tiết |
|---|---|---|---|
| **1.1** | **Có thể tái sử dụng trực tiếp logic hiện tại hay phải viết một primitive batch tổng quát?** | **Phải viết primitive batch tổng quát mới** (`commitEncryptedMutationBatch`), **không thể gọi lại `commitFinanceMutation()`**. | `commitFinanceMutation()` ([encryptedRepository.ts](file:///d:/MyLife/src/services/storage/encryptedRepository.ts#L774-L830) & [inMemoryRepository.ts](file:///d:/MyLife/src/testFixtures/inMemoryRepository.ts#L193-L231)) kiểm tra cứng `envelope.module !== 'finance'`, chỉ check CAS ở mức `meta.currentRevision` (không check `expectedEnvelopeUpdatedAt` từng bản ghi), và gọi `recordsStore.put(envelope)` trực tiếp mà không check điều kiện *"insert-if-absent"* cho bản ghi mới. Tuy nhiên, có thể **tái sử dụng nguyên vẹn pattern transaction `[STORE_META, STORE_RECORDS]`** của nó kết hợp logic check CAS từ `updateEnvelope()` và check tồn tại từ `insertEnvelope()`. |
| **1.2** | **Có thể mã hóa cả 3 envelope trước transaction rồi ghi nguyên tử trong một IndexedDB transaction không?** | **Có — Hoàn toàn khả thi**, với điều kiện đóng băng `RecordMetadata` trước khi mã hóa. | `encryptRecord()` ([cryptoService.ts](file:///d:/MyLife/src/services/encryption/cryptoService.ts#L286-L358)) ràng buộc `(id, module, schemaVersion, generation, createdAt, updatedAt)` vào cả **AAD**, **ciphertext payload**, lẫn **vỏ envelope**. Với `QuestProposal` (`updates`), `createdAt` giữ nguyên bản ghi hiện có và `updatedAt` tính trước bằng `nextMonotonicIsoTimestamp(existingEnvelope.updatedAt)`. Với `Quest` và `TaskItem` (`creates`), `createdAt = updatedAt = nowIso`, `generation = expectedGeneration`. Sau khi cả 3 `Promise<EncryptedRecordEnvelope>` hoàn tất ngoài transaction, hàm mở 1 `db.transaction([STORE_META, STORE_RECORDS], 'readwrite')` thuần IndexedDB callback (không `await`) để ghi đồng thời cả 3 envelope + tăng `meta.currentRevision`. |
| **1.3** | **Có kiểm tra `activeGeneration` ngay trong transaction không?** | **Có — Bắt buộc trong transaction.** | Giống `insertEnvelope()` (L865–887) và `updateEnvelope()` (L1000–1022), `commitEncryptedMutationBatch()` gọi `readVaultMetadataInTx(metaStore, ...)` ở đầu transaction để kiểm tra `meta.activeGeneration === params.expectedGeneration` và `envelope.generation === meta.activeGeneration` cho từng envelope. Khác với `InsertEnvelopeOptions` vốn để `expectedGeneration?: number` là tùy chọn, **Condition C1:** trong `commitEncryptedMutationBatch()`, `expectedGeneration` **phải là tham số bắt buộc** (`expectedGeneration: number`, validate `>= 1`). |
| **1.4** | **Có kiểm tra `expectedEnvelopeUpdatedAt` riêng cho từng bản ghi không?** | **Có — Cần bắt buộc rõ cho nhánh `updates` và check absent cho nhánh `creates`.** | Trong cùng transaction: mọi phần tử `updates` (`QuestProposal`) phải gọi `recordsStore.get([meta.activeGeneration, id])`, verify tồn tại, verify `existing.module === envelope.module`, và verify `existing.updatedAt === item.expectedEnvelopeUpdatedAt` (khớp logic `updateEnvelope` L1027–1065). **Condition C2:** `expectedEnvelopeUpdatedAt` cho `updates` phải là **bắt buộc** (non-optional). Mọi phần tử `creates` (`Quest`, `TaskItem`) phải gọi `recordsStore.get([meta.activeGeneration, id])` và abort nếu `result !== undefined` (giống `insertEnvelope` L892–900), kèm lỗi phân biệt rõ `ALREADY_EXISTS` vs `ENVELOPE_CONFLICT` vs `GENERATION_MISMATCH`. |
| **1.5** | **Nếu Proposal bị sửa hoặc đổi trạng thái sau khi đọc nhưng trước commit, thao tác có bị chặn không?** | **Có — Bị chặn chắc chắn ở cả tầng CAS lẫn Domain.** | Mọi thao tác ghi qua `questProposalService.ts` (`edit`, `defer`, `reject`, `expire`, `cancel`, `reopen`) hoặc một nhánh `accept` khác đều tăng `envelope.updatedAt` qua `nextMonotonicIsoTimestamp(existingEnvelope.updatedAt)` ([mutationErrors.ts](file:///d:/MyLife/src/services/storage/mutationErrors.ts#L14-L24)). Transaction sẽ thấy `existing.updatedAt !== expectedEnvelopeUpdatedAt` và abort ngay. **Lưu ý biên thời gian:** trường hợp Proposal hết hạn thuần theo đồng hồ (`expiresAt <= nowIso`) mà chưa có job sweep nào ghi DB, `acceptQuestProposal()` ([questLifecycle.ts](file:///d:/MyLife/src/domain/quest/questLifecycle.ts#L194-L196)) đã kiểm tra `expiresAt <= nowIso` và cần kiểm tra lại sát thời điểm chuẩn bị mã hóa nếu trải qua hộp thoại xác nhận lâu. |
| **1.6** | **Nếu Vault khóa hoặc generation thay đổi giữa lúc chuẩn bị và commit, kết quả ra sao?** | **Generation đổi bị IDB chặn nguyên tử; Vault lock cần thêm guard phiên trước commit.** | (a) Nếu tab khác đổi passphrase hoặc Restore (`gen 1 -> gen 2`), `meta.activeGeneration` tăng lên `2` trong `[STORE_META, STORE_RECORDS]`, nên mọi `commitEncryptedMutationBatch({ expectedGeneration: 1 })` sẽ bị chặn trong transaction với `MutationConflictError('GENERATION_MISMATCH')`.<br>(b) Nếu Vault tự khóa (`vaultKey = null`, `sessionEpoch` đổi trong React) **giữa lúc WebCrypto đang mã hóa**, do `commitEncryptedMutationBatch` vẫn đang cầm tham chiếu `EncryptedRecordEnvelope` đã mã hóa xong từ trước, nếu tầng React/Service không check `isActiveSession()` trước khi gọi repository thì transaction IndexedDB vẫn ghi được bằng dữ liệu vừa mã hóa! **Condition C3:** Tầng caller/UI phải truyền hoặc kiểm tra tín hiệu phiên (`AbortSignal` / `isSameActiveSession()` giống pattern ở `DashboardSection.tsx`) **ngay trước khi gửi batch xuống `repository.commitEncryptedMutationBatch()`**. |
| **1.7** | **Có bảo đảm không ghi một phần trong trường hợp transaction abort không?** | **Có trên IndexedDB (`EncryptedRepository`); cần chuẩn hóa riêng cho `InMemoryVaultRepository`.** | Trong IndexedDB, `STORE_META` và `STORE_RECORDS` nằm chung 1 DB `mylife_db` và 1 transaction `readwrite`; mọi `abortWithReason()` hoặc error trên request thứ 2/3 đều hủy toàn bộ transaction (all-or-nothing). Tuy nhiên ở `InMemoryVaultRepository` (xem mục 2), phải thực hiện check-all-before-mutate để đạt ngữ nghĩa tương đương. |
| **1.8** | **Mutation Guard có được áp dụng đầy đủ cho cả 3 bản ghi không?** | **Có, nếu kiểm tra đầy đủ Generation Guard + Within-Batch Uniqueness + Precondition từng bản ghi.** | Trong transaction phải xác minh đủ cả 3: **(1)** `QuestProposal` (`updates`, `module === 'quests'`, `generation === expectedGeneration`, CAS `expectedEnvelopeUpdatedAt`); **(2)** `Quest` (`creates`, `module === 'quests'`, `generation === expectedGeneration`, khóa `[gen, questId]` chưa tồn tại); **(3)** `TaskItem` (`creates`, `module === 'tasks'`, `generation === expectedGeneration`, khóa `[gen, linkedTaskId]` chưa tồn tại); **(4)** không trùng ID nội bộ giữa các phần tử trong cùng batch (`seenIds`). |

---

## 2. Kiểm tra `InMemoryVaultRepository` & Tính tương đương ngữ nghĩa

### Phát hiện vị trí file thực tế (Discrepancy nhẹ trong `AI-4.3-DESIGN-REPORT.md`)

- Tài liệu [AI-4.3-DESIGN-REPORT.md](file:///d:/MyLife/docs/AI-4.3-DESIGN-REPORT.md) mục 5 ghi nhầm đường dẫn dự kiến là `src/services/storage/inMemoryRepository.ts`.
- **Thực tế codebase:** `InMemoryVaultRepository` nằm tại **[src/testFixtures/inMemoryRepository.ts](file:///d:/MyLife/src/testFixtures/inMemoryRepository.ts)** để tách biệt hoàn toàn khỏi production bundle (đã được kiểm chứng cô lập bundle ở Phase 4–AI-4.2).
- **Condition C4:** Khi triển khai AI-4.3, mọi cập nhật cho InMemory phải sửa tại `src/testFixtures/inMemoryRepository.ts`, tuyệt đối không chuyển hoặc import `InMemoryVaultRepository` vào `src/services/storage/`.

### Đánh giá khả năng mô phỏng chuẩn xác (Parity với `EncryptedRepository`)

Khi kiểm tra [inMemoryRepository.ts](file:///d:/MyLife/src/testFixtures/inMemoryRepository.ts#L193-L231), thấy một điểm yếu đáng chú ý ở hàm `commitFinanceMutation()` cũ: hàm đó ghi trực tiếp `this.envelopes.set(...)` trong vòng lặp `for (envelopes)` **trước** khi kiểm tra toàn bộ `deleteIds`, nghĩa là nếu vòng lặp `deleteIds` phía sau ném lỗi, `this.envelopes` đã bị ghi nửa vời trong RAM!

Để `InMemoryVaultRepository.commitEncryptedMutationBatch()` **KHÔNG mắc lỗi test pass giả tạo** mà mô phỏng đúng 100% tính nguyên tử của `EncryptedRepository`:

1. **Zero `await` trong phần validate + commit:** Hàm nhận các envelope đã mã hóa từ trước (giống `EncryptedRepository` nhận trước transaction), không gọi bất kỳ `await` nào từ lúc bắt đầu check đến lúc cập nhật `this.envelopes` và `this.vaultMeta`.
2. **Phase Validate toàn phần trước khi mutate (`Read-Only Validation Phase`):**
   - Check `meta.activeGeneration === expectedGeneration`.
   - Check toàn bộ danh sách `updates` (tồn tại key `[activeGeneration, id]`, `module` khớp, `generation` khớp, `existing.updatedAt === expectedEnvelopeUpdatedAt`).
   - Check toàn bộ danh sách `creates` (key `[activeGeneration, id]` hoàn toàn chưa tồn tại — dù thuộc `'tasks'`, `'quests'`, hay bất kỳ module nào khác vì `STORE_RECORDS` dùng chung namespace `[generation, id]`).
   - Check không trùng ID nội bộ batch và validate từng envelope + `nextVaultMeta`.
   - Nếu bất kỳ điều kiện nào lỗi → ném đúng loại lỗi (`MutationConflictError` / `Error`) ngay khi `this.envelopes` và `this.vaultMeta` **chưa hề thay đổi 1 byte nào** (đảm bảo abort toàn bộ).
3. **Concurrent Accept (`Promise.all`):** Nhờ cả `QuestApprovalService` lẫn `InMemoryVaultRepository` đều chạy bước `encryptRecord` (có `await` WebCrypto) xong mới vào critical section đồng bộ, khi gọi `Promise.all([accept(snap0), accept(snap0)])`: nhánh A vào trước làm `proposal` đổi `updatedAt`, nhánh B vào sau đọc thấy `existing.updatedAt !== expectedEnvelopeUpdatedAt` và/hoặc `creates` key `[gen, linkedTaskId]` đã tồn tại → **bị chặn CAS/Conflict giống hệt IndexedDB**.

---

## 3. Kiểm tra thiết kế ID và Idempotency

| Tiêu chí | Đánh giá chi tiết |
|---|---|
| **Tính ổn định qua retry / reload** | **ĐẠT.** `sha256HexSync()` ([hashUtil.ts](file:///d:/MyLife/src/domain/quest/hashUtil.ts#L19-L95)) là pure deterministic TS chuẩn FIPS 180-4, không phụ thuộc timestamp hay `Math.random`/`randomUUID`. Cùng `proposalId` luôn cho ra cùng 1 `questId` và `linkedTaskId` qua mọi lần retry, reload hoặc thiết bị khác. |
| **Nguy cơ đụng độ & độ dài chuỗi ID** | **Condition C5:** Tài liệu `AI-4.3-APPROVAL-ARCHITECTURE.md` đang ví dụ cắt `slice(0, 28)` (112 bit). Đối chiếu thực tế:<br>- `validateTaskItem()` ([validators.ts](file:///d:/MyLife/src/services/validation/validators.ts#L443)) cho phép `task.id.length <= 100`.<br>- `validateStoredQuestEntityPayload()` ([questValidation.ts](file:///d:/MyLife/src/domain/quest/questValidation.ts#L688)) cho phép `quest.id.length <= 120`.<br>- Task cũ do user tạo dùng `tsk_<UUIDv4>` (`generateTaskId()`, [taskService.ts](file:///d:/MyLife/src/features/taskService.ts#L25)), không dùng prefix `tsk_q_`.<br>Do đó nên dùng **full 64 ký tự hex SHA-256** (`'qst_' + sha256` = **68 ký tự**, `'tsk_q_' + sha256` = **70 ký tự**) — vẫn vừa khít giới hạn `<= 100` / `<= 120`, vừa giữ trọn 256 bit kháng đụng độ thay vì cắt xuống 112 bit. |
| **Chặn trùng 1 Proposal -> 2 Quest / 2 Task** | **ĐẠT (với điều kiện ID không bị ghi đè).** `STORE_RECORDS` đặt `keyPath: ['generation', 'id']` ([db.ts](file:///d:/MyLife/src/services/storage/db.ts)), nên không thể tồn tại 2 bản ghi `TaskItem` mang cùng `linkedTaskId`, cũng như 2 `Quest` mang cùng `questId` trong một `generation`. |
| **Xử lý khi Task ID đã tồn tại nhưng metadata không khớp** | **Condition C6 (Bắt buộc siết chặt):** Nếu batch bị `ALREADY_EXISTS` ở `linkedTaskId` (hoặc `questId`), Service **không được** mặc nhiên coi đó là idempotent success. Chỉ được trả về `alreadyAccepted: true` khi kiểm chứng đủ **cả 4 bằng chứng khớp**:<br>1. `Proposal` có `status === 'accepted'`.<br>2. `Quest(questId)` tồn tại trong `'quests'` với `sourceProposalId === proposal.proposalId` và `linkedTaskId === derivedTaskId`.<br>3. Bản ghi tại `derivedTaskId` thuộc `module === 'tasks'` và qua `validateTaskItem()`.<br>4. (Nếu là Edit+Accept) tiêu chí/tiêu đề không mâu thuẫn với bản đã lưu.<br>Nếu thiếu bất kỳ điều kiện nào (ví dụ `Task(linkedTaskId)` tồn tại trong khi `Proposal` đang `pending_approval`/`rejected`, hoặc ID đó thuộc module khác như `'notes'`/`'goals'` trong cùng `STORE_RECORDS`), hệ thống **bắt buộc dừng, giữ nguyên dữ liệu cũ và trả conflict `LINKED_RECORD_CONFLICT` / `NEEDS_MANUAL_RECOVERY`**. |
| **Xác định trạng thái khi mất response** | **ĐẠT.** Caller retry với `proposalId` sẽ đọc lại cả 3 khóa tất định `(proposalId, questId, linkedTaskId)`. Nếu cả 3 cùng hiện diện và thỏa 4 điều kiện liên kết trên, hệ thống chứng minh được 100% transaction trước đã commit thành công và trả về kết quả replay idempotent mà không ghi thêm bản ghi nào. |

### Điểm lệch nhỏ phát hiện thêm trong mapping dữ liệu `QuestProposal` -> `TaskItem`

- **Condition C7 (Quan trọng — bắt được từ `validators.ts` vs `questValidation.ts`):**
  - `QuestProposal.suggestedDeadline` chấp nhận **cả `YYYY-MM-DD` lẫn ISO datetime `YYYY-MM-DDTHH:mm:ssZ`** (`isValidDeadlineString()` ở [questValidation.ts](file:///d:/MyLife/src/domain/quest/questValidation.ts#L147-L160)).
  - Trong khi đó, `validateTaskItem()` ([validators.ts](file:///d:/MyLife/src/services/validation/validators.ts#L453-L457)) **chỉ chấp nhận đúng định dạng `/^\d{4}-\d{2}-\d{2}$/`** và kiểm tra ngày lịch hợp lệ!
  - Vì vậy, khi chuyển `proposal.suggestedDeadline` sang `TaskItem.dueDate`, Service **bắt buộc chuẩn hóa về `YYYY-MM-DD`** (lấy phần ngày địa phương/UTC hợp lệ của deadline) trước khi gọi `validateTaskItem()`, nếu không mọi Proposal có deadline dạng ISO datetime sẽ bị reject lúc Accept.

---

## 4. Kiểm chứng 4 kịch bản Recovery (Phát hiện lỗ hổng logic cần sửa trong AI-4.3)

Đối chiếu tài liệu [AI-4.3-IDEMPOTENCY-AND-RECOVERY.md](file:///d:/MyLife/docs/AI-4.3-IDEMPOTENCY-AND-RECOVERY.md#L120-L148) (mục 3: Case B & Case C) với nguyên tắc *"Không tự động tạo hoặc xóa dữ liệu khi không đủ bằng chứng; trường hợp mơ hồ phải đưa vào trạng thái cần phục hồi và bảo toàn dữ liệu hiện tại"*:

| Kịch bản | Phân tích thực tế & Phát hiện mâu thuẫn | Hành vi đúng bắt buộc khi triển khai |
|---|---|---|
| **1. Atomic tx đã commit nhưng response bị mất** | Cả 3 bản ghi (`Proposal='accepted'`, `Quest(questId)`, `Task(linkedTaskId)`) đều tồn tại và khớp `sourceProposalId` + `linkedTaskId`. | **An toàn:** Xác định chắc chắn là đã commit thành công → trả idempotent result (`alreadyAccepted: true`), không ghi thêm. |
| **2. Transaction chưa commit và bị abort** | `commitEncryptedMutationBatch()` abort toàn bộ: `Proposal` vẫn ở `pending_approval`/`edited` (hoặc trạng thái mới do tab khác ghi trước), không có `Quest`/`Task` mới sinh ra từ giao dịch này. | **An toàn:** Không có dữ liệu mồ côi. UI tải lại bản ghi mới nhất và cho user thử lại nếu chưa terminal/expired. |
| **3. Dữ liệu restore có `Proposal='accepted'` nhưng thiếu `Quest` hoặc thiếu `Task`** | **PHÁT HIỆN LỖI THIẾT KẾ Ở CASE B (AI-4.3):**<br>- Theo [AI-4.3-APPROVAL-ARCHITECTURE.md](file:///d:/MyLife/docs/AI-4.3-APPROVAL-ARCHITECTURE.md) mục 5, **người dùng xóa `TaskItem` trong `TaskSection` KHÔNG xóa `Quest`**.<br>- Nếu Case B tự động tái tạo `TaskItem` mỗi khi thấy `Proposal='accepted'` + `Quest` còn + `!Task`, hệ thống sẽ **tự ý hồi sinh nhầm Task mà người dùng đã chủ động xóa!**<br>- Còn nếu `Proposal='accepted'` mà **`!Quest`** (thiếu `Quest` lẫn/hoặc `Task`), đây là dữ liệu lỗi/restore không đồng nhất vì giao dịch atomic không bao giờ tạo ra trạng thái này. | **Cấm tự động tạo bù.**<br>- Nếu `Proposal='accepted'` + `Quest` tồn tại + `!Task`: coi là **Task đã tách/đã bị xóa** (detached) hoặc cần user xác nhận *"Tạo lại Task"* / *"Hủy Quest"*, tuyệt đối không tự sinh lại ngầm.<br>- Nếu `Proposal='accepted'` + `!Quest`: đánh dấu rõ trạng thái **`NEEDS_MANUAL_RECOVERY`**, giữ nguyên mọi bản ghi hiện có và từ chối chạy Accept/Complete tự động cho tới khi được xử lý tường minh. |
| **4. Dữ liệu cũ có Task ID trùng với ID sinh từ Proposal** | **PHÁT HIỆN LỖI THIẾT KẾ Ở CASE C (AI-4.3):**<br>Case C từng cho phép *"thu hồi (xóa) Task mồ côi nếu mang ID `tsk_q_<hash>` và `completed === false`"*. Điều này **vi phạm nguyên tắc bảo toàn dữ liệu** nếu bản ghi đó là dữ liệu import/cũ hoặc do nguyên nhân mơ hồ ngoài ý muốn khi `Proposal` chưa từng chuyển `accepted` atomic. | **Cấm tự động xóa.**<br>Transaction `creates` abort ngay khi thấy `[gen, linkedTaskId]` đã tồn tại. Hệ thống trả trạng thái **`TASK_ID_COLLISION_CONFLICT` / `NEEDS_MANUAL_RECOVERY`**, bảo toàn nguyên vẹn bản ghi `Task` hiện có. *(Do Option P1 commit nguyên tử tại local IndexedDB không bao giờ sinh Task trước Proposal, mọi trạng thái có `Task(linkedTaskId)` nhưng `Proposal` chưa `accepted` đều là bất thường/mơ hồ và phải giữ nguyên dữ liệu).* |

---

## 5. Tổng hợp 7 điều kiện cần đáp ứng để triển khai AI-4.3

1. **C1 — Primitive Batch riêng & Bắt buộc Guard:** Xây dựng `commitEncryptedMutationBatch()` độc lập (không tái sử dụng `commitFinanceMutation()`), bắt buộc `expectedGeneration >= 1`, `creates` + `updates` khác rỗng và không trùng ID nội bộ trong batch.
2. **C2 — Per-Record CAS & Conflict Classification:** Mọi mục `updates` bắt buộc có `expectedEnvelopeUpdatedAt` (non-optional); mọi mục `creates` phải check `recordsStore.get([activeGeneration, id]) === undefined` và phân biệt rõ lỗi `ALREADY_EXISTS` vs `ENVELOPE_CONFLICT` vs `GENERATION_MISMATCH`.
3. **C3 — Session Guard ngoài WebCrypto:** Bắt buộc kiểm tra Vault còn mở khóa và đúng `sessionEpoch` ngay sau bước `await encryptRecord()` và trước khi gọi `commitEncryptedMutationBatch()`.
4. **C4 — Đúng vị trí & tính nguyên tử của `InMemoryVaultRepository`:** Cập nhật tại [inMemoryRepository.ts](file:///d:/MyLife/src/testFixtures/inMemoryRepository.ts) (không đặt trong `src/services/storage/`), dùng pattern check-all-before-mutate đồng bộ (0 `await`) để mô phỏng chính xác 100% hành vi all-or-nothing và CAS race của IndexedDB.
5. **C5 — ID tất định 256-bit:** Dùng full 64 hex chars SHA-256 (`'qst_' + 64 hex` = 68 chars <= 120, `'tsk_q_' + 64 hex` = 70 chars <= 100), vừa không truncate entropy vừa đạt chuẩn `validateTaskItem()` và `validateStoredQuestEntityPayload()`.
6. **C6 — Siết Recovery không tự động tạo/xóa:** Loại bỏ tự động tái tạo Task ở Case B (tránh hồi sinh Task đã bị user xóa trong `TaskSection`) và loại bỏ tự động xóa Task ở Case C (`AI-4.3-IDEMPOTENCY-AND-RECOVERY.md`); mọi ca thiếu `Quest` hoặc đụng Task ID khi `Proposal` chưa `accepted` phải trả `NEEDS_MANUAL_RECOVERY` / `LINKED_RECORD_CONFLICT` và bảo toàn dữ liệu.
7. **C7 — Chuẩn hóa `suggestedDeadline` -> `TaskItem.dueDate`:** Khi `proposal.suggestedDeadline` mang định dạng ISO datetime (`YYYY-MM-DDTHH:...`), phải chuyển an toàn về `YYYY-MM-DD` trước khi chạy `validateTaskItem()`.

---

## 6. Xác nhận tuân thủ ranh giới Phase AI-4.3.1

- **Source code, unit/integration tests, migrations, IndexedDB schema, Backup Format, dữ liệu thật và các file `docs/AI-4.3-*.md` cũ:** **Không sửa bất kỳ file nào.**
- **Cloud / Gemini / Netlify Deployment:** **Không sử dụng, không triển khai.**
- **Chi phí thực tế:** **0 VND**.
- **Trạng thái dừng:** Đã hoàn tất kiểm chứng AI-4.3.1 tại đây; chờ xem xét trước khi cho phép bổ sung 7 điều kiện trên và triển khai AI-4.3.

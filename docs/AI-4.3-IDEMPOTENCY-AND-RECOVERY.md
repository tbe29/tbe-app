# MyLife — Phase AI-4.3: Idempotency, Concurrency & Crash Recovery Design

- **Document ID:** `AI-4.3-IDEMPOTENCY-AND-RECOVERY`
- **Status:** Design Audit (DESIGN-ONLY)
- **Scope:** Bảo đảm tuyệt đối không trùng Task, không mất dữ liệu, không kẹt trạng thái và không sai lệch liên module (`quests` ↔ `tasks`) dưới mọi lỗi đồng thời hoặc gián đoạn.

---

## 1. Hợp đồng Idempotency & Nguyên lý khóa

### 1.1. Hai tầng chống trùng lặp (Two-Layer Deduplication)

1. **Tầng khóa chính tất định (`[generation, id]` trong `STORE_RECORDS`):**
   - Với mọi `proposalId`, hệ thống chỉ dẫn xuất đúng 1 cặp khóa tất định:
     - `questId = deriveQuestIdFromProposalId(proposalId)` (`'qst_' + sha256(prefix + proposalId)`)
     - `linkedTaskId = deriveTaskIdFromProposalId(proposalId)` (`'tsk_q_' + sha256(prefix + proposalId)`)
   - Do `STORE_RECORDS` dùng `keyPath: ['generation', 'id']`, cơ sở dữ liệu IndexedDB và `InMemoryVaultRepository` **không thể chứa 2 bản ghi Task hay 2 bản ghi Quest cho cùng một `proposalId`**.
2. **Tầng kiểm tra CAS & Generation Guard trong transaction `[STORE_META, STORE_RECORDS]`:**
   - Mọi thao tác ghi được bọc trong transaction kiểm tra đồng thời:
     - `meta.activeGeneration === expectedGeneration`
     - Bản ghi update (`QuestProposal`): `existing.updatedAt === expectedEnvelopeUpdatedAt`
     - Bản ghi tạo mới (`Quest`, `TaskItem`): `existing === undefined` (hoặc tồn tại trùng khớp ID tất định để phân nhánh idempotent replay).

### 1.2. Cách hoạt động của Transaction nguyên tử (`commitEncryptedMutationBatch`)

Tương tự pattern đã kiểm chứng ở `commitFinanceMutation()` (`src/services/storage/encryptedRepository.ts`), transaction nguyên tử hoạt động theo đúng thứ tự:

1. **Ngoài transaction (WebCrypto Async):**
   - Validate domain (`QuestProposal`, `Quest`, `TaskItem`).
   - Mã hóa `AES-256-GCM` cả 3 envelope với IV ngẫu nhiên 12 bytes và AAD gắn `generation | module | id | schemaVersion`.
2. **Bên trong IndexedDB `db.transaction([STORE_META, STORE_RECORDS], 'readwrite')` (100% Synchronous IDB Requests — không `await` Promise khác):**
   - Bước A: Đọc `meta` từ `STORE_META`. Nếu `meta.activeGeneration !== expectedGeneration` → `tx.abort()` với `MutationConflictError('GENERATION_MISMATCH')`.
   - Bước B: Kiểm tra từng precondition trong `updates`:
     - Đọc `recordsStore.get([meta.activeGeneration, item.envelope.id])`. Nếu không tồn tại, sai module, hoặc `existing.updatedAt !== item.expectedEnvelopeUpdatedAt` → `tx.abort()` với `MutationConflictError('ENVELOPE_CONFLICT')`.
   - Bước C: Kiểm tra từng precondition trong `creates`:
     - Đọc `recordsStore.get([meta.activeGeneration, item.envelope.id])`. Nếu `existing !== undefined` → `tx.abort()` với `MutationConflictError('ALREADY_EXISTS')` (để lớp service đọc lại và nhận diện idempotent replay hay xung đột).
   - Bước D: Ghi toàn bộ bằng `recordsStore.put(envelope)` và tăng `meta.currentRevision + 1` trong `STORE_META`. Nếu bất kỳ request nào lỗi → `tx.abort()` cuộn ngược **toàn bộ** cả 3 bản ghi.

---

## 2. Phân tích chi tiết 8 tình huống lỗi (Failure Matrix)

Dưới đây là phân tích từng tình huống bắt buộc theo yêu cầu AI-4.3, đối chiếu trên cả **Cơ chế chính (P1 — Atomic Batch)** và **Cơ chế dự phòng (P2 — Non-Atomic Two-Phase Saga với `accepting` & `reconcile`)**.

### Tình huống 1: Hai thao tác bấm Accept cùng lúc (Double-Click / 2 Tabs cùng mở)

- **Diễn biến:** Tab A (hoặc click 1) và Tab B (click 2) cùng đọc `Proposal` ở `pending_approval` với cùng `expectedEnvelopeUpdatedAt = T0` và cùng gửi lệnh Accept.
- **Ở UI Layer:** Gắn khóa cục bộ `pendingProposalIds` (Set theo `proposalId`) để click thứ 2 trên cùng tab không gửi thêm lệnh khi click 1 đang chạy.
- **Ở DB Layer (2 tabs hoặc bỏ qua UI lock):**
  - **Trong P1 (Atomic Batch):** Transaction A chạy trước, thấy `updatedAt === T0` và `Quest`/`Task` chưa tồn tại → ghi thành công cả 3 bản ghi, nâng `Proposal.updatedAt = T1`. Transaction B vào ngay sau thấy `existing.updatedAt (T1) !== T0` → **abort ngay**, không ghi thêm gì.
  - **Hành vi trả về cho B:** Service đọc lại `Proposal(accepted)`, `Quest(accepted)`, `Task(linkedTaskId)` từ Vault; vì cùng là trạng thái `accepted` với đúng `questId`/`linkedTaskId`, Service có thể trả kết quả **Idempotent Replay (`alreadyAccepted: true`)** (hoặc báo nhẹ *"Nhiệm vụ này đã được chấp nhận trước đó"* trên Tab B), **tuyệt đối chỉ có 1 Task được tạo**.

### Tình huống 2: App crash hoặc người dùng đóng tab ngay sau khi tạo Task, trước khi cập nhật Proposal

- **Trong P1 (Atomic Batch):** **Không thể xảy ra trạng thái nửa vời.** Nếu crash trước `tx.oncomplete`, IndexedDB tự hủy transaction → `Proposal` vẫn ở `pending_approval`, `Quest` và `Task` đều **chưa tồn tại**. Nếu crash sau `tx.oncomplete`, cả 3 bản ghi đã nằm an toàn trong Vault.
- **Trong P2 (Saga non-atomic hoặc adapter chia tách):**
  - Thứ tự bắt buộc của Saga phải là:
    1. Đặt `QuestProposal` sang intent trung gian (ghi dấu `pendingAcceptIntent: { questId, linkedTaskId, acceptedAt }` với CAS) **TRƯỚC** khi tạo `Task`.
    2. Chèn `TaskItem` với ID tất định `linkedTaskId`.
    3. Chèn `Quest` với ID tất định `questId`.
    4. Chốt `QuestProposal.status = 'accepted'`.
  - Nếu app crash sau bước 2 (Task đã ghi, Proposal vẫn đang ở intent `accepting`):
    - Khi user mở lại app, hàm `reconcileQuestApprovals()` (chạy lúc tải danh sách Quest / trước khi Accept lại) phát hiện intent `accepting` còn dang dở:
      - Kiểm tra `Task(linkedTaskId)` đã tồn tại → **Roll-forward** chèn `Quest(questId)` (nếu thiếu) và chốt `Proposal -> 'accepted'`.
      - Nếu `Task(linkedTaskId)` chưa tồn tại và intent đã quá ngưỡng crash timeout (hoặc retry thất bại do lỗi dữ liệu) → **Rollback** Proposal về trạng thái trước (`pending_approval` hoặc `edited`), đảm bảo không bao giờ tạo Task thứ 2.

### Tình huống 3: Proposal cập nhật xong, nhưng tạo Task thất bại do conflict hoặc lỗi ghi

- **Trong P1 (Atomic Batch):** Nếu kiểm tra chèn `Task` lỗi hoặc vi phạm precondition trong transaction → `tx.abort()` hủy luôn cập nhật `QuestProposal` và `Quest`. Trạng thái DB sạch 100%, Proposal giữ nguyên ở `pending_approval` / `edited` để user thử lại.
- **Trong P2 (Saga):** Nếu bước tạo `TaskItem` fail sau bước ghi intent `accepting`:
  - Nếu lỗi là `ALREADY_EXISTS` trên đúng `linkedTaskId`: kiểm tra bản ghi Task hiện có; nếu hợp lệ theo `proposalId`, thực hiện Roll-forward hoàn tất `Quest` và `Proposal -> 'accepted'`.
  - Nếu lỗi là Quota/Storage/Validation hoặc `GENERATION_MISMATCH`: hủy intent, cố gắng hoàn tác `Proposal` về trạng thái trước (`edited`/`pending_approval`) bằng CAS nếu còn cùng generation, hoặc giữ intent để `reconcile` xử lý khi mở lại.

### Tình huống 4: Task tạo xong, nhưng cập nhật Proposal thành `accepted` thất bại do CAS

- **Trong P1 (Atomic Batch):** Không thể xảy ra vì CAS của `Proposal` được kiểm tra trong **cùng transaction** với thao tác `put(Task)`. Nếu `Proposal` đã đổi trước đó (`CAS fail`), `Task` không bao giờ được ghi vào `STORE_RECORDS`.
- **Trong P2 (Saga):** Đã được chặn trước 1 tầng nhờ Bước 1 của Saga giữ khóa `accepting` bằng CAS ngay từ đầu (không ai khác có thể chuyển Proposal sang `rejected`/`expired` sau khi Saga đã giành quyền `accepting`). Trong trường hợp bất khả kháng CAS ở bước 4 vẫn lệch (ví dụ clock/tamper), `Task` dùng ID tất định nên không bao giờ đẻ ra Task thứ 2, và quá trình đối chiếu theo `QuestProposal.status` ở bước reconcile sẽ phát hiện để chốt đồng bộ hoặc thu hồi `Task(linkedTaskId)` nếu Proposal đã bị terminal trước đó.

### Tình huống 5: Vault bị khóa hoặc đổi Generation (đổi mật khẩu / Restore) giữa thao tác Accept

- **Diễn biến:** User bấm Accept ở `generation = 1`, trong lúc đang mã hóa WebCrypto hoặc chờ UI, tab khác (hoặc auto-lock/restore) khóa Vault (`vaultKey = null`) hoặc nâng `meta.activeGeneration` lên `2`.
- **Cơ chế xử lý:**
  1. **Tại React/Service trước khi ghi:** Kiểm tra `vaultKey` còn hợp lệ và generation phiên khớp `capturedGeneration` (theo pattern `isSameActiveSession` đã dùng ở `DashboardSection.tsx`). Nếu Vault đã khóa → dừng ngay trước khi mở IDB transaction.
  2. **Tại IndexedDB (`STORE_META`):** `commitEncryptedMutationBatch` đọc `meta.activeGeneration` trong transaction; thấy `2 !== 1` → **abort ngay với `MutationConflictError('GENERATION_MISMATCH')`**, không bao giờ ghi bản ghi mã hóa bằng khóa gen 1 vào gen 2 (tránh lỗi giải mã khi mở lại Vault).
  3. **Xử lý an toàn khi Vault mở lại:** Không tự động chạy lại hành động nhạy cảm ngầm với `expectedGeneration` cũ; UI hiển thị thông báo rõ ràng để user xem và xác nhận lại trên generation mới.

### Tình huống 6: Client mất phản hồi sau khi commit và retry (Reload / Mất kết nối nội bộ / Double Submit)

- **Diễn biến:** Transaction commit thành công vào IndexedDB nhưng caller không nhận được kết quả (ví dụ promise bị hủy do điều hướng/reload ngay mili-giây sau commit) và retry lại cùng `proposalId` (dù với `expectedEnvelopeUpdatedAt` cũ hay mới).
- **Cơ chế xử lý:**
  - Lần retry thấy `Proposal` hiện tại đã là `'accepted'`, đồng thời `getRecord(quests, deriveQuestIdFromProposalId(proposalId))` và `getRecord(tasks, deriveTaskIdFromProposalId(proposalId))` đều tồn tại.
  - Service trả về `{ status: 'already_accepted', proposal, quest, task }` (Idempotent Success), **0 ghi thừa, 0 Task trùng**.
  - Nếu người dùng đang ở trạng thái **Edit + Accept** với nội dung patch *khác* nội dung đã được chấp nhận trước đó, Service không âm thầm ghi đè Task đã accepted mà trả `QuestLifecycleError('PROPOSAL_ALREADY_ACCEPTED')` kèm bản ghi hiện tại để user tự sửa Task hoặc Quest.

### Tình huống 7: Proposal vừa bị sửa, hoãn, hết hạn hoặc từ chối ngay trước/trong khi Accept

- **Diễn biến:** Trên Tab A, user đang mở modal bấm Accept một proposal đang `pending_approval` (snapshot `updatedAt = T0`). Trong lúc đó Tab B (hoặc expire sweep) chuyển proposal sang `edited`, `deferred`, `rejected`, hoặc `expired`.
- **Cơ chế xử lý:**
  1. **CAS check:** Transaction thấy `existingEnvelope.updatedAt (T1) !== T0` → Abort bằng `MutationConflictError`.
  2. **Domain Re-read Guard:** Service đọc lại Proposal mới nhất:
     - Nếu `rejected` / `expired` / `cancelled`: Ném `QuestLifecycleError('INVALID_TRANSITION' | 'PROPOSAL_EXPIRED')`. User **không được** Accept bản ghi đã từ chối/hết hạn.
     - Nếu `deferred`: Từ chối Accept trực tiếp (phải Reopen về `pending_approval` trước theo State Machine).
     - Nếu `edited` bởi Tab B: Báo xung đột bản nháp để user thấy nội dung Tab B vừa sửa trước khi quyết định bấm Chấp nhận lại (tránh user vô tình duyệt bản cũ khi vừa chỉnh sửa ở nơi khác).
  3. **Kiểm tra quá hạn ngay cả khi chưa kịp chạy sweep (`expiresAt <= nowIso`):** `acceptQuestProposal()` từ chối ngay dù `status` trên DB vẫn đang ghi `pending_approval`.

### Tình huống 8: Xung đột đồng bộ 2 thiết bị trong tương lai (Two-Device Sync Conflict)

- **Bối cảnh:** Trong tương lai (khi đồng bộ Cloud Workspace / SyncEnvelope được bật), Thiết bị A và Thiết bị B đều offline, cùng có `Proposal(P1, rev=1)` và user bấm Accept `P1` trên cả hai máy trước khi sync.
- **Rủi ro:** Nếu A dùng UUID ngẫu nhiên tạo `tsk_randA`, B dùng UUID ngẫu nhiên tạo `tsk_randB`, khi sync về cùng Vault sẽ đẻ ra **2 Task trùng** cho cùng 1 Quest!
- **Giải pháp đã tích hợp sẵn từ AI-4.3:**
  1. **ID tất định theo `proposalId`:** Cả thiết bị A và B đều tự tính ra **cùng `questId` (`qst_<hash>`) và cùng `linkedTaskId` (`tsk_q_<hash>`)**. Khi hợp nhất về Vault, hai bản ghi trỏ chung một khóa chính `[generation, id]`.
  2. **Quy tắc phân giải xung đột (Conflict Resolution Rule) cho Sync tương lai:**
     - **Accept vs Accept (cùng `proposalId`):** Không nhân đôi bản ghi; giữ bản ghi theo CAS revision / thiết bị thắng (`acceptedAt` sớm hơn hoặc user chọn merge nếu có `user_edited`), bảo đảm chỉ có **1 `Quest`** và **1 `TaskItem`**.
     - **Accept vs Reject/Expire:** Thực hiện quy tắc an toàn Local Vault: bản ghi `rejected`/`cancelled` có timestamp mới hơn hoặc quyết định cuối của user không tự động hồi sinh Task âm thầm; nếu xung đột giữa thiết bị, đánh dấu `syncConflict` để user xác nhận giữ Task hay hủy Quest.

---

## 3. Thuật toán Recovery khi phát hiện dữ liệu lửng (Reconciliation Procedure)

Dù **Option P1 (Atomic Batch)** bảo đảm không sinh ra trạng thái lửng ở local IndexedDB, hệ thống vẫn định nghĩa hàm chuẩn `reconcileInterruptedApprovals()` để:
- Bao phủ kịch bản restore bản backup bất thường hoặc kiểm thử Saga non-atomic (`Option P2`).
- Tự chữa lành an toàn trước khi UI hiển thị danh sách Proposal/Quest:

```text
Input: proposalId, expectedGeneration, vaultKey, repository
1. Đọc QuestProposal(proposalId), Quest(deriveQuestId(proposalId)), TaskItem(deriveTaskId(proposalId)).
2. Case A: Proposal.status === 'accepted' && Quest tồn tại && Task tồn tại
   -> Trạng thái nhất quán hoàn chỉnh. Không ghi gì.
3. Case B: Proposal.status === 'accepted' && (!Quest || !Task)
   -> Lệch dữ liệu hậu chấp nhận (thiếu Quest hoặc Task do non-atomic crash / backup thiếu).
   -> Kiểm tra nếu Proposal chưa hết hạn & chưa bị terminal override:
      Tái tạo bản ghi thiếu bằng ID tất định (Task hoặc Quest) với Generation Guard + CAS.
      (Không tạo mới nếu bản ghi kia đã tồn tại).
4. Case C: Proposal đang ở trạng thái staging ('pending_approval' | 'edited') && Task(deriveTaskId(proposalId)) đã tồn tại từ Saga bỏ dở
   -> Không tạo thêm Task mới. Kiểm tra Quest hoặc intent; nếu có intent hợp lệ -> Roll-forward sang 'accepted';
      nếu không có intent hợp lệ -> thu hồi Task mồ côi chỉ khi chính xác nó mang ID tất định `tsk_q_<hash(proposalId)>` và chưa bị user chỉnh sửa hoàn thành (completed === false), hoặc hoàn tất liên kết an toàn.
```

> **Nguyên tắc an toàn tối cao của Reconciliation:** Hàm phục hồi chỉ được phép động tới đúng `linkedTaskId` mang chữ ký tất định `tsk_q_<hash(proposalId)>`, **tuyệt đối không bao giờ chạm vào các `TaskItem` thông thường (`tsk_<uuid>`) của người dùng**.

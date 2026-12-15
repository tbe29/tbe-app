# MyLife — Phase AI-4.3: Approval State Machine & Lifecycle Permissions

- **Document ID:** `AI-4.3-APPROVAL-STATE-MACHINE`
- **Status:** Design Audit (DESIGN-ONLY)
- **Domain Reference:** `src/domain/quest/questTypes.ts`, `src/domain/quest/questLifecycle.ts`, `src/features/quest/questProposalService.ts`

---

## 1. Tổng quan trạng thái trong Approval Lifecycle

Dựa trên `ALLOWED_QUEST_TRANSITIONS` trong `src/domain/quest/questLifecycle.ts` (AI-4.1) và phân tích giao dịch đa bước, hệ thống phân biệt rõ:

1. **Persisted Domain States (đã có trong `QuestLifecycleStatus` — 10 trạng thái):**
   - Nhóm Staging chờ duyệt: `generated`, `pending_approval`, `edited`, `deferred`.
   - Nhóm Active Quest (đã user duyệt): `accepted`, `in_progress`.
   - Nhóm Terminal (kết thúc, bất biến): `completed`, `rejected`, `expired`, `cancelled`.
2. **Execution Sub-states của thao tác Approval (Protocol State — dùng cho Atomic Commit & Saga Recovery):**
   - Trong **Option P1 (Atomic Batch Commit)** tại local IndexedDB: bước chuyển từ `pending_approval` / `edited` sang `accepted` diễn ra nguyên tử trong 1 transaction, không cần thêm trạng thái trung gian persistent vào `QuestLifecycleStatus` để làm phình `STORED_LIFECYCLE_ALLOWED_STATUSES`.
   - Trong **Option P2 (Saga non-atomic / Multi-step Recovery)** hoặc kiểm thử fault-injection tách bước: sử dụng **Transient Approval Intent** (trạng thái giao dịch `accepting`, có `linkedTaskId` & `questId` tất định) nằm ở wrapper/saga record hoặc intent marker để có thể **Roll-forward** (hoàn tất bước thiếu) hoặc **Abort/Revert** về `pending_approval`/`edited` nếu Task chưa kịp ghi.

---

## 2. Sơ đồ trạng thái toàn vòng đời Approval (State Diagram)

```mermaid
stateDiagram-v2
    [*] --> pending_approval : stageQuestProposal() [actor: ai/system]

    state "Staging (Chưa tạo TaskItem)" as STAGING {
        pending_approval --> edited : editQuestProposal() [actor: user]
        pending_approval --> deferred : deferProposal() [actor: user]
        edited --> deferred : deferProposal() [actor: user]
        deferred --> pending_approval : reopenDeferredProposal() [actor: user]
    }

    pending_approval --> rejected : rejectProposal() [actor: user]
    edited --> rejected : rejectProposal() [actor: user]
    deferred --> rejected : rejectProposal() [actor: user]

    pending_approval --> expired : expireOverdue() [now >= expiresAt]
    edited --> expired : expireOverdue() [now >= expiresAt]
    deferred --> expired : expireOverdue() [now >= expiresAt]

    pending_approval --> cancelled : cancelProposal() [actor: user]
    edited --> cancelled : cancelProposal() [actor: user]
    deferred --> cancelled : cancelProposal() [actor: user]

    state "Approval Critical Section" as APPROVAL {
        state "Atomic Batch (P1) / accepting Intent (P2)" as ACCEPTING
        ACCEPTING : Kiểm tra actor == user & expiresAt > now
        ACCEPTING : Kiểm tra Generation Guard + CAS
        ACCEPTING : Sinh questId & linkedTaskId tất định
        ACCEPTING : Ghi QuestProposal(accepted) + Quest(accepted) + TaskItem
    }

    pending_approval --> ACCEPTING : User click "Chấp nhận"
    edited --> ACCEPTING : User click "Chấp nhận" / "Lưu & Chấp nhận"

    ACCEPTING --> pending_approval : CAS / Generation Guard / Validation Fail (Không ghi gì ở P1; Rollback ở P2)
    ACCEPTING --> accepted : Commit thành công 3 bản ghi

    state "Active Quest (Module quests + linked TaskItem)" as ACTIVE {
        accepted --> in_progress : Bắt đầu thực hiện [user — AI-4.4]
        in_progress --> completed : Hoàn thành & verify criteria [user — AI-4.4]
        accepted --> cancelled : User hủy Quest
        in_progress --> cancelled : User hủy Quest
        accepted --> expired : Quá hạn lâu ngày
        in_progress --> expired : Quá hạn lâu ngày
    }

    rejected --> [*]
    expired --> [*]
    cancelled --> [*]
    completed --> [*]
```

---

## 3. Bảng chuyển trạng thái chi tiết & Điều kiện bảo vệ (Guards)

| Trạng thái đầu (`from`) | Hành động | Trạng thái đích (`to`) | Actor cho phép | Guards bắt buộc | Hệ quả lên `'quests'` & `'tasks'` |
|---|---|---|---|---|---|
| `pending_approval` | `Accept` | `accepted` | **`user` ONLY** | `expiresAt` chưa quá hạn; `expectedGeneration` khớp `meta.activeGeneration`; `expectedEnvelopeUpdatedAt` & `expectedUpdatedAt` khớp; không còn terminal | `QuestProposal.status = 'accepted'`; tạo `Quest(accepted)` + `TaskItem` (ID tất định). **Không cộng XP.** |
| `edited` | `Accept` | `accepted` | **`user` ONLY** | Giống trên; sử dụng nội dung & `previewReward` đã tính lại từ `edited` | Giống trên; `Quest.source.origin = 'user_edited'`. |
| `pending_approval` | `Edit + Accept` | `edited` → `accepted` | **`user` ONLY** | Validate `EditProposalPatch` (độ dài title/description, `estMinutes` 10..240, 1..3 criteria, cấm Finance/Journal) + recompute `previewReward` rồi `Accept` trong cùng 1 commit | Ghi lịch sử 2 bước transition (`-> edited -> accepted`), tạo `Quest` & `TaskItem` theo nội dung mới nhất. |
| `deferred` | `Accept trực tiếp` | *(Bị chặn)* | N/A | `ALLOWED_QUEST_TRANSITIONS.deferred` chỉ cho phép `['pending_approval', 'expired', 'cancelled']` | Ném `QuestLifecycleError('INVALID_TRANSITION')`. User phải bấm Mở lại (`reopen` → `pending_approval`) rồi mới Accept. |
| `pending_approval` / `edited` / `deferred` | `Reject` | `rejected` | `user` | Generation Guard + CAS | Chỉ cập nhật `QuestProposal`; **tuyệt đối không** tạo `Quest` hay `TaskItem`; không giải phóng quota ngày hôm nay (giữ anti-fatigue), chỉ giải phóng slot backlog pending. |
| `pending_approval` / `edited` / `deferred` | `Defer` | `deferred` | `user` | Generation Guard + CAS | Chỉ cập nhật `QuestProposal`; chưa tạo `TaskItem`. |
| `pending_approval` / `edited` / `deferred` | `Expire` | `expired` | `system` / `user` | `nowIso >= expiresAt` (nếu system chạy sweep) + CAS | Chỉ cập nhật `QuestProposal`; không tạo `TaskItem`; mọi lệnh `Accept` đến sau bị từ chối với `PROPOSAL_EXPIRED`. |
| `accepted` | `Accept lần 2 (Idempotent Replay)` | `accepted` | `user` | Chỉ coi là idempotent nếu đúng `proposalId`, cùng `linkedTaskId` + `Quest` đã tồn tại và payload không bị sửa khác ý định | **Không tạo thêm `TaskItem`**, trả về `{ alreadyAccepted: true, quest, task }`. |
| `rejected` / `expired` / `cancelled` / `completed` | `Edit` / `Accept` / `Reject` / `Defer` | *(Bị chặn)* | Bất kỳ | Terminal state invariant | Ném `QuestLifecycleError('INVALID_TRANSITION')` hoặc `PROPOSAL_EXPIRED`. |

---

## 4. Thiết kế luồng "Chỉnh sửa rồi Chấp nhận" (Edit + Accept Flow)

Trên UI iPhone, người dùng thường muốn chỉnh nhẹ tiêu đề, thời lượng (`estMinutes`), hoặc deadline ngay trong màn xem chi tiết Proposal trước khi bấm **"Lưu & Chấp nhận"**.

### Quy tắc thiết kế (1 Atomic Transaction — Không tạo race giữa 2 lần ghi)

Thay vì gọi `editStagedQuestProposal()` (tx 1) rồi chờ gọi `acceptQuestProposal()` (tx 2) — vốn dễ hở race condition nếu giữa tx 1 và tx 2 có tab khác sửa hoặc hết hạn:

1. UI gửi `proposalId`, `patch: EditProposalPatch`, `expectedUpdatedAt`, `expectedEnvelopeUpdatedAt`, `expectedGeneration`, `nowIso`.
2. Service chạy thuần (pure) trong RAM:
   - `const editedProposal = editQuestProposal({ proposal, patch, actor: 'user', nowIso: tEdit })`
   - `const questEntity = acceptQuestProposal({ proposal: editedProposal, questId, linkedTaskId, actor: 'user', nowIso: tAccept })`
   - Ghi trạng thái cuối trên `QuestProposal` là `'accepted'` kèm **cả 2 mục liên tiếp** trong `transitionHistory`: `[...history, { pending_approval -> edited }, { edited -> accepted }]`.
   - `tAccept` được đảm bảo `> tEdit > proposal.updatedAt` (monotonic timestamp).
3. Service mã hóa cả 3 bản ghi (`QuestProposal(accepted)`, `Quest(accepted)`, `TaskItem`) và commit trong **1 transaction duy nhất** với CAS dựa trên `expectedEnvelopeUpdatedAt` ban đầu của proposal.
4. **Lợi ích:** Nếu CAS fail (proposal vừa bị tab khác sửa hoặc expire), cả `edited` lẫn `accepted` và `TaskItem` đều **không được ghi**; người dùng nhận thông báo xung đột và tải lại bản mới nhất.

---

## 5. Ma trận phân quyền cứng (Security & Lifecycle Boundaries)

| Quy tắc | Kiểm tra tại lớp Domain (`questLifecycle.ts` / `questValidation.ts`) | Kiểm tra tại lớp Service / Repository | Kiểm tra tại Sync / Cloud Boundary |
|---|---|---|---|
| **AI không thể tự Accept** | `acceptQuestProposal()` kiểm tra `actor !== 'user'` → ném `AUTO_ACCEPT_FORBIDDEN`. | `acceptQuestProposalRecord()` không nhận tham số `actor` từ Cloud payload; luôn đòi gọi trực tiếp từ tầng tương tác người dùng và `expectedGeneration` của phiên Vault đang mở khóa. | Cloud Gateway / `syncValidator.ts` chỉ được phép đi qua `stageQuestProposal()` (chặn cứng mọi status `accepted`/`in_progress`/`completed`). |
| **Staging không tạo TaskItem** | `questValidation.ts` giữ ranh giới `QuestProposal` tách biệt khỏi `TaskItem`. | `questProposalService.ts` chỉ thao tác `module = 'quests'`, không import `taskService.ts` và không ghi `module = 'tasks'`. | Mọi Cloud Quest suggestion về local chỉ dừng ở staging `pending_approval`. |
| **Accept chưa cộng XP** | `acceptQuestProposal()` sao chép `previewReward` sang `Quest.reward` ở mức tham chiếu, chưa cấp phát `XPEntry`. | `acceptQuestProposalRecord()` tuyệt đối không ghi `xp_ledger`, `rpg_profile`, hoặc `rewards`. | Việc cộng XP chỉ kích hoạt khi user hoàn thành Quest và xác minh tiêu chí ở AI-4.4. |
| **Không rò rỉ Finance / Journal** | `assertNoForbiddenProposalContent()` trong `questValidation.ts` từ chối mọi từ khóa/cấu trúc Finance/Journal khi edit hoặc stage. | `validateStoredQuestsModuleRecord()` tái kiểm tra trước khi ghi và khi đọc/restore. | Bị khóa từ `ProjectionBuilder` và `AI-DATA-PERMISSIONS-v1.1`. |
| **User hoàn thành Task trên Home** | Không làm thay đổi trạng thái `Quest` sang `completed` một cách mù quáng ở domain. | `taskService.updateTask()` và `homeUndoService.ts` giữ nguyên hoàn toàn trong AI-4.3. | Chưa kích hoạt RPG/XP cho đến khi thiết kế Sync Completion ở AI-4.4. |

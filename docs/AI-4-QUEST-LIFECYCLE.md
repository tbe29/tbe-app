# MyLife — Phase AI-4: Quest Approval & Lifecycle Specification

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Status:** Design Baseline Only (Phục vụ Phase AI-4 Implementation sau khi được phê duyệt)
- **Date:** `2026-12-12`

---

## 1. Quest Lifecycle State Machine

Mọi Quest do AI đề xuất phải tuân theo máy trạng thái chính thức sau:

```mermaid
stateDiagram-v2
    [*] --> generated: Orchestrator + Quest Validator + XP Calculator PASS

    generated --> pending_approval: Sync Pull về PWA Inbox / Sẵn sàng cho user duyệt
    generated --> expired: Quá deadline trước khi user kéo về PWA
    generated --> cancelled: Permission bị thu hồi / User tắt domain

    pending_approval --> accepted: User bấm Chấp nhận (Accept) -> Ghi Local Vault + CAS
    pending_approval --> edited: User chỉnh Title/Duration/Deadline -> Giữ trạng thái chỉnh sửa
    edited --> accepted: User xác nhận bản đã sửa -> Khóa acceptanceCriteria hash
    pending_approval --> rejected: User từ chối -> Ghi Rejected + học tín hiệu tránh lặp
    pending_approval --> deferred: User hoãn sang ngày/tuần sau hoặc quá tải lịch
    pending_approval --> expired: Quá TTL/deadline chưa duyệt (không xóa lịch sử)
    pending_approval --> cancelled: Thu hồi quyền nguồn dữ liệu gốc

    deferred --> pending_approval: Đến lịch mở lại (nếu chưa quá deadline)
    deferred --> expired: Quá deadline_at

    accepted --> in_progress: User bắt đầu thực hiện (Criteria Hash bị đóng băng)
    accepted --> cancelled: User hủy trước khi hoàn thành

    in_progress --> completed: Đạt đủ acceptanceCriteria & xác nhận -> Kích hoạt XP Ledger
    in_progress --> cancelled: User chủ động hủy (0 XP)
    in_progress --> expired: Quá deadline trước khi hoàn thành (0 XP)

    completed --> [*]
    rejected --> [*]
    expired --> [*]
    cancelled --> [*]
```

### 1.1. Ý nghĩa từng trạng thái & quy tắc chuyển trạng thái
| Trạng thái AI-4 | Ý nghĩa | Quyền chuyển | Lưu ở đâu & Ảnh hưởng XP |
|---|---|---|---|
| `generated` | Orchestrator vừa tạo và lưu nháp mã hóa vào D1 `quest_workspace` | System (Worker) | D1 `quest_workspace`. **Chưa chạm Local Vault. `0 XP`.** |
| `pending_approval` | Đã đẩy/hiển thị tại khu vực chờ duyệt khi PWA mở | Sync Pull / Inbox | Staging D1 + Inbox PWA (chưa ghi vào Vault chính thức). **`0 XP`.** |
| `edited` *(nhánh chuyển tiếp)* | User điều chỉnh tiêu đề, thời gian hoặc ghi chú trước khi chấp nhận | User only | Tạm thời trong quá trình review -> `accepted`. **Nếu giảm độ khó/thời lượng, Local Deterministic Engine tính lại XP theo thông số mới; không tăng XP vượt trần bằng sửa tay.** |
| `accepted` | User đã phê duyệt rõ ràng -> ghi `QuestItem` vào Local Vault bằng CAS (`expectedGeneration`) | User (mặc định) / Future Opt-in L1 | Local Vault (`quests` module) + Sync ACK lên D1. **`0 XP`.** |
| `in_progress` | User đang thực hiện Quest; **`criteriaHash` được khóa cố định** | User | Local Vault (`quests` module). **`0 XP`.** |
| `completed` | User xác nhận hoàn thành đủ `acceptanceCriteria` | User + Verification Guard | Local Vault (`quests` + `xp_ledger`). **Cấp XP duy nhất 1 lần theo idempotency.** |
| `rejected` | User từ chối đề xuất | User | D1 + Local tombstone/cooldown hint. **Không cộng/trừ XP.** |
| `deferred` | Tạm hoãn vì trùng lịch bận hoặc đang đầy `active` slots | User / Planner Rule | Có thể đánh thức lại nếu còn hạn. **`0 XP`.** |
| `expired` | Quá `deadline_at` hoặc quá cửa sổ duyệt `pending_approval` (`48h` cho Quest ngày) | Deterministic Expiry | **Giữ nguyên bản ghi để thống kê/audit, KHÔNG tự xóa lịch sử.** |
| `cancelled` | Hủy do user hoặc do thu hồi quyền scope liên quan | User / Security Guard | **`0 XP`.** |

---

## 2. Quy tắc bảo vệ Local Vault & Dữ liệu người dùng

1. **Zero Silent Write trước Approval:**
   - Trong phiên bản đầu, **100% Quest mới đều bắt buộc đi qua `pending_approval`**.
   - Local Vault (`EncryptedRepository`) **tuyệt đối không nhận bản ghi Quest mới** nếu chỉ chạy Background Cron.
2. **Bảo vệ Task người dùng tự tạo:**
   - AI **không bao giờ tự ý sửa tiêu đề, xóa, hoặc đánh dấu hoàn thành `TaskItem` của người dùng**.
   - Ngay cả khi `action_kind = 'propose_task_update'` tồn tại ở schema `0003`, mọi đề xuất cập nhật Task đều bắt buộc có xác nhận từ user và khi áp dụng phải qua đủ 3 chốt CAS (`expectedGeneration`, `expectedEnvelopeUpdatedAt`, `expectedUpdatedAt`) + kiểm tra tombstone (không hồi sinh Task đã xóa).
3. **Chống trùng khi Retry hoặc Multi-Tab Sync:**
   - Cloud giữ `UNIQUE(user_id, idempotency_key)` trên `quest_workspace`.
   - Local Vault lưu `sourceQuestId` + `idempotencyKey` trong `QuestItem` và ánh xạ `syncedQuestToLocalId` theo thế hệ Vault: kéo trùng cùng `questId` trả kết quả `synced` idempotent, không tạo bản ghi thứ hai.
4. **Không tự xóa lịch sử khi hết hạn:**
   - Quest `expired` hoặc `rejected` chuyển sang trạng thái kết thúc, lưu timestamp `expiredAt` / `rejectedAt` để `Progress Snapshot` tính tỷ lệ chấp nhận/hoàn thành và giúp Quest Planner tránh spam lại đề xuất giống hệt; chỉ bị dọn khỏi **Cloud D1** sau TTL retention (`90 ngày`), còn **Local Vault** giữ tùy theo chính sách lưu trữ của người dùng.

---

## 3. Sequence Diagrams (End-to-End Flow & Recovery)

### 3.1. Luồng 1: Tạo Quest nền → Duyệt tay trên PWA → Ghi CAS vào Local Vault

```mermaid
sequenceDiagram
    actor User
    participant PWA as MyLife PWA (Unlocked / Closed)
    participant Push as Worker /v1/sync/push
    participant Queue as D1 job_queue (AI-3)
    participant Orch as Orchestrator + Quest Master
    participant D1Q as D1 quest_workspace
    participant Vault as Local EncryptedRepository (IndexedDB)

    Note over User,PWA: Người dùng mở app, sửa Goal/Task -> Sync Push (10m debounce)
    PWA->>Push: PushSyncEnvelope (grantedScopes, NO Finance/Journal)
    Push->>Queue: Enqueue sync_delta_evaluate (debounce 10 phút)

    Note over Queue,D1Q: PWA đã đóng. Cloudflare Cron */15 kích hoạt
    Queue->>Orch: Atomic claim (lease 90s)
    Orch->>Orch: Check Emergency Stop + Permissions + Budget Reserve
    Orch->>Orch: Quest Planner + Rules (quota < 5, no duplicate hash)
    Orch->>Orch: Provider (Mock/Gemini) -> Difficulty -> Validator + XP v1
    Orch->>D1Q: Insert Quest (status='generated', sync_status='pending_pull', cloud_seq=N)

    Note over User,PWA: Người dùng mở lại MyLife & mở khóa Vault
    PWA->>D1Q: GET /v1/sync/pull?sinceSeq=...
    D1Q-->>PWA: Trả Quest (status='pending_approval' trên UI Inbox)
    PWA->>User: Hiển thị card Suggested Quest + lý do + +XP dự kiến
    User->>PWA: Bấm "Chấp nhận" (hoặc "Sửa rồi Chấp nhận")
    PWA->>Vault: createEncryptedRecord('quests', expectedGeneration=currentGen)
    Vault-->>PWA: Committed (CAS OK)
    PWA->>D1Q: POST /v1/sync/ack (outcome='synced', localRecordId=qst_local_1)
```

### 3.2. Luồng 2: Hoàn thành Quest → Xác minh → Cộng XP Idempotent & Chống Replay

```mermaid
sequenceDiagram
    actor User
    participant UI as Home / Quest View
    participant QM_Local as Local Quest Lifecycle Service
    participant XPLedger as Local Encrypted 'xp_ledger'
    participant Vault as EncryptedRepository (CAS)

    User->>UI: Đánh dấu hoàn thành các tiêu chí & bấm Complete Quest
    UI->>QM_Local: completeQuest(questId, verificationChecks, expectedGeneration)
    QM_Local->>Vault: Read QuestItem + VaultMetadata
    QM_Local->>QM_Local: Verify status == 'in_progress' OR 'accepted'
    QM_Local->>QM_Local: Verify criteriaHash unchanged & all criteria checked
    QM_Local->>QM_Local: Verify idempotency key "xp_award:" + questId not in xp_ledger
    QM_Local->>QM_Local: Recompute XP deterministically using xpFormulaVersion='v1' (never trust mutable UI/AI XP)
    QM_Local->>Vault: Update QuestItem (status='completed', expectedEnvelopeUpdatedAt, expectedGeneration)
    alt CAS Conflict (Tab khác đã hoàn thành trước)
        Vault-->>QM_Local: Throw MutationConflictError -> Dừng, KHÔNG cộng XP!
    else CAS OK
        QM_Local->>Vault: Create immutable XPLedgerEntry (sourceQuestId, awardIdemKey) + Update RpgProfile (CAS)
        QM_Local->>QM_Local: Evaluate Deterministic Achievements & Level Up Unlock
        QM_Local-->>UI: Trả về kết quả (+XP, Level Up / New Achievement nếu có)
    end
```

---

## 4. Ánh xạ tương thích với `quest_workspace` (D1 `0003`)

| Trạng thái `0003` hiện tại (`sync_status` + `status`) | Ánh xạ trong AI-4 | Ghi chú chuyển tiếp |
|---|---|---|
| `status = 'proposed'`, `sync_status = 'pending_pull'` | `generated` / `pending_approval` | Không cần xóa bản ghi cũ; nâng cấp `0005` mở rộng `CHECK` constraint giữ tương thích ngược. |
| `status = 'synced_to_local'`, `sync_status = 'synced'` | `accepted` / `in_progress` | Khi PWA đã nhận vào Local Vault, chi tiết tiến độ do Local Vault làm chủ. |
| `status = 'done'` | `completed` | Đồng bộ thống kê 7 ngày trong `ProgressSnapshot`. |
| `status = 'rejected'` | `rejected` | Giữ để Planner tránh đề xuất trùng. |
| `status = 'conflict_preserved_local'` | `cancelled` / `conflict_preserved_local` | Giữ nguyên bảo toàn Local Vault khi generation lệch hoặc task gốc đổi. |

---

## 5. Mô hình Permission cho tương lai: Opt-in Auto-Accept *(Mặc định OFF)*

Để giữ an toàn tuyệt đối trong giai đoạn đầu nhưng sẵn sàng mở rộng khi người dùng đã tin tưởng hệ thống:

- **Cờ tổng `autoAcceptEnabled`: `false` (MẶC ĐỊNH TẮT VĨNH VIỄN nếu user không chủ động bật trong Settings).**
- Khi user chủ động bật trong tương lai, chỉ cho phép cấu hình hạt mịn theo ràng buộc cứng:
  1. **Chỉ áp dụng cho `guardLevel = 'L1'`** và `difficulty IN ('easy', 'normal')` — cấm auto-accept `Hard` / `Epic` / đề xuất sửa Task có sẵn (`propose_task_update`).
  2. **Whitelist domain cụ thể:** Ví dụ bật riêng cho `study`, tắt cho `life` và `tft`.
  3. **Giới hạn mỗi ngày:** Tối đa `1` auto-accepted Quest/ngày và dừng tự động nếu số `active` Quests đã đạt `>= 3`.
  4. **Hoàn tác 1 chạm:** Mọi Quest được auto-accept đều gắn tag `[Tự động từ AI]` kèm nút hủy sạch không ảnh hưởng dữ liệu gốc.

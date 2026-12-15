# MyLife — Phase AI-2: Local ↔ Cloud Synchronization Protocol

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Design Constraint:** Local Vault (`IndexedDB mylife_db` qua `VaultRepository`) là **source of truth** bất biến; giữ nguyên 100% cơ chế Atomic Generation Guard & CAS (Phase 6.9–7.1).
- **Date:** `2026-12-12`

---

## 1. Luồng đồng bộ tổng quát (Push First, Then Guarded Pull)

Mọi hoạt động đồng bộ chỉ chạy khi Vault trên thiết bị đang ở trạng thái `'unlocked'` (`vaultKey !== null` trong RAM của `VaultContext`):

```
[1. Vault Unlocked in RAM]
       │
       ▼
[2. ProjectionBuilder (Client RAM)]
   - Đọc tasks/goals/habits/study_notes theo enabledScopes
   - Loại bỏ tuyệt đối finance, journal, vault_meta, avatarDataUrl
   - Đóng gói SyncEnvelope (max 25 items/batch)
       │  POST /v1/sync/push (Bearer JWT + ECDSA PoP + Nonce)
       ▼
[3. AI Gateway -> D1]
   - Verify PermissionGuard & schema allowlist
   - Check vaultGeneration & sync_epoch
   - Cập nhật context_profiles, progress_snapshots, sync_tombstones, sync_metadata
       │
       ▼
[4. Pull Cloud Proposals]
   GET /v1/sync/pull?sinceSeq=<last_cloud_seq_pulled>&generation=<activeGeneration>
       │
       ▼
[5. SyncValidator & CAS Local Commit]
   - Kiểm tra schemaVersion, permissionScope, activeGeneration, sessionEpoch
   - Kiểm tra sync_tombstones & synced_quest_refs chống trùng/hồi sinh
   - Ghi vào Local Vault qua VaultRepository:
       createEncryptedRecord / updateEncryptedRecord với expectedGeneration + expectedEnvelopeUpdatedAt
       │
       ▼
[6. Ack Sync Status lên Cloud]
   POST /v1/sync/ack { deviceId, appliedCloudSeq, outcomes[] }
```

---

## 2. `ProjectionBuilder` (Client-Side Pure Module)

1. **Vị trí dự kiến khi triển khai:** `src/services/aiSync/projectionBuilder.ts` (thuần hàm TypeScript nhận `vaultKey`, `repository: VaultRepository`, `enabledScopes`, `nowMs` — tương thích hoàn toàn cả `EncryptedRepository` lẫn `InMemoryVaultRepository` cho test).
2. **Bảo vệ Session & Lock Mid-Flight:**
   - Giữ `expectedGeneration = vaultMeta.activeGeneration` và `sessionEpoch` tại thời điểm bắt đầu build. Nếu Vault bị khóa giữa chừng -> hủy sync, không giữ `vaultKey` trong biến global.
3. **Allowlist bắt buộc:**
   - Nếu `enabledScopes` không có scope nào -> trả về rỗng, **không gửi HTTP request**.
   - **Module cấm vĩnh viễn:** `'finance'`, `'journal'`, `'settings'` (trừ timezone không nhạy cảm nếu user chọn). Nếu hàm test thử đưa bản ghi có `financeModelVersion` hoặc `journal` vào input -> throw lỗi `ProjectionPolicyViolation`.
   - Tính `payloadDigest = sha256(canonicalJson)`: nếu giống `lastPushedDigest` và `localRevision === lastProjectionRev` -> **bỏ qua push (0 network call, tiết kiệm D1 writes)**.

---

## 3. Hợp đồng `SyncEnvelope` (Versioning, Generation & Checkpoint)

### 3.1. `PushSyncEnvelope` (`Local -> Cloud`)
```json
{
  "schemaVersion": 1,
  "deviceId": "dev_...",
  "syncEpoch": 1,
  "vaultGeneration": 1,
  "sourceRevision": 42,
  "idempotencyKey": "sync_usr_1_rev42_gen1",
  "timezone": "Asia/Ho_Chi_Minh",
  "grantedScopes": ["profile", "tasks", "goals", "habits"],
  "contextProfile": {
    "focusGoals": ["..."],
    "studySubjects": ["..."],
    "tftFocusAreas": ["..."],
    "dailyStudyWindow": { "start": "20:00", "end": "22:00" },
    "constraints": []
  },
  "progressSnapshot": {
    "snapshotDate": "2026-12-12",
    "tasksCompleted7d": 5,
    "habitCompletionRates": { "hab_1": 0.85 },
    "goalProgressPct": { "gol_1": 50 },
    "studyMinutes7d": 180,
    "tftDrillStats": {}
  },
  "taskRefs": [
    {
      "localId": "tsk_...",
      "title": "...",
      "dueDate": "2026-12-13",
      "completed": false,
      "updatedAt": "2026-12-12T01:00:00.000Z"
    }
  ],
  "tombstones": [
    {
      "entityType": "task",
      "localId": "tsk_deleted_1",
      "deletedAtLocal": "2026-12-12T01:05:00.000Z"
    }
  ]
}
```
*(Tối đa `25` items trong `taskRefs` / `tombstones` mỗi batch để Worker CPU luôn dưới `10ms`).*

### 3.2. `PullSyncResponse` (`Cloud -> Local`)
- Trả về `checkpointSeq` (giá trị `cloud_seq` lớn nhất trong lô), `serverSyncEpoch`, và mảng `items[]` từ `quest_workspace`:
  - `questId`, `idempotencyKey`, `cloudSeq`, `agentSource`, `actionKind` (`'create_quest' | 'propose_task_update'`), `guardLevel` (`'L2' | 'L3'`), `targetLocalId` (nullable), `expectedBaseUpdatedAt` (nullable), `expectedVaultGeneration`, `questPayload` (`title`, `notes`, `dueDate`, `category`, `difficulty`, `estMinutes`, `goalRefId`, `reason`).

---

## 4. Generation Number, Compare-And-Swap (CAS) & Conflict Resolution

### 4.1. Xử lý khi `vaultMeta.activeGeneration` thay đổi (Passphrase Change / Restore Backup)
1. Khi user đổi mật khẩu Vault hoặc khôi phục từ file backup (`Phase 6.11/6.13`), `vaultMeta.activeGeneration` tăng lên (`G -> G + 1`).
2. Lần mở app tiếp theo, PWA phát hiện `vaultGeneration !== lastSyncedGeneration`:
   - Tăng `sync_epoch = sync_epoch + 1` trên Cloud qua `/v1/sync/push`.
   - Mọi `quest_workspace` trên Cloud còn ở trạng thái `'pending_pull'` sinh từ `vault_generation < G + 1` được đánh dấu `sync_status = 'stale_generation_review'` — **tuyệt đối không tự động ghi vào generation mới của Local Vault** (chỉ hiển thị cho user chọn giữ/bỏ).

### 4.2. Ma trận giải quyết xung đột (Conflict Resolution Matrix)

| Tình huống | Điều kiện phát hiện | Hành động bắt buộc | Kết quả trên Local Vault & Cloud |
|---|---|---|---|
| **1. AI tạo Quest mới (`L2`, chưa từng sync)** | `questId` không có trong danh sách local refs và `targetLocalId` không nằm trong `sync_tombstones` | Gọi `createTask()` / `createEncryptedRecord(..., { expectedGeneration: activeGeneration })` | Ghi 1 Task mới vào Vault (kèm metadata nguồn AI trong `notes` hoặc module riêng nếu có); gửi Ack `synced_to_local` + `local_record_id` |
| **2. Quest trùng do retry / mất Ack** | `idempotencyKey` hoặc `questId` đã có trong local mapping (hoặc trùng record đã tạo) | **No-op an toàn** (không gọi `createEncryptedRecord` lần 2) | Không tạo bản ghi trùng; gửi lại Ack `synced_to_local` để Cloud cập nhật `cloud_seq` |
| **3. AI đề xuất sửa Task có sẵn — Không xung đột** | User chưa sửa Task đó ở Local (`record.data.updatedAt === item.expectedBaseUpdatedAt`) và khớp `expectedGeneration` | Đề xuất L3 chờ bấm duyệt; nếu user đồng ý -> gọi `updateTask(..., { expectedUpdatedAt, expectedEnvelopeUpdatedAt, expectedGeneration })` | Cập nhật an toàn qua CAS Phase 6.9; nếu vừa có tab khác sửa ngay khoảnh khắc đó -> bắt `MutationConflictError`! |
| **4. AI đề xuất sửa Task — Có xung đột (`Local mới hơn`)** | `record.data.updatedAt !== item.expectedBaseUpdatedAt` hoặc `EncryptedRepository` ném `MutationConflictError` | **TUYỆT ĐỐI KHÔNG GHI ĐÈ LOCAL VAULT** | Bản Local giữ nguyên 100%; gửi Ack `sync_status = 'conflict'`, `status = 'conflict_preserved_local'` để user xem xét hoặc bỏ qua |
| **5. Xung đột `Delete vs Update` (Tombstone)** | User đã xóa Task/Goal ở Local (`getDecryptedRecordById` trả `null` hoặc có trong `sync_tombstones`) trong khi AI đề xuất cập nhật | **Không hồi sinh bản ghi đã xóa** (tuân thủ nguyên tắc Phase 6.5 Undo) | Bỏ qua đề xuất; gửi Ack `sync_status = 'rejected_deleted_locally'` lên Cloud |
| **6. Vault bị khóa hoặc Generation lệch lúc đang Pull** | `vaultKey === null` hoặc `activeGeneration !== startedGeneration` trước bước ghi | Dừng ngay lập tức trước khi gọi `VaultRepository` | **Không tiến `last_cloud_seq_pulled`**, không mất Quest; lần mở khóa sau kéo lại bình thường |

---

## 5. Checkpoint, Idempotency, Retry & Recovery

1. **Checkpoint an toàn (At-Least-Once Pull, Exactly-Once Effect):**
   - `last_cloud_seq_pulled` chỉ được cập nhật lên Cloud (`/v1/sync/ack`) và lưu checkpoint cục bộ **SAU KHI** `VaultRepository` commit xong trong IndexedDB.
   - Nếu mất mạng ngay sau khi ghi IndexedDB nhưng trước khi gọi `/v1/sync/ack`: lần mở sau vẫn kéo lại item cũ từ `cloud_seq` cũ, nhưng **bộ kiểm tra idempotency cục bộ phát hiện đã tồn tại -> bỏ qua tạo mới và gửi lại Ack**.
2. **Tombstone Retention:**
   - Khi user xóa Task/Goal ở Local, PWA ghi nhận `(entityType, localId, deletedAtLocal)` để gửi kèm ở lần Push kế tiếp vào bảng `sync_tombstones` trên D1 (giữ `90 ngày` rồi Cron xóa).
3. **Offline / Partial Failure Recovery:**
   - Push thất bại -> `ProjectionBuilder` không giữ hàng đợi phình to bằng bản ghi trùng; lần mở tiếp theo chỉ tính lại snapshot trạng thái hiện tại từ Vault (`state-based projection sync`, không phải event log dài vô tận).
   - KEK xoay vòng hoặc Cloud Workspace bị reset -> PWA phát hiện `server_workspace_empty` hoặc `sync_epoch = 0`, tự đẩy lại 1 snapshot Projection mới từ Local Vault (chỉ khi permission vẫn đang bật) mà **không mất bất kỳ dữ liệu nào của người dùng**.

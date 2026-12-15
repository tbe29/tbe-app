# MyLife — Phase AI-4.2 Implementation Report
## Quest Workspace & Proposal Staging (Local Vault Isolated Module)

- **Workspace:** `D:\MyLife`
- **Phase:** `AI-4.2` (`Quest Proposal Staging` in Local Vault `quests` module; NO Quest Approval into Tasks, NO XP persistence, NO UI changes, `0 VND`)
- **Date:** `2026-12-12`
- **Status:** **PASS** (Toàn bộ điều kiện hoàn thành mục 9 đều đạt; dừng sau AI-4.2 chờ đánh giá)

---

## 1. Files đã tạo và chỉnh sửa

### Files tạo mới
1. [questProposalService.ts](file:///d:/MyLife/src/features/quest/questProposalService.ts) — Dịch vụ lưu trữ & vòng đời staging cho Quest Proposal tách biệt trong module `'quests'` (CAS + Generation Guard + idempotency + quota backlog/ngày + expire sweep bảo toàn lịch sử).
2. [phase-ai4.2-quest-staging.test.ts](file:///d:/MyLife/tests/phase-ai4.2-quest-staging.test.ts) — Bộ kiểm thử tích hợp chạy trên cả `InMemoryVaultRepository` và `EncryptedRepository (IndexedDB + AES-GCM)` kiểm chứng đủ 13 tiêu chí mục 7.

### Files chỉnh sửa tối thiểu đúng phạm vi
1. [models.ts](file:///d:/MyLife/src/types/models.ts#L34-L35) — Bổ sung `'quests'` vào `ModuleKey`; giữ nguyên mọi `ModuleKey`, `TaskItem`, `VaultMetadata`, `MYLIFE_DB_NAME`, `MYLIFE_DB_VERSION`.
2. [validators.ts](file:///d:/MyLife/src/services/validation/validators.ts#L46-L47) — Bổ sung `'quests'` vào `VALID_MODULE_KEYS` và nhánh kiểm tra `validateStoredQuestProposalPayload` trong `validateRecordPayloadByModule()` (chặn dữ liệu sai schema, trường lạ, `finance`/`journal`, hoặc trạng thái `accepted`/`completed` lọt vào staging `quests`).
3. [questValidation.ts](file:///d:/MyLife/src/domain/quest/questValidation.ts) — Bổ sung `validateStoredQuestProposalPayload` & `STORED_PROPOSAL_ALLOWED_STATUSES` (kiểm tra cấu trúc/an ninh đầy đủ khi đọc/backup/restore mà không bác bỏ `suggestedDeadline`/`expiresAt` lịch sử của bản ghi `expired`/`rejected` cũ).
4. [hashUtil.ts](file:///d:/MyLife/src/domain/quest/hashUtil.ts) — Bổ sung giới hạn an toàn `MAX_SYNC_HASH_INPUT_BYTES = 16_384` (16 KB) cho `sha256HexSync()` chống nghẽn main thread và bổ sung `sha256HexAsync()` dùng Web Crypto API native (`crypto.subtle.digest('SHA-256', ...)`).

---

## 2. Kiến trúc Quest Proposal Storage

- **Cô lập hoàn toàn khỏi `tasks`:** Toàn bộ đề xuất Quest AI/Rule được lưu trong object store `'records'` dưới `module = 'quests'` (`id = proposal.proposalId`), tuyệt đối không chạm `module = 'tasks'` và không tạo `TaskItem`.
- **Trạng thái khởi tạo mặc định:** Mọi proposal mới đi vào Vault qua `stageQuestProposal()` đều đi qua `buildValidatedQuestProposal()` (validate dữ liệu untrusted từ AI) rồi `presentProposalToUser()`, luôn lưu với trạng thái khởi đầu **`pending_approval`** (kèm `proposalId`, `createdAt`, `updatedAt`, `expiresAt?`, `inputVersion`, `source.idempotencyKey`).
- **Giới hạn tồn đọng (AI-4 Anti-Fatigue):**
  - `DEFAULT_MAX_PENDING_PROPOSALS = 3` (tối đa cấu hình `5`) cho nhóm `'generated' | 'pending_approval' | 'edited' | 'deferred'`.
  - `DEFAULT_MAX_PROPOSALS_PER_DAY = 3` (tối đa cấu hình `5`) cho số proposal tạo trong cùng ngày `YYYY-MM-DD`.
  - Proposal ở trạng thái `rejected`, `expired`, `cancelled` không bị xóa khỏi lịch sử nhưng không chiếm chỗ quota backlog đang chờ.
- **Repository API đã triển khai (`questProposalService.ts`):**
  - `stageQuestProposal()` — validate + check idempotency + check quota + tạo mới ở trạng thái `pending_approval`.
  - `getQuestProposalById()` — đọc và verify module `'quests'` + ID + payload integrity.
  - `listQuestProposalsWithEnvelopeMeta()` — liệt kê & lọc theo `status` hoặc `statuses[]`, trả kèm `envelopeUpdatedAtById` cho CAS.
  - `editStagedQuestProposal()`, `rejectQuestProposalRecord()`, `deferQuestProposalRecord()`, `reopenDeferredQuestProposalRecord()`, `cancelQuestProposalRecord()`, `markQuestProposalExpired()`, `expireOverdueQuestProposals()`.
- **Chặn auto-accept / terminal edit:** `questProposalService.ts` không cung cấp API chuyển sang `accepted` / `in_progress` / `completed` (nếu transition trả trạng thái đó sẽ ném `QuestLifecycleError('APPROVAL_NOT_ENABLED_IN_STAGING')`); các trạng thái `rejected` / `expired` / `cancelled` không thể chỉnh sửa tiếp.

---

## 3. Cơ chế CAS, Generation Guard & Chống Duplicate / Stale Writes

1. **Generation Guard bắt buộc:** Mọi hàm ghi trong `questProposalService.ts` bắt buộc nhận `expectedGeneration: number` (>= 1), kiểm tra trước ở RAM và chuyển xuống `EncryptedRepository.createEncryptedRecord()` / `updateEncryptedRecord()` để IndexedDB kiểm tra nguyên tử trong transaction `[STORE_META, STORE_RECORDS]`. Khi đổi passphrase (`gen 1 -> gen 2`) hoặc Restore (`gen 1 -> gen 2`), thao tác dùng `expectedGeneration: 1` bị chặn bằng `MutationConflictError`.
2. **Optimistic Concurrency (CAS):** Mỗi mutation kiểm tra đồng thời `expectedUpdatedAt` (trên domain `QuestProposal`) và `expectedEnvelopeUpdatedAt` (trên `EncryptedRecordEnvelope`, được kiểm tra nguyên tử bên trong `updateEnvelope` transaction của `EncryptedRepository`). Khi hai writer sửa đồng thời (`Promise.all`), đúng 1 writer thắng và writer còn lại nhận `MutationConflictError` mà không ghi đè dữ liệu mới hơn.
3. **Monotonic Timestamp & Anti-Stale:** `commitProposalTransition()` bảo đảm `nowIso` phải lớn hơn `record.data.updatedAt` (hoặc dùng `nextMonotonicIsoTimestamp()`), ngăn payload/timestamp cũ ghi đè proposal mới hơn.
4. **Idempotency:** `stageQuestProposal()` kiểm tra trùng theo cả `proposalId` và `source.idempotencyKey` trước khi tính quota, và xử lý an toàn trường hợp hai lời gọi song song cùng ID để chỉ lưu 1 bản ghi (`deduplicated: true`).

---

## 4. Kết quả Audit Hash (`src/domain/quest/hashUtil.ts`)

1. **Thuật toán:** Đã đối chiếu vector chuẩn FIPS 180-4 (`sha256HexSync('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'`) và đối chiếu bit-for-bit với Web Crypto `crypto.subtle.digest('SHA-256')` trên nhiều chuỗi (rỗng, ASCII, Unicode tiếng Việt/emoji).
2. **Implementation & Library:** Pure TypeScript tự viết trong repo (~100 dòng, `0` dependency ngoài), hoạt động đồng nhất trên cả trình duyệt lẫn Node/Vitest.
3. **Mục đích sử dụng:** Chỉ dùng cho deduplication (`normalizedTitleHash`) và phát hiện sai lệch tiêu chí (`criteriaHash`) trên chuỗi ngắn (`~30–600 bytes`); **không** dùng cho mã hóa Vault/Backup/Passphrase (Vault/Backup dùng Web Crypto `AES-256-GCM` & `PBKDF2`).
4. **Phòng chống nghẽn Main Thread:** Đã bổ sung chặn cứng **`MAX_SYNC_HASH_INPUT_BYTES = 16_384` (16 KB)** trong `sha256HexSync()` — ném lỗi ngay nếu dữ liệu vượt 16 KB để ngăn block UI — đồng thời cung cấp **`sha256HexAsync()`** dùng `crypto.subtle.digest` bất đồng bộ cho payload lớn. Đo thực tế 50 lần hash payload Quest ~300 bytes hoàn tất rất nhanh (`< 100ms`, thực tế vài mili-giây).

---

## 5. Kết quả kiểm thử (chạy sau lần chỉnh sửa cuối)

| Hạng mục kiểm tra | Lệnh thực thi | Kết quả quan sát được |
|---|---|---|
| Root ESLint | `npm.cmd run lint` | **PASS** — 0 errors, 0 warnings |
| Root TypeScript + Vite Production Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** — 0 lỗi TS; `77 modules transformed`, `dist/assets/index-BUvnjY-a.js` `477.93 kB` (`332ms`) |
| Root Vitest Suite (toàn bộ 11 files) | `npm.cmd test` (`vitest run`) | **PASS — 11/11 test files, 55/55 tests PASS**:<br>- `tests/phase-ai4.2-quest-staging.test.ts`: **4/4 PASS** (gồm Hash Audit + 12 kịch bản staging/CAS/Generation/Quota/Terminal/Backup trên cả `InMemoryVaultRepository` và `EncryptedRepository`)<br>- `tests/phase-ai4.1-quest-domain.test.ts`: **4/4 PASS**<br>- Toàn bộ 9 test files cũ (CAS, Generation Guard, Home Undo, PWA, SW Safety, AI-2.1 Client Sync): **47/47 PASS** |
| Production Bundle Isolation | Quét `dist/assets/*.js` | **PASS** — 0 vết `GEMINI_API_KEY`, `CLOUD_DATA_KEK`, `GATEWAY_JWT_SECRET`, `InMemoryVaultRepository`, `testFixtures`, `questProposalService`, `stageQuestProposal`, `AI_CLOUD_WORKSPACE_ENABLED` |

---

## 6. Xác nhận ranh giới bảo toàn

- **Không thay đổi:** `db.ts` (`MYLIFE_DB_NAME`, `MYLIFE_DB_VERSION = 1`, stores `'meta'`/`'records'`), `encryptedRepository.ts`, `vaultRepository.ts`, `cryptoService.ts` (AES-GCM, PBKDF2, envelope format), `backupService.ts` (format `.mylife.json` và quy trình export/restore giữ nguyên; đã test backup & restore thành công gồm cả `tasks`, `goals`, `habits`, `journal`, `quests`), `financeService.ts`, `journalService.ts`, `taskService.ts`, `DashboardSection.tsx`, `settings/*`, `AI_CLOUD_WORKSPACE_ENABLED = false`.
- **Không Cloud / Không Deployment / Không dữ liệu thật / Không XP Persistence:** Chưa triển khai duyệt Quest thành Task, chưa lưu XP/Achievement/Reward vào Vault, chưa sửa `ai-gateway/`, chưa tạo D1 migration, chưa bật Gemini thật, chưa deploy Netlify/Cloudflare.
- **Chi phí thực tế:** **0 VND**.

---

## 7. Vấn đề còn tồn tại & Đề xuất bước tiếp theo

- **Chưa triển khai (để riêng sang AI-4.3 / AI-4.4):**
  - Chưa mở rộng `ai-gateway` migration `0005` & `QuestPlanner`/`QuestDifficultyEvaluator` ở backend Worker.
  - Chưa nối `syncValidator.ts` kéo đề xuất Cloud về staging `quests` trên Local Vault (thay cho luồng auto-`createTask` cũ).
  - Chưa triển khai luồng user Accept/Reject/Complete chính thức và Persistent `xp_ledger` / `rpg_profile` / `rewards` trong Local Vault.
- **Đề xuất bước tiếp theo (chờ phê duyệt):** Tiếp tục sang **AI-4.3** (hoặc nối staging/approval theo lộ trình được bạn phê duyệt sau khi đánh giá báo cáo này).

---

## 8. AI-4.2.1 — Stored Quest Lifecycle Validation Correction

### 8.1. Nội dung sửa lỗi
- Tách bạch rõ **Staging Write Rule** (trong `questProposalService.ts`) khỏi **Stored Record Read / Backup Restore Validation** (trong `questValidation.ts` & `validators.ts`):
  1. `validateStoredQuestProposalPayload()` giờ sử dụng `STORED_LIFECYCLE_ALLOWED_STATUSES` gồm đầy đủ **10 lifecycle status hợp lệ** của domain (`generated`, `pending_approval`, `edited`, `accepted`, `in_progress`, `completed`, `rejected`, `expired`, `cancelled`, `deferred`), không còn từ chối nhầm `accepted`/`in_progress`/`completed` khi đọc hoặc restore bản ghi đã lưu.
  2. Bổ sung `validateStoredQuestEntityPayload()` & `validateStoredQuestsModuleRecord()` dùng chung helper `validateSharedStoredQuestFields()` nhằm kiểm tra chặt cả hai loại bản ghi trong module `'quests'`: `QuestProposal` (`proposalId === recordId`) và `Quest` đã chấp nhận (`id === recordId`, `sourceProposalId`, kiểm tra `criteriaHash`/`normalizedTitleHash` & `completed` criteria), đồng thời vẫn **từ chối tuyệt đối** status không tồn tại, trường lạ ngoài whitelist, giả mạo quyền (`autoAccept`, `grantedScopes`, `xpOverride`), và `Finance`/`Journal`.
  3. Giữ nguyên chặt chẽ ở tầng staging (`questProposalService.ts`): `stageQuestProposal()` chỉ tạo trạng thái `pending_approval`; các API staging không cho phép chuyển sang `accepted` hoặc `completed` và không chạm `TaskItem`.

### 8.2. Files đã chỉnh sửa trong đợt AI-4.2.1
- [questValidation.ts](file:///d:/MyLife/src/domain/quest/questValidation.ts) — Cập nhật `validateStoredQuestProposalPayload`, thêm `STORED_LIFECYCLE_ALLOWED_STATUSES`, `validateStoredQuestEntityPayload`, `validateStoredQuestsModuleRecord`.
- [validators.ts](file:///d:/MyLife/src/services/validation/validators.ts) — Gọi `validateStoredQuestsModuleRecord(recordId, data)` cho `module === 'quests'`.
- [questProposalService.ts](file:///d:/MyLife/src/features/quest/questProposalService.ts) — Cập nhật `listQuestProposalsWithEnvelopeMeta` đọc qua `validateStoredQuestsModuleRecord` để hỗ trợ lọc/đọc `QuestProposal` ở mọi lifecycle status (gồm `accepted`) mà không lỗi khi có bản ghi `Quest` cùng module.
- [phase-ai4.2-quest-staging.test.ts](file:///d:/MyLife/tests/phase-ai4.2-quest-staging.test.ts) — Bổ sung test `[AI-4.2.1]` kiểm chứng đọc/backup/restore `pending_approval` Proposal, `accepted` Proposal, `in_progress` Quest, `completed` Quest trên cả `InMemoryVaultRepository` và `EncryptedRepository (IndexedDB)` cùng các trường hợp chặn AI auto-accept, nonexistent status, Finance/Journal và giả mạo quyền.

### 8.3. Kết quả kiểm tra cuối sau AI-4.2.1
- `npm.cmd run lint` (`eslint .`): **PASS** (`0` errors).
- `npm.cmd run build` (`tsc -b && vite build`): **PASS** (`✓ 77 modules transformed`, `dist/assets/index-C3zrVqLm.js` `482.90 kB`, `365ms`).
- `npm.cmd test` (`vitest run`): **PASS — 11/11 files, 56/56 tests PASS** (`tests/phase-ai4.2-quest-staging.test.ts`: **5/5 PASS** + toàn bộ 51 tests cũ).
- Production Bundle Isolation (`dist/assets/*.js`): **PASS** (0 vết secret, `questProposalService`, `stageQuestProposal`, `InMemoryVaultRepository`, `testFixtures`, `AI_CLOUD_WORKSPACE_ENABLED`).
- **Chi phí thực tế:** **0 VND**. Không triển khai AI-4.3, không deploy production, không chạm Vault thật/Finance/Journal/Tasks/OAuth/UI.


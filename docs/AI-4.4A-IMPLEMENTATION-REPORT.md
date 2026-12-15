# MyLife — Phase AI-4.4A Implementation Report
## Quest Execution & RPG Progress Foundation (Local-Only + Atomic Ledger/Profile)

- **Workspace:** `D:\MyLife`
- **Phase:** `AI-4.4A` — Quest Execution & Progress Foundation (**LOCAL ONLY**)
- **Date:** `2026-12-12`
- **Status:** **PASS** (Toàn bộ checks lint, `tsc -b`, `vite build`, bundle isolation, `ai-gateway typecheck`, và `13/13` Vitest files / `67/67` tests đều PASS; chưa chạy click-test trình duyệt trực tiếp cho UI mới và chưa triển khai UI tại Home)
- **Cost:** **0 VND** (không deploy, không Cloud Resource, không gọi Gemini thật)

---

## 1. Files đã tạo và chỉnh sửa

### Files tạo mới
1. [questExecutionService.ts](file:///d:/MyLife/src/features/quest/questExecutionService.ts) — `startQuestRecord`, `completeQuestRecord`, `listXpLedgerWithEnvelopeMeta`, `getRpgProfileWithEnvelopeMeta`, `inspectRpgConsistency`, `rebuildRpgProfileFromLedger`, `computeLedgerDigest`, `buildPersistedRpgProfile`, `QuestExecutionConflictError`.
2. [phase-ai4.4a-quest-execution.test.ts](file:///d:/MyLife/tests/phase-ai4.4a-quest-execution.test.ts) — Bộ kiểm thử tích hợp + parity + recovery cho đủ **22 kịch bản** mục 10 trên cả `InMemoryVaultRepository` và `EncryptedRepository (IndexedDB + AES-GCM)`.
3. [AI-4.4A-IMPLEMENTATION-REPORT.md](file:///d:/MyLife/docs/AI-4.4A-IMPLEMENTATION-REPORT.md) — Báo cáo hoàn thành này.

### Files chỉnh sửa
1. [models.ts](file:///d:/MyLife/src/types/models.ts) — Thêm `'rpg_profile'` & `'xp_ledger'` vào `ModuleKey`, thêm hằng số singleton `RPG_PROFILE_RECORD_ID = 'rpg_profile_v1'`. Giữ nguyên `MYLIFE_DB_NAME`, `MYLIFE_DB_VERSION = 1`, `TaskItem`.
2. [questTypes.ts](file:///d:/MyLife/src/domain/quest/questTypes.ts) — Bổ sung `QuestEffortFeedback` (`too_easy | about_right | too_hard`), `QuestFeedbackReasonCode` (`not_enough_time | too_difficult | unclear | no_longer_relevant | priority_changed | other`), optional `actualMinutes?`/`effortFeedback?` trên `Quest`, và `PersistedRPGProfile` (lưu `achievements`, `rewardUnlocks`, `ledgerEntryCount`, `lastLedgerEntryId?`, `ledgerDigest`).
3. [questIds.ts](file:///d:/MyLife/src/domain/quest/questIds.ts) — Thêm `deriveXpEntryIdFromQuestId(questId)` → `'xpe_' + sha256HexSync('mylife:xp:v1:' + questId)` (68 ký tự).
4. [questLifecycle.ts](file:///d:/MyLife/src/domain/quest/questLifecycle.ts) — Cập nhật `completeQuest()` nhận tùy chọn `actualMinutes?` (nguyên `1..720`) và `effortFeedback?`.
5. [questValidation.ts](file:///d:/MyLife/src/domain/quest/questValidation.ts) — Cập nhật `STORED_QUEST_ENTITY_KEYS` hỗ trợ optional `actualMinutes`/`effortFeedback`; thêm strict validators `validateStoredXpEntryPayload()` (chặn forged `deltaXp`, sai `idempotencyKey`, `antiFarmZeroed` giả, nội dung Finance/Journal) và `validateStoredRpgProfilePayload()` (kiểm chứng khớp công thức Overall/Skill Level & tổng XP).
6. [validators.ts](file:///d:/MyLife/src/services/validation/validators.ts) — Thêm `'rpg_profile'`, `'xp_ledger'` vào `VALID_MODULE_KEYS` và nhánh `validateRecordPayloadByModule()` gọi `validateStoredRpgProfilePayload` / `validateStoredXpEntryPayload`.
7. [QuestApprovalSection.tsx](file:///d:/MyLife/src/features/quest/QuestApprovalSection.tsx) — Tích hợp gọn dải tiến độ RPG Level/XP, nút đồng bộ nếu lệch Ledger/Profile, danh sách Quest đang thực hiện (`Bắt đầu Quest`, tick tiêu chí, optional `actualMinutes`/`effortFeedback`, `Hoàn thành Quest`), và tùy chọn lý do không bắt buộc khi Hoãn/Từ chối.

---

## 2. Data Schema (`rpg_profile` & `xp_ledger`)

- Không thêm IndexedDB store mới, không tăng `MYLIFE_DB_VERSION = 1`, không đổi `TaskItem` hay `AES-GCM`/`PBKDF2`.
- **`xp_ledger`** (`XPEntry`): ID tất định `xpe_<64hex>`, lưu `entryId`, `idempotencyKey` (`xp_award:<questId>`), `questId`, `category`, `entryType`, `deltaXp`, `rawComputedXp`, `cappedByDailyLimit`, `antiFarmZeroed`, `formulaVersion = 'v1'`, `criteriaHash`, `dateKey`, `createdAt`, `note?`, `refEntryId?`. Đây là **nguồn sự thật bất biến (Source of Truth)** cho XP.
- **`rpg_profile`** (`PersistedRPGProfile`, ID cố định `rpg_profile_v1`): lưu `overallLevel`, `totalXp`, `currentLevelXp`, `nextLevelXpRequired`, `skills` (`study`, `tft`, `life`), `completedQuestCount`, `achievements`, `rewardUnlocks`, `ledgerEntryCount`, `lastLedgerEntryId?`, `ledgerDigest` (rolling SHA-256 chain không vượt ngưỡng 16 KB của `sha256HexSync`), `updatedAt`.

---

## 3. Lifecycle Implementation

- **`startQuestRecord()`:** Chỉ user (`actor === 'user'`) mới được gọi; kiểm tra `Quest` đã ở trạng thái `accepted` trong `'quests'` (chặn `pending_approval`/proposal chưa duyệt hoặc trạng thái khác bằng `QuestLifecycleError`), dùng CAS + Generation Guard + Session Guard sau WebCrypto, chuyển sang `in_progress` qua `startQuest()` mà không tạo Task trùng.
- **`completeQuestRecord()`:** Chỉ user được gọi; chỉ cho phép Quest đang `in_progress` (`accepted` đi thẳng `complete` bị từ chối); kiểm tra `criteriaHash` không bị sửa sau Accept + xác minh đủ 100% `acceptanceCriteria`; optional `actualMinutes` (`1..720`) và `effortFeedback` không bắt buộc và không tự suy đoán nếu bỏ qua.
- **Defer / Reject Reasons:** Hỗ trợ 6 `QuestFeedbackReasonCode` tùy chọn (`not_enough_time`, `too_difficult`, `unclear`, `no_longer_relevant`, `priority_changed`, `other`); bỏ qua lý do vẫn giữ `USER_DEFERRED`/`USER_REJECTED`; tương thích 100% với `reasonCode` cũ và không bao giờ trừ XP.

---

## 4. Atomicity & Recovery

- **Atomic Commit ngoài WebCrypto:** Toàn bộ `Quest(completed)`, `XPEntry(create)`, và `PersistedRPGProfile(create|update)` được mã hóa `AES-256-GCM` trước, kiểm tra `assertExecutionSessionActive()` (Vault lock / abortSignal), rồi commit trong **1** transaction `[STORE_META, STORE_RECORDS]` qua `commitEncryptedMutationBatch()` (trên cả `EncryptedRepository` và `InMemoryVaultRepository`). Transaction abort sẽ cuộn ngược toàn bộ, không có XP hay Quest hoàn thành một phần.
- **Khóa ID tất định + Replay an toàn:** Khóa `xpe_<64hex(questId)>` ngăn vật lý 2 bản ghi XP cho cùng Quest kể cả khi chạy `Promise.all` đồng thời hoặc mất response rồi retry.
- **Ledger vs Profile Consistency (`inspectRpgConsistency` & `rebuildRpgProfileFromLedger`):**
  - Nếu `xp_ledger` đã có nhưng `rpg_profile_v1` bị thiếu (`PROFILE_MISSING`) hoặc lệch (`PROFILE_STALE_OR_MISMATCHED`), `completeQuestRecord` replay hoặc `rebuildRpgProfileFromLedger()` chỉ tái tạo lại `rpg_profile_v1` từ Ledger (không phát sinh thêm `XPEntry`).
  - Nếu `Quest` đã `completed` nhưng thiếu `xp_ledger` (`ORPHAN_COMPLETED_QUEST`), hệ thống báo `MISSING_XP_ENTRY` rõ ràng mà không tự tạo hay xóa dữ liệu mơ hồ.

---

## 5. XP Integrity

- Tái sử dụng 100% `xpEngine.ts`: `evaluateCompletionXpAward()`, `buildRpgProfileFromLedger()`, `evaluateEligibleAchievements()`, `evaluateEligibleRewardUnlocks()`.
- Bảo toàn mọi giới hạn: tối đa **200 XP / Quest** (`MAX_QUEST_XP_V1`), tối đa **350 XP / ngày** (`DAILY_XP_CAP_V1`), **anti-farm cùng tiêu đề** (`MAX_SAME_TITLE_REWARDED_PER_DAY = 3` → `antiFarmZeroed: true, deltaXp: 0`), `idempotencyKey = 'xp_award:<questId>'`, AI bị chặn tuyệt đối ở domain (`AUTO_EXECUTION_FORBIDDEN`) lẫn validator (`validateStoredXpEntryPayload`, `validateStoredRpgProfilePayload`).

---

## 6. Backup / Restore & Legacy Data Compatibility

- `BackupService` tự động đi qua `validateRecordPayloadByModule()`, nên `.mylife.json` có cả `tasks`, `quests`, `rpg_profile`, `xp_ledger` xuất & khôi phục qua thế hệ mới sạch sẽ trên cả `InMemoryVaultRepository` và `EncryptedRepository`.
- Dữ liệu/backup cũ không có `rpg_profile` và `xp_ledger` khôi phục bình thường và `inspectRpgConsistency()` trả về `'EMPTY_CONSISTENT'`.
- `TaskItem` giữ nguyên 7 trường, `Finance` và `Journal` giữ nguyên 100%.

---

## 7. UI đã hoàn thành & Phần còn thiếu

- **Đã hoàn thành tối thiểu trong [QuestApprovalSection.tsx](file:///d:/MyLife/src/features/quest/QuestApprovalSection.tsx) (trong `Settings > Dữ liệu & Modules > Đề xuất & Thực thi Quest`):**
  - Không tạo thêm tab chính ngoài `Trang chủ` và `Cài đặt`, không tạo form TFT match history.
  - Hiển thị tiến độ `Cấp`, `XP`, và `Study / TFT / Life Lv.` + nút đồng bộ RPG nếu phát hiện lệch Ledger.
  - Nút `Bắt đầu Quest` cho Quest `accepted`; checkbox xác minh từng tiêu chí + optional `actualMinutes` & `effortFeedback` + `Hoàn thành Quest` cho `in_progress`.
  - Chọn lý do tùy chọn (hoặc bỏ qua) khi `Hoãn` / `Từ chối`.
- **Phần chưa triển khai (cố tình để ngoài phạm vi 4.4A):**
  - Chưa đưa thẻ RPG/Quest Execution lên màn `Home` (`DashboardSection.tsx`) để giữ Home gọn (thuộc bước UI sau).
  - Chưa chạy click-test trình duyệt thực tế bằng Chrome DevTools MCP cho `QuestApprovalSection` mới (xem ghi nhận môi trường từ AI-4.3.2; code đã qua ESLint, `tsc -b`, `vite build` và CSS chuẩn 44px sẵn có).

---

## 8. Kết quả kiểm thử, Build, Lint & Typecheck (sau lần chỉnh sửa cuối)

| Hạng mục | Lệnh chạy | Kết quả thực tế |
|---|---|---|
| Root ESLint | `npm.cmd run lint` | **PASS** — 0 errors, 0 warnings |
| Root TypeScript + Vite Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** — 84 modules transformed (`dist/assets/index-BRBw9tT1.js` `555.06 kB`, `dist/sw.js` `3.33 kB`) |
| Production Bundle Isolation | Quét `dist/assets/*.js` | **PASS — `BUNDLE_LEAKS=0`** |
| Root Full Vitest Suite | `npm.cmd test` (`vitest run`) | **PASS — 13/13 test files, 67/67 tests PASS**:<br>- `tests/phase-ai4.4a-quest-execution.test.ts`: **5/5** test blocks (bao phủ đủ **22/22** kịch bản mục 10 trên cả `InMemoryVaultRepository` & `EncryptedRepository`)<br>- Toàn bộ 12 files cũ (`phase-ai4.1`, `phase-ai4.2`, `phase-ai4.3`, `phase6.5`–`6.13`, `phase4`, `ai2.1`, `phase5.2`, `phase5.3`): **62/62 PASS** |
| Gateway TypeScript Check | `Set-Location D:\MyLife\ai-gateway; npm.cmd run typecheck` | **PASS** (exit code 0) |

---

## 9. Rủi ro còn tồn tại & Chi phí

- **Rủi ro còn tồn tại:**
  1. Hai người dùng/hai tab bấm Hoàn thành **hai Quest khác nhau** trong đúng 1 tích tắc cùng giữ bản `rpg_profile_v1` cũ: nhánh sau bị `ENVELOPE_CONFLICT` chặn an toàn (không ghi đè XP của nhánh trước), UI tải lại danh sách để người dùng bấm lại (chưa tự auto-retry ngầm).
  2. Thao tác click giao diện mới trên iPhone Safari/Chromium chưa được chạy trực tiếp qua browser harness trong đợt này.
- **Chi phí thực tế:** **0 VND** (local-only, không Cloud/Gemini/deploy).

# MyLife — Phase AI-4.4A.2 Implementation Report
## RPG Recovery Hardening & Test Gap Closure

- **Workspace:** `D:\MyLife`
- **Phase:** `AI-4.4A.2` — Corrective Hardening (LOCAL-ONLY)
- **Date:** `2026-12-12`
- **Status:** **PASS** (Tất cả checks ESLint, `tsc -b`, `vite build`, bundle isolation, `ai-gateway typecheck`, và `13/13` Vitest files / `69/69` tests PASS)
- **Cost:** **0 VND** (không deploy, không Cloud Resource, không gọi Gemini thật)

---

## 1. Root Cause (Các điểm yếu đã khắc phục từ AI-4.4A.1)

1. **`rebuildRpgProfileFromLedger()` chưa chặn `ORPHAN_COMPLETED_QUEST` & chưa phân tách `INVALID_LEDGER_DATA`:**
   - Khi có bản ghi `Quest(completed)` nhưng thiếu `XPEntry`, `inspectRpgConsistency()` trả về `ORPHAN_COMPLETED_QUEST`, nhưng `rebuildRpgProfileFromLedger()` vẫn tiến hành ghi đè `rpg_profile_v1`. Ngoài ra chưa có trạng thái riêng `INVALID_LEDGER_DATA` khi `xp_ledger` bị sửa `criteriaHash`/`category`, trỏ tới Quest không hợp lệ, hoặc chứa trùng lặp `quest_completion`.
2. **`buildPersistedRpgProfile()` giữ nguyên danh sách `achievements` và `rewardUnlocks` từ `previousProfile`:**
   - Nếu `previousProfile` trước đó bị sai lệch (chứa thành tích chưa từng đạt theo Ledger, hoặc phần thưởng chưa đủ cấp độ), rebuild cũ nối thêm phần tử mới thay vì kiểm chứng lại toàn bộ từ Ledger. Đặc biệt nếu có phần thưởng giả đã đánh dấu `redeemed` mà không có bằng chứng Ledger, việc tự động xóa hoặc tự giữ đều rủi ro.
3. **Hoàn thành đồng thời 2 Quest khác nhau (`Promise.all([complete(Q1), complete(Q2)])`) bị từ chối ở nhánh thứ 2:**
   - Hai Quest khác nhau dùng chung singleton `rpg_profile_v1`; nhánh thứ 2 gặp `ENVELOPE_CONFLICT` / `ALREADY_EXISTS` trên `rpg_profile_v1` dù bản thân Quest thứ 2 hoàn toàn không bị chỉnh sửa ở nơi khác.
4. **Khoảng trống kiểm thử đã được nêu ở AI-4.4A.1:**
   - Thiếu assertion test riêng cho `ORPHAN_COMPLETED_QUEST`, `MISSING_XP_ENTRY`, `PROFILE_STALE_OR_MISMATCHED`, nhánh auto-rebuild trong `completeQuestRecord()`, race đồng thời 2 Quest khác nhau, và tiêm trực tiếp payload Finance/Journal vào validator `xp_ledger`/`rpg_profile`.

---

## 2. Files đã chỉnh sửa / tạo mới

1. [questExecutionService.ts](file:///d:/MyLife/src/features/quest/questExecutionService.ts) — Bổ sung `INVALID_LEDGER_DATA`, `verifyLedgerAgainstQuests()`, chuẩn hóa `buildPersistedRpgProfile()`, siết `inspectRpgConsistency()` & `rebuildRpgProfileFromLedger()`, và bổ sung bounded CAS retry (`MAX_SHARED_PROFILE_CAS_RETRIES = 2`) trong `completeQuestRecord()`.
2. [QuestApprovalSection.tsx](file:///d:/MyLife/src/features/quest/QuestApprovalSection.tsx) — Hiển thị banner cảnh báo thủ công (không hiện nút auto-rebuild) khi `rpgStatus` là `'ORPHAN_COMPLETED_QUEST'` hoặc `'INVALID_LEDGER_DATA'`.
3. [phase-ai4.4a-quest-execution.test.ts](file:///d:/MyLife/tests/phase-ai4.4a-quest-execution.test.ts) — Bổ sung 2 test blocks `[AI-4.4A.2] Section 2` & `[AI-4.4A.2] Section 1 & 3` kiểm chứng concurrency 2 Quest khác nhau và toàn bộ 7 test gaps trên cả `InMemoryVaultRepository` & `EncryptedRepository(IDB)`.
4. [AI-4.4A.2-IMPLEMENTATION-REPORT.md](file:///d:/MyLife/docs/AI-4.4A.2-IMPLEMENTATION-REPORT.md) — Báo cáo này.

---

## 3. Recovery Behavior Trước vs Sau

| Trạng thái kiểm tra | Trước (AI-4.4A) | Sau (AI-4.4A.2) |
|---|---|---|
| **`ORPHAN_COMPLETED_QUEST`** (Quest `completed`, thiếu `XPEntry`) | `inspect` phát hiện được, nhưng `rebuildRpgProfileFromLedger()` vẫn ghi đè Profile. | `rebuildRpgProfileFromLedger()` **từ chối (`QuestExecutionConflictError('MISSING_XP_ENTRY')`)**, giữ nguyên Profile & Ledger hiện có; `completeQuestRecord()` cũng ném `MISSING_XP_ENTRY` không tự sinh XP giả. |
| **`INVALID_LEDGER_DATA`** (Ledger sai `criteriaHash`/`category`, trỏ Quest chưa completed, hỏng schema, hoặc Profile chứa `rewardUnlock` `redeemed` không bằng chứng Ledger) | Trộn chung hoặc crash khi list. | Tách trạng thái rõ ràng **`INVALID_LEDGER_DATA`**, giữ nguyên hoàn toàn Profile & Ledger và **chặn `rebuildRpgProfileFromLedger()`** (`RPG_LEDGER_PROFILE_MISMATCH`). |
| **`PROFILE_STALE_OR_MISMATCHED`** (Ledger đã xác minh 100%, nhưng Profile cũ/thiếu/lệch XP hoặc chứa achievement/reward `available` không có bằng chứng) | `previousProfile.achievements` / `rewardUnlocks` bị giữ lại nguyên xi nếu đã có. | Chỉ giữ `unlockedAt` / `status ('available' | 'redeemed')` của thành tích & phần thưởng **được chứng minh bởi Ledger**; loại bỏ phần tử chưa đạt giả mạo; đồng bộ chính xác `totalXp`, `overallLevel`, `skills`, `ledgerDigest`. |

---

## 4. Concurrency Behavior (Hai Quest khác nhau hoàn thành đồng thời)

- **Cơ chế Bounded CAS Retry (`MAX_SHARED_PROFILE_CAS_RETRIES = 2`):**
  - Khi `Promise.all([completeQuestRecord(Q1), completeQuestRecord(Q2)])` chạy đồng thời:
    - Quest thắng (`Q1`) commit nguyên tử `Q1 -> completed`, `XPEntry(Q1)`, `rpg_profile_v1` mới.
    - Quest sau (`Q2`) gặp `ENVELOPE_CONFLICT` hoặc `ALREADY_EXISTS` trên singleton `rpg_profile_v1` → abort sạch transaction cũ → kiểm tra: nếu `GENERATION_MISMATCH` hoặc `SESSION_INVALIDATED` hoặc `Q2` tự thay đổi trạng thái/version thì **dừng ngay**; chỉ khi **`Q2` vẫn giữ nguyên `in_progress` + khớp `expectedEnvelopeUpdatedAt` ban đầu** mới tự động retry (tối đa 2 lần) để đọc `XPEntry(Q1)` & `rpg_profile_v1` mới nhất, tính lại `DAILY_XP_CAP_V1` & `RPGProfile`, rồi commit `Q2` nguyên tử.
  - Kết quả kiểm chứng trên cả `InMemoryVaultRepository` và `EncryptedRepository(IDB)`: cả 2 Quest hoàn thành đúng, Ledger có đúng **2 entries**, `skills.study` & `skills.tft` & `totalXp` bằng tổng chính xác (0 mất XP, 0 ghi đè Profile), và retry lại sau đó trả `alreadyCompleted: true` (0 XP trùng).

---

## 5. Test Assertions bổ sung & Backup/Compatibility

Trong `tests/phase-ai4.4a-quest-execution.test.ts` (chạy trên cả `InMemoryVaultRepository` và `EncryptedRepository`):
1. **`ORPHAN_COMPLETED_QUEST`:** Xóa `xp_ledger` entry của `Q1(completed)` → assert `inspectRpgConsistency().status === 'ORPHAN_COMPLETED_QUEST'`, `rebuildRpgProfileFromLedger()` rejects `code: 'MISSING_XP_ENTRY'`, `profileAfterRefusedRebuild.totalXp` giữ nguyên.
2. **`MISSING_XP_ENTRY`:** `completeQuestRecord` trên `Q1` thiếu Ledger rejects `code: 'MISSING_XP_ENTRY'`, số `xp_ledger` entries vẫn `= 0`.
3. **`PROFILE_STALE_OR_MISMATCHED` & `INVALID_LEDGER_DATA`:** Ghi stale Profile (`0 XP`) → `inspect` trả `PROFILE_STALE_OR_MISMATCHED`; sửa bogus unearned achievement kèm valid `redeemed` reward → rebuild tước bỏ achievement giả và bảo toàn reward `redeemed` hợp lệ; sửa unverified `redeemed` reward hoặc `XPEntry` sai `criteriaHash` → `inspect` trả `INVALID_LEDGER_DATA` và `rebuild` bị từ chối.
4. **Auto-rebuild trong `completeQuestRecord`:** Gọi replay `completeQuestRecord` trên `Q1` khi Profile đang stale → assert `alreadyCompleted: true`, `profileRebuilt: true`, `totalXp` khớp Ledger, `xp_ledger` giữ đúng `1` entry.
5. **Concurrent 2 different Quests (`Promise.all`):** Chạy `Q1(study)` + `Q2(tft)` đồng thời + retry sau đó trên cả 2 backend + đối chiếu parity.
6. **Finance payload vào `xp_ledger` validator:** Chèn `finance: { livingOpeningBalance: 500_000 }` và note chứa từ khóa `finance wallet transfer` → ném `QuestValidationError`.
7. **Journal payload vào `rpg_profile` validator:** Chèn `journalEntry: { content: 'Nhật ký bí mật' }` → ném `QuestValidationError`.
8. **Backup/Restore & Legacy compatibility:** Chạy lại toàn bộ kịch bản legacy Vault (`EMPTY_CONSISTENT`), `.mylife.json` Backup/Restore qua `gen 1 -> gen 2 -> gen 3` (`CONSISTENT` sau Restore), và tương thích `TaskItem` 7 trường.

---

## 6. Kết quả chạy kiểm tra toàn hệ thống (sau lần sửa code cuối)

| Hạng mục | Lệnh chạy | Kết quả quan sát |
|---|---|---|
| Root ESLint | `npm.cmd run lint` | **PASS** — 0 errors, 0 warnings |
| Root TypeScript + Vite Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** — `84 modules transformed` (`dist/assets/index-zDEntFLy.js` `559.36 kB`, `dist/sw.js` `3.33 kB`) |
| Production Bundle Isolation | Quét `dist/assets/*.js` | **PASS — `BUNDLE_LEAKS=0`** |
| Root Full Vitest Suite | `npm.cmd test` (`vitest run`) | **PASS — 13/13 files, 69/69 tests PASS** (`tests/phase-ai4.4a-quest-execution.test.ts` **7/7 PASS**) |
| Gateway TypeScript Check | `Set-Location D:\MyLife\ai-gateway; npm.cmd run typecheck` | **PASS** (exit code 0) |

---

## 7. Ranh giới bảo toàn & Chi phí

- **Không thay đổi:** Vault encryption (`AES-GCM`, `PBKDF2`), IndexedDB DB version (`mylife_db` v1), Backup Format (`.mylife.json`), `TaskItem` 7 trường, Finance, Journal, Google Calendar OAuth.
- **Không deploy production / Không Cloud / Không Gemini thật.**
- **Chi phí thực tế:** **0 VND**.

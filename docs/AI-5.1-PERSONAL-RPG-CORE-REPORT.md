# MYLIFE — AI-5.1 PERSONAL RPG CORE IMPLEMENTATION REPORT

**Trạng thái:** **PASS (Local Domain, Vault Services & Automated Verification)**  
**Ngày hoàn tất:** 2026-12-13 (`+07:00`)  
**Phạm vi:** Triển khai nền tảng domain & Vault service cho Personal RPG Core (`D:\MyLife`), local-only, dữ liệu synthetic, không thay đổi UI lớn, không deploy production, không kết nối Cloud/Gemini thật (`0 VND`).

---

## 1. Architecture Audit (AI-4 Existing vs AI-5 Design vs CTO Roadmap)

Trước khi chỉnh sửa code, đã kiểm tra toàn bộ tài liệu kiến trúc (`AI-5-PERSONAL-RPG-ARCHITECTURE-DESIGN.md`, `AI-5-DOMAIN-MODEL.md`, `AI-5-PROGRESSION-ECONOMY.md`, `AI-5-IMPLEMENTATION-ROADMAP.md`, `AI-5-MIGRATION-AND-ROLLBACK.md`, `AI-5-TEST-STRATEGY.md`, `AI-5-PREIMPLEMENTATION-CHALLENGE-REPORT.md`, `MYLIFE-POST-OVERNIGHT-ROADMAP.md`, `CTO-FINAL-ACCEPTANCE-REPORT.md`) và các module code thực tế trong `src/domain/quest/` và `src/features/quest/`:

### Thành phần đã có từ AI-4 và được tái sử dụng trực tiếp (không tạo bản sao)
- **Authoritative XP Ledger & Level Formulas ([xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts)):** `XPEntry` (`xp_ledger`, `entryId = xpe_<sha256(questId)>`), `calculateQuestXpV1()`, `computeOverallLevelFromXp()`, `computeSkillLevelFromXp()`, `evaluateCompletionXpAward()`, `buildRpgProfileFromLedger()`, `MAX_QUEST_XP_V1 = 200`, `DAILY_XP_CAP_V1 = 350`, `MAX_SAME_TITLE_REWARDED_PER_DAY = 3`.
- **Vault Execution, CAS & AI-4.9 Recovery Safeguards ([questExecutionService.ts](file:///D:/MyLife/src/features/quest/questExecutionService.ts)):** `PersistedRPGProfile` (`rpg_profile_v1`), `computeLedgerDigest()`, `inspectRpgConsistency()` (phân tách `EMPTY_CONSISTENT`, `CONSISTENT`, `PROFILE_MISSING`, `PROFILE_INVALID`, `PROFILE_STALE_OR_MISMATCHED`, `ORPHAN_COMPLETED_QUEST`, `INVALID_LEDGER_DATA`), `rebuildRpgProfileFromLedger()` (yêu cầu xác nhận `allowOverwriteInvalidProfile: true` với `PROFILE_INVALID`), và `completeQuestRecord()` qua `commitEncryptedMutationBatch`.
- **Strict Whitelist Validation ([questValidation.ts](file:///D:/MyLife/src/domain/quest/questValidation.ts), [validators.ts](file:///D:/MyLife/src/services/validation/validators.ts)):** `STORED_RPG_PROFILE_KEYS`, `assertNoForbiddenProposalContent`, `validateStoredXpEntryPayload`, `validateStoredRpgProfilePayload`.

### Khoảng trống & khiếm khuyết đã xác nhận trước khi triển khai AI-5.1
1. **`ach_week_rhythm_5` thiếu quét cửa sổ 7 ngày lịch sử (P1.1):** Chỉ quét `[referenceDateKey - 6, referenceDateKey]`, làm mất thành tích khi rebuild sau quãng nghỉ dài.
2. **Thiếu trường nhận dạng & tùy biến Character trên `PersistedRPGProfile`:** Chưa có `characterId`, `displayName`, `avatarConfig`, `equippedCosmetics`, `createdAt` (tùy chọn tương thích ngược).
3. **Thiếu tường minh Quest-to-Skill mapping & Skill Tree DAG:** Chưa có module khai báo ánh xạ danh mục -> kỹ năng, validator chống chu trình DAG, và mô hình Skill Tree Option B.
4. **Thiếu Registry phần thưởng cosmetic an toàn & runtime `redeemRewardUnlockRecord()` (P1.2):** Chưa có danh mục phần thưởng phi tài chính (`REWARD_CATALOG_V1`) và service Vault CAS cho chu trình `'available' -> 'redeemed'`.
5. **Thiếu Single Read-Only Projection cho UI (`RPGStateProjection`):** Chưa có đầu vào tổng hợp duy nhất để lớp UI đọc trực tiếp mà không tự tính lại luật RPG.

---

## 2. Existing vs Newly Implemented Functionality

| Hạng mục | Đã có từ AI-4 (tái sử dụng) | Mới triển khai / mở rộng ở AI-5.1 |
| --- | --- | --- |
| **XP & Overall Level** | `xpEngine.ts` (`XP_FORMULA_VERSION = 'v1'`) | Giữ nguyên 100% công thức lịch sử; thêm `computeOverallProgressSummary()` tính `progressPercent` và `dailyXpRemainingToday` trong [skillProgression.ts](file:///D:/MyLife/src/domain/quest/skillProgression.ts). |
| **Character Profile** | `PersistedRPGProfile` (`rpg_profile_v1`), `PersonalProfile` (`personal_profile`) | Mở rộng tùy chọn tương thích ngược trên `PersistedRPGProfile` (`characterId`, `displayName`, `avatarConfig`, `equippedCosmetics`, `createdAt`) trong [questTypes.ts](file:///D:/MyLife/src/domain/quest/questTypes.ts) + bảo toàn qua `buildPersistedRpgProfile()` + `updateCharacterProfileRecord()` CAS trong [rpgProfileService.ts](file:///D:/MyLife/src/features/quest/rpgProfileService.ts). |
| **Skill Progression** | `skills.{study,tft,life}` trong `buildRpgProfileFromLedger` | Tường minh hóa `QUEST_CATEGORY_TO_SKILL_DOMAIN`, `SKILL_DOMAIN_DEFINITIONS`, `resolveSkillDomainForQuestCategory`, `assertPermittedSkillContribution`, và `extractVerifiedCompletedQuests` trong [skillProgression.ts](file:///D:/MyLife/src/domain/quest/skillProgression.ts). |
| **Skill Tree (Option B DAG)** | Thiết kế `Option B` trong `SKILL-TREE-OPTIONS.md` | Triển khai `SKILL_TREE_NODES_V1` (18 nodes, 6 node/nhánh `study`/`tft`/`life`), `validateSkillTreeDefinitions()` (chặn chu trình, self-loop, thiếu parent, phụ thuộc chéo nhánh, điều kiện mâu thuẫn), và `evaluateSkillTree()` trong [skillTree.ts](file:///D:/MyLife/src/domain/quest/skillTree.ts). |
| **Achievements** | 6 achievement AI-4 | Sửa `ach_week_rhythm_5` bằng thuật toán hai con trỏ trên mọi cửa sổ 7 ngày lịch sử; thêm `ach_recovery_return` (trở lại sau quãng nghỉ `>= 7 ngày`); xuất `ACHIEVEMENT_CATALOG_V1` trong [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts). |
| **Reward Unlocks & Cosmetics** | Ticket `RewardUnlock` (`available` \| `redeemed`) + `evaluateEligibleRewardUnlocks` | Tạo registry phi tài chính `REWARD_CATALOG_V1` (`character_title`, `profile_decoration`, `skill_tree_node`, `cosmetic_badge`, `visual_theme`) & `validateRewardCatalog()` trong [rewardCatalog.ts](file:///D:/MyLife/src/domain/quest/rewardCatalog.ts); thêm `redeemRewardUnlock()`, `updateRewardUnlockTitle()` trong `xpEngine.ts`; triển khai `redeemRewardUnlockRecord()` + `updateRewardUnlockTitleRecord()` CAS một chiều trong [rpgProfileService.ts](file:///D:/MyLife/src/features/quest/rpgProfileService.ts). |
| **Single Read-Only Projection** | Không có | Tạo `buildRpgProjection()` trong [rpgProjection.ts](file:///D:/MyLife/src/domain/quest/rpgProjection.ts) và `loadRpgProjection()` (chỉ đọc Vault, có fallback từ `PersonalProfile`) trong [rpgProfileService.ts](file:///D:/MyLife/src/features/quest/rpgProfileService.ts). |

---

## 3. Data Model & Service Design

- **IndexedDB & Encryption Preserved:** `MYLIFE_DB_VERSION = 1` và tất cả `ModuleKey` giữ nguyên (`rpg_profile`, `xp_ledger`, `quests`). Không tạo database/store mới và không thay đổi AES-GCM / PBKDF2 / AAD / Backup format.
- **Backward-Compatible Optional Extensions on `PersistedRPGProfile`:**
  - `characterId?: string` (mặc định tất định `'char_mylife_primary'`), `createdAt?: string`, `displayName?: string`, `avatarConfig?: { style, accentFrame }`, `equippedCosmetics?: { titleRewardId?, badgeRewardId?, frameRewardId?, themeRewardId? }`.
  - [questValidation.ts](file:///D:/MyLife/src/domain/quest/questValidation.ts) kiểm tra nghiêm ngặt toàn bộ các trường mới theo whitelist, chặn nội dung Finance/Journal/prompt-injection, ép khớp loại cosmetic với `REWARD_CATALOG_V1`, và chặn `status === 'available'` đi kèm `redeemedAt`.
- **Fail-Closed & Concurrent CAS Safety:**
  - `updateCharacterProfileRecord()` và `redeemRewardUnlockRecord()` kiểm tra `assertValidUnlockedVaultKey`, `expectedGeneration`, `assertSessionActiveBeforeCommit`, và chạy `inspectRpgConsistency()` trước khi ghi. Nếu gặp `PROFILE_INVALID`, `INVALID_LEDGER_DATA`, hoặc `ORPHAN_COMPLETED_QUEST`, service **từ chối ghi đè tự động** và ném `QuestExecutionConflictError`.
  - `redeemRewardUnlockRecord()` dùng `MAX_RPG_PROFILE_CAS_RETRIES = 2` + atomic `commitEncryptedMutationBatch`, đồng thời hỗ trợ phát hiện idempotent replay (`alreadyRedeemed: true`) khi bấm đúp nhanh.

---

## 4. Progression Rules

1. **Một đường tính XP duy nhất:** Toàn bộ XP đến từ `xp_ledger` qua `evaluateCompletionXpAward` + `buildRpgProfileFromLedger` (`XP_FORMULA_VERSION = 'v1'`). Tạo/sửa/duyệt đề xuất AI **0 XP**.
2. **Đóng góp kỹ năng nghiêm ngặt:** Chỉ ánh xạ `study -> study`, `tft -> tft`, `life -> life`. Mọi nhánh `tft` và TFT Skill Tree chỉ dựa trên hành vi kiểm soát được (loại drill, số phiên, độ khó), cấm tuyệt đối điều kiện LP/thắng chuỗi.
3. **Cây kỹ năng (Option B DAG — 6 node/nhánh):** Mở tuần tự từ Core (`Lv.1`, `1` quest) -> 2 nhánh song song độc lập (`Branch A` & `Branch B`) -> Capstone (`Lv.5`). Chỉ mở khi `xp_ledger` xác nhận Quest hoàn thành trùng `criteriaHash` + `category`.
4. **Thành tích & múi giờ:** `ach_week_rhythm_5` dùng `parseDateKeyToUtcDays(dateKey)` quét mọi cửa sổ 7 ngày `dateKey <= referenceDateKey` (tránh sai lệch năm nhuận và múi giờ DST), trong khi `dateKey` vẫn lấy theo ngày địa phương (`getLocalDateKey`). `ach_recovery_return` kích hoạt khi có khoảng cách `>= 7 ngày` giữa 2 ngày hoàn thành hợp lệ.
5. **Phần thưởng thuần tinh thần / cosmetic:** `REWARD_CATALOG_V1` chỉ gồm danh hiệu, huy hiệu, khung viền, bảng màu mô tả và ấn ký kỹ năng; `validateRewardCatalog()` chặn các từ khóa tài chính/mua bán. Chuyển trạng thái ticket một chiều `'available' -> 'redeemed'`.

---

## 5. Files Changed

### Tạo mới (`src/` & `tests/` & `docs/`)
- [skillProgression.ts](file:///D:/MyLife/src/domain/quest/skillProgression.ts)
- [rewardCatalog.ts](file:///D:/MyLife/src/domain/quest/rewardCatalog.ts)
- [skillTree.ts](file:///D:/MyLife/src/domain/quest/skillTree.ts)
- [rpgProjection.ts](file:///D:/MyLife/src/domain/quest/rpgProjection.ts)
- [rpgProfileService.ts](file:///D:/MyLife/src/features/quest/rpgProfileService.ts)
- [phase-ai5.1-personal-rpg-core.test.ts](file:///D:/MyLife/tests/phase-ai5.1-personal-rpg-core.test.ts) (`5` bộ kịch bản toàn diện cho Mục 10)
- [AI-5.1-PERSONAL-RPG-CORE-REPORT.md](file:///D:/MyLife/docs/AI-5.1-PERSONAL-RPG-CORE-REPORT.md)

### Chỉnh sửa
- [questTypes.ts](file:///D:/MyLife/src/domain/quest/questTypes.ts) (thêm type Skill Tree, Cosmetic Catalog, `CharacterAvatarConfig`, `CharacterEquippedCosmetics`, `ach_recovery_return`, trường tùy chọn tương thích ngược trên `PersistedRPGProfile`)
- [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts) (sửa cửa sổ lịch sử 7 ngày `ach_week_rhythm_5`, thêm `ach_recovery_return`, `ACHIEVEMENT_CATALOG_V1`, `redeemRewardUnlock()`, `updateRewardUnlockTitle()`)
- [questValidation.ts](file:///D:/MyLife/src/domain/quest/questValidation.ts) (mở rộng whitelist & validator cho trường Character Profile tùy chọn, `ach_recovery_return`, `redeemedAt`/`selfConfirmedNote`)
- [index.ts](file:///D:/MyLife/src/domain/quest/index.ts) (re-export các module AI-5.1)
- [questExecutionService.ts](file:///D:/MyLife/src/features/quest/questExecutionService.ts) (bảo toàn `characterId`, `displayName`, `avatarConfig`, `equippedCosmetics`, `createdAt` khi `buildPersistedRpgProfile()` chạy; export `listAllQuestEntitiesForRpg()`)
- [phase-ai4.9-remediation.test.ts](file:///D:/MyLife/tests/phase-ai4.9-remediation.test.ts#L481-L530) (cập nhật 2 assertion trong test P1 từng ghi nhận caveat trước khi AI-5.1 sửa `ach_week_rhythm_5`, thay bằng kiểm chứng spread 8 ngày trả `false` và nghỉ dài `>30 ngày` vẫn giữ `ach_week_rhythm_5`; giữ nguyên toàn bộ P0.1, P0.2, P2)

---

## 6. Observed Verification & Test Results (Sau chỉnh sửa cuối cùng)

| Hạng mục | Lệnh chạy | Kết quả quan sát |
| --- | --- | --- |
| ESLint | `npm.cmd run lint` (`D:\MyLife`) | **PASS** (`0` lỗi, `0` cảnh báo) |
| TypeScript | `npx.cmd tsc -b` (`D:\MyLife`) | **PASS** |
| Production Build | `npm.cmd run build` (`D:\MyLife`) | **PASS** (`89 modules`, `dist/sw.js` `3.96 kB`, `dist/assets/index-D964IQBs.js` `348.37 kB` / `99.99 kB` gzip) |
| Bundle Isolation | `Select-String -Path 'dist\assets\*.js' -Pattern 'Phase4TestVaultProvider\|IN_MEMORY_PHASE4\|phase4-test\|DevSelfTestsSection\|xpEconomySimulator\|GEMINI_API_KEY\|JWT_SECRET'` | **PASS** (`0` match) |
| Full Root Vitest Suite | `npm.cmd test` (`D:\MyLife`) | **PASS** (**26/26** files, **141/141** tests, `0` failed, `0` skipped, `41.21s`) — bao gồm AI-4.9 (`4/4`), AI-4.10 (`4/4`), AI-5.1 (`5/5`), Finance (`9/9`), CTO (`4/4`), Quest/Vault (`Phase 4–6.13, AI-4.1→4.8`) |
| AI Gateway Checks | `npm.cmd run typecheck; npm.cmd test` (`D:\MyLife\ai-gateway`) | **PASS** (`tsc --noEmit` clean; **7/7** files, **34/34** tests, `0` skipped, `73.08s`) |

---

## 7. Backup & Legacy Compatibility Evidence

Được kiểm chứng trực tiếp trong [phase-ai5.1-personal-rpg-core.test.ts](file:///D:/MyLife/tests/phase-ai5.1-personal-rpg-core.test.ts) (test `#9-11`) trên `EncryptedRepository` (`fake-indexeddb`):
- Dựng một `PersistedRPGProfile` chuẩn AI-4 cũ (không có `characterId`, `displayName`, `avatarConfig`, `equippedCosmetics`, `createdAt`) cùng `TaskItem` và `PersonalProfile` cũ -> `validateStoredRpgProfilePayload` & `inspectRpgConsistency` trả `CONSISTENT`, `loadRpgProjection` suy diễn đầy đủ fallback `'char_mylife_primary'` + tên từ `PersonalProfile`.
- Cập nhật `updateCharacterProfileRecord` (trang bị `cos_badge_first_step`, đổi tên/avatar), xuất `exportEncryptedBackup` -> `prepareBackupRestoreFromText` -> `executePreparedRestore` (`activeGeneration: 1 -> 2`) -> xác nhận toàn bộ tùy biến nhân vật, cosmetic trang bị và XP `35` còn nguyên vẹn sau khôi phục.
- Sau `changeVaultPassphrase` (`activeGeneration -> 3`), các request dùng `expectedGeneration` cũ (`2`), Vault khóa (`vaultKey: null`), hoặc ciphertext hỏng (`PROFILE_INVALID`) đều bị chặn an toàn, không ghi đè dữ liệu.

---

## 8. Remaining Risks & Recommended AI-5.2 Scope

### Rủi ro tồn đọng (Low / Bounded)
1. **Chưa có màn hình Personal RPG chuyên biệt trong UI:** Các API mới (`loadRpgProjection`, `updateCharacterProfileRecord`, `redeemRewardUnlockRecord`, `SKILL_TREE_NODES_V1`) mới có ở tầng domain/service + test; cần AI-5.2 gắn vào UI mà không làm phình Home 2 tab.
2. **Các `ModuleKey` giữ chỗ chưa dùng (`tft_*`, `habit_logs`, `schedule`) & Quota Race `2->3` ở `stageQuestProposal()`:** Vẫn giữ nguyên theo trạng thái CTO Audit (ngoài phạm vi AI-5.1, chỉ dùng `quests`/`xp_ledger`/`rpg_profile` cho RPG).
3. **Thay đổi trong test AI-4.9 P1:** Như ghi nhận ở Mục 5, 2 assertion kiểm thử caveat cũ của `ach_week_rhythm_5` trong `phase-ai4.9-remediation.test.ts` đã được cập nhật để phản ánh đúng hành vi sau bản vá P1.1.

### Phạm vi khuyến nghị cho AI-5.2
- Xây dựng **Personal RPG Core UI** bên trong `Settings` (hiển thị Character Card, thanh XP tổng thể + hạn mức ngày còn lại `dailyXpRemainingToday`, Skill Progress cho Study/TFT/Life, Skill Tree DAG tương tác chỉ-đọc, Achievements, tùy biến Avatar/Title/Badge và xác nhận nhận thưởng `redeemRewardUnlockRecord()`).
- Kiểm thử tương tác giao diện thực tế trên Chrome CDP (390×844 & các kích thước iPhone) với kiểm chứng `consoleErrors === 0`, giữ nguyên cô lập với Home và không đụng Finance/Journal.

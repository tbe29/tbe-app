# MyLife — Phase AI-4.1 Implementation Report
## Quest / RPG Domain Foundation (Pure Domain & Unit Tests Only)

- **Workspace:** `D:\MyLife`
- **Phase:** `AI-4.1` (Pure Domain Layer + Unit Tests ONLY)
- **Date:** `2026-12-12`
- **Actual Cost Incurred:** **0 VND**
- **Status:** Implemented & verified locally. Stopped after AI-4.1 pending review.

---

## 1. Domain Files & Types đã tạo

Tạo mới hoàn toàn tách biệt trong `D:\MyLife\src\domain\quest\` (không sửa `ModuleKey`, `VaultRepository`, `EncryptedRepository`, IndexedDB, hay UI):

| File | Nội dung chính |
|---|---|
| [questTypes.ts](file:///d:/MyLife/src/domain/quest/questTypes.ts) | Định nghĩa TypeScript strict (0 `any`, có `QUEST_DOMAIN_SCHEMA_VERSION = 1`, `XP_FORMULA_VERSION = 'v1'`): `QuestCategory` (`study`/`tft`/`life`), `QuestDifficulty` (`easy`/`normal`/`hard`/`epic`), `QuestLifecycleStatus`, `QuestProposal` (staging AI tách biệt hoàn toàn với `Quest` & `TaskItem`), `Quest` (đã chấp nhận), `QuestAcceptanceCriterion` / `QuestAcceptanceCriteria`, `QuestReward`, `QuestSource`, `QuestInputVersion`, `QuestTransitionRecord`, `RPGProfile`, `SkillProgress`, `XPEntry`, `Achievement`, `RewardUnlock`. |
| [hashUtil.ts](file:///d:/MyLife/src/domain/quest/hashUtil.ts) | `sha256HexSync()` đồng bộ thuần Web/Node (không cần dependency ngoài), `normalizeQuestTitle()`, `computeNormalizedTitleHash()` phục vụ khóa `criteriaHash` và chống farm lặp tiêu đề. |
| [questValidation.ts](file:///d:/MyLife/src/domain/quest/questValidation.ts) | Validator nghiêm ngặt cho untrusted proposal (`buildValidatedQuestProposal`), chặn `finance`/`journal` & các trường giả mạo quyền (`autoAccept`, `grantedScopes`, `permissions`, `xpOverride`, `L3`), chặn prompt injection, chặn câu chung chung (*"Hãy cố gắng hơn"*), chặn TFT LP outcome, chặn deadline quá khứ/sai lịch, bỏ qua mọi `xpReward` do AI tự gán và tính lại qua XP Engine v1, kèm `normalizeLegacyDifficulty('medium' -> 'normal')` tương thích ngược. |
| [questLifecycle.ts](file:///d:/MyLife/src/domain/quest/questLifecycle.ts) | Pure domain state machine: `generated -> pending_approval -> accepted -> in_progress -> completed` và các nhánh `edited`, `rejected`, `deferred`, `expired`, `cancelled`. Khóa không thể hoàn thành Quest chưa `accepted`/`in_progress`, không thể chấp nhận đề xuất `rejected`/`expired`/`cancelled`/`generated`, cấm `actor !== 'user'` auto-accept, bất biến sau `completed`, đóng băng `criteriaHash` khi `accepted`, không tạo `TaskItem` khi sinh/duyệt đề xuất. |
| [xpEngine.ts](file:///d:/MyLife/src/domain/quest/xpEngine.ts) | Công thức XP v1 xác định (`calculateQuestXpV1`), `computeOverallLevelFromXp` (10+ Levels), `computeSkillLevelFromXp` (`study`/`tft`/`life`), `evaluateCompletionXpAward` (chỉ cấp XP sau completion xác minh + đủ criteria + kiểm tra `criteriaHash` + idempotency `xp_award:<questId>` + cooldown lặp tiêu đề + trần `200 XP/quest`, `350 XP/ngày`), `buildRpgProfileFromLedger` (giảm trừ order-independent), `evaluateEligibleAchievements` (6 thành tích xác minh được, không thưởng trùng), `evaluateEligibleRewardUnlocks` (ticket tự chọn phi tài chính). |
| [index.ts](file:///d:/MyLife/src/domain/quest/index.ts) | Barrel exports sạch cho `src/domain/quest`. |
| [phase-ai4.1-quest-domain.test.ts](file:///d:/MyLife/tests/phase-ai4.1-quest-domain.test.ts) | Suite kiểm thử độc lập (4 nhóm test toàn diện). |

*(Ghi chú chỉnh sửa tài liệu thiết kế liên quan: cập nhật đính chính số học cộng dồn ví dụ Skill Level 4/5 trong [AI-4-XP-LEVEL-REWARD-SYSTEM.md](file:///d:/MyLife/docs/AI-4-XP-LEVEL-REWARD-SYSTEM.md#L84) từ `330/570` thành `345/630` cho khớp chính xác tổng công thức `60 + 30·(S-1) + 15·(S-1)²`, giữ nguyên công thức không đổi).*

---

## 2. Lifecycle Transitions & XP Formula v1 đã cài đặt

- **State Machine Transitions (`ALLOWED_QUEST_TRANSITIONS`):**
  - `generated` → `pending_approval | expired | cancelled`
  - `pending_approval` → `accepted | edited | rejected | deferred | expired | cancelled`
  - `edited` → `accepted | rejected | deferred | expired | cancelled`
  - `deferred` → `pending_approval | expired | cancelled`
  - `accepted` → `in_progress | cancelled | expired`
  - `in_progress` → `completed | cancelled | expired`
  - `completed`, `rejected`, `expired`, `cancelled`: terminal (`[]`).
- **XP Formula v1:**
  - `BaseXP`: `easy = 25`, `normal = 50`, `hard = 90`, `epic = 150`.
  - `EffortBonus`: `floor(clamp(estMinutes, 10, 120) / 15) * 5` (tối đa `+40 XP`).
  - `CriteriaBonus`: `(clamp(criteriaCount, 1, 3) - 1) * 5` (tối đa `+10 XP`).
  - **Caps:** tối đa **`200 XP / Quest`**, tối đa **`350 XP / ngày`**, cooldown lặp tiêu đề `>= 3` lần trong 24h (`antiFarmZeroed = true`, `deltaXp = 0`).
  - **Overall Level Curve:** `100 + 50*(L-1) + 25*(L-1)^2` (tích lũy Level 1→10: `0, 100, 275, 575, 1050, 1750, 2725, 4025, 5700, 7800`).
  - **Skill Level Curve:** `60 + 30*(S-1) + 15*(S-1)^2` (tích lũy Level 1→5: `0, 60, 165, 345, 630`).

---

## 3. Kết quả kiểm thử (chạy sau lần chỉnh sửa cuối)

| Hạng mục kiểm tra | Lệnh thực thi | Kết quả quan sát được |
|---|---|---|
| Root ESLint | `npm.cmd run lint` (`eslint .`) | **PASS** — 0 errors, 0 warnings |
| Root TypeScript + Production Build | `npm.cmd run build` (`tsc -b && vite build`) | **PASS** — 0 lỗi TypeScript; Vite bundle `73 modules transformed`, `dist/assets/index-XT0En1HE.js` `469.38 kB` (`522ms`) |
| Root Vitest Suite | `npm.cmd test` (`vitest run`) | **PASS** — **10/10 files, 51/51 tests PASS**:<br>- `tests/phase-ai4.1-quest-domain.test.ts`: **4/4 PASS** (Validators, Backward compatibility, Lifecycle transitions & anti-auto-accept/tampering, XP v1 / 10-Level / Skill Levels / Per-Quest & Daily Caps, Anti-XP farming & 6 Achievements & Reward deduplication)<br>- Toàn bộ 9 test files cũ (CAS, Generation Guard, Home Undo, PWA, SW Safety, AI-2.1 Client Sync): **47/47 PASS** |
| Production Bundle Isolation | Quét `dist/assets/*.js` | **PASS** — 0 vết của `xpEngine`, `questLifecycle`, `GEMINI_API_KEY`, `CLOUD_DATA_KEK`, `InMemoryVaultRepository`, `testFixtures`; `AI_CLOUD_WORKSPACE_ENABLED` giữ nguyên `false` |

---

## 4. Giả định còn lại & Những gì chưa triển khai ở AI-4.1

- **Chưa triển khai (theo đúng ranh giới AI-4.1):**
  - Chưa thêm `ModuleKey` hoặc ghi `Quest` / `XPEntry` / `RPGProfile` vào IndexedDB (`VaultRepository` / `EncryptedRepository` / `validators.ts`).
  - Chưa tạo migration D1 `0005` hoặc sửa `ai-gateway/`.
  - Chưa nối `AiSyncCoordinator` / Approval Inbox và chưa sửa bất kỳ giao diện `Home` / `Settings` nào.
- **Giả định:** Mức độ thực tế của các ngưỡng XP/Level/cooldown dựa trên thiết kế AI-4 lý thuyết (~`120 XP/ngày`), sẽ tiếp tục được kiểm tra khi tích hợp Vault & UI ở các bước sau.

---

## 5. Xác nhận ranh giới an toàn & chi phí

- **Files được giữ nguyên 100%:** `src/types/models.ts`, `src/services/storage/db.ts`, `src/services/storage/vaultRepository.ts`, `src/services/storage/encryptedRepository.ts`, `src/services/backup/backupService.ts`, `src/services/validation/validators.ts`, `src/features/financeService.ts`, `src/features/journal/journalService.ts`, `src/features/taskService.ts`, `src/features/DashboardSection.tsx`, `src/features/settings/*`, `src/services/aiSync/featureFlag.ts`, toàn bộ `ai-gateway/`, toàn bộ D1 migrations & Netlify config.
- **Chi phí thực tế:** **0 VND** (không Cloud resource, không billing, không gọi Gemini API thật, không deploy, không dùng dữ liệu thật).

**Trạng thái:** Hoàn tất **Phase AI-4.1**. Đã dừng và chờ đánh giá trước khi phê duyệt bước tiếp theo (`AI-4.2`).

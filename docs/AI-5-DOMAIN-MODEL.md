# MyLife — AI-5 Domain Model Specification

- **Document ID:** `AI-5-DOMAIN-MODEL`
- **Status:** DESIGN-ONLY (No AI-5 code implemented)
- **Single Source of Truth:** Local Vault (`xp_ledger` + `quests` + `rpg_profile_v1`). Tuyệt đối **không tạo nguồn progression thứ hai**.

---

## 1. Core Domain Entities & Ownership Boundaries

| Entity | ModuleKey | Mutability & Authority | Ghi chú Kiến trúc |
|---|---|---|---|
| `XPEntry` | `xp_ledger` | Append-only verified ledger (`entryId = xpe_<sha256(questId)>`) | Nguồn gốc duy nhất của mọi XP/Level. UI và Gemini không được tự cấp hoặc sửa `deltaXp`. |
| `PersistedRPGProfile` | `rpg_profile` (`rpg_profile_v1`) | Materialized cache có thể tái tạo từ `xp_ledger` qua `buildPersistedRpgProfile()` | Chứa `overallLevel`, `skills.{study,tft,life}`, `achievements[]`, `rewardUnlocks[]`, `ledgerDigest`. |
| `Quest` & `QuestProposal` | `quests` | Vòng đời AI-4.1 → AI-4.4A giữ nguyên | Đề xuất (`pending_approval`) tách biệt hoàn toàn với Quest đã nhận (`accepted`/`completed`). |
| `SkillNode` *(AI-5 Future Extension)* | Sẽ suy dẫn hoặc opt-in metadata tương thích v1 | Read-only derived milestone tree theo từng `SkillProgress` | Gắn kết với Study/TFT/Life quests có cùng focus/category, không tạo DB store mới nếu không có migration duyệt. |

## 2. Character Progression & Skill Isolation
- **Character Progression (`overall`):** `overallTotalXp = sum(valid deltaXp)`, `overallLevel` tính qua `computeOverallLevelFromXp()`.
- **Skill Progression (`study | tft | life`):** `skills[cat].totalXp = sum(deltaXp where category === cat)`. Cô lập chặt chẽ: tăng Study không tăng Skill Level của TFT/Life.
- **Invariant Bất biến:** `overall.totalXp === skills.study.totalXp + skills.tft.totalXp + skills.life.totalXp`.

## 3. Achievement Lifecycle (`available -> unlocked` chỉ từ Verified Evidence)
- Mọi Achievement chỉ được mở khóa khi `evaluateEligibleAchievements()` xác nhận có đủ `completedQuests` khớp `xp_ledger` (`entryType === 'quest_completion'`).
- **Sửa lỗi thiết kế trước AI-5:** `ach_week_rhythm_5` phải kiểm tra mọi cửa sổ trượt 7 ngày trong lịch sử `ledgerEntries` thay vì chỉ 7 ngày quanh `latestDateKey` để đảm bảo rebuild không làm mất thành tích đã đạt ở quá khứ.

## 4. Reward Unlock Lifecycle (`available -> redeemed` Monotonic State Machine)
- `RewardUnlock` đại diện cho **phần thưởng tinh thần/tự chọn do người dùng đặt ra** (ví dụ: nghỉ xem 1 tập anime, uống cà phê ngon), **không liên kết giao dịch Finance**.
- Khóa chống trùng: `${triggerType}:${triggerRef}` (`rwd_lvl_<N>`, `rwd_ach_<achievementId>`).
- Trạng thái chỉ đi một chiều: `'available' -> 'redeemed'` kèm `redeemedAt` và `selfConfirmedNote?`. Không bao giờ đảo ngược sang `'available'` để farm.

## 5. Privacy & AI Permission Boundaries
- `xp_ledger` và `rpg_profile` thuộc Vault cục bộ; tuyệt đối không đồng bộ nội dung Finance hay Journal sang Quest Intelligence hay Cloud Coach.
- Gemini / Future Agent chỉ được gợi ý `QuestProposal` và cấu trúc khuyến nghị; mọi tính toán XP, Level, Achievement, Reward đều do Deterministic Engine thực hiện tại Local Vault.

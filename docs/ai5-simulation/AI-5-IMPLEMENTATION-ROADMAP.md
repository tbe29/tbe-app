# AI-5 Implementation Roadmap & Dependency Graph (`docs/ai5-simulation/AI-5-IMPLEMENTATION-ROADMAP.md`)

## 1. Dependency Graph (Local-First · Zero Parallel Progression Store)

```mermaid
flowchart TD
  P0["Phase AI-5.1: XP Engine Historical Achievement & Reward Domain"] --> P1["Phase AI-5.2: Reward Redeem Vault CAS Service"]
  P1 --> P2["Phase AI-5.3: Personal RPG Settings View (Character, Skills, Achievements, Rewards)"]
  P0 --> P3["Phase AI-5.4: Deterministic Skill Tree (Option B DAG)"]
  P3 --> P2
  P2 --> P4["Phase AI-5.5: Future Calendar-Aware & Gemini Coach Opt-In Hooks"]
```

## 2. Chi tiết Các Phase Kiểm thử Độc lập

| Phase | Objective & Scope | Files Likely Affected | Data / Backup / Vault Impact | Acceptance Criteria & Rollback |
|---|---|---|---|---|
| **AI-5.1** | Sửa `ach_week_rhythm_5` quét mọi 7d lịch sử; thêm `redeemRewardUnlock` + validator 1 chiều | `src/domain/quest/xpEngine.ts`, `questValidation.ts` | Không đổi schema DB v1, không đổi XP v1, tương thích 100% backup cũ | Test replay rebuild không mất thành tích/reward cũ; Rollback bằng revert file domain |
| **AI-5.2** | `redeemRewardUnlockRecord` & tùy chỉnh tên reward tự chọn qua CAS `rpg_profile_v1` | `src/features/quest/questExecutionService.ts` | Dùng lại `commitEncryptedMutationBatch` + `MAX_SHARED_PROFILE_CAS_RETRIES` | Test concurrent completion + redeem không mất XP/trạng thái redeem |
| **AI-5.3** | Màn hình RPG Core gọn trong Settings (Character, 3 Skill Cards, Achievements, Reward Redeem, Insights) | `src/features/quest/`, `src/features/settings/` | Read-only trên `rpg_profile_v1` + 1 nút Redeem; Home giữ sạch | Viewport `390×844` không overflow, nút `>= 44px`, A11y pass; tắt bằng ẩn entry UI |
| **AI-5.4** | Bổ sung `skillTree.ts` thuần suy diễn `Option B DAG` (`6 node/nhánh`) | `src/domain/quest/skillTree.ts` | Zero persistence mới (suy dẫn từ `xp_ledger` + `completedQuests`) | Test `specialist` không bị dead-end, zero purchase/RNG |
| **AI-5.5** | Kết nối `calendarContext` khi có Calendar OAuth & Gemini Coach opt-in qua `ai-gateway` | `GoogleCalendarSection` / `questIntelligencePipeline` | Chỉ chạy khi user bật quyền; Finance/Journal khóa cứng | Budget `<= 50k VND` (0 VND mặc định); tắt bằng feature flag OFF |

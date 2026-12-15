# MyLife — AI-5: Personal RPG Core Architecture & Readiness Design

- **Document ID:** `AI-5-PERSONAL-RPG-ARCHITECTURE-DESIGN`
- **Status:** DESIGN & READINESS ARCHITECTURE COMPLETE (Chưa triển khai code AI-5)
- **Companion Docs:**
  - [AI-5-DOMAIN-MODEL.md](file:///D:/MyLife/docs/AI-5-DOMAIN-MODEL.md)
  - [AI-5-PROGRESSION-ECONOMY.md](file:///D:/MyLife/docs/AI-5-PROGRESSION-ECONOMY.md)
  - [AI-5-UI-EXPERIENCE.md](file:///D:/MyLife/docs/AI-5-UI-EXPERIENCE.md)
  - [AI-5-MIGRATION-AND-ROLLBACK.md](file:///D:/MyLife/docs/AI-5-MIGRATION-AND-ROLLBACK.md)
  - [AI-5-TEST-STRATEGY.md](file:///D:/MyLife/docs/AI-5-TEST-STRATEGY.md)
  - [AI-5-IMPLEMENTATION-ROADMAP.md](file:///D:/MyLife/docs/AI-5-IMPLEMENTATION-ROADMAP.md)

---

## 1. Tầm nhìn Kiến trúc Personal RPG Core
MyLife phát triển thành hệ thống Personal RPG tinh gọn giúp người dùng rèn luyện 3 trụ cột **Study / Knowledge**, **TFT / Strategy**, và **Life / Personal Development** trên một nhân vật tổng thể duy nhất:
- **Nguồn chân lý duy nhất (`Single Source of Truth`):** Mọi XP, Overall Level, Skill Level, Achievement và Reward Unlock đều bắt nguồn duy nhất từ `xp_ledger` kết hợp `quests` đã xác thực trong Local Vault; tuyệt đối không dựng nguồn tiến độ song song và không để UI hay Gemini tự quyết định XP.
- **24 Thành tố Kiến trúc Đã Thiết kế Đầy đủ:**
  1–5. *Domain Model, Character & Skill Progression, Level Curve, XP Economy* → chi tiết tại `AI-5-DOMAIN-MODEL.md` & `AI-5-PROGRESSION-ECONOMY.md`.
  6–8. *Achievement Lifecycle, Reward Lifecycle (self-chosen non-financial), Skill Tree Derived Model* → một chiều `available -> redeemed`, chống duplicate trigger key `${triggerType}:${triggerRef}`, sửa `ach_week_rhythm_5` hỗ trợ cửa sổ 7 ngày lịch sử.
  9–11. *Quest Integration, AI Recommendation Integration, Progress Visualization* → kế thừa AI-4.4B/C/D/4.5/4.6 với Planner 3 trạng thái lịch rảnh (`available | unavailable | unknown`).
  12–15. *Local-First, VaultRepository CAS Integration, Backup Compatibility, Offline Behavior* → dùng `commitEncryptedMutationBatch` + `MAX_SHARED_PROFILE_CAS_RETRIES`, hoạt động 100% offline trên IndexedDB v1.
  16–20. *Future Gemini, Background Agent, Privacy/Permission Boundaries, Cost Constraints (<= 50k VND / 0 VND)* → chi tiết tại `AI-5-IMPLEMENTATION-ROADMAP.md`, khóa cứng quyền đọc/ghi đối với `finance` và `journal`.
  21–24. *Migration Strategy, Rollback Strategy, Test Strategy, UI Architecture* → chi tiết tại `AI-5-MIGRATION-AND-ROLLBACK.md`, `AI-5-TEST-STRATEGY.md`, và `AI-5-UI-EXPERIENCE.md`.

---

## 2. Kết luận Mức độ Sẵn sàng Hiện tại (AI-4.8 Verification)
1. **Đã sẵn sàng làm nền:** `xp_ledger`, `rpg_profile_v1` + `ledgerDigest`, cơ chế CAS retry an toàn khi hoàn thành nhiều Quest đồng thời (`completeQuestRecord` sau bản vá TOCTOU `AI-4.8C`), và khả năng tái tạo Profile từ Ledger đều đã qua kiểm chứng thực tế.
2. **Việc cần hoàn tất ở bước đầu AI-5:** (a) nâng cấp `ach_week_rhythm_5` sang quét mọi cửa sổ 7 ngày trong lịch sử Ledger; (b) triển khai `redeemRewardUnlockRecord` CAS một chiều; (c) xây dựng giao diện Personal RPG Core trong Settings mà không tăng độ phức tạp của Home.

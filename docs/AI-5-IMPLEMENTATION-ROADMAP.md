# MyLife — AI-5 Implementation Roadmap & Future Integrations

- **Document ID:** `AI-5-IMPLEMENTATION-ROADMAP`
- **Status:** `AI-5.1 → AI-5.4 IMPLEMENTED & VERIFIED LOCAL` (`AI-5.5` Cloud/Calendar/Gemini vẫn giữ `NOT IMPLEMENTED / OFF`)

---

## 1. Lộ trình Triển khai AI-5 (Local-First) — Cập nhật Trạng thái Thực tế

| Giai đoạn | Phạm vi đã triển khai / kế hoạch | Trạng thái | Báo cáo |
|---|---|---|---|
| **AI-5.1 — Personal RPG Core** | Sửa `ach_week_rhythm_5` lịch sử + thêm `ach_recovery_return`, `CharacterProfile` tương thích ngược, `skillProgression.ts`, `skillTree.ts` (`Option B DAG` 18 nodes), `rewardCatalog.ts`, `redeemRewardUnlockRecord()`, `loadRpgProjection()` | **IMPLEMENTED & TESTED (Local)** | [AI-5.1 Report](file:///D:/MyLife/docs/AI-5.1-PERSONAL-RPG-CORE-REPORT.md) |
| **AI-5.2 — Personal RPG Dashboard** | Xây dựng [RpgDashboardSection.tsx](file:///D:/MyLife/src/features/rpg/RpgDashboardSection.tsx) trong `Settings > Cá nhân > Hồ sơ RPG & Kỹ năng` (Character Card, Modal chỉnh sửa, Skill Progress, Skill Tree DAG UI, Achievements & Reward Redemption), CSS Dark Navy/Purple + Gold/Cyan | **IMPLEMENTED, TESTED & BROWSER VERIFIED (Local)** | [AI-5.2 Report](file:///D:/MyLife/docs/AI-5.2-PERSONAL-RPG-DASHBOARD-REPORT.md) |
| **AI-5.3 — Quest Intelligence & AI Coach** | Tạo [aiCoach.ts](file:///D:/MyLife/src/domain/quest/aiCoach.ts), tích hợp `aiCoach` vào `questIntelligencePipeline.ts` và hiển thị bối cảnh kỹ năng/lịch rảnh/bước tiếp theo trên [QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx) (100% synthetic/deterministic) | **IMPLEMENTED, TESTED & BROWSER VERIFIED (Local)** | [AI-5.3 Report](file:///D:/MyLife/docs/AI-5.3-QUEST-INTELLIGENCE-REPORT.md) |
| **AI-5.4 — Progression Balance & Long-Term Review** | Mở rộng [xpEconomySimulator.ts](file:///D:/MyLife/simulators/ai5/xpEconomySimulator.ts) chạy production rules qua `7/30/90/180/365` ngày + spam-farm + nghỉ dài `>= 45 ngày`, bảo toàn `XP_FORMULA_VERSION = 'v1'` | **IMPLEMENTED & VERIFIED (Local)** | [AI-5.4 Report](file:///D:/MyLife/docs/AI-5.4-PROGRESSION-BALANCE-REPORT.md) |
| **AI-5.5 — Future Calendar & Gemini Opt-In** | Nối `GoogleCalendarSection` -> `calendarContext` & `GeminiFreeSyntheticProvider` qua `ai-gateway` (cần phê duyệt hạ tầng/key riêng) | **NOT IMPLEMENTED (Future Scope)** | — |

---

## 2. Thiết kế Tích hợp Tương lai (AI Coach, Calendar, Gemini & Background Agent)

1. **Calendar-Aware Quest Planning (`Google Calendar` đã có):**
   - Chỉ khi người dùng mở khóa/cho phép đọc `freeMinutes` thực tế từ Google Calendar OAuth hiện tại trong phiên, truyền `calendarContext: { permissionGranted: true, status: 'available' | 'unavailable', freeMinutes, capturedAtIso }` vào `questPlanner.ts`.
   - Khi Calendar chưa kết nối hoặc hết hạn snapshot (`> 6h`), Planner giữ `unknown` và tuyệt đối không giả định rảnh `30/60/90` phút.
2. **Future Gemini Integration & Background Agent (<= 50.000 VND/tháng, ưu tiên 0 VND):**
   - Gemini / Background Agent chỉ tạo `QuestProposal` gợi ý hoặc `AI-Inferred` tóm tắt ở tầng đề xuất, không bao giờ tự ghi XP, không tự mở khóa Achievement hay duyệt Quest.
   - Mọi tính toán XP, Level, Achievement, Reward luôn chạy qua Deterministic Engine trên Local Vault.
   - Luôn tôn trọng Permission Boundary: khóa tuyệt đối `finance` và `journal` ở mọi đường đồng bộ Cloud/Agent.

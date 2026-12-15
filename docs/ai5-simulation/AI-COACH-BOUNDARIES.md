# AI-5 AI Coach Responsibility Model (`docs/ai5-simulation/AI-COACH-BOUNDARIES.md`)

## 1. Phân quyền Tuyệt đối: AI Coach vs Deterministic RPG Engine

| Quyền hạn | AI Coach (Rule / Future Gemini) | Deterministic Local Engine (`xpEngine` / `Vault`) |
|---|---|---|
| Phân tích tiến độ (`AI-4.4C`) & giải thích xu hướng | **Được phép** (gắn `causalInferenceAllowed: false`) | Cung cấp dữ liệu xác thực `Observed` / `User-Confirmed` |
| Đề xuất Quest / Skill nên luyện / điều chỉnh mục tiêu | **Được phép** ở tầng `pending_approval` | Xác thực schema, lọc injection, ép boundary `AI-4.1` |
| Đề xuất Achievement / bước nhỏ phù hợp | **Được phép** (chỉ gợi ý bước thực hành) | Tự kiểm tra điều kiện mở khóa trên `xp_ledger` |
| Tự tạo XP / sửa `xp_ledger` / sửa `overallLevel` | **BỊ CẤM TUYỆT ĐỐI** | Độc quyền tính toán tại Local (`XP_FORMULA_VERSION = 'v1'`) |
| Tự mở Achievement / tự redeem Reward / tự accept Quest | **BỊ CẤM TUYỆT ĐỐI** | Yêu cầu người dùng tự thực hiện & kiểm chứng tiêu chí |
| Bịa thời gian rảnh (`30/60/90p`) / kết luận lười từ thiếu dữ liệu | **BỊ CẤM TUYỆT ĐỐI** | Giữ `availability: unknown` & `insufficient_data` |

## 2. Luồng Dữ liệu Chuẩn (Tương thích Gemini Tương lai, Local-First Hiện tại)

```text
[Vault Observed + User-Confirmed Data] (NO Finance / NO Journal)
   │
   ▼
[AI Insight (Local Deterministic hoặc Future Gemini Free Snapshot)]
   │   • Chỉ tóm tắt/giải thích không nhân quả
   ▼
[Validated Recommendation + Deterministic Rules] (`recommendationEngine` + `questPlanner`)
   │   • Lọc injection, TFT controllable check, Study grounding, Availability 3-state
   ▼
[Pending Proposal Staging] (`pending_approval`, tối đa 3 pending / 3 ngày)
   │
   ▼
[Explicit User Approval] (`questApprovalService` → tạo Quest + TaskItem)
   │
   ▼
[User Execution & Criteria Verification] (`questExecutionService`)
   │
   ▼
[Verified XP Ledger & RPG Profile Atomic Commit] (`xp_ledger` → `rpg_profile_v1`)
```

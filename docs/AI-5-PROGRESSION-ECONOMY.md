# MyLife — AI-5 Progression Economy Specification

- **Document ID:** `AI-5-PROGRESSION-ECONOMY`
- **Status:** DESIGN & AUDIT BASELINE (XP Formula v1 preserved intact)

---

## 1. Level Curve & XP Formula v1
- **Overall Level Threshold (`L -> L+1`):**
  `xpNeeded(L) = 100 + 50*(L - 1) + 25*(L - 1)^2`
  - Lv.1→2: `100 XP`, Lv.2→3: `175 XP`, Lv.3→4: `300 XP`, Lv.4→5: `475 XP`.
- **Skill Level Threshold (`S -> S+1`):**
  `xpNeededSkill(S) = 60 + 30*(S - 1) + 15*(S - 1)^2`
  - Lv.1→2: `60 XP`, Lv.2→3: `105 XP`, Lv.3→4: `180 XP`.
- **Per-Quest XP (`calculateQuestXpV1`):**
  `Base ({ easy: 25, normal: 50, hard: 90, epic: 150 }) + floor(clamp(estMinutes, 10, 120) / 15) * 5 + (criteriaCount - 1) * 5`, trần tối đa `MAX_QUEST_XP_V1 = 200`.

## 2. Kết quả Kiểm toán Kinh tế XP (Observed Simulation)

| Nhóm người dùng | Khối lượng/ngày điển hình | XP/ngày thực nhận | Tốc độ lên cấp | Đánh giá cân bằng |
|---|---|---|---|---|
| **Hoạt động nhẹ** | 1 Quest `easy`/`normal` (15–30p) | `30–65 XP` | Lv.2 Overall sau ~2–3 ngày | Nhẹ nhàng, không tạo áp lực hay streak penalty khi nghỉ |
| **Hoạt động vừa** | 2 `normal` + 1 `easy` | `~160 XP` | Lv.2 trong 1 ngày, Lv.3 sau ~2 ngày | Không bao giờ chạm daily cap `350 XP`, duy trì đều tốt |
| **Cường độ cao** | 3 `hard` + 1 `normal` (`395 XP` raw) | **`350 XP` (Daily Cap)** | Giữ trần ổn định ~1–2 ngày/cấp đầu | Ngăn cày quá sức/burnout; không mất XP của Quest chính nếu chia đều ngày |

## 3. Chống Gian lận / Anti-Farming vs Người dùng Thật
- `MAX_SAME_TITLE_REWARDED_PER_DAY = 3`: Chỉ Quest trùng `normalizedTitleHash` thứ 4 trở đi trong cùng `dateKey` mới nhận `deltaXp = 0` (`antiFarmZeroed: true`). Sinh viên/người luyện tập lặp 1–3 phiên cùng tên trong ngày vẫn nhận 100% XP.
- **TFT Boundary:** Nghiêm cấm thưởng XP theo kết quả trận thắng/LP/Rank; chỉ tính XP cho phiên luyện tập hành vi kiểm soát được (Economy, Scouting, Composition, Decision-making).
- **Zero Break Penalty:** Nghỉ ngơi nhiều ngày không trừ XP, không hạ Level, không phá thành tích đã mở khóa.

## 4. Khuyến nghị Tương lai cho AI-5 (Chưa sửa Formula v1)
- Giữ nguyên `XP_FORMULA_VERSION = 'v1'` để bảo toàn 100% lịch sử XP và Backup/Restore cũ.
- Khi triển khai AI-5: bổ sung nhãn phụ hiển thị *"Lượng XP còn lại trong ngày: `350 - todayXp`"* để người dùng biết minh bạch mà không thấy bị khóa bất ngờ, và khuyến khích Planner đặt tiêu đề phân biệt theo bước/chương khi gợi ý chuỗi học.

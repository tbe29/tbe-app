# AI-5 Progression Curve Comparison (`docs/ai5-simulation/PROGRESSION-CURVE-COMPARISON.md`)

So sánh định lượng 3 đường cong trên cùng dữ liệu XP của `seed = 20261212`:
- **Existing (`E`):** Overall `100 + 50*(L-1) + 25*(L-1)^2` · Skill `60 + 30*(S-1) + 15*(S-1)^2`
- **Gentle (`G`):** Overall `80 + 35*(L-1) + 12*(L-1)^2` · Skill `50 + 25*(S-1) + 8*(S-1)^2`
- **Steeper Long-term (`St`):** Overall `100 + 60*(L-1) + 40*(L-1)^2` · Skill `60 + 40*(S-1) + 25*(S-1)^2`

## 1. Bảng So sánh Level Đạt Được (Overall Level)

| Archetype | 30d (`G / E / St`) | 90d (`G / E / St`) | 180d (`G / E / St`) | 365d (`G / E / St`) |
|---|---|---|---|---|
| `casual_learner` | `3 / 3 / 3` | `5 / 4 / 4` | `6 / 5 / 5` | `8 / 7 / 6` |
| `consistent_learner` | `8 / 6 / 6` | `11 / 9 / 8` | `14 / 11 / 10` | `18 / 14 / 12` |
| `balanced_player` | `8 / 7 / 6` | `12 / 10 / 8` | `15 / 12 / 11` | `20 / 16 / 14` |
| `specialist` | `8 / 7 / 6` | `12 / 10 / 9` | `16 / 13 / 11` | `21 / 17 / 15` |
| `intensive_learner` | `11 / 9 / 8` | `16 / 13 / 12` | `21 / 17 / 14` | `26 / 21 / 18` |

## 2. Đánh giá Trade-off từng Phương án
1. **Gentle Curve (`G`):** Người mới lên Lv.3 trong tháng đầu tương đương `E`, nhưng người học đều vọt lên `Lv.18–26` trong 1 năm (`26` level/năm gây lạm phát Reward ticket và cảm giác bậc quá nhanh ở trung hạn).
2. **Steeper Long-term (`St`):** Giữ trần late-game gọn hơn (`Lv.12–18`), nhưng khiến `casual_learner` kẹt từ `Lv.4 → Lv.5` gần nửa năm (`> 100` ngày) và giảm động lực giai đoạn 30–90 ngày.
3. **Existing Quadratic (`E` — KHUYẾN NGHỊ GIỮ NGUYÊN):**
   - **Ưu điểm:** Khởi đầu nhanh cho mọi nhóm (`Lv.3–7` trong 30 ngày đầu), trung hạn đều đặn (`Lv.14–17` sau 1 năm với người học đều/cân bằng), không bão hòa quá sớm nhưng cũng không bất khả thi (`intensive_learner` đạt `Lv.21` sau 1 năm).
   - **Bảo toàn dữ liệu tuyệt đối:** Không làm thay đổi lịch sử XP, không cần migration hay tính lại Level người dùng đã có.
   - **Đạo đức:** Không dùng daily streak bắt buộc, không trừ XP khi nghỉ, không reset tiến độ và không cần thêm diminishing returns phức tạp ngoài trần an toàn `350 XP/ngày`.

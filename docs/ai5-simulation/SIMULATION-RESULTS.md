# AI-5 Simulation Results (`docs/ai5-simulation/SIMULATION-RESULTS.md`)

Dữ liệu thực tế chạy từ [xpEconomySimulator.ts](file:///D:/MyLife/simulators/ai5/xpEconomySimulator.ts) (`seed = 20261212`):

## 1. Bảng Kết quả Tổng hợp (`5 Archetypes × 4 Horizons`)

| Archetype | Ngày | Quest/tuần | Hoàn thành | Reject/Cancel | Defer | Tổng Phút | Break >=7d | Anti-Farm (0 XP) | Ngày Chạm Cap 350 | XP Bị Cắt | Overall XP (S / T / L) | Overall Lv (S / T / L) | Ngày Đạt Lv2 / Lv5 / Lv10 | Ach / Reward |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `casual_learner` | 30 | 1.63 | 7 | 1 | 2 | 203 | 1 | 0 | 0 | 0 | **390** (120 / 120 / 150) | **Lv.3** (2/2/2) | d6 / — / — | 1 / 3 |
| `casual_learner` | 90 | 1.40 | 18 | 6 | 7 | 485 | 4 | 0 | 0 | 0 | **920** (440 / 120 / 360) | **Lv.4** (4/2/4) | d6 / — / — | 1 / 4 |
| `casual_learner` | 180 | 1.24 | 32 | 13 | 11 | 889 | 11 | 0 | 0 | 0 | **1,630** (770 / 350 / 510) | **Lv.5** (5/4/4) | d6 / d98 / — | 4 / 8 |
| `casual_learner` | 365 | 1.32 | 69 | 22 | 18 | 1,823 | 21 | 0 | 0 | 0 | **3,210** (1,400 / 700 / 1,110) | **Lv.7** (6/5/6) | d6 / d98 / — | 4 / 10 |
| `consistent_learner` | 30 | 8.87 | 38 | 7 | 0 | 1,260 | 0 | 0 | 0 | 0 | **2,480** (1,230 / 640 / 610) | **Lv.6** (6/5/4) | d1 / d12 / — | 5 / 10 |
| `consistent_learner` | 90 | 7.08 | 91 | 13 | 4 | 3,049 | 0 | 0 | 0 | 0 | **6,145** (2,945 / 1,290 / 1,910) | **Lv.9** (8/6/7) | d1 / d12 / — | 6 / 14 |
| `consistent_learner` | 180 | 7.04 | 181 | 19 | 5 | 6,039 | 1 | 0 | 0 | 0 | **12,065** (5,745 / 2,620 / 3,700) | **Lv.11** (10/8/9) | d1 / d12 / d112 | 6 / 16 |
| `consistent_learner` | 365 | 7.04 | 367 | 34 | 19 | 12,243 | 1 | 0 | 0 | 0 | **24,570** (11,555 / 5,425 / 7,590) | **Lv.14** (13/10/11) | d1 / d12 / d112 | 6 / 19 |
| `intensive_learner` | 30 | 19.83 | 85 | 12 | 2 | 3,640 | 0 | 1 | 8 | 1,195 | **7,175** (4,025 / 2,460 / 690) | **Lv.9** (9/8/5) | d1 / d4 / — | 6 / 14 |
| `intensive_learner` | 90 | 18.20 | 234 | 32 | 16 | 10,134 | 1 | 1 | 27 | 3,080 | **19,830** (10,385 / 6,160 / 3,285) | **Lv.13** (13/10/8) | d1 / d4 / d34 | 6 / 18 |
| `intensive_learner` | 180 | 17.97 | 462 | 63 | 43 | 19,758 | 1 | 1 | 50 | 5,030 | **39,410** (23,850 / 10,490 / 5,070) | **Lv.17** (17/13/10) | d1 / d4 / d34 | 6 / 22 |
| `intensive_learner` | 365 | 17.95 | 936 | 139 | 85 | 40,164 | 2 | 2 | 102 | 9,900 | **79,135** (47,030 / 19,755 / 12,350) | **Lv.21** (21/16/13) | d1 / d4 / d34 | 6 / 26 |
| `specialist` | 30 | 8.40 | 36 | 4 | 2 | 1,473 | 0 | 0 | 1 | 5 | **3,150** (3,030 / 60 / 60) | **Lv.7** (8/2/2) | d1 / d11 / — | 4 / 10 |
| `specialist` | 90 | 8.01 | 103 | 14 | 7 | 4,107 | 0 | 0 | 1 | 5 | **8,930** (7,855 / 600 / 475) | **Lv.10** (11/4/4) | d1 / d11 / d79 | 5 / 14 |
| `specialist` | 180 | 8.94 | 230 | 35 | 13 | 8,724 | 0 | 0 | 1 | 5 | **18,555** (16,560 / 950 / 1,045) | **Lv.13** (15/5/5) | d1 / d11 / d79 | 6 / 18 |
| `specialist` | 365 | 9.28 | 484 | 62 | 36 | 18,536 | 0 | 0 | 8 | 190 | **39,905** (35,845 / 2,320 / 1,740) | **Lv.17** (19/7/7) | d1 / d11 / d79 | 6 / 22 |
| `balanced_player` | 30 | 8.40 | 36 | 4 | 2 | 1,397 | 0 | 0 | 1 | 5 | **2,945** (915 / 1,115 / 915) | **Lv.7** (5/6/5) | d1 / d11 / — | 6 / 12 |
| `balanced_player` | 90 | 7.93 | 102 | 13 | 7 | 3,780 | 0 | 0 | 1 | 5 | **8,025** (2,205 / 2,995 / 2,825) | **Lv.10** (7/8/8) | d1 / d11 / d89 | 6 / 15 |
| `balanced_player` | 180 | 8.63 | 222 | 30 | 13 | 7,821 | 1 | 0 | 1 | 5 | **16,265** (4,885 / 5,560 / 5,820) | **Lv.12** (10/10/10) | d1 / d11 / d89 | 6 / 17 |
| `balanced_player` | 365 | 9.11 | 475 | 62 | 36 | 16,834 | 1 | 0 | 7 | 35 | **35,330** (11,495 / 11,760 / 12,075) | **Lv.16** (13/13/13) | d1 / d11 / d89 | 6 / 21 |

## 2. Biểu đồ So sánh Tiến độ Level qua 365 Ngày (`Existing Curve`)

```text
Overall Level sau 365 ngày (mỗi █ ≈ 1 level):
casual_learner      Lv.7   ███████
consistent_learner  Lv.14  ██████████████
balanced_player     Lv.16  ████████████████
specialist          Lv.17  █████████████████   (Study Lv.19 · TFT Lv.7 · Life Lv.7)
intensive_learner   Lv.21  █████████████████████
```

## 3. Phân tích Thực chứng từ Kết quả Mô phỏng
1. **Động lực đầu game (`Early-game`) rất tốt:** Ngay cả `casual_learner` (`1.63` quest/tuần, `203` phút/tháng) vẫn đạt Overall **Lv.2** ở ngày thứ `6` và **Lv.3** hết tháng đầu, cùng cả 3 Skill đạt Lv.2.
2. **Bảo toàn tuyệt đối sau kỳ nghỉ dài (`Long-break Recovery`):** `casual_learner` trải qua `21` quãng nghỉ `>= 7` ngày trong 1 năm mà không mất XP, vẫn tăng dần lên `Lv.7` và mở `10` reward tickets.
3. **Daily Cap `350 XP` hoạt động đúng ý đồ chống kiệt sức:** `consistent_learner` (`7` quest/tuần) và `balanced_player` (`~9` quest/tuần) hầu như không chạm cap (`0` ngày ở consistent; `7` ngày với tổng `35 XP` bị cắt ở balanced). Chỉ `intensive_learner` (`18` quest/tuần) chạm cap `102/365` ngày (`9,900 XP` bị hãm).
4. **Diminishing Returns (`250 XP/day` 0.5x) vs Hard Cap `350 XP`:** Thử nghiệm riêng trên `intensive_learner (365d)` cho thấy giảm tốc sau `250 XP` chỉ hạ tổng XP từ `79,135` xuống `78,255` (vẫn đạt `Lv.21`, Study `21`, TFT `16`, Life `13`), trong khi phức tạp hóa công thức cho người dùng hiểu. **Kết luận:** Không cần thêm diminishing returns.
5. **Bằng chứng Specialist vs Balanced Fairness:** `specialist` (90% Study) đạt Study **Lv.19** (vượt xa Lv.13 của `balanced_player`), nhưng vẫn nâng được TFT/Life lên **Lv.7** mỗi khi chạm nhẹ, không bị bóp nghẹt hay trở thành vô nghĩa.
6. **Bằng chứng Cố định Khuyết điểm `ach_week_rhythm_5`:** `consistent_learner` chạm nhịp 5 ngày/tuần trong năm nhưng chỉ cần giảm nhẹ ở 7 ngày cuối năm trước mốc rebuild sẽ bị mất thành tích nếu giữ quy tắc single-date cũ — xác nhận cần bản vá lịch sử ở `AI-5.1`.

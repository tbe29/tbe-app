# MYLIFE — AI-5.4 PROGRESSION BALANCE & LONG-TERM EXPERIENCE REPORT

**Trạng thái:** **PASS (Long-Term Balance Audit & Adversarial Simulation Verified)**  
**Ngày hoàn tất:** 2026-12-13 (`+07:00`)  
**Nguyên tắc bắt buộc:** Không âm thầm thay đổi `XP_FORMULA_VERSION = 'v1'`, không chỉnh điểm XP lịch sử, không migrate DB phá vỡ tương thích ngược. Mọi mô phỏng dùng dữ liệu synthetic qua đúng các hàm domain thật (`evaluateCompletionXpAward`, `buildRpgProfileFromLedger`, `evaluateSkillTree`, `evaluateEligibleAchievements`, `evaluateEligibleRewardUnlocks`, `evaluateUnlockedCosmeticRewards`).

---

## 1. Bảng Cân Bằng 5 Archetypes qua 7, 30, 90, 180, 365 ngày (`seed = 20261212`)

Chạy trực tiếp qua [xpEconomySimulator.ts](file:///D:/MyLife/simulators/ai5/xpEconomySimulator.ts) (`runAi5FullBalanceMatrix`) trong [phase-ai5.4-progression-balance.test.ts](file:///D:/MyLife/tests/phase-ai5.4-progression-balance.test.ts):

| Archetype | Ngày | Quest xong | Tổng XP | Overall Lv | Skills (S/T/L) | Skill Tree | Achievements | Tickets | Cosmetics | Cap Clip |
| --- | ---: | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: |
| `casual_learner` | 7 | 2 | 120 | **Lv.2** | 1 / 2 / 2 | `2/18` (`0/1/1`) | 1/7 | 2 | 2/13 | 0 |
| `casual_learner` | 30 | 5 | 240 | **Lv.2** | 1 / 2 / 2 | `5/18` (`1/1/3`) | 2/7 | 3 | 3/13 | 0 |
| `casual_learner` | 90 | 20 | 1,010 | **Lv.4** | 4 / 2 / 4 | `10/18` (`5/1/4`) | 3/7 | 6 | 6/13 | 0 |
| `casual_learner` | 180 | 32 | 1,630 | **Lv.5** | 4 / 4 / 5 | `13/18` (`5/4/4`) | 5/7 | 9 | 8/13 | 0 |
| `casual_learner` | 365 | 65 | 3,140 | **Lv.7** | 6 / 5 / 6 | `18/18` (`6/6/6`) | 5/7 | 11 | 11/13 | 0 |
| `consistent_learner` | 7 | 11 | 650 | **Lv.4** | 3 / 3 / 2 | `8/18` (`4/3/1`) | 2/7 | 5 | 5/13 | 0 |
| `consistent_learner` | 30 | 35 | 2,320 | **Lv.6** | 6 / 4 / 5 | `15/18` (`6/4/5`) | 5/7 | 10 | 9/13 | 0 |
| `consistent_learner` | 90 | 97 | 6,550 | **Lv.9** | 8 / 6 / 8 | `18/18` (`6/6/6`) | 6/7 | 14 | 12/13 | 0 |
| `consistent_learner` | 180 | 175 | 11,945 | **Lv.11** | 10 / 7 / 10 | `18/18` (`6/6/6`) | 7/7 | 17 | 13/13 | 0 |
| `consistent_learner` | 365 | 358 | 24,260 | **Lv.14** | 13 / 10 / 12 | `18/18` (`6/6/6`) | 7/7 | 20 | 13/13 | 0 |
| `intensive_learner` | 7 | 15 | 1,150 | **Lv.5** | 4 / 4 / 2 | `10/18` (`5/4/1`) | 4/7 | 8 | 7/13 | 4 |
| `intensive_learner` | 30 | 67 | 6,135 | **Lv.9** | 9 / 7 / 5 | `18/18` (`6/6/6`) | 6/7 | 14 | 12/13 | 16 |
| `intensive_learner` | 90 | 198 | 17,480 | **Lv.13** | 12 / 10 / 8 | `18/18` (`6/6/6`) | 7/7 | 19 | 13/13 | 24 |
| `intensive_learner` | 180 | 448 | 38,780 | **Lv.17** | 16 / 12 / 11 | `18/18` (`6/6/6`) | 7/7 | 23 | 13/13 | 68 |
| `intensive_learner` | 365 | 919 | 80,160 | **Lv.21** | 21 / 16 / 14 | `18/18` (`6/6/6`) | 7/7 | 27 | 13/13 | 152 |
| `specialist` (Study 90%) | 7 | 12 | 980 | **Lv.4** | 5 / 2 / 1 | `6/18` (`5/1/0`) | 4/7 | 7 | 7/13 | 1 |
| `specialist` (Study 90%) | 30 | 39 | 3,305 | **Lv.7** | 8 / 2 / 2 | `8/18` (`6/1/1`) | 4/7 | 10 | 8/13 | 1 |
| `specialist` (Study 90%) | 90 | 127 | 10,765 | **Lv.11** | 12 / 4 / 4 | `15/18` (`6/5/4`) | 5/7 | 15 | 9/13 | 2 |
| `specialist` (Study 90%) | 180 | 233 | 20,155 | **Lv.13** | 15 / 5 / 6 | `18/18` (`6/6/6`) | 6/7 | 18 | 12/13 | 3 |
| `specialist` (Study 90%) | 365 | 448 | 37,120 | **Lv.16** | 19 / 8 / 7 | `18/18` (`6/6/6`) | 7/7 | 22 | 13/13 | 4 |
| `balanced_player` | 7 | 12 | 750 | **Lv.4** | 2 / 3 / 4 | `9/18` (`1/3/5`) | 2/7 | 5 | 5/13 | 0 |
| `balanced_player` | 30 | 39 | 2,790 | **Lv.7** | 5 / 5 / 6 | `17/18` (`5/6/6`) | 6/7 | 12 | 11/13 | 0 |
| `balanced_player` | 90 | 127 | 9,145 | **Lv.10** | 8 / 8 / 8 | `18/18` (`6/6/6`) | 6/7 | 15 | 12/13 | 1 |
| `balanced_player` | 180 | 220 | 16,670 | **Lv.12** | 10 / 10 / 10 | `18/18` (`6/6/6`) | 7/7 | 18 | 13/13 | 1 |
| `balanced_player` | 365 | 437 | 31,810 | **Lv.15** | 12 / 13 / 13 | `18/18` (`6/6/6`) | 7/7 | 21 | 13/13 | 1 |

---

## 2. Kiểm Tra Đối Kháng (Adversarial Balance & Abuse Probes)

1. **`trivial_spam_farmer` (10 Easy Quest trùng tên/ngày x 30 ngày = 300 Quest):**
   - `antiFarmZeroedCount = 210` (đúng `30 * (10 - 3)`: toàn bộ lượt lặp từ thứ 4/ngày nhận `0 XP`).
   - Chỉ đạt `2,700 XP` (**Lv.6**, Study Lv.8) và **bị chặn ở `3/18` nút Skill Tree (`st_study_core`, `st_study_focus`, `st_study_recall`)** vì các nút còn lại yêu cầu đa dạng tiêu đề (`minUniqueTitles`) và thử thách `Hard`. Không thể spam Easy để mở trọn cây kỹ năng.
2. **`long_break_reentry` (hoạt động 10 ngày -> nghỉ 45 ngày -> quay lại đến ngày 70, 25 Quest):**
   - Đạt `1,500 XP` (**Lv.5**), `0` XP bị trừ khi nghỉ, `ach_week_rhythm_5` **không bị mất**, đồng thời mở khóa **`ach_recovery_return`**, nâng tổng thành tích lên `4/7` và `8` phiếu tự thưởng.
3. **Cô lập lệch nhánh (`specialist` 90% Study):**
   - Chỉ trong 30 ngày đã khai thông **`6/6` nút Study** mà không bị ép cày TFT hoặc Life; TFT (`Lv.2`) và Life (`Lv.2`) giữ trạng thái trung thực `1/6` và `1/6` ở mốc 30 ngày.

---

## 3. Đánh Giá Rủi Ro Cân Bằng & Đề Xuất (Không Thay Đổi Formula v1)

- **Không phát hiện lỗi lạm phát XP hay reward starvation:** Toàn bộ đường cong XP Formula v1 giữ nhịp tăng hợp lý từ `Lv.2` ở ngày đầu/tuần đầu đến `Lv.7–21` sau 1 năm; daily cap `350 XP` kìm hãm rõ rệt cường độ cày quá sức (`152` lần cắt cap ở `intensive_learner`).
- **Ba quan sát đề xuất giữ cho giai đoạn sau (`AI-6` — không cần sửa `v1` bây giờ):**
  1. **Mở rộng Tier 4 Skill Tree dài hạn (> 90 ngày):** Vì `intensive_learner` mở `18/18` nút Skill Tree vào khoảng ngày 30 và `consistent_learner` vào ngày 90, phiên bản sau (`AI-6`) có thể nối thêm **nút Tier 4 (`Skill Lv.8–10`)** sau Capstone mà không ảnh hưởng nút 1–18 hay XP lịch sử.
  2. **Mở rộng `REWARD_CATALOG_V1` cho cấp cao (> Lv.4):** Người dùng cường độ cao nhận tới `27` reward tickets nhưng hiện mới có `13` vật phẩm trang trí cố định trong catalog (các cấp sau vẫn nhận đều phiếu tự thưởng `"Phần thưởng tự chọn Cấp N"` nên không bị đói thưởng). Có thể bổ sung thêm danh hiệu/khung ở `Lv.6/8/10/15` trong tương lai chỉ bằng cách nối mảng `REWARD_CATALOG_V1`.
  3. **Liên kết `relatedGoalId` cho Life Capstone:** Nút `st_life_capstone` và thành tích `ach_life_architect_10` yêu cầu gắn tối thiểu 2 mục tiêu (`relatedGoalId`); giao diện AI-5.2 đã giải thích rõ lý do này trên thẻ Skill Tree nên người dùng không bị bối rối.

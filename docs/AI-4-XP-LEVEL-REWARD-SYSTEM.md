# MyLife — Phase AI-4: XP, Level, Achievement & Reward System Specification

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Formula Version:** `XP_FORMULA_VERSION = "v1"`
- **Design Principle:** **100% Deterministic, Idempotent, Client-Vault Verified — AI NEVER calculates or grants official XP/Level**
- **Date:** `2026-12-12`

---

## 1. Hệ thống cấp độ hai lớp (Two-Layer Personal RPG)

### 1.1. Overall Level & Skill Level
1. **Overall Level (`overallLevel`):** Phản ánh sự tiến bộ bền bỉ tổng thể của người dùng trên toàn bộ MyLife (Study + TFT + Life).
   - `overallXp = sum(all verified xp_ledger entries)` (bao gồm 100% XP từ cả 3 lĩnh vực).
2. **Skill Level (`skillProgress.study`, `skillProgress.tft`, `skillProgress.life`):** Phản ánh độ thành thạo riêng từng nhánh để người dùng nhìn thấy sự cân bằng cuộc sống:
   - `study`: học tập, ôn bài, hoàn thành Study Quests.
   - `tft`: luyện kỹ năng kiểm soát được trong TFT (VOD review, economy/transition drill).
   - `life`: phát triển cá nhân, hoàn thành bước nhỏ từ Goals/Habits/Daily Life.

> Không cộng XP "rỗng" cho hành động bị động: **chỉ Quest hoàn thành được xác minh tiêu chí (`completed`)** mới sinh `XPLedgerEntry`. Task/Habit thường người dùng tự tick ngoài Quest có thể góp tỷ lệ vào `ProgressSnapshot` để lập kế hoạch, nhưng không tự sinh XP trừ khi thuộc Quest được chấp nhận nhằm tránh lạm phát XP.

---

## 2. Công thức XP minh bạch & Có Versioning (`v1`)

### 2.1. Công thức tính `QuestXP` (Deterministic Function `calculateQuestXpV1`)
Toàn bộ giá trị được tính bằng số nguyên dương dựa trên 3 yếu tố có thể kiểm chứng:

$$\text{QuestXP} = \text{BaseXP}(\text{difficulty}) + \text{EffortBonus}(\text{estMinutes}) + \text{CriteriaBonus}(\text{criteriaCount})$$

Trong đó:
1. **`BaseXP(difficulty)`:**
   - `easy`: **`25 XP`**
   - `normal`: **`50 XP`**
   - `hard`: **`90 XP`**
   - `epic`: **`150 XP`**
2. **`EffortBonus(estMinutes)` (lượng hóa nỗ lực thời gian có trần chống khai thác):**
   - `floor(clamp(estMinutes, 10, 120) / 15) * 5` (tối thiểu `0 XP`, **trần cứng `+40 XP`** tương ứng `>= 120 phút`, không tăng vô hạn nếu nhập số phút khổng lồ).
3. **`CriteriaBonus(criteriaCount)` (thưởng theo độ rõ ràng đầu ra):**
   - `max(0, min(criteriaCount, 3) - 1) * 5` (tối đa **`+10 XP`** khi có đủ `3` tiêu chí kiểm chứng cụ thể).
4. **Trần cứng (Hard Ceiling):**
   - Một Quest đơn lẻ **không bao giờ vượt quá `200 XP`** ở `v1` (ví dụ `Epic + 120p + 3 criteria = 150 + 40 + 10 = 200 XP`).
   - **Trần ngày (`DAILY_XP_CAP_V1`):** Tối đa **`350 XP/ngày`** cho phần thưởng Quest để khuyến khích nhịp đều đặn mỗi ngày thay vì cày ồ ạt một ngày rồi kiệt sức.

**Ví dụ quy đổi chuẩn:**
- `Easy (15p, 1 tiêu chí)`: `25 + 5 + 0` = **`30 XP`**
- `Normal (30p, 2 tiêu chí)`: `50 + 10 + 5` = **`65 XP`**
- `Hard (60p, 3 tiêu chí)`: `90 + 20 + 10` = **`120 XP`**
- `Epic (90p, 3 tiêu chí)`: `150 + 30 + 10` = **`190 XP`** (tối đa `200 XP` tại `>=120p`)

---

## 3. Công thức Level & Bảng cân bằng 10 Level đầu tiên

### 3.1. Đường cong Overall Level (`v1`)
Để Level 1–3 đủ nhanh tạo động lực ban đầu nhưng không lạm phát về sau, sử dụng hàm tăng bậc hai nhẹ (`quadratic scaling` có làm tròn chuẩn tới bội số `25 XP`):

$$\text{XP\_Needed}(L \to L+1) = 100 + 50 \cdot (L - 1) + 25 \cdot (L - 1)^2$$

*(Với `L >= 1` là cấp hiện tại; bắt đầu ở `Level 1` với `0 XP`)*.

### 3.2. Bảng ví dụ cụ thể 10 Level đầu tiên (Overall Level)

*Giả định nhịp sử dụng lành mạnh thực tế: người dùng hoàn thành trung bình **~120 XP/ngày** (ví dụ 2 Quest `Normal 65p` hoặc 1 `Normal` + 1–2 `Easy` mỗi ngày).*

| Level mục tiêu | XP cần cho cấp trước → cấp này | Tổng XP tích lũy đạt cấp (`Cumulative XP`) | Số ngày ước tính thêm (ở nhịp `120 XP/ngày`) | Tổng thời gian tích lũy (ở nhịp `120 XP/ngày`) | Đánh giá nhịp cảm giác RPG |
|---|---|---|---|---|---|
| **Level 1** | — *(Bắt đầu)* | **`0 XP`** | 0 ngày | Ngày 0 | Khởi đầu sạch, 0 XP giả |
| **Level 2** | `100 XP` | **`100 XP`** | ~0.8 ngày | Ngày 1 | Lên cấp ngay ngày đầu nếu xong 2 Quest (~30–60p học/làm) |
| **Level 3** | `175 XP` | **`275 XP`** | ~1.5 ngày | ~2.3 ngày | Tạo đà tuần đầu tiên |
| **Level 4** | `300 XP` | **`575 XP`** | ~2.5 ngày | ~4.8 ngày | Vừa hết tuần 1 (thưởng milestone mở khóa Reward đầu) |
| **Level 5** | `475 XP` | **`1.050 XP`** | ~4.0 ngày | ~8.8 ngày | Sang tuần 2, cảm giác tiến độ rõ rệt |
| **Level 6** | `700 XP` | **`1.750 XP`** | ~5.8 ngày | ~14.6 ngày | ~2 tuần kỷ luật ổn định |
| **Level 7** | `975 XP` | **`2.725 XP`** | ~8.1 ngày | ~22.7 ngày | Tuần 3–4, cần duy trì thói quen |
| **Level 8** | `1.300 XP` | **`4.025 XP`** | ~10.8 ngày | ~33.5 ngày | Hơn 1 tháng kiên trì |
| **Level 9** | `1.675 XP` | **`5.700 XP`** | ~14.0 ngày | ~47.5 ngày | ~1.5 tháng, tránh lên cấp quá nhanh |
| **Level 10** | `2.100 XP` | **`7.800 XP`** | ~17.5 ngày | **~65 ngày (~2 tháng)** | Đạt mốc Master giai đoạn đầu thực sự có giá trị |

### 3.3. Đường cong Skill Level (`Study` / `TFT` / `Life`)
Mỗi nhánh dùng khoảng ~45% quy mô một Skill chuyên sâu -> công thức nhẹ hơn Overall để mỗi kỹ năng có tiến độ riêng:

$$\text{Skill\_XP\_Needed}(S \to S+1) = 60 + 30 \cdot (S - 1) + 15 \cdot (S - 1)^2$$

- Skill Level 2: `60 XP` | Level 3: `165 XP` | Level 4: `345 XP` | Level 5: `630 XP` (~10–15 Quest đúng nhánh).
- Hoàn thành Quest `Study` tăng cả `Skill XP (study)` lẫn `Overall XP`.

---

## 4. Hệ thống Achievement & Reward

### 4.1. Achievement Engine (100% Deterministic, Verifiable Conditions)
Achievement **chỉ được mở khóa bởi local deterministic evaluator** kiểm tra trực tiếp dữ liệu thật trong `quests`, `xp_ledger`, `goals`, `habits`. Không cho phép AI tự sáng tác Achievement hoặc gán thành tích không kiểm chứng được.

| Achievement ID | Tên | Điều kiện kiểm chứng chính xác | Skill / Domain |
|---|---|---|---|
| `ach_first_quest` | Khởi hành | `COUNT(completed quests in xp_ledger) >= 1` | Overall |
| `ach_week_rhythm_5` | Nhịp độ 5 ngày | Có `>= 5` ngày khác nhau trong 7 ngày gần nhất có ít nhất 1 Quest `completed` | Overall |
| `ach_study_scholar_10` | Học giả kiên trì | `COUNT(completed category='study') >= 10` và tổng `estMinutes >= 250` | Study |
| `ach_tft_analyst_5` | Chiến lược gia tỉnh táo | `COUNT(completed category='tft') >= 5` (chỉ tính Quest kiểm soát hành động) | TFT |
| `ach_life_architect_10` | Kiến tạo nếp sống | `COUNT(completed category='life') >= 10` với `>= 2` Goal khác nhau | Life |
| `ach_epic_conqueror` | Chinh phục thử thách lớn | Hoàn thành `1` Quest `difficulty='epic'` với đủ `>= 3` tiêu chí | Overall |

### 4.2. Self-Confirmed Reward System (Hoàn toàn phi tài chính)
- Khi lên **Overall Level** hoặc đạt **Achievement / Goal Milestone**, hệ thống phát hành một **`RewardUnlockTicket`** (lưu trong `'rewards'` module của Local Vault).
- **Người dùng tự tạo danh sách phần thưởng cá nhân trong `Settings`** (ví dụ: *"Nghỉ ngơi xem 1 tập anime"*, *"Đi cafe thư giãn cuối tuần"*, *"Chơi game giải trí 45 phút"*).
- Khi mở khóa ticket, người dùng **chủ động chọn và tự bấm `Xác nhận đã nhận thưởng` (`redeemedAt`)** để ghi lại cảm giác tưởng thưởng thực tế.
- **Ranh giới tuyệt đối:** Không tự động mua sắm, không mở link thanh toán, không tạo/trừ tiền trong module Finance, không gợi ý chi tiêu bằng số dư Living Wallet / Savings Wallet.

---

## 5. Bảo toàn XP Ledger & Chống khai thác hệ thống (Anti-Exploit Design)

| Kịch bản gian lận / khai thác | Cơ chế phòng vệ kỹ thuật bắt buộc |
|---|---|
| **1. Farm XP bằng hoàn thành lại 1 Quest nhiều lần** | `xp_ledger` khóa cứng **`idempotencyKey = "xp_award:" + questId`** và bước `completeQuest()` kiểm tra CAS (`status !== 'completed'`) trước khi tạo entry. Nếu gọi lại 2 lần cùng lúc -> CAS reject + ledger reject, chỉ cộng đúng **1 lần**. |
| **2. Tự tạo/chỉnh hàng loạt Quest "Easy 5p" để cày Level** | (a) Quest `estMinutes < 10` cho `EffortBonus = 0` và nếu tạo liên tiếp quá `3` Quest giống nhau trong 24h (`normalizedTitleHash`) sẽ bị **Daily Anti-Farm Cool-down (`xpAwarded = 0` nhưng vẫn ghi nhận hoàn thành việc)**; (b) Áp trần **`MAX 350 XP / ngày`**; (c) XP luôn lấy từ `xp_ledger` đối chiếu, không lưu con số `totalXp` rời rạc dễ lệch. |
| **3. Sửa tiêu chí hoặc tăng `difficulty`/`estMinutes` sau khi làm xong để ăn nhiều XP hơn** | Khi Quest chuyển sang `in_progress` (hoặc `accepted`), hệ thống lưu **`criteriaHash = sha256(title + difficulty + estMinutes + acceptanceCriteria)`** bất biến. Chỉ được giảm nhẹ khi user chủ động hạ độ khó trước khi xong; **cấm tăng `difficulty` hoặc `estMinutes` sau khi đã `accepted`/`in_progress`**. |
| **4. Lặp lại y hệt cùng một Quest mỗi ngày để farm thành tích** | Achievement kiểm tra đa dạng (`>= 2` Goal khác nhau, kiểm tra `normalizedTitleHash` trùng lặp không tính vào mốc độ khó cao). Planner Cloud cũng tự cooldown `>= 48h` cho Quest trùng `normalizedTitleHash`. |
| **5. AI Prompt Injection lừa AI tự cấp `10.000 XP` hoặc mở Achievement giả** | Trường `xpReward` và `achievement` bị loại bỏ hoàn toàn ở lớp `Action Guard` (`requestSchemas.ts`). Worker chỉ lưu metadata đề xuất; **chính công thức `calculateQuestXpV1()` phía code Deterministic quyết định con số XP chính thức**. |
| **6. Sửa/xóa lịch sử tiến độ (`xp_ledger`) ngoài luồng** | `xp_ledger` là **append-only / immutable** trong UI thông thường. Mọi điều chỉnh (nếu user xác nhận sai lầm thực sự) chỉ thực hiện qua bản ghi bù trừ **`correction` entry (`deltaXp < 0`, ghi rõ `refEntryId` & `reason`)** với Audit Trail, không xóa trắng dòng cũ. |

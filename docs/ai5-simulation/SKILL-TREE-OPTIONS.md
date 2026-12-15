# AI-5 Skill Tree Design & Simulation (`docs/ai5-simulation/SKILL-TREE-OPTIONS.md`)

## 1. Cấu trúc Nội dung 3 Nhánh Đề xuất (Zero RNG, Zero Purchase, Zero Personal OS Lock)
- **Study / Knowledge:** *Core:* Learning Fundamentals → *Nhánh A:* Focus & Deep Work → Memory Recall · *Nhánh B:* Problem Solving → Exam / Applied Mastery *(mở rộng được theo StudyNotes/Goals thực tế)*.
- **TFT / Strategy:** *Core:* Economy Fundamentals → *Nhánh A:* Scouting & Positioning · *Nhánh B:* Composition Flexibility → Decision Making under Timer *(100% hành vi kiểm soát được, cấm LP/Rank)*.
- **Life / Personal Development:** *Core:* Natural Rhythm / Self-Observation → *Nhánh A:* Realistic Planning · *Nhánh B:* Energy & Environment Stewardship *(không bắt giữ chuỗi liên tục)*.

## 2. Kết quả Mô phỏng 3 Phương án Kiến trúc (`365d`, `seed = 20261212`)

| Phương án | Cơ chế Unlock | `casual_learner` (S/T/L · Tổng) | `specialist` Study 90% (S/T/L · Tổng) | `balanced_player` (S/T/L · Tổng) |
|---|---|---|---|---|
| **Option A — Linear Tiered** (`Skill Lv 2,4,6,8,10`, 5 node/nhánh) | Tuyến tính cứng theo Skill Level | `3 / 2 / 3 · 8` | `5 / 3 / 3 · 11` | `5 / 5 / 5 · 15` |
| **Option B — Core + Branching DAG** (`6 node/nhánh`, 1 Core + 2 Nhánh rẽ độc lập + Capstone) | Quests hoàn thành + Skill Level ngưỡng thấp, mở nhánh song song không phụ thuộc chéo | **`5 / 3 / 5 · 13`** | **`6 / 6 / 6 · 18`** | **`6 / 6 / 6 · 18`** |
| **Option C — Open Portfolio Points** (`1 node / 5 quests`) | Đếm số lượng Quest | `5 / 2 / 5 · 12` | `6 / 6 / 3 · 15` | `6 / 6 / 6 · 18` |

## 3. So sánh & Khuyến nghị: **Option B — Core + Branching DAG**
- **Không dead-end & không ép nhánh:** Người dùng chuyên Study (`specialist`) mở trọn nhánh Study sớm mà không cần cày TFT/Life; `casual_learner` vẫn mở khóa được `13` node trong 1 năm thay vì bị nghẽn cổ chai ở bậc tuyến tính `Option A` (`8` node).
- **Tránh farm số lượng dễ dàng:** Kết hợp nhẹ điều kiện số Quest + Skill Level thay vì thuần đếm Quest (`Option C`).
- **Tương thích v1:** Toàn bộ node suy dẫn trực tiếp từ `xp_ledger` + `completedQuests` hiện có, không khóa chức năng thiết yếu của Personal OS và không lưu điểm mua riêng biệt.

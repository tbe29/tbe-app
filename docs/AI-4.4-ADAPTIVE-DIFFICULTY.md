# MyLife — Phase AI-4.4: Adaptive Difficulty & Overload Calibration Design

- **Document ID:** `AI-4.4-ADAPTIVE-DIFFICULTY`
- **Status:** DESIGN-ONLY
- **Principle:** *Thích nghi từ từ dựa trên nhiều tín hiệu có kiểm chứng; không gán nhãn tiêu cực; phân biệt rõ thiếu thời gian với quá sức.*

---

## 1. Mục tiêu thiết kế Adaptive Difficulty

Hệ thống điều chỉnh độ khó của Quest phải giải quyết đồng thời 4 bài toán thực tế của một người dùng cá nhân bận rộn:

1. **Không quá dễ dẫn đến nhàm chán:** Khi người dùng hoàn thành mượt mà nhiều Quest cùng mức, nâng thử thách từng nấc nhỏ.
2. **Không phản ứng thái quá trước 1–2 lần hụt:** Một ngày bận đột xuất hoặc 1 Quest khó hơn dự tính không được phép làm tụt toàn bộ độ khó xuống mức trẻ con.
3. **Phân biệt đúng nguyên nhân gốc rễ:** Thiếu thời gian ≠ Kiến thức quá khó ≠ Mô tả mơ hồ ≠ Người dùng đổi ưu tiên.
4. **Bảo vệ chống kiệt sức (Burnout Guard):** Khi quá tải xảy ra, biện pháp đầu tiên là **giảm số lượng Quest đồng thời và thu nhỏ thời lượng (`estMinutes`)**, không ép tăng tốc và không trừ điểm.

---

## 2. Phân tách 5 nguyên nhân thất bại / trì hoãn (Root-Cause Taxonomy)

Thay vì gộp chung `rejected` / `deferred` / `expired` / `cancelled` vào một chỉ số *"thất bại"* chung chung, Adaptive Engine phân biệt 5 nguyên nhân dựa trên tổ hợp **tín hiệu quan sát được (`Observed`)** + **xác nhận tùy chọn của user (`User-Confirmed`)**:

| Nguyên nhân | Dấu hiệu `Observed` đặc trưng | Xác nhận `User-Confirmed` (nếu user chọn) | Hành động thích nghi đúng |
|---|---|---|---|
| **1. Thiếu thời gian (Time Scarcity)** | Defer nhiều lần hoặc expire đúng vào những ngày Calendar dày / nhiều Task quá hạn; các Quest ngắn (`15–25p`) trong tuần vẫn hoàn thành tốt; hoặc user rút ngắn `estMinutes` lúc Edit trước Accept. | *"Bận / Không đủ thời gian"* | **Giữ nguyên mức độ khó khái niệm**, thu nhỏ **`estMinutes`** (ví dụ từ `60p` → `25p` dạng micro-session) và giảm `maxActive` hiệu dụng cho tới khi tuần bớt dày. **KHÔNG kết luận user yếu kỹ năng.** |
| **2. Quest quá khó (Skill/Effort Overload)** | `startedAt` có nhưng bỏ dở (`cancelled` sau khi thử), hoặc user hạ `difficulty` / tăng `estMinutes` khi Edit, hoặc chỉ hoàn thành các Quest `Easy` trong khi toàn bộ `Hard`/`Epic` bị defer/hủy trong cùng category. | *"Quá khó / Cần bước nhỏ hơn"* | Hạ **1 nấc độ khó** mục tiêu trong riêng category đó (ví dụ `Hard -> Normal`), chia nhỏ thành 2 bước đệm có hướng dẫn ví dụ cụ thể trước khi nâng lại. |
| **3. Quest không rõ ràng (Unclear Criteria)** | User bấm `Edit` sửa lại `title` hoặc `acceptanceCriteriaTexts` nhiều trước khi Accept, hoặc xem chi tiết nhiều lần rồi defer mà `estMinutes` vốn nhỏ (`15–30p`). | *"Chưa rõ cần làm gì"* | **Không hạ độ khó XP**, giữ nguyên mức thử thách nhưng bắt buộc sinh **tiêu chí hoàn thành cụ thể hơn** (có số lượng/đầu ra đo được) hoặc chuyển qua prompt chất lượng cao hơn ở lần lập kế hoạch sau. |
| **4. Quest không còn phù hợp (Relevance Mismatch)** | Bị `reject` ngay ở màn `pending_approval` dù tổng tải thấp và độ khó `Easy`/`Normal`; lặp lại cùng chủ đề/một Goal phụ trong khi user vẫn nhận các Quest khác. | *"Không phù hợp lúc này"* | Đưa chủ đề đó vào **cooldown dài hơn (7 ngày)**, giảm trọng số đề xuất cho topic đó; **không hạ độ khó của toàn category**. |
| **5. Người dùng đổi ưu tiên (Priority Shift)** | `GoalItem` đổi trạng thái/tiêu đề, hoặc user liên tục chọn Accept nhóm `Study` nhưng Reject toàn bộ `TFT`/`Life` (hoặc ngược lại) trong 7 ngày gần nhất. | *"Đang ưu tiên mảng khác"* | Tái phân bổ quota đề xuất sang mảng được ưu tiên trong khi giữ `1` slot tối thiểu (hoặc `0` nếu user tắt mảng kia); không hạ bậc kỹ năng của mảng tạm gác. |

---

## 3. Cơ chế chống phản ứng quá mức (Anti-Overreaction Safeguards)

Để tránh *"nhảy bậc độ khó giật cục"* trước một sự kiện đơn lẻ, Adaptive Difficulty áp dụng **4 lớp giảm chấn toán học hoàn toàn xác định (deterministic)**:

1. **Ngưỡng mẫu tối thiểu (`Minimum Sample Size Gate`):**
   - Trong mỗi `category` (`study | tft | life`), hệ thống cần tối thiểu **`N = 3` sự kiện có ý nghĩa** kể từ lần đổi `targetDifficulty` gần nhất mới được phép xem xét nâng hoặc hạ bậc.
   - 1 hoặc 2 lần defer/cancel đơn lẻ sẽ luôn giữ nguyên mức hiện tại.
2. **Trung bình trượt theo hàm mũ (`EMA`) + Cửa sổ trượt 14 ngày:**
   - Định nghĩa điểm hiệu suất quan sát mỗi phiên `score ∈ [0, 1]` (chỉ tính từ sự kiện đã xảy ra, không tính những ngày user không dùng app):
     - Hoàn thành verified (`completed`, không bị hạ độ khó lúc edit): `1.0` (hoặc `0.85` nếu mất nhiều thời gian hơn dự kiến gấp `> 1.5x` khi có dữ liệu).
     - Hoàn thành nhưng user đã chỉnh xuống dễ hơn: `0.7`.
     - Hoãn vì quá hạn (`deferred > 1 lần`) hoặc hủy giữa chừng (`cancelled`): `0.25`.
   - Công thức cập nhật chậm với `alpha = 0.25`:
     `emaScore_new = 0.25 * score + 0.75 * emaScore_old` *(khởi tạo `emaScore = 0.65` ở cold start)*.
   - Vì `alpha = 0.25`, **một lần hụt duy nhất (`0.25`) chỉ kéo EMA từ `0.75` xuống `0.625`** — vẫn nằm vững trong vùng ổn định `Normal`, hoàn toàn không làm sụt bậc ngay!
3. **Vùng trễ quyết định (`Hysteresis Band`) — Chống dao động lên-xuống:**
   - Khởi đầu mặc định cho category mới: **`targetDifficulty = 'normal'`** (với phiên đầu tiên làm quen có thể xen `1 Easy + 1 Normal`), `maxMinutesHint = 45`.
   - **Điều kiện NÂNG 1 nấc (`Easy -> Normal -> Hard -> Epic`):**
     - `emaScore >= 0.82`
     - **VÀ** có `>= 4` Quest hoàn thành trong `>= 3` ngày khác nhau ở bậc hiện tại trong 14 ngày qua
     - **VÀ** tỷ lệ reject trong category `< 30%`
     - **VÀ** không đang trong trạng thái quá tải.
   - **Điều kiện HẠ 1 nấc (`Epic -> Hard -> Normal -> Easy`):**
     - `emaScore <= 0.42`
     - **VÀ** có `>= 3` tín hiệu quá sức (`cancelled` khi đang làm hoặc `edited down` hoặc user chọn lý do *"Quá khó"*) trong 14 ngày qua
     - *(Nếu nguyên nhân chủ yếu là **Thiếu thời gian**, chỉ hạ `maxMinutesHint`, KHÔNG hạ `targetDifficulty`!)*
   - Khoảng đệm giữa **`0.42` và `0.82`** giữ cho độ khó ổn định lâu dài.
4. **Cooldown giữa hai lần đổi bậc (`48–72 giờ`):**
   - Sau mỗi lần nâng hoặc hạ `targetDifficulty` cho một category, khóa điều chỉnh tự động trong tối thiểu **72 giờ** (và tối thiểu 3 kết cục mới) đối với chính category đó.

---

## 4. Xử lý Quá tải (Workload & Overload Mitigation) & Quay lại sau kỳ nghỉ

### Phát hiện quá tải (Deterministic Trigger)
Hệ thống đánh dấu cờ tạm thời `workloadState = 'overloaded'` khi có từ **2 tín hiệu** sau trở lên:
- `activeQuests >= 4` và có `>= 2` Quest đã quá `suggestedDeadline` hoặc đứng yên ở `accepted` `> 5 ngày` chưa bắt đầu.
- `openTasks >= 12` (hoặc tỷ lệ `overdueTasks / openTasks >= 0.4`).
- Chuỗi `>= 3` lần `deferred` liên tiếp trên các Quest `>= 45 phút`.

### Phản ứng đúng thứ tự ưu tiên khi quá tải:
1. **Bước 1 — Dừng tạo Quest nặng:** Tạm khóa đề xuất `Hard`/`Epic`; chỉ cho phép tối đa `1` Proposal mức `Easy` (`15–25p`) mang tính hỗ trợ giải tỏa tồn đọng hoặc không tạo mới nếu `activeQuests >= 4`.
2. **Bước 2 — Đề xuất tinh gọn danh sách hiện tại (chỉ là Proposal gợi ý cho user duyệt):** Gợi ý gộp/hoãn bớt `1` Quest đang treo lâu hoặc tách `1` Quest `>= 60p` thành bước khởi động `20p`. **Tuyệt đối không tự ý xóa `TaskItem` hay `Quest` của người dùng.**

### Quay lại sau kỳ nghỉ / Gián đoạn sử dụng (`Return-After-Break Policy`)
- Nếu khoảng cách từ lần hoàn thành/tương tác gần nhất `>= 7 ngày`:
  - **Không hạ `SkillProgress.level`, không trừ XP, không tạo điểm phạt hay thông báo trách móc.**
  - Chỉ đặt bộ đệm `reEntrySessionsLeft = 2` (gợi ý 2 Quest khởi động nhẹ nhàng ở mức `Easy` / `Normal` ngắn `15–30p`) để giúp người dùng bắt nhịp lại; sau khi hoàn thành `1–2` Quest đầu, khôi phục về mức `targetDifficulty` đã đạt trước kỳ nghỉ.

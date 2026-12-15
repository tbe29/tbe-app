# MyLife — Phase AI-4.4: Progress Intelligence & Epistemic Model

- **Document ID:** `AI-4.4-PROGRESS-INTELLIGENCE`
- **Status:** DESIGN-ONLY
- **Principle:** *Đo lường trung thực dựa trên dữ liệu có thật; tách biệt rạch ròi Sự thật quan sát, Xác nhận người dùng và Suy luận AI; tuyệt đối không phạt khi nghỉ ngơi.*

---

## 1. Bảng phân loại Epistemic (3 tầng nhận thức dữ liệu)

Để AI không bao giờ tự viết lại lịch sử cá nhân hoặc coi giả thuyết của mình là sự thật tuyệt đối, mọi trường dữ liệu trong Progress Intelligence đều phải mang nhãn tầng nhận thức:

| Tầng nhận thức | Ký hiệu | Nguồn gốc hợp lệ | Quyền lực & Thời hạn | Ví dụ thực tế |
|---|---|---|---|---|
| **1. Dữ liệu quan sát được** | `Observed` | Log bất biến trong Local Vault (`Quest`, `QuestProposal.transitionHistory`, `XPEntry`, `TaskItem`, `GoalItem`, `HabitItem`) | **Nguồn chân lý cao nhất.** Không bao giờ bị `AI-Inferred` ghi đè. | Số Quest `completed` trong 14 ngày; số lần `rejected`/`deferred`; `acceptedAt`, `completedAt`, `SkillProgress.totalXp`. |
| **2. Dữ liệu người dùng tự xác nhận** | `User-Confirmed` | Người dùng chủ động tick/chọn/nhập ở UI (xác nhận hoàn thành tiêu chí, chỉnh sửa Proposal, chọn lý do defer, nhập thời lượng/đánh giá sức lực, chọn focus Goal) | **Ưu tiên trên suy luận AI.** Chỉ sửa đổi bởi thao tác người dùng. | Các `acceptanceCriteria` đã tick; cảm nhận `"Hơi nặng"` hoặc `actualMinutes: 55`; lý do `"Bận tuần này"`; mục tiêu `GoalItem` do user đặt. |
| **3. Dữ liệu AI suy luận** | `AI-Inferred` | Kết quả phân tích mẫu hình tạm thời bởi Deterministic Rule hoặc LLM (`theme`, gợi ý nguyên nhân chậm tiến độ, nháp `targetDifficultyHint`) | **Luôn là giả thuyết tạm thời (`TTL <= 30 ngày`).** Chỉ dùng làm gợi ý; tự hủy/giảm trọng số khi mâu thuẫn với `Observed` / `User-Confirmed`. | *"Có thể chủ đề Deadlock cần thêm 1 phiên ôn 20p"* hoặc *"Người dùng thích phiên 30p vào buổi tối"*. |

---

## 2. Thiết kế 7 chỉ số Progress Intelligence

Tất cả các chỉ số dưới đây được tính **trực tiếp bằng công thức xác định tại Local Vault** trước; khi thiếu dữ liệu đầu vào (ví dụ chưa có `actualMinutes` hoặc user chưa hoàn thành Quest nào), chỉ số trả về trạng thái `insufficient_data` rõ ràng thay vì bịa giá trị mặc định mang tính phán xét.

### 2.1. Quest Completion Rate (Tỷ lệ hoàn thành Quest)
- **Nguồn (`Observed`):** Tập các `Quest` đã chấp nhận trong cửa sổ 14d/30d (`completed`, `cancelled`, `expired`, còn `in_progress`/`accepted` quá hạn).
- **Công thức:** `completed / (completed + cancelled + expired)` (chỉ tính mẫu khi mẫu số `>= 3`; tách riêng cho toàn cục và từng category `study | tft | life`).
- **Bảo vệ:** Không đếm `Quest` mới tạo chưa tới hạn là thất bại; không tính `pending_approval` chưa Accept vào mẫu số hoàn thành.

### 2.2. Completion Consistency (Nhịp độ đều đặn — Không phạt nghỉ ngơi)
- **Nguồn (`Observed`):** Tập ngày địa phương duy nhất (`dateKey`) có ít nhất 1 `Quest.completedAt` hoặc `Habit` hoàn thành trong cửa sổ 7 ngày / 14 ngày (tương thích logic `ach_week_rhythm_5` trong [xpEngine.ts](file:///d:/MyLife/src/domain/quest/xpEngine.ts#L345-L360)).
- **Biểu diễn trung tính:**
  - `activeDays7d`: số ngày có hoạt động trong 7 ngày (`0..7`).
  - `rhythmState`: `'steady'` (`>= 4` ngày/tuần), `'light'` (`1–3` ngày/tuần), `'paused'` (`0` ngày trong `>= 7` ngày — kích hoạt chế độ quay lại nhẹ nhàng, **KHÔNG gắn điểm âm**).
- **Quy tắc đạo đức:** Tuyệt đối **không có streak penalty**, không trừ XP, không nhãn tiêu cực (*"lười biếng"*, *"tụt dốc"*) khi user nghỉ ngơi.

### 2.3. Difficulty Calibration (Độ khớp độ khó đề xuất)
- **Nguồn (`Observed` + `User-Confirmed`):**
  - Tỷ lệ giữ nguyên độ khó khi user Accept vs tự hạ/tăng `difficulty` khi Edit (`editQuestProposal`).
  - Phân bố hoàn thành theo từng mức (`easy`, `normal`, `hard`, `epic`).
  - (Nếu có trong giai đoạn cài đặt sau) phản hồi effort sau hoàn thành (`too_easy` / `just_right` / `too_hard`).
- **Ý nghĩa:** Nếu `> 40%` Quest mức `Hard` bị user hạ xuống `Normal` trước hoặc trong khi làm, bộ hiệu chỉnh biết mức gợi ý `Hard` đang hơi cao ở category đó.

### 2.4. Skill Progression (Tiến bộ theo kỹ năng)
- **Nguồn (`Observed`):** Trực tiếp từ [xpEngine.ts](file:///d:/MyLife/src/domain/quest/xpEngine.ts#L252-L309) (`buildRpgProfileFromLedger` cho `study`, `tft`, `life`), kèm `deltaXp7d` / `questsCompleted7d` / `questsCompleted30d`.
- **Trạng thái hiện tại:** Công thức domain đã sẵn sàng; cần thêm lớp lưu trữ `xp_ledger` & `rpg_profile` ở phase cài đặt tiếp theo để có số liệu thật thay thế stub `studyMinutes7d: 0` trong `projectionBuilder.ts`.

### 2.5. Defer / Reject Patterns (Mẫu hình hoãn & từ chối)
- **Nguồn (`Observed` + `User-Confirmed`):** Quét `QuestProposal.transitionHistory[]` theo `category`, khung thời lượng (`<= 25p`, `30–50p`, `>= 60p`), thứ trong tuần, và `reasonCode` / `note?`.
- **Phân tích:**
  - `acceptRate = accepted / (accepted + rejected + expired)` (tách theo category).
  - `deferRate = deferredCount / totalPresented`.
  - Tách riêng **tín hiệu từ chối ngay** (`pending -> rejected`) khỏi **tín hiệu hoãn do bận** (`pending -> deferred -> accepted`) để tránh gán nhầm nguyên nhân.

### 2.6. Workload Balance (Cân bằng tải & Phân bổ 3 mảng)
- **Nguồn (`Observed`):**
  - `activeQuestCount` (`accepted | in_progress`, giới hạn tối đa `5`).
  - `activeEstimatedMinutes`: tổng `estMinutes` của các Quest đang mở.
  - `pendingProposalCount` (giới hạn `3`).
  - `openTaskCount` & `overdueTaskCount` từ `tasks`.
  - Tỷ trọng `study : tft : life` trong 14 ngày qua (phát hiện nếu 1 mảng chiếm > 80% làm bỏ quên Goal thuộc mảng khác).

### 2.7. Estimated vs Actual Effort (Thời lượng dự kiến vs Thực tế — Tùy chọn khi có dữ liệu)
- **Thực trạng hiện tại trong code:** `Quest` chỉ có `estMinutes` (`questTypes.ts`), **chưa có `actualMinutes`** và **chưa có trường đánh giá độ nặng (`effortRating`)**.
- **Thiết kế đề xuất (Không bắt buộc người dùng nhập mọi lúc):**
  - **Lớp 1 (Khi thiếu `actualMinutes` — mặc định hiện tại):** Không bịa số thực tế; dùng proxy gián tiếp an toàn là **số lần user Edit chỉnh `estMinutes` trước khi Accept** + tỷ lệ hoàn thành theo nhóm thời lượng (`15–30p` vs `45–90p`).
  - **Lớp 2 (Opt-in nhẹ sau khi hoàn thành Quest — đề xuất cho giai đoạn Execution):** Khi user bấm xác nhận hoàn thành Quest, cho phép chọn nhanh không bắt buộc:
    - `actualMinutes?: number` *(hoặc 1 chạm: `< dự kiến` / `Đúng dự kiến` / `Dài hơn dự kiến`)*
    - `effortFeedback?: 'too_easy' | 'just_right' | 'too_hard'`
  - Nếu có đủ `>= 3` cặp `(estMinutes, actualMinutes)` trong cùng category, hệ thống tính hệ số hiệu chuẩn `effortRatio = median(actualMinutes / estMinutes)` để gợi ý `estMinutes` sát thực tế hơn cho những lần sau (ví dụ luôn cộng thêm 25% đệm nếu user hay mất thời gian hơn dự kiến).

---

## 3. Hợp đồng dữ liệu bổ sung tối thiểu đề xuất (Cho giai đoạn cài đặt tương lai)

Để khép kín dữ liệu còn thiếu mà **không phá vỡ** schema cũ hoặc dữ liệu đã lưu trong Vault:

1. **Bổ sung trường tùy chọn (backward-compatible) trên `Quest` / `QuestProposal` hoặc bản ghi riêng:**
   - Khi hoàn thành Quest: optional `actualMinutes?: number`, optional `effortFeedback?: 'too_easy' | 'just_right' | 'too_hard'`.
   - Khi Defer / Reject: optional structured reason code (`'lack_of_time' | 'too_hard' | 'unclear' | 'not_relevant' | 'priority_shift' | 'other'`) mapping trực tiếp vào `QuestTransitionRecord.reasonCode` sẵn có! *(Ưu điểm lớn: `reasonCode` đã tồn tại sẵn trong `QuestTransitionRecord` ở [questTypes.ts](file:///d:/MyLife/src/domain/quest/questTypes.ts#L85), chỉ cần chuẩn hóa danh sách mã thay vì đổi cấu trúc!).*
2. **Mở rộng `ModuleKey` ở bước triển khai RPG Persistence tiếp theo:** Bổ sung `'xp_ledger'` và `'rpg_profile'` (vốn đã có domain types & validators nền trong `src/domain/quest/questTypes.ts` và `xpEngine.ts`) — tách riêng giai đoạn code đó khỏi phase design AI-4.4 này.

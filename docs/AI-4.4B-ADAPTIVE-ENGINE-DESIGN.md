# MyLife — Phase AI-4.4B: Adaptive Difficulty Engine Design & Data Audit

- **Document ID:** `AI-4.4B-ADAPTIVE-ENGINE-DESIGN`
- **Status:** Approved Design Baseline for Local Implementation
- **Scope:** Deterministic, explainable Adaptive Difficulty Engine (`src/domain/quest/adaptiveDifficulty.ts`) and read-only Vault adapter (`src/features/quest/adaptiveDifficultyService.ts`).

---

## 1. Prerequisite Data & Architecture Audit (AI-4.4A / AI-4.4A.2 Ground Truth)

Trước khi triển khai, toàn bộ kiểu dữ liệu và service hiện có trong Local Vault đã được đối chiếu trực tiếp với code thực tế:

### 1.1. Các trường có sẵn và đáng tin cậy (Trustworthy Observed Signals)

| Nguồn dữ liệu | Trường đáng tin cậy | Vai trò trong Adaptive Engine |
|---|---|---|
| `Quest` (`quests` module, `'id' in data`) | `id`, `sourceProposalId`, `status` (`accepted \| in_progress \| completed \| cancelled \| expired`), `category` (`study \| tft \| life`), `difficulty` (`easy \| normal \| hard \| epic`), `estMinutes`, `suggestedDeadline?`, `acceptedAt`, `startedAt?`, `completedAt?`, `cancelledAt?`, `expiredAt?`, `createdAt`, `updatedAt`, `transitionHistory[]`, `source.origin` | Dữ liệu thực thi cốt lõi đã qua validation/CAS của Vault. Cho biết phiên bản thử, hoàn thành, hủy sau khi bắt đầu hay quá hạn. |
| `Quest` (trường phản hồi tùy chọn) | `actualMinutes?` (`1..720`), `effortFeedback?` (`too_easy \| about_right \| too_hard`) | **Có thể vắng mặt (`undefined`)** trên các Quest cũ hoặc khi user bỏ qua bước nhập. Không bao giờ tự suy diễn hoặc bịa giá trị mặc định. |
| `QuestProposal` (`quests` module, `'proposalId' in data`) | `proposalId`, `status` (`pending_approval \| accepted \| rejected \| deferred \| expired`), `category`, `difficulty`, `estMinutes`, `source.origin` (`ai_generated \| user_edited \| template`), `transitionHistory[]` (`from`, `to`, `actor`, `reasonCode`, `at`), `createdAt`, `updatedAt` | Ghi nhận phản ứng trước khi nhận Quest: reject, defer lặp lại, edit trước accept (`user_edited`), và `reasonCode` chuẩn (`not_enough_time`, `too_difficult`, `unclear`, `no_longer_relevant`, `priority_changed`, `other`). |
| `PersistedRPGProfile` (`rpg_profile`) | `overallLevel`, `skills[category].level`, `skills[category].totalXp`, `skills[category].questsCompleted` | Chỉ dùng phần `skills[category]` làm ngữ cảnh phụ trợ theo đúng category. **`overallLevel` bị cấm dùng để tự nâng độ khó Quest.** |
| `XPEntry[]` (`xp_ledger`) | `questId`, `category`, `entryType`, `deltaXp`, `dateKey`, `createdAt`, `antiFarmZeroed` | Dùng để đối chiếu sự hiện diện của XP verified cho các Quest hoàn thành khi đọc từ Vault (không thay đổi công thức XP). |
| `TaskItem[]` (`tasks`) | `id`, `completed`, `dueDate?`, `createdAt`, `updatedAt` | Chỉ kiểm tra số Task đang mở và số Task quá hạn nhằm phát hiện quá tải khách quan (`workloadState`). |

### 1.2. Dữ liệu bị cấm truy cập (Hard Privacy & Boundary Isolation)
- `finance` (ví tuần, lịch sử giao dịch): **Cấm đọc tuyệt đối.**
- `journal`: **Cấm đọc tuyệt đối.**
- Google Calendar, Gemini API, Cloud Sync: **Không kết nối trong AI-4.4B (`0 VND`, local-only).**

### 1.3. Kết luận về Schema & Persistence
**Không cần thêm bảng IndexedDB mới, không tăng `MYLIFE_DB_VERSION`, không sửa định dạng Backup/Restore, và không cần store `adaptive_state` riêng.**

Lý do:
1. Toàn bộ timestamp chuyển trạng thái (`completedAt`, `cancelledAt`, `expiredAt`, `transitionHistory[].at`, `updatedAt`), `difficulty`, `category`, và `reasonCode` đều đã được lưu bất biến trong Vault.
2. Thuật toán *Deterministic Timeline Replay* đọc lịch sử hợp lệ, khử trùng lặp theo khóa sự kiện ổn định, sắp xếp theo thời gian tăng dần và dựng lại chính xác trạng thái `EMA`, `samplesSinceAdjustment`, `lastAdjustmentAt`, `currentBaselineDifficulty`, và trạng thái `returningFromBreak` một cách thuần khiết (`pure function`), cho kết quả giống nhau 100% giữa mọi lần gọi.

---

## 2. Cơ chế đánh giá & Các quy tắc thích nghi xác định (Deterministic Rules)

Thang độ khó có thứ tự:
`['easy', 'normal', 'hard', 'epic']`

### 2.1. Cold-Start & Thiếu dữ liệu (`insufficient_data`)
- Nếu `relevantSampleSize < policy.minSamples` (`minSamples = 3`):
  - `direction = 'insufficient_data'`
  - `recommendedDifficulty = userChosenDifficulty ?? baselineDifficulty ?? 'normal'`
  - Bảo toàn lựa chọn ban đầu của người dùng, không tự ý nâng hay hạ.

### 2.2. Khử trùng lặp & Phòng vệ dữ liệu lỗi (Defensive Sanitization)
- Mọi đầu vào đều được lọc trước khi tính toán:
  - Loại bỏ bản ghi chứa khóa bị cấm thuộc Finance/Journal (`assertNoForbiddenProposalContent`).
  - Loại bỏ `category` hoặc `difficulty` không hợp lệ, `estMinutes` ngoài miền hợp lệ (`<= 0` hoặc không phải số hữu hạn), `actualMinutes` không hợp lệ, hoặc timestamp không parse được.
  - Đếm số bản ghi bị bỏ qua (`ignoredMalformedCount`, `deduplicatedEventCount`) để giải trình minh bạch.
  - Khử trùng lặp: mỗi `Quest.id` chỉ đóng góp một sự kiện kết cục thực thi cuối cùng (`completed` / `cancelled` / `expired`); mỗi chuyển trạng thái trên `QuestProposal` được khử trùng lặp theo `(proposalId, to, at, reasonCode)` để lịch sử lặp lại không bao giờ làm phồng số mẫu hay bóp méo EMA.

### 2.3. Phân tách nguyên nhân gốc rễ (Root-Cause Differentiation)
Không gộp chung mọi lần reject/defer/cancel thành thất bại kỹ năng:

| Tín hiệu / `reasonCode` | Phân loại | Ảnh hưởng lên EMA & Difficulty | Khuyến nghị bổ sung |
|---|---|---|---|
| `completed` + `effortFeedback === 'too_easy'` (hoặc `actualMinutes <= estMinutes * 0.75`) | Mastery rõ rệt | **Relevant sample**, điểm `1.0` (hoặc `0.95`) | Tăng dần nếu qua đủ ngưỡng |
| `completed` + `effortFeedback === 'about_right'` | Vừa sức | **Relevant sample**, điểm `0.68` | Giữ ổn định (`maintain`) |
| `completed` không có `effortFeedback` & không có `actualMinutes` | Hoàn thành xác nhận (thiếu phản hồi tùy chọn) | **Relevant sample**, điểm `0.80` (bảo thủ, không tự vượt `0.82` nếu chỉ có 3 mẫu không có feedback; không suy diễn `actualMinutes`) | Giữ ổn định (`maintain`) với độ tin cậy vừa phải |
| `completed` nhưng `actualMinutes > estMinutes * 1.5` (không có `too_hard`) | Có dấu hiệu thiếu thời gian / ước lượng thời lượng thấp | **Relevant sample**, điểm `0.78` nếu `about_right` hoặc đánh dấu áp lực thời gian (`timeScarcitySignals + 1`) | Thu nhỏ `recommendedMaxMinutes` |
| `cancelled` sau `startedAt`, hoặc `too_hard` / `too_difficult`, hoặc user hạ `difficulty` khi Edit | Quá sức kỹ năng/nỗ lực | **Relevant sample**, điểm `0.20` (hoặc `0.25` nếu `edited down` vẫn hoàn thành ở mức thấp hơn) | Cho phép hạ tối đa 1 bậc sau >= 3 mẫu |
| `not_enough_time` (Defer/Reject/Cancel vì thiếu thời gian) | **Thiếu thời gian** | **Không trừ điểm kỹ năng / không hạ bậc độ khó** | Giảm `recommendedMaxMinutes` & `workloadAdjustment = 'reduce_duration_and_load'` |
| `unclear` (Defer/Reject vì đề bài mơ hồ) | **Thiếu rõ ràng** | **Không hạ bậc độ khó** | Bật `clarityHint = 'require_concrete_criteria'` |
| `no_longer_relevant` / `priority_changed` / `rejected` thông thường ở staging | **Đổi ưu tiên / Không còn phù hợp** | **Không tính là thất bại kỹ năng (`skillFailure = 0`), không đẩy EMA xuống** | Ghi nhận `priorityOrRelevanceShifts`, giảm ưu tiên chủ đề thay vì hạ độ khó |

### 2.4. EMA, Hysteresis, Cooldown, Max Step & Quay lại sau kỳ nghỉ
1. **EMA (`alpha = 0.25`)**: khởi tạo `0.65`, cập nhật theo trình tự thời gian trên các relevant sample:
   `ema_next = 0.25 * score + 0.75 * ema_prev`.
2. **Hysteresis Band (`[0.42, 0.82]`)**:
   - Nếu `ema >= 0.82` và không quá tải (`!overloaded`) và không trong thời gian quay lại sau kỳ nghỉ: ứng viên tăng `+1` bậc (`increase`).
   - Nếu `ema <= 0.42` và có đủ tín hiệu quá sức thực sự (không phải thuần túy thiếu thời gian/đổi ưu tiên): ứng viên giảm `-1` bậc (`decrease`).
   - Nếu `0.42 < ema < 0.82`: giữ nguyên (`maintain`).
3. **Sample Gate (`minSamples = 3`)**: cần tối thiểu `3` relevant samples từ lần khởi tạo / lần đổi bậc gần nhất trước khi đổi bậc.
4. **Cooldown (`72 giờ`)**: sau mỗi lần đổi bậc trong dòng thời gian, khóa mọi lần đổi tiếp theo trong `72 * 3600 * 1000 ms` cho riêng category đó.
5. **Tối đa 1 bậc mỗi lần (`maxStep = 1`)**: mỗi chu kỳ đánh giá tối đa tăng hoặc giảm `1` nấc (`easy ↔ normal ↔ hard ↔ epic`), không bao giờ nhảy cóc `easy -> hard` hay `epic -> normal`.
6. **Quay lại sau kỳ nghỉ (`>= 7 ngày` từ lần hoàn thành/tương tác thực thi gần nhất)**:
   - Không trừng phạt, không hạ cấp `SkillProgress` hay xóa tiến độ.
   - Đánh dấu `returningFromBreak = true`, đặt `direction = 'maintain'`, giữ nguyên baseline difficulty và gợi ý `reEntrySessionsSuggested = 2` với thời lượng nhẹ hơn (`recommendedMaxMinutes <= 30`) để làm ấm lại nhịp độ.
7. **Cách ly tuyệt đối theo Category (`study | tft | life`)**:
   - Đánh giá mỗi category hoàn toàn độc lập. Tiến độ `study` không làm tăng độ khó `tft` hay `life`; `rpgProfile.overallLevel` không bao giờ làm tăng độ khó Quest.
   - Với `tft`, mọi đánh giá chỉ bám trên lịch sử thực thi Quest luyện tập (`estMinutes`, `actualMinutes`, `effortFeedback`, `reasonCode`), tuyệt đối không dùng rank/LP/winrate ngoài kiểm soát.

---

## 3. Ranh giới an toàn & Vault Integration (Read-Only Adapter)

`src/features/quest/adaptiveDifficultyService.ts` cung cấp `evaluateAdaptiveDifficultyFromVault(...)`:
1. Kiểm tra `VaultKey` đã mở khóa (`assertValidUnlockedVaultKey`) và optional `expectedGeneration` (`assertProvidedExpectedGeneration` so khớp `VaultMetadata.activeGeneration` trước và sau khi đọc).
2. Chỉ đọc từ các module an toàn: `quests`, `tasks`, `rpg_profile`, `xp_ledger`. Tuyệt đối không truy cập `finance` hoặc `journal`.
3. Sử dụng hoàn toàn read-only (`listDecryptedRecords`, `getDecryptedRecordById`); không tạo Proposal, không chấp nhận Proposal, không sửa Task/Goal, không ghi XP/RPGProfile.
4. Kết quả trả về được validate chặt chẽ qua `validateAdaptiveDifficultyRecommendation` để bảo đảm không có bước nhảy > 1 bậc, độ khó luôn nằm trong `'easy' | 'normal' | 'hard' | 'epic'`, và không rò rỉ dữ liệu bị cấm.

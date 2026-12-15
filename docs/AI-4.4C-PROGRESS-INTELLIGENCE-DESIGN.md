# MyLife — Phase AI-4.4C: Progress Intelligence & Insight Engine Design & Data Audit

- **Document ID:** `AI-4.4C-PROGRESS-INTELLIGENCE-DESIGN`
- **Status:** Audited & Ready for Local-Only Implementation
- **Dependencies:** Quest Domain (`AI-4.1`–`AI-4.4A.2`), Adaptive Difficulty Engine (`AI-4.4B`)
- **Constraints:** `0 VND`, Local-Only, Read-Only, Deterministic-First, No Schema Change, No Gemini/Cloud/Calendar/Finance/Journal.

---

## 1. Audit Dữ liệu Hiện tại (Data Ground-Truth Audit)

Qua rà soát trực tiếp [questTypes.ts](file:///D:/MyLife/src/domain/quest/questTypes.ts), [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts), [questExecutionService.ts](file:///D:/MyLife/src/features/quest/questExecutionService.ts), [adaptiveDifficulty.ts](file:///D:/MyLife/src/domain/quest/adaptiveDifficulty.ts), và [adaptiveDifficultyService.ts](file:///D:/MyLife/src/features/quest/adaptiveDifficultyService.ts):

### 1.1. Các nguồn dữ liệu khả dụng và độ tin cậy

| Nguồn | Trường dữ liệu kiểm chứng được | Tình trạng / Ràng buộc |
|---|---|---|
| `Quest` (`quests`) | `id`, `status`, `category` (`study \| tft \| life`), `difficulty`, `estMinutes`, `acceptedAt`, `startedAt?`, `completedAt?`, `cancelledAt?`, `expiredAt?`, `createdAt`, `updatedAt`, `transitionHistory[]`, `reward.xpReward`, `relatedGoalId?`, `acceptanceCriteria[]` | Tin cậy cao khi qua validation/CAS. Cần xử lý trường hợp record thiếu hoặc sai timestamp (`missingTimestampCount`). |
| `Quest` (tùy chọn) | `actualMinutes?`, `effortFeedback?` (`too_easy \| about_right \| too_hard`) | **Có thể vắng mặt (`undefined`)** khi user không nhập lúc hoàn thành. Không được tự bịa hay suy diễn. |
| `QuestProposal` (`quests`) | `proposalId`, `status`, `category`, `difficulty`, `estMinutes`, `transitionHistory[]` (`to`, `reasonCode`, `at`), `createdAt`, `updatedAt` | Phản ánh defer/reject và `reasonCode` (`not_enough_time`, `too_difficult`, `unclear`, `no_longer_relevant`, `priority_changed`, `other`). |
| `XPEntry` (`xp_ledger`) | `entryId`, `questId`, `category`, `entryType`, `deltaXp`, `rawComputedXp`, `cappedByDailyLimit`, `antiFarmZeroed`, `dateKey`, `createdAt` | Theo dõi XP thực nhận theo ngày và theo từng `category` (`study \| tft \| life`). |
| `PersistedRPGProfile` (`rpg_profile`) | `overallLevel`, `totalXp`, `skills[category]` (`level`, `totalXp`, `questsCompleted`), `achievements[]` (`achievementId`, `domain`, `unlockedAt`, `verifiedMetrics`) | Có sẵn level kỹ năng và thành tích xác minh; phải giữ cách ly từng category. |
| `AdaptiveDifficultyRecommendation` (`AI-4.4B`) | `currentDifficulty`, `recommendedDifficulty`, `direction`, `confidence`, `evidenceSampleSize`, `emaScore`, `dominantFactor`, `workloadState`, `returningFromBreak`, `cooldownActive`, `signalCounts` | Kết quả deterministic sẵn có từ `AI-4.4B`, dùng trực tiếp để đồng bộ insight về tiến trình độ khó. |
| `TaskItem` (`tasks`) | `id`, `completed`, `dueDate?`, `createdAt`, `updatedAt` | Chỉ dùng làm ngữ cảnh quá tải nếu cần trong Adaptive Difficulty (read-only). |

### 1.2. Kết luận kiến trúc & Schema
- **Không thiếu dữ liệu thiết yếu để xây dựng Progress Intelligence deterministic.**
- **Không cần thay đổi IndexedDB schema, không nâng `MYLIFE_DB_VERSION`, không sửa định dạng Backup/Restore hay Vault encryption.**
- Mọi phân tích dài hạn được dựng lại thuần túy từ lịch sử bất biến trong Vault với khử trùng lặp và lọc timestamp hợp lệ.

---

## 2. Phân loại Độ tin cậy Insight (`status`)

Mọi insight xuất ra đều bắt buộc phân loại rõ ràng theo một trong ba mức:

| Trạng thái (`status`) | Điều kiện áp dụng | Ý nghĩa & Quy tắc hiển thị |
|---|---|---|
| `supported` | Đạt đủ ngưỡng mẫu tối thiểu (`>= minSamples`, thường `>= 3`), timestamp đầy đủ trong cửa sổ phân tích, không bị thiếu thông tin cốt lõi cho loại insight đó. | Dữ liệu đủ tin cậy để kết luận mô tả. |
| `insufficient_data` | Dưới ngưỡng mẫu tối thiểu (cold start, `< 3` mẫu trong cửa sổ, hoặc phần lớn bản ghi thiếu timestamp hợp lệ khiến mẫu hợp lệ `< minSamples`). | Không tạo insight tiêu cực, không suy đoán xu hướng. |
| `low_confidence` | Có dữ liệu tối thiểu để quan sát mẫu hình nhưng tồn tại giới hạn: thiếu optional feedback (`actualMinutes` / `effortFeedback`), có bản ghi bị bỏ qua do thiếu timestamp/sai định dạng, hoặc số mẫu còn mỏng/nhiễu (ví dụ `priority_changed`). | Báo cáo thận trọng, ghi rõ phần dữ liệu còn thiếu. |

---

## 3. Các nhóm Insight được thiết kế

### 3.1. Nhóm theo từng Category (`study`, `tft`, `life` — cách ly tuyệt đối)
1. **Progress Trend (`progress_trend`)**
   - So sánh nửa gần nhất (recent sub-window, mặc định 14 ngày cuối) với nửa liền trước (prior sub-window, 14 ngày trước đó) trong cửa sổ 28 ngày: số Quest `completed` và `deltaXp` xác minh.
   - Yêu cầu tối thiểu `>= 3` verified completions hợp lệ trong cửa sổ 28 ngày để rời trạng thái `insufficient_data`.
   - `reasoningCode`: `TREND_INSUFFICIENT_SAMPLES`, `TREND_UPWARD`, `TREND_STEADY`, `TREND_DOWNWARD_OBSERVED`, `TREND_DOWNWARD_TIME_OR_BREAK_GUARDED`.
   - Không gán nhãn tiêu cực nếu giảm do nghỉ ngơi (`returningFromBreak`) hoặc thiếu thời gian (`not_enough_time`).

2. **Completion Consistency (`completion_consistency`)**
   - Đo số ngày hoạt động riêng biệt (`distinctActiveDays`) và tỷ lệ hoàn thành Quest đã nhận (`completed / resolved`, với `resolved = completed + cancelled + expired`).
   - **Tách bạch Khối lượng vs Năng lực:** Ghi nhận rõ ràng (`separatesVolumeFromSkill: true`) rằng hoàn thành nhiều Quest mức `easy` phản ánh nhịp độ duy trì chứ không đồng nghĩa với tăng năng lực độ khó cao.
   - `reasoningCode`: `CONSISTENCY_INSUFFICIENT_DATA`, `CONSISTENCY_STEADY_RHYTHM`, `CONSISTENCY_LIGHT_RHYTHM`, `CONSISTENCY_PAUSED_NO_PENALTY`.

3. **Effort & Actual Time (`effort_and_duration`)**
   - Phân tích cặp `(estMinutes, actualMinutes)` và `effortFeedback` trên các Quest `completed`.
   - Nếu `completedCount < 3` → `insufficient_data`.
   - Nếu `completedCount >= 3` nhưng số Quest có `actualMinutes` hoặc `effortFeedback` `< 3` → `low_confidence` (chỉ mô tả trung bình `estMinutes` quan sát được, tuyệt đối không bịa `actualMinutes`).
   - Nếu `>= 3` mẫu có `actualMinutes` → `supported`, tính `medianActualToEstRatio`.

4. **Difficulty Progression (`difficulty_progression`)**
   - Liên kết trực tiếp với đầu ra deterministic của `AI-4.4B` (`evaluateCategoryAdaptiveDifficulty`).
   - Đồng bộ `currentDifficulty`, `recommendedDifficulty`, `direction`, `emaScore`, `cooldownActive`, `returningFromBreak`.

5. **Stagnation Detection (`stagnation_check`)**
   - Có ngưỡng bảo vệ chặt chẽ chống báo động giả:
     - **Cold start / ít mẫu (`< 3` total events)** → `insufficient_data`, KHÔNG báo chững lại.
     - **Đang nghỉ ngơi (`>= 7 ngày` không tương tác)** hoặc **chỉ bị reject/defer vì `priority_changed` / `no_longer_relevant` / `not_enough_time`** → KHÔNG coi là chững lại (`STAGNATION_PROTECTED_BY_BREAK` / `STAGNATION_PROTECTED_BY_EXTERNAL_OR_PRIORITY`).
     - Chỉ cảnh báo nhẹ (`STAGNATION_STALLED_EXECUTION_DETECTED`) khi thỏa mãn ngưỡng: có `>= 3` sự kiện trong category **VÀ** (`>= 2` Quest đang mở/đã nhận bị treo quá hạn / `> 5` ngày chưa hoàn thành, HOẶC `>= 3` tín hiệu `cancelled`/`too_difficult`/`unclear` khiến không tiến triển trong `>= 14` ngày gần nhất).
   - Luôn đi kèm `recommendation` hành động nhỏ (ví dụ tách nhỏ 1 bước `15–20p`, làm rõ tiêu chí hoàn thành).

### 3.2. Nhóm Liên Lĩnh vực (`category: 'overall'`)
6. **Cross-Category Balance (`cross_category_balance`)**
   - Tính phân bổ hoàn thành, phút ước tính và XP giữa `study`, `tft`, `life` khi tổng số Quest hoàn thành trong cửa sổ `>= 3`.
   - **Không phán xét & không xếp hạng ưu tiên:** Không bao giờ đánh giá lĩnh vực nào quan trọng hơn; không coi việc làm ít ở 1 mảng là thất bại (`BALANCED_DISTRIBUTION`, `SINGLE_FOCUS_NEUTRAL_OBSERVATION`, `BALANCE_INSUFFICIENT_DATA`).
   - Nếu một mảng chiếm `>= 80%` (`>= 4` Quests) và người dùng có hoạt động/đề xuất mở ở mảng khác chưa chạm tới trong cửa sổ, đưa ra gợi ý nhẹ mang tính lựa chọn, không ép buộc.

7. **Activity Pattern Correlation (`activity_correlation`)**
   - Kiểm tra tương quan quan sát được giữa độ dài phiên (`<= 30p` vs `> 30p`) hoặc độ khó (`easy/normal` vs `hard/epic`) với tỷ lệ hoàn thành mượt mà khi có `>= 4` Quest đã kết thúc.
   - Bắt buộc gắn cờ/bằng chứng **không suy luận nhân quả (`causalClaim: false`)** — chỉ mô tả sự kiện đi cùng nhau trong lịch sử.

---

## 4. Hợp đồng cấu trúc Insight (`ProgressInsight`)

Mọi insight được sinh ra phải tuân thủ đầy đủ cấu trúc:
- `insightId`: Chuỗi ổn định theo `(kind, category, windowDays)` (ví dụ `insight:study:progress_trend:28d`), không dùng UUID ngẫu nhiên.
- `kind`: Loại insight (`progress_trend | completion_consistency | effort_and_duration | difficulty_progression | stagnation_check | cross_category_balance | activity_correlation`).
- `category`: `'study' | 'tft' | 'life' | 'overall'`.
- `status`: `'supported' | 'insufficient_data' | 'low_confidence'`.
- `confidence`: Số thực trong `[0, 1]`.
- `reasoningCode`: Mã logic kiểm chứng được bằng unit test.
- `summary`: Tóm tắt trung tính, không phán xét, không chứa suy diễn nhân quả.
- `evidence`: Chứa số liệu thực đo (`metrics`), danh sách ID nguồn (`sourceQuestIds`, `sourceProposalIds`, `sourceXpEntryIds`), số bản ghi lỗi/thiếu timestamp bị loại (`ignoredMalformedCount`, `missingTimestampCount`), số trùng lặp đã khử (`deduplicatedEventCount`), và cờ `causalInferenceAllowed: false`.
- `timeWindow`: `{ startIso, endIso, windowDays }`.
- `generatedAt`: Timestamp ISO xác định (lấy từ `nowIso`).
- `recommendation?`: Hành động nhỏ tùy chọn (chỉ đọc, không tự thực thi hay sửa Vault).

---

## 5. Giới hạn còn lại được ghi nhận trung thực
1. Khi user không nhập `actualMinutes` / `effortFeedback`, insight `effort_and_duration` bị hạ xuống `insufficient_data` hoặc `low_confidence` và chỉ dựa vào `estMinutes`.
2. Engine không nhìn thấy lịch Google Calendar, ghi chú Journal hay biến động tài chính (cố tình cách ly vì quyền riêng tư), do đó mọi nhận xét về thời gian chỉ dựa trên `Quest`/`QuestProposal`/`TaskItem`.
3. `insight` chỉ mang tính quan sát thống kê mô tả và gợi ý bước nhỏ, không bao giờ tự tạo Proposal, không tự đổi Goal, không tự cộng XP hay sửa Level/Achievement.

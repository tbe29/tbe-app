# MyLife — Phase AI-4.4D: Insight & Recommendation Engine Design

- **Document ID:** `AI-4.4D-INSIGHT-RECOMMENDATION-DESIGN`
- **Status:** Design Baseline for Local Deterministic Implementation
- **Dependencies:** `AI-4.4B` (`adaptiveDifficulty.ts`), `AI-4.4C` (`progressIntelligence.ts`)

---

## 1. Mục tiêu
Chuyển đổi các phân tích định lượng từ `ProgressIntelligenceReport` (`AI-4.4C`), `AdaptiveDifficultyRecommendation` (`AI-4.4B`), cùng dữ liệu ngữ cảnh an toàn (`GoalItem`, `StudyNote`, `HabitItem`, `TaskItem`, `Quest`, `QuestProposal`) thành danh sách **đề xuất hành động thực chất, có bằng chứng, và có hạn sử dụng (`freshness policy`)**.

## 2. Nguyên tắc Epistemic & Bảo mật
1. **Không bịa nội dung (Zero Hallucination):**
   - `Study`: Chỉ tạo recommendation khi có ít nhất 1 `StudyNote`, 1 `GoalItem` liên quan hoặc lịch sử `Study` Quest/Proposal thực tế. Nếu không có, bỏ qua thay vì tự bịa môn học.
   - `TFT`: Chỉ xoay quanh hành vi người dùng kiểm soát được (*Practice*, *Strategy review*, *Economy fundamentals*, *Scouting*, *Composition knowledge*, *Decision-making*). Tuyệt đối không nhắc rank/LP/winrate.
   - `Life`: Ghi nhận thói quen `HabitItem` đang duy trì hoặc `GoalMilestone` còn dở, đề xuất bước nhỏ `15–25p` không áp đặt, không gây áp lực giữ chuỗi liên tục.
   - **Cold Start thuần (`0` dữ liệu ở mọi module):** Trả về mảng rỗng (`recommendations: []`, `status: 'no_grounded_evidence'`).
2. **Phòng vệ Prompt Injection & Rò rỉ Module Cấm:**
   - Mọi văn bản đọc từ `GoalItem`, `StudyNote`, `HabitItem`, `TaskItem` trước khi đưa vào recommendation phải đi qua bộ lọc an toàn (`assertNoForbiddenProposalContent` + phát hiện từ khóa injection/Finance/Journal). Bản ghi chứa nội dung nguy hiểm bị loại bỏ và đếm vào `ignoredUnsafeInputsCount`.
3. **Freshness & Expiration Policy:**
   - Mỗi recommendation mang `createdAt`, `freshnessHours` (mặc định `72 giờ`), và `expiresAt`.
   - Recommendation hết hạn (`nowMs >= Date.parse(expiresAt)`) bị lọc bỏ ở tầng `AI-4.5` Planner thông qua `isRecommendationExpired()`.

## 3. Hợp đồng cấu trúc `QuestRecommendation`
- `recommendationId`: ID tất định (`rec_<sha256_prefix>`), ổn định qua nhiều lần chạy với cùng ngữ cảnh.
- `category`: `'study' | 'tft' | 'life'`.
- `priority`: `'low' | 'medium' | 'high'`.
- `reasoningCode`: Mã logic kiểm chứng được (`STUDY_POSTPONED_TOPIC_MICRO_STEP`, `STUDY_EXISTING_TOPIC_PRACTICE`, `TFT_CONTROLLED_SKILL_DRILL`, `LIFE_HABIT_MOMENTUM_SUPPORT`, `LIFE_GOAL_MICRO_MILESTONE`, `GENTLE_BREAK_REENTRY`).
- `evidence`: `{ sourceRecordIds, insightIds, metrics, causalInferenceAllowed: false }`.
- `expectedBenefit`: Lợi ích kỳ vọng thực tế, không thổi phồng.
- `confidence`: `[0, 1]`.
- `suggestedAction`: Hành động cụ thể (`suggestedDifficulty`, `suggestedEstMinutes`, `acceptanceCriteriaHints[]`, liên kết `groundedGoalId?`/`groundedStudyNoteId?`/`groundedHabitId?`).
- `createdAt`, `expiresAt`, `freshnessHours`.

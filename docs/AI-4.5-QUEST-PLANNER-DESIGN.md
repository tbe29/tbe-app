# MyLife — Phase AI-4.5: Deterministic Quest Planning Engine Design

- **Document ID:** `AI-4.5-QUEST-PLANNER-DESIGN`
- **Status:** Design Baseline for Local Deterministic Implementation
- **Dependencies:** `AI-4.1` (`questValidation.ts`), `AI-4.4B` (`adaptiveDifficulty.ts`), `AI-4.4C` (`progressIntelligence.ts`), `AI-4.4D` (`recommendationEngine.ts`)

---

## 1. Mục tiêu
Kết hợp tín hiệu từ `ProgressIntelligenceReport`, `AdaptiveDifficultyRecommendation`, `PersistedRPGProfile`, lịch sử `Quest`/`QuestProposal`, cùng danh sách `QuestRecommendation` (đã loại bỏ các mục hết hạn) để tạo ra các ứng viên `QuestProposal` đạt chuẩn:
- Có bằng chứng giải trình (`reason`),
- Đúng độ khó thích nghi (`AdaptiveDifficulty`),
- Phù hợp thời lượng thực tế (**tuyệt đối không giả định rảnh 60–90 phút/ngày khi không có Calendar availability hợp lệ**),
- Không trùng với Quest đang làm hoặc Proposal đang chờ duyệt,
- Không tái đề xuất chủ đề vừa bị user `rejected` vì không phù hợp (`no_longer_relevant`).

## 2. Giới hạn An toàn & Hợp đồng Đầu ra
1. **Validation Cứng qua AI-4.1:** Mọi candidate đều đi qua `buildValidatedQuestProposal()` (`source.origin = 'deterministic_rule'`, `guardLevel = 'L2'`, trạng thái khởi tạo `'generated'` sẵn sàng đưa vào `stageQuestProposal()` để thành `'pending_approval'`).
2. **Quota & Backlog Limits:**
   - Kiểm tra trước số pending (`maxPendingBacklog = 3`) và số đề xuất trong ngày (`maxPerDay = 3`). Trả về `skipped_backlog_full` hoặc `skipped_daily_quota_reached` nếu đã chạm giới hạn.
   - Tôn trọng tổng số Quest đang làm (`accepted | in_progress >= 4` → `blocked_overloaded`).
3. **Calendar Guard:** Khi `calendarAvailabilityMinutes` không được cung cấp, thời lượng mọi Quest đề xuất bị giới hạn nghiêm ngặt trong `[15, 30]` phút.
4. **Quy tắc Theo Lĩnh Vực:**
   - `Study`: Chỉ sinh khi recommendation được ground trên `StudyNote`, `GoalItem`, hoặc lịch sử `Study` thật.
   - `TFT`: Chỉ sinh drill kiểm soát được (*Economy*, *Scouting*, *Composition*, *Decision-making*), tuyệt đối không nhắc LP/Rank/Thắng thua.
   - `Life`: Bước nhỏ tôn trọng nhịp tự nhiên, không ép buộc.
5. **Read-Only Pure Domain:** Planner chỉ trả danh sách `QuestProposal` hợp lệ và metadata giải trình; không tự ghi Vault, không tự accept, không tạo Task, không cộng XP và không sửa Goal.

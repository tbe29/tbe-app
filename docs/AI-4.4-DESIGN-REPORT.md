# MyLife — Phase AI-4.4: Quest Intelligence & Adaptive Difficulty Design Report

- **Phase:** `AI-4.4` — Quest Intelligence & Adaptive Difficulty (**DESIGN-ONLY**)
- **Workspace:** `D:\MyLife`
- **Date:** `2026-12-12`
- **Cost Incurred:** **0 VND** (không sửa code, không migration, không tạo tài nguyên cloud, không gọi Gemini thật)

---

## 1. Kiến trúc được đề xuất

Hệ thống **Quest Intelligence & Adaptive Difficulty** vận hành theo mô hình **Local-First Hybrid Intelligence**:

1. **Tầng Tổng hợp Cục bộ (`Local Progress Aggregator` — `0 VND`):** Tính toán các chỉ số tiến bộ trên Local Vault đã mở khóa với phân loại 3 tầng nhận thức (`Observed`, `User-Confirmed`, `AI-Inferred`) và xuất ra `ProgressIntelligenceSnapshot` tối giản (~1–2 KB), loại bỏ hoàn toàn `Finance`, `Journal` và dữ liệu thô nhạy cảm.
2. **Tầng Đánh giá & Thích nghi Xác định (`Deterministic Evaluator & Adaptive Difficulty` — `0 VND`):**
   - `QuestDifficultyEvaluator`: Phân loại `easy | normal | hard | epic` dựa trên `estMinutes`, số tiêu chí, độ phức tạp kỹ năng, và mức `SkillProgress`, luôn phó mặc tính XP cho `xpEngine.ts`.
   - `AdaptiveDifficultyEngine`: Dùng `EMA (alpha = 0.25)`, ngưỡng mẫu tối thiểu `N = 3`, vùng trễ `Hysteresis [0.42 .. 0.82]`, cooldown `72 giờ`, phân tách 5 nguyên nhân (`thiếu thời gian` vs `quá khó` vs `không rõ` vs `không phù hợp` vs `đổi ưu tiên`), bảo vệ quá tải bằng giảm số lượng/thời lượng trước, và đón user quay lại sau kỳ nghỉ không phạt điểm.
   - `QuestPrioritizer`: Giữ nguyên bộ giới hạn chống kiệt sức (`<= 3/ngày`, `<= 3 chờ duyệt`, `<= 5 đang chạy`, `48h dedup` theo tiêu đề + chủ đề).
3. **Tầng Lập kế hoạch Độc lập Provider (`Provider-Agnostic AI Port`):** Tác vụ đơn giản hoặc lúc offline/hết hạn mức chạy hoàn toàn bằng `Deterministic Quest Engine`; chỉ gọi Gemini (qua `QuestPlannerProviderPort` có thể thay thế bằng model khác) khi cần tổng hợp ngữ cảnh đa mục tiêu phức tạp trong hạn mức `<= 45k/50k VND/tháng`. Mọi output AI & Calendar input đều là untrusted và đi qua `Action Guard` + `Human Approval`.

---

## 2. Bộ 7 tài liệu thiết kế đã tạo

1. [AI-4.4-QUEST-INTELLIGENCE-DESIGN.md](file:///d:/MyLife/docs/AI-4.4-QUEST-INTELLIGENCE-DESIGN.md) — Kết quả khảo sát 8 điểm trên codebase thật, kiến trúc Engine (`Evaluator`, `Prioritizer`, `Personalization` cho `Study`/`TFT`/`Life`) và chu trình 8 bước `Observe → Learn`.
2. [AI-4.4-ADAPTIVE-DIFFICULTY.md](file:///d:/MyLife/docs/AI-4.4-ADAPTIVE-DIFFICULTY.md) — Phân tích 5 nguyên nhân, toán học chống phản ứng quá mức (`N>=3`, `EMA alpha=0.25`, `Hysteresis`, `Cooldown 72h`), xử lý quá tải & nghỉ ngơi.
3. [AI-4.4-PROGRESS-INTELLIGENCE.md](file:///d:/MyLife/docs/AI-4.4-PROGRESS-INTELLIGENCE.md) — 7 chỉ số Progress Intelligence, mô hình Epistemic 3 tầng (`Observed` / `User-Confirmed` / `AI-Inferred`) và hợp đồng dữ liệu opt-in tối thiểu.
4. [AI-4.4-AGENT-DECISION-AND-COST.md](file:///d:/MyLife/docs/AI-4.4-AGENT-DECISION-AND-COST.md) — Phân chia Deterministic vs Gemini vs Human, `QuestPlannerProviderPort` độc lập Gemini, kiểm soát ngân sách `45k/50k VND` và 5 chế độ suy giảm an toàn.
5. [AI-4.4-PRIVACY-AND-DATA.md](file:///d:/MyLife/docs/AI-4.4-PRIVACY-AND-DATA.md) — Ma trận phân quyền dữ liệu, chuẩn `ProgressIntelligenceSnapshot` tối giản, xử lý untrusted input và điểm cần chỉnh tại `syncValidator.ts`.
6. [AI-4.4-TEST-PLAN.md](file:///d:/MyLife/docs/AI-4.4-TEST-PLAN.md) — Ma trận 15 kịch bản kiểm thử toàn diện từ cold-start, overload, nghỉ ngơi tới prompt-injection và Cost Governor lock.
7. [AI-4.4-DESIGN-REPORT.md](file:///d:/MyLife/docs/AI-4.4-DESIGN-REPORT.md) — Báo cáo tổng hợp (tài liệu này).

---

## 3. Những thành phần tái sử dụng vs Cần bổ sung vs Dữ liệu hiện còn thiếu

### A. Tái sử dụng trực tiếp được ngay
- Domain & XP formulas: `src/domain/quest/xpEngine.ts`, `questLifecycle.ts`, `questValidation.ts`, `questIds.ts`, `hashUtil.ts`.
- Staging & Atomic Approval: `src/features/quest/questProposalService.ts` (quota `3/ngày`, `3 chờ duyệt`, expire retention), `questApprovalService.ts` (atomic CAS + Generation Guard), `QuestApprovalSection.tsx`.
- Cloud Isolation & Cost Governor: `src/services/aiSync/projectionBuilder.ts` (lọc `Finance`/`Journal`, opt-in note content), `ai-gateway/src/cost/costGovernor.ts` (giới hạn `50k/45k VND`), `ai-gateway/src/providers/aiProvider.ts`, `ai-gateway/src/validation/requestSchemas.ts`, `ai-gateway/src/agent/deterministicRules.ts`.

### B. Cần bổ sung ở giai đoạn Implementation tiếp theo
1. **Quest Execution & RPG Persistence (`xp_ledger`, `rpg_profile`, `achievements`):** Cho phép user đánh dấu Start / Verify Criteria / Complete Quest và ghi `XPEntry` bền vững trong IndexedDB (`ModuleKey`).
2. **Local Progress Aggregator & Adaptive Difficulty Engine:** Module pure TypeScript trong `src/domain/quest/` hoặc `src/features/quest/` tính 7 chỉ số + `EMA` + `Hysteresis` + `48h Topic Dedup`.
3. **Deterministic Local Quest Planner:** Sinh 1–3 đề xuất hữu ích offline khi không dùng/mất Gemini.
4. **Đồng bộ `syncValidator.ts`:** Chuyển đường pull Cloud sang `stageQuestProposal()` (`pending_approval`), loại bỏ hoàn toàn đường cũ gọi `createTask()` trực tiếp.
5. **Cập nhật `projectionBuilder.ts`:** Thay thế các placeholder `studyMinutes7d: 0`, `tftDrillStats: {}`, `tftFocusAreas: ['Economy fundamentals']` bằng số liệu tổng hợp thật khi module dữ liệu tương ứng sẵn sàng.

### C. Dữ liệu hiện còn thiếu trong codebase (Không suy đoán)
1. **Lịch sử hoàn thành Quest thực tế trong Vault:** `Quest` type đã có `startedAt`/`completedAt` nhưng chưa có execution service ghi vào Vault.
2. **Thời lượng thực tế & cảm nhận nỗ lực (`actualMinutes?`, `effortFeedback?`):** Hiện `Quest` chỉ có `estMinutes` dự kiến, không có trường đo thời gian thực.
3. **Lý do hoãn/từ chối có cấu trúc (`reasonCode` taxonomy):** `QuestTransitionRecord.reasonCode` mới nhận chuỗi tự do, chưa có mã chuẩn hóa phân biệt `lack_of_time` vs `too_hard` vs `unclear`.
4. **Dữ liệu TFT chuyên biệt (`tft_profile`, `tft_snapshots`, `tft_matches`):** Mới khai báo tên trong `ModuleKey` ở [models.ts](file:///d:/MyLife/src/types/models.ts#L36-L38), chưa có schema/validator/service (chờ thiết kế riêng khi cần).

---

## 4. Rủi ro và biện pháp bảo vệ

| Rủi ro | Biện pháp bảo vệ trong thiết kế |
|---|---|
| AI tự tạo quá nhiều Quest gây quá tải (fatigue) | Cứng hóa quota `3/ngày`, `3 chờ duyệt`, `5 active`, `48h dedup` (cả hash tiêu đề lẫn `topicFingerprint`) và ưu tiên giảm tải trước. |
| AI hiểu nhầm user bận là user yếu năng lực | Phân tách 5 nguyên nhân: `lack_of_time` chỉ thu nhỏ `estMinutes`, **không** hạ bậc kỹ năng. |
| Echo chamber (AI tự đọc suy luận sai trước đó rồi lặp lại) | Phân tầng `Observed` / `User-Confirmed` / `AI-Inferred`; mọi `AI Memory` mang TTL `<= 30 ngày` và tự giảm trọng số khi lệch với quyết định thực tế của user. |
| Prompt injection qua Calendar / tài liệu ngoài / LLM output | Bọc `<untrusted_data>`, chạy `detectPromptInjectionAttempt()` + Action Guard + `calculateQuestXpV1()` deterministic. |
| Vượt ngân sách `50.000 VND/tháng` hoặc mất mạng | Reserve nguyên tử tại `CostGovernor` (internal stop `45k`, fail-closed khi chi phí không xác định) + fallback 100% về Deterministic Local Planner (`0 VND`). |

---

## 5. Kế hoạch Implementation đề xuất (Chia nhỏ theo cổng an toàn)

| Bước | Tên chặng | Phạm vi chính | Ràng buộc an toàn |
|---|---|---|---|
| **AI-4.4A** | **Quest Execution & RPG Persistence** | Thêm `'xp_ledger'` / `'rpg_profile'` / `'rewards'` vào `ModuleKey` & validators; triển khai `questExecutionService` (Verify Criteria + `evaluateCompletionXpAward` atomic + optional `actualMinutes`/`effortFeedback` & structured `deferReason`). | Giữ nguyên `MYLIFE_DB_VERSION = 1`, `TaskItem`, Backup/Restore tương thích 100%, `0 VND`. |
| **AI-4.4B** | **Local Intelligence & Adaptive Engine** | Pure TS `progressAggregator.ts`, `difficultyEvaluator.ts`, `adaptiveDifficulty.ts`, `questPrioritizer.ts`, `deterministicQuestPlanner.ts` + toàn bộ 15 unit/scenario tests (vẫn `0 VND` offline, chưa chạm UI Home). | Chỉ đọc cục bộ Vault; cấm Finance/Journal; không sinh Task tự động. |
| **AI-4.4C** | **Provider Port & Sync Alignment** | Chuẩn hóa `QuestPlannerProviderPort` trên `ai-gateway`, nối `syncValidator.ts` về `stageQuestProposal()` (`pending_approval`) thay vì `createTask()`, cập nhật `projectionBuilder.ts` dùng `ProgressIntelligenceSnapshot`. | Vẫn giữ `AI_CLOUD_WORKSPACE_ENABLED = false`, `MockAiProvider` mặc định (`0 VND`). |
| **AI-4.4D** | **UI Progress & Interaction *(Cần duyệt riêng)*** | Cập nhật UI hoàn thành Quest / chọn lý do hoãn nhanh (<= 1 chạm) & bảng tổng quan nhẹ trong Settings/Home. | Kiểm thử mobile iPhone `390x844` trước khi ghép nhánh chính. |

---

## 6. Chi phí dự kiến

- **Chi phí phase AI-4.4 (Design-Only):** **0 VND**.
- **Chi phí vận hành nếu bật AI-4.4B (Deterministic Local):** **0 VND/tháng**.
- **Chi phí tối đa nếu sau này bật AI-4.4C với Gemini:** Ưu tiên Free Tier (`0 VND`), khóa cứng trần hệ thống **<= 50.000 VND/tháng** (ngưỡng dừng tự động **45.000 VND**).

---

## 7. Các quyết định cần người dùng phê duyệt trước khi bắt đầu code

1. **Có đồng ý lộ trình chia nhỏ `AI-4.4A → AI-4.4B → AI-4.4C → AI-4.4D` không**, và ưu tiên bắt đầu từ `AI-4.4A` (hoàn thiện Execute + Verify Criteria + Persistence XP/RPG làm nền dữ liệu thật) trước khi viết Adaptive Engine `AI-4.4B`?
2. **Có đồng ý bổ sung tùy chọn (không bắt buộc) `actualMinutes` / `effortFeedback` khi user bấm hoàn thành Quest** và **chọn lý do nhanh (`Thiếu thời gian` / `Quá khó` / `Chưa rõ` / `Đổi ưu tiên`) khi Defer/Reject** để Adaptive Engine phân biệt đúng nguyên nhân thay vì đoán?
3. **Chính sách mặc định cho mảng `TFT` trước khi có module nhập dữ liệu TFT riêng:** Có đồng ý tạm thời giữ `TFT Quests` dựa trên `tftFocusAreas` tổng quát & hành vi kiểm soát được (scouting/economy/review), chưa tạo form nhập liệu lịch sử trận đấu TFT trong đợt 4.4?
4. **Giới hạn quyền Calendar:** Khi chưa bật tích hợp ngữ cảnh từ Google Calendar sang AI Planner, có đồng ý dùng ngân sách thời gian mặc định cố định do user chọn (ví dụ `60–90 phút/ngày`) thay vì đọc tên sự kiện Calendar?

---

**Trạng thái dừng:** Đã hoàn tất 7/7 tài liệu thiết kế AI-4.4 ở chế độ **DESIGN-ONLY (`0 VND`)**, chưa sửa source code hay dữ liệu. Chờ rà soát và phê duyệt các quyết định ở mục 7.

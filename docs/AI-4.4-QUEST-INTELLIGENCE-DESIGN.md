# MyLife — Phase AI-4.4: Quest Intelligence Engine Architecture & Design

- **Document ID:** `AI-4.4-QUEST-INTELLIGENCE-DESIGN`
- **Status:** DESIGN-ONLY (không sửa code, không migration, `0 VND`)
- **Scope:** Khảo sát hiện trạng mã nguồn, kiến trúc Quest Intelligence Engine (`Evaluator`, `Prioritizer`, `Personalization`) và chu trình phản hồi khép kín (`Observe → Learn`).

---

## 1. Kết quả khảo sát mã nguồn hiện tại (Verified Ground Truth)

Mọi kết luận dưới đây đối chiếu trực tiếp từ mã nguồn `D:\MyLife` tính đến sau AI-4.3.2; tuyệt đối không giả định tính năng chưa có:

| Câu hỏi khảo sát | Thực trạng đã xác minh trong source code | Tham chiếu thực tế |
|---|---|---|
| **1. XP & Level hiện được tính thế nào?** | Đã có pure domain engine hoàn chỉnh (`XP_FORMULA_VERSION = 'v1'`): `calculateQuestXpV1()` (`easy: 25`, `normal: 50`, `hard: 90`, `epic: 150` + `effortBonus` + `criteriaBonus`, trần `MAX_QUEST_XP_V1 = 200`), `DAILY_XP_CAP_V1 = 350`, chống farm `MAX_SAME_TITLE_REWARDED_PER_DAY = 3`, đường cong Overall Level (`100 + 50*(L-1) + 25*(L-1)^2`) và Skill Level (`60 + 30*(S-1) + 15*(S-1)^2`). **Chưa có persistence:** `ModuleKey` chưa có `'rpg_profile'` / `'xp_ledger'` / `'rewards'`, và chưa có service hoàn thành Quest ghi `XPEntry`. | [xpEngine.ts](file:///d:/MyLife/src/domain/quest/xpEngine.ts), [models.ts](file:///d:/MyLife/src/types/models.ts#L23-L39) |
| **2. Quest lưu những dữ liệu nào?** | Module `'quests'` trong IndexedDB `STORE_RECORDS` hiện lưu 2 cấu trúc đã có runtime validator: `QuestProposal` (`proposalId`, `status`, `guardLevel`, `title`, `description`, `category`, `difficulty`, `estMinutes`, `suggestedDeadline?`, `suggestedTimeWindow?`, `relatedGoalId?`, `relatedTaskId?`, `acceptanceCriteria[]`, `reason`, `source`, `inputVersion`, `previewReward`, `transitionHistory[]`, `expiresAt?`) và `Quest` (`id`, `sourceProposalId`, `status`, `normalizedTitleHash`, `criteriaHash`, `linkedTaskId?`, `reward`, `acceptedAt`, `startedAt?`, `completedAt?`, `cancelledAt?`, `expiredAt?`). | [questTypes.ts](file:///d:/MyLife/src/domain/quest/questTypes.ts), [questValidation.ts](file:///d:/MyLife/src/domain/quest/questValidation.ts) |
| **3. Có truy xuất được lịch sử hoàn thành và tỷ lệ hoàn thành không?** | **Một phần:** `listQuestProposalsWithEnvelopeMeta()` đọc được mọi `QuestProposal` (kể cả `rejected`, `expired`, `cancelled`, `deferred`, `accepted` vì không bị xóa). `listAcceptedQuestsWithEnvelopeMeta()` đọc được toàn bộ `Quest`. **Thiếu:** Chưa có `questExecutionService` lưu chuyển trạng thái `accepted -> in_progress -> completed` trong Vault, nên chưa có dữ liệu `Quest.completedAt` thực tế trong Vault (chỉ có `TaskItem.completed`, `HabitItem.completedDates`, `GoalItem.milestones`). | [questProposalService.ts](file:///d:/MyLife/src/features/quest/questProposalService.ts), [questApprovalService.ts](file:///d:/MyLife/src/features/quest/questApprovalService.ts) |
| **4. Có dữ liệu về thời gian hoàn thành, độ khó, số lần defer/reject không?** | Có `difficulty`, `estMinutes`, và mảng `transitionHistory[]` (ghi `{ from, to, actor, reasonCode, at, note? }`) để đếm `defer` / `reject` / `edit` / `expire`. **Chưa có:** `actualMinutes` (thời gian làm thực tế), phản hồi độ khó thực tế của user, và taxonomy nguyên nhân có cấu trúc (hiện chỉ có chuỗi `reasonCode` thô). | [questTypes.ts](file:///d:/MyLife/src/domain/quest/questTypes.ts#L81-L89), [questLifecycle.ts](file:///d:/MyLife/src/domain/quest/questLifecycle.ts#L303-L370) |
| **5. Có đo tiến bộ theo từng category không?** | Về công thức: **Có** (`study`, `tft`, `life` tách riêng `SkillProgress` trong `buildRpgProfileFromLedger`). Về dữ liệu lưu trữ: **Chưa đủ** — `rpg_profile` chưa lưu, `tft_profile`/`tft_snapshots`/`tft_matches` mới có tên trong `ModuleKey` (chưa có service/validator), và `projectionBuilder.ts` đang đặt stub `studyMinutes7d: 0`, `tftDrillStats: {}`, `tftFocusAreas: ['Economy fundamentals']`. | [xpEngine.ts](file:///d:/MyLife/src/domain/quest/xpEngine.ts#L252-L309), [projectionBuilder.ts](file:///d:/MyLife/src/services/aiSync/projectionBuilder.ts#L194-L206) |
| **6. Hệ thống hiện có đủ dữ liệu để đánh giá độ khó chưa?** | **Đủ ở mức cold-start & phản hồi staging, CHƯA ĐỦ cho calibration dài hạn:** Đã có `estMinutes`, `acceptanceCriteria.length`, `Task`/`Goal`/`Habit`/`StudyNote` tổng hợp và lịch sử `accept`/`edit`/`defer`/`reject`/`expire`. Cần bổ sung ở bước thực thi: lưu `completed`/`cancelled` Quest và tín hiệu Effort/Feedback tùy chọn. | `TaskSection`, `questProposalService`, `questApprovalService` |
| **7. Dữ liệu nào chỉ tồn tại ở local Vault?** | Toàn bộ `Finance` (2 ví, giao dịch), toàn bộ `Journal`, `VaultMetadata` / keys / canary, `AppSettings`, avatar, nội dung `StudyNote` (mặc định tắt, trừ note user opt-in), `transitionHistory` chi tiết, danh sách task/goal nhạy cảm ngoài scope cấp quyền. | [projectionBuilder.ts](file:///d:/MyLife/src/services/aiSync/projectionBuilder.ts#L77-L84), [requestSchemas.ts](file:///d:/MyLife/ai-gateway/src/validation/requestSchemas.ts#L20-L40) |
| **8. Dữ liệu nào dùng được mà không cần đọc nội dung riêng tư?** | Bảng đếm & tỷ lệ tổng hợp (**Progress Intelligence Snapshot**): completion/defer/reject/expire rate theo `(category, difficulty)`, tỷ lệ edit trước Accept, skill levels, `goalProgressPct`, `habitCompletionRates`, workload (số active quest, tổng `estMinutes` đang mở, số task chưa xong/quá hạn), cửa sổ giờ bận/rảnh tổng hợp (không cần tên sự kiện Calendar nếu không cấp quyền). | [projectionBuilder.ts](file:///d:/MyLife/src/services/aiSync/projectionBuilder.ts#L96-L212) |

---

## 2. Kiến trúc tổng thể Quest Intelligence Engine (Local-First + Cloud-Assisted)

```
+-------------------------------------------------------------------------+
| LOCAL VAULT (Source of Truth — IndexedDB AES-256-GCM)                   |
|  - goals, tasks, habits, study_notes, quests (Proposals + Quests)       |
|  - [Dự kiến AI-4.4/Exec]: rpg_profile, xp_ledger, quest_feedback_stats  |
+------------------------------------+------------------------------------+
                                     | (Chỉ đọc dữ liệu tổng hợp & scope được cấp)
                                     v
+-------------------------------------------------------------------------+
| 1. DETERMINISTIC PROGRESS AGGREGATOR (Local RAM — 0 VND, Works Offline) |
|  - Tính Observed Metrics (completion rate, defer/reject, workload)      |
|  - Phân loại Epistemic Tags: [Observed] vs [User-Confirmed]            |
|  - Sinh ProgressIntelligenceSnapshot tối thiểu (0 Finance, 0 Journal)   |
+------------------------------------+------------------------------------+
                                     |
          +--------------------------+--------------------------+
          | Offline / AI Off /                                  | Online + AI On +
          | Budget Locked / Simple Rule                         | Complex Plan Needed
          v                                                     v
+----------------------------------+         +----------------------------+
| 2A. DETERMINISTIC QUEST ENGINE   |         | 2B. AI PLANNER PORT        |
|  - Rule-based template planner   |         |  - Cloud Gateway / Gemini  |
|  - Overload throttle & step-down |         |  - Provider-agnostic port  |
|  - 48h title_hash dedup          |         |  - Cost Governor <= 45k/50k|
+-----------------+----------------+         +--------------+-------------+
                  |                                         |
                  +--------------------+--------------------+
                                       v
+-------------------------------------------------------------------------+
| 3. DETERMINISTIC EVALUATOR, DIFFICULTY & PRIORITIZER + ACTION GUARD     |
|  - Evaluate & Calibrate Difficulty (Easy / Normal / Hard / Epic)        |
|  - Compute deterministic XP via xpEngine.ts (AI KHÔNG quyết định XP)    |
|  - Enforce Quotas: <= 3/day, <= 3 pending, <= 5 active, 48h dedup       |
|  - Validate schema & block Finance/Journal/Prompt Injection             |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
| 4. STAGING QUEUE ('quests' module -> pending_approval)                  |
|  - User Inspect -> Accept / Edit / Defer / Reject (questApprovalService)|
|  - Atomic commit Quest + TaskItem (TaskSection)                         |
+-------------------------------------------------------------------------+
```

---

## 3. Thiết kế 3 thành phần cốt lõi

### 3.A. Quest Difficulty Evaluator

Không dựa vào cảm tính hoặc con số do LLM tự bịa; `DifficultyEvaluator` tính **Điểm Tải Phức Hợp (`complexityScore`)** rồi ánh xạ sang 4 bậc chuẩn hiện có của domain (`easy`, `normal`, `hard`, `epic`) và đối chiếu với **Năng lực Skill hiện tại**:

1. **5 trục đầu vào (tất cả đều định lượng được):**
   - `durationFactor`: từ `estMinutes` (`10..20p` = 1, `25..45p` = 2, `50..90p` = 3, `95..240p` = 4).
   - `stepFactor`: số bước `acceptanceCriteria.length` (`1` = 1, `2` = 2, `3` = 3).
   - `cognitiveSkillWeight`: mức độ tổng hợp nhận thức (`ôn tập/nhắc việc` = 1, `thực hành áp dụng/phân tích` = 2, `tổng hợp đa nguồn/thiết kế/chiến lược sâu` = 3).
   - `historicalCategoryMultiplier`: dựa trên tỷ lệ hoàn thành & chỉnh sửa thực tế của người dùng ở `category` tương ứng (`study` / `tft` / `life`) và mức `SkillProgress.level` (`S`). Khi `SkillProgress` ở mức thấp (`Level 1–2`), một tác vụ `60p` có trọng số nặng hơn so với khi người dùng đã ở `Level 6+`.
   - `currentLoadPenalty`: nếu đang có `>= 3` Quest active hoặc nhiều Task quá hạn, evaluator nâng độ khó hiệu dụng của Quest dài (`>= 60p`) lên 1 bậc để cảnh báo quá tải trước khi trình bày.

2. **Bảng phân loại 4 bậc:**

| Bậc độ khó | Đặc trưng đầu vào chuẩn | Gợi ý khi nào dùng | XP (do `xpEngine.ts` tính — AI không tự đặt) |
|---|---|---|---|
| **Easy** | `10–25p`, `1` tiêu chí cụ thể, quen thuộc | Khởi động lại sau nghỉ ngơi, ngày lịch dày, phục hồi nhịp độ | `calculateQuestXpV1('easy', ...)` (`25 + bonus`) |
| **Normal** | `25–50p`, `2` tiêu chí rõ ràng | Nhịp độ mặc định hàng ngày khi workload ổn định | `calculateQuestXpV1('normal', ...)` (`50 + bonus`) |
| **Hard** | `50–90p`, `2–3` tiêu chí đòi hỏi tập trung sâu | Khi chuỗi `Normal` trong category đạt tỷ lệ hoàn thành ổn định | `calculateQuestXpV1('hard', ...)` (`90 + bonus`) |
| **Epic** | `90–240p` (hoặc mốc tổng hợp tuần), `3` tiêu chí nghiêm ngặt | Chỉ tối đa `1` active Epic cùng lúc, khi user đủ quỹ thời gian & không quá tải | `calculateQuestXpV1('epic', ...)` (`150 + bonus`, trần `200 XP`) |

> **Bất biến cứng:** Mọi `xpReward` hiển thị (`previewReward`) và lưu trữ (`Quest.reward`) luôn do `calculateQuestXpV1()` trong [xpEngine.ts](file:///d:/MyLife/src/domain/quest/xpEngine.ts) tính lại ở Local Vault sau lần chỉnh sửa cuối của người dùng. Mọi giá trị XP trong output AI đều bị loại bỏ trước khi validate.

---

### 3.B. Quest Prioritizer & Kiểm soát chống quá tải

`QuestPrioritizer` chấm điểm ưu tiên `priorityScore` cho các ứng viên Quest và chỉ giữ lại top ứng viên thỏa mãn bộ giới hạn cứng:

```
priorityScore =
    w_goal   * goalAlignmentScore       // Liên kết Goal đang mở & tiến độ còn thấp/cận hạn
  + w_due    * deadlineUrgencyScore     // Khoảng cách tới Goal.targetDate / deadline hợp lý
  + w_fit    * scheduleFeasibilityScore // estMinutes có lọt vừa quỹ thời gian ước lượng hôm nay không
  + w_bal    * categoryBalanceScore     // Tránh dồn 100% sang 1 category trong nhiều ngày
  - w_load   * activeWorkloadPenalty    // Giảm điểm Quest nặng nếu activeQuests >= 3 hoặc nhiều Task mở
```

**Ràng buộc cứng không được vượt qua (giữ nguyên chuẩn AI-4 / AI-4.2):**
1. **Tối đa `3` Quest Proposal mới mỗi ngày** (`DEFAULT_MAX_PROPOSALS_PER_DAY = 3`).
2. **Tối đa `3` Quest Proposal đang chờ duyệt** (`DEFAULT_MAX_PENDING_PROPOSALS = 3` ở trạng thái `generated | pending_approval | edited | deferred`).
3. **Tối đa `5` Quest đang hoạt động** (`accepted | in_progress`). Nếu đang `>= 5` active, Prioritizer chuyển sang chế độ **No-New-Proposal (chỉ nhắc/đề xuất chia nhỏ hoặc hoãn)**, không đẩy thêm Proposal mới.
4. **Dedup `48 giờ`** theo cả `normalizedTitleHash` lẫn **semantic/topic key** (tránh đổi chữ nhẹ để lặp lại cùng một bài học hoặc drill).
5. **Tôn trọng quyền Calendar:** Nếu người dùng chưa cấp quyền `calendar`, `scheduleFeasibilityScore` dùng ngân sách thời gian mặc định an toàn (`60–90 phút/ngày` hoặc ngưỡng user tự cài) thay vì đoán lịch họp.

---

### 3.C. Quest Personalization theo 3 lĩnh vực

#### 1. Study (Học tập & Ghi nhớ)
- **Nguồn tín hiệu hợp lệ:** `StudyNotes` (mặc định chỉ `subjectName` + `noteTitle`; nội dung chỉ đọc nếu user bật opt-in theo từng note), `Goal` liên quan học tập, lịch ôn tập / kiểm tra nếu được cấp quyền.
- **Chiến lược cá nhân hóa:**
  - *Học kiến thức mới:* Ưu tiên phiên `25–45p` + tiêu chí đầu ra cụ thể (*"tóm tắt 3 ý chính bằng lời của mình"*).
  - *Ôn tập & Lặp lại ngắt quãng:* Theo dõi chủ đề lâu chưa chạm qua `note.updatedAt` (chỉ đọc timestamp/metadata) để gợi ý ôn lại `15–25p`.
  - *Làm bài tập & Chuẩn bị kiểm tra:* Chia Goal học tập lớn thành chuỗi bài tập `Normal` -> `Hard` gần ngày thi, kèm bài tự kiểm tra phát hiện lỗ hổng kiến thức.
  - *Phát hiện nội dung cần luyện thêm:* Nếu user hay sửa tiêu đề, defer, hoặc phản hồi `khó hiểu` ở cùng `subjectId`, hạ kích thước phiên xuống `20–30p` tập trung vào ví dụ cơ bản thay vì nhồi thêm khối lượng.

#### 2. TFT (Chiến thuật & Kỹ năng kiểm soát được)
- **Nguyên tắc vàng:** **Chỉ đánh giá và thưởng cho hành vi người chơi kiểm soát được** (`decision quality`, `scouting routine`, `econ checkpoint`, `VOD review`, `positioning drill`), **tuyệt đối không dùng thứ hạng trận (Top 1–8) hoặc LP gain/loss làm điều kiện hoàn thành Quest hay nguồn tính XP**.
- **Chiến lược cá nhân hóa theo `tftFocusAreas` & kỹ năng:**
  - *Economy:* Giữ mốc `10/20/30/50 vàng` đúng vòng hoặc ghi nhận lý do phá chuỗi hợp lệ.
  - *Scouting & Positioning:* Checklist quan sát tối thiểu 3 nhà đối thủ trước vòng giao tranh quyết định (`4-1`, `5-1`).
  - *Decision Analysis (Hậu trận):* Đánh giá 1–2 quyết định xoay bài / chọn Lõi nâng cấp (Augment) thay vì phán xét thắng thua do RNG.
  - *Học đội hình & meta:* Luyện chuyển bài (pivot) với tối đa 2 biến thể chủ đạo thay vì bắt buộc học thuộc mọi đội hình.

#### 3. Life (Thói quen, Mục tiêu cá nhân & Nhịp sống)
- **Nguồn tín hiệu hợp lệ:** `GoalItem`, `HabitItem` (chỉ `title`, `activeDays`, `completedDates`), `TaskItem` quá hạn. **Không đọc `Journal`, không đọc `Finance`.**
- **Ranh giới an toàn tuyệt đối:** **Không đưa ra chẩn đoán sức khỏe thể chất/tâm lý, không phán xét cảm xúc, không gắn điểm tiêu cực khi user bỏ lỡ ngày nghỉ.**
- **Chiến lược cá nhân hóa:**
  - Neo Quest mới vào thói quen/khung giờ ổn định (habit stacking nhẹ) với độ khó `Easy`/`Normal`.
  - Hỗ trợ sắp xếp việc tồn đọng (chia 1 việc lớn bị hoãn lâu thành bước khởi động `15 phút`).
  - Đề xuất hoạt động chăm sóc nhịp sinh hoạt mang tính trung tính, thực tế (*"uống đủ nước và giãn cơ 10 phút giữa buổi học"*, *"dọn bàn học 15 phút"*), hoàn toàn tôn trọng quyết định từ chối của người dùng.

---

## 4. Chu trình phản hồi khép kín (`Observe → Evaluate → Plan → Propose → User Approval → Execute → Verify → Learn`)

```
1. OBSERVE (Local-Only, Read-Only)
   └─ Thu thập ProgressIntelligenceSnapshot (quests, proposals, goals, habits, tasks, notes meta).
   └─ Cấm đọc Finance / Journal. Gắn nhãn [Observed] cho mọi sự kiện thật.
      │
      ▼
2. EVALUATE (Deterministic First)
   └─ Tính Completion/Defer/Reject metrics trong cửa sổ trượt 7d & 14d (có chống nhiễu).
   └─ Kiểm tra Overload Gate (activeQuests >= 5? pending >= 3? daily >= 3?).
   └─ Đánh giá lại độ khó mục tiêu chỉ khi đủ ngưỡng mẫu & hết cooldown (chi tiết ở AI-4.4-ADAPTIVE-DIFFICULTY).
      │
      ▼
3. PLAN (Deterministic Engine trước; AI Adapter chỉ gọi khi thực sự cần)
   └─ Điều kiện tạo Proposal mới: chưa chạm quota, có khoảng trống ưu tiên từ Goal/Study/TFT/Life,
      chưa bị chặn bởi 48h dedup và không trong giai đoạn user tạm nghỉ.
   └─ Nếu kế hoạch hiện tại vẫn còn phù hợp (pending >= 2 hoặc active 3-4 vừa sức): GIỮ NGUYÊN kế hoạch.
      │
      ▼
4. PROPOSE (Staging Isolated Queue — AI-4.2)
   └─ Validate schema + Action Guard + sanitize Calendar/external input (untrusted).
   └─ Gắn `calculateQuestXpV1()` -> lưu vào Vault module `'quests'` với status `pending_approval`.
      │
      ▼
5. USER APPROVAL (Human-in-the-loop — AI-4.3)
   └─ User xem chi tiết -> Chấp nhận / Sửa & Chấp nhận / Hoãn / Từ chối.
   └─ Chỉnh sửa của user ghi `source.origin = 'user_edited'` (tín hiệu quan trọng để học sở thích, nhưng KHÔNG sửa Goal).
      │
      ▼
6. EXECUTE (Local Vault Task + Quest Execution)
   └─ Chạy Quest & Task liên kết trong Local Vault; user tự chọn bắt đầu hoặc điều chỉnh nhịp.
      │
      ▼
7. VERIFY (Deterministic Criteria Check)
   └─ Xác minh đủ `acceptanceCriteria` trước khi hoàn thành Quest & cấp XP theo `criteriaHash`.
   └─ User có thể gắn tùy chọn feedback ngắn ("Vừa sức" / "Hơi nặng" / "Thiếu thời gian").
      │
      ▼
8. LEARN (Bounded Statistical Update — Không tự củng cố sai lầm)
   └─ Chỉ cập nhật bộ đếm thống kê có phân rã theo thời gian (EMA + sliding window) và TTL cho AI Memory.
   └─ Suy luận AI KHÔNG bao giờ ghi đè sự thật [Observed], KHÔNG thay đổi Goal dài hạn,
      và bị reset/giảm trọng số ngay nếu user liên tục sửa hoặc bác bỏ.
```

### Quy tắc quyết định chính trong chu trình

1. **Khi nào đánh giá lại độ khó?** Chỉ khi có ít nhất **1 phiên biến đổi đủ mẫu** (ví dụ: tích lũy thêm `>= 3` kết cục mới — hoàn thành/hủy/hoãn/từ chối — trong cùng category kể từ lần hiệu chỉnh gần nhất, **VÀ** đã qua cooldown tối thiểu `48 giờ`).
2. **Khi nào tạo Proposal mới vs Giữ nguyên kế hoạch?**
   - **Giữ nguyên** nếu `pendingProposals >= 3`, hoặc `dailyCreated >= 3`, hoặc `activeQuests >= 5`, hoặc toàn bộ slot ngày hôm nay đã đủ so với khả năng hoàn thành.
   - **Tạo mới** khi người dùng còn dư quota, vừa hoàn thành/đóng bớt Quest đang mở, hoặc chủ động yêu cầu gợi ý mới.
3. **Khi nào cần hỏi người dùng thay vì tự đoán?**
   - Khi tỷ lệ `reject` hoặc `defer` tăng cao (`>= 3` lần trong 7 ngày trên cùng Goal/Category) → hiển thị 1 câu hỏi lựa chọn nhanh ở UI (ví dụ: *"Mấy gợi ý gần đây hơi dài, lệch mục tiêu, hay tuần này bạn đang bận?"*) thay vì tự ý hạ cấp mục tiêu.
   - Khi có mâu thuẫn ưu tiên giữa nhiều Goal cùng có hạn gấp.
4. **Cách tránh tạo Quest lặp lại:** So khớp 2 lớp trong `48 giờ`: (a) `normalizedTitleHash` trùng khít, và (b) `topicFingerprint` (chuẩn hóa `category + goalId/subjectId + tokenized keywords`) để tránh sinh 2 Quest chỉ khác cách diễn đạt.
5. **Cách tránh AI tự củng cố đánh giá sai (Anti-Confirmation-Bias Loop):**
   - Tách riêng **Suy luận AI (`AI-Inferred`)** khỏi **Sự kiện thật (`Observed`)**; AI không bao giờ đọc lại suy luận cũ của chính mình như chân lý nếu không có bằng chứng mới.
   - Mọi ghi chú thích nghi (`AI Memory`) đều có **TTL tối đa 30 ngày**, giới hạn trọng số nhỏ hơn tín hiệu `User-Confirmed` gần đây, và tự vô hiệu hóa nếu người dùng chỉnh sửa hoặc từ chối 2 lần liên tiếp theo hướng ngược lại.

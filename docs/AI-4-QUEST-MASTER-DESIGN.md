# MyLife — Phase AI-4: Quest Master Architecture Design

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Architecture Layer:** Built strictly on top of Phase AI-3 (`Orchestrator` + `JobQueueStore` + `Cron Scheduler`) and Phase 6.9–7.1 (`VaultRepository` CAS + `Generation Guard`)
- **Mode:** **DESIGN-ONLY** (Chưa sửa code, chưa tạo migration, chưa triển khai UI, `0 VND`)
- **Date:** `2026-12-12`

---

## 1. Kết quả khảo sát Codebase thực tế (Nền tảng có sẵn & Khoảng trống)

### 1.1. Những thành phần đã tồn tại và có thể tái sử dụng trực tiếp
| Thành phần đã kiểm chứng trong code | Vị trí thực tế | Vai trò trong AI-4 Quest Master |
|---|---|---|
| **Background Orchestrator & Cron Scheduler** | `ai-gateway/src/agent/orchestrator.ts`, `jobQueueStore.ts`, `deterministicRules.ts`, `scheduler.ts` | Cung cấp sẵn queue nguyên tử, lease 90s, debounce 10 phút, `input_hash` dedup, mid-flight permission/Emergency Stop gate, Action Guard và 3 Cron triggers. **AI-4 dùng lại 100%, không tạo queue hay scheduler thứ hai.** |
| **Cloud Cost Governor & Atomic Budget** | `ai-gateway/src/cost/costGovernor.ts` | Giữ nguyên ngưỡng `50k` / `45k` / `1.6k` VND, `paid_api_locked = 1`, `reserveBudgetAtomic()`. |
| **Cloud Workspace Store & Scoped Context** | `ai-gateway/src/workspace/workspaceStore.ts`, `aiContextBuilder.ts` | Đã có `quest_workspace` (AES-256-GCM + `cloud_seq`), `progress_snapshots`, `study_note_opt_ins`, `ai_memories`, `data_permission_grants` với CHECK cấm cứng `finance` & `journal`. |
| **Local Projection & Sync Validator** | `src/services/aiSync/projectionBuilder.ts`, `syncValidator.ts`, `syncCoordinator.ts` | Đã có `buildLocalProjectionEnvelope()` (tôn trọng opt-in, cấm Finance/Journal), `AiSyncCoordinator` (retry + local fallback), và CAS check `expectedGeneration` + `expectedEnvelopeUpdatedAt` (`Feature Flag OFF` mặc định). |
| **Local Encrypted Vault & CAS Services** | `src/services/storage/encryptedRepository.ts`, `src/features/taskService.ts`, `goalService.ts`, `habitService.ts`, `studyNoteService.ts` | Cung cấp lưu trữ IndexedDB mã hóa AES-GCM trong store `'records'` theo `[generation, module]` và semantic bảo vệ `expectedGeneration` + `expectedUpdatedAt` + `expectedEnvelopeUpdatedAt`. |

### 1.2. Các điểm chưa tương thích & khoảng trống cần xử lý khi triển khai AI-4
1. **`quest_workspace` (D1 `0003`) chưa khớp đủ schema AI-4:**
   - `difficulty` hiện chỉ chấp nhận `('easy', 'medium', 'hard')` — **thiếu `'epic'`**.
   - `status` hiện là `('proposed', 'active', 'synced_to_local', 'rejected', 'done', 'conflict_preserved_local')` — cần ánh xạ hoặc mở rộng cho lifecycle đầy đủ (`generated`, `pending_approval`, `accepted`, `in_progress`, `completed`, `edited`, `rejected`, `expired`, `cancelled`, `deferred`).
   - `enc_details` hiện mới lưu `{ title, notes?, dueDate?, reason }` — chưa có `description`, `acceptanceCriteria[]`, `xpReward`, `xpFormulaVersion`, `inputVersion`, `relatedGoalId`, `relatedTaskId`, `suggestedTimeWindow`, `priority`.
2. **`syncValidator.ts` hiện ghi thẳng Quest vào `TaskItem` (`tasks` module):**
   - `applyCloudQuestProposalsToVault()` gọi `createTask()`, làm rơi toàn bộ metadata RPG (`difficulty`, `category`, `xpReward`, `acceptanceCriteria`, `reason`) vì `TaskItem` trong `src/types/models.ts` chỉ có `{ id, title, notes?, dueDate?, completed, createdAt, updatedAt }` và `validators.ts` dùng `assertOnlyAllowedKeys()` cấm mọi trường lạ.
   - Đẩy đề xuất thẳng vào danh sách Task người dùng tự tạo sẽ vi phạm nguyên tắc **"không ghi Quest vào Local Vault trước khi chấp nhận"** và **"không tự ý thay đổi Task do người dùng tạo"**.
   - **Giải pháp thiết kế:** Tách Local **`quests` module** riêng trong `STORE_RECORDS` (cạnh `'tasks'`, `'goals'`, `'habits'`) kèm liên kết tùy chọn `linkedTaskId` khi user chọn "Thêm vào Việc cần làm".
3. **`aiContextBuilder.ts` chưa truyền đủ dữ liệu đã thu thập:**
   - `ProjectionBuilder` đã đẩy `habitCompletionRates` và `goalProgressPct` vào `progress_snapshots`, nhưng `buildAgentScopedAiContext()` mới trả `tasksCompleted7d`, `studyMinutes7d`, `tftDrillStats` — chưa truyền `habitCompletionRates`, `goalProgressPct`, `calendarBusySlots`, và top-K `ai_memories` (dù bảng đã tồn tại trong D1 `0003`).
4. **Chưa có Local RPG Engine & Storage (`XP`, `Level`, `Skill Level`, `Achievement`, `Reward`):**
   - Trong `src/types/models.ts` mới có placeholder `'tft_profile' | 'tft_snapshots' | 'tft_matches'` trong `ModuleKey`; chưa có `'quests'`, `'rpg_profile'`, `'xp_ledger'`, `'achievements'`, `'rewards'`.
5. **Các module nguồn chưa bật thực tế:**
   - `tftFocusAreas` trong `projectionBuilder.ts` hiện là stub `['Economy fundamentals']`; chưa có module nhập liệu TFT (theo yêu cầu, **không tạo module nhập TFT mới trong AI-4 nếu chưa được duyệt riêng**).
   - `calendar_projections` trong D1 `0003` đã có bảng, nhưng đồng bộ Google Calendar server-side OAuth thuộc Phase AI-6; hiện chỉ dùng dạng projection optional khi người dùng cấp quyền.

---

## 2. Kiến trúc Quest Master tổng thể (Tích hợp trực tiếp vào AI-3 Pipeline)

Quest Master **không chạy vòng lặp riêng** mà đóng vai trò **Domain Pipeline** bên trong `orchestrator.ts` (được kích hoạt bởi `job_queue` qua `scheduler.ts` từ AI-3):

```mermaid
flowchart TB
    subgraph LocalVault["Layer 1: Local Vault PWA (IndexedDB AES-GCM — Source of Truth)"]
        Domains["Goals / Tasks / Habits / Study Notes / (Calendar)"]
        PB["ProjectionBuilder + Opt-In Filter (No Finance/Journal)"]
        SyncCoord["AiSyncCoordinator (Pull + Approve + CAS Commit)"]
        QuestLocal["Encrypted 'quests' Module + Optional Linked Task"]
        RpgLocal["Encrypted Local RPG Engine (XP Ledger / Level / Achievements / Rewards)"]
    end

    subgraph Gateway["Layer 2 & 4: AI-3 Orchestrator & Cron Scheduler (Cloudflare Worker)"]
        Orch["executeClaimedJob() — Lease + Emergency Stop + Cost Governor"]
        Rules["Deterministic Rules Engine (0 Tokens)"]
        QM_Plan["1. Quest Planner (Eligible Targets & Quota Check)"]
        QM_Ctx["2. Scoped Context Assembly + Calendar/Memory"]
        AI_Gen["3. Quest Generator (Gemini Adapter / Mock)"]
        QM_Diff["4. Quest Difficulty Evaluator (Time & History Calibration)"]
        QM_Prio["5. Quest Prioritizer & Dedup Merger"]
        QM_Val["6. Quest Validator + Action Guard (Schema + Untrusted Check)"]
        QM_XP["7. Deterministic XP & Reward Calculator (Versioned Formula v1)"]
        QM_Life["8. Quest Lifecycle Manager -> D1 quest_workspace"]
    end

    Domains --> PB -->|"POST /v1/sync/push (10m debounce)"| Orch
    Orch --> Rules
    Rules -->|"No-op / Quota Full / Overdue Triage"| QM_Life
    Rules -->|"Needs AI Planning"| QM_Plan --> QM_Ctx --> AI_Gen --> QM_Diff --> QM_Prio --> QM_Val --> QM_XP --> QM_Life
    QM_Life -->|"GET /v1/sync/pull"| SyncCoord
    SyncCoord -->|"User Review: Pending Approval"| QuestLocal
    QuestLocal -->|"Verified Completion -> Local Deterministic Award"| RpgLocal
```

### 2.1. Bảy thành phần lõi & Phân tách trách nhiệm (Deterministic vs Gemini)

| Thành phần | Chạy ở đâu | Trách nhiệm chính | AI (Gemini) có quyền can thiệp không? |
|---|---|---|---|
| **1. Quest Planner** | Worker (Deterministic) | Chọn lĩnh vực cần lập kế hoạch (`study`, `tft`, `life`), kiểm tra hạn mức ngày (`max 3 new quests/day`), hạn mức backlog (`max 5 active`, `max 3 pending_approval`), kiểm tra scope `data_permission_grants`. | **Không** — Quy tắc cố định 0 token. |
| **2. Quest Generator** | Worker + Provider (`Mock` / `Gemini`) | Phân tích Goals, Tasks, Habits, Study Notes, Calendar busy/free windows và AI Memory để **đề xuất nội dung Quest cụ thể**, tiêu chí hoàn thành (`acceptanceCriteria`), và lý do (`reason`). | **Có (trong khung JSON schema + Action Guard)** — Tuyệt đối không đặt XP hay Level. |
| **3. Quest Difficulty Evaluator** | Worker (Hybrid: Gemini đề xuất thô -> Deterministic hiệu chỉnh cuối) | Đối chiếu `estMinutes`, thời gian rảnh thực tế trong ngày/lịch, tỷ lệ hoàn thành 7 ngày qua, và mức độ quá tải để giữ/hạ độ khó (`easy` → `normal` → `hard` → `epic`) hoặc đề nghị chia nhỏ bước. | Gemini gợi ý; **Deterministic có quyền phủ quyết / hạ cấp khi user quá tải**. |
| **4. Quest Prioritizer** | Worker (Deterministic + ngữ nghĩa) | Xếp hạng ưu tiên theo deadline gần hạn, Goal ưu tiên cao, tránh tạo trùng ngữ nghĩa với Active/Pending Quests (`title similarity + domain/goal match`). | **Không** — Thứ tự & gộp trùng do engine xác định chốt. |
| **5. Quest Validator** | Worker (Deterministic Security Gate) | Chạy `Action Guard`, chặn `L3` / tài chính / prompt injection, kiểm tra độ dài tối thiểu của `acceptanceCriteria` (>= 1 tiêu chí kiểm chứng được), từ chối Quest mơ hồ kiểu *"hãy cố gắng hơn"*. | **Không** — Mọi output vi phạm bị loại bỏ (`INVALID_AI_OUTPUT`). |
| **6. XP & Reward Calculator** | Worker (Preview estimate) + **Local Vault (Official Settlement)** | Tính điểm `xpReward` theo công thức cố định `XP_FORMULA_VERSION = "v1"` dựa trên `difficulty`, `estMinutes`, số tiêu chí, và mốc ngày. **Local Vault tính lại & xác nhận XP chính thức khi Quest thực sự hoàn thành.** | **Cấm tuyệt đối** — Gemini không được xuất hay sửa giá trị `xpReward` chính thức. |
| **7. Quest Lifecycle Manager** | D1 (`quest_workspace`) + Local Vault (`quests` module) | Điều phối chuyển trạng thái (`generated -> pending_approval -> accepted -> in_progress -> completed`), xử lý `edited`, `rejected`, `expired`, `cancelled`, `deferred`, bảo toàn lịch sử & CAS. | **Không** — Không tự ghi Local Vault trước khi user Accept. |

---

## 3. Thiết kế Quest Generation theo 3 lĩnh vực & Đa nguồn ngữ cảnh

### 3.1. Quy tắc tạo Quest cho 3 lĩnh vực ban đầu
1. **Study / Knowledge (`category = 'study'`, nguồn chính `study_agent` / `quest_master`):**
   - **Tín hiệu đầu vào:** `Study Notes` metadata (tên môn `subjectName`, tiêu đề `noteTitle`, `sourceUpdatedAt`; chỉ đọc `content` nếu user opt-in từng note), `Goals` học tập, `Calendar Projection` (nếu có buổi học/thi sắp diễn ra).
   - **Yêu cầu đầu ra:** Phải chỉ rõ **môn/chủ đề + hành động học chủ động + sản phẩm đầu ra kiểm chứng được** (ví dụ: *"Giải 5 bài tập Graph BFS trên giấy và ghi 3 lỗi hay gặp"*, không viết *"Ôn tập môn Toán"* chung chung).
2. **TFT / Strategy (`category = 'tft'`, nguồn `tft_agent`):**
   - **Tín hiệu đầu vào:** `tftFocusAreas` (mục tiêu kỹ năng trong Context Profile đã cấp quyền), `Progress Snapshot.tftDrillStats` (tổng hợp số buổi luyện kỹ năng, không chứa nội dung riêng tư). *(Không tạo module nhập trận TFT mới ở pha này).*
   - **Yêu cầu đầu ra (Controlled Actions Only):** Chỉ tạo Quest luyện **kỹ năng người dùng kiểm soát được 100%** (ví dụ: luyện economy stage 2-1 → 3-2 trong 2 trận normal/hyper, review 1 VOD chuyển bài cấp 8, ghi 3 quyết định roll down). **Cấm tạo Quest thưởng theo LP đạt được hay bắt buộc thắng chuỗi**, tránh lệch động lực và tilt do RNG.
3. **Life / Personal Development (`category = 'life'`, nguồn `life_agent` / `quest_master`):**
   - **Tín hiệu đầu vào:** `Goals` cá nhân + các `milestones`, `Tasks` chưa xong/gần hạn, `Habits` bị gián đoạn cần khôi phục nhịp nhẹ (`habitCompletionRates`), `Calendar` khung giờ trống.
   - **Yêu cầu đầu ra:** Biến Goal lớn thành 1 bước nhỏ thực hiện được trong 1 phiên (`15–60 phút`), kèm `acceptanceCriteria` đo được (ví dụ: *"Soạn 3 ý chính cho mục tiêu Reading tháng 12 và chốt 1 khung giờ đọc 20 phút tuần này"*). Cấm câu sáo rỗng (*"Hãy cố gắng hơn"*, *"Chăm chỉ lên"*).

### 3.2. Nguồn ngữ cảnh hợp lệ (Multi-Source Mapping)
| Nguồn dữ liệu | Phạm vi tối đa gửi Planner/AI | Chống lộ riêng tư |
|---|---|---|
| **Goals** (`goals`) | Top 15 goal titles + milestone completion % + targetDate gần hạn | Không gửi ghi chú nhạy cảm ngoài scope nếu chưa cho phép |
| **Tasks** (`tasks`) | Top 25 task summaries (`localId`, `title`, `dueDate`, `completed`) | Không tự sửa Task người dùng tạo |
| **Habits** (`habits` / `progress`) | Tỷ lệ hoàn thành 7 ngày (`habitCompletionRates`) dạng số thực `[0..1]` | Chỉ dùng nhận diện quá tải/nhịp thói quen |
| **Study Notes** (`study_notes`) | Top 20 notes (`subjectName`, `noteTitle`); chỉ kèm `content` khi `contentOptIn = true` | Bọc trong `<untrusted_user_content>` |
| **Calendar Projection** (`calendar`) | Chỉ busy/free slots 3–7 ngày tới + tiêu đề rút gọn `<= 120` ký tự | Không gửi `description` dài, attendees, email |
| **Progress Snapshot** (`progress`) | Tổng hợp 7 ngày (`tasksCompleted7d`, `studyMinutes7d`, streak/tỷ lệ) | Chỉ số liệu tổng hợp |
| **AI Memory** (`memory`) | Top-K `<= 15` memory (`user_confirmed` ưu tiên, bỏ `expired`) | Có thể thu hồi/xóa tức thời theo scope |
| **Finance & Journal** | **0 byte** | Khóa cứng ở mọi tầng |

---

## 4. Quest Data Model chuẩn hóa (Cloud Workspace ↔ Local Vault)

### 4.1. Trường dữ liệu đầy đủ của một Quest (`QuestPayloadV2`)
Mọi Quest hợp lệ phải có đầy đủ:
- `questId` (`qst_<uuid>`) & `idempotencyKey` + `inputVersion` (`sourceRevision` / `input_hash`)
- `title` (10–120 ký tự, bắt đầu bằng động từ hành động)
- `description` (mô tả bước làm cụ thể, `<= 400` ký tự)
- `category`: `'study' | 'tft' | 'life'`
- `sourceAgent`: `'quest_master' | 'study_agent' | 'tft_agent' | 'life_agent' | 'review_agent'`
- `relatedGoalId?: string` (tham chiếu `gol_...`) & `relatedTaskId?: string` (nếu bám theo một Task)
- `difficulty`: `'easy' | 'normal' | 'hard' | 'epic'` *(tương thích map `medium` trong schema AI-2.1 -> `normal`)*
- `estMinutes`: số nguyên `5..240`
- `suggestedDeadline?: string` (`YYYY-MM-DD`) & `suggestedTimeWindow?: { startIso: string; endIso: string }` (nếu ghép được vào slot rảnh Calendar)
- `acceptanceCriteria`: mảng `1..3` tiêu chí hoàn thành cụ thể (ví dụ `["Hoàn thành 10 bài quiz", "Chấm lại câu sai"]`), **bị khóa hash (`criteriaHash`) khi Quest chuyển sang `in_progress`**
- `xpReward`: số nguyên tính bởi **Deterministic XP Calculator** kèm `xpFormulaVersion: 'v1'`
- `reason`: lý do AI đề xuất Quest này dựa trên dữ liệu nào (`<= 300` ký tự)

### 4.2. Quan hệ giữa `quest_workspace` (D1 Cloud), `quests` (Local Vault), `TaskItem` và `GoalItem`
1. **D1 `quest_workspace`:** Là **staging buffer mã hóa** cho các Quest ở trạng thái `generated` / `pending_approval` (hoặc đồng bộ trạng thái `accepted`/`rejected`/`expired`/`completed` để Planner không tạo trùng).
2. **Local Vault `quests` module (IndexedDB `'records'`, `module: 'quests'`):**
   - Chỉ ghi bản ghi `QuestItem` chính thức vào Local Vault **sau khi người dùng bấm `Accept`** (hoặc tự động lưu ở local stage `'pending_approval'` chỉ để hiển thị UI duyệt tay tách biệt hoàn toàn với `'tasks'` — không bao giờ làm bẩn danh sách Task cá nhân!).
   - Thiết kế tối ưu: khi sync pull về thiết bị, PWA có thể hiển thị card **Suggested Quests (`pending_approval`)** từ sync cache/inbox riêng, và **chỉ gọi `createQuest()` ghi vào Encrypted Local Vault khi user bấm `Accept` (hoặc `Edit & Accept`)**.
3. **Liên kết `QuestItem` ↔ `TaskItem` & `GoalItem`:**
   - Một `QuestItem` có `relatedGoalId` trỏ đọc tới `GoalItem` (không tự ý sửa `GoalItem`).
   - Khi người dùng chấp nhận Quest, nếu muốn Quest hiện trong danh sách việc làm hàng ngày (`Tasks`), UI/Service có thể tùy chọn tạo 1 `TaskItem` liên kết (`linkedTaskId`), đánh dấu hoàn thành đồng bộ hai chiều có kiểm tra CAS, nhưng **tuyệt đối không ghi đè Task do user tự tạo trước đó**.

---

## 5. Future UI Concept (Chỉ mô tả thiết kế — Không sửa UI hiện tại)

> Tuân thủ Phase 2 & 6.3: **Giữ đúng 2 khu vực điều hướng chính: `Home` và `Settings`. Không biến Home thành danh sách dài hay game hóa quá đà.**

### 5.1. Trải nghiệm Quest trên `Home` (Gọn, tối đa thông tin trong 1–2 màn hình iPhone)
- **RPG Status Pill / Compact Strip (đầu Home hoặc dưới lời chào):**
  - Hiển thị ngắn gọn `Lv. <OverallLevel> • <XP>/<NextLevelXP> XP` + 3 chip nhỏ Skill Level (`Study`, `TFT`, `Life`). Chạm vào để mở chi tiết trong Settings hoặc modal xem nhanh tiến độ/Reward mới mở khóa.
- **Suggested Quests (`Pending Approval`, tối đa 1–2 thẻ gọn khi có):**
  - Hiện tiêu đề, tag `Category + Difficulty + EstMinutes + +XP`, `reason` 1 dòng.
  - Đúng **3 nút chạm chuẩn `>= 44px`:** `Chấp nhận` (Accept) · `Sửa` (Edit) · `Bỏ qua` (Reject).
- **Active Quests (giới hạn hiển thị tối đa `3–5` mục gọn):**
  - Checklist hoàn thành kèm thanh progress tiêu chí (`acceptanceCriteria`), giống UX tick + Undo an toàn của Home hiện tại; chỉ khi xác nhận hoàn thành đủ tiêu chí mới mở khóa/cộng XP.
- **Milestone / Achievement Banner (chỉ hiện khi vừa mở khóa sự kiện có ý nghĩa):** Banner gọn 1 dòng dẫn tới xác nhận Reward tự chọn.

### 5.2. Khu vực `Settings > AI Control Center / Quest Master`
Cấu hình chi tiết đều nằm trong `Settings` theo pattern master-detail hiện tại:
1. **Quest Preferences:** Bật/tắt từng domain (`Study`, `TFT`, `Life`), giới hạn Quest mới/ngày (`1–3`), độ khó mặc định mong muốn, giờ nhắc ôn tập.
2. **Agent Permissions:** Bảng cấp/thu hồi từng scope (`tasks`, `goals`, `habits`, `study_notes` + per-note opt-in, `calendar`, `tft`, `progress`, `memory`); hiển thị rõ trạng thái khóa cứng `Finance` & `Journal`.
3. **XP, Achievements & Reward Catalog:** Xem công thức XP `v1` minh bạch, lịch sử `XP Ledger` (immutable), danh sách Achievement đã mở và tự tạo/xác nhận **Reward thực tế cá nhân** (ví dụ: *"Xem 1 tập anime"*, *"1 ly trà sữa"* — hoàn toàn phi tài chính/phi giao dịch).
4. **Auto-Accept Settings (Future Opt-in — MẶC ĐỊNH OFF):** Công tắc tắt hoàn toàn mặc định; chỉ trong tương lai nếu user bật tay có thể cho phép tự động chấp nhận Quest `L1` (`Easy`) thuộc 1 domain chọn trước với trần số lượng nghiêm ngặt.

# MyLife — Phase AI-4 Design Report (Quest Master & Personal RPG)

- **Workspace:** `D:\MyLife`
- **Phase:** `AI-4` (**DESIGN-ONLY** — Chưa sửa code, chưa tạo migration, chưa tạo Cloud resource, chưa triển khai UI, `0 VND`)
- **Date:** `2026-12-12`

---

## 1. Những gì đã khảo sát từ codebase thực tế

Đã đọc và đối chiếu trực tiếp source code và schema hiện hữu:
- `ai-gateway/src/agent/`: Đã có `jobQueueStore.ts`, `deterministicRules.ts`, `orchestrator.ts`, `scheduler.ts` (Phase AI-3.1–AI-3.4), `jobRunner.ts`. Đã sẵn atomic lease 90s, debounce 10 phút, `input_hash` dedup, mid-flight permission/Emergency Stop gate, Action Guard và 3 Cron triggers.
- `ai-gateway/src/workspace/workspaceStore.ts` & `aiContextBuilder.ts` & `0003_cloud_workspace_v2.sql`: Đã có `quest_workspace`, `data_permission_grants`, `progress_snapshots`, `study_note_opt_ins`, `ai_memories`, `calendar_projections`, `sync_tombstones`.
- `ai-gateway/src/cost/costGovernor.ts` & `ai-gateway/src/types.ts` & `src/index.ts`: Đã khóa `50k`/`45k`/`1.6k` VND, `paid_api_locked = 1`, `AiStructuredAction` mới có `easy|medium|hard` và 1 đề xuất thô chưa có `acceptanceCriteria` / `xpFormulaVersion`.
- `src/services/aiSync/` (`projectionBuilder.ts`, `syncValidator.ts`, `syncCoordinator.ts`, `syncTypes.ts`, `featureFlag.ts`): `AI_CLOUD_WORKSPACE_ENABLED = false`; `syncValidator.ts` hiện gọi `createTask()` trực tiếp vào `'tasks'` khi cho phép auto-create và làm rơi metadata RPG (`difficulty`, `xpReward`, `acceptanceCriteria`).
- `src/types/models.ts`, `src/services/storage/db.ts`, `src/services/validation/validators.ts`, `src/features/*`:
  - `IndexedDB` (`mylife_db` v1) dùng 2 store (`meta`, `records` với `[generation, module]`), dễ dàng mở rộng thêm module mới bằng `ModuleKey` + strict runtime validator mà **không đổi schema DB v1 hay phá backup cũ**.
  - `TaskItem` (`tasks`) không có metadata Quest; `ModuleKey` có placeholder `tft_*` chưa triển khai; chưa có module `'quests'`, `'xp_ledger'`, `'rpg_profile'`, `'rewards'`.
- `docs/AI-2-IMPLEMENTATION-REPORT.md`, `docs/AI-3-IMPLEMENTATION-REPORT.md`, `docs/AI-HUB-ARCHITECTURE-v1.1.md`, `docs/AI-2-D1-SCHEMA.md`.

---

## 2. Tài liệu thiết kế đã tạo (7 file trong `docs/`)

1. [AI-4-QUEST-MASTER-DESIGN.md](file:///d:/MyLife/docs/AI-4-QUEST-MASTER-DESIGN.md) — Kết quả khảo sát chi tiết, kiến trúc 7 thành phần Quest Master chạy bên trong Orchestrator AI-3, phân tách trách nhiệm Gemini vs Deterministic Rules, chuyên môn hóa 3 lĩnh vực (`Study`, `TFT`, `Life`), Quest Data Model, quan hệ `quest_workspace` ↔ `quests` ↔ `TaskItem` ↔ `GoalItem`, và Future UI Concept (giữ Home + Settings).
2. [AI-4-QUEST-LIFECYCLE.md](file:///d:/MyLife/docs/AI-4-QUEST-LIFECYCLE.md) — State machine đầy đủ (`generated -> pending_approval -> accepted -> in_progress -> completed` + `edited`, `rejected`, `expired`, `cancelled`, `deferred`), 2 Sequence Diagrams (Approval & CAS Pull; Completion Verification & Idempotent XP), ánh xạ tương thích `0003`, và mô hình opt-in Auto-Accept tương lai (mặc định OFF).
3. [AI-4-XP-LEVEL-REWARD-SYSTEM.md](file:///d:/MyLife/docs/AI-4-XP-LEVEL-REWARD-SYSTEM.md) — Hệ thống 2 lớp (`Overall Level` + `Skill Level` Study/TFT/Life), công thức XP `v1` xác định (`25/50/90/150 XP` + effort/criteria caps, max `200 XP/quest`, `350 XP/ngày`), bảng ví dụ 10 Level đầu tiên (`0 -> 7.800 XP`), Deterministic Achievement Engine, Self-Confirmed Reward phi tài chính, và 6 cơ chế Anti-Exploit + immutable `xp_ledger`.
4. [AI-4-AGENT-PROMPT-AND-COST-DESIGN.md](file:///d:/MyLife/docs/AI-4-AGENT-PROMPT-AND-COST-DESIGN.md) — Phân loại `Easy/Normal/Hard/Epic`, Adaptive Calibration chống quá tải (không hạ target `GoalItem`), giới hạn chống spam (`3` mới/ngày, `3` pending, `5` active, 48h dedup), Model Routing không hardcode paid model ID, Prompt `<untrusted_user_content>`, và ước toán chi phí `< 15k–25k VND/tháng` hoặc `0 VND` (`Mock` / AI Pro credit).
5. [AI-4-SECURITY-AND-DATA-INTEGRATION.md](file:///d:/MyLife/docs/AI-4-SECURITY-AND-DATA-INTEGRATION.md) — Permission Matrix cho 10+ domain (cấm 100% Finance & Journal), tích hợp AES-GCM trong `STORE_RECORDS` không đổi `MYLIFE_DB_VERSION`, thiết kế nâng cấp D1 `0005` & `aiContextBuilder.ts`, và 10 Failure Scenarios + Safe Degrade Playbook.
6. [AI-4-IMPLEMENTATION-PLAN.md](file:///d:/MyLife/docs/AI-4-IMPLEMENTATION-PLAN.md) — Lộ trình 6 giai đoạn nhỏ (`AI-4.1 -> AI-4.6`), ranh giới cổng phê duyệt và bộ tiêu chí test cụ thể.
7. [AI-4-DESIGN-REPORT.md](file:///d:/MyLife/docs/AI-4-DESIGN-REPORT.md) — Báo cáo tổng hợp này.

---

## 3. Những gì tái sử dụng được vs Những điểm cần thay đổi khi triển khai

### Tái sử dụng trực tiếp
- Toàn bộ hạ tầng hàng đợi AI-3 (`jobQueueStore.ts`, atomic lease 90s, debounce 10 phút, `input_hash`, `scheduler.ts` với 3 cron triggers Free, `orchestrator.ts` 10-step gate, `costGovernor.ts`). Không xây hệ thống queue/scheduler mới.
- Toàn bộ kiến trúc mã hóa `EncryptedRepository` (`STORE_RECORDS` theo `[generation, module]`), CAS (`expectedGeneration`, `expectedEnvelopeUpdatedAt`, `expectedUpdatedAt`), và `BackupService`.

### Những điểm cần cập nhật khi bước vào AI-4 Implementation (chỉ sau khi được duyệt)
1. **Local Vault Models & Validators (`src/types/models.ts`, `validators.ts`):** Thêm `'quests'`, `'rpg_profile'`, `'xp_ledger'`, `'rewards'` vào `ModuleKey` + viết strict runtime validators; giữ `TaskItem` nguyên vẹn.
2. **Client Sync (`src/services/aiSync/syncValidator.ts`):** Thay hành vi tạo thẳng `TaskItem` bằng staging **`pending_approval` inbox**; chỉ ghi `QuestItem` vào Vault `'quests'` (và tùy chọn link task) sau khi user bấm **Chấp nhận (`Accept`)**.
3. **D1 Schema `0005` (`ai-gateway/migrations/`):** Mở rộng `quest_workspace` thêm `'epic'`, trạng thái lifecycle AI-4, `title_hash`, `input_version`, `xp_reward_preview`, `criteria_count` while mapping cleanly from `0003`.
4. **AI Context & Schemas (`aiContextBuilder.ts`, `requestSchemas.ts`):** Bổ sung `habitCompletionRates`, `goalProgressPct`, `ai_memories` vào `buildAgentScopedAiContext()` và mở rộng `AiStructuredAction` nhận `acceptanceCriteria[]` + `description`.

---

## 4. Rủi ro, Giả định & Những điều chưa thể xác minh

1. **Chưa xác minh cân bằng XP thực tế trên nhịp sinh hoạt thật của bạn:** Bảng 10 Level (`~120 XP/ngày`, đạt Level 10 sau `~65 ngày`) là giả định cân bằng hợp lý ban đầu; công thức được gắn `XP_FORMULA_VERSION = "v1"` để có thể tinh chỉnh sang `v2` nếu cần mà không làm sai `xp_ledger` cũ.
2. **Dữ liệu TFT & Google Calendar Cloud:** Hiện tại chưa có module nhập dữ liệu TFT và `calendar_projections` chưa nối OAuth server (thuộc AI-6). Thiết kế AI-4 xử lý an toàn khi thiếu hai nguồn này (dùng `tftFocusAreas` tổng hợp khi bật và bỏ qua slot lịch khi chưa có Calendar projection).
3. **Cloudflare Workers Free `10ms` CPU & Gemini Free / AI Pro credit:** Vẫn giữ nguyên ranh giới chưa xác minh trên cloud thật như báo cáo AI-3; mọi AI call thực tiếp tục bị khóa cho tới khi kiểm chứng thực tế và được duyệt riêng.

---

## 5. Thứ tự triển khai AI-4 đề xuất (sau khi bạn phê duyệt)
1. **AI-4.1:** Local RPG Engine, XP/Level/Achievement/Reward Services & `'quests'` Vault Storage (Synthetic + CAS tests).
2. **AI-4.2:** Migration `0005` trên local D1 + Quest Schema Validation + `aiContextBuilder` enrichment.
3. **AI-4.3:** `QuestPlanner`, `QuestDifficultyEvaluator`, `QuestPrioritizer` bên trong AI-3 Orchestrator.
4. **AI-4.4:** Approval Inbox & `syncValidator` CAS (`pending_approval` -> `Accept/Edit/Reject`, giữ `AI_CLOUD_WORKSPACE_ENABLED = false`).
5. **AI-4.5:** UI gọn trên `Home` & `Settings` *(cần phê duyệt riêng)*.
6. **AI-4.6:** Privacy Audit & Opt-in Activation *(cần phê duyệt riêng)*.

---

## 6. Xác nhận tuân thủ ranh giới Design-Only
- **Không sửa bất kỳ file source code nào** trong `src/`, `ai-gateway/src/`, `tests/`, `package.json`, `wrangler.jsonc`.
- **Không tạo migration SQL mới** (`0005` chỉ nằm trên giấy thiết kế).
- **Không tạo Cloudflare resource, không deploy Worker/Netlify, không bật billing, không gọi Gemini API thật, không bật `AI_CLOUD_WORKSPACE_ENABLED`, không chạm dữ liệu Vault/Finance/Journal/OAuth thật.**

**Trạng thái:** Hoàn tất **Phase AI-4 Design**. Đã dừng và chờ đánh giá của bạn trước khi chuyển sang triển khai AI-4.

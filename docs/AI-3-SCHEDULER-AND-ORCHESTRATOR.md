# MyLife — Phase AI-3: Background Scheduler & Agent Orchestrator

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Runtime Constraints:** Cloudflare Workers Free (`100.000 req/day`, **`10ms CPU/invocation`**, tối đa `3 Cron Triggers/Worker`, không có SLA 24/7)
- **Date:** `2026-12-12`

---

## 1. Kiến trúc Background Scheduler (Cloudflare Free Tier)

> **Nguyên tắc thực tế:** Cloudflare Free **không** bảo đảm SLA 24/7 và Cron bị trượt không tự retry ở hạ tầng. Mọi trạng thái công việc phải nằm trong D1 (`job_queue`) để chu kỳ Cron tiếp theo tự bù sạch.

### 1.1. Phân bổ đúng 3 Cron Triggers Free (`wrangler.jsonc` tương lai)

| Cron Expression (UTC) | Giờ Việt Nam (`UTC+7`) | Vai trò | Độ phức tạp & Tải D1 |
|---|---|---|---|
| `*/15 * * * *` | Mỗi 15 phút | **Main Adaptive Dispatcher & Lease Reclaimer:**<br>1. Đánh dấu `expired` cho job quá `deadline_at`.<br>2. Reclaim job `claimed` hết hạn lease (`>90s`).<br>3. Đánh thức job `deferred` nếu qua ngày mới/gỡ stop.<br>4. Claim & chạy tối đa **`MAX_JOBS_PER_CRON = 2`** (hoặc `1` nếu gọi LLM). | ~`2.880` lần/tháng; `~1–3ms CPU` nếu rỗng (`1 SELECT`); `~3–6ms CPU` nếu chạy 1–2 jobs |
| `0 17 * * *` | `00:00 ICT` hàng ngày | **Daily Maintenance & Rollover:**<br>- Dọn `auth_nonces`, `budget_reservations` hết hạn, `budget_month_counters` hết hạn, `ai_memories` ephemeral hết TTL, `job_attempts` > 30 ngày.<br>- Xếp job `quest_daily_plan` (P2) nếu user bật tự động lập kế hoạch ngày. | `30` lần/tháng; chạy SQL `DELETE LIMIT 500` theo batch |
| `0 12 * * 0` | `19:00 Chủ Nhật ICT` | **Weekly Review Trigger:**<br>- Tạo job `weekly_review_digest` (P3) cho user có scope `progress` bật. | `4` lần/tháng |

### 1.2. Event-Driven + Adaptive Batching (Tránh gọi AI thừa)
1. **Event-driven từ `/v1/sync/push`:** Khi PWA đẩy `SyncEnvelope` mới:
   - Tính `input_hash` trên tập trường đã được cấp quyền.
   - Nếu `input_hash === last_completed_input_hash` -> **KHÔNG tạo job mới (`0 tokens`, `0 D1 job writes`)**.
   - Nếu có thay đổi mới: tạo/cập nhật job ở trạng thái `queued` với **`scheduled_for = now + DEBOUNCE_SECONDS (10 phút)`** và `idempotency_key` theo cửa sổ 15 phút (`debounce`). Nếu người dùng sửa liên tiếp 5 Task trong 5 phút lúc mở app, chỉ **1 job duy nhất** được gộp và chạy sau khi người dùng đóng app!
2. **Chia nhỏ batch chống vượt `10ms CPU`:**
   - **Rule cứng:** Một invocation của `scheduled()` chỉ chạy tối đa **`1` LLM job** (hoặc tối đa **`2` deterministic rule-only jobs**). Nếu hàng đợi có nhiều job, các job còn lại tự động chờ chu kỳ `*/15` tiếp theo — phù hợp hoàn toàn với Personal OS (1 người dùng) và không bao giờ vượt `10ms CPU`.
   - Khi decrypt D1 records trong `aiContextBuilder.ts`, giới hạn mỗi lần đọc tối đa `20` `study_note_opt_ins` và `25` `taskRefs`.

---

## 2. Thiết kế Agent Orchestrator

### 2.1. Pipeline điều phối Deterministic-First

```
Job Claimed
   │
   ▼
[1. Security & Permission Pre-check (0 tokens)]
   - Check agent_state (Global & Per-Agent Emergency Stop)
   - Check data_permission_grants (scope vẫn granted & chưa revoke)
   │
   ▼
[2. Deterministic Rule Engine (0 tokens)]
   - Check input_hash chưa xử lý? Nếu trùng -> completed no-op
   - Check deadline đã qua? -> expired
   - Check tải trọng Quest: Nếu đã có >= 5 AI Quests 'pending_pull'/'active' -> defer P2/P3 (không spam)
   - Nếu jobType là 'security_revoke_cleanup' hoặc 'maintenance_retention' -> chạy 100% SQL xác định, xong ngay!
   - Nếu sự kiện lịch trùng giờ cố định và dời được bằng slot trống hiển nhiên -> tạo đề xuất không cần gọi Gemini!
   │
   ▼ (Chỉ khi Rule Engine xác định cần suy luận AI)
[3. Agent & Model Router + Cost Governor Gate]
   - Chọn Agent chuyên môn & Model Class phù hợp
   - Gọi reserveBudgetAtomic() (Fail-Closed nếu billing unknown / hết cap)
   │
   ▼
[4. Context Assembly + AIProvider Call]
   - Gọi buildAgentScopedAiContext() theo quyền tối thiểu của Agent
   - Bọc dữ liệu ngoài trong <untrusted_data> + gọi AIProvider
   │
   ▼
[5. Mid-Flight Guard + Action Guard + D1 Commit]
   - Re-check agent_state + data_permission_grants
   - Validate schema JSON + whitelist L1/L2 (chặn L3)
   - Lưu quest_workspace (pending_pull) + settleUsage + action_logs
```

### 2.2. Bảng định tuyến Agent & Model Class (Không hardcode model ID)

| `job_type` | Agent chọn | Độ phức tạp | Model Class đề xuất (đọc từ Worker Env Config) | Ghi chú |
|---|---|---|---|---|
| `sync_delta_evaluate`, `security_*`, `maintenance_*` | System Rule Engine | Xác định | **None (`0` LLM call)** | Xử lý thuần TypeScript/SQL |
| `quest_daily_plan` | `quest_master` | Trung bình | **Flash / Flash-Lite class** | Chỉ sinh 1–3 Quest cân bằng |
| `study_quest_generate` | `study_agent` | Trung bình–Cao | **Flash class** (hoặc Reasoning nếu giải thích khái niệm phức tạp được cấu hình) | Chỉ đọc `study_note_opt_ins` |
| `tft_drill_generate` | `tft_agent` | Trung bình | **Flash / Flash-Lite class** | Đánh giá kỹ năng kiểm soát được |
| `life_schedule_balance` | `life_agent` | Nhẹ–Trung bình | **Flash-Lite class** | Ưu tiên rule check khung giờ trước |
| `weekly_review_digest` | `review_agent` | Cao (1 lần/tuần) | **Strong Reasoning / Hydrogen class** (tự hạ xuống Flash-Lite nếu ngân sách tháng > 70%) | Tổng kết tiến độ tuần |

### 2.3. Adaptive Budget & Priority Throttling
- Khi `monthlySpend < 50%` internal stop (`22.500 VND`): chạy bình thường P0–P3.
- Khi `monthlySpend` trong `[50%..85%]` (`22.500..38.250 VND`): hoãn `P3` (`weekly_review_digest`), hạ model class của `P2` sang `Flash-Lite`.
- Khi `monthlySpend >= 85%` (`>= 38.250 VND`) đến `45.000 VND`: **chỉ chạy `P0/P1` bằng Deterministic Rule Engine**, toàn bộ job cần LLM chuyển `deferred` (`BUDGET_THROTTLED`).

---

## 3. Đề xuất Worker & TypeScript Interfaces *(Design Specification Only)*

```ts
export interface ScheduledDispatcher {
  runCronTick(params: {
    cron: string
    scheduledTimeMs: number
    env: GatewayEnv
  }): Promise<{
    expiredCount: number
    reclaimedCount: number
    claimedJobs: number
    completedJobs: number
    deferredJobs: number
  }>
}

export interface DeterministicRuleResult {
  handledWithoutAi: boolean
  reasonCode: string
  proposedActions?: AiStructuredAction[]
}

export interface AgentOrchestrator {
  routeJob(job: ClaimedJobRow, budgetRatio: number): {
    agentKey: AgentKey
    modelClass: 'none' | 'flash_lite' | 'flash' | 'reasoning'
  }
  evaluateDeterministicRules(
    job: ClaimedJobRow,
    context: AgentScopedAiContext
  ): Promise<DeterministicRuleResult>
}
```
*(Ghi chú: Tách rõ logic điều phối vào `ai-gateway/src/agent/orchestrator.ts` và `scheduler.ts` ở pha triển khai AI-3, giữ nguyên `jobRunner.ts` interface tương thích cho HTTP test).*

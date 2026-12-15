# MyLife — Phase AI-2.1 Implementation Report (Local Cloud Workspace)

- **Workspace:** `D:\MyLife` (`D:\MyLife\ai-gateway\` & `D:\MyLife\src\services\aiSync\`)
- **Date:** `2026-12-12`
- **Actual Cost Incurred:** **0 VND**
- **Data / Cloud / Deploy Status:** Chỉ dùng synthetic data · Không tạo Cloud resource thật · Không bật billing · Không deploy · Feature flag mặc định OFF

---

## 1. Danh sách file mới và file được sửa

### A. Migration & Cloud Workspace Backend (`D:\MyLife\ai-gateway\`)
1. **Mới:** [0003_cloud_workspace_v2.sql](file:///d:/MyLife/ai-gateway/migrations/0003_cloud_workspace_v2.sql) — Schema Cloud Workspace v2 tương thích ngược với `0001` & `0002` (`users`, `data_permission_grants`, `context_profiles`, `study_note_opt_ins`, `calendar_connections`, `calendar_projections`, `quest_workspace`, `progress_snapshots`, `ai_memories`, `sync_metadata`, `sync_tombstones`, `budget_month_counters`).
2. **Mới:** [workspaceStore.ts](file:///d:/MyLife/ai-gateway/src/workspace/workspaceStore.ts) — Lớp truy cập D1 (`WHERE user_id = ?`), thực thi permission grants/revocation, mã hóa AES-256-GCM cho context/study notes/progress/quests, tombstones, và `deleteCloudWorkspacePreservingMonthlyBudget()`.
3. **Mới:** [aiContextBuilder.ts](file:///d:/MyLife/ai-gateway/src/workspace/aiContextBuilder.ts) — Layer 4 AI Context Builder lọc dữ liệu theo từng Agent (`study_agent`, `tft_agent`, `quest_master`, `life_agent`, `review_agent`) và chặn tuyệt đối Finance/Journal.
4. **Mới:** [cloud-workspace.test.ts](file:///d:/MyLife/ai-gateway/tests/cloud-workspace.test.ts) — Bộ kiểm thử Miniflare D1 cho schema `0003`, Study Notes metadata-only/opt-in, cross-user isolation và xóa Cloud Workspace.
5. **Sửa:**
   - [envelopeCrypto.ts](file:///d:/MyLife/ai-gateway/src/crypto/envelopeCrypto.ts) — Mở rộng `resolveKekKeyring()` đọc động `CLOUD_DATA_KEYRING_JSON` và bất kỳ biến `CLOUD_DATA_KEK_V{n}`.
   - [costGovernor.ts](file:///d:/MyLife/ai-gateway/src/cost/costGovernor.ts) — Tích hợp `budget_month_counters.retained_cost_vnd` vào kiểm tra trần tháng và thêm `purgeExpiredBudgetCounters()`.
   - [types.ts](file:///d:/MyLife/ai-gateway/src/types.ts) — Bổ sung `WorkspaceScopeKey` và field keyring động trên `GatewayEnv`.
   - [index.ts](file:///d:/MyLife/ai-gateway/src/index.ts) — Bổ sung endpoints `/v1/permissions`, `/v1/permissions/revoke`, `/v1/sync/push`, `/v1/sync/pull`, `/v1/sync/ack`, `/v1/workspace/quests`, `/v1/workspace/delete`.
   - [d1TestHarness.ts](file:///d:/MyLife/ai-gateway/tests/d1TestHarness.ts) — Cập nhật `resetTables()` dọn đầy đủ các bảng `0003`.

### B. Client Projection & Sync Protocol (`D:\MyLife\src\services\aiSync\` & `D:\MyLife\tests\`)
1. **Mới:** [featureFlag.ts](file:///d:/MyLife/src/services/aiSync/featureFlag.ts) — `AI_CLOUD_WORKSPACE_ENABLED = false` (tắt mặc định, không gắn vào UI).
2. **Mới:** [syncTypes.ts](file:///d:/MyLife/src/services/aiSync/syncTypes.ts) — Kiểu dữ liệu `PushSyncEnvelope`, `StudyNoteProjectionItem`, `CloudPullQuestItem`, `PullApplyOutcome`.
3. **Mới:** [projectionBuilder.ts](file:///d:/MyLife/src/services/aiSync/projectionBuilder.ts) — `buildLocalProjectionEnvelope()` chỉ đọc các service hợp lệ (`tasks`, `goals`, `habits`, `study_notes` metadata-only mặc định / content theo opt-in từng note, `profile` bỏ avatar), từ chối `'finance'`/`'journal'` và yêu cầu `syntheticOnlyFixture: true`.
4. **Mới:** [syncValidator.ts](file:///d:/MyLife/src/services/aiSync/syncValidator.ts) — `applyCloudQuestProposalsToVault()` dùng `createTask`/`updateTask` chuẩn CAS Phase 6.9–7.1 (`expectedGeneration`, `expectedUpdatedAt`, `expectedEnvelopeUpdatedAt`), chống trùng idempotency, chặn hồi sinh tombstones, không ghi đè dữ liệu Local mới hơn.
5. **Mới:** [syncCoordinator.ts](file:///d:/MyLife/src/services/aiSync/syncCoordinator.ts) — `AiSyncCoordinator` gộp tiến trình sync đồng thời trên cùng thiết bị (`inFlightPromise`), retry mạng giới hạn, khôi phục khi ack bị gián đoạn, và degrade an toàn về `local_only_fallback`.
6. **Mới:** [phase-ai2.1-client-sync.test.ts](file:///d:/MyLife/tests/phase-ai2.1-client-sync.test.ts) — Kiểm thử end-to-end phía client trên `InMemoryVaultRepository` & `seedSyntheticPhase4Fixture()`.

### C. File hệ thống hiện hữu được giữ nguyên 100%
- Không sửa bất kỳ file nào trong `src/App.tsx`, `src/app/`, `src/features/`, `src/services/storage/`, `src/services/encryption/`, `src/services/backup/`, `src/services/googleCalendarService.ts`, `package.json`, `vite.config.ts`.

---

## 2. Migration & D1 Schema (`0003_cloud_workspace_v2.sql`)

- Áp dụng nối tiếp sạch trên `0001` và `0002` (`29 commands executed successfully ✅`), không phá vỡ các bảng AI-1 (`pairing_codes`, `devices`, `auth_nonces`, `job_queue`, `usage_ledger`, `budget_reservations`).
- **Study Notes (`study_note_opt_ins`):** Metadata (`subjectId`, `subjectName`, `noteTitle`) mã hóa trong `enc_metadata`; cột `enc_content` mặc định `NULL` và chỉ lưu bản mã hóa khi `content_opt_in = 1`.
- **Delete Cloud Workspace (`deleteCloudWorkspacePreservingMonthlyBudget`):** Xóa sạch `users`, `devices`, `data_permission_grants`, `context_profiles`, `study_note_opt_ins`, `quest_workspace`, `progress_snapshots`, `ai_memories`, `calendar_*`, `sync_metadata`, `sync_tombstones`, `action_logs`, `job_queue`, `usage_ledger`; **chỉ giữ lại `budget_month_counters` (`retained_cost_vnd`, `retained_calls`, `expires_at`)** để Cost Governor không bị reset chi tiêu khi user xóa và tạo lại Workspace trong cùng tháng.
- **Reset local:** Chạy `node ./scripts/reset-local-d1.mjs` để xóa `.wrangler\state\v3\d1` và áp dụng lại `0001 -> 0002 -> 0003` từ đầu mà không chạm `IndexedDB mylife_db`.

---

## 3. Sync Protocol & Security Enforcement

- **Sync Protocol:** Tuân thủ Push-First -> Guarded Pull -> VaultRepository CAS Commit -> Ack. Khi `activeGeneration` tăng, Cloud đánh dấu các đề xuất cũ là `stale_generation_review` và client không tự ghi đè generation mới. Khi mất kết nối lúc `ackOutcomes`, `lastAppliedCloudSeq` giữ an toàn và lần sync sau tự loại trùng nhờ `syncedQuestToLocalId` mà không tạo bản ghi trùng.
- **4 lớp thực thi quyền (Finance & Journal bị chặn ở mọi lớp):**
  1. `ProjectionBuilder` ném `ProjectionPolicyError` với `'finance'`/`'journal'` và không đọc `financeService`/`journalService`.
  2. API Gateway khóa `403` cho `/v1/finance*`, `/v1/journal*`, `/v1/permissions` với `finance`/`journal`, và quét `FORBIDDEN_REAL_DATA_KEYS`.
  3. Cloudflare D1 `CHECK (scope_key IN (...))` trong `data_permission_grants` loại trừ cứng `'finance'`/`'journal'`; mọi truy vấn lọc `WHERE user_id = ?`.
  4. `AI Context Builder` cô lập dữ liệu theo vai trò từng Agent (`study_agent` không đọc `tftFocusAreas`, `tft_agent` không đọc `studyNotes`).

---

## 4. Kết quả kiểm thử thực tế (sau lần sửa cuối cùng)

### A. AI Gateway (`D:\MyLife\ai-gateway`)
- `npx.cmd tsc --noEmit`: **PASS** (`0` lỗi).
- `npm.cmd test` (Wrangler `getPlatformProxy` + Miniflare D1 local): **PASS `5/5` files, `27/27` tests**:
  - `tests/cloud-workspace.test.ts` (**4/4 PASS**): Migration `0003` & DB `CHECK` constraints, dynamic KEK keyring (`V1/V3/V4`), multi-layer Finance/Journal denial, Study Notes metadata-only vs per-note opt-in & per-note revoke, agent-scoped AI Context Builder, cross-user sync isolation, và Delete Cloud Workspace giữ `budget_month_counters` + expiry purge.
  - `tests/audit-repro.test.ts` (**8/8 PASS**).
  - `tests/cost-and-agent.test.ts` (**5/5 PASS**).
  - `tests/auth-and-gateway.test.ts` (**5/5 PASS**).
  - `tests/encryption.test.ts` (**5/5 PASS**).
- `node ./scripts/reset-local-d1.mjs`: **PASS** (`0001` 20 cmds ✅, `0002` 6 cmds ✅, `0003` 29 cmds ✅).

### B. Workspace gốc (`D:\MyLife`)
- `npm.cmd run lint`: **PASS** (`0` lỗi, `0` cảnh báo).
- `npx.cmd tsc -b`: **PASS** (`0` lỗi).
- `npm.cmd test`: **PASS `9/9` files, `47/47` tests**:
  - Bao gồm [phase-ai2.1-client-sync.test.ts](file:///d:/MyLife/tests/phase-ai2.1-client-sync.test.ts) (**3/3 PASS**): Feature flag OFF mặc định, Finance/Journal denial, Study Notes metadata-only vs per-note opt-in, CAS conflict giữ bản Local mới hơn, Tombstone chống hồi sinh, duplicate Quest idempotency, generation switch, mạng chập chờn retry, khôi phục ack bị gián đoạn, 2 sync đồng thời trên cùng thiết bị (`deduplicatedConcurrentCaller: true`), Emergency Stop -> `local_only_fallback`.
  - Và toàn bộ 8 file regression Phase 4–7.1 (`44/44` PASS).
- `npm.cmd run build`: **PASS** (`✓ 73 modules transformed`, `✓ built in 329ms`).
- Kiểm tra cô lập bundle `dist\assets\*`: **PASS (`BUNDLE_ISOLATION_OK`)** — không chứa `ai-gateway`, `ProjectionBuilder`, `AiSyncCoordinator`, `CLOUD_DATA_KEK`, `GATEWAY_JWT_SECRET`, `GEMINI_API_KEY`, `testFixtures`.

---

## 5. Các test chưa chạy & Nguyên nhân

1. **Triển khai và test trên Cloudflare Worker / D1 remote thật:** **Chưa chạy** theo đúng giới hạn không tạo tài nguyên Cloud thật ở AI-2.1.
2. **Test UI AI Control Center trên trình duyệt thật (Chrome / iPhone Safari):** **Chưa chạy** vì chưa tới pha UI (AI-3) và feature flag `AI_CLOUD_WORKSPACE_ENABLED` đang đặt `false`, giữ nguyên 100% giao diện Home/Settings hiện tại.
3. **Gọi Gemini API thật:** **Chưa chạy** để bảo đảm `0 VND`, không tạo key/billing/prepay và chỉ dùng `MockAiProvider` (`synthetic_only`).

---

## 6. Xác nhận tuân thủ & Kết luận

- **Chi phí thực tế:** **0 VND**.
- **Dữ liệu thật:** **Không sử dụng** (100% synthetic fixtures & `InMemoryVaultRepository`).
- **Cloud Resource & Billing:** **Không tạo** tài nguyên Cloudflare thật, không bật Cloudflare Paid, không bật Google Cloud Billing hay Prepay, không nạp tiền.
- **Deployment:** **Không deploy** Netlify hay Cloudflare production.

### Đánh giá cuối cùng: **`READY FOR AI-3 DESIGN`**
*(Đã hoàn tất triển khai và kiểm thử toàn bộ Phase AI-2.1 local; hiện tại dừng và chờ đánh giá trước khi chuyển sang thiết kế Phase AI-3).*

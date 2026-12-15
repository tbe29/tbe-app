# MyLife — Post AI-4.7 Hardening & Readiness Audit Report

- **Workspace:** `D:\MyLife`
- **Status:** COMPLETED (Local-Only Verified; Live Browser UI Test BLOCKED)
- **Cloud / Gemini / Billing / Production:** KHÔNG gọi Gemini API, KHÔNG tạo Cloudflare resource, KHÔNG billing (`0 VND`), KHÔNG deploy production.

---

## A. Kiểm toán & Sửa Vấn đề Thời lượng Quest (`questPlanner.ts`)

### Phát hiện Kiểm toán Schema & XP Engine
Qua kiểm tra trực tiếp [questTypes.ts](file:///D:/MyLife/src/domain/quest/questTypes.ts), [questValidation.ts](file:///D:/MyLife/src/domain/quest/questValidation.ts), [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts), và [QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx):
1. Trong phiên bản `questPlanner.ts` trước đó, hàm `clampQuestDuration` đã ép một giới hạn giả **`calendarCap = 30` phút** (`calendarMinutesUsedCap: 30`) khi `calendarAvailabilityMinutes` bị bỏ trống/null. Đây là giả định không hợp lệ.
2. Tuy nhiên, ở tầng schema & XP hiện tại (`QUEST_DOMAIN_SCHEMA_VERSION = 1`, `XP_FORMULA_VERSION = 'v1'`):
   - `QuestProposal.estMinutes`, `Quest.estMinutes`, và `QuestReward.computedFrom.estMinutes` bắt buộc là số nguyên dương `10..240` (`validateSharedStoredQuestFields`, `buildValidatedQuestProposal`).
   - `calculateQuestXpV1()` dùng `estMinutes` cho `effortBonus = Math.floor(safeMinutes / 15) * 5`, còn `ach_study_scholar_10` cộng dồn `q.estMinutes`.
   - Việc chuyển `QuestProposal.estMinutes` thành `undefined` / `'unspecified'` sẽ bắt buộc sửa schema Quest/Proposal + công thức `xpEngine.ts` + form chỉnh sửa UI — thuộc diện dừng theo quy tắc Section A (*"Nếu schema hiện tại không cho phép biểu diễn thời lượng chưa xác định mà cần migration, dừng và báo cáo trước"*).

### Sửa đổi An toàn Đã Triển khai trong `questPlanner.ts`
- Thay `calendarCap = 30` và `calendarMinutesUsedCap` bằng cặp trường tách bạch rõ ràng:
  - `calendarAvailabilityStatus: 'verified' | 'unspecified'`
  - `verifiedCalendarFreeMinutes: number | null` (`null` khi không có dữ liệu Calendar — tuyệt đối không biến thiếu dữ liệu thành 30/60/90 phút giả).
  - `durationSemantics: 'verified_calendar_fit' | 'effort_scope_only_availability_unspecified'` trên từng `PlannedProposalCandidate`.
- Khi `calendarAvailabilityStatus === 'unspecified'`, `estMinutes` của đề xuất chỉ phản ánh quy mô effort của từng bước đề xuất (`suggestedEstMinutes`, bị chặn ở mức `recommendedMaxMinutes` nếu quá tải), **không** giới hạn giả ở `30p`, không sinh `suggestedTimeWindow`, và ghi rõ trong `reason`: `"Chưa rõ lịch rảnh (availability: unspecified)"`.
- Giữ nguyên hoàn toàn lịch sử `Quest`, `xpEngine.ts` (`XP_FORMULA_VERSION = 'v1'`) và IndexedDB schema.

---

## B. Kiểm toán Progress Intelligence (`progressIntelligence.ts`)

1. **Sửa tương quan & Khuyến nghị phi nhân quả:** Sửa nhánh `CORRELATION_SHORT_SESSIONS_HIGHER_RATE` từ wording mang sắc thái nguyên nhân kèm mốc `30 phút` sang `CONSIDER_MODULAR_STEPS` hoàn toàn mô tả và không suy luận quan hệ nhân quả (`causalInferenceAllowed: false`).
2. **Kiểm chứng XP Ledger thực tế:** Khi `xpEntries` được truyền vào (bao gồm từ Vault thật qua `progressIntelligenceService.ts` hoặc `xpEntries: []`), `verifiedXpInWindow` chỉ tính từ `XPEntry` khớp `questId`, không dùng `q.rewardXp` chưa xác thực, và tự hạ `progress_trend` xuống `'low_confidence'` khi phát hiện `unverifiedXpQuestCount > 0`.
3. **Bổ sung test đối kháng trong [phase-ai4.4c-progress-intelligence.test.ts](file:///D:/MyLife/tests/phase-ai4.4c-progress-intelligence.test.ts):**
   - Correlation từ 1–2 mẫu (`CORRELATION_INSUFFICIENT_COMPARISON_SAMPLES`),
   - Hai chuỗi thời gian không đồng nhất + thiếu timestamp cô lập theo từng category,
   - Một category (`study`) áp đảo hoàn toàn các category khác (cân bằng trung tính, không nâng `tft`/`life` hay phán xét mảng ít làm),
   - Dữ liệu Quest hoàn thành không có `xp_ledger` (`verifiedXpInWindow === 0`, `unverifiedXpQuestCount === 3`, `low_confidence`).

---

## C. Kiểm toán Quest Pipeline & Guard (`questIntelligencePipeline.ts` & `QuestApprovalSection.tsx`)

- **Preview Read-Only:** `previewQuestIntelligencePipeline()` chỉ đọc `quests`, `tasks`, `goals`, `study_notes`, `habits`, `rpg_profile`, `xp_ledger` (kiểm tra spy không gọi `createEncryptedRecord`/`updateEncryptedRecord`/`commitEncryptedMutationBatch` và không truy cập `finance`/`journal`).
- **Double-Click UI Guard (`QuestApprovalSection.tsx:307`):** Mọi nút thao tác gồm *Tạo 1 đề xuất từ dữ liệu Local* đều đi qua `runVaultAction` khóa đồng bộ bằng `actionInFlightRef.current = true` trước `await` + `disabled={busyRecordId !== null}` trong lúc xử lý.
- **Concurrent / Duplicate / Vault Lock / Generation / AbortSignal / Quota / Rejected-Deferred:** Tất cả đã được kiểm chứng qua [phase-ai4.6-integration.test.ts](file:///D:/MyLife/tests/phase-ai4.6-integration.test.ts) và [phase-ai4.7-quality-challenge.test.ts](file:///D:/MyLife/tests/phase-ai4.7-quality-challenge.test.ts) trên cả `InMemoryVaultRepository` và `EncryptedRepository(IDB)`.

---

## D. UI Readiness & Manual Checklist

### Trạng thái Kiểm tra Trình duyệt Thực tế: **BLOCKED**
- Kiểm tra môi trường tại thời điểm audit:
  - `%LOCALAPPDATA%\Google\Chrome\User Data\DevToolsActivePort`: **`False`** (Chrome remote debugging chưa mở).
  - `node_modules\playwright` và `node_modules\@playwright\test`: **`False`**.
- Do không có browser automation khả dụng, tuyệt đối không suy đoán hay giả mạo kết quả test UI trực tiếp.

### Checklist Kiểm tra Thủ công trên Chrome / iPhone Safari (Local)
1. Chạy local dev/preview (`npm.cmd run dev` hoặc `npm.cmd run preview`) trên máy local với dữ liệu test tổng hợp (không dùng Vault dữ liệu thật).
2. Mở ứng dụng ở viewport iPhone (`390×844`):
   - Xác nhận thanh điều hướng chính chỉ có 2 tab (`Trang chủ` và `Cài đặt`).
   - Vào **Cài đặt → Dữ liệu & Modules → Đề xuất & Thực thi Quest**.
3. Kiểm tra khung thu gọn **"Phân tích tiến độ & Gợi ý Quest (Local-only)"**:
   - Đảm bảo khi chỉ mở trang (empty state hoặc có dữ liệu), danh sách đề xuất và `Công việc` không tự sinh thêm bản ghi nào (Preview read-only).
   - Bấm nhanh liên tiếp (double-click) nút **"Tạo 1 đề xuất từ dữ liệu Local"**: xác nhận nút chuyển sang `"Đang lập đề xuất..."`, bị disable và chỉ sinh tối đa 1 đề xuất ở trạng thái `chờ duyệt`.
   - Kiểm tra lỗi không tràn ngang (`scrollWidth <= innerWidth`), tương phản Light/Dark theme và thử bấm tới khi chạm giới hạn `3 chờ duyệt` / `3 đề xuất/ngày`.

---

## E. Tóm tắt AI-5 Readiness Audit
Chi tiết đầy đủ đã được lập tại [AI-5-PERSONAL-RPG-ARCHITECTURE-DESIGN.md](file:///D:/MyLife/docs/AI-5-PERSONAL-RPG-ARCHITECTURE-DESIGN.md), xác định rõ:
- `XP Ledger` + `ledgerDigest` + CAS retry ở `completeQuestRecord` đã sẵn sàng,
- Cần sửa quy tắc cửa sổ trượt lịch sử cho `ach_week_rhythm_5` trước khi triển khai AI-5 để tránh mất thành tích khi rebuild sau nhiều tháng,
- Đề xuất vòng đời một chiều `available -> redeemed` chống duplicate reward trên cùng `rpg_profile_v1` envelope CAS.

---

## F. Kết quả Kiểm chứng Cuối (`Final Verification`)

- `npm.cmd run lint` (`eslint .`): **PASS** (`0` lỗi, `0` cảnh báo).
- `npm.cmd run build` (`tsc -b && vite build`): **PASS** (`90 modules transformed`, `dist/assets/index-CL1_WdoQ.js` `640.63 kB`, `dist/sw.js` `3.33 kB`).
- Bundle isolation (`dist/assets/*.js`): **`BUNDLE_LEAKS=0`**.
- `npm.cmd test` (`vitest run`): **PASS (`19/19` file test, `108/108` tests đạt)**, bao gồm toàn bộ AI-4.1 → AI-4.7, CAS, Generation Guard, Backup/Restore, PWA, `InMemoryVaultRepository` & `EncryptedRepository(IDB)`.
- `ai-gateway` `npm.cmd run typecheck`: **PASS (`exit code 0`)**.
- **Chi phí:** `0 VND` · **Production / Cloud / Gemini:** Chưa kích hoạt và không thay đổi.

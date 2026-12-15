# MyLife — AI-4.8 Deep Hardening & Readiness Audit Report

- **Phase:** AI-4.8 (`AI-4.8A` → `AI-4.8F`) + `AI-5` Architecture Blueprint
- **Classification:** **PASS WITH CONDITIONS** *(Browser live UI automation BLOCKED; 100% domain/Vault/concurrency/economy/backup/gateway suites PASS)*
- **Environment & Cost:** `D:\MyLife` · Local-only · `0 VND` · Zero production deploy · Zero Cloud/Gemini activation.

---

## 1. AI-4.8A — Quest Planner Correctness Hardening (`questPlanner.ts`)
- **Calendar 3-State Classification:** `classifyCalendarAvailability()` phân tách dứt khoát **`available`**, **`unavailable`**, và **`unknown`** cùng mã `calendarDataReason` (`valid | missing | permission_denied | stale | empty_or_unverified | insufficient_window | conflicting_or_invalid`).
  - Không có Calendar / thiếu quyền (`permissionGranted: false`) / rỗng không xác thực / dữ liệu cũ (`> 6 giờ`) → luôn là `'unknown'`, `verifiedCalendarFreeMinutes: null` (tuyệt đối không tạo mốc 30/60/90 phút rảnh giả).
  - Xung đột giữa hai nguồn ngữ cảnh (`scalar` vs `calendarContext`) → xử lý fail-closed.
  - `unavailable` (`< 10 phút` rảnh thực) → trả `skipped_insufficient_calendar_window`.
- **Ràng buộc Schema `estMinutes`:** `QuestProposal.estMinutes` & `xpEngine.calculateQuestXpV1()` giữ nguyên `10..240` int mà không đổi schema/XP formula v1; tách rõ `durationSemantics: 'effort_scope_only_availability_unspecified' | 'verified_calendar_fit'`.
- **Grounded Topics:** Study không bịa khi thiếu ghi chú/mục tiêu/lịch sử; TFT chỉ luyện hành vi kiểm soát được (tuyệt đối không LP/rank/thắng-thua); Life không tạo filler khi thiếu ngữ cảnh.

## 2. AI-4.8B — Progress Intelligence Scientific Validation
- **Out-of-Order & Uneven Determinism Bug Fixed:** Phát hiện mảng `sourceQuestIds` và `goals`/`habits`/`deferredTopics` thay đổi thứ tự khi đầu vào xáo trộn; đã chuẩn hóa sắp xếp tất định tại nguồn (`sanitizeQuests`, `sanitizeProposals`, `sanitizeXpEntries`, `sanitizeGoals`, `sanitizeHabits`, `sanitizeTextListFromQuestRecords`). Đầu vào đảo lộn giờ tạo output giống hệt 100%.
- **Epistemic Guard:** `causalInferenceAllowed: false`, không dùng `q.rewardXp` khi `xp_ledger` thiếu bằng chứng (`unverifiedXpQuestCount > 0` → hạ `progress_trend` xuống `low_confidence`), tiến độ Study không làm tăng confidence/độ khó của TFT hay Life.

## 3. AI-4.8C — Quest Pipeline Concurrency & Transaction Assurance
- **BUG #1 Fixed (`completeQuestRecord` TOCTOU trên `rpg_profile_v1`):** Trước sửa đổi, `completeQuestRecord()` đọc lại `repository.getEnvelopeById(RPG_PROFILE_RECORD_ID)` ở thời điểm sau WebCrypto thay vì khóa theo snapshot cùng phiên đọc với `ledgerSnap`. Nếu hai Quest chạy song song hoặc `rebuildRpgProfileFromLedger` chen giữa, bản ghi chậm hơn có thể ghi đè snapshot `RPGProfile` cũ. Đã sửa đọc `profileEnvAtRead` đồng thời cùng `ledgerSnap` trong một `Promise.all`, ép `commitEncryptedMutationBatch` kiểm tra CAS theo snapshot nhất quán và retry cleanly khi đụng `rpg_profile_v1`.
- **BUG #2 Fixed (`startQuestRecord` Lost-Response Retry):** Bổ sung idempotency cho retry sau khi commit `accepted -> in_progress` nhưng rớt response (`currentQuest.status === 'in_progress' && currentQuest.acceptedAt === params.expectedUpdatedAt`), trả về `{ alreadyStarted: true }` an toàn trong khi vẫn fail-closed với mọi xung đột khác.
- **Kiểm chứng Concurrent Daily Cap (`350 XP`):** 3 Epic Quests (`570 XP` raw) chạy `Promise.all` cùng ngày cho kết quả chính xác `350 XP` (`190 + 160 + 0`), `overall.totalXp === sum(skill.totalXp)`, không mất cập nhật.

## 4. AI-4.8D — RPG Progression & Reward Economy Audit
- **12 Invariant Checked:** `overallTotalXp === sum(skillTotals)` (`study + tft + life`), không double XP, `acceptQuestProposal` = `0 XP`, không mở khóa thành tích giả, bảo toàn `rewardUnlocks.status === 'redeemed'` qua rebuild & restore, fail-closed khi `xp_ledger` sai lệch.
- **Economy Notes:** Nhịp Lv.1→2 `100 XP` / Skill `60 XP` và trần `350 XP/ngày` phù hợp cho 3 nhóm hoạt động nhẹ/vừa/cao; `XP_FORMULA_VERSION = 'v1'` được giữ nguyên để không ảnh hưởng dữ liệu lịch sử & Backup.

## 5. AI-4.8E — UI & UX Audit (`QuestApprovalSection.tsx`)
- Đã loại bỏ nhãn kỹ thuật nội bộ `[AI-4.5 · ...]` khỏi `reason` trong `questPlanner.ts` và đơn giản hóa tiêu đề khung thu gọn trong [QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx).
- **Trạng thái kiểm tra Browser UI thực tế:** **`BLOCKED`** (Chrome `DevToolsActivePort` không mở, Playwright chưa cài trong workspace). Xem manual test checklist ở [POST-AI-4.7-HARDENING-REPORT.md](file:///D:/MyLife/docs/POST-AI-4.7-HARDENING-REPORT.md) và `OVERNIGHT-ENGINEERING-FINAL-REPORT.md`.

## 6. AI-4.8F — Backup, Legacy & Data Compatibility Audit
- Xác nhận tương thích 100% với Legacy `Finance`, `Journal`, `TaskItem`, `GoalItem`, `HabitItem`, `StudyNote`, `Quest` thiếu optional fields, và Backup/Restore lặp lại nhiều lần (không nhân đôi XP/Quest/Task, giữ nguyên `redeemed` reward).

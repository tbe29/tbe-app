# MyLife — Phase AI-4.7 Quality & Reliability Adversarial Report

- **Phase:** AI-4.7 — Adversarial Quality & Reliability Challenge
- **Test File:** [tests/phase-ai4.7-quality-challenge.test.ts](file:///D:/MyLife/tests/phase-ai4.7-quality-challenge.test.ts)
- **Status:** COMPLETED (4/4 test groups, 22/22 adversarial scenarios verified on InMemoryVaultRepository & EncryptedRepository IDB)

---

## 1. Bảng Kiểm chứng 22 Kịch bản Bất lợi (Adversarial & Edge Coverage)

| # | Kịch bản kiểm tra | Kết quả | Hành vi xác minh |
|---|---|---|---|
| 1 | Cold start (`[]`) | **PASS** | Trả `insufficient_data` & `no_grounded_evidence`, zero fluff |
| 2 | Không có Quest | **PASS** | Planner chỉ chạy khi có ngữ cảnh StudyNote/Goal/Habit hợp lệ, bỏ qua nếu trống |
| 3 | 1–2 mẫu (`< 3`) | **PASS** | Adaptive & Trend & Stagnation giữ `insufficient_data`, không báo động giả |
| 4 | Nhiều Quest trùng nhau | **PASS** | `deduplicatedEventCount` loại trùng, không nhân đôi XP hay sample count |
| 5 | Timestamp không hợp lệ | **PASS** | Đưa vào `missingTimestampCount`, loại khỏi cửa sổ thời gian và cách ly theo category |
| 6 | Lịch sử không đồng nhất | **PASS** | Chạy an toàn khi thiếu `actualMinutes`/`effortFeedback` mà không tự bịa số liệu |
| 7 | User nghỉ dài ngày (`>= 7 ngày`) | **PASS** | Kích hoạt `returningFromBreak`, bảo toàn độ khó và không phạt stagnation |
| 8 | 1 category nhiều dữ liệu, category khác trống | **PASS** | Category trống giữ `insufficient_data`, không bị rò rỉ dữ liệu |
| 9 | Quest bị `rejected` / `deferred` | **PASS** | `priority_changed`/`no_longer_relevant`/`not_enough_time` không phạt năng lực; cooldown `no_longer_relevant` |
| 10 | Quest bị `cancelled` | **PASS** | Phân biệt quá sức sau khi bắt đầu (`startedAt`) với lý do thời gian/ưu tiên |
| 11 | Concurrent `Promise.all` pipeline | **PASS** | Tạo đúng 1 Proposal `pending_approval`, không trùng lặp |
| 12 | Duplicate sequential pipeline runs | **PASS** | Bị chặn qua `activeTitleHashes` và `idempotencyKey` của `stageQuestProposal` |
| 13 | Vault Lock / `AbortSignal` giữa quá trình | **PASS** | Reject bằng `MutationConflictError`, zero staging writes |
| 14 | Vault generation thay đổi (đổi mật khẩu) | **PASS** | `expectedGeneration` cũ fail-closed (`GENERATION_MISMATCH`), không ghi đè thế hệ mới |
| 15 | Stale `RPGProfile` | **PASS** | Không tự ghi đè profile, không nâng độ khó dựa trên level cũ |
| 16 | Invalid `XPEntry` ledger record | **PASS** | Bị lọc vào `ignoredMalformedCount`, không làm sập pipeline |
| 17 | Adaptive difficulty thiếu evidence | **PASS** | Giữ nguyên độ khó hiện tại (`insufficient_data`) |
| 18 | Đạt giới hạn 3 proposal/ngày | **PASS** | Dừng ở `skipped_daily_quota_reached` / không stage thêm |
| 19 | Đạt giới hạn 3 pending proposal | **PASS** | Dừng ở `skipped_backlog_full` / không stage thêm |
| 20 | Dữ liệu chứa prompt injection & từ khóa `finance`/`journal` | **PASS** | Bị loại vào `ignoredUnsafeInputsCount`, không lọt vào title/description/criteria |
| 21 | Recommendation hết hạn (`expiresAt <= nowIso`) | **PASS** | `questPlanner` loại bỏ toàn bộ vào `skippedExpiredRecommendationsCount` |
| 22 | Planner nhận candidate không qua được validation | **PASS** | `buildValidatedQuestProposal` chặn an toàn vào `skippedInvalidCandidatesCount` (ví dụ TFT nhắc LP/rank) |

---

## 2. Lỗi đã phát hiện & Xử lý trong Quá trình QA
1. **Nhất quán tính `verifiedXpInWindow` vs `priorXp`/`recentXp` (`progressIntelligence.ts`):** Đã chuẩn hóa để khi `xpInWindow` tồn tại trong category, toàn bộ điểm XP xu hướng và `verifiedXpInWindow` chỉ dùng `xp_ledger` xác thực, không trộn `rewardXp` chưa kiểm chứng của các bản ghi thiếu ledger.
2. **Bảo vệ vòng đời Proposal `no_longer_relevant` (`recommendationEngine.ts`):** Bổ sung lọc loại bỏ các đề xuất đã gắn `no_longer_relevant` khỏi danh sách `deferredTopics` để Planner không nhắc lại chủ đề người dùng đã loại bỏ.
3. **Isolation `missingTimestampByCategory` (`progressIntelligence.ts`):** Tách `missingTimestampCount` theo từng category để bản ghi lỗi timestamp ở `tft` không làm giảm độ tin cậy của `study`.
4. **Sửa ESLint `no-useless-assignment` (`adaptiveDifficulty.ts`, `progressIntelligence.ts`, `phase-ai4.7-quality-challenge.test.ts`):** Xử lý sạch 100% cảnh báo gán giá trị thừa và import không dùng.

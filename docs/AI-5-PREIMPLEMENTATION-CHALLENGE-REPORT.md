# MYLIFE — AI-5 PRE-IMPLEMENTATION ENGINEERING CHALLENGE REPORT

- **Workspace:** `D:\MyLife`
- **Date:** `2026-12-12T23:58:00+07:00`
- **Execution Classification:** **PASS (Pre-Implementation Analysis & Simulation)** · Browser UI Prototype Interactive Test: **BLOCKED** *(dựng UX Wireframe & Interaction Spec thay thế, chưa đưa vào production UI)*
- **Decision Recommendation:** **SẴN SÀNG BẮT ĐẦU AI-5.1 → AI-5.4** *(sau khi thực hiện bản vá bắt buộc `ach_week_rhythm_5` historical window trong AI-5.1).*

---

## 1. AI-4.8 Execution Gate Result
- AI-4.8 kết thúc ở trạng thái **`PASS WITH CONDITIONS`**: không tồn tại lỗi toàn vẹn dữ liệu, duplicate XP, TOCTOU stale profile overwrite hay rò rỉ Backup/Restore (`20/20` file test = `112/112` tests PASS; Gateway `7/7` = `34/34` tests PASS). Phần duy nhất còn ở `BLOCKED` là kiểm tra browser click-test trực tiếp vì thiếu Chrome DevTools remote socket / Playwright. Do đó nhiệm vụ AI-5 Pre-Implementation được phép tiến hành toàn diện ở phạm vi phân tích & mô phỏng tổng hợp.

## 2. Source Files Reviewed
- [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts), [questTypes.ts](file:///D:/MyLife/src/domain/quest/questTypes.ts), [questValidation.ts](file:///D:/MyLife/src/domain/quest/questValidation.ts), [questLifecycle.ts](file:///D:/MyLife/src/domain/quest/questLifecycle.ts), [questExecutionService.ts](file:///D:/MyLife/src/features/quest/questExecutionService.ts), [QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx).
- Cấu hình build/lint: [tsconfig.json](file:///D:/MyLife/tsconfig.json), [tsconfig.app.json](file:///D:/MyLife/tsconfig.app.json), [eslint.config.js](file:///D:/MyLife/eslint.config.js).
- Tài liệu nền: `OVERNIGHT-ENGINEERING-FINAL-REPORT.md`, `AI-4.8-DEEP-HARDENING-REPORT.md`, và bộ 7 tài liệu `AI-5` trước đó.

## 3. Architecture Risks Discovered (AI-5A Domain Red-Team)
Chi tiết đầy đủ 12 mối đe dọa tại [RPG-THREAT-MODEL.md](file:///D:/MyLife/docs/ai5-simulation/RPG-THREAT-MODEL.md):
- **Rủi ro #1 đã xác minh thực nghiệm:** `ach_week_rhythm_5` hiện kiểm tra 7 ngày quanh 1 `referenceDateKey` đơn lẻ thay vì toàn lịch sử `xp_ledger`, có thể làm rớt thành tích khi người dùng nghỉ rồi rebuild sau nhiều tháng → bắt buộc sửa ở `AI-5.1`.
- **Rủi ro #2 đã kiểm soát:** Chưa có `redeemRewardUnlockRecord()` thực thi ở runtime nên AI-5.2 cần ép state machine một chiều `available -> redeemed` qua shared CAS `rpg_profile_v1` + `actionInFlightRef`.
- **Rủi ro #3 đã loại trừ:** Không có hiện tượng sai lệch `overallXp !== sum(skillXp)`, không trừ XP khi nghỉ và không cần thêm diminishing returns.

## 4. XP Simulator Methodology (AI-5B)
- Triển khai simulator độc lập tại [simulators/ai5/xpEconomySimulator.ts](file:///D:/MyLife/simulators/ai5/xpEconomySimulator.ts) sử dụng **Mulberry32 seeded PRNG** (`seed = 20261212`), tái sử dụng thuần `calculateQuestXpV1`, `DAILY_XP_CAP_V1 = 350`, `MAX_SAME_TITLE_REWARDED_PER_DAY = 3`.
- Cách ly tuyệt đối khỏi `src/`, Vault, IndexedDB, mạng và Gemini API.

## 5. Synthetic Archetypes & 6. Simulation Horizons
Chạy 20 tổ hợp độc lập qua `30`, `90`, `180`, `365` ngày cho 5 archetype (`casual_learner`, `consistent_learner`, `intensive_learner`, `specialist`, `balanced_player`) cùng kịch bản stress diminishing returns (`250 XP/ngày`). Chi tiết tham số tại [SIMULATION-SCENARIOS.md](file:///D:/MyLife/docs/ai5-simulation/SIMULATION-SCENARIOS.md).

## 7. Simulation Results Summary
Số liệu thực chạy đầy đủ tại [SIMULATION-RESULTS.md](file:///D:/MyLife/docs/ai5-simulation/SIMULATION-RESULTS.md):
- **`casual_learner` (365d, 1.32 quest/tuần, 21 quãng nghỉ >=7d):** `3,210 XP` · **Lv.7** (Lv.2 ở ngày 6; `0` XP mất khi nghỉ; `10` reward tickets).
- **`consistent_learner` (365d, 7.04 quest/tuần):** `24,570 XP` · **Lv.14** (`0` ngày đụng cap `350 XP`, `0` anti-farm zeroing, mở đủ `6/6` achievements).
- **`intensive_learner` (365d, 17.95 quest/tuần):** `79,135 XP` · **Lv.21** (đụng cap `350 XP` `102` ngày, cắt `9,900 XP`; diminishing returns 250 XP chỉ giảm nhẹ còn `78,255 XP` và giữ nguyên `Lv.21`).
- **`specialist` (365d, 90% Study):** `39,905 XP` · **Lv.17**, **Study Lv.19**, TFT & Life **Lv.7** (chứng minh chuyên sâu 1 mảng vẫn tiến rõ mà mảng phụ không bị vô nghĩa).
- **`balanced_player` (365d, 34/33/33):** `35,330 XP` · **Lv.16** (`Study 13 / TFT 13 / Life 13`, mở đủ `6/6` achievements).

## 8. Progression Curve Comparison (AI-5C)
Chi tiết tại [PROGRESSION-CURVE-COMPARISON.md](file:///D:/MyLife/docs/ai5-simulation/PROGRESSION-CURVE-COMPARISON.md):
- Khuyến nghị **giữ nguyên `Existing Quadratic Curve`** (`100 + 50*(L-1) + 25*(L-1)^2`): cân đối từ đầu game đến dài hạn (`Lv.7–21` sau 1 năm) mà không cần migration XP hay gây lạm phát ticket như `Gentle` (`Lv.26`) hay kẹt trung hạn như `Steeper` (`Lv.6` ở casual).

## 9. Skill Tree Comparison (AI-5D)
Chi tiết tại [SKILL-TREE-OPTIONS.md](file:///D:/MyLife/docs/ai5-simulation/SKILL-TREE-OPTIONS.md):
- Khuyến nghị **`Option B — Core + Branching DAG`** (`6 node/nhánh`, không dead-end, không ép phát triển chéo, `specialist` mở đủ `6/6` node Study và `casual_learner` đạt `13` node sau 365 ngày).

## 10. Achievement / Reward Design (AI-5E) & 11. AI Coach Boundaries (AI-5F)
- Tách 4 trạng thái (`unlocked` → `available` → `claimed` → `redeemed`) tại [ACHIEVEMENT-REWARD-DESIGN.md](file:///D:/MyLife/docs/ai5-simulation/ACHIEVEMENT-REWARD-DESIGN.md), thêm nhóm *Recovery* cho quay lại sau nghỉ dài.
- Khóa cứng quyền của AI Coach tại [AI-COACH-BOUNDARIES.md](file:///D:/MyLife/docs/ai5-simulation/AI-COACH-BOUNDARIES.md): chỉ gợi ý ở `pending_approval`, cấm tuyệt đối tạo/sửa XP, Level, Achievement hay Reward.

## 12. Prototype Status (AI-5G)
- Live interactive browser click-test **BLOCKED** (thiếu Chrome remote socket / Playwright); đã hoàn tất bản thiết kế wireframe & interaction spec chi tiết tại [RPG-UX-PROTOTYPE-WIREFRAME.md](file:///D:/MyLife/docs/ai5-simulation/RPG-UX-PROTOTYPE-WIREFRAME.md) đảm bảo thẩm mỹ Deep Navy/Purple + Gold/Cyan và không đưa UI thử nghiệm vào production navigation.

## 13. Automated Test Results (Thực chạy sau cùng)
- `npm.cmd run lint` (`eslint .`): **PASS** (`0` lỗi).
- `npm.cmd run build` (`tsc -b && vite build`): **PASS** (`90 modules`, `dist/assets/index-CUBYA2rp.js` `643.36 kB` — kích thước bundle không thay đổi).
- Bundle Isolation: **`BUNDLE_ISOLATION=CLEAN`** (`xpEconomySimulator`, `runFullMatrixSimulation`, `InMemoryVaultRepository`, `MockAiProvider`, `syntheticOnly`, `fakeIndexedDB`, `GEMINI_API_KEY`, `JWT_SECRET`, `AIza` = `0`).
- Root `npm.cmd test` (`vitest run`): **PASS (`21/21` test files, `115/115` tests)**, gồm `3/3` tests trong [tests/phase-ai5-preimpl-simulator.test.ts](file:///D:/MyLife/tests/phase-ai5-preimpl-simulator.test.ts).
- `ai-gateway` `tsc --noEmit` & `vitest run`: **PASS (`7/7` test files, `34/34` tests)**.

## 14. Files Created & Modified
- **Created:**
  - [simulators/ai5/xpEconomySimulator.ts](file:///D:/MyLife/simulators/ai5/xpEconomySimulator.ts)
  - [tests/phase-ai5-preimpl-simulator.test.ts](file:///D:/MyLife/tests/phase-ai5-preimpl-simulator.test.ts)
  - Bộ `docs/ai5-simulation/`: `SIMULATOR-DESIGN.md`, `SIMULATION-SCENARIOS.md`, `SIMULATION-RESULTS.md`, `PROGRESSION-CURVE-COMPARISON.md`, `SKILL-TREE-OPTIONS.md`, `ACHIEVEMENT-REWARD-DESIGN.md`, `AI-COACH-BOUNDARIES.md`, `RPG-THREAT-MODEL.md`, `AI-5-IMPLEMENTATION-ROADMAP.md`, `RPG-UX-PROTOTYPE-WIREFRAME.md`.
  - [docs/AI-5-PREIMPLEMENTATION-CHALLENGE-REPORT.md](file:///D:/MyLife/docs/AI-5-PREIMPLEMENTATION-CHALLENGE-REPORT.md).
- **Modified:** Không sửa bất kỳ file `src/` production nào.

## 15. Remaining Blockers & 16. Recommended AI-5 Sequence
- **Blocker duy nhất:** Browser automation (Chrome DevTools / Playwright) chưa khả dụng để kiểm thử tương tác giao diện trực tiếp.
- **Thứ tự triển khai AI-5 khuyến nghị** ([AI-5-IMPLEMENTATION-ROADMAP.md](file:///D:/MyLife/docs/ai5-simulation/AI-5-IMPLEMENTATION-ROADMAP.md)): `AI-5.1` (vá `ach_week_rhythm_5` + domain redeem) → `AI-5.2` (Vault CAS `redeemRewardUnlockRecord`) → `AI-5.4` (Skill Tree `Option B DAG` thuần suy dẫn) → `AI-5.3` (Personal RPG Settings UI) → `AI-5.5` (Calendar & Gemini Coach opt-in).

## 17 & 18. Strict Compliance Confirmation
- **Xác nhận không sửa dữ liệu người dùng thật:** KHÔNG đụng Vault thật, IndexedDB, Finance, Journal, Backup hay XP history thật.
- **Xác nhận không Cloud / Gemini / Billing / Production Deploy:** KHÔNG kích hoạt Gemini, KHÔNG tạo Cloudflare resource, KHÔNG deploy, chi phí **`0 VND`**.

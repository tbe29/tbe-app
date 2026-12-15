# AI-5 Simulator Design (`docs/ai5-simulation/SIMULATOR-DESIGN.md`)

- **Executable File:** [simulators/ai5/xpEconomySimulator.ts](file:///D:/MyLife/simulators/ai5/xpEconomySimulator.ts)
- **Automated Test:** [tests/phase-ai5-preimpl-simulator.test.ts](file:///D:/MyLife/tests/phase-ai5-preimpl-simulator.test.ts)
- **Isolation:** Nằm ngoài `src/` (`tsconfig.app.json` không include), không chạm IndexedDB, Vault, mạng hay Gemini API; tái sử dụng thuần hàm tính XP v1 (`calculateQuestXpV1`, `DAILY_XP_CAP_V1`, `MAX_SAME_TITLE_REWARDED_PER_DAY`) từ [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts).

## 1. Thiết kế Bộ sinh Tất định (Deterministic PRNG)
- Sử dụng **Mulberry32 (`createMulberry32(seed)`)** với seed mặc định `20261212` để tái lập chuỗi ngày, xác suất kích hoạt ngày hoạt động, chọn category, difficulty, completion rate, defer rate và lặp tiêu đề giống hệt 100% giữa mọi lần chạy.
- Mọi tính toán `totalXp`, `overallLevel`, `skillLevels`, `dailyCapHitDays`, `dailyCapClippedXp`, `antiFarmZeroedCount`, `breakPeriodsDetected` và `SkillTreeOptionId` đều thuần khiết trong RAM.

## 2. Giới hạn Trung thực của Simulator
- Các archetype là **mô hình synthetic có kiểm soát** để thử nghiệm stress của kinh tế XP, tuyệt đối không coi là lịch sinh hoạt thật của người dùng.
- Simulator không truy cập lịch Calendar, Finance hay Journal.

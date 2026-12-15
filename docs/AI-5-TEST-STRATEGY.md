# MyLife — AI-5 Test Strategy Specification

- **Document ID:** `AI-5-TEST-STRATEGY`
- **Status:** DESIGN-ONLY

---

## 1. Bốn Tầng Kiểm thử Bắt buộc cho AI-5

| Tầng | Phạm vi kiểm chứng | Tiêu chuẩn |
|---|---|---|
| **1. Domain & Property Tests** | `xpEngine`, `ach_week_rhythm_5` historical window, `redeemRewardUnlock` one-way transitions, `Skill Tree` derivation | 100% deterministic, không dùng timer ngẫu nhiên, chứng minh `overallXp === sum(skillXp)` và không thể hoàn tác trạng thái `'redeemed'`. |
| **2. Concurrency & Vault CAS** | `completeQuestRecord` + `redeemRewardUnlockRecord` + `rebuildRpgProfileFromLedger` chạy song song (`Promise.all`) | Không dùng `sleep` tùy tiện để mô phỏng; dùng rào kiểm soát/barrier và kiểm tra trên cả `InMemoryVaultRepository` & `EncryptedRepository(fake-indexeddb)`. |
| **3. Backup / Legacy / Recovery** | Khôi phục backup AI-4 cũ chưa có trường mới, restore lặp lại, restore trước corrupt `xp_ledger` / `ORPHAN_COMPLETED_QUEST` | Giữ nguyên trạng thái `redeemed`, không nhân đôi `xp_ledger`, fail closed nếu Ledger sai. |
| **4. Privacy, Bundle Isolation & Browser UI** | Tách biệt `finance`/`journal`, quét bundle không lọt test fixture/secret, kiểm tra iPhone viewport (`390×844`) trên browser thật khi có Chrome DevTools/Playwright | Không tự tuyên bố UI pass nếu môi trường browser chưa chạy được. |

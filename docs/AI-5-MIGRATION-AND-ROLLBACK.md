# MyLife — AI-5 Migration, Backup Compatibility & Rollback Strategy

- **Document ID:** `AI-5-MIGRATION-AND-ROLLBACK`
- **Status:** DESIGN-ONLY

---

## 1. Chiến lược Không Phá Vỡ Schema (`MYLIFE_DB_VERSION = 1` Preserved)
- Toàn bộ AI-5 tận dụng các `ModuleKey` hiện hữu (`quests`, `rpg_profile`, `xp_ledger`, `goals`, `study_notes`, `habits`, `tasks`) trong IndexedDB store `records` và metadata trong store `meta`.
- Mọi trường mở rộng (ví dụ `redeemedAt`, `selfConfirmedNote`, hoặc cấu trúc Skill Node ánh xạ trên `PersistedRPGProfile`) phải tuân thủ cơ chế **schemaVersion backward-compatible optional fields** trong `questTypes.ts` / `questValidation.ts` — dữ liệu AI-4 cũ thiếu trường mới vẫn đọc và validate thành công 100%.

## 2. Backup Format & VaultRepository Integration
- Không thay đổi cấu trúc JSON Encrypted Backup (`version`, AES-GCM envelopes, PBKDF2 salt/canary).
- Các module `quests`, `rpg_profile`, `xp_ledger` tiếp tục đi qua `EncryptedRepository` với:
  - Mã hóa AES-GCM bên ngoài IndexedDB transaction,
  - `commitEncryptedMutationBatch` kiểm tra nguyên tử `activeGeneration` + `expectedEnvelopeUpdatedAt` cho từng record (`rpg_profile_v1` + target records).
- Sau `executePreparedRestore`: `inspectRpgConsistency()` chạy chỉ đọc để kiểm tra toàn vẹn `xp_ledger` vs `rpg_profile_v1` mà không tự động tạo XP hoặc nhân bản Quest/Task.

## 3. Chiến lược Migration (Khi Bật AI-5 UI & Reward Redeem)
1. **Bước 1 (Audit Startup):** Dùng `inspectRpgConsistency()` đánh giá Profile cũ. Nếu `PROFILE_STALE_OR_MISMATCHED` do nâng cấp quy tắc `ach_week_rhythm_5`, yêu cầu hoặc chạy `rebuildRpgProfileFromLedger` bảo toàn toàn bộ `rewardUnlocks[].status === 'redeemed'`, `title`, và `unlockedAt`.
2. **Bước 2 (Fail-Closed Safety):** Nếu gặp `ORPHAN_COMPLETED_QUEST` hoặc `INVALID_LEDGER_DATA`, chặn tự ghi đè và giữ nguyên toàn bộ bản ghi gốc.
3. **Bước 3 (Skill Tree Derived Cache):** Nếu có Skill Tree ở AI-5+, dựng deterministically từ `completedQuests` + `xp_ledger` thay vì lưu bản sao dễ lệch chuẩn.

## 4. Chiến lược Rollback An Toàn
- Vì `xp_ledger` là nhật ký append-only bất biến và `Quest` giữ nguyên schema v1, mọi tính năng AI-5 UI / Reward Redeem có thể tắt hoặc hoàn tác bản build về AI-4.8 mà **người dùng không mất một điểm XP, một Quest, hay một bản ghi Legacy nào**.
- Trường hợp `redeemed` đã lưu trong `rpg_profile_v1` vẫn hợp lệ theo validator AI-4.4A (`RewardUnlock` đã có sẵn từ AI-4.1/4.4A!).

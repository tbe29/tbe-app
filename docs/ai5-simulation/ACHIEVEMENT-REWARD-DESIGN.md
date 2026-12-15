# AI-5 Achievement & Reward Economy (`docs/ai5-simulation/ACHIEVEMENT-REWARD-DESIGN.md`)

## 1. Phân loại 6 Nhóm Achievement
1. **Milestone:** Cột mốc hoàn thành (`ach_first_quest`, tổng giờ Study, Epic).
2. **Consistency:** Nhịp độ đều tự nhiên (`ach_week_rhythm_5` dùng cửa sổ trượt 7 ngày lịch sử, không phải streak liên tục phạt nghỉ ngơi).
3. **Mastery:** Chinh phục độ khó Hard/Epic với đầy đủ tiêu chí kiểm chứng.
4. **Exploration:** Thử nghiệm có chủ đích các drill kiểm soát được (ví dụ `ach_tft_analyst_5`).
5. **Recovery (AI-5 mới đề xuất):** Quay lại sau quãng nghỉ `>= 7 ngày` và hoàn thành lại 1 phiên nhẹ (tôn vinh sự kiên trì bền bỉ không phán xét).
6. **Balanced Growth:** Đạt tối thiểu Lv.2 ở hơn 1 lĩnh vực nếu người dùng tự chọn phát triển đa mảng (không bắt buộc).

## 2. Phân tách 4 Trạng thái của Thành tích & Phần thưởng
- **`Achievement unlocked`**: Chỉ ghi nhận khi `evaluateEligibleAchievements()` chứng minh đủ bằng chứng trên `xp_ledger` + `completedQuests`. Không tự kích hoạt phần thưởng vật chất/tài chính.
- **`Reward available`**: Ticket `rwd_lvl_<N>` hoặc `rwd_ach_<id>` tự động sinh 1 lần khi mở mốc Level hoặc Achievement.
- **`Reward claimed`** *(tùy chọn giai đoạn gắn tên tự chọn)*: Người dùng gán nhãn phần thưởng cá nhân muốn tự thưởng (ví dụ *"Mua 1 ly matcha"* / *"Chơi 1 ván thư giãn"* — thuần ghi chú cá nhân, không ghi giao dịch Finance).
- **`Reward redeemed`**: Người dùng chủ động bấm xác nhận đã tự thưởng (`status = 'redeemed'`, `redeemedAt`, `selfConfirmedNote?`).

## 3. Cơ chế Chống Lạm dụng & Bảo toàn Dữ liệu
1. **Chống Duplicate Unlock:** Tập khóa duy nhất `achievementId` + idempotent `evaluateEligibleAchievements()`.
2. **Chống Duplicate Redemption:** Khóa duy nhất `${triggerType}:${triggerRef}` (`ticketId`); UI + CAS kiểm tra trạng thái hiện tại `=== 'available'` trước khi cho redeem.
3. **Chống Forged Completion:** Mọi thành tích bắt buộc `quest.status === 'completed'` KÈM `xp_ledger` entry hợp lệ (`entryType === 'quest_completion'`, `criteriaHash` khớp).
4. **Chống Reward State Rollback:** Ngăn chuyển ngược `'redeemed' -> 'available'` ở cả domain (`redeemRewardUnlock`) và `buildPersistedRpgProfile` (luôn kế thừa `status: 'redeemed'`, `redeemedAt`, `title` khi rebuild).
5. **Chống Eligibility Bypass:** `validateStoredRpgProfilePayload()` và `completeQuestRecord()` fail-closed (`RPG_LEDGER_PROFILE_MISMATCH`) nếu phát hiện `RewardUnlock` đánh dấu `redeemed` không có bằng chứng Level/Achievement trong `xp_ledger`.

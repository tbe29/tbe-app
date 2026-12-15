# MyLife AI Hub — Field-Level Data Permissions v1.1

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Version:** `v1.1`
- **Status:** Design Baseline Only (Read-Only Spec)
- **Last Verified Date:** `2026-12-12`

---

## 1. Nguyên tắc phân quyền dữ liệu (Data Minimization & Zero-Trust Sync)

1. **Opt-in theo từng nhóm (Default-Deny):** Khi tính năng AI Hub chưa được người dùng bật và cấp quyền từng scope trong `Settings > AI Control Center > Data Permissions`, **không một byte dữ liệu nào** rời khỏi Local Vault.
2. **Allowlist nghiêm ngặt:** `ProjectionBuilder` ở phía PWA và Schema Validator ở Secure AI Gateway chỉ chấp nhận đúng các trường nằm trong bảng dưới đây; mọi trường thừa (đặc biệt `VaultKey`, `BackupKey`, `canary`, `amount`, `ciphertext`, `journal.content`) bị từ chối ở cả client và server.
3. **Journal và Finance bị khóa mặc định:** **Tuyệt đối không tự động đưa `FinanceRecord` và `JournalEntry` vào AI Context.**
4. **Phân tách Cloud Storage vs Gemini Prompt:** Một số trường có thể nằm trong Cloud D1 (đã mã hóa `AES-256-GCM`) phục vụ hiển thị hoặc rule engine nhưng **không mặc định gửi sang Gemini** trừ khi cần thiết và có khử nhạy cảm.

---

## 2. Bảng quyền chi tiết theo từng nhóm dữ liệu (11 nhóm)

### 2.1. Profile (`PersonalProfile` — `src/types/models.ts`)
- **Được phép đồng bộ (khi bật `ai.profile:read`):** `displayName` (hoặc tên xưng hô tùy chỉnh riêng cho AI), `timezone`, khung giờ hoạt động/nghỉ ngơi do user khai báo trong AI Profile.
- **Không đồng bộ mặc định:** `avatarDataUrl` (ảnh đại diện base64 nặng & không cần thiết cho AI), `VaultMetadata`, `passphraseHint`, `app_settings` bảo mật (`idleLockMinutes`).
- **Agent được phép đọc:** Quest Master, Study Agent, TFT Agent, Life Agent, Review Agent (chỉ ngữ cảnh múi giờ & khung giờ rảnh).
- **Agent được phép ghi:** **Không** (chỉ user sửa trong Profile / Context Profile).
- **Cần xác nhận user không:** Cần bật quyền `ai.profile:read` lần đầu.
- **Được gửi đến Gemini:** Chỉ tên gọi/biệt danh (tùy chọn, có thể dùng `"User"` để ẩn danh), `timezone`, khung giờ ưu tiên học/làm việc. **Không gửi avatar.**
- **Thu hồi quyền & xóa dữ liệu:** Tắt toggle -> Gateway xóa record `context_profiles` tương ứng; giữ nguyên `PersonalProfile` trong Local Vault.

### 2.2. Google Calendar (`GoogleCalendarEvent` — `src/services/googleCalendarService.ts`)
- **Được phép đồng bộ (khi bật `ai.calendar:read` + OAuth Server-side):** `eventId`, `calendarId` (mặc định `'primary'`), `startAt`, `endAt`, `isAllDay`, `status`, `title` (rút gọn <= 120 ký tự, lưu **mã hóa** trong D1).
- **Không đồng bộ mặc định:** `description` dài, danh sách email người tham dự (`attendees`), link họp bí mật/mật khẩu cuộc họp, `location` chi tiết (trừ khi bật riêng), lịch phụ chưa chọn, **và tuyệt đối không gửi OAuth token**.
- **Agent được phép đọc:** Life Agent, Quest Master, Study Agent, Review Agent (đọc dưới dạng khung giờ bận/rảnh và tiêu đề rút gọn nếu cần).
- **Agent được phép ghi:** **Không** (scope chỉ là `calendar.events.owned.readonly`; cấm tự tạo/sửa/xóa sự kiện trên Google Calendar trong v1.1).
- **Cần xác nhận user không:** Bắt buộc qua OAuth Authorization Code + PKCE có đồng thuận rõ phạm vi.
- **Được gửi đến Gemini:** Khung giờ bận/rảnh (`busy_slots`); tiêu đề sự kiện đã cắt ngắn, lọc URL/email và bọc trong thẻ `<untrusted_calendar_data>` chống prompt injection. **Mặc định không gửi `description` hoặc `location` đầy đủ.**
- **Thu hồi quyền & xóa dữ liệu:** Bấm Ngắt kết nối / Revoke -> gọi Google `oauth2/revoke`, xóa `calendar_connections` + `calendar_projections` trên D1, hủy các job chờ dùng lịch; **không xóa sự kiện đã tải về RAM/cache tạm trước đó nếu user đang mở app**.

### 2.3. Tasks (`TaskItem` — `src/types/models.ts`)
- **Được phép đồng bộ (khi bật `ai.tasks:read`):** `id`, `title`, `dueDate`, `completed`, `updatedAt` (chỉ các task đang mở hoặc hoàn thành trong 14 ngày gần nhất).
- **Không đồng bộ mặc định:** `notes` chi tiết (có thể chứa thông tin riêng tư như số điện thoại, ghi chú cá nhân — chỉ gửi khi user tick riêng hoặc gắn tag `#study`/`#ai`).
- **Agent được phép đọc:** Quest Master, Life Agent, Study Agent, Review Agent.
- **Agent được phép ghi:** Quest Master / Study Agent / TFT Agent chỉ được tạo **Quest mới** ở `quest_workspace` (Level 2 nếu user bật auto-sync Quest thường) hoặc đề xuất điều chỉnh `dueDate` task do chính AI tạo; **không tự sửa/xóa Task do người dùng tự tạo nếu không có xác nhận**.
- **Cần xác nhận user không:** Tạo Quest thông thường: theo cấu hình L2; sửa/xóa Task của user: **Bắt buộc xác nhận (Level 3)**.
- **Được gửi đến Gemini:** `id`, `title`, `dueDate`, trạng thái `completed` của tập Task liên quan (tối đa 30 task gần nhất để tiết kiệm token).
- **Thu hồi quyền & xóa dữ liệu:** Thu hồi `ai.tasks:read` -> xóa snapshot task trên Cloud (nếu có trong `context_profiles`/`quest_workspace` refs), ngừng đẩy Task từ PWA; **Task trong Local Vault giữ nguyên 100%**.

### 2.4. Goals (`GoalItem` & `GoalMilestone`)
- **Được phép đồng bộ (khi bật `ai.goals:read`):** `id`, `title`, `targetDate`, `milestones` (`id`, `title`, `completed`), `updatedAt`.
- **Không đồng bộ mặc định:** `notes` tự do của Goal (trừ khi user chọn chia sẻ từng Goal cụ thể).
- **Agent được phép đọc:** Quest Master, Life Agent, Study Agent, Review Agent.
- **Agent được phép ghi:** **Chỉ được đề xuất Milestone hoặc Quest gắn `goalRefId`** (Level 2 cho Quest mới; chỉnh sửa Goal gốc của user cần Level 3 xác nhận).
- **Cần xác nhận user không:** Thay đổi nội dung Goal/Milestone gốc -> **Có (Level 3)**.
- **Được gửi đến Gemini:** Tên Goal, `targetDate`, tiến độ các Milestone để tính lộ trình & độ khó Quest.
- **Thu hồi quyền & xóa dữ liệu:** Xóa danh sách Goal chiếu trong `context_profiles`; Quest cũ đã đưa về Local Vault vẫn giữ nguyên ở Local.

### 2.5. Habits (`HabitItem`)
- **Được phép đồng bộ (khi bật `ai.habits:read`):** `id`, `title`, `activeDays`, tỷ lệ hoàn thành 7/30 ngày và `completedDates` tối đa 30 ngày gần nhất (không cần đẩy lịch sử nhiều năm).
- **Không đồng bộ mặc định:** Toàn bộ mảng `completedDates` nhiều năm (chỉ cần cửa sổ 30 ngày hoặc tổng hợp).
- **Agent được phép đọc:** Life Agent, Quest Master, Review Agent.
- **Agent được phép ghi:** **Không được tự tick/untick hoặc sửa/xóa Habit** (tránh làm sai chuỗi streak cá nhân). Chỉ được gợi ý điều chỉnh lịch nhắc hoặc nghỉ ngơi.
- **Cần xác nhận user không:** Mọi thay đổi cấu hình Habit -> **Có (Level 3)**.
- **Được gửi đến Gemini:** Tên Habit, `activeDays`, chuỗi hiện tại/tỷ lệ % tuần -> giảm token và bảo vệ lịch sử.
- **Thu hồi quyền & xóa dữ liệu:** Xóa số liệu Habit trong `progress_snapshots` tương ứng nếu được yêu cầu hoặc ngừng cập nhật ngay tức thì.

### 2.6. Finance (`FinanceRecord` v1 & v2 — Ví sinh hoạt / Ví tiết kiệm)
- **Được phép đồng bộ:** **KHÔNG CÓ (MẶC ĐỊNH CẤM HOÀN TOÀN).**
- **Không đồng bộ mặc định:** Toàn bộ `FinanceTransaction`, `FinanceWalletInitialization`, `FinanceWalletTransaction`, `FinanceWeekRecord`, số dư Ví sinh hoạt, Ví tiết kiệm, tiêu đề & số tiền giao dịch.
- **Agent được phép đọc:** **Không agent nào được phép đọc.**
- **Agent được phép ghi:** **TUYỆT ĐỐI CẤM** (Level 3 bị chặn cứng ở cả Architecture & Gateway: không tạo giao dịch, không đổi số dư, không sửa lịch sử tuần).
- **Cần xác nhận user không:** Hiện tại **không hỗ trợ** đưa Finance lên Cloud AI Hub trong `v1.1` (bảo vệ tuyệt đối hệ thống Finance).
- **Được gửi đến Gemini:** **0 byte / Không bao giờ gửi.**
- **Thu hồi quyền:** Khóa cứng ở code (`ProjectionBuilder` và Gateway reject mọi record có `module === 'finance'`).

### 2.7. Study Notes (`StudyNote`)
- **Được phép đồng bộ (khi bật `ai.study:read` — khuyến nghị chọn lọc theo môn/ghi chú):** `id`, `title`, `subject`, `updatedAt`, và `content` (chỉ của các Study Note được user gắn cờ/chọn chia sẻ cho Study Agent, giới hạn độ dài mỗi note trước khi đẩy).
- **Không đồng bộ mặc định:** Các Study Note chưa được user đánh dấu chia sẻ cho AI (mặc định chỉ đồng bộ danh mục `subject` + `title` hoặc chỉ đồng bộ theo từng môn học được chọn).
- **Agent được phép đọc:** Study Agent, Quest Master, Review Agent (chỉ phần tóm tắt tiến độ môn học).
- **Agent được phép ghi:** Tạo **Study Quest** / câu hỏi ôn tập / tóm tắt đề xuất ở `quest_workspace` (không tự ghi đè `StudyNote` gốc của user).
- **Cần xác nhận user không:** Ghi mới hoặc sửa trực tiếp `StudyNote` trong Vault -> **Có (Level 3)**.
- **Được gửi đến Gemini:** Môn học (`subject`), chủ đề (`title`) và phần nội dung đã chọn lọc, **bọc trong delimiter untrusted** (vì nội dung copy từ web/PDF có thể chứa prompt injection).
- **Thu hồi quyền & xóa dữ liệu:** Tắt `ai.study:read` -> xóa các `ai_memories` có `scope = 'study'` và đoạn trích study trên D1; `StudyNote` gốc trong Local Vault nguyên vẹn.

### 2.8. Journal (`JournalEntry`)
- **Được phép đồng bộ:** **KHÔNG CÓ MẶC ĐỊNH (CẤM TỰ ĐỘNG ĐƯA VÀO AI CONTEXT).**
- **Không đồng bộ mặc định:** Toàn bộ `JournalEntry` (`title`, `content`, `createdAt`, `updatedAt`).
- **Agent được phép đọc:** **Không agent nào** (chỉ khi ở tương lai xa có tính năng "Hỏi AI về 1 bài viết cụ thể do user bấm gửi thủ công một lần" thì mới qua luồng riêng có xác nhận rõ, **không lưu vào Cloud Workspace nền**).
- **Agent được phép ghi:** **Không** (không tự viết/sửa/xóa Nhật ký cá nhân).
- **Cần xác nhận user không:** Bắt buộc nếu từng mở tính năng thủ công trong tương lai; mặc định **khóa hoàn toàn ở v1.1**.
- **Được gửi đến Gemini:** **0 byte ở Background Agent.**
- **Thu hồi quyền:** Không sync nên không có dữ liệu Journal tồn lưu trên Cloud.

### 2.9. TFT / Personal Goals (`tft_profile`, `tft_snapshots`, `tft_matches` — reserved trong `models.ts`)
*(Lưu ý thực tế codebase: `src/types/models.ts` mới khai báo `ModuleKey` cho `tft_*`, chưa có service/UI nhập liệu).*
- **Được phép đồng bộ (khi module được triển khai và bật `ai.tft:read`):** `rankTarget`, `focusSkills` (ví dụ: economy, scouting, positioning), danh sách bài tập/thói quen luyện tập có thể kiểm soát, thống kê tự đánh giá sau trận.
- **Không đồng bộ mặc định:** Tên Riot ID / thông tin định danh tài khoản game ngoài nếu user không nhập, dữ liệu ngoài phạm vi luyện tập.
- **Agent được phép đọc:** TFT Agent, Quest Master, Review Agent.
- **Agent được phép ghi:** Tạo **TFT Drill Quest** và ghi nhận tiến độ luyện tập có căn cứ (`quest_workspace` / `progress_snapshots`).
- **Cần xác nhận user không:** Bật scope `ai.tft:read` & `ai.quests:write`.
- **Được gửi đến Gemini:** Mục tiêu kỹ năng, sai lầm hay gặp do user ghi nhận, kết quả bài tập kiểm soát được (không chỉ là LP).
- **Thu hồi quyền & xóa dữ liệu:** Tắt `ai.tft:read` -> xóa phần `tftFocusAreas` & `tftDrillStats` trên D1, giữ nguyên dữ liệu local.

### 2.10. Progress Snapshot (Tổng hợp liên module)
- **Được phép đồng bộ (khi bật `ai.progress:read`):** Chỉ số đếm/phần trăm tổng hợp theo ngày/tuần (`tasksCompleted7d`, `habitCompletionRates`, `goalProgressPct`, `studyMinutes7d`, `rpgXpSummary`).
- **Không đồng bộ mặc định:** Chi tiết từng log nhạy cảm, dữ liệu Finance, dữ liệu Journal.
- **Agent được phép đọc:** Review Agent, Quest Master, Life Agent, Study Agent, TFT Agent.
- **Agent được phép ghi:** Review Agent / Orchestrator tính và cập nhật bản tổng hợp trên Cloud (không ghi ngược đè dữ liệu gốc ở Vault).
- **Cần xác nhận user không:** Bật `ai.progress:read`.
- **Được gửi đến Gemini:** Chỉ JSON số liệu tổng hợp nhỏ gọn (`< 1 KB`).
- **Thu hồi quyền & xóa dữ liệu:** Tắt -> xóa bảng `progress_snapshots` của user trên D1.

### 2.11. AI Memory (`ai_memories` trên D1)
- **Được phép đồng bộ / lưu trữ (khi bật `ai.memory:read_write`):** Mục ghi nhớ ngắn gọn về phong cách học, khung giờ tập trung ưa thích, mức độ khó Quest phù hợp — phân loại rõ `user_confirmed` vs `inferred` vs `ephemeral`.
- **Không được lưu mặc định:** Thông tin tài chính, bí mật bảo mật, nội dung Journal, suy đoán vô căn cứ chưa kiểm chứng gán nhãn thành sự thật.
- **Agent được phép đọc:** Các Agent thuộc `scope` của memory đó (cùng chia sẻ quy tắc chung nhưng lọc theo `scope`).
- **Agent được phép ghi:** Agent chỉ được đề xuất ghi `inferred` (độ tin cậy < 1.0) hoặc `ephemeral` (có `expiresAt`); **chỉ người dùng mới được xác nhận lên `user_confirmed`**, hoặc sửa/xóa tự do trong Settings > AI Control Center > AI Memory.
- **Cần xác nhận user không:** Chuyển từ `inferred` sang `user_confirmed` hoặc memory có độ nhạy cao -> **Có**.
- **Được gửi đến Gemini:** Tối đa top-K mục (`<= 15`), kèm nhãn phân biệt `[CONFIRMED]` và `[INFERRED - treat cautiously]`.
- **Thu hồi quyền & xóa dữ liệu:** Người dùng có thể xóa từng mục hoặc bấm **Xóa toàn bộ AI Memory / Delete Cloud Workspace** bất kỳ lúc nào (xóa ngay lập tức ở D1).

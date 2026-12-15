# MyLife — AI-5 Personal RPG UI & Experience Architecture

- **Document ID:** `AI-5-UI-EXPERIENCE`
- **Status:** DESIGN-ONLY
- **Design Identity:** Premium Personal Life OS (Dark Navy / Deep Purple · Gold & Cyan highlights), trưởng thành, tinh tế, ưu tiên thao tác 1 chạm trên iPhone, tuyệt đối không biến thành trang quản trị kỹ thuật hay game sặc sỡ gây xao nhãng.

---

## 1. Cấu trúc Điều hướng & Bố cục (Home + Settings Preserved)
- **Giữ nguyên 2 tab chính:** `Trang chủ` (`Home`) và `Cài đặt` (`Settings`). Không thêm tab chính thứ 3.
- **Home:** Giữ tối giản, không nhồi các đoạn giải thích dài hay form tạo Quest. Có thể đặt một dải gọn tùy chọn hiển thị `Cấp {overallLevel}` + số Quest đang chờ (nếu user bật widget) không làm xô lệch Task/Habit/Finance 2 ví.
- **Settings → Dữ liệu & Modules:**
  - `Đề xuất & Thực thi Quest` (`QuestApprovalSection`): duyệt proposal, chạy phân tích tiến độ, bắt đầu/hoàn thành Quest.
  - `RPG & Thành tích` *(AI-5 View mới trong khu vực Settings/Analytics detail)*: xem Nhân vật, 3 thanh Skill (`Study`, `TFT`, `Life`), huy hiệu Thành tích, và đổi `RewardUnlock` tự thưởng.

## 2. Nguyên tắc UX & Ngôn ngữ (Anti-Judgmental Design)
- Không dùng thuật ngữ kỹ thuật nội bộ như `[AI-4.5]`, `EMA`, `CAS`, `LedgerDigest` trong giao diện thường ngày của người dùng.
- Không hiển thị nhãn tiêu cực khi user nghỉ dài ngày hoặc làm ít ở 1 lĩnh vực (*"đang tạm nghỉ nhẹ nhàng"* thay vì *"tụt dốc"*).
- Phân biệt rõ ràng bằng thẻ badge & màu sắc:
  - `Chờ duyệt` (`QuestProposal` — chưa tạo `TaskItem`),
  - `Đang làm` (`Quest` — đã gắn 1 `TaskItem`),
  - `Hoàn thành` (`+XP` đã xác thực qua `xp_ledger`).

## 3. Progress Visualization & Skill Tree (Tương lai)
- Hiển thị tiến độ mỗi Skill (`Study` · `TFT` · `Life`) bằng progress bar `currentLevelXp / nextLevelXpRequired` rõ ràng kèm 3 insight ngắn gọn (`xu hướng`, `nhịp độ`, `gợi ý nhỏ`).
- Skill Tree tương lai chỉ nên là lộ trình năng lực theo nhánh học tập/kỹ năng (chỉ đọc từ thành tựu thật), không ép buộc mua bán vật phẩm ảo.

## 4. Accessibility, Offline & Concurrency UI Guarantees
- Vùng chạm mọi nút tối thiểu `44px × 44px`, hỗ trợ keyboard focus và `aria-live` cho thông báo lỗi/lưu.
- Bảo vệ chống double-click bằng ref khóa đồng bộ (`actionInFlightRef`) + `disabled` khi đang xử lý.
- Hoạt động 100% offline trên iPhone PWA (`VaultKey` giải mã tại thiết bị, không cần mạng).

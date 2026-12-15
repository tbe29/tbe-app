# AI-5 RPG User Experience Wireframe & Prototype Spec (`docs/ai5-simulation/RPG-UX-PROTOTYPE-WIREFRAME.md`)

- **Trạng thái:** **UX Wireframe & Interaction Specification Only** *(Chưa đưa vào production UI để giữ đúng quy tắc an toàn không thêm UI chưa duyệt vào navigation hiện tại).*
- **Thẩm mỹ & Bố cục:** Deep Navy (`#0B1021`) / Deep Purple (`#1B1438`) · Gold (`#E5B94C` cho Character Level & Living momentum) · Cyan/Turquoise (`#2DD4BF` cho Skill Progress & verified badges). Giữ 2 tab chính (`Trang chủ` và `Cài đặt`).

## 1. Wireframe Màn hình Personal RPG (`Settings → RPG & Thành tích`, Mobile `390×844`)

```text
+--------------------------------------------------+
| ← Cài đặt          RPG & Tiến độ                 |
+--------------------------------------------------+
| [NHÂN VẬT · Cấp 7]          3,210 XP             |
| ████████████░░░░░  210 / 475 XP lên Cấp 8        |
+--------------------------------------------------+
| KỸ NĂNG (Cô lập theo lĩnh vực)                   |
| [Study · Lv.6]   ███████░░░  1,400 XP            |
| [TFT   · Lv.5]   █████░░░░░    700 XP            |
| [Life  · Lv.6]   ██████░░░░  1,110 XP            |
+--------------------------------------------------+
| THÀNH TÍCH & PHẦN THƯỞNG TỰ CHỌN                 |
| 🏆 Khởi hành · 🗓 Nhịp độ 5 ngày · 📖 Học giả    |
| 🎁 Ticket Lv.7: [ Đặt tên ] [ Đánh dấu đã thưởng ]|
+--------------------------------------------------+
| NHÁNH KỸ NĂNG (Option B DAG · Suy dẫn tự động)   |
|  Study: ● Nền tảng ──┬─► ● Deep Focus            |
|                      └─► ○ Problem Solving       |
+--------------------------------------------------+
| GỢI Ý NHẸ NHÀNG (Chỉ đọc · Từ dữ liệu gần đây)  |
| "Nhịp độ Study duy trì ổn định trong 28 ngày."   |
| [ Mở Đề xuất Quest ]                             |
+--------------------------------------------------+
```

## 2. Nguyên tắc Tương tác An toàn
1. **Không làm Home nặng nề:** Trang chủ giữ nguyên nhiệm vụ tóm tắt ngày (Task/Habit/2 Ví), không thêm bảng XP/Skill Tree lên Home.
2. **Tách biệt Ngôn ngữ:** Dùng *"Tự thưởng cà phê"*, *"Nhịp độ tự nhiên"*; tuyệt đối không dùng từ ngữ phán xét (*"lười"*, *"tụt hậu"*) hay hiển thị số kỹ thuật nội bộ (`EMA`, `digest`).
3. **DEMO / SYNTHETIC LABEL (Khi dựng Sandbox UI sau này):** Nếu dựng màn xem thử với dữ liệu giả, bắt buộc hiển thị banner `"DEMO / DỮ LIỆU TỔNG HỢP — KHÔNG KẾT NỐI VAULT THẬT"`.

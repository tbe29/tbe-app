# MyLife — iPhone Safari Device Test Checklist (Bản Release Candidate Phase 7.1)

**Mục tiêu:** Hướng dẫn kiểm thử trực tiếp bản local Phase 7 / 7.1 trên iPhone Safari thật trước khi xem xét deploy production.

> **Cảnh báo an toàn dữ liệu:**
> - **KHÔNG** deploy đè lên trang production hiện tại (`https://lucent-chebakia-a74962.netlify.app`).
> - **KHÔNG** yêu cầu xóa Safari Website Data, IndexedDB hay `localStorage` của trang production đang dùng.
> - **KHÔNG** thử nghiệm tạo Vault mới, đổi mật khẩu Vault hay Restore đè lên origin đang chứa dữ liệu thật. Dùng **một origin HTTPS riêng** (IndexedDB tách biệt theo origin trên iOS) hoặc tệp sao lưu mẫu riêng.

---

## 1. Cách chạy bản local Phase 7.1 qua HTTPS riêng tư cho iPhone Safari (Tailscale Serve — CHỈ TRONG TAILNET RIÊNG, KHÔNG RA INTERNET)

Safari trên iOS **bắt buộc HTTPS hợp lệ** để kích hoạt **Web Crypto (`crypto.subtle`)** và **Service Worker / PWA Add to Home Screen**.
- **KHÔNG** dùng `http://192.168.x.x` thường (Safari chặn WebCrypto & Service Worker).
- **KHÔNG** dùng Quick Tunnel công khai (`trycloudflare.com`, `ngrok`) hoặc Netlify draft deploy (tránh công khai ứng dụng ra Internet).
- **KHÔNG ĐƯỢC SỬ DỤNG** công cụ HTTPS LAN tự ký cũ (`serve_iphone_lan_https.mjs` / `mylife-local-ca.cer` / `leaf.pfx`) — đã bị thu hồi và vô hiệu hóa ở Phase 7.2; **tuyệt đối không bỏ qua cảnh báo TLS** và **không cài Root CA tự ký** lên iPhone.

**Phương án khuyến nghị & an toàn: Tailscale Serve HTTPS (chỉ trong mạng tailnet cá nhân):**
*(Lưu ý: Máy Windows hiện **chưa** cài sẵn Tailscale; bạn cần tự cài Tailscale trên Windows & iPhone và bật Tailscale HTTPS trong Admin Console nếu muốn test qua cách này.)*

1. **Khởi chạy bản build local Phase 7.1 chỉ lắng nghe trên `localhost`:**
   - Trong PowerShell tại `D:\MyLife`, chạy:
     `npx.cmd vite preview --host 127.0.0.1 --port 4176 --strictPort`
   - Server chỉ lắng nghe nội bộ máy Windows (`127.0.0.1:4176`), không mở cổng ra LAN hay Internet.
2. **Bật Tailscale Serve riêng tư (KHÔNG bật Funnel):**
   - Trong cửa sổ PowerShell thứ hai, chạy:
     `tailscale serve --bg http://127.0.0.1:4176`
   - Kiểm tra trạng thái bằng `tailscale serve status` — xác nhận chỉ có dòng phục vụ trong tailnet (`https://<ten-may>.<tailnet>.ts.net`), **tuyệt đối không dùng** `tailscale funnel`.
3. **Mở trên iPhone Safari:**
   - Bật ứng dụng Tailscale trên iPhone (đăng nhập cùng tailnet cá nhân với máy Windows).
   - Mở Safari và truy cập địa chỉ HTTPS Tailscale vừa hiện (`https://<ten-may>.<tailnet>.ts.net/`).
   - Chứng chỉ Let's Encrypt do Tailscale cấp riêng cho tên miền `.ts.net` sẽ hiển thị ổ khóa HTTPS hợp lệ ngay lập tức, kích hoạt đầy đủ WebCrypto và Service Worker / PWA Offline **mà không cần cài chứng chỉ hay bật Full Trust trên iOS**.
4. **Dừng server an toàn sau khi test xong:**
   - Tắt Tailscale Serve bằng: `tailscale serve --https=443 off` (hoặc `tailscale serve reset` nếu chỉ cấu hình cho bài test này).
   - Nhấn `Ctrl + C` ở cửa sổ chạy `vite preview` để đóng cổng `127.0.0.1:4176`.

> **Lưu ý về Google Calendar:** Google Identity Services kiểm tra **Authorized JavaScript Origins** đã đăng ký trong Google Cloud Console (thường là `localhost` và domain production). Do đó, khi mở bằng origin `.ts.net` tạm thời, bước bấm kết nối Google Calendar có thể báo lỗi `origin_mismatch` từ Google trừ khi bạn chủ động thêm tạm origin `.ts.net` đó vào Google Cloud Console; các tính năng khác hoạt động bình thường.

---

## 2. Cách xác nhận đúng bản local Phase 7.1 mới (không nhầm với production Phase 3.1 cũ)

Khi mở URL thử nghiệm trên iPhone Safari, kiểm tra ngay các dấu hiệu phân biệt sau:

1. **Khác origin với production cũ:** URL đang mở không phải domain production hiện tại (nhờ vậy IndexedDB & CacheStorage tách biệt hoàn toàn).
2. **Giao diện Home mới:**
   - Thanh điều hướng chỉ có đúng **2 tab**: `Home` và `Cài đặt` (Settings).
   - Header gọn sạch (chỉ thương hiệu MyLife, tên/avatar nếu có và nút `Khóa` Vault — **không còn** milestone badge hay dòng phụ đề/slogan; nút đổi sáng/tối không nằm ở header).
   - Ngay trên **Home** thấy hai thẻ ví **Ví sinh hoạt** (nền nhấn vàng/gold) và **Ví tiết kiệm** (nền nhấn cyan/turquoise), không có form thu/chi trên Home.
   - Danh sách Thói quen và Việc đến hạn trên Home tối đa 5 mục kèm liên kết nhanh `Quản lý →`.
3. **Cài đặt (Settings) mới:**
   - Chia làm đúng **4 nhóm** master-detail: `Cá nhân`, `Dữ liệu & Modules`, `Phân tích`, `Hệ thống`.
   - Giao diện & Màu sắc nằm trong `Cài đặt → Cá nhân → Giao diện & Màu sắc`.
   - Công việc, Mục tiêu, Thói quen, Ghi chú học tập hiển thị danh sách trước (**List-First**), form thêm mới thu gọn sau nút `+ Thêm ...`.
4. **Kiểm tra kỹ thuật tùy chọn (nếu nối cáp Safari Web Inspector trên Mac):**
   - Kiểm tra script tải về khớp bundle mới nhất (hoặc kiểm tra CacheStorage bắt đầu bằng `mylife-app-shell-` chỉ có 1 phiên bản cache).

---

## 3. Checklist kiểm tra trên iPhone Safari thực tế

### A. Vault & Vòng đời phiên
- [ ] Khởi tạo Vault thử nghiệm (trên origin test riêng), đặt mật khẩu >= 8 ký tự và mở khóa vào app thành công.
- [ ] Bấm nút `Khóa` trên header → chuyển ngay về màn hình khóa; nhập sai mật khẩu báo lỗi rõ ràng, nhập đúng mở lại bình thường.
- [ ] **Chuyển app / Khóa màn hình iPhone:** Vuốt ra App Switcher, chuyển sang app khác hoặc khóa máy 30–60 giây rồi quay lại MyLife → **Vault KHÔNG tự động khóa**; privacy shield (nếu bật) che nội dung khi ở nền và biến mất bình thường khi quay lại.
- [ ] **Idle Auto-Lock:** Giữ ứng dụng mở khóa liên tục vượt mốc thời gian trong `Cài đặt → Hệ thống → Bảo mật Vault` để xác nhận khóa tự động khi không thao tác.

### B. Home Dashboard & Undo
- [ ] Số dư **Ví sinh hoạt** và **Ví tiết kiệm** hiển thị rõ ràng, không vỡ dòng ở kích thước iPhone.
- [ ] Bấm vào thẻ **Ví sinh hoạt** hoặc **Ví tiết kiệm** → mở thẳng module **Tài chính**.
- [ ] Tick hoàn thành 1 Công việc hoặc Thói quen ngay trên Home → xuất hiện banner `Hoàn tác` (nút cao >= 44px, dễ bấm một tay) → bấm `Hoàn tác` trả lại đúng trạng thái cũ.

### C. Finance
- [ ] Nếu mở khóa Vault thử mới, khởi tạo Ví sinh hoạt với số dư đầu kỳ.
- [ ] Tạo giao dịch Thu, Chi và Chuyển sang Ví tiết kiệm → thông báo lưu thành công/lỗi hiển thị ngay gần form (không bị đẩy xuống cuối danh sách), số dư hai ví cập nhật đúng, thu xanh / chi đỏ / tiết kiệm cyan.
- [ ] Kiểm tra cuộn danh sách giao dịch tuần mượt, không tràn ngang.

### D. Settings, Các Module & Bàn phím ảo iOS
- [ ] Vào từng nhóm `Cá nhân`, `Dữ liệu & Modules`, `Phân tích`, `Hệ thống` → bấm `← Cài đặt` quay về sạch sẽ.
- [ ] **Công việc / Mục tiêu / Thói quen:** Mặc định thấy danh sách trước; bấm `+ Thêm ...` mở form, nhập nội dung có bàn phím ảo iOS bật lên → bàn phím không che ô nhập hoặc nút `Lưu`, vùng đáy không vướng Home Indicator.
- [ ] **Ghi chú học tập:** Mở ghi chú dài, bấm `Xem thêm` / `Thu gọn` → vuốt lên xuống toàn trang mượt, **không bị kẹt cuộn lồng** bên trong khung ghi chú.
- [ ] **Nhật ký cá nhân:** Tạo, xem chi tiết, sửa và hủy/xóa hoạt động trơn tru.

### E. Theme & Appearance Persistence
- [ ] Trong `Cài đặt → Cá nhân → Giao diện & Màu sắc`, đổi giữa **Tối** và **Sáng** cùng 5 màu nhấn (Indigo, Emerald, Rose, Amber, Sky) → tương phản chữ nút và nhãn dễ đọc dưới nắng/màn hình iPhone.
- [ ] Đóng hẳn tab / app rồi mở lại → giao diện giữ đúng lựa chọn mới nhất mà không nháy (flash) về theme mặc định.

### F. Google Calendar
- [ ] Kết nối Google Calendar trong `Cài đặt → Dữ liệu & Modules → Google Calendar` → xác nhận popup/token OAuth trên Safari iOS hoạt động bình thường.
- [ ] Chuyển qua lại `Home ↔ Cài đặt` → lịch hôm nay hiển thị trên Home và trạng thái kết nối không bị rớt khi đang mở phiên Vault.

### G. Backup & Restore
- [ ] Vào `Cài đặt → Hệ thống → Sao lưu & Khôi phục`, xuất tệp sao lưu mã hóa về iOS **Files** (Tệp).
- [ ] Xem thông tin bản sao lưu bằng mật khẩu sao lưu.

### H. PWA, Offline & Cập nhật (Add to Home Screen)
- [ ] Trong Safari bấm nút Chia sẻ (`Share`) → **Thêm vào MH chính (Add to Home Screen)**.
- [ ] Mở MyLife từ biểu tượng Home Screen → kiểm tra icon rõ đẹp, chạy chế độ standalone toàn màn hình (Safe Area đỉnh & đáy hợp lý).
- [ ] Bật **Airplane Mode (Chế độ máy bay)** trên iPhone, thoát app hẳn rồi mở lại từ biểu tượng Home Screen → App Shell tải tức thì không báo lỗi mạng, mở khóa Vault và xem dữ liệu bình thường.
- [ ] Tắt Airplane Mode; nếu thử nâng cấp giữa hai bản build V1 → V2 trên cùng origin test, kiểm tra banner báo có bản cập nhật mới không tự reload làm mất nội dung đang gõ và chỉ cập nhật khi bấm nút xác nhận.

---

## 4. Các kiểm tra KHÔNG thể thực hiện an toàn nếu chưa chuẩn bị điều kiện phù hợp

1. **Khôi phục (Restore) trên Vault chứa dữ liệu thật khi chưa có bản Backup vừa xuất:** Thao tác khôi phục sẽ chuyển sang generation chứa dữ liệu từ tệp sao lưu — **tuyệt đối không** thử Restore bằng file cũ hoặc file mẫu lên origin có dữ liệu cá nhân thật khi chưa xuất bản sao lưu mới nhất cất giữ an toàn.
2. **Đổi mật khẩu Vault khi chưa ghi nhớ/sao lưu mật khẩu cũ và mới:** Chỉ thử tính năng đổi mật khẩu Vault trên origin thử nghiệm với mật khẩu test tạm thời.
3. **Thử nghiệm nâng cấp PWA V1 → V2 trên origin production:** Chỉ thử nâng cấp Service Worker trên origin test riêng để không làm gián đoạn bản production đang chạy của người dùng trước khi quyết định phát hành chính thức.

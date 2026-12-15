# Security Review — Công cụ HTTPS LAN & Quy trình Test iPhone Safari

**Ngày kiểm tra:** 2026-12-11  
**Phạm vi đọc trực tiếp:**
- Script server: `C:\Users\ADMIN\.gemini\antigravity\brain\5ff9c37e-6c9c-487c-83a8-2ef98c5444f4\scratch\serve_iphone_lan_https.mjs`
- Thư mục chứng chỉ: `C:\Users\ADMIN\.gemini\antigravity\brain\5ff9c37e-6c9c-487c-83a8-2ef98c5444f4\scratch\lan-cert-test\` (`mylife-local-ca.cer`, `leaf.pfx`)
- Hướng dẫn iPhone: `d:\MyLife\reports\iphone-device-test-checklist.md`
- Hệ thống Windows tại chỗ: Cert Stores, `%APPDATA%\Microsoft\Crypto\`, `icacls`, `Get-NetTCPConnection`, `Get-NetFirewallProfile`

**Quy tắc tuân thủ:** Không deploy, không sửa production, không sửa source code `src/`, không đụng Vault/dữ liệu thật, không cài chứng chỉ lên thiết bị, không tạo thêm Root CA mới.

---

## Tóm tắt kết luận

- **Quyết định đối với việc cài Root CA hiện tại lên iPhone:** **KHÔNG NÊN / CHƯA CHO PHÉP (`FAIL` về quy trình tin cậy & vệ sinh khóa hiện trạng).**
- Mặc dù server chỉ bind LAN (`192.168.0.128:4176`), chỉ phục vụ `dist/` + chứng chỉ CA công khai (`HasPrivateKey = False`), và leaf cert khớp `192.168.0.128` với thời hạn 7 ngày, kiểm toán trực tiếp phát hiện **4 lỗ hổng/thiếu sót thực tế**:
  1. Hướng dẫn hiện tại yêu cầu người dùng bấm **bỏ qua cảnh báo HTTPS chưa xác minh** để tải chính file Root CA (`iphone-device-test-checklist.md:28`), vi phạm nguyên tắc xác minh trước khi tin cậy.
  2. File private key CNG của Root CA/Leaf vẫn còn container mồ côi trên đĩa tại `%APPDATA%\Microsoft\Crypto\Keys\` do `Remove-Item Cert:\CurrentUser\My\...` không tự xóa key container; đồng thời Root CA không gắn `Name Constraints` giới hạn riêng `192.168.0.128`.
  3. `leaf.pfx` thừa quyền đọc `DESKTOP-M8DO0RQ\CodexSandboxUsers:(I)(RX)` và mật khẩu `'mylife-lan-test'` bị hardcode plaintext trong `serve_iphone_lan_https.mjs:30`.
  4. `iphone-device-test-checklist.md` chưa cảnh báo rõ tác động **Full Trust toàn hệ điều hành iOS** của Root CA, và `serve_iphone_lan_https.mjs:51` kiểm tra prefix đường dẫn thiếu `path.sep`.

---

## Bảng đánh giá chi tiết từng hạng mục

### A. Root CA và chứng chỉ máy chủ

| Mục | Đánh giá | Bằng chứng trực tiếp từ hệ thống & chứng chỉ |
|---|---|---|
| **A.1 Root CA riêng cho thử nghiệm** | **PASS** | `mylife-local-ca.cer` có `Subject = CN=MyLife Local Test CA`, `Issuer = CN=MyLife Local Test CA`, `Thumbprint = 23277BA929434C3109F493BF662AE6AD7CED0505`. Quét `Cert:\CurrentUser\My, Root` và `Cert:\LocalMachine\My, Root` trả về rỗng (không có chứng chỉ nào còn cài trong store Windows). |
| **A.2 Extensions (Basic Constraints, Key Usage, EKU, SAN) & Thời hạn** | **NEEDS REVIEW** | **Root CA (`mylife-local-ca.cer`):** `Basic Constraints (Critical=True): Subject Type=CA, Path Length Constraint=0`; `Key Usage (Critical=True): Certificate Signing, Off-line CRL Signing, CRL Signing (06)`. **Điểm cần lưu ý:** CA có `EKU = Client Authentication, Server Authentication` và **không có `Name Constraints`** giới hạn phạm vi cấp phát. <br>**Leaf (`leaf.pfx`):** `Key Usage (Critical=True): Digital Signature, Key Encipherment (a0)`; `EKU: Server Authentication (1.3.6.1.5.5.7.3.1)`; `SAN: IP Address=192.168.0.128, DNS Name=localhost` (`DNS Name=localhost` đi kèm SAN IP không thực sự cần thiết cho test LAN). |
| **A.3 Leaf khớp chính xác IP LAN, không wildcard** | **PASS** | `Subject = CN=192.168.0.128`, `SAN = IP Address=192.168.0.128, DNS Name=localhost`. Không có wildcard `*`, không có domain công cộng. |
| **A.4 Private key Root CA không gửi sang iPhone / không phục vụ qua HTTP(S)** | **PASS** *(cho endpoint & PFX)* | `X509Certificate2Collection` trên `leaf.pfx` chỉ chứa 2 chứng chỉ: `CN=MyLife Local Test CA` (`HasPrivateKey = False`) và `CN=192.168.0.128` (`HasPrivateKey = True`). `mylife-local-ca.cer` có `HasPrivateKey = False`. `serve_iphone_lan_https.mjs:39-47` chỉ gửi `caCer` (816 bytes public `.cer`). |
| **A.5 Quyền file, nơi lưu, cách sinh khóa & nguy cơ lộ khóa** | **FAIL** | 1. `icacls` cho thấy cả thư mục `lan-cert-test` lẫn `leaf.pfx` có quyền **`DESKTOP-M8DO0RQ\CodexSandboxUsers:(I)(RX)`** bên cạnh `ADMIN`, `SYSTEM`, `Administrators`.<br>2. `serve_iphone_lan_https.mjs:30` hardcode plaintext `passphrase: 'mylife-lan-test'`.<br>3. Kiểm tra `%APPDATA%\Microsoft\Crypto\Keys\` phát hiện **2 file private key CNG vẫn tồn tại trên đĩa** (tạo lúc `2026-12-11 ~21:48–21:58`, file `570a1d483c365ad0cb91a87736c4b914_...` và `89d17906e6af368a491517c61e27b30a_...`) vì `Remove-Item Cert:\CurrentUser\My\...` chỉ xóa metadata cert trong registry store mà **không xóa CNG private key file**. Do đó private key gốc của Root CA chưa được hủy sạch khỏi máy Windows. |
| **A.6 Xác minh thời hạn 7 ngày trực tiếp trên chứng chỉ** | **PASS** | Đọc `X509Certificate2`: CA (`12/11/2026 9:48:57 PM` → `12/18/2026 9:58:57 PM`) và Leaf (`12/11/2026 9:48:58 PM` → `12/18/2026 9:58:58 PM`) — đúng ~7 ngày trên chính hai chứng chỉ. |

### B. Phạm vi mạng & Endpoint trong `serve_iphone_lan_https.mjs`

| Mục | Đánh giá | Bằng chứng trực tiếp |
|---|---|---|
| **B.1 Bind IP chỉ `192.168.0.128`** | **PASS** *(cần siết biến môi trường)* | `L10`: `const HOST = process.env.MYLIFE_LAN_HOST || '192.168.0.128'`, `L71`: `server.listen(PORT, HOST, ...)`. Mặc định không bind `0.0.0.0`, `::` hay IP công khai. Tuy nhiên nên khóa cứng hoặc kiểm tra `HOST` chỉ thuộc RFC1918 (`192.168.*` / `10.*` / `172.16-31.*`) để tránh override nhầm `MYLIFE_LAN_HOST=0.0.0.0`. |
| **B.2 Endpoint phục vụ & kiểm tra Path Traversal** | **NEEDS REVIEW** | `L34-38` chặn ngoài `GET`/`HEAD` (`405`). `L39-47` chỉ phục vụ `/mylife-local-ca.cer`. `L49-55` resolve đường dẫn vào `DIST_DIR` (`d:\MyLife\dist`). **Thiếu sót code (`L51`):** dùng `!resolved.startsWith(path.resolve(DIST_DIR))` thay vì `startsWith(resolvedBase + path.sep)` (lỗi classic prefix collision nếu từng có thư mục `d:\MyLife\dist_khac`). Đồng thời chưa giới hạn allowlist phần mở rộng/tệp chính thức của `dist/`. |
| **B.3 Không lộ source, backup, Vault data, `scratch/`, private key** | **PASS** | `DIST_DIR` chỉ trỏ tới `d:\MyLife\dist` (`index.html`, `sw.js`, `manifest.webmanifest`, `favicon.svg`, `icons.svg`, `icons/*`, `assets/*`). Các file ngoài `dist/` (`src/`, `.env.local`, `.netlify/`, `reports/`, `scratch/`, `leaf.pfx`) đều nằm ngoài `DIST_DIR` và không đọc được qua HTTP `GET`. |
| **B.4 Windows Firewall & cách dừng server** | **PASS** | `Get-NetFirewallProfile` xác nhận cả 3 profile (`Domain`, `Private`, `Public`) đều `Enabled = True`, hiện không có rule mở sẵn toàn bộ cho `node.exe`. Khi chạy thủ công, người dùng chỉ cấp quyền `Private` (hoặc chặn hết khi xong) và dừng bằng `Ctrl + C` (`L77-81` xử lý `SIGINT`/`SIGTERM` gọi `server.close()`). |
| **B.5 Cổng 4176 không còn lắng nghe khi dừng** | **PASS** | Chạy `Get-NetTCPConnection -LocalPort 4176` xác nhận **không có socket nào đang `Listen`** sau khi dừng. |

### C. Kiểm tra hướng dẫn iPhone (`reports/iphone-device-test-checklist.md`)

| Mục | Đánh giá | Bằng chứng & Phân tích rủi ro |
|---|---|---|
| **C.1 Quy trình cài Root CA & bật Full Trust trên iOS** | **PASS** | Checklist ghi đúng chuỗi thao tác iOS: `Profile Downloaded` / `Quản lý VPN & Thiết bị` → cài hồ sơ → `Giới thiệu → Cài đặt tin cậy chứng nhận` → bật Full Trust. |
| **C.2 Nêu rõ phạm vi ảnh hưởng & rủi ro bật Full Trust** | **FAIL** | Checklist hiện tại **chưa nêu rõ**: khi bật Full Trust cho một Root CA trên iOS, **mọi ứng dụng và Safari trên toàn iPhone sẽ tin cậy bất kỳ website HTTPS nào trên Internet có chứng chỉ do CA đó ký** (không chỉ riêng `192.168.0.128`) trong suốt thời gian CA còn được tin cậy. Nếu private key CA (ví dụ key container còn trên Windows hoặc nếu tạo CA không xóa key) bị lộ, kẻ tấn công có thể giả mạo bất kỳ trang web nào trên iPhone đó. |
| **C.3 Hướng dẫn gỡ profile & tắt Full Trust** | **NEEDS REVIEW** | Checklist (dòng 32) chỉ ghi `Xóa cấu hình MyLife Local Test CA`; nên hướng dẫn rõ **vào trước `Certificate Trust Settings` tắt công tắc tin cậy**, sau đó mới xóa Profile ở `Quản lý VPN & Thiết bị`, rồi kiểm tra lại danh sách tin cậy đã sạch hoàn toàn. |
| **C.4 Không yêu cầu bỏ qua cảnh báo bảo mật khi chưa xác minh chứng chỉ** | **FAIL** | Dòng 25 hướng dẫn bấm *“Hiển thị chi tiết → Truy cập trang web này”* và **dòng 28 hướng dẫn mở `https://192.168.0.128:4176/mylife-local-ca.cer` rồi *“(chấp nhận cảnh báo tạm)”* để tải Root CA.** Tải Root CA bằng cách bấm vượt cảnh báo TLS chưa xác minh là lỗ hổng MITM nghiêm trọng: người dùng không có bước đối chiếu SHA-256 Thumbprint trước khi tải và cài đặt Root CA. |
| **C.5 Phương án HTTPS nội bộ ít rủi ro hơn** | **Đề xuất áp dụng** | Xem bảng so sánh phương án ở phần dưới. |

---

## Rủi ro còn lại nếu vẫn dùng cách Root CA tự tạo hiện tại

1. **Rủi ro MITM lúc bootstrap CA:** Người dùng bấm bỏ qua cảnh báo TLS để tải `/mylife-local-ca.cer` mà không đối chiếu fingerprint/kênh tin cậy (AirDrop/USB/Finder).
2. **Rủi ro Full Trust hệ thống rộng quá mức cần thiết:** Root CA thiếu `Name Constraints` (`IP=192.168.0.128`) và có EKU rộng; đồng thời file private key CNG vẫn còn tồn tại trên máy Windows ở `%APPDATA%\Microsoft\Crypto\Keys\`.
3. **Rủi ro đọc lén `leaf.pfx` bởi user cục bộ khác:** `CodexSandboxUsers` có quyền đọc `leaf.pfx` và passphrase nằm plaintext trong `serve_iphone_lan_https.mjs`.

---

## So sánh các phương án HTTPS nội bộ ít rủi ro hơn (không công khai Internet)

| Phương án | Bảo mật & Rủi ro | Khả năng test trên iPhone Safari | Khuyến nghị |
|---|---|---|---|
| **1. Tailscale Serve HTTPS trong tailnet cá nhân riêng tư** (`tailscale serve --https=443 http://127.0.0.1:4176`) | **An toàn nhất:** Mã hóa WireGuard giữa đúng máy Windows và iPhone của bạn; chứng chỉ Let's Encrypt hợp lệ do ACME cấp riêng cho tên miền `*.ts.net` (chỉ truy cập được từ thiết bị trong tailnet riêng); **không cài Root CA, không bật Full Trust trên iOS**, không lộ ra Internet công cộng. | Đầy đủ **100%**: WebCrypto, Vault, Service Worker, Offline PWA, Add to Home Screen. *(Google OAuth vẫn cần whitelist origin nếu muốn test).* | **KHUYẾN NGHỊ SỐ 1** (cần tự cài Tailscale trên Windows & iPhone đăng nhập cùng tài khoản cá nhân). |
| **2. Chỉnh chặt lại quy trình Local CA + `serve_iphone_lan_https.mjs` (nếu không dùng Tailscale)** | Chỉ chấp nhận được nếu sửa đủ **4 điều kiện bắt buộc**: (1) Xóa 2 file key CNG mồ côi & `leaf.pfx`/`mylife-local-ca.cer` cũ; tạo lại với CA có `Name Constraints` giới hạn riêng `IP:192.168.0.128/255.255.255.255` rồi **xóa vĩnh viễn private key CA ngay sau khi ký leaf** (chỉ giữ PFX đã khóa ACL chỉ cho `ADMIN` & không hardcode passphrase); (2) Không phục vụ `.cer` bằng cách vượt cảnh báo HTTPS — copy file `.cer` qua cáp USB/AirDrop hoặc truyền file xác minh đúng SHA-256 Thumbprint; (3) Sửa `startsWith(resolvedBase + path.sep)` & khóa `HOST === '192.168.0.128'`; (4) Bắt buộc tắt Full Trust & xóa profile ngay sau test. | Đầy đủ WebCrypto, Service Worker, Offline PWA, A2HS trong đúng Wi-Fi LAN. | **Phương án dự phòng** (chỉ dùng sau khi khắc phục hết 4 mục trên). |
| **3. Chấp nhận cảnh báo leaf cert (KHÔNG cài Root CA)** | Không phải bật Full Trust toàn iPhone (rủi ro thấp hơn cài CA rộng), **nhưng vẫn vi phạm nguyên tắc không bỏ qua cảnh báo TLS** nếu không đối chiếu SHA-256 fingerprint của leaf (`44D9C74A8EBBFD583A8749298A0952152542927D`) trước khi tin cậy. | Chỉ test được WebCrypto/Vault/UI cơ bản; **iOS Safari chặn Service Worker / Offline PWA**. | Không đủ để nghiệm thu phần PWA/Offline trên iPhone. |

---

## Khuyến nghị cuối cùng

1. **Không cài `mylife-local-ca.cer` hiện có lên iPhone cá nhân** cho đến khi các điểm **FAIL** (`A.5`, `C.2`, `C.4`) và **NEEDS REVIEW** (`A.2`, `B.2`, `C.3`) được xử lý dứt điểm — cụ thể:
   - Nên ưu tiên dùng **Tailscale Serve HTTPS trong tailnet cá nhân** để không bao giờ phải cài Root CA hay bật Full Trust trên iPhone.
   - Nếu vẫn muốn dùng HTTPS thuần LAN không cài thêm phần mềm VPN, trước hết cần **thu hồi/xóa sạch** `lan-cert-test/` cùng 2 key CNG mồ côi trong `%APPDATA%\Microsoft\Crypto\Keys\`, sửa `serve_iphone_lan_https.mjs` (khóa ACL riêng `ADMIN`, bỏ hardcode passphrase, sửa `startsWith(base + path.sep)`, bỏ endpoint tải CA qua TLS chưa tin cậy), chuyển `.cer` có `Name Constraints` qua kênh cục bộ tin cậy + đối chiếu SHA-256 rồi mới cài tạm và gỡ bỏ hoàn toàn sau khi test xong.
2. Cổng `4176` hiện đã đóng hoàn toàn (`Get-NetTCPConnection -LocalPort 4176` rỗng) và chưa có chứng chỉ nào bị cài lên Windows hay iPhone.

# PHASE 7.2 — HTTPS TEST ENVIRONMENT REMEDIATION & PRIVATE ACCESS PREPARATION

**Ngày hoàn tất:** 2026-12-11  
**Workspace:** `D:\MyLife`  
**Quy tắc tuân thủ:** Không deploy, không sửa production, không sửa source code `src/` / `tests/`, không đụng Vault hoặc dữ liệu thật, không cài chứng chỉ lên iPhone, không tự tải hoặc cài thêm phần mềm.

---

## 1. Xác định chính xác CNG Private Key & Certificate thử nghiệm (Part A)

Trước khi xóa bất kỳ key nào trong `%APPDATA%\Microsoft\Crypto\Keys\`, đã thực hiện đối chiếu trực tiếp cả **thời điểm tạo**, **CSP/CNG container name**, **UniqueName**, và **RSA Public Key Modulus 2048-bit** với `mylife-local-ca.cer` và `leaf.pfx` (mở PFX bằng cờ `EphemeralKeySet`):

| Loại đối tượng | Tên / Container / Thumbprint | File / Vị trí trên đĩa | Thời điểm tạo | Bằng chứng khớp mật mã | Trạng thái sau xử lý |
|---|---|---|---|---|---|
| **CNG Private Key #1** | Container: `te-0c29f4f3-ad36-4999-9cb2-000089e8f8b9` | `%APPDATA%\Microsoft\Crypto\Keys\570a1d483c365ad0cb91a87736c4b914_acae8626-3ff0-4bab-9f31-ed500165a663` (`1667 bytes`, RSA `AT_KEYEXCHANGE`) | `12/11/2026 9:58:57 PM` | **`MatchCA = True`**, `MatchLeaf = False` (trùng tuyệt đối RSA Modulus của `CN=MyLife Local Test CA`, Thumbprint `23277BA929434C3109F493BF662AE6AD7CED0505`) | **ĐÃ XÓA** bằng `CngKey.Delete()` |
| **CNG Private Key #2** | Container: `te-5c58e959-3658-492c-a544-3e391cad0691` | `%APPDATA%\Microsoft\Crypto\Keys\89d17906e6af368a491517c61e27b30a_acae8626-3ff0-4bab-9f31-ed500165a663` (`1667 bytes`, RSA `AT_KEYEXCHANGE`) | `12/11/2026 9:58:58 PM` | `MatchCA = False`, **`MatchLeaf = True`** (trùng tuyệt đối RSA Modulus của `CN=192.168.0.128`, Thumbprint `44D9C74A8EBBFD583A8749298A0952152542927D`) | **ĐÃ XÓA** bằng `CngKey.Delete()` |
| **6 CNG Keys hệ thống cũ** | `ChromeMetricsTestKey`, `Key2WrapEncryptionAsymKey`, `cngKey_a01b...`, `43198280...`, `OPCR_5d1c...`, `Microsoft Connected Devices Platform...` | `%APPDATA%\Microsoft\Crypto\Keys\` | `2021–2024` | Không thuộc dải test `2026-12-11` | **GIỮ NGUYÊN 100%** |
| **File `mylife-local-ca.cer` & `leaf.pfx`** | CA `23277BA9...0505` & Leaf `44D9C74A...927D` | `scratch/lan-cert-test/` | `12/11/2026 9:58:58 PM` | Đọc bằng `X509Certificate2`; kiểm tra ACL thấy có `CodexSandboxUsers:(I)(RX)` | **ĐÃ XÓA cả 2 file**; đặt `DO_NOT_USE_DEPRECATED.txt`; khóa lại ACL thư mục chỉ còn `ADMIN`, `SYSTEM`, `Administrators` |
| **Cert phụ phát sinh trong Windows Store** | `CN=MyLife Local Test CA` (`Thumbprint = 23277BA929434C3109F493BF662AE6AD7CED0505`, `HasPrivateKey = False`) | `Cert:\CurrentUser\CA` | Phát hiện khi quét `-Recurse` | Phát sinh từ lần import chuỗi PFX trước đó không có `EphemeralKeySet` | **ĐÃ XÓA** khỏi `Cert:\CurrentUser\CA` |

---

## 2. Trạng thái Windows Certificate Store & Mạng sau dọn dẹp

- **Windows Certificate Store (`Cert:\CurrentUser` & `Cert:\LocalMachine`, quét `-Recurse`):** `StoreHitsCountAfterCleanup = 0` đối với cả `*MyLife*` và `*192.168.0.128*`.
- **CNG Keys trên Windows:** Chỉ còn đúng 6 key container hệ thống từ `2021–2024`; toàn bộ key container phát sinh ngày `2026-12-11` đã được dọn sạch.
- **Cổng `4176`:** Không lắng nghe (`Get-NetTCPConnection -LocalPort 4176` rỗng).

---

## 3. Vô hiệu hóa phương án HTTPS LAN cũ (Part B)

1. **Không chạy** `serve_iphone_lan_https.mjs`.
2. **Đánh dấu DEPRECATED & Fail-Closed:** Đã thay nội dung `C:\Users\ADMIN\.gemini\antigravity\brain\5ff9c37e-6c9c-487c-83a8-2ef98c5444f4\scratch\serve_iphone_lan_https.mjs` bằng thông báo `DEPRECATED — KHÔNG ĐƯỢC SỬ DỤNG` + `process.exit(1)` ngay đầu script (cũng ghi chú mẫu vá `startsWith(resolvedBase + path.sep)` trong comment lịch sử, không sửa bất kỳ file nào trong `D:\MyLife\src/`).
3. **Cập nhật `reports/iphone-device-test-checklist.md`:**
   - Gỡ bỏ hoàn toàn các hướng dẫn bỏ qua cảnh báo TLS (`Hiển thị chi tiết → Truy cập trang web này`, `chấp nhận cảnh báo tạm`).
   - Gỡ bỏ quy trình tải/cài `mylife-local-ca.cer` và bật Full Trust trên iOS.
   - Ghi rõ công cụ và chứng chỉ cũ **KHÔNG ĐƯỢC SỬ DỤNG**.

---

## 4. Đánh giá Tailscale & Cấu hình Tailscale Serve dự kiến (Part C)

### 4.1 Tình trạng cài đặt Tailscale trên máy Windows hiện tại
Qua kiểm tra read-only:
- `Get-Command tailscale`: không tìm thấy.
- `Get-Service '*tailscale*'`: không có service nào.
- `C:\Program Files\Tailscale\tailscale.exe` & `(x86)`: `False`.
- Registry Uninstall (`HKLM` / `HKCU`): không có ứng dụng Tailscale nào được cài.
- **Kết luận:** **Máy Windows CHƯA cài Tailscale.** Theo quy tắc Phase 7.2, **không tự tải hay cài đặt**.

### 4.2 Cấu hình Tailscale Serve dự kiến (chưa bật, chỉ áp dụng khi người dùng tự cài)
1. **Local preview server (chỉ lắng nghe loopback):**
   ```powershell
   Set-Location 'd:\MyLife'
   npx.cmd vite preview --host 127.0.0.1 --port 4176 --strictPort
   ```
   Upstream chỉ là `http://127.0.0.1:4176`, không bind `0.0.0.0` hay IP LAN.
2. **Tailscale Serve (CHỈ trong tailnet riêng tư — KHÔNG bật Funnel):**
   ```powershell
   tailscale serve --bg http://127.0.0.1:4176
   tailscale serve status
   ```
   - Phục vụ độc quyền trong tailnet cá nhân dưới tên miền `https://<ten-may>.<tailnet>.ts.net/`.
   - **Tuyệt đối KHÔNG chạy** `tailscale funnel` (Funnel mở cổng ra Internet công cộng).
   - Không làm thay đổi ACL, tài khoản hay cấu hình mạng hiện có của máy nếu chưa chạy lệnh thủ công sau khi đăng nhập tailnet riêng.
3. **Điều kiện để iPhone Safari chạy HTTPS + Service Worker + PWA Offline:**
   - Trong Tailscale Admin Console (`DNS`), bật **MagicDNS** và **HTTPS Certificates** cho tailnet cá nhân (Tailscale tự cấp chứng chỉ Let's Encrypt hợp lệ riêng cho `<ten-may>.<tailnet>.ts.net`).
   - Trên iPhone cài app Tailscale, đăng nhập cùng tài khoản tailnet và bật VPN tailnet → mở `https://<ten-may>.<tailnet>.ts.net/` trong Safari. Chứng chỉ hợp lệ sẵn nên **không cần cài Root CA hay bật Full Trust**, WebCrypto (`crypto.subtle`) và Service Worker (`/sw.js`) hoạt động đầy đủ.

---

## 5. Những gì đã xử lý & Còn tồn đọng

- **Đã xử lý hoàn tất:**
  - Đối chiếu toán học & xóa đúng 2 CNG key thử nghiệm (`te-0c29...`, `te-5c58...`).
  - Xóa `leaf.pfx`, `mylife-local-ca.cer` và xóa chứng chỉ còn sót trong `Cert:\CurrentUser\CA`.
  - Siết ACL `lan-cert-test/` chỉ còn `ADMIN`/`SYSTEM`/`Administrators`.
  - Vô hiệu hóa `serve_iphone_lan_https.mjs` và làm sạch hoàn toàn `reports/iphone-device-test-checklist.md`.
- **Còn tồn đọng / Các bước tiếp theo cho người dùng:**
  1. Nếu muốn kiểm thử bản local Phase 7.1 trên iPhone Safari qua HTTPS an toàn: tự cài Tailscale trên Windows & iPhone (cùng tài khoản cá nhân), bật MagicDNS + HTTPS Certificates trong Tailscale Admin Console, rồi chạy đúng 2 lệnh `vite preview --host 127.0.0.1 --port 4176` và `tailscale serve --bg http://127.0.0.1:4176` như hướng dẫn tại `reports/iphone-device-test-checklist.md`.
  2. Sau khi test xong trên iPhone: chạy `tailscale serve --https=443 off` và `Ctrl + C` tắt `vite preview`.
  3. Không triển khai lên Netlify production cho đến khi hoàn tất nghiệm thu trên iPhone và có lệnh phê duyệt riêng.

# MyLife — Báo cáo kiểm chứng Phase 5.3 (PWA Release Readiness & Offline Verification)

**Ngày hoàn thành:** 2026-12-11
**Trạng thái:** **PASS toàn bộ 11 kịch bản + kiểm tra bổ sung** bằng Google Chrome thực qua Chrome DevTools Protocol (CDP) và bộ kiểm thử Vitest. **Không deploy production**, **không sửa code ứng dụng ngoài file kiểm thử mới**, **không chạm Vault/IndexedDB/dữ liệu người dùng**.

---

## 1. Những gì đã kiểm tra

1. **Rà soát nền tảng Phase 5.2:** Đọc lại `reports/phase5.2-implementation.md`, đối chiếu `vite.config.ts`, `src/services/pwa/pwaService.ts`, `tests/phase5-2-sw-safety.test.ts` và sản phẩm build `dist/`.
2. **Kiểm chứng trực tiếp trên Google Chrome thực qua CDP (`chrome.exe --headless=new --remote-debugging-port=9229`) với `--user-data-dir` tạm thời cô lập:**
   - Gắn `Network.emulateNetworkConditions({ offline: true })` lên **cả Page target lẫn Service Worker target** (`Target.attachToTarget`) để giả lập ngắt mạng thực thụ tương đương chế độ Offline của DevTools/iPhone.
   - **Phần 1 (`http://127.0.0.1:4176` — bản build `dist/` qua `vite preview`):**
     - Kiểm tra đăng ký SW (`scope: "http://127.0.0.1:4176/"`, `state: "activated"`, `hasController: true`), `CacheStorage` chứa đủ 10 asset khớp `dist/index.html`.
     - Ngắt mạng cả Page & SW và reload `/` -> xác nhận màn hình Thiết lập Vault tải thành công 100% offline, 0 lỗi HTTP, 0 lỗi console.
     - Xóa cache trong profile tạm cô lập khi đang offline -> xác nhận `fetch('/')` trả HTTP `503` (`"MyLife ngoại tuyến; App Shell chưa được lưu."`), sau đó phục hồi mạng online thì tải lại bình thường.
   - **Phần 2 (`http://127.0.0.1:4178` — mô phỏng 2 build `v1` và `v2` dùng nguyên mã `dist/sw.js`):**
     - Thực thi trọn vẹn 11 kịch bản chuyển đổi V1 → V2 trong Chrome thực, bao gồm mất mạng khi V2 đang `waiting`, tải lại trang khi offline, khôi phục mạng (`online` listener), bấm đúp nút cập nhật và kiểm tra dọn cache.
3. **Kiểm tra bổ sung tự động (`tests/phase5-3-pwa-readiness.test.ts`):**
   - Đối chiếu `public/manifest.webmanifest` (`id: "/"`, `scope: "/"`, `start_url: "/"`, `display: "standalone"`, `>= 4 icons`), `PRECACHE` trong `dist/sw.js` và thẻ `<script>`/`<link>` hashed trong `dist/index.html`.
   - Kiểm tra `pwaService.ts` cập nhật `online: false` → `online: true` qua `window` events và hành vi gọi đơn lần `applyPendingServiceWorkerUpdate()`.
   - Kiểm tra hành vi fallback khi cache App Shell trống ở chế độ offline (`503`) vs. online (`200` không ghi đè cache).
   - Xác nhận không có thay đổi ngoài phạm vi trong các module Vault, Finance, Backup/Restore, Google Calendar, Appearance, Navigation.

---

## 2. Kết quả từng kịch bản (11 kịch bản chính + kiểm tra bổ sung)

### A. Kịch bản V1 → V2 trên Google Chrome thực (CDP + Ngắt mạng cả Page & Service Worker)

| # | Kịch bản kiểm thử | Kết quả | Bằng chứng quan sát thực tế |
|---|---|---|---|
| 1 | V1 được cài đặt và hoạt động online | **PASS** | `ver: "v1"`, `js: "js-v1"`, `waiting: "waiting:none"`, `caches: "caches:mylife-app-shell-v1"` |
| 2 | V2 được phát hiện và nằm ở trạng thái `waiting` (origin chuyển V2 & bỏ asset V1) | **PASS** | `ver: "v1"`, `waiting: "waiting:ready"`, tồn tại cả `mylife-app-shell-v1,mylife-app-shell-v2` |
| 3 | Người dùng tiếp tục sử dụng V1 (tải lại online khi V2 `waiting`) | **PASS** | Giữ nguyên `ver: "v1"`, `js: "js-v1"`, `waiting: "waiting:ready"`, 0 lỗi 404 |
| 4 | Ngắt mạng cả Page & Service Worker khi V2 đang `waiting` | **PASS** | `online: "offline"`, `waiting: "waiting:ready"`, hai cache V1 & V2 còn nguyên |
| 5 | Reload trang khi offline (`Page.reload`) | **PASS** | Trang reload thành công offline: `ver: "v1"`, `js: "js-v1"` |
| 6 | HTML và JS/CSS của V1 tải đúng, không trộn asset V2 | **PASS** | Hiển thị đúng giao diện + style V1 (`dist-offline-reload.png`, `v1-offline-while-v2-waiting.png`), 0 asset V2 lẫn vào V1 |
| 7 | Kết nối mạng trở lại | **PASS** | `online` listener chuyển `online-state` sang `"online"` |
| 8 | Người dùng chủ động bấm cập nhật (bấm đúp nhanh 2 lần) | **PASS** | `applyRes: { callsText: "1", disabledAfter: true }` — chỉ gửi `SKIP_WAITING` đúng 1 lần |
| 9 | V2 active và mở lại ứng dụng bình thường (online & offline) | **PASS** | `ver: "v2"`, `js: "js-v2"`, `waiting: "waiting:none"`, mở lại cả online lẫn offline đều OK |
| 10 | Không có 404, reload loop hoặc lỗi console | **PASS** | `httpErrors: []`, `consoleErrors: []`, `bootCount: 1` |
| 11 | Cache cũ được dọn đúng thời điểm, giữ nguyên cache đang dùng | **PASS** | V1 cache giữ nguyên suốt kịch bản 2–6; chỉ bị xóa khi V2 `activate`, còn lại duy nhất `mylife-app-shell-v2` |

### B. Kiểm tra bổ sung & Bộ kiểm tra sau chỉnh sửa cuối cùng

| Hạng mục | Kết quả | Chi tiết |
|---|---|---|
| Manifest, SW scope (`/`), `start_url` (`/`) & icon built | **PASS** | `distSwInfo.scope = "http://127.0.0.1:4176/"`, 4 icon khớp `PRECACHE` và tồn tại trong `dist/icons/` |
| Đường dẫn asset hashed trong `dist/index.html` khớp `CacheStorage` | **PASS** | `/assets/index-B6AjFdsW.js` và `/assets/index-DeVEquXP.css` khớp chính xác 100% |
| Hành vi khi thiếu cache App Shell | **PASS** | Chrome CDP offline `fetch('/')` trả HTTP `503` (`"MyLife ngoại tuyến; App Shell chưa được lưu."`), phục hồi khi online; VM test xác nhận không ghi đè cache khi fallback online |
| `pwaService` offline → online & `applyPendingServiceWorkerUpdate` | **PASS** | Verified trong `tests/phase5-3-pwa-readiness.test.ts` |
| `npm run build` (`tsc -b && vite build`) | **PASS** | Build sạch (`dist/assets/index-B6AjFdsW.js`, `dist/assets/index-DeVEquXP.css`, `dist/sw.js`) |
| `npm test` (`vitest run`) | **PASS** | **3 test files, 18/18 tests passed** (`phase4-independent.test.ts`: 13, `phase5-2-sw-safety.test.ts`: 2, `phase5-3-pwa-readiness.test.ts`: 3) |
| ESLint (`vite.config.ts`, `pwaService.ts`, 3 file test) | **PASS** | **0 errors, 0 warnings** |
| Production Bundle & Snapshot/Reports Integrity | **PASS** | `BUNDLE_ISOLATION_OK`, `SNAPSHOT_AND_REPORTS_OK` |
| Kiểm thử trên iPhone Safari thật (Home Screen standalone thực tế) | **NOT RUN** | Cần thiết bị iPhone thật truy cập HTTPS sau khi người dùng/ChatGPT quyết định phát hành |

---

## 3. Bằng chứng kiểm thử (Ảnh chụp Google Chrome thực)

- Tải lại `dist/` khi Chrome ngắt mạng hoàn toàn (Page + SW): [dist-offline-reload.png](file:///d:/MyLife/reports/phase5.3-ui/dist-offline-reload.png)
- Tải lại V1 offline trong khi V2 đang `waiting`: [v1-offline-while-v2-waiting.png](file:///d:/MyLife/reports/phase5.3-ui/v1-offline-while-v2-waiting.png)
- V2 đã `activate` và dọn sạch cache V1: [v2-active-chrome.png](file:///d:/MyLife/reports/phase5.3-ui/v2-active-chrome.png)

---

## 4. File đã thay đổi và lý do

- **Không sửa thêm mã nguồn ứng dụng (`src/`, `vite.config.ts`, `index.html`)** vì triển khai Phase 5.2 vượt qua toàn bộ kiểm chứng Chrome CDP offline & V1 → V2 mà không phát sinh lỗi nào.
- **Tạo mới:**
  - `tests/phase5-3-pwa-readiness.test.ts` — Bổ sung kiểm tra tự động manifest/scope/start_url, khớp asset hashed trong `dist/index.html` với `dist/sw.js`, phản ứng sự kiện `offline`/`online` của `pwaService.ts`, và kịch bản thiếu cache App Shell (`503` offline / phục hồi online không làm bẩn cache).
  - `reports/phase5.3-implementation.md` — Báo cáo kiểm chứng Phase 5.3.
  - `reports/phase5.3-ui/{dist-offline-reload,v1-offline-while-v2-waiting,v2-active-chrome}.png` — Ảnh chụp màn hình từ phiên kiểm chứng Google Chrome CDP.

---

## 5. Rủi ro còn tồn tại & Xác nhận an toàn

1. **Giới hạn thiết bị thật (`NOT RUN`):** Các kiểm chứng trên chạy trên Google Chrome desktop mô phỏng `390×844` qua CDP; hành vi riêng của WebKit/Safari iOS Home Screen (đặc biệt chu kỳ thu hồi bộ nhớ iOS khi ở chế độ Standalone và lúc mở lại từ Home Screen sau khi deploy Netlify mới) cần được kiểm thử thủ công trên iPhone sau bước phát hành.
2. **Xác nhận an toàn:** Không chạy deploy Netlify, không thay đổi cấu hình production, không xóa hay đụng `localStorage`/`IndexedDB`/dữ liệu người dùng, không tạo Vault thật, và vẫn giữ nguyên toàn bộ snapshot Phase 4 và báo cáo Phase 4–5.2.

---

## 6. Đề xuất bước tiếp theo

Trình bày báo cáo Phase 5, 5.1, 5.2 và 5.3 để ChatGPT và người dùng nghiệm thu bản local hoàn chỉnh trước khi thực hiện bước phát hành có kiểm soát lên Netlify (kèm hướng dẫn kiểm tra lần mở PWA đầu tiên/cập nhật trên iPhone thật với nút `"Cập nhật ngay"` và xác nhận dữ liệu Vault cũ mở khóa bình thường).

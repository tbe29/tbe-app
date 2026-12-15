# MyLife — Báo cáo triển khai Phase 5.2 (Service Worker Cache Safety)

**Ngày hoàn thành:** 2026-12-11
**Trạng thái:** Hoàn tất sửa lỗi, kiểm thử đơn vị + thực thi `dist/sw.js` qua VM và kiểm thử nâng cấp V1 → V2 trên Chromium cô lập. **Không deploy production**, **không chạm Vault/IndexedDB thật**.

---

## 1. Bước 1 — Kết quả Audit chính xác

### Kiến trúc Service Worker thực tế (`vite.config.ts` / `dist/sw.js`)
- Dự án **không** sử dụng Workbox hay `vite-plugin-pwa`; toàn bộ Service Worker được sinh tự động bởi plugin nội bộ `myLifePwaPlugin()` trong [vite.config.ts](file:///d:/MyLife/vite.config.ts).
- Tên cache được gắn phiên bản theo build: `CACHE = 'mylife-app-shell-' + VERSION` (ví dụ `mylife-app-shell-mxioaw7l-1g`).
- Mảng `PRECACHE` liệt kê chính xác toàn bộ vỏ ứng dụng tương ứng một build: `/`, `/index.html`, `/manifest.webmanifest`, `/favicon.svg`, `/icons/icon.svg`, `/icons/apple-touch-icon.png`, `/icons/icon-192.png`, `/icons/icon-512.png`, cùng bundle hashed `/assets/index-*.js` và `/assets/index-*.css` khớp với thẻ `<script>`/`<link>` trong [dist/index.html](file:///d:/MyLife/dist/index.html).
- Trong `install`: fetch `{ cache: 'reload' }` từng URL của `PRECACHE` và đưa vào `CACHE`; chỉ gọi `skipWaiting()` nếu `!self.registration.active` (lần cài đặt đầu tiên). Khi nâng cấp lên V2, `self.registration.active` là V1 nên V2 dừng ở trạng thái `waiting`.
- Trong `activate`: chạy `pruneOutdatedCaches()` (xóa mọi cache `mylife-app-shell-*` khác `CACHE` hiện tại) trước rồi mới gọi `self.clients.claim()`.
- Phía ứng dụng ([pwaService.ts](file:///d:/MyLife/src/services/pwa/pwaService.ts)): đăng ký `/sw.js` với `{ scope: '/', updateViaCache: 'none' }`, phát hiện `waiting` worker để bật `updateAvailable = true`, và chỉ gửi `SKIP_WAITING` + đặt `reloadAfterControllerChange = true` khi người dùng chủ động bấm cập nhật.

### Nguy cơ đã xác nhận vs. Nguy cơ giả thuyết

| Phân loại | Mô tả chi tiết | Trạng thái |
|---|---|---|
| **Nguy cơ ĐÃ XÁC NHẬN** | Trước Phase 5.2, nhánh `isNavigation` trong `fetch` dùng **Network-First**: `fetch(request)` rồi thực thi `await cache.put("/", response.clone()); await cache.put("/index.html", response.clone())` ngay vào `CACHE` của Service Worker **V1** đang kiểm soát. Khi V2 vừa triển khai (đang `waiting` hoặc V1 chưa cập nhật) mà người dùng mở/tải lại `/` lúc online: (1) V1 ghi đè `index.html` của V2 vào `mylife-app-shell-v1`; (2) Nếu mất mạng ngay sau khi tải HTML V2 (trước khi tải kịp `/assets/index-V2.js`/`.css`) hoặc bấm reload khi V2 vẫn chưa active, V1 phục vụ HTML V2 từ cache nhưng **thiếu JS/CSS hashed của V2** → ứng dụng lỗi trắng trang khi ngoại tuyến; (3) V1 giữ hỗn hợp HTML/asset V2 trong cache V1 dù `controller` vẫn là V1. | **Đã khắc phục hoàn toàn** |
| **Nguy cơ ĐÃ XÁC NHẬN (nhỏ)** | Nhánh asset tĩnh (`fetch(request)` khi miss cache) trong `dist/sw.js` chưa có `try/catch`: nếu lỡ yêu cầu một asset chưa precache khi ngoại tuyến, `event.respondWith` bị reject unhandled thay vì trả response `503` rõ ràng. | **Đã khắc phục hoàn toàn** |
| **Nguy cơ GIẢ THUYẾT (không xảy ra thực tế nếu user chưa mất mạng giữa chừng, hoặc không gây vòng lặp)** | Tự động lặp reload khi `controllerchange` phát ra nhiều lần: qua kiểm tra thực tế `pwaService.ts`, cờ `reloadAfterControllerChange` chỉ bật khi người dùng bấm nút và reset thành `false` trước `window.location.reload()`; đồng thời bổ sung dọn `waitingWorker = null` trên `controllerchange` và guard `worker.state === 'redundant'` để loại trừ triệt để trạng thái kẹt. | **Đã kiểm chứng an toàn** |

---

## 2. Bước 2 — Giải pháp đã chọn và triển khai

So sánh hai phương án nhỏ:
- *Phương án A:* Tiếp tục Network-First khi không có `waiting`, chỉ chặn `cache.put` khi `registration.waiting` tồn tại. Nhược điểm: ngay sau deploy nhưng trước khi SW V2 `install` xong (`installing` hoặc trước khi trình duyệt kịp nhận ra V2), `registration.waiting` vẫn là `null` → cửa sổ race condition ghi đè HTML V2 vào cache V1 vẫn tồn tại.
- *Phương án B (ĐÃ CHỌN — nhỏ nhất, loại bỏ 100% lệch phiên bản):* **App Shell Cache-First (Precache-First) nhất quán theo từng version `CACHE`**:
  1. Trong [vite.config.ts](file:///d:/MyLife/vite.config.ts) (`export function buildServiceWorkerSource`):
     - Với `isNavigation`: đọc trực tiếp `await cache.match('/index.html') || await cache.match('/')` từ `CACHE` của chính version đang active. **Không bao giờ** ghi đè HTML mới từ mạng vào `CACHE` đang hoạt động ngoài `install`.
     - Chỉ khi `CACHE` trống (ví dụ CacheStorage bị xóa thủ công dù SW vẫn còn) mới fallback sang `fetch(request)` online (không ghi vào cache cũ) hoặc trả `503` tiếng Việt khi ngoại tuyến.
     - Với asset tĩnh khác không có trong cache: bọc `fetch(request)` trong `try/catch`, trả `503` sạch nếu mất mạng.
  2. Việc phát hiện V2 vẫn được đảm bảo theo chuẩn trình duyệt: browser luôn bypass HTTP cache khi kiểm tra `/sw.js` (`updateViaCache: 'none'`, bị loại khỏi `allowed()` trong SW), cộng thêm cơ chế chủ động `checkForServiceWorkerUpdate()` trên sự kiện `online` và `visibilitychange` trong [pwaService.ts](file:///d:/MyLife/src/services/pwa/pwaService.ts). Khi V2 cài xong vào cache riêng `mylife-app-shell-v2`, V2 ở trạng thái `waiting` và hiện banner `"Có phiên bản MyLife mới — Cập nhật ngay"` mà không tự reload làm mất dữ liệu đang nhập.
  3. Bổ sung reset `waitingWorker = null` trong `controllerchange` và kiểm tra `worker.state === 'redundant'` trong `applyPendingServiceWorkerUpdate()` ở [pwaService.ts](file:///d:/MyLife/src/services/pwa/pwaService.ts).

---

## 3. File tạo mới và chỉnh sửa

- **Chỉnh sửa:**
  - `vite.config.ts` (`export buildServiceWorkerSource`, chuyển navigation sang Cache-First nguyên tử, thêm fallback `503` cho asset fetch offline)
  - `src/services/pwa/pwaService.ts` (reset `waitingWorker = null` khi `controllerchange`, kiểm tra `worker.state === 'redundant'`)
- **Tạo mới:**
  - `tests/phase5-2-sw-safety.test.ts` (kiểm thử toàn bộ vòng đời V1 → V2 trên VM thực thi `buildServiceWorkerSource` và kiểm thử trực tiếp file `dist/sw.js` đã build)
  - `reports/phase5.2-implementation.md`
  - `reports/phase5.2-ui/v1-ready.png`
  - `reports/phase5.2-ui/v2-active.png`

---

## 4. Kết quả kiểm thử 10 kịch bản & Bộ kiểm tra kỹ thuật

### A. Thực thi trong Vitest (`tests/phase5-2-sw-safety.test.ts` — chạy code thật từ `buildServiceWorkerSource` & `dist/sw.js`)

| # | Kịch bản kiểm thử | Vitest SW VM | Chromium Live V1→V2 (`http://127.0.0.1:4177`) | Ghi chú |
|---|---|---|---|---|
| 1 | V1 online, không có update | **PASS** | **PASS** | `#app-version: v1`, `mylife-app-shell-v1`, 0 reload thừa |
| 2 | V2 được phát hiện và đang `waiting` | **PASS** | **PASS** | `#sw-waiting: waiting:ready`, tồn tại cả `v1` & `v2` cache |
| 3 | Người dùng vẫn đang dùng V1 (tải lại online khi V2 `waiting`, origin đã xóa asset V1) | **PASS** | **PASS** | Vẫn giữ `#app-version: v1`, lấy HTML/JS/CSS V1 từ cache V1, 0 lỗi 404 |
| 4 | Mất mạng khi V2 đang `waiting` | **PASS** | **BLOCKED** | `webview_browser` không hỗ trợ `context.setOffline()`; đã chứng minh trên VM chạy `dist/sw.js` |
| 5 | Reload khi offline (phục vụ V1 nguyên tử) | **PASS** | **BLOCKED** | Như trên (`webview_browser` giới hạn `setOffline()`); trên VM trả `200` cho HTML/JS/CSS V1 đúng hash |
| 6 | Người dùng chấp nhận cập nhật khi online (`SKIP_WAITING`) | **PASS** | **PASS** | `controllerchange` đơn lần, cache V1 bị dọn sạch |
| 7 | Mở lại ứng dụng sau khi V2 active | **PASS** | **PASS** | Tải lại cho kết quả `#app-version: v2`, `caches:mylife-app-shell-v2` |
| 8 | Không còn asset hash bị thiếu | **PASS** | **PASS** | 0 HTTP 404 trong toàn bộ các bước & khớp `PRECACHE` của `dist/index.html` |
| 9 | Không có vòng lặp reload | **PASS** | **PASS** | Chỉ reload đúng 1 lần khi chấp nhận V2; tải lại sau đó đúng 3 request |
| 10 | Không có lỗi console | **PASS** | **PASS** | 0 console errors & 0 unhandled exceptions |

### B. Bộ kiểm tra sau chỉnh sửa cuối cùng

| Kiểm tra | Kết quả | Chi tiết |
|---|---|---|
| `npm test` (`vitest run`) | **PASS** | **2 test files, 15/15 tests passed** (`phase4-independent.test.ts`: 13/13; `phase5-2-sw-safety.test.ts`: 2/2) |
| `npm run build` (`tsc -b && vite build`) | **PASS** | TypeScript + Vite build sạch (`dist/assets/index-B6AjFdsW.js` `429.32 kB`, `dist/assets/index-DeVEquXP.css` `45.26 kB`, `dist/sw.js` `3.33 kB`) |
| ESLint (`vite.config.ts`, `src/services/pwa/pwaService.ts`, `tests/phase5-2-sw-safety.test.ts`) | **PASS** | **0 errors, 0 warnings** |
| Production Bundle & Snapshot Isolation | **PASS** | `BUNDLE_ISOLATION_OK`, `SNAPSHOT_REPORTS_INTACT_OK` |

---

## 5. Giới hạn còn lại

1. **Offline Chromium thực thụ trong sandbox (`BLOCKED` tại Kịch bản 4 & 5 phía Chromium):** `webview_browser` chưa hỗ trợ ngắt mạng (`context.setOffline()`). Hành vi offline khi V2 đang `waiting` đã được chứng minh chặt chẽ bằng trình thực thi VM Service Worker trên chính source sinh bởi `vite.config.ts` và file `dist/sw.js` đã build, và có thể kiểm chứng thủ công ngay trong DevTools Offline hoặc iPhone Airplane Mode sau khi bản build được duyệt triển khai.
2. **Triển khai thực tế giữa 2 bản trên Netlify:** Hiện chưa deploy production theo quy định an toàn; sau khi duyệt deploy, người dùng có thể xác minh banner cập nhật thực tế khi mở PWA đã cài trên iPhone.

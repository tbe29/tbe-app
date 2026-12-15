# AI-4.10.1 — Browser Test Environment Recovery & Live UI Acceptance Report

**Trạng thái:** **PASS (Local UI + Full Automated Verification)**  
**Ngày hoàn tất:** 2026-12-13  
**Phạm vi:** Local-only (`D:\MyLife`). Không deploy Netlify, không thay đổi Vault encryption/Backup format/IndexedDB schema/Google OAuth, không dùng dữ liệu cá nhân thật, không phát sinh chi phí (`0 VND`).

---

## 1. Môi trường trình duyệt đã phát hiện & khôi phục

| Thành phần | Trạng thái quan sát | Ghi chú cách cô lập |
| --- | --- | --- |
| Google Chrome binary | Có sẵn: `C:\Program Files\Google\Chrome\Application\chrome.exe` (`Chrome/158.0.8127.108`) | Dùng để điều khiển trực tiếp qua Chrome DevTools Protocol (CDP) trên WebSocket thuần của Node.js (`v26.13.0`) |
| Microsoft Edge binary | Có sẵn: `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` (`159.0.4402.55`) | Không cần dùng vì Chrome `158.0.8127.108` chạy ổn định |
| `playwright` / profile Chrome cá nhân | `node_modules\playwright` = `False`; `DevToolsActivePort` mặc định = `False` | Không cài thêm npm package mới vào `package.json`; không đụng profile Chrome mặc định |
| Cách thiết lập cô lập | `chrome.exe --headless=new --remote-debugging-address=127.0.0.1 --remote-debugging-port=9235 --user-data-dir=<temp>` | Chỉ bind `127.0.0.1`, tách riêng `--user-data-dir` tạm thời và xóa sau mỗi lần chạy |
| Origin kiểm thử local | `http://127.0.0.1:4199/` (`vite preview` cho `dist/`) và `http://127.0.0.1:4198/?questFixture=1` (`vite --mode phase4-test`) | Hai server đã được tắt sạch qua `manage_task` trước khi kết thúc (`0` background task còn chạy) |

---

## 2. Lỗi UI thực tế được phát hiện & sửa gọn trong quá trình chạy Chrome thật

### Bug 1 — `SettingsSection.tsx`: Nút `"Thử tải lại"` không tải lại được module sau lỗi dynamic import
- **Nguyên nhân gốc:** Các panel dùng `React.lazy(...)` tạo singleton ở cấp module nên Promise bị reject được React cache vĩnh viễn dù bấm `"Thử tải lại"`.
- **Khắc phục tối thiểu ([SettingsSection.tsx](file:///D:/MyLife/src/features/settings/SettingsSection.tsx#L26-L60)):** Thay bằng `LAZY_PANEL_LOADERS` và `lazyPanelCache` thông qua `getLazyPanel(activeModule, moduleRetryNonce)` (key `${id}:${retryNonce}`), giúp `"Thử tải lại"` khởi tạo lại dynamic import khi `retryNonce` tăng.
- **Xác minh thực tế trên Chrome:** Dùng CDP `Fetch.enable` + `Fetch.failRequest` trên chunk `GoalSection` (`*GoalSection*`) -> `SettingsModuleErrorBoundary` hiển thị `"Không thể mở mục này."` -> bỏ chặn mạng và bấm `"Thử tải lại"` -> `GoalSection` tải lại và hiển thị thành công.

### Bug 2 — `QuestApprovalSection.tsx`: `previewQuestIntelligencePipeline` thiếu `expectedGeneration` nên fail thầm lặng khi mở Đề xuất Quest
- **Nguyên nhân gốc:** `reloadAll()` và `useEffect()` gọi `previewQuestIntelligencePipeline({ vaultKey, repository }).catch(() => null)` nhưng thiếu `expectedGeneration` (yêu cầu từ Phase 6.13 tại `loadPermittedQuestVaultContext`). Do `.catch(() => null)` nuốt lỗi, khung *"Phân tích tiến độ & Gợi ý Quest"* bị ẩn hoàn toàn dù đã có Study Note.
- **Khắc phục tối thiểu ([QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx#L152-L202)):** Truyền `expectedGeneration: capturedGeneration` khi `typeof capturedGeneration === 'number'` ở cả `reloadAll()` và `useEffect()`.
- **Regression test bổ sung ([phase-ai4.10-ux-acceptance.test.ts](file:///D:/MyLife/tests/phase-ai4.10-ux-acceptance.test.ts#L54-L79)):** Thêm test tích hợp `previewQuestIntelligencePipeline` với Vault mới và 1 Study Note trên `EncryptedRepository` (`fake-indexeddb`).

---

## 3. Kết quả kiểm thử UI thực tế trên Chrome CDP (`11/11` luồng PASS, `0` console error, `0` unexpected failed request)

Script tự động tạm ở artifact scratch (`run_ai410_cdp.mjs`) thực thi trực tiếp trên Chrome `158.0.8127.108` đã PASS toàn bộ `11/11` hạng mục với `consoleErrors: []` và `failedRequests: []`:

| Nhóm kiểm thử | Kết quả | Thao tác thực tế & bằng chứng quan sát |
| --- | --- | --- |
| **PWA SW Activation (`dist/`)** | **PASS** | `navigator.serviceWorker.ready` active tại `http://127.0.0.1:4199/`, cache key `mylife-app-shell-mxlaty07-i4` |
| **Prod UI excludes DevSelfTestsSection** | **PASS** | Vào `Cài đặt > Hệ thống` trên bản `dist/`, xác nhận không có `'Tự kiểm thử (DEV)'` |
| **Finance: Direct-Income & Wallet Flows** | **PASS** | Khởi tạo Living `500.000` -> `+200.000` Living (mặc định `aria-pressed="true"`) -> `+100.000` Direct Savings (`Thu nhập · Ví tiết kiệm`) -> thử chi `800.000` bị từ chối (`Không đủ tiền sinh hoạt`) -> chi `-150.000` -> chuyển ví `50.000` => **Living `500.000`, Savings `150.000`**, tuần Living chỉ ghi thu `200.000` |
| **Analytics: Direct Savings Parity** | **PASS** | `Phân tích cá nhân` hiển thị Tổng thu `300.000` (`2 khoản`), Chi `150.000`, Chuyển ví `50.000` tách bạch |
| **Settings: Lazy ErrorBoundary + Retry** | **PASS** | Chặn tải `GoalSection` qua CDP Fetch -> hiển thị fallback `"Không thể mở mục này."` -> bấm `"Thử tải lại"` khôi phục `GoalSection` |
| **Settings: Lazy Module Switching & Reload** | **PASS** | Chuyển mượt qua `Mục tiêu`, `Công việc`, `Thói quen`, `Nhật ký cá nhân`, `Trạng thái ứng dụng` (`PWA & Hỗ trợ ngoại tuyến`); khóa/mở khóa Vault và mở lại `Tài chính` không nháy màn hình `"Bắt đầu Ví sinh hoạt"` |
| **Quest/RPG: Preview -> Create -> Accept -> Start -> Complete + Reload** | **PASS** | Tạo Study Note -> mở `"Phân tích tiến độ & Gợi ý Quest"` -> `"Tạo 1 đề xuất phù hợp"` (`1 chờ duyệt`) -> `Chấp nhận` -> `Bắt đầu Quest` -> tick tiêu chí -> `Hoàn thành Quest` -> `Cấp 1 · 60 XP (60/100 lên cấp) Study Lv.2 · TFT Lv.1 · Life Lv.1`; reload + mở khóa lại: **XP giữ nguyên `60 XP`** |
| **Quest/RPG: `PROFILE_MISSING` & `PROFILE_INVALID` Recovery** | **PASS** | Xóa `[1, 'rpg_profile_v1']` trong `mylife_db` -> hiện nút `"Đồng bộ RPG từ XP Ledger"` và khôi phục thành công; làm hỏng ciphertext `rpg_profile_v1` thành `'AAAA_CORRUPTED_BASE64'` -> hiện cảnh báo đỏ `"Bản ghi RPG Profile hiện có bị hỏng hoặc sai cấu trúc..."` **không tự ghi đè**, bấm `"Khôi phục RPG Profile từ XP Ledger"` khôi phục sạch |
| **PWA Offline Reload (`dist/sw.js`)** | **PASS** | Bật `Network.emulateNetworkConditions({ offline: true })` cho cả Page & Service Worker -> reload -> mở khóa Vault -> vào Home thấy banner `Ngoại tuyến` và số dư `500.000₫` bình thường |
| **Responsive iPhone (`375×667`, `390×844`, `393×852`, `430×932`)** | **PASS** | Kiểm tra trên Home & Finance ở cả 4 kích thước: `scrollWidth === innerWidth` (`0px` tràn ngang), `.bottom-nav` hiển thị `>= 44px`, toàn bộ nút Finance không bị cắt/nhỏ hơn `44px`; kiểm tra trực quan PNG xác nhận bố cục gọn, dễ đọc |
| **Quest: 3 Proposals Reject + Duplicate-Safe Accept -> Task Link (`4198/?questFixture=1`)** | **PASS** | `3 chờ duyệt` -> `Từ chối` + `Xác nhận từ chối` -> `2 chờ duyệt` -> click đúp nhanh `Chấp nhận` -> chỉ tạo **1** Quest đang làm (`1 chờ duyệt`, `1 đang làm`) và **đúng 1** Task liên kết `'Phân tích 2 trận xoay bài cấp 8 trên bàn đấu TFT'` trong `Công việc` |

### Danh sách ảnh chụp màn hình bằng chứng (`D:\MyLife\reports\phase-ai4.10.1-ui\`)
- `01-home-unlocked-390x844.png`
- `02-finance-setup-390x844.png`
- `03-finance-direct-savings-390x844.png`
- `04-settings-error-boundary-390x844.png`
- `05-quest-rpg-completed-390x844.png`
- `06-rpg-profile-invalid-390x844.png`
- `07-finance-375x667.png`
- `07-finance-430x932.png`
- `08-quest-3seeded-390x844.png`

---

## 4. Kết quả kiểm tra tự động sau chỉnh sửa cuối cùng

| Kiểm tra | Lệnh thực thi | Kết quả |
| --- | --- | --- |
| ESLint | `npm.cmd run lint` (tại `D:\MyLife`) | **PASS** (`0` lỗi, `0` cảnh báo) |
| TypeScript | `npx.cmd tsc -b` (tại `D:\MyLife`) | **PASS** |
| Production Build | `npm.cmd run build` (tại `D:\MyLife`) | **PASS** (`85 modules`, `dist/sw.js` `3.96 kB`, `dist/assets/index-D51Ob6j8.js` `348.37 kB` / `99.99 kB` gzip) |
| Bundle Isolation | `Select-String -Path 'dist\assets\*.js' -Pattern 'Phase4TestVaultProvider\|IN_MEMORY_PHASE4\|phase4-test\|DevSelfTestsSection'` | **PASS** (`0` match) |
| Full Root Test Suite | `npm.cmd test` (tại `D:\MyLife`) | **PASS** (`25` file test / `136` test cases pass, `40.81s`) |
| AI Gateway Checks | `npm.cmd run typecheck; npm.cmd test` (tại `D:\MyLife\ai-gateway`) | **PASS** (`tsc --noEmit` clean; `7` file test / `34` test cases pass, `72.70s`) |

---

## 5. File thay đổi & Tuân thủ giới hạn an toàn

- **File mã nguồn/test được sửa ở AI-4.10.1:**
  - [SettingsSection.tsx](file:///D:/MyLife/src/features/settings/SettingsSection.tsx) (cơ chế `lazyPanelCache` cho phép retry tải lại module)
  - [QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx) (truyền `expectedGeneration` vào `previewQuestIntelligencePipeline`)
  - [phase-ai4.10-ux-acceptance.test.ts](file:///D:/MyLife/tests/phase-ai4.10-ux-acceptance.test.ts) (thêm test `previewQuestIntelligencePipeline` với Study Note)
  - [AI-4.10.1-BROWSER-RECOVERY-REPORT.md](file:///D:/MyLife/docs/AI-4.10.1-BROWSER-RECOVERY-REPORT.md) (báo cáo này)
- **Tuân thủ an toàn:** Không cài thêm dependency vào `package.json`, không mở cổng mạng ngoài `127.0.0.1`, không dùng profile Chrome cá nhân hay Vault thật, không deploy Netlify, không gọi Gemini/Cloud, chi phí `0 VND`.

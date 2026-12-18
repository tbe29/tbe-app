# BÁO CÁO TRIỂN KHAI KHẮC PHỤC BẢO MẬT — MYLIFE AI-6.14.2

**Dự án:** `D:\MyLife` · **Nhánh:** `fix/ai-6.14.1` · **Baseline commit:** `e6cdae7` (`chore: establish initial MyLife baseline`)  
**Phạm vi:** Triển khai local-only xử lý 5 phát hiện mức `MEDIUM` (`M-1` đến `M-5`) từ báo cáo kiểm toán độc lập AI-6.14.1, bổ sung bộ kiểm thử đối kháng D1 và xác minh toàn bộ.

---

## 1. Tóm tắt điều hành & Kết luận cuối cùng

**Kết luận:** **PASS WITH CONDITIONS** *(Đạt có điều kiện đối với local synthetic sandbox; M-1 vẫn là điểm nghẽn kiến trúc trước khi mở khóa bất kỳ đường chạy trả phí nào).*

- **Đã khắc phục triệt để và chứng minh bằng test đối kháng (`M-2`, `M-3`, `M-4`, `M-5`):**
  - **M-2:** Loại bỏ hoàn toàn 4 truy vấn `SELECT` rời trước `db.batch(...)` trong `deleteCloudWorkspacePreservingMonthlyBudget`; chuyển tổng hợp `budget_month_counters` và `budget_day_counters` vào cùng transaction D1 với thao tác xóa và gắn điều kiện `EXISTS (SELECT 1 FROM budget_reservations ...)` trong batch quyết toán `settleBudgetReservation` để không mất và không ghi đúp chi phí khi xảy ra đua lệnh.
  - **M-3:** Thống nhất định nghĩa **1 logical job = 1 `job_id` duy nhất** (`COUNT(DISTINCT COALESCE(job_id, usage_id))`), vá lỗ hổng bỏ sót job Orchestrator (`attempt_count = 1`) do lọc nhầm `attempt_no = 0`, đồng thời chuyển kiểm tra `25 jobs/ngày` và `300 jobs/tháng` vào thẳng điều kiện SQL nguyên tử `INSERT ... SELECT ... WHERE ...` của `reserveBudgetAtomic`.
  - **M-4:** Tăng cường hậu kiểm trần `500 VND/request` trong `reconcileAndSettleGatewayUsage`, bỏ giới hạn cắt `1_000_000` token gây đếm thiếu, fail-closed với token/giá hỏng hoặc khi chi phí thực tế `> 500 VND` (ghi nhận đủ chi phí thực tế vào `usage_ledger`, tự động bật `agent_state '*' = 'emergency_stop'`, khóa `budget_policies.paid_api_locked = 1` và ghi `security_audit_logs`).
  - **M-5:** Bắt buộc toàn bộ các đường đọc `budget_policies` — gồm `reclaimExpiredLeases` và `scheduleRetryForClaimedJob` — đi qua cùng hàm xác thực/kẹp `sanitizeAndClampBudgetPolicy` / `resolveValidatedMaxRetriesFromPolicyRow` / `validateAndClampRetryLimit` (`max_retries_per_job <= 2`, từ chối số âm, `NaN`, `Infinity`, và số thập phân như `1.5`).
- **Trạng thái `M-1`:** Tiếp tục được đánh dấu **OPEN / UNRESOLVED ARCHITECTURAL BLOCKER FOR PAID LIVE** theo nguyên tắc kiến trúc an toàn (chi tiết ở mục 3): client HTTP không thể giả mạo `user_id`, nhưng hạ tầng D1 hiện chưa có thực thể định danh chủ sở hữu cấp trên do máy chủ xác thực để gắn trần tài khoản qua lại giữa các `user_id` khác nhau, nên **paid execution tiếp tục bị khóa cứng**.

---

## 2. Nguyên nhân gốc & Biện pháp khắc phục M-2 đến M-5

| Mã | Nguyên nhân gốc (Root Cause) | Biện pháp khắc phục đã triển khai | Vị trí mã nguồn |
|---|---|---|---|
| **M-2** | `deleteCloudWorkspacePreservingMonthlyBudget` chạy 4 câu `SELECT` riêng lẻ trước `db.batch(...)`, tạo cửa sổ TOCTOU khiến `reserveBudgetAtomic` hoặc `settleBudgetReservation` xen ngang mất dữ liệu; ngoài ra `settleBudgetReservation` có thể ghi đúp sau khi workspace bị xóa giữa chừng. | Gom tổng hợp `budget_month_counters` và `budget_day_counters` bằng SQL `INSERT ... SELECT ... UNION ALL ... ON CONFLICT DO UPDATE` vào chính `db.batch(...)` ngay trước các lệnh `DELETE`; chuyển `settleBudgetReservation` sang `db.batch(...)` có điều kiện `WHERE EXISTS (SELECT 1 FROM budget_reservations ...)`. | [workspaceStore.ts](file:///D:/MyLife/ai-gateway/src/workspace/workspaceStore.ts#L840-L980), [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L675-L725) |
| **M-3** | `costGovernor.ts` lọc `WHERE attempt_no = 0` (lệch với `orchestrator.ts` vốn bắt đầu từ `attempt_count = 1`, đồng thời bỏ qua retry nếu lần 0 chưa settle); `workspaceStore.ts` lại dùng `COUNT(*)` (đếm cả retry thành nhiều lượt); `reserveBudgetAtomic` kiểm đếm ngày/tháng sau `INSERT`. | Chuẩn hóa thống nhất ở mọi nơi thành `COUNT(DISTINCT COALESCE(job_id, usage_id))` (`reserveBudgetAtomic`, `getUsageSummaryForUser`, `deleteCloudWorkspacePreservingMonthlyBudget`); đưa kiểm tra `25/ngày` & `300/tháng` vào thẳng điều kiện `WHERE` của `INSERT INTO budget_reservations ... SELECT ...`. | [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L480-L665), [workspaceStore.ts](file:///D:/MyLife/ai-gateway/src/workspace/workspaceStore.ts#L855-L935) |
| **M-4** | `reconcileAndSettleGatewayUsage` cắt `Math.min(1_000_000, ...)` cho token, lặng lẽ thay bằng `estimatedReserveVnd` khi lỗi định giá, và không đối chiếu trần `500 VND/request` ở pha settle; `computeWorstCaseGatewayReservationVnd` dùng `Math.floor` và `prepareAndReserveGatewayExecution` thiếu kiểm tra cận trên rõ ràng trước lúc gọi. | Dùng `Math.ceil` ở dự toán cận trên và chặn `estimatedReserveVnd > maxCostPerRequestVnd (500)` trước khi gọi provider. Khi settle: bỏ cắt `1_000_000`, tính chính xác chi phí thực tế, không thay bằng reservation nhỏ hơn; nếu `> 500 VND`, token hỏng hoặc thiếu/sai pricing -> ghi sổ kế toán thực tế/bảo thủ, bật `emergency_stop` (`'*'`), đặt `paid_api_locked = 1`, ghi audit log, trả kết quả vi phạm rõ ràng để `jobRunner`/`orchestrator` dừng commit. | [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L118-L148), [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts#L365-L580), [jobRunner.ts](file:///D:/MyLife/ai-gateway/src/agent/jobRunner.ts#L565-L625), [orchestrator.ts](file:///D:/MyLife/ai-gateway/src/agent/orchestrator.ts#L962-L1010) |
| **M-5** | `reclaimExpiredLeases` truy vấn trực tiếp `max_retries_per_job` không qua sanitizer; `requireFiniteNonNeg` trong `sanitizeAndClampBudgetPolicy` dùng `Math.floor` thay vì từ chối số thập phân. | Cập nhật `requireFiniteNonNeg` bắt buộc `Number.isSafeInteger(val) && val >= minVal`; tách và dùng chung `resolveValidatedMaxRetriesFromPolicyRow`, `validateAndClampRetryLimit` (`IMMUTABLE_MAX_RETRIES_PER_JOB = 2`). Khi hàng D1 bị sửa `999` -> kẹp xuống `2`; khi hàng missing -> giới hạn `2`; khi hàng hỏng (`-1`, `NaN`, `Infinity`, `1.5`) -> fail-closed `FAIL_CLOSED_POLICY_INVALID` (`0` retry). | [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L80-L165), [jobQueueStore.ts](file:///D:/MyLife/ai-gateway/src/agent/jobQueueStore.ts#L413-L485), [jobQueueStore.ts](file:///D:/MyLife/ai-gateway/src/agent/jobQueueStore.ts#L708-L725) |

---

## 3. Điều tra ranh giới danh tính M-1 & Trạng thái cuối

### Kết quả kiểm tra luồng danh tính hiện có
1. **Cách tạo `user_id`:** Không có HTTP endpoint công khai nào tạo `user_id` hoặc phát `pairing_code`. `user_id` chỉ xuất hiện khi hàm phía server/bootstrap `createPairingCodeInDb({ db, userId, ... })` ([deviceAuth.ts](file:///D:/MyLife/ai-gateway/src/auth/deviceAuth.ts#L217-L236)) ghi nhận vào `pairing_codes`, và `ensureWorkspaceUserExists` ghi vào bảng `users` theo `auth.userId`.
2. **Quyền kiểm soát của client:**
   - Khi ghép nối (`POST /v1/devices/pair`), client chỉ gửi `{ pairingCode, deviceLabel, publicKeySpki }`. Gateway tra `SHA-256(pairingCode)` và gắn thiết bị vào `pairing_codes.user_id`; tham số `userId` nếu client chèn thêm bị bỏ qua hoàn toàn.
   - Khi xin phiên (`POST /v1/auth/session`) và gọi API có xác thực (`requireAuthenticatedPopRequest`), Gateway kiểm tra đồng thời chữ ký HMAC-SHA256 JWT (`sub`, `dev`, `ver`), chữ ký PoP ECDSA P-256 khớp `devices.public_key_spki`, trạng thái `active`, và khớp `device.user_id === claims.sub`. Payload `/v1/jobs` mang trường lạ như `userId` bị schema chặt chối thẳng `400 UNKNOWN_FIELD`.
3. **Điểm còn thiếu ở ranh giới liên workspace:**
   - `device_id` là mã ngẫu nhiên theo lần pairing và bị xóa khi gọi `POST /v1/workspace/delete`; `public_key_spki` do trình duyệt sinh (người dùng có thể xóa storage/sinh khóa mới nên **không** phải điểm neo tin cậy).
   - Bảng `users`, `budget_policies`, `budget_month_counters`, `budget_day_counters` hiện gắn theo `user_id`. Chưa có một `owner_principal_id` cấp trên được xác thực bởi nhà cung cấp danh tính phía server (ví dụ Cloudflare Access `sub` hoặc Google OAuth verified account ID). Nếu phía cấp `pairing_codes` tạo hai `user_id` khác nhau, mỗi `user_id` vẫn khởi đầu ở bộ đếm `0`.

### Trạng thái M-1 và kiến trúc bắt buộc trước khi đóng
- **Trạng thái:** **UNRESOLVED (OPEN ARCHITECTURAL BLOCKER FOR PAID LIVE)** — không tự chế hệ thống account toàn cục và không dùng `device_id`/`publicKeySpki` phía client làm định danh thanh toán.
- **Biện pháp an toàn đang duy trì:** `PAID_API_LOCKED = 1`, `GEMINI_LIVE_ENABLED = false`, `AI_CLOUD_WORKSPACE_ENABLED = false`, `AI_PROVIDER_MODE = mock` (0 VND).
- **Yêu cầu kiến trúc để đóng M-1 trong giai đoạn sau:** Bổ sung cột `owner_principal_id` (lấy duy nhất từ danh tính xác thực phía server như Cloudflare Access / Google OAuth `sub` đã ký, **không** nhận từ client) gắn vào `pairing_codes`, `users`, `budget_month_counters` và `budget_day_counters` (hoặc khóa chế độ Gateway đơn chủ sở hữu `GATEWAY_OWNER_PRINCIPAL_ID` tại `createPairingCodeInDb`), sao cho mọi `user_id`/workspace của cùng một chủ sở hữu dùng chung một sổ cái và trần `50.000 VND/tháng`.

---

## 4. Thiết kế SQL / Transaction & Bằng chứng Concurrency

- **Xóa workspace nguyên tử ([workspaceStore.ts](file:///D:/MyLife/ai-gateway/src/workspace/workspaceStore.ts#L848-L960)):**
  - Thay vì `SELECT` ngoài transaction rồi `batch(INSERT literal, DELETE)`, toàn bộ lệnh sau nằm trong cùng một lời gọi `await params.db.batch(batchStmts)` (thực thi trong 1 transaction SQLite duy nhất):
    1. `INSERT INTO budget_month_counters ... SELECT ... FROM (SELECT ... FROM usage_ledger WHERE user_id = ? UNION ALL SELECT ... FROM budget_reservations WHERE user_id = ? AND status = 'reserved' AND expires_at > ? AND NOT EXISTS (...)) GROUP BY user_id, usage_month WHERE 1=1 ON CONFLICT ... DO UPDATE ...`
    2. `INSERT INTO budget_day_counters ...` tương ứng theo `usage_date`, tự giữ hạn 7 ngày bằng `strftime('%Y-%m-%dT00:00:00.000Z', date(agg.usage_date, '+7 days'))`, và tự reset nếu row cũ trước đó đã hết hạn (`expires_at <= excluded.updated_at`).
    3. `DELETE FROM auth_nonces ...` và `DELETE` 21 bảng theo `user_id`.
- **Quyết toán & đặt chỗ nguyên tử ([costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts#L429-L725)):**
  - `reserveBudgetAtomic`: kiểm tra tất cả 7 điều kiện (`max_concurrency` trên `budget_reservations` và `job_queue`, `internal_stop_vnd <= 45.000`, `monthly_hard_cap_vnd <= 50.000`, `daily_hard_cap_vnd <= 1.600`, `daily_logical_jobs < 25`, `monthly_logical_jobs < maxJobsPerMonth`) trong một lệnh `INSERT INTO budget_reservations ... SELECT ... WHERE ...` duy nhất.
  - `settleBudgetReservation`: dùng `db.batch([...])` chèn `usage_ledger` kèm `WHERE EXISTS (SELECT 1 FROM budget_reservations WHERE reservation_id = ? AND user_id = ?)` + `ON CONFLICT(user_id, job_id, attempt_no) DO NOTHING`, cùng `UPDATE budget_reservations SET status = 'settled'`. Khi delete thắng race và đã gộp reservation vào `budget_*_counters`, late settlement không thể ghi đúp vào `usage_ledger`.
- **Bằng chứng concurrency đã chạy trên Miniflare D1:**
  - `Promise.allSettled([reserveBudgetAtomic, POST /v1/workspace/delete])`
  - `Promise.all([settleBudgetReservation, deleteCloudWorkspacePreservingMonthlyBudget])`
  - `Promise.allSettled` burst sát trần `MAX_JOBS_PER_MONTH = '3'` -> chỉ đúng 1 thắng, request tiếp theo bị chặn nguyên tử không chèn reservation thừa.

---

## 5. Ngữ nghĩa đếm lượt Job (Unified Job-Count Semantics)

- **Định nghĩa chuẩn hóa:** **1 logical job = 1 `job_id` duy nhất** trong khoảng thời gian thống kê (`usage_date` cho giới hạn ngày `25/ngày`, `usage_month` cho giới hạn tháng `300/tháng`). Với bản ghi legacy không có `job_id`, fallback `usage_id` thông qua `COALESCE(job_id, usage_id)`.
- **Áp dụng đồng nhất trên tất cả luồng:**
  - `reserveBudgetAtomic` (điều kiện `INSERT` ngày/tháng + chẩn đoán lỗi): `COUNT(DISTINCT COALESCE(job_id, usage_id))` + `retained_calls`.
  - `deleteCloudWorkspacePreservingMonthlyBudget`: tổng hợp `COUNT(DISTINCT COALESCE(ul.job_id, ul.usage_id))` hợp nhất (`UNION ALL`) với active unexpired `budget_reservations.job_id` trước khi xóa, nên các job đang `retry` (`attempt_no = 0, 1, 2` hoặc Orchestrator `1, 2, 3`) vẫn giữ nguyên đúng `1` lượt khi cộng vào `retained_calls`.
  - `getUsageSummaryForUser`: dùng `COUNT(DISTINCT COALESCE(job_id, usage_id))` + `retained_calls`.
  - Xóa lặp lại nhiều lần không phát sinh bản ghi mới vì bảng nguồn rỗng -> `SELECT ... GROUP BY ...` trả 0 dòng.

---

## 6. Hành vi quyết toán khi chi phí thực tế vượt 500 VND (M-4)

- **Trước thực thi:** `computeWorstCaseGatewayReservationVnd` dùng `Math.ceil` tính chi phí tối đa từ `(estimatedInputTokens, policy.max_output_tokens)`, và `prepareAndReserveGatewayExecution` khẳng định `estimatedReserveVnd <= maxCostPerRequestVnd (500)` trước khi tạo reservation hay gọi provider.
- **Khi quyết toán (`reconcileAndSettleGatewayUsage`):**
  1. Không cắt token bằng `Math.min(1_000_000, ...)` — tính đúng toàn bộ `Math.ceil(inputTokens)` và `Math.ceil(outputTokens)` từ `aiResult`.
  2. Nếu chi phí thực tế `<= 500 VND` (kể cả lớn hơn reservation ban đầu, ví dụ đặt trước `100`, thực tế `250`, hay đúng biên `500`): ghi nhận chính xác chi phí thực tế (`250` hoặc `500`) vào `usage_ledger`, `settlementStatus = 'ok'`.
  3. Nếu chi phí thực tế `> 500 VND` (ví dụ `2.000.000` input token trên `gemini-2.5-flash` @ `25.000 FX` = `15.000 VND`):
     - Ghi nhận đủ `15.000 VND` vào `usage_ledger` (không làm tròn xuống `500`, không thay bằng reservation `100`).
     - Kích hoạt nguyên tử trong D1 batch: `agent_state (user_id, '*', 'emergency_stop')`, `budget_policies.paid_api_locked = 1`, và `security_audit_logs ('settlement_guard_violation', 'PER_REQUEST_COST_LIMIT_EXCEEDED')`.
     - Trả `settlementStatus: 'per_request_limit_exceeded'`, `exceededPerRequestLimit: true`, `violationCode: 'PER_REQUEST_COST_LIMIT_EXCEEDED'`, khiến `jobRunner` và `orchestrator` defer job ngay lập tức (`plan = null`) và mọi job tiếp theo bị chặn `EMERGENCY_STOP_ACTIVE`.
  4. Nếu `aiResult` chứa token `NaN`/`Infinity`/âm hoặc bảng giá/FX không hợp lệ (`!calc.ok`): ghi nhận mức bảo thủ không thấp hơn reservation, bật `emergency_stop` + `paid_api_locked = 1`, trả `'invalid_usage_fail_closed'` / `'pricing_invalid_fail_closed'`.

---

## 7. Bằng chứng kiểm tra chính sách Retry (M-5)

Xác minh trực tiếp trên D1 Miniflare trong [ai6.14.2-remediation.test.ts](file:///D:/MyLife/ai-gateway/tests/ai6.14.2-remediation.test.ts) đối với `reclaimExpiredLeases`, `sanitizeAndClampBudgetPolicy`, và `scheduleRetryForClaimedJob`:

- `max_retries_per_job = 2`: cho phép retry ở `retry_count = 0`; dead-letter (`LEASE_EXPIRED_MAX_RETRIES`, `status = 'failed'`) ở `retry_count = 2`.
- `max_retries_per_job = 999`: bị kẹp xuống `2`; ở `retry_count = 2`, lease hết hạn không được retry lần 3 mà chuyển `failed` (`LEASE_EXPIRED_MAX_RETRIES`).
- Row `budget_policies` bị thiếu (missing row): bị giới hạn an toàn ở `2` (không bao giờ vô hạn).
- Các giá trị D1 hỏng `-1`, `'NaN'`, `9e999` (`Infinity`), và số thập phân `1.5`: bị `requireFiniteNonNeg` (`Number.isSafeInteger`) từ chối, `reclaimExpiredLeases` fail-closed chuyển job sang `failed` với `error_code = 'FAIL_CLOSED_POLICY_INVALID'` (`0` retry ngay cả ở `retry_count = 0`).

---

## 8. Kết quả kiểm thử & Lệnh xác minh thực tế

Toàn bộ lệnh dưới đây được chạy **sau lần chỉnh sửa mã nguồn cuối cùng**:

| Lệnh / Bộ kiểm thử | Kết quả | Thời gian | Ghi chú |
|---|---|---|---|
| `Set-Location D:\MyLife; npm.cmd run lint` | **PASS** (Exit `0`, 0 errors) | — | Toàn repo (`eslint .`) |
| `npx.cmd tsc -b && npm.cmd run build` | **PASS** (Exit `0`) | `1.29s` | Vite build `107 modules`, `dist/sw.js` (`4.14 kB`) |
| Quét cô lập production `dist/assets/*.js`, `dist/sw.js` | **PASS** (`0` rò rỉ) | — | `generativelanguage.googleapis.com=0`, `AIzaSy=0`, `Phase4TestVaultProvider=0`, `createMockVault=0`, `reserveBudgetAtomic=0`, `GEMINI_LIVE_ENABLED=0`, `AI_CLOUD_WORKSPACE_ENABLED=0`; `GEMINI_API_KEY=1` chỉ là hằng chuỗi mã lỗi `GEMINI_API_KEY_MISSING` |
| `Set-Location D:\MyLife; npm.cmd test` | **PASS** (`35/35` files, `180/180` tests) | `118.31s` | 0 failed, 0 skipped |
| `Set-Location D:\MyLife\ai-gateway; npm.cmd run typecheck` | **PASS** (Exit `0`) | — | `tsc --noEmit` |
| `Set-Location D:\MyLife\ai-gateway; npm.cmd test` | **PASS** (`11/11` files, `54/54` tests) | `227.02s` | Bao gồm `7/7` test mới trong `ai6.14.2-remediation.test.ts` trên Miniflare D1 |

---

## 9. Danh sách file thay đổi trong AI-6.14.2 & Mục đích

- [costGovernor.ts](file:///D:/MyLife/ai-gateway/src/cost/costGovernor.ts): Siết `Number.isSafeInteger`, xuất `IMMUTABLE_MAX_RETRIES_PER_JOB` / `resolveValidatedMaxRetriesFromPolicyRow` / `validateAndClampRetryLimit`, thống nhất đếm `COUNT(DISTINCT COALESCE(job_id, usage_id))`, chuyển kiểm đếm ngày/tháng vào `INSERT ... SELECT ... WHERE` nguyên tử, dùng `db.batch(...)` + `EXISTS` trong `settleBudgetReservation`.
- [workspaceStore.ts](file:///D:/MyLife/ai-gateway/src/workspace/workspaceStore.ts): Loại bỏ 4 `SELECT` ngoài batch, gộp SQL tổng hợp `budget_month_counters` và `budget_day_counters` theo logical job vào cùng `db.batch(...)` xóa workspace.
- [costEnforcement.ts](file:///D:/MyLife/ai-gateway/src/cost/costEnforcement.ts): Dùng `Math.ceil` và kiểm tra cận trên `<= 500 VND` trước thực thi; bỏ cắt `1_000_000` token và thực thi hậu kiểm trần `500 VND`, fail-closed + kích hoạt `emergency_stop` + `paid_api_locked = 1` trong `reconcileAndSettleGatewayUsage`.
- [jobQueueStore.ts](file:///D:/MyLife/ai-gateway/src/agent/jobQueueStore.ts): Áp dụng `resolveValidatedMaxRetriesFromPolicyRow` trong `reclaimExpiredLeases` (fail-closed `FAIL_CLOSED_POLICY_INVALID` khi policy hỏng) và `validateAndClampRetryLimit` trong `scheduleRetryForClaimedJob`.
- [jobRunner.ts](file:///D:/MyLife/ai-gateway/src/agent/jobRunner.ts) & [orchestrator.ts](file:///D:/MyLife/ai-gateway/src/agent/orchestrator.ts): Truyền `env` vào `reconcileAndSettleGatewayUsage` và chặn commit kết quả nếu phát sinh `violationCode` lúc quyết toán.
- [ai6.14.2-remediation.test.ts](file:///D:/MyLife/ai-gateway/tests/ai6.14.2-remediation.test.ts): Bộ kiểm thử đối kháng mới (7 tests) bao phủ đồng thời `M-2`, `M-3`, `M-4`, `M-5`, và kiểm tra ranh giới `M-1`.
- [AI-6.14.2-REMEDIATION-REPORT.md](file:///D:/MyLife/docs/AI-6.14.2-REMEDIATION-REPORT.md): Báo cáo này.

---

## 10. Các vấn đề hoãn lại & Rủi ro còn tồn tại

- **Còn mở (Blocker cho Paid Live):** `M-1` (gắn `owner_principal_id` do server xác thực cho toàn bộ bảng người dùng và bộ đếm ngân sách) — không thể đóng an toàn nếu chưa có tầng OAuth/Access phía trên xác thực chủ sở hữu duy nhất.
- **Vẫn giữ hoãn theo kế hoạch trước:** `MEDIUM-2` (`adaptiveDifficultyService`), `LOW-1` (`jobRunner.ts` cleanup), `LOW-2` (`syncValidator.ts` cleanup) — chưa chỉnh sửa.

---

## 11. Xác nhận khóa cứng tính năng nguy hiểm

- `GEMINI_LIVE_ENABLED`: **false** (`aiProvider.ts`, `wrangler.jsonc`, `dist/` scan `0` URL/flag live).
- `AI_CLOUD_WORKSPACE_ENABLED`: **false** (`src/services/aiSync/featureFlag.ts`, `dist/` scan `0`).
- `AI_PROVIDER_MODE`: **mock** (`wrangler.jsonc`).
- Không triển khai Cloudflare resource thật, không deploy Netlify, không đụng Finance / Journal / Vault / Backup.

---

## 12. Xác nhận chi phí API thực tế

- Toàn bộ chạy kiểm thử và build dùng `MockAiProvider`, `Miniflare D1` cục bộ và stub cục bộ trong test; không gửi bất kỳ HTTP request nào ra Gemini API hay dịch vụ trả phí nào.
- **Chi phí thực tế phát sinh:** **0 VND**.

---

## 13. Trạng thái Git hiện tại

- **Nhánh:** `fix/ai-6.14.1` · **HEAD:** `e6cdae7 chore: establish initial MyLife baseline`
- **Thao tác Git bị cấm đã tuân thủ:** Không commit, không reset, không stash, không push, không merge, không deploy.

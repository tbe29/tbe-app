# MyLife AI Hub — Hard Cost Governor & Budget Enforcement v1.1

- **Project:** MyLife — Personal OS (`D:\MyLife`)
- **Version:** `v1.1`
- **Hard Ceiling:** **50.000 VND / tháng** cho toàn bộ chi phí phát sinh (mục tiêu mặc định: **0 VND / tháng**)
- **Status:** Design Baseline Only (Read-Only Spec)
- **Last Verified Date:** `2026-12-12`

---

## 1. Phân biệt Google AI Pro vs Gemini API Billing (Bắt buộc trước mọi cấu hình)

| Khái niệm | Bản chất & Quy tắc thực tế (kiểm tra `2026-12-12`) | Tác động tới ngân sách 50.000 VND |
|---|---|---|
| **Google AI Pro (Gói người dùng)** | Gói thuê bao tiêu dùng cá nhân; có kèm quyền lợi **$10 USD/tháng** developer credit claim qua Google AI Studio (hạn 12 tháng, **chỉ chủ tài khoản chính**, không áp dụng thành viên Family Link). | **KHÔNG tự động biến Gemini API thành miễn phí.** Phải claim & link billing project; chưa có bằng chứng tài khoản đã kích hoạt thành công ở Phase AI-0. |
| **Gemini API — Free Tier** | `$0`, không cần thẻ, giới hạn RPM/TPM/RPD. **Ngoài EEA/UK/Switzerland, Google được phép dùng prompt/output để train/cải thiện sản phẩm và human review.** | **0 VND tuyệt đối**, nhưng **TUYỆT ĐỐI KHÔNG gửi dữ liệu cá nhân thật**. Chỉ dùng cho dev/test với dữ liệu giả lập. |
| **Gemini API — Prepay Billing** | Tài khoản trả trước trong AI Studio. Khi balance + credit về `$0`, request trả phí tự dừng (`HTTP 402`) nếu **Auto-Reload = OFF**. | **CẢNH BÁO:** Quá trình thiết lập Prepay ban đầu có thể yêu cầu **nạp tối thiểu ~$5–$10 USD (~130.000–261.000 VND)** trước khi redeem credit. **Không được tự kích hoạt khi chưa có phê duyệt riêng của người dùng.** |
| **Gemini API — Postpay Billing** | Ghi nợ theo mức sử dụng cuối kỳ (tương tự Google Cloud Billing chuẩn). | **CẤM DÙNG** trong v1.1 vì Budget Alert của Cloud Billing chỉ cảnh báo trễ, không chặn tiền tức thì. |

---

## 2. Cơ chế Hard Budget Enforcement (Fail-Closed Design)

Đây là **giới hạn cứng ở tầng Gateway + Provider**, không phải chỉ là cảnh báo email.

### 2.1. Các quy tắc cấm tuyệt đối (Hard Prohibitions)
1. **Không tự động nạp tiền:** `Auto-Reload = OFF` bắt buộc ở cấp tài khoản AI Studio.
2. **Không tự nâng cấp gói:** Không bật Cloudflare Workers Paid (`$5/mo`), Netlify trả phí, Supabase Pro hay dịch vụ Cloud trả phí nào.
3. **Không tự chuyển tier:** Khi Gemini Free Tier trả `429` (hết RPD/RPM), hệ thống **tạm dừng / defer**, tuyệt đối không tự fallback sang API key trả phí.
4. **Không tự tăng ngân sách:** Mọi thay đổi giới hạn chi tiêu đều phải do người dùng thao tác thủ công và xác nhận.
5. **Fail-Closed Guarantee:** Nếu Worker không đọc được `budget_policy` / `usage_ledger` từ D1, không xác định được `billing_mode` hợp lệ (`free_synthetic` vs `prepay_verified`), hoặc provider trả phản hồi thiếu `usageMetadata` bất thường -> **từ chối gọi API có khả năng tính phí**, chuyển hệ thống sang trạng thái `budget_unknown_safe_stop`.

### 2.2. Bảng định mức kiểm soát ứng dụng (`budget_policy` trong D1)

*(Quy đổi tham khảo T12/2026: `1 USD = 26.087 VND`; lưu đơn vị `usd_micros` = `$0.000001` để tính số nguyên chính xác).*

| Tham số kiểm soát | Giá trị mặc định (`Self-paid ≤ 50k`) | Giá trị khi dùng `AI Pro Credit $10/mo` đã xác minh | Hành vi khi chạm ngưỡng |
|---|---|---|---|
| `billing_mode` | `free_synthetic_only` (lúc dev) / `prepay_capped` | `prepay_credit_only` | Chỉ mode `free_synthetic_only` được phép chạy không cần billing |
| `monthly_hard_cap_vnd` | **45.000 VND** (`~$1.725 USD` — giữ biên 5k dưới trần 50k) | **0 VND tiền túi** (giới hạn dùng tối đa `$8.00` trong quỹ `$10` credit) | Khóa toàn bộ LLM call đến `00:00` ngày 1 tháng sau |
| `daily_hard_cap_vnd` | **1.600 VND/ngày** (`~$0.061 USD`) | `$0.30/ngày` từ quỹ credit | Hoãn các job `P2/P3` sang ngày mai (`deferred`) |
| `per_agent_daily_calls` | Quest: `6` · Study: `6` · TFT: `4` · Life: `4` · Review: `2/tuần` | Tương tự (có thể tăng nhẹ khi dư credit) | Ngăn một agent lỗi chiếm hết quỹ cả ngày |
| `max_tokens_per_call` | Input tối đa `4.000` tokens · `maxOutputTokens <= 1.000` | Input `<= 6.000` · Output `<= 1.200` | Chặn prompt phình to bất thường |
| `max_retries_per_job` | **`2` lần** (backoff `15m -> 60m`) | **`2` lần** | Sau lần 2 -> `dead_letter`, không đốt tiền retry |
| `max_concurrency` | **`1` LLM job đang chạy / user** | **`1` LLM job / user** | Chống race condition & vượt cap song song |
| `circuit_breaker` | `>= 3` lỗi `429/5xx` liên tiếp trong 15 phút | `>= 3` lỗi liên tiếp trong 15 phút | Tạm ngắt toàn bộ agent gọi LLM trong `2 giờ` |
| `emergency_stop` | Công tắc thủ công 1 chạm trong `Settings` | Công tắc thủ công 1 chạm | Cắt ngay lập tức mọi endpoint AI & Cron LLM |

### 2.3. Quy trình 5 bước khi hết ngân sách hoặc chạm giới hạn
1. **Dừng gọi API có khả năng phát sinh phí** ngay tại bước `reserveBudgetAtomic()` trước khi mở HTTP request tới Gemini.
2. **Đưa công việc đang chờ vào `job_queue`** với trạng thái `deferred` (hoặc chuyển sang **Local-Only Rule Engine** để xử lý các tác vụ không cần LLM).
3. **Giữ MyLife PWA hoạt động bình thường 100%** (Tasks, Habits, Goals, Finance, Calendar local, Vault vẫn dùng bình thường).
4. **Ghi nhận nguyên nhân** (`budget_daily_cap` / `budget_monthly_cap` / `provider_402` / `fail_closed_billing_unknown`) vào `action_logs`.
5. **Thông báo rõ nguyên nhân** trong `Settings > AI Control Center > Usage & Budget` (không spam Push quá 1 lần/ngày cho cùng lý do).

---

## 3. Ước tính chi phí theo Normal & Heavy Usage

### 3.1. Giả định tính toán (Ghi rõ để kiểm chứng lại lúc triển khai)
- **Tỷ giá giả định:** `1 USD = 26.087 VND` (thị trường T12/2026).
- **Tỷ lệ phân tuyến model (Model Routing):**
  - `60%` tác vụ nhẹ (phân loại, trích xuất): `gemini-3.5-flash-lite` (`$0.30` input / `$2.50` output per 1M tokens). *(Nếu chọn `gemini-2.5-flash-lite` ở mức `$0.10`/`$0.40`, chi phí giảm còn ~1/4).*
  - `35%` tác vụ chính (Quest, Study, Calendar planning): `gemini-3.8-flash` — **tính bảo thủ theo giá chuẩn sau `31/12/2026` là `$1.50` input / `$7.50` output per 1M tokens** *(giá ưu đãi hết `31/12/2026` là `$0.75`/`$3.75`)*.
  - `5%` tác vụ tổng kết sâu (Weekly Review): `gemini-4-hydrogen` (`$1.50` input / `$7.50` output per 1M tokens).
- **Hạ tầng Cloud mặc định:** Cloudflare Workers Free (`100k req/ngày`), Cloudflare D1 Free (`5M read/ngày`, `100k write/ngày`, `5 GB`), Cron Triggers Free (`3 cron/Worker`), Netlify `credit-free` (`300 credits/tháng`).

### 3.2. Bảng ước tính chi phí tháng (30 ngày)

| Hạng mục | Normal Usage (~13 calls/ngày) | Heavy Usage (~45 calls/ngày, gồm retry) |
|---|---|---|
| **Tổng số LLM API calls / tháng** | **~400 calls** | **~1.350 calls** |
| **Input tokens / tháng** | `800.000` tokens (`~2.000`/call) | `3.000.000` tokens (`~2.220`/call) |
| **Output tokens / tháng** (gồm thinking tokens) | `250.000` tokens (`~625`/call) | `900.000` tokens (`~667`/call) |
| **Giá niêm yết Gemini API (ước tính chuẩn 2027)** | **~$1.95 USD (~50.870 VND)** *(theo giá ưu đãi 2026 chỉ ~$1.12 ≈ 29.200 VND)* | **~$7.40 USD (~193.045 VND)** *(giá ưu đãi 2026 ~$4.25 ≈ 110.870 VND)* |
| **Cloudflare Workers + D1 + Cron** | `~6.000` req · `<250k` D1 rows -> **0 VND** *(trong Free Tier)* | `~25.000` req · `<1.5M` D1 rows -> **0 VND** *(trong Free Tier)* |
| **Netlify Hosting (`credit-free`)** | Deploy tĩnh vài lần/tháng -> **0 VND** | Deploy tĩnh -> **0 VND** |
| **Tổng giá niêm yết (chưa tính Free/Credit)** | **~50.870 VND** *(rất sát trần 50k nếu tự trả 100%)* | **~193.045 VND** *(vượt xa trần 50k nếu không có credit)* |
| **Thực trả nếu dùng Free Tier (chỉ Synthetic Test)** | **0 VND** | **0 VND** (có thể bị giới hạn RPD trả `429`) |
| **Thực trả nếu dùng AI Pro `$10/tháng` credit (đã xác minh)** | **0 VND định kỳ** *(tiêu ~$1.95 / $10 credit)* | **0 VND định kỳ** *(tiêu ~$7.40 / $10 credit, vẫn dư ~$2.60)* |
| **Thực trả nếu TỰ TRẢ TÚI (không credit) + Cost Governor 45k** | **~35.000–45.000 VND** *(nếu chuyển `75%` sang Flash-Lite & siết `maxOutputTokens` xuống `<= 500`, hạ còn **~18.000 VND**)* | **Bị Cost Governor CẮT CỨNG ở mốc `45.000 VND`** vào khoảng ngày 7–10 của tháng; phần việc còn lại chuyển sang `deferred` / rule-based! |

**Kết luận tài chính:** Nếu **không có Google AI Pro credit**, mức **Heavy Usage (~193k VND)** không thể chạy full LLM trong ngân sách 50k VND — Cost Governor sẽ chủ động ngắt ở `45.000 VND`. Ở **Normal Usage**, nếu không có credit thì bắt buộc tối ưu sang **Flash-Lite (`2.5/3.5-flash-lite`) + rule engine lọc trước** để giữ chi phí thực trả an toàn trong khoảng **12.000–25.000 VND/tháng**.

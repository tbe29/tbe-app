# PHASE 6.4 — HOME INTERACTION & UNDO FEASIBILITY AUDIT

**Workspace:** `D:\MyLife`  
**Ngày đánh giá:** 2026-12-11  
**Loại công việc:** **AUDIT ONLY** — Không chỉnh sửa mã nguồn, không triển khai Undo, không deploy production, không chạm dữ liệu người dùng thật.

---

## 1. Tài liệu và mã nguồn đã kiểm tra

### Báo cáo nền tảng đã đọc
- [phase6-experience-audit.md](file:///D:/MyLife/reports/phase6-experience-audit.md)
- [phase6.1-implementation.md](file:///D:/MyLife/reports/phase6.1-implementation.md)
- [phase6.2-visual-audit.md](file:///D:/MyLife/reports/phase6.2-visual-audit.md)
- [phase6.3-implementation.md](file:///D:/MyLife/reports/phase6.3-implementation.md)
- Ảnh thực tế Home gần nhất: [home-after-375x812.png](file:///D:/MyLife/reports/phase6.3-ui/home-after-375x812.png)

### Mã nguồn & kiểm chứng hiện trạng đã đối chiếu
- [DashboardSection.tsx](file:///D:/MyLife/src/features/DashboardSection.tsx)
- [taskService.ts](file:///D:/MyLife/src/features/taskService.ts)
- [habitService.ts](file:///D:/MyLife/src/features/habitService.ts)
- [TaskSection.tsx](file:///D:/MyLife/src/features/TaskSection.tsx) & [HabitSection.tsx](file:///D:/MyLife/src/features/HabitSection.tsx)
- [App.tsx](file:///D:/MyLife/src/App.tsx) & [VaultContext.tsx](file:///D:/MyLife/src/app/VaultContext.tsx)
- [encryptedRepository.ts](file:///D:/MyLife/src/services/storage/encryptedRepository.ts) & [validators.ts](file:///D:/MyLife/src/services/validation/validators.ts)
- [App.css](file:///D:/MyLife/src/App.css) & [dateKey.ts](file:///D:/MyLife/src/utils/dateKey.ts)
- Baseline test hiện tại (`npm.cmd test` tại `D:\MyLife` trên fixture cô lập, không đụng Vault thật): **PASS 3/3 files, 18/18 tests**.

---

## 2. Kết quả kiểm tra tương tác Home hiện tại

### 2.1. Luồng đánh dấu hoàn thành Task và Habit từ Home

| Hạng mục | Cách hoạt động hiện tại (`DashboardSection.tsx`) | Ghi chú kỹ thuật |
|---|---|---|
| **Task completion** | `label.task-check-row.dashboard-task-check` → `toggleTaskCompleted(task)` ([L185-L207](file:///D:/MyLife/src/features/DashboardSection.tsx#L185-L207)) → `updateTask(..., completed: !task.completed)` → `refreshVaultState()`. | `listTasks` chỉ giữ `!task.completed && task.dueDate <= todayKey` ([L99-L106](file:///D:/MyLife/src/features/DashboardSection.tsx#L99-L106)). Ngay khi `refreshVaultState()` tăng `currentRevision`, task **biến mất ngay lập tức** khỏi thẻ `"Việc đến hạn"` mà không có thông báo xác nhận hay nút Hoàn tác. |
| **Habit completion** | `label.habit-today-check` → `toggleHabitToday(habit)` ([L167-L183](file:///D:/MyLife/src/features/DashboardSection.tsx#L167-L183)) → tính mảng `completedDates` mới với `localDateKey(new Date())` → `updateHabit(..., completedDates)` → `refreshVaultState()`. | Habit vẫn **ở lại** trong thẻ `"Thói quen hôm nay"` với chữ gạch ngang (`.task-title-completed`) và badge `{completedHabitCount}/{todayHabits.length}` cập nhật ngay, nên người dùng có thể chạm lại để bỏ tick nếu nhận ra ngay. |

### 2.2. Lưu trữ, đồng bộ và độ bền qua Refresh / Điều hướng

1. **Dữ liệu có được lưu ngay lập tức không?**
   - **Có.** Cả `updateTask` ([taskService.ts:89-118](file:///D:/MyLife/src/features/taskService.ts#L89-L118)) lẫn `updateHabit` ([habitService.ts:45-59](file:///D:/MyLife/src/features/habitService.ts#L45-L59)) đều đọc bản ghi hiện có từ `repository`, mã hóa AES-GCM bằng `vaultKey` trong RAM và gọi `repository.updateEncryptedRecord` → `EncryptedRepository.updateEnvelope` ([encryptedRepository.ts:938](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L938)) ghi nguyên tử vào IndexedDB (`STORE_RECORDS` + tăng `currentRevision` trong `STORE_META`), không dùng debounce hay buffer tạm.
2. **Khi chuyển sang Settings rồi quay lại Home, trạng thái có đồng bộ không?**
   - **Có.** Ở [App.tsx:386-393](file:///D:/MyLife/src/App.tsx#L386-L393), khi chuyển sang `Settings`, `DashboardSection` bị unmount; khi quay lại `Home`, `DashboardSection` mount lại và nạp mới từ IndexedDB qua 5 `useEffect`. Ở chiều ngược lại, các màn hình `TaskSection`, `HabitSection`, `GoalSection`, `DashboardSection` đều lắng nghe `vaultMeta?.currentRevision` & `vaultMeta?.activeGeneration` nên luôn đọc lại dữ liệu mới nhất sau mọi `refreshVaultState()`.
3. **Khi refresh hoặc mở lại ứng dụng, trạng thái có được giữ đúng không?**
   - **Có.** Vì `updateEncryptedRecord` hoàn tất transaction `readwrite` trước khi `toggleTaskCompleted`/`toggleHabitToday` trả về, mọi thay đổi đã bền vững trong IndexedDB trước khi UI cập nhật xong. Sau khi refresh và mở khóa Vault lại, Home giải mã và hiển thị đúng trạng thái mới nhất.

### 2.3. Các rủi ro và điểm bất nhất đã phát hiện

#### 🔴 R1 — Chạm nhầm khi cuộn iPhone dẫn đến "mất dấu" Task ngay lập tức (High UX Risk)
- **Vị trí:** [DashboardSection.tsx:357-374](file:///D:/MyLife/src/features/DashboardSection.tsx#L357-L374), [L475-L489](file:///D:/MyLife/src/features/DashboardSection.tsx#L475-L489); [App.css:998-1001](file:///D:/MyLife/src/App.css#L998-L1001), [L1064-L1078](file:///D:/MyLife/src/App.css#L1064-L1078), [L1370-L1386](file:///D:/MyLife/src/App.css#L1370-L1386).
- **Mô tả:** Toàn bộ `<label className="task-check-row dashboard-task-check">` và `<label className="habit-today-check">` đều là vùng bấm rộng `100%` thẻ, cao `>= 44px`. Khi vuốt cuộn trang Home bằng ngón cái trên màn hình nhỏ `375×812` hoặc `390×844` (thấy rõ ở [home-after-375x812.png](file:///D:/MyLife/reports/phase6.3-ui/home-after-375x812.png)), chạm nhầm vào phần chữ của một công việc đến hạn sẽ **đánh dấu xong và xóa biến mục đó khỏi Home ngay lập tức**. Nếu không nhớ tên việc hoặc không để ý, người dùng phải mở `Quản lý →` Công việc, cuộn xuống danh sách đã hoàn thành ở cuối để tìm và bỏ tick.

#### 🟠 R2 — Lệch trạng thái tạm thời nếu `refreshVaultState()` lỗi sau khi IndexedDB đã ghi xong (Medium Reliability)
- **Vị trí:** [DashboardSection.tsx:175-180](file:///D:/MyLife/src/features/DashboardSection.tsx#L175-L180), [L189-L204](file:///D:/MyLife/src/features/DashboardSection.tsx#L189-L204).
- **Mô tả:** `updateTask`/`updateHabit` commit xuống IndexedDB **trước**, sau đó mới gọi `await refreshVaultState()`. Nếu `refreshVaultState()` ném lỗi sau khi transaction IndexedDB đã thành công, khối `catch` đặt thông báo `"Không thể cập nhật công việc."` / `"Không thể lưu trạng thái thói quen."` trong khi dữ liệu dưới DB thực chất đã đổi. UI Home lúc này giữ trạng thái cũ cho đến khi chuyển tab hoặc refresh.
- **Lưu ý thêm:** Vì dùng controlled `<input type="checkbox">`, trong khoảnh khắc bấm, trình duyệt có thể vẽ nháy trạng thái checked trên DOM rồi mới giật ngược về cũ nếu `updateTask`/`updateHabit` thất bại trước khi ghi DB.

#### 🟠 R3 — `toggleHabitToday` truyền nguyên mảng `completedDates` từ snapshot UI (Medium Data Integrity for Concurrent Edits)
- **Vị trí:** [DashboardSection.tsx:167-177](file:///D:/MyLife/src/features/DashboardSection.tsx#L167-L177) và [habitService.ts:45-58](file:///D:/MyLife/src/features/habitService.ts#L45-L58).
- **Mô tả:** `toggleHabitToday` tính sẵn toàn bộ mảng `completedDates` từ object `habit` đang giữ trong React state rồi truyền vào `updateHabit`. Trong `habitService.ts:50-55`, hàm có đọc lại `record.data` từ DB nhưng vẫn ghi đè trường `completedDates` bằng đúng mảng UI truyền vào. Nếu mở 2 tab hoặc có sửa đổi xen kẽ lịch sử ngày khác trước khi UI kịp nạp lại, mảng cũ này có thể làm rơi mất thay đổi xen kẽ đó. (Ngoài ra, `isUpdatingHabit`/`isUpdatingTask` đang khóa **toàn bộ** checklist khi một item đang ghi; nếu bấm cực nhanh hai item liên tiếp `< 30ms`, cú bấm thứ hai bị bỏ qua.)

#### 🟡 R4 — Im lặng ẩn thẻ khi lỗi tải dữ liệu & không tự đổi ngày lúc qua nửa đêm (Low)
- **Vị trí:** [DashboardSection.tsx:56-59](file:///D:/MyLife/src/features/DashboardSection.tsx#L56-L59), [L91-L145](file:///D:/MyLife/src/features/DashboardSection.tsx#L91-L145).
- **Mô tả:**
  1. Trong `useEffect` nạp `dueTasks` và `todayHabits`, nhánh `.catch()` đặt `setDueTasks([])` / `setTodayHabits([])` im lặng mà không hiện banner lỗi tải dữ liệu (thẻ biến mất khỏi Home thay vì báo cho người dùng biết có lỗi đọc Vault).
  2. `now` cập nhật mỗi 60 giây khi render ([L57](file:///D:/MyLife/src/features/DashboardSection.tsx#L57)), nhưng các `useEffect` tải `dueTasks` / `todayHabits` không phụ thuộc `todayKey`, nên nếu giữ app mở qua `00:00` mà chưa có thay đổi `currentRevision`, danh sách trên Home vẫn là của hôm qua trong khi `toggleHabitToday` ([L169](file:///D:/MyLife/src/features/DashboardSection.tsx#L169)) lấy ngày hôm nay.

#### 🟡 R5 — Tính nhất quán giữa Wallet Cards, Quick Links và Thẻ Mục tiêu (Low UX Consistency)
- **Wallet cards ([DashboardSection.tsx:295-325](file:///D:/MyLife/src/features/DashboardSection.tsx#L295-L325)):** Hai nút `.dashboard-wallet-btn` nhất quán 100%, đều mở `'finance'`; trạng thái chưa khởi tạo dùng nút `"Thiết lập trong Tài chính →"`.
- **Quick links header ([L343-L349](file:///D:/MyLife/src/features/DashboardSection.tsx#L343-L349), [L407-L413](file:///D:/MyLife/src/features/DashboardSection.tsx#L407-L413), [L461-L467](file:///D:/MyLife/src/features/DashboardSection.tsx#L461-L467)):** **Thói quen hôm nay**, **Lịch hôm nay**, **Việc đến hạn** đều có `"Quản lý →"` ngay trong `.card-header-meta`. Riêng thẻ **Mục tiêu** ([L511-L546](file:///D:/MyLife/src/features/DashboardSection.tsx#L511-L546)) vẫn đặt nút `"Xem chi tiết →"` ở đáy thẻ bên dưới progress bar thay vì `"Quản lý →"` ở header.

---

## 3. Đánh giá phương án Undo cho Task & Habit trên Home

### 3.1. So sánh 2 kiến trúc Undo

| Tiêu chí | Phương án 1 (ĐỀ XUẤT): **Immediate Persist + Guarded Reverse Mutation** | Phương án 2 (LOẠI BỎ): **Delayed Commit (Hoãn ghi IndexedDB trên RAM)** |
|---|---|---|
| **Cách hoạt động** | Chạm checkbox → **lưu ngay xuống IndexedDB** (`updateTask`/`updateHabit`) → dùng `updatedAt` vừa lưu làm mã đối chiếu cho banner `Hoàn tác` (6–8s) → bấm `Hoàn tác` sẽ đọc lại DB, kiểm tra xung đột rồi ghi ngược lại. | Chạm checkbox → chỉ đổi state RAM & đợi timer 5–6s hết hạn mới gọi `updateTask`/`updateHabit` ghi xuống IndexedDB. |
| **Độ bền khi đóng app / iOS suspend / khóa Vault** | **An toàn 100%:** Dữ liệu đã lưu nguyên tử xuống Vault trước khi hiện Undo; tắt PWA hay khóa máy ngay 1s sau khi tick không bao giờ mất dữ liệu. | **Rủi ro mất dữ liệu cao:** iOS Safari đóng PWA hoặc Vault auto-lock giữa 5s làm mất `vaultKey` / hủy timer → người dùng tưởng đã xong việc nhưng DB chưa lưu. |
| **Đồng bộ khi chuyển sang Settings ngay** | **Đồng bộ 100%:** `TaskSection`/`HabitSection` đọc IndexedDB là thấy ngay trạng thái mới nhất. | **Dễ lệch trạng thái:** Đòi hỏi pending queue toàn cục phức tạp ở `App.tsx`, dễ race với `TaskSection`. |
| **Ảnh hưởng `currentRevision` & Backup** | Lưu ngay tăng `currentRevision` +1; nếu bấm Undo ghi ngược tăng thêm +1 (tổng +2). Hợp lệ hoàn toàn với `lastBackedUpRevision <= currentRevision`, chỉ tăng số đếm `"thay đổi chưa sao lưu"` thêm 1–2 đơn vị. | Không tăng revision nếu kịp Undo trong 5s, nhưng đánh đổi bằng nguy cơ mất thao tác thực của người dùng. |

**Kết luận kiến trúc:** Chọn **Phương án 1 (Immediate Persist + Guarded Reverse Mutation)**. Đây là phương án ít rủi ro nhất, không thay đổi mô hình IndexedDB, không tạo bản ghi trùng (luôn dùng `updateEncryptedRecord` trên đúng `id`), và bảo toàn 100% dữ liệu trong mọi tình huống vòng đời iPhone PWA.

---

### 3.2. Thiết kế chi tiết Guarded Reverse Mutation (Không ghi đè dữ liệu mới hơn)

Thay vì giữ nguyên snapshot object `TaskItem`/`HabitItem` cũ rồi ghi đè lại, payload Undo trong state chỉ giữ metadata tối thiểu ở RAM:

```ts
type HomeUndoPayload =
  | {
      kind: 'task'
      id: string
      title: string
      previousCompleted: boolean
      nextCompleted: boolean
      expectedUpdatedAt: string      // task.updatedAt trả về từ lần ghi đầu
      expectedGeneration: number     // vaultMeta.activeGeneration lúc ghi
    }
  | {
      kind: 'habit'
      id: string
      title: string
      dateKey: string                // đúng YYYY-MM-DD đã thao tác
      previousDoneOnDate: boolean
      nextDoneOnDate: boolean
      expectedUpdatedAt: string      // habit.updatedAt trả về từ lần ghi đầu
      expectedGeneration: number     // vaultMeta.activeGeneration lúc ghi
    }
```

**Quy trình khi người dùng bấm `Hoàn tác`:**
1. Chặn bấm trùng bằng cờ `isUndoing` / khóa cùng `isUpdatingTask` hoặc `isUpdatingHabit`.
2. Kiểm tra điều kiện Vault còn mở (`vaultKey` hợp lệ) và `vaultMeta.activeGeneration === undo.expectedGeneration`. Nếu đã qua Restore/đổi passphrase → hủy Undo và thông báo rõ.
3. Đọc bản ghi **mới nhất** trực tiếp từ Vault qua `repository.getDecryptedRecordById(vaultKey, undo.id)`:
   - Nếu `null` hoặc sai `module` (bản ghi vừa bị xóa): hủy Undo, báo *"Không thể hoàn tác vì mục này đã bị xóa."*
   - **Kiểm tra chống ghi đè dữ liệu mới hơn:** So sánh `record.data.updatedAt === undo.expectedUpdatedAt`.
     - Nếu `record.data.updatedAt !== undo.expectedUpdatedAt`: nghĩa là giữa lúc tick và lúc Undo đã có một sửa đổi khác (đổi tên, đổi hạn, đổi `activeDays`, hoặc tick ngày khác). **Tuyệt đối không ghi đè**, hủy Undo và báo rõ: *"Mục này đã được chỉnh sửa sau đó, vui lòng cập nhật trong phần Quản lý."*
4. Khi mọi kiểm tra khớp:
   - **Với Task:** kiểm tra `record.data.completed === undo.nextCompleted`, rồi gọi `updateTask` với `input` lấy từ `record.data` và `completed: undo.previousCompleted`.
   - **Với Habit:** tính `completedDates` từ `record.data.completedDates` hiện tại bằng cách **chỉ thêm hoặc xóa đúng `undo.dateKey`** (khôi phục đúng trạng thái `undo.previousDoneOnDate` của ngày hôm đó mà không chạm bất kỳ ngày lịch sử nào khác), rồi gọi `updateHabit` (lưu ý cũng nên nâng cấp `toggleHabitToday` theo hướng đọc-hoặc-toggle theo `dateKey` an toàn hơn thay vì ghép từ state cũ).
5. Gọi `await refreshVaultState()` để toàn bộ Home (`dueTasks`, `todayHabits`, badge, `pendingBackupCount`) tự đồng bộ lại từ DB.

---

### 3.3. Phân tích đầy đủ 5 tình huống biên bắt buộc

1. **Người dùng đánh dấu hoàn thành rồi lập tức Undo:**
   - Lúc đang ghi lần 1 (`~10–30ms`), checkbox `disabled` để tránh double-tap cùng lúc; ngay khi `updateTask`/`updateHabit` hoàn tất, banner hiện ra (với `role="status"` hoặc nút `Hoàn tác` đủ `44px` và nút đóng `✕`) kèm timer **7 giây** (đủ thời gian đọc/chạm trên iPhone, dài hơn 5s để tránh hụt tay).
   - Bấm `Hoàn tác` → đối chiếu `updatedAt` khớp → ghi ngược trạng thái về DB → `refreshVaultState()` → Task quay lại ngay thẻ `"Việc đến hạn"` theo đúng thứ tự `sortTasks`, Habit trở về trạng thái cũ và badge giảm/tăng chính xác. Không tạo bản ghi trùng.

2. **Người dùng đánh dấu hoàn thành nhiều mục liên tiếp:**
   - **Trade-off thiết kế UI trên iPhone (`375×812`):**
     - *Lựa chọn A (Khuyến nghị — 1 slot Undo gần nhất):* Khi người dùng tick Task A rồi tick ngay Task B hoặc Habit C, banner hiển thị **1 thanh gọn duy nhất cho thao tác gần nhất** (reset timer 7s mới), không chồng 3–4 banner đẩy toàn bộ nội dung Home xuống dưới. **Trade-off rõ ràng:** Thao tác trước đó (Task A) mất nút Hoàn tác nhanh trên Home; người dùng vẫn sửa được ở `Quản lý → Công việc`.
     - *Lựa chọn B (1 slot cho Task + 1 slot cho Habit, hoặc stack tối đa 3 mục):* Cho phép Undo A sau khi đã tick B, nhưng tăng chiều cao banner (có thể chiếm 110–150px trên màn `375px`) và dễ gây nhầm khi tick-rồi-ẩn.
   - **Về tương tác nhanh:** Hiện tại `isUpdatingTask` / `isUpdatingHabit` khóa cả list trong ~10–30ms lúc ghi. Để không làm hụt tap khi tick 2 mục rất nhanh, nên giữ khóa tuần tự trong service/handler hoặc giữ nguyên lock ngắn có feedback opacity rõ (`0.65`) vì thao tác IndexedDB cục bộ rất nhanh; không chạy ghi song song 2 transaction không thứ tự lên cùng state.

3. **Người dùng chuyển sang module khác trước khi Undo:**
   - **Trade-off vị trí đặt Undo state:**
     - *Lựa chọn A (Khuyến nghị — State nằm trong `DashboardSection`):* Khi người dùng chuyển sang tab `Cài đặt` (hoặc bấm `"Quản lý →"` / thẻ ví), `DashboardSection` unmount → timer tự `clearTimeout` sạch sẽ và banner Undo đóng lại. Dữ liệu đã lưu chắc chắn trong IndexedDB nên sang `Tasks` hay `Habits` thấy ngay trạng thái mới nhất để sửa trực tiếp nếu muốn. Quay lại Home sẽ không bị hiện lại toast cũ gây rối.
     - *Lựa chọn B (Nâng state lên `UnlockedAppShell` trong `App.tsx`):* Cho phép đi vào `Tài chính` rồi quay lại Home trong 7s vẫn thấy banner Undo, nhưng khiến `App.tsx` phải gánh logic của Task/Habit hoặc đặt banner chồng lên các trang Settings không liên quan.
   - Do người dùng rời Home là đã rời ngữ cảnh thao tác nhanh, **Lựa chọn A gọn, sạch và ít rủi ro nhất**.

4. **Dữ liệu đã thay đổi từ một thao tác khác (ví dụ tab khác cùng origin, Restore Vault, hoặc sửa ở nơi khác):**
   - Kiểm tra `expectedGeneration !== vaultMeta.activeGeneration`, `!record`, hoặc `record.data.updatedAt !== undo.expectedUpdatedAt` sẽ chặn hoàn tác trước khi ghi bất kỳ byte nào.
   - Thay vì im lặng thất bại hoặc ghi đè dữ liệu mới, UI đóng banner Undo cũ và hiển thị một `.vault-error-banner` / thông báo rõ ràng giải thích rằng mục này đã thay đổi hoặc bị xóa nên không thể tự động hoàn tác.

5. **Ứng dụng bị đóng, refresh, hoặc Vault bị khóa (idle / manual lock) trong thời gian chờ Undo:**
   - **Dữ liệu:** An toàn 100% vì bước 1 đã lưu nguyên tử vào IndexedDB.
   - **Trạng thái RAM & Bảo mật:** Khi refresh/đóng app hoặc `lockVault()` xóa `vaultKey` (và `UnlockedAppShell` unmount), toàn bộ `undoState` (có chứa `title` plaintext của Task/Habit) và `setTimeout` bị giải phóng ngay lập tức, tuyệt đối không rò rỉ dữ liệu lên `localStorage` hay màn hình `LockGuard`, và không bao giờ chạy ghi ngầm sau khi mở khóa lại.

---

## 4. Thay đổi phụ nên cân nhắc (cần xác nhận trước khi triển khai)

Ngoài tính năng Undo cho Task & Habit trên Home, audit ghi nhận 2 điểm liên quan trực tiếp đến thao tác chạm trên Home (cần user/ChatGPT duyệt phạm vi trước khi làm):
1. **Giảm nguy cơ chạm nhầm toàn hàng trên Home (tùy chọn):** Thay vì bỏ `<label>` bọc cả dòng (sẽ làm nhỏ vùng bấm checkbox), giữ vùng bấm `>= 44px` nhưng nhờ **Undo banner** ở trên để giải quyết triệt để hậu quả chạm nhầm Task khi cuộn (hoặc tách phần chữ xem/mở rộng vs checkbox nếu muốn chặt hơn nữa — tuy nhiên giữ 1 chạm tick + có Undo 7s là UX chuẩn của Apple Reminders / Things trên iOS).
2. **Đồng bộ nút thẻ `"Mục tiêu"` trên Home (`DashboardSection.tsx:511-546`):** Đưa `"Quản lý →"` vào `.card-header-meta` giống 3 thẻ phía trên thay cho `"Xem chi tiết →"` ở đáy thẻ.
3. **Khắc phục 3 khe hở nhỏ trong `DashboardSection.tsx`:**
   - Tách try/catch giữa bước ghi `updateTask`/`updateHabit` và `refreshVaultState()` (nếu `refreshVaultState()` lỗi vẫn báo cảnh báo đồng bộ lại thay vì báo nhầm chưa lưu).
   - Cập nhật `todayKey` trong dependency của `useEffect` (hoặc re-fetch khi `todayKey` đổi lúc qua `00:00`), và hiển thị lỗi nhẹ thay vì im lặng `setDueTasks([])`/`setTodayHabits([])` nếu `listTasks`/`listHabits` lỗi.
   - Trong `habitService` / `DashboardSection`, chuẩn hóa hàm toggle Habit theo `dateKey` đọc từ `record.data` mới nhất thay vì dựa vào snapshot `habit.completedDates` trên React state.

---

## 5. Kịch bản kiểm thử đề xuất nếu triển khai Undo ở phase tiếp theo

Nếu phương án được duyệt triển khai, cần kiểm thử bắt buộc trên **Vitest (logic + InMemoryVaultRepository)** và **Chromium CDP (`375×812`, `390×844`, `430×932`)**:

1. **Task tick & Undo tức thì:** Tick 1 task đến hạn → item biến mất khỏi `"Việc đến hạn"` → banner `"Đã hoàn thành …"` + nút `Hoàn tác` hiện → bấm `Hoàn tác` → item quay lại đúng vị trí, không tạo bản ghi trùng, `completed === false` trong repository.
2. **Habit tick & bỏ tick rồi Undo:** Tick Habit hôm nay → badge tăng & gạch ngang → bấm `Hoàn tác` → trở lại chưa hoàn thành, lịch sử các ngày trước giữ nguyên nguyên vẹn; kiểm tra tương tự khi bấm *bỏ tick* rồi `Hoàn tác`.
3. **Chống ghi đè dữ liệu mới hơn:** Tạo `undoEntry` rồi sửa `title`/`notes` (hoặc sửa `activeDays` của Habit) trực tiếp qua `repository`/`TaskSection` làm thay đổi `updatedAt` → bấm `Hoàn tác` → xác nhận bị chặn an toàn, dữ liệu mới giữ nguyên, UI hiện thông báo không thể hoàn tác.
4. **Hết thời gian chờ & tự đóng banner:** Chờ hết timeout (hoặc bấm đóng) → banner biến mất sạch, không chạy mutation nào thêm.
5. **Tick nhiều mục liên tiếp:** Tick Task A rồi Task B (hoặc Task rồi Habit) → kiểm tra hành vi slot mới nhất, không lỗi race, không overflow chiều ngang, touch target nút `Hoàn tác` và `✕` đạt `>= 44px`.
6. **Chuyển tab & Khóa Vault trong lúc banner mở:** Bấm chuyển sang `Cài đặt` rồi quay lại `Trang chủ` → timer sạch, không treo UI, dữ liệu vẫn lưu đúng trong DB; khóa Vault giữa lúc banner mở → sạch RAM, mở khóa lại hiển thị đúng trạng thái mới nhất.
7. **Bundle isolation, ESLint, `npm run build`, `npm test`** đều phải PASS 100%, không làm vỡ Phase 5.2–5.3 PWA tests.

---

## 6. Quyết định cần người dùng / ChatGPT xác nhận trước khi triển khai

1. **Phạm vi Undo trên Home:** Áp dụng Undo banner cho **cả Task và Habit** hay chỉ **Task** (vì Habit vẫn nằm lại trên Home nên người dùng bấm lại được ngay, trong khi Task biến mất)? *(Đề xuất: Hỗ trợ cả Task và Habit cho nhất quán, vì Habit trên Home cũng có thể bấm nhầm khi cuộn).*
2. **Số lượng mục trong Undo banner:** Giữ **1 banner duy nhất cho thao tác gần nhất** (khuyến nghị cho màn `375px`) hay giữ hàng đợi nhiều Undo?
3. **Thời gian tự ẩn banner Undo:** **7 giây** (hay 5–8 giây) + có nút đóng thủ công `✕`.
4. **Có gộp các sửa nhỏ đi kèm ở mục 4** (đồng bộ `"Quản lý →"` ở header thẻ Mục tiêu, fix `todayKey` nửa đêm, fix lỗi silent `.catch` và toggle Habit theo bản ghi mới nhất từ DB) vào cùng đợt triển khai Phase 6.5 hay tách riêng?

---

## Xác nhận Audit

- **Chưa sửa bất kỳ file source code hay test nào** (chỉ tạo báo cáo này).
- **Không deploy production** hay thay đổi cấu hình Netlify.
- **Không đụng tới dữ liệu người dùng, Vault thật, IndexedDB, localStorage, Finance, Encryption, Backup/Restore, Google OAuth hay PWA Service Worker.**
- Đã dừng triển khai đúng yêu cầu để chờ ChatGPT / người dùng review.

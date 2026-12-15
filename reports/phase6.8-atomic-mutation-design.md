# PHASE 6.8 — ATOMIC MUTATION SAFETY DESIGN REVIEW

**Workspace:** `D:\MyLife`  
**Ngày đánh giá:** 2026-12-11  
**Loại phase:** **AUDIT + DESIGN ONLY** — Không chỉnh sửa source code, không thay đổi Vault/Encryption/IndexedDB schema/Finance/Backup/OAuth/PWA/Navigation, không deploy production.

---

## 1. Hiện trạng và nguyên nhân TOCTOU

### 1.1. Luồng Đọc → Kiểm tra → Mã hóa → Ghi hiện tại

Khi cập nhật một Task (`taskService.ts:90-133`), cập nhật/toggle một Habit (`habitService.ts:61-148`), hoặc thực hiện Undo (`homeUndoService.ts:85-182`), hệ thống đang đi qua 4 bước tách rời:

1. **TX 1 (`readonly`):** `repository.getDecryptedRecordById(vaultKey, id)` ([encryptedRepository.ts:1426-1435](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L1426-L1435)) đọc `EncryptedRecordEnvelope` từ `recordsStore` và gọi `decryptRecord` (WebCrypto AES-GCM `async`).
2. **Kiểm tra điều kiện trong RAM:** Service kiểm tra `record.data.updatedAt === params.expectedUpdatedAt` ([taskService.ts:107-114](file:///D:/MyLife/src/features/taskService.ts#L107-L114), [habitService.ts:106-113](file:///D:/MyLife/src/features/habitService.ts#L106-L113), [homeUndoService.ts:126-133, 159-167](file:///D:/MyLife/src/features/homeUndoService.ts#L126-L167)) và tạo `data.updatedAt` mới bằng `nextMonotonicIsoTimestamp()`.
3. **TX 2 (`readonly`) + Mã hóa RAM:** `repository.updateEncryptedRecord` ([encryptedRepository.ts:1394-1424](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L1394-L1424)) gọi `this.getEnvelopeById(params.id)` (TX 2), tạo `recordMetadata.updatedAt = new Date().toISOString()` (**chú ý: hiện chưa dùng monotonic timestamp!**), rồi chạy `await encryptRecord(key, recordMetadata, params.data)` với IV ngẫu nhiên 12 byte và AAD gắn chặt 6 trường `RecordMetadata` ([cryptoService.ts:145-157](file:///D:/MyLife/src/services/encryption/cryptoService.ts#L145-L157)).
4. **TX 3 (`readwrite`):** `this.updateEnvelope(nextEnvelope)` ([encryptedRepository.ts:938-1055](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L938-L1055)) đọc `existingReq = recordsStore.get([meta.activeGeneration, envelope.id])`, hiện **chỉ kiểm tra** `existingReq.result !== undefined`, `validateEncryptedEnvelope`, và `existingReq.result.module === envelope.module` rồi gọi ngay `recordsStore.put(envelope)` + tăng `meta.currentRevision`. Không kiểm tra `existingReq.result.updatedAt` hay phiên bản nào khác trước khi `put`.

### 1.2. Vì sao IndexedDB transaction không thể chờ WebCrypto Promise?

Theo đặc tả IndexedDB của trình duyệt, một transaction tự động commit (hoặc ném `TransactionInactiveError` khi gọi request tiếp theo) ngay khi event-loop microtask kết thúc mà không có `IDBRequest` mới đang chờ trong transaction đó. Vì `crypto.subtle.encrypt` / `crypto.subtle.decrypt` là Promise bất đồng bộ nằm ngoài `IDBRequest`, **không thể giữ một `readwrite` transaction mở xuyên qua WebCrypto**.

### 1.3. Cách `commitFinanceMutation` xử lý & Khả năng tái sử dụng

`EncryptedRepository.commitFinanceMutation` ([encryptedRepository.ts:752-812](file:///D:/MyLife/src/services/storage/encryptedRepository.ts#L752-L812)) giải quyết triệt để vấn đề này theo quy tắc *"Cipher work is completed before opening the IndexedDB readwrite transaction"*:
- Hoàn tất toàn bộ `encryptRecord` ở RAM trước.
- Sau đó mới mở TX `readwrite` trên `[STORE_META, STORE_RECORDS]`, đọc kiểm tra điều kiện **đồng bộ hoàn toàn trong callback `onsuccess`** trước khi thực hiện `put`/`delete`, và gọi `abortWithReason(...)` nếu phát hiện xung đột.
- **Khả năng tái sử dụng cho Task/Habit:** Hoàn toàn tái sử dụng được mô hình **"kiểm tra đồng bộ trong callback `onsuccess` của TX `readwrite` trước `put`"** ngay trong `updateEnvelope` (và `deleteRecord`), nhưng nên kiểm tra ở **cấp từng bản ghi (`existingReq.result.updatedAt`)** thay vì `meta.currentRevision` toàn cục để tránh conflict giả giữa các module độc lập.

---

## 2. Toàn bộ đường ghi liên quan & khả năng bỏ qua guard hiện nay

Qua rà soát đệ quy toàn bộ `src/**/*.ts(x)`, danh sách mọi đường ghi (`updateEncryptedRecord`, `deleteRecord`, `updateEnvelope`, `commitFinanceMutation`):

| Module / Service | Đường ghi sử dụng | Trạng thái Optimistic Guard hiện tại |
|---|---|---|
| **Tasks** ([taskService.ts:128,149](file:///D:/MyLife/src/features/taskService.ts#L128)) | `updateEncryptedRecord`, `deleteRecord` | `updateTask` có `expectedUpdatedAt?` tùy chọn: Home & Undo truyền; **khác:** `TaskSection.tsx` (`handleSubmit`, `handleToggle`) chưa truyền `expectedUpdatedAt`; `deleteTask` chưa có guard trước `deleteRecord`. |
| **Habits** ([habitService.ts:93,152,175](file:///D:/MyLife/src/features/habitService.ts#L93)) | `updateEncryptedRecord`, `deleteRecord` | `toggleHabitDate` (Home, Settings `markToday`, Undo) luôn truyền `expectedUpdatedAt` và chỉ đổi 1 `dateKey`. `HabitSection.submit` sửa metadata bỏ qua `expectedUpdatedAt` (có chủ đích để giữ `completedDates`), nhưng cả 2 đều vẫn gọi qua `updateEncryptedRecord` không có CAS trong TX 3. `deleteHabit` chưa có guard khi xóa. |
| **Finance v2** ([financeService.ts:196-341](file:///D:/MyLife/src/features/financeService.ts#L196)) | `commitFinanceMutation` | **Đã có CAS nguyên tử trong TX `readwrite`** (`expectedCurrentGeneration` + `expectedCurrentRevision`). Riêng hàm sửa/xóa giao dịch tháng cũ (`L286, 295`) vẫn dùng `updateEncryptedRecord`/`deleteRecord` không guard. |
| **Goals / Study Notes / Journal / Profile / Appearance** | `updateEncryptedRecord`, `deleteRecord` | Hiện không dùng guard ở tầng service lẫn tầng TX; `Appearance` đồng bộ idempotent lúc mở Vault. |
| **Test / Self-Test trực tiếp** ([storageSelfTest.ts:275](file:///D:/MyLife/src/services/storage/storageSelfTest.ts#L275), [backupSelfTest.ts:226](file:///D:/MyLife/src/services/backup/backupSelfTest.ts#L226)) | `updateEnvelope`, `updateEncryptedRecord` | Gọi trực tiếp repository trong DB tạm để kiểm thử M0.3/M0.5. |

**Kết luận mục 2:** Hiện tại dù có kiểm tra `updatedAt` ở RAM, bất kỳ caller nào không truyền guard (hoặc 2 tab đều truyền guard nhưng chạy song song qua cửa sổ 2–5ms trước TX 3) đều có thể bỏ qua kiểm tra vì **tầng `EncryptedRepository.updateEnvelope` và `deleteRecord` chưa thực thi compare-and-write trong transaction**.

---

## 3. So sánh các phương án thiết kế

| Tiêu chí | **Phương án A (Khuyến nghị): Per-Record Envelope CAS** (`expectedEnvelopeUpdatedAt` + monotonic `metadata.updatedAt` trong `updateEncryptedRecord`/`updateEnvelope`) | **Phương án B: Global Revision CAS** (`expectedCurrentRevision` kiểu `commitFinanceMutation`) | **Phương án C: RAM Guard / Web Locks API (`navigator.locks`)** |
|---|---|---|---|
| **Mức độ ngăn lost update** | **Ngăn 100% ở cấp bản ghi** (kể cả khi 2 tab đọc cùng lúc rồi race vào TX 3). Nếu bổ sung `expectedEnvelopeUpdatedAt?` cho `deleteRecord`, chặn luôn race sửa-vs-xóa. | Ngăn 100% ở cấp toàn Vault, **nhưng quá chặt**: mọi ghi ở Finance (`reconcileFinanceWeeks`), Profile hay Appearance làm Task/Habit & Undo bị báo conflict oan. | **RAM-only:** Không ngăn được TOCTOU liên tab (2 JS heap riêng). **Web Locks:** Phụ thuộc API trình duyệt, không chạy trong Vitest Node thuần và không bảo vệ caller gọi thẳng repository. |
| **Phạm vi sửa interface & implementation** | **Rất nhỏ, backward compatible:** Thêm optional `expectedEnvelopeUpdatedAt?: string` vào `UpdateEncryptedRecordParams<T>` (`vaultRepository.ts`, `encryptedRepository.ts`, `inMemoryRepository.ts`); dùng `nextMonotonicIsoTimestamp(existing.updatedAt)` cho `recordMetadata.updatedAt`; kiểm tra đồng bộ trong `updateEnvelope` (`existingReq.onsuccess`) trước `put()`. | Phải sửa `UpdateEncryptedRecordParams`, buộc mọi caller Task/Habit đọc và giữ `currentRevision`, làm phình payload state ở Home/Settings/Undo. | RAM-only không đạt yêu cầu. Web Locks cần thêm adapter platform và vẫn phải có CAS dự phòng trong IDB. |
| **Ảnh hưởng AES-GCM, AAD, IV & encryption flow** | **0% thay đổi mật mã:** `encryptRecord` vẫn chạy ngoài TX, vẫn sinh IV 12B mới, `buildCanonicalRecordAadBytes` và Inner-Outer Binding giữ nguyên 100%. `metadata.updatedAt` luôn là ISO-8601 hợp lệ và được xác thực bởi AAD. | **0% thay đổi mật mã.** | **0% thay đổi mật mã.** |
| **Ảnh hưởng Finance, Backup, dữ liệu cũ & module khác** | **0% ảnh hưởng ngược:** Tham số tùy chọn nên mọi caller cũ (`storageSelfTest`, `Goals`, `Journal`, `Finance`, `.mylife.json` cũ) tiếp tục chạy nguyên vẹn không cần sửa. | Gây false-conflict giữa Finance/Appearance với Tasks/Habits. | Không ảnh hưởng schema nhưng dễ gây timeout/treo lock trên iOS nếu tab bị OS suspend giữa chừng. |
| **Tương thích `InMemoryVaultRepository` & test harness** | **100% tương thích:** `InMemoryVaultRepository.updateEncryptedRecord` chỉ thêm cùng 1 kiểm tra `existing.updatedAt !== params.expectedEnvelopeUpdatedAt` và monotonic `metadata.updatedAt` (~6 dòng code). | Cần đồng bộ mock `expectedCurrentRevision` khắp các test hiện tại. | `navigator.locks` không có sẵn trong Node Vitest. |
| **Rủi ro deadlock, auto-commit, retry** | **Không thể deadlock** (IDB tự tuần tự hóa `readwrite` TX, bên trong TX chỉ kiểm tra đồng bộ không `await`). **Không bị auto-commit.** Khi conflict trả `MutationConflictError` sạch sẽ; UI chỉ reload lại dữ liệu mới nhất (không tự retry mù quáng để tránh ghi đè ý định người dùng). | Không deadlock, nhưng tỷ lệ retry/reject giả cao do xung đột chéo module. | Web Locks có thể giữ lock chờ lâu hoặc kẹt nếu browser tab bị Safari đóng băng khi giữ lock (dù trình duyệt thường giải phóng khi tab chết). |

---

## 4. Kiểm chứng bằng kịch bản mô phỏng (Scratch Runner, không sửa repo)

Đã chạy mô phỏng trực tiếp bằng Vite SSR loader (`phase6_8_toctou_sim.mjs` trong thư mục scratch ngoài `D:\MyLife`) trên `InMemoryVaultRepository` và `EncryptedRepository` + `fake-indexeddb` với dữ liệu tổng hợp hoàn toàn:

1. **Kiểm tra guard hiện tại (Tab A ghi xong trước khi Tab B gọi service):**
   - `tabBTaskConflict: true` (`MutationConflictError`), `tabBHabitConflict: true` (`MutationConflictError`).
   - Hai thao tác liên tiếp hợp lệ trên Task & Habit đều thành công, `seqHabitDates` bảo toàn đầy đủ `["2026-12-09", "2026-12-10", "2026-12-11"]`.
2. **Tái hiện lỗi TOCTOU thật trên `EncryptedRepository` hiện tại (Tab A & Tab B cùng vượt qua kiểm tra RAM trước TX 3):**
   - Tab B đọc `['2026-12-09']` + qua kiểm tra RAM + mã hóa xong, tạm dừng ngay trước `updateEnvelope`.
   - Tab A ghi `'2026-12-11'` thành công (`['2026-12-09', '2026-12-11']`).
   - Tab B tiếp tục chạy `updateEnvelope`: **kết quả `lostUpdateOccurred: true`**, DB chỉ còn `["2026-12-09", "2026-12-10"]` — **mất `'2026-12-11'` của Tab A**.
3. **Kiểm chứng Phương án A (Envelope CAS trước khi `put` trong TX 3):**
   - Lặp lại đúng kịch bản race ở trên với kiểm tra `currentEnv.updatedAt !== expectedEnvelopeUpdatedAt`:
   - `casConflictCaught: true` (`MutationConflictError`), Tab B bị từ chối và **dữ liệu của Tab A `["2026-12-09", "2026-12-11"]` được bảo toàn nguyên vẹn**.
   - Sau khi reload lại bản ghi mới nhất, 2 thao tác liên tiếp hợp lệ tiếp tục chạy bình thường, kết quả cuối là `["2026-12-09", "2026-12-10", "2026-12-11"]`.

---

## 5. Phương án khuyến nghị & Phạm vi thay đổi tối thiểu (nếu được duyệt triển khai ở phase sau)

**Khuyến nghị chọn Phương án A — Per-Record Envelope CAS**, với phạm vi chỉnh sửa gọn:

1. **`src/services/storage/encryptedRepository.ts` & `src/services/storage/vaultRepository.ts`:**
   - Thêm `expectedEnvelopeUpdatedAt?: string` vào `UpdateEncryptedRecordParams<T>`.
   - Đổi `recordMetadata.updatedAt` trong `updateEncryptedRecord` từ `new Date().toISOString()` sang `nextMonotonicIsoTimestamp(existingEnvelope.updatedAt)` để bảo đảm hai lần ghi trong cùng 1 mili-giây vẫn có `envelope.updatedAt` khác nhau tuyệt đối.
   - Truyền `expectedEnvelopeUpdatedAt` vào `updateEnvelope(nextEnvelope, { expectedUpdatedAt })` và kiểm tra **đồng bộ ngay trong `existingReq.onsuccess` trước `recordsStore.put(envelope)`** (ném `MutationConflictError` khi sai lệch).
   - *(Tùy chọn bổ sung cùng nguyên tắc)*: Thêm `expectedUpdatedAt?: string` vào `deleteRecord(id, expectedUpdatedAt?)` để chặn race sửa-vs-xóa.
2. **`src/testFixtures/inMemoryRepository.ts`:**
   - Áp dụng đúng logic `nextMonotonicIsoTimestamp(existing.updatedAt)` và kiểm tra `expectedEnvelopeUpdatedAt` để giữ parity 100% với `EncryptedRepository`.
3. **`src/features/taskService.ts`, `src/features/habitService.ts`, `src/features/homeUndoService.ts`:**
   - Truyền `expectedEnvelopeUpdatedAt: record.metadata.updatedAt` xuống `updateEncryptedRecord` khi caller cung cấp `expectedUpdatedAt` (và có thể cân nhắc bổ sung `expectedUpdatedAt` cho `TaskSection.tsx` nếu muốn đồng bộ cả màn Settings Tasks).

---

## 6. Những rủi ro cần người dùng / ChatGPT xác nhận trước khi triển khai

1. **Có mở rộng guard sang `TaskSection.tsx` (Settings) và `deleteRecord` (`deleteTask` / `deleteHabit`) không?**
   - Nếu áp dụng cho cả `TaskSection` và `deleteTask`/`deleteHabit`, cần lưu ý xử lý UI khi gặp `MutationConflictError` (tự reload danh sách mới nhất và báo người dùng thao tác lại).
2. **Trường hợp `HabitSection.submit()` (chỉ sửa `title`/`activeDays` khi giữ nguyên `completedDates` từ DB):**
   - Khi triển khai Phase 6.7, `HabitSection.submit()` cố ý *không* truyền `expectedUpdatedAt` để nếu Home vừa tick xong thì sửa tên Habit vẫn giữ được `completedDates` mới nhất từ DB. Tuy nhiên nếu chỉ truyền `expectedEnvelopeUpdatedAt: record.metadata.updatedAt` đọc **bên trong** `updateHabit()` lúc lưu (chỉ để khóa khoảng 2–5ms từ lúc đọc tới lúc `put` của chính lần gọi đó, chứ không so sánh với thời điểm mở form!), ta vừa bảo toàn `completedDates` mới nhất khi sửa thông tin, vừa đóng nốt cửa sổ TOCTOU 2–5ms! Cần xác nhận giữ hành vi này khi triển khai.
3. **Phạm vi chạm `EncryptedRepository` / `VaultRepository`:**
   - Đây là thay đổi ở tầng storage dùng chung (dù hoàn toàn backward-compatible và không đổi IndexedDB schema hay định dạng mã hóa), nên cần chạy lại toàn bộ `M0.2–M0.6` self-tests (`storageSelfTest`, `backupSelfTest`, `vaultLockSelfTest`, `cryptoSelfTest`, `financeSelfTest`) cùng Vitest sau khi sửa.

---

## Xác nhận tuân thủ

- **Chưa sửa bất kỳ file source code hay file test nào trong `D:\MyLife`.**
- **Không thay đổi** Vault, encryption, IndexedDB schema, Backup format, Finance, OAuth, Appearance, PWA hay Navigation.
- **Không đụng Vault thật** và **KHÔNG deploy production**.
- Dừng tại đây để ChatGPT và người dùng đánh giá trước khi quyết định triển khai Phase tiếp theo.

# MyLife — Phase AI-4.4: Privacy, Data Minimization & Security Architecture

- **Document ID:** `AI-4.4-PRIVACY-AND-DATA`
- **Status:** DESIGN-ONLY
- **Compliance Baseline:** `AI-DATA-PERMISSIONS-v1.1`, `AI-SECURITY-THREAT-MODEL-v1.1`, `AI_CLOUD_WORKSPACE_ENABLED = false`

---

## 1. Nguyên tắc dữ liệu tối thiểu (Data Minimization First)

Quest Intelligence chỉ được phép đọc **những gì thực sự cần thiết** và xử lý **tổng hợp tại Local Vault trước** trước khi bất kỳ tóm tắt nào đi ra lớp AI Gateway:

1. **Không bao giờ dump toàn bộ Vault** vào ngữ cảnh AI (cả tại local RAM lẫn qua Cloud Sync).
2. **Xử lý cục bộ trước (`Local-First Aggregation`):** Mọi phép đếm `completionRate`, `emaScore`, `deferRate`, `activeQuests`, `workloadState`, `goalProgressPct`, `habitCompletionRates` được tính thành bảng số tối giản tại máy người dùng.
3. **Tôn trọng khóa tuyệt đối (`AI_CLOUD_WORKSPACE_ENABLED = false`):** Không tự ý bật Cloud Sync, không lưu dữ liệu cá nhân thật lên Cloud/D1 cho tới khi có phê duyệt bảo mật và người dùng chủ động opt-in.

---

## 2. Phân loại quyền truy cập dữ liệu (Data Access Matrix)

| Dữ liệu / Module | Chế độ Local Intelligence (RAM tại máy) | Có thể đưa vào `ProgressIntelligenceSnapshot` tối thiểu? | Gửi tới Gemini / External LLM? | Quy tắc bảo vệ bắt buộc |
|---|---|---|---|---|
| **Finance (`finance`)** | **CẤM ĐỌC** trong Quest Intelligence | **CẤM VĨNH VIỄN** | **CẤM VĨNH VIỄN** | Khóa ở `projectionBuilder.ts`, `requestSchemas.ts`, `questValidation.ts` (`FORBIDDEN_SENSITIVE_FIELD`). |
| **Journal (`journal`)** | **CẤM ĐỌC** trong Quest Intelligence | **CẤM VĨNH VIỄN** | **CẤM VĨNH VIỄN** | Khóa ở mọi lớp. AI không được đọc hay suy luận nội tâm từ nhật ký. |
| **Vault Keys, Canary, Passphrase, Avatar (`profile`)** | **CẤM** (chỉ `displayName` ngắn tối đa 32 ký tự nếu scope `profile` mở) | Không | **CẤM** | Tuyệt đối không rời Vault. |
| **Study Notes (`study_notes`)** | Đọc metadata (`subjectName`, `noteTitle`, `updatedAt`) | Chỉ metadata (`subjectId`, `subjectName`, `noteTitle`) | Chỉ gửi `note.content` khi `contentOptIn === true` cho từng note cụ thể | Đọc mặc định chỉ là tên môn & tiêu đề bài học (`projectionBuilder.ts` L156). |
| **Quest History & Metrics (`quests`, `rpg_profile`)** | Đọc đầy đủ cục bộ để tính chỉ số | Chỉ số tổng hợp ẩn danh (`level`, `completionRate`, `targetDifficulty`, `maxMinutesHint`, `workloadState`, `topicCooldowns`) | Chỉ gửi **tóm tắt ngắn không PII** (ví dụ `preferredMinutes: 30`, `studyTargetDifficulty: "normal"`) | Không gửi nguyên văn toàn bộ lịch sử Vault hay chi tiết từng phiên cũ. |
| **Tasks & Goals (`tasks`, `goals`, `habits`)** | Đọc các mục đang mở (`!completed`) khi lập kế hoạch | Chỉ trong giới hạn (tối đa 15 Goal titles / `%`, 25 active Task refs, 20 Habit completion rates) | Chỉ khi user cấp `grantedScopes` tương ứng (`allowSendToGemini = true`) | Giữ nguyên danh sách chặn từ khóa nhạy cảm trước khi xuất. |
| **Google Calendar (`calendar`)** | Đọc sự kiện phiên đang mở để tính slot rảnh | Mặc định chỉ gửi **tổng số phút rảnh / khung bận (`freeWindowsMinutes`)** | Không gửi tiêu đề cuộc họp trừ khi user bật scope `calendar` & qua filter untrusted | **Untrusted input:** bọc trong `<untrusted_data>` + lọc prompt-injection trước khi vào prompt. |
| **TFT Focus Areas & Control Metrics (`tft`)** | Đọc `tftFocusAreas` & tỷ lệ hoàn thành Drill kiểm soát được | Chỉ mảng `tftFocusAreas` + đếm thống kê Drill | Chỉ khi scope `tft` được cấp | Không thu thập hoặc phán xét điểm thắng/thua/LP tự động ngoài kiểm soát user. |

---

## 3. Hợp đồng `ProgressIntelligenceSnapshot` tối thiểu (Privacy-Preserving)

Thay vì gửi danh sách hàng trăm bản ghi cá nhân sang AI Planner, bộ tổng hợp cục bộ chỉ xuất ra đúng cấu trúc tối giản (~1–2 KB):

```ts
export interface ProgressIntelligenceSnapshot {
  readonly schemaVersion: 1
  readonly generatedAtIso: string
  readonly snapshotDate: string        // YYYY-MM-DD
  readonly availableMinutesToday: number // Từ Calendar rảnh tổng hợp hoặc cấu hình user
  readonly workloadState: 'light' | 'balanced' | 'overloaded'
  readonly activeQuestCount: number
  readonly pendingProposalCount: number
  readonly openTaskCount: number
  readonly overdueTaskCount: number
  readonly byCategory: Readonly<Record<'study' | 'tft' | 'life', {
    readonly skillLevel: number
    readonly completionRate14d: number | null // null nếu < 3 mẫu
    readonly rejectRate14d: number | null
    readonly deferCount7d: number
    readonly targetDifficulty: 'easy' | 'normal' | 'hard' | 'epic'
    readonly maxMinutesHint: number
    readonly reEntrySessionsLeft: number
    readonly dominantDeferCause?: 'lack_of_time' | 'too_hard' | 'unclear' | 'priority_shift'
  }>>
  readonly blockedTopics48h: readonly string[] // Topic fingerprint hashes để dedup
}
```

**Tính chất bảo mật của snapshot trên:**
- Hoàn toàn không có `Finance`, `Journal`, nội dung `StudyNote`, `Task.notes`, tên sự kiện Calendar nhạy cảm, hay suy luận tâm lý/sức khỏe.
- Đủ thông tin để `DifficultyEvaluator`, `AdaptiveDifficulty`, và `QuestPrioritizer` đưa ra quyết định chính xác **kể cả khi chỉ chạy Deterministic Local Engine** (`0 VND`).

---

## 4. Lệch kiến trúc Sync cần đồng bộ ở bước Implementation tương lai (`syncValidator.ts`)

Trong quá trình khảo sát thực tế [syncValidator.ts](file:///d:/MyLife/src/services/aiSync/syncValidator.ts#L83-L124), ghi nhận:
- `applyCloudQuestProposalsToVault()` từ AI-2.1 hiện vẫn có nhánh gọi thẳng `createTask()` kèm ghi chú `[AI:${agentSource}]` khi `allowAutoCreateL2Quests = true`.
- Sau khi đã có `stageQuestProposal()` (AI-4.2) và `acceptQuestProposalRecord()` (AI-4.3), thiết kế AI-4.4 quy định rõ: **khi triển khai nối Sync Pull ở bước code tương lai, mọi đề xuất từ Cloud/Gateway bắt buộc chỉ được nạp qua `stageQuestProposal()` vào `'quests'` (`pending_approval`)**, tuyệt đối xóa bỏ nhánh tự động `createTask()` để bảo toàn 100% nguyên tắc Human Approval.

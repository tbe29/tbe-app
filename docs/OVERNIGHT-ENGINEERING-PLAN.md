# MYLIFE — OVERNIGHT AUTONOMOUS ENGINEERING PLAN (AI-4.4C → AI-4.7)

- **Workspace:** `D:\MyLife`
- **Scope:** Local-only Quest Intelligence System (`0 VND`, no Cloud/D1/Gemini/OAuth, no production deploy, no Vault/encryption/IndexedDB/Backup changes, no Finance/Journal access).

---

## 1. Kết quả Khảo sát Codebase (Initial Reconnaissance)

### 1.1. Các thành phần sẵn có đã kiểm chứng và tái sử dụng trực tiếp
- **Domain Foundation (`AI-4.1`):**
  - [questTypes.ts](file:///D:/MyLife/src/domain/quest/questTypes.ts), [questIds.ts](file:///D:/MyLife/src/domain/quest/questIds.ts), [questLifecycle.ts](file:///D:/MyLife/src/domain/quest/questLifecycle.ts), [questValidation.ts](file:///D:/MyLife/src/domain/quest/questValidation.ts), [xpEngine.ts](file:///D:/MyLife/src/domain/quest/xpEngine.ts).
  - Cung cấp sẵn `buildValidatedQuestProposal`, `presentProposalToUser`, `assertNoForbiddenProposalContent`, `computeNormalizedTitleHash`, các giới hạn RPG (`MAX_QUEST_XP_V1 = 200`, `DAILY_XP_CAP_V1 = 350`).
- **Vault Persistence & Lifecycle Services (`AI-4.2` → `AI-4.4A.2`):**
  - [questProposalService.ts](file:///D:/MyLife/src/features/quest/questProposalService.ts): `stageQuestProposal` (hỗ trợ idempotency qua `proposalId` & `idempotencyKey`, giới hạn `DEFAULT_MAX_PENDING_PROPOSALS = 3`, `DEFAULT_MAX_PROPOSALS_PER_DAY = 3`, `expectedGeneration` bắt buộc).
  - [questApprovalService.ts](file:///D:/MyLife/src/features/quest/questApprovalService.ts): atomic batch accept sang `Quest` + `TaskItem`, không tự accept bởi AI.
  - [questExecutionService.ts](file:///D:/MyLife/src/features/quest/questExecutionService.ts): `startQuestRecord`, `completeQuestRecord`, `inspectRpgConsistency`, `getRpgProfileWithEnvelopeMeta`, `listXpLedgerWithEnvelopeMeta`.
  - [goalService.ts](file:///D:/MyLife/src/features/goalService.ts), [studyNoteService.ts](file:///D:/MyLife/src/features/studyNoteService.ts), [habitService.ts](file:///D:/MyLife/src/features/habitService.ts), [taskService.ts](file:///D:/MyLife/src/features/taskService.ts): các API đọc an toàn đã qua runtime validator (`goals`, `study_notes`, `habits`, `tasks`).
  - [QuestApprovalSection.tsx](file:///D:/MyLife/src/features/quest/QuestApprovalSection.tsx): giao diện Settings hiện hữu cho duyệt và thực thi Quest.
- **Engines đã hoàn thành & kiểm chứng trước bước kế:**
  - `AI-4.4B`: [adaptiveDifficulty.ts](file:///D:/MyLife/src/domain/quest/adaptiveDifficulty.ts) + [adaptiveDifficultyService.ts](file:///D:/MyLife/src/features/quest/adaptiveDifficultyService.ts).
  - `AI-4.4C`: [progressIntelligence.ts](file:///D:/MyLife/src/domain/quest/progressIntelligence.ts) + [progressIntelligenceService.ts](file:///D:/MyLife/src/features/quest/progressIntelligenceService.ts).

---

## 2. Dependency Graph & Workstream Breakdown

```text
   [Vault Read-Only Permitted Modules]
   (quests, tasks, goals, study_notes, habits, rpg_profile, xp_ledger)
        │                          ▲ (NEVER finance / journal / calendar)
        ▼                          │
  [AI-4.4B Adaptive Difficulty Engine] ──┐
        │                                │
        ▼                                ▼
  [AI-4.4C Progress Intelligence] ──► [AI-4.4D Insight & Recommendation Engine]
                                                │
                                                ▼
                                      [AI-4.5 Deterministic Quest Planner]
                                                │
                                                ▼
                                      [AI-4.6 Integration Pipeline & Optional Safe UI]
                                      (Preview read-only vs User-triggered stageQuestProposal)
                                                │
                                                ▼
                                      [AI-4.7 Adversarial & Reliability QA (22 Scenarios)]
```

| Workstream | Mục tiêu chính | Điều kiện an toàn bắt buộc |
|---|---|---|
| **WS-1: AI-4.4C** *(Đã xong & tiếp tục kiểm chứng cùng toàn hệ)* | Phân tích tiến độ dài hạn cho Study/TFT/Life | Read-only, `causalInferenceAllowed: false`, không phạt nghỉ ngơi |
| **WS-2: AI-4.4D** | Insight & Recommendation Engine | `recommendationId` ổn định, `priority`, `reasoningCode`, `evidence`, `expectedBenefit`, `confidence`, `suggestedAction`, `expiresAt` / freshness policy; không bịa nội dung |
| **WS-3: AI-4.5** | Deterministic Quest Planner | Bám evidence + grounded Study/Goal/Habit/TFT focus; mọi candidate qua `buildValidatedQuestProposal`; không giả định 60–90p; tối đa 3 pending & 3/ngày |
| **WS-4: AI-4.6** | End-to-end Local Vault Integration | Tách `runQuestIntelligencePreview` (read-only) vs `runAndStageQuestIntelligencePipeline` (`stageQuestProposal`); session/generation guard; tích hợp nhỏ gọn vào `QuestApprovalSection` |
| **WS-5: AI-4.7** | Quality & Reliability Challenge | Phủ toàn bộ 22 kịch bản tấn công/biên + InMemory/IDB + Backup/Restore compatibility |

---

## 3. Ranh giới Bất biến Không Được Phá Vỡ
1. Mọi thay đổi chỉ chạy local, không deploy, không cloud/Gemini/OAuth/billing (`0 VND`).
2. Không sửa schema IndexedDB (`MYLIFE_DB_VERSION = 1`), encryption AES-GCM/PBKDF2, Backup Format, `xpEngine.ts`, `finance`, `journal`.
3. Không tạo `Quest` đã chấp nhận, không tạo `TaskItem`, không cộng `XP`, không sửa `RPGProfile` hay `GoalItem` trong pipeline phân tích/gợi ý/lập kế hoạch.
4. Nếu phát hiện lỗi hoặc giới hạn bất khả kháng liên quan schema/Vault, dừng phần phụ thuộc và báo cáo trung thực.

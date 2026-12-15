/**
 * 100% synthetic fixture builder validated against production models & validators.
 * Uses an ephemeral RAM AES-GCM key and InMemoryVaultRepository (zero IndexedDB).
 */

import {
  createWalletTransaction,
  getFinanceWeekId,
  getLocalFinanceDate,
  initializeFinanceWallet,
} from '../features/financeService'
import { createGoal, generateMilestoneId } from '../features/goalService'
import { createHabit } from '../features/habitService'
import { createJournalEntry } from '../features/journal/journalService'
import { stageQuestProposal } from '../features/quest/questProposalService'
import { savePersonalProfile } from '../features/settings/profileService'
import { createStudyNote } from '../features/studyNoteService'
import { createTask } from '../features/taskService'
import {
  PBKDF2_ITERATIONS,
  type VaultCanaryBundle,
} from '../services/encryption/cryptoService'
import { validateAppSettings } from '../services/validation/validators'
import type { AppSettings } from '../types/models'
import { InMemoryVaultRepository } from './inMemoryRepository'

function createSyntheticCanary(): VaultCanaryBundle {
  return {
    version: 1,
    kdfIterations: PBKDF2_ITERATIONS,
    kdfSalt: 'c3ludGhldGljLXNhbHQtZm9yLXBoYXNlNC10ZXN0',
    canaryIv: 'c3ludGhldGljLWl2',
    canaryCiphertext: 'c3ludGhldGljLWNpcGhlcnRleHQ=',
  }
}

export async function createSyntheticEphemeralKey(): Promise<CryptoKey> {
  return window.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

export interface SyntheticFixtureBundle {
  repository: InMemoryVaultRepository
  vaultKey: CryptoKey
  expectedBalances: { living: number; savings: number }
}

export async function seedSyntheticPhase4Fixture(options?: {
  appSettings?: Pick<AppSettings, 'themeMode' | 'accentColor'>
  includeQuestProposals?: boolean
}): Promise<SyntheticFixtureBundle> {
  const repository = new InMemoryVaultRepository()
  const vaultKey = await createSyntheticEphemeralKey()
  await repository.initializeVaultMetadata({ canary: createSyntheticCanary() })

  const today = getLocalFinanceDate()
  const currentWeekId = getFinanceWeekId(today)

  if (options?.appSettings) {
    const settings: AppSettings = {
      id: 'app_settings',
      themeMode: options.appSettings.themeMode,
      accentColor: options.appSettings.accentColor,
      displayDensity: 'comfortable',
      idleLockMinutes: 5,
      backupReminderDays: 7,
      updatedAt: new Date().toISOString(),
    }
    validateAppSettings(settings)
    await repository.createEncryptedRecord(vaultKey, {
      id: 'app_settings',
      module: 'settings',
      data: settings,
    })
  }

  await savePersonalProfile(
    repository,
    vaultKey,
    {
      displayName: 'Aoi Fixture',
      avatarDataUrl: null,
    },
    { expectedGeneration: 1 }
  )

  await initializeFinanceWallet({
    vaultKey,
    repository,
    livingOpeningBalance: 825_000,
    effectiveDate: currentWeekId,
  })
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'income',
      title: 'Trợ cấp tuần',
      amount: 500_000,
      date: today,
      category: 'Trợ cấp',
    },
  })
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'expense',
      title: 'Ăn trưa',
      amount: 125_000,
      date: today,
      category: 'Ăn uống',
    },
  })
  await createWalletTransaction({
    vaultKey,
    repository,
    input: {
      type: 'transfer',
      title: 'Tiết kiệm',
      amount: 100_000,
      date: today,
      category: 'Chuyển ví',
    },
  })

  await createTask({
    vaultKey,
    repository,
    input: {
      title: 'Kiểm tra responsive Home & Finance',
      notes: 'Dữ liệu tổng hợp dùng riêng cho Phase 4',
      dueDate: today,
    },
    expectedGeneration: 1,
  })

  await createGoal({
    vaultKey,
    repository,
    input: {
      title: 'Sống cân bằng',
      notes: 'Mục tiêu mẫu chuẩn hóa theo schema GoalItem',
      milestones: [
        { id: generateMilestoneId(), title: 'Tập thể dục 30 phút', completed: true },
        { id: generateMilestoneId(), title: 'Đọc sách 20 phút', completed: false },
      ],
    },
    expectedGeneration: 1,
  })

  const weekday = new Date().getDay()
  await createHabit({
    vaultKey,
    repository,
    input: {
      title: 'Đi bộ buổi sáng',
      activeDays: [weekday],
    },
    expectedGeneration: 1,
  })

  await createJournalEntry({
    vaultKey,
    repository,
    input: {
      title: 'Nhật ký fixture',
      content: 'Ghi chú tổng hợp trong bộ nhớ RAM cho kiểm thử UI.',
    },
    expectedGeneration: 1,
  })

  await createStudyNote({
    vaultKey,
    repository,
    input: {
      title: 'Ghi chú kiến trúc PWA',
      subject: 'Kỹ thuật',
      content: 'Fixture cô lập chạy trên InMemoryVaultRepository.',
    },
    expectedGeneration: 1,
  })

  if (options?.includeQuestProposals) {
    const nowIso = new Date().toISOString()
    await stageQuestProposal({
      vaultKey,
      repository,
      expectedGeneration: 1,
      nowIso,
      rawProposal: {
        proposalId: 'qpr_ui_study_1',
        guardLevel: 'L2',
        title: 'Ôn tập chủ động 45 phút chủ đề Hệ điều hành',
        description: 'Tóm tắt cơ chế deadlock và hoàn thành 5 câu tự kiểm tra.',
        category: 'study',
        difficulty: 'normal',
        estMinutes: 45,
        suggestedDeadline: today,
        expiresAt: '2099-12-31T23:59:59.000Z',
        acceptanceCriteria: [
          'Viết xong tối thiểu 3 ghi chú cốt lõi',
          'Đạt từ 4/5 câu tự kiểm tra trở lên',
        ],
        reason: 'Phù hợp tiến độ học tập tuần này.',
        source: {
          agentKey: 'study_agent',
          origin: 'ai_generated',
          idempotencyKey: 'idem_ui_study_1',
        },
        inputVersion: { projectionRevision: 1, vaultGeneration: 1, inputHash: 'a'.repeat(64) },
        createdAt: nowIso,
      },
    })
    await stageQuestProposal({
      vaultKey,
      repository,
      expectedGeneration: 1,
      nowIso,
      rawProposal: {
        proposalId: 'qpr_ui_tft_2',
        guardLevel: 'L2',
        title: 'Phân tích 2 trận xoay bài cấp 8 trên bàn đấu TFT',
        description: 'Ghi chú quyết định nâng cấp và giữ máu giai đoạn giữa trận.',
        category: 'tft',
        difficulty: 'hard',
        estMinutes: 60,
        suggestedDeadline: today,
        expiresAt: '2099-12-31T23:59:59.000Z',
        acceptanceCriteria: [
          'Ghi nhận 2 quyết định roll tiền tại vòng 4-1 hoặc 4-2',
          'Đánh giá 1 điểm cần cải thiện cho trận tiếp theo',
        ],
        reason: 'Tối ưu chiến thuật TFT theo mục tiêu kỹ năng.',
        source: {
          agentKey: 'tft_agent',
          origin: 'ai_generated',
          idempotencyKey: 'idem_ui_tft_2',
        },
        inputVersion: { projectionRevision: 1, vaultGeneration: 1, inputHash: 'b'.repeat(64) },
        createdAt: nowIso,
      },
    })
    await stageQuestProposal({
      vaultKey,
      repository,
      expectedGeneration: 1,
      nowIso,
      rawProposal: {
        proposalId: 'qpr_ui_life_3',
        guardLevel: 'L1',
        title: 'Dọn dẹp không gian học tập và chuẩn bị lịch ngày mai',
        description: 'Sắp xếp bàn làm việc gọn gàng trong 20 phút và chốt 3 việc ưu tiên.',
        category: 'life',
        difficulty: 'easy',
        estMinutes: 20,
        suggestedDeadline: today,
        expiresAt: '2099-12-31T23:59:59.000Z',
        acceptanceCriteria: [
          'Bàn học gọn sạch không còn đồ thừa',
          'Chốt danh sách việc ngày mai trước khi nghỉ',
        ],
        reason: 'Giữ nhịp sinh hoạt ổn định cuối ngày.',
        source: {
          agentKey: 'life_agent',
          origin: 'deterministic_rule',
          idempotencyKey: 'idem_ui_life_3',
        },
        inputVersion: { projectionRevision: 1, vaultGeneration: 1, inputHash: 'c'.repeat(64) },
        createdAt: nowIso,
      },
    })
  }

  // Mark seeded baseline as backed up so backup reminder does not crowd Home until mutated
  const seededMeta = await repository.getVaultMetadata()
  if (seededMeta) {
    await repository.markBackupExported(
      seededMeta.currentRevision,
      new Date().toISOString()
    )
  }

  return {
    repository,
    vaultKey,
    expectedBalances: { living: 1_100_000, savings: 100_000 },
  }
}

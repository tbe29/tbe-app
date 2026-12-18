/**
 * MyLife – Personal OS | Local Encrypted TFT Practice & Match Review Service (WS3)
 *
 * Lưu nhật ký luyện tập & phân tích lỗi TFT được mã hóa cục bộ trong Vault
 * (`module: 'tft_matches'`), tính thống kê Top 4 / Hạng TB / Lỗi lặp lại nhiều nhất,
 * và tạo đề xuất Quest cải thiện TFT ở trạng thái `pending_approval` (propose-only).
 */

import { sha256HexSync } from '../../domain/quest/hashUtil'
import { assertValidUnlockedVaultKey } from '../../services/backup/backupService'
import type { VaultRepository } from '../../services/storage/vaultRepository'
import { validateTftMatchReview } from '../../services/validation/validators'
import type {
  TftMatchReview,
  TftMistakeCategory,
  VaultMetadata,
} from '../../types/models'
import { getLocalDateKey } from '../../utils/dateKey'
import { assertProvidedExpectedGeneration } from '../mutationGuard'

export const TFT_MATCH_SCHEMA_VERSION = 1

export const TFT_MISTAKE_OPTIONS: ReadonlyArray<{
  readonly id: TftMistakeCategory
  readonly label: string
  readonly drillHint: string
}> = [
  {
    id: 'economy',
    label: 'Quản lý vàng / Eco (Stage 2–3)',
    drillHint: 'giữ mốc lợi tức 10/20/30/50 vàng đúng nhịp và tránh roll sớm vô nghĩa',
  },
  {
    id: 'positioning',
    label: 'Xếp bài & Đối đầu (Positioning)',
    drillHint: 'scout bàn đối thủ trước round quan trọng và đặt carry/tank né khống chế',
  },
  {
    id: 'rolling_tempo',
    label: 'Nhịp roll & Tempo cấp độ',
    drillHint: 'roll đúng cấp mục tiêu (Lv.6/7/8) và dừng roll khi đủ khung giữ máu',
  },
  {
    id: 'itemization',
    label: 'Ghép trang bị (Itemization)',
    drillHint: 'ưu tiên slam đồ giữ máu sớm cho carry/tank chính, không ôm mảnh quá lâu',
  },
  {
    id: 'pivot_transition',
    label: 'Xoay bài & Chuyển đội hình (Pivot)',
    drillHint: 'chuẩn bị sẵn tướng khung trên hàng chờ trước vòng xoay bài chủ chốt',
  },
  {
    id: 'augment_choice',
    label: 'Chọn Lõi công nghệ (Augments)',
    drillHint: 'chọn lõi phù hợp hướng đánh hiện tại (kinh tế / trang bị / giao tranh)',
  },
  {
    id: 'scouting',
    label: 'Check nhà & Đọc lobby (Scouting)',
    drillHint: 'kiểm tra ít nhất 2 lần mỗi stage để tránh tranh bài trùng không cần thiết',
  },
  {
    id: 'other',
    label: 'Lỗi chiến thuật khác',
    drillHint: 'ghi lại 1 quyết định sai lớn nhất và phương án thay thế ngay sau trận',
  },
]

export function getTftMistakeOption(category: TftMistakeCategory) {
  return (
    TFT_MISTAKE_OPTIONS.find((item) => item.id === category) ??
    TFT_MISTAKE_OPTIONS[TFT_MISTAKE_OPTIONS.length - 1]
  )
}

export interface CreateTftMatchReviewInput {
  placement: number
  compPlayed: string
  mistakeCategory: TftMistakeCategory
  lessonNote?: string
  durationMinutes?: number
  matchDate?: string
}

export interface TftMistakeCount {
  category: TftMistakeCategory
  label: string
  count: number
}

export interface TftPracticeStats {
  totalMatches: number
  top4Count: number
  winCount: number
  top4RatePercent: number
  avgPlacement: number | null
  topMistakes: TftMistakeCount[]
}

export function generateTftMatchId(): string {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return `tftm_${window.crypto.randomUUID()}`
  }
  return `tftm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

export function computeTftPracticeStats(
  matches: readonly TftMatchReview[]
): TftPracticeStats {
  const totalMatches = matches.length
  if (totalMatches === 0) {
    return {
      totalMatches: 0,
      top4Count: 0,
      winCount: 0,
      top4RatePercent: 0,
      avgPlacement: null,
      topMistakes: [],
    }
  }

  let top4Count = 0
  let winCount = 0
  let placementSum = 0
  const mistakeCounts = new Map<TftMistakeCategory, number>()

  for (const match of matches) {
    placementSum += match.placement
    if (match.placement <= 4) top4Count += 1
    if (match.placement === 1) winCount += 1
    mistakeCounts.set(
      match.mistakeCategory,
      (mistakeCounts.get(match.mistakeCategory) ?? 0) + 1
    )
  }

  const topMistakes: TftMistakeCount[] = [...mistakeCounts.entries()]
    .map(([category, count]) => ({
      category,
      label: getTftMistakeOption(category).label,
      count,
    }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category))

  return {
    totalMatches,
    top4Count,
    winCount,
    top4RatePercent: Math.round((top4Count / totalMatches) * 100),
    avgPlacement: Math.round((placementSum / totalMatches) * 10) / 10,
    topMistakes,
  }
}

export async function listTftMatchReviewsWithEnvelopeMeta(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
}): Promise<{
  matches: TftMatchReview[]
  envelopeUpdatedAtById: Record<string, string>
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const records = await params.repository.listDecryptedRecords<TftMatchReview>(
    params.vaultKey,
    'tft_matches'
  )
  const matches: TftMatchReview[] = []
  const envelopeUpdatedAtById: Record<string, string> = {}

  for (const record of records) {
    validateTftMatchReview(record.data)
    if (record.data.id !== record.metadata.id) {
      throw new Error('Phát hiện sai lệch ID bản ghi trận TFT.')
    }
    matches.push(record.data)
    envelopeUpdatedAtById[record.data.id] = record.metadata.updatedAt
  }

  matches.sort(
    (a, b) =>
      b.matchDate.localeCompare(a.matchDate) ||
      b.createdAt.localeCompare(a.createdAt)
  )
  return { matches, envelopeUpdatedAtById }
}

export async function createTftMatchReview(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  input: CreateTftMatchReviewInput
  expectedGeneration: number
}): Promise<{
  match: TftMatchReview
  vaultMeta: VaultMetadata
  envelopeUpdatedAt: string
}> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)

  const compPlayed = params.input.compPlayed.trim()
  if (!compPlayed) {
    throw new Error('Hãy nhập tên đội hình / bài đã chơi.')
  }
  const lessonNote = params.input.lessonNote?.trim()
  const now = new Date().toISOString()
  const matchDate = params.input.matchDate?.trim() || getLocalDateKey(new Date())

  const match: TftMatchReview = {
    id: generateTftMatchId(),
    placement: Math.round(params.input.placement),
    compPlayed: compPlayed.slice(0, 100),
    mistakeCategory: params.input.mistakeCategory,
    ...(lessonNote ? { lessonNote: lessonNote.slice(0, 1000) } : {}),
    ...(params.input.durationMinutes !== undefined
      ? { durationMinutes: Math.round(params.input.durationMinutes) }
      : {}),
    matchDate,
    createdAt: now,
    updatedAt: now,
  }
  validateTftMatchReview(match)

  const result = await params.repository.createEncryptedRecord<TftMatchReview>(
    params.vaultKey,
    {
      id: match.id,
      module: 'tft_matches',
      schemaVersion: TFT_MATCH_SCHEMA_VERSION,
      data: match,
      ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
    }
  )

  return {
    match,
    vaultMeta: result.vaultMeta,
    envelopeUpdatedAt: result.envelope.updatedAt,
  }
}

export async function deleteTftMatchReview(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  id: string
  expectedEnvelopeUpdatedAt?: string
  expectedGeneration: number
}): Promise<VaultMetadata> {
  assertValidUnlockedVaultKey(params.vaultKey)
  const expectedGeneration = assertProvidedExpectedGeneration(params)
  return params.repository.deleteRecord(params.id, {
    expectedModule: 'tft_matches',
    ...(params.expectedEnvelopeUpdatedAt !== undefined
      ? { expectedEnvelopeUpdatedAt: params.expectedEnvelopeUpdatedAt }
      : {}),
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
  })
}

/**
 * Tạo raw Quest Proposal hướng tới lỗi lặp lại nhiều nhất của người chơi TFT
 * (hoặc bài luyện nền tảng nếu chưa có trận nào) để gửi vào hàng đợi `pending_approval`.
 */
export function buildTftImprovementRawProposal(params: {
  stats: TftPracticeStats
  latestMatch?: TftMatchReview | null
  vaultGeneration: number
  nowIso?: string
}) {
  const nowIso = params.nowIso ?? new Date().toISOString()
  const nowMs = Date.parse(nowIso)
  const dateKey = nowIso.slice(0, 10)
  const focusMistake = params.stats.topMistakes[0]
  const option = focusMistake
    ? getTftMistakeOption(focusMistake.category)
    : getTftMistakeOption('economy')

  const focusCode = focusMistake ? focusMistake.category : 'fundamentals'
  const title = focusMistake
    ? `Luyện sửa lỗi TFT: ${option.label}`.slice(0, 118)
    : 'Phiên luyện nền tảng TFT & ghi log 2 trận'

  const description = focusMistake
    ? `Tập trung sửa lỗi "${option.label}" (${focusMistake.count}/${params.stats.totalMatches} trận gần đây) bằng cách ${option.drillHint}.`
    : 'Chơi tập trung 1–2 trận TFT hoặc xem lại VOD và ghi nhận đội hình, hạng trận cùng 1 điểm cần cải thiện.'

  const criteria = focusMistake
    ? [
        `Áp dụng nguyên tắc ${option.drillHint.slice(0, 110)}`,
        'Hoàn thành ít nhất 1 trận luyện tập có chủ đích và ghi kết quả vào Nhật ký TFT',
        'Rút ra 1 bài học cụ thể cho lần chơi kế tiếp',
      ]
    : [
        'Hoàn thành 1 phiên luyện tập TFT tập trung không xao nhãng',
        'Ghi lại hạng trận, đội hình và 1 lỗi cần sửa trong mục Luyện tập TFT',
      ]

  const reason = focusMistake
    ? `Lỗi "${option.label}" xuất hiện ${focusMistake.count} lần (Top 4: ${params.stats.top4RatePercent}%, Hạng TB: ${params.stats.avgPlacement ?? '—'}).`
    : 'Khởi động quy trình luyện TFT có chủ đích để xây dựng dữ liệu phân tích cá nhân.'

  const seed = `mylife:tft:proposal:v1:${dateKey}:${focusCode}:${params.stats.totalMatches}`
  const proposalId = `prop_tft_${sha256HexSync(seed).slice(0, 28)}`
  const idempotencyKey = `idem_tft_${sha256HexSync(`${seed}:idem`).slice(0, 28)}`
  const inputHash = sha256HexSync(
    JSON.stringify({
      dateKey,
      focusCode,
      totalMatches: params.stats.totalMatches,
      latestMatchId: params.latestMatch?.id ?? null,
      vaultGeneration: params.vaultGeneration,
    })
  )

  return {
    proposalId,
    guardLevel: 'L2' as const,
    title,
    description,
    category: 'tft' as const,
    difficulty: (params.stats.totalMatches >= 5 ? 'normal' : 'easy') as 'easy' | 'normal',
    estMinutes: 40,
    acceptanceCriteria: criteria,
    reason,
    source: {
      agentKey: 'tft_agent' as const,
      origin: 'deterministic_rule' as const,
      idempotencyKey,
    },
    inputVersion: {
      projectionRevision: Math.max(1, params.stats.totalMatches),
      vaultGeneration: params.vaultGeneration,
      inputHash,
    },
    createdAt: nowIso,
    expiresAt: new Date(nowMs + 7 * 86_400_000).toISOString(),
  }
}

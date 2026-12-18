/**
 * MyLife – Personal OS | TFT Match History Importer (Quick-Paste Offline & Riot Proxy)
 *
 * Hai cách nhập lịch sử đấu TFT (0₫):
 * 1. Dán nhanh offline (không cần key): hỗ trợ dòng tóm tắt `Top 2 | Fast 8 Học Viện | xếp bài`
 *    hoặc JSON trận từ Riot / MetaTFT.
 * 2. Tự động qua Worker Proxy (`POST /v1/tft/history`): chỉ giữ Riot API Key trong RAM
 *    (không bao giờ lưu `localStorage`, Vault, hay gửi ra ngoài ngoài proxy do người dùng chọn).
 */

import type { TftMistakeCategory } from '../../types/models'
import { getLocalDateKey } from '../../utils/dateKey'
import type { CreateTftMatchReviewInput } from './tftService'

export type TftImportRegion = 'VN2' | 'SEA' | 'KR' | 'JP1' | 'NA1' | 'EUW1'

export const TFT_IMPORT_REGIONS: ReadonlyArray<{
  readonly id: TftImportRegion
  readonly label: string
}> = [
  { id: 'VN2', label: 'Việt Nam (VN2)' },
  { id: 'SEA', label: 'Đông Nam Á (SEA)' },
  { id: 'KR', label: 'Hàn Quốc (KR)' },
  { id: 'JP1', label: 'Nhật Bản (JP1)' },
  { id: 'NA1', label: 'Bắc Mỹ (NA1)' },
  { id: 'EUW1', label: 'Châu Âu Tây (EUW1)' },
]

export interface ParsedTftImportMatch extends CreateTftMatchReviewInput {
  readonly sourceId: string
}

function mapMistakeKeyword(raw: string): TftMistakeCategory {
  const s = raw.toLowerCase()
  if (/(eco|vàng|gold|tiền|kinh tế|lợi tức)/.test(s)) return 'economy'
  if (/(xếp|position|vị trí|góc|né)/.test(s)) return 'positioning'
  if (/(roll|tempo|lên cấp|nhịp)/.test(s)) return 'rolling_tempo'
  if (/(đồ|item|trang bị|slam|mảnh)/.test(s)) return 'itemization'
  if (/(xoay|pivot|chuyển bài)/.test(s)) return 'pivot_transition'
  if (/(lõi|augment)/.test(s)) return 'augment_choice'
  if (/(scout|check|lobby|tranh bài)/.test(s)) return 'scouting'
  return 'other'
}

/**
 * Phân tích văn bản dán nhanh (1 dòng / trận) hoặc mảng JSON trận TFT thành danh sách sẵn sàng nhập Vault.
 * Ví dụ dòng hợp lệ:
 * - `Top 2 | Fast 8 Học Viện | xếp bài | Chưa đổi góc carry round cuối`
 * - `#6 | Đấu Sĩ | eco`
 */
export function parseQuickTftPaste(
  rawText: string,
  defaultDateKey: string = getLocalDateKey(new Date())
): ParsedTftImportMatch[] {
  const trimmed = rawText.trim()
  if (!trimmed) return []

  // Try JSON payload first (array of matches or { matches: [...] })
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const rows = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            'matches' in parsed &&
            Array.isArray((parsed as { matches: unknown }).matches)
          ? (parsed as { matches: unknown[] }).matches
          : []
      const results: ParsedTftImportMatch[] = []
      rows.forEach((row, index) => {
        if (!row || typeof row !== 'object') return
        const rec = row as Record<string, unknown>
        const placement = Number(rec.placement)
        const comp = typeof rec.compPlayed === 'string' ? rec.compPlayed.trim() : ''
        if (!Number.isInteger(placement) || placement < 1 || placement > 8 || !comp) {
          return
        }
        const rawMistake =
          typeof rec.mistakeCategory === 'string'
            ? rec.mistakeCategory
            : typeof rec.suggestedMistakeCategory === 'string'
              ? rec.suggestedMistakeCategory
              : 'other'
        results.push({
          sourceId:
            typeof rec.riotMatchId === 'string'
              ? rec.riotMatchId
              : `json_${index}_${placement}`,
          placement,
          compPlayed: comp.slice(0, 80),
          mistakeCategory: mapMistakeKeyword(rawMistake),
          lessonNote:
            typeof rec.lessonNote === 'string' ? rec.lessonNote.trim().slice(0, 260) : '',
          durationMinutes:
            typeof rec.durationMinutes === 'number' && Number.isFinite(rec.durationMinutes)
              ? Math.max(5, Math.min(120, Math.round(rec.durationMinutes)))
              : 32,
          matchDate:
            typeof rec.matchDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rec.matchDate)
              ? rec.matchDate
              : defaultDateKey,
        })
      })
      if (results.length > 0) return results.slice(0, 15)
    } catch {
      // Fallback to line-by-line shorthand parser
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  const parsedLines: ParsedTftImportMatch[] = []
  lines.forEach((line, idx) => {
    const parts = line.split(/[|,;]/).map((p) => p.trim()).filter(Boolean)
    const rankMatch = line.match(/(?:top\s*|#\s*|hạng\s*)?([1-8])\b/i)
    if (!rankMatch) return
    const placement = Number(rankMatch[1])

    const compCandidate =
      parts.length >= 2
        ? parts[1]
        : line.replace(/(?:top\s*|#\s*|hạng\s*)[1-8]\b/i, '').trim()
    const compPlayed = (compCandidate || `Trận TFT #${placement}`).slice(0, 80)
    const mistakeRaw = parts[2] ?? line
    const lessonNote = (parts.slice(3).join(' · ') || '').slice(0, 260)

    parsedLines.push({
      sourceId: `paste_${idx}_${placement}_${compPlayed.slice(0, 12)}`,
      placement,
      compPlayed,
      mistakeCategory: mapMistakeKeyword(mistakeRaw),
      lessonNote,
      durationMinutes: 32,
      matchDate: defaultDateKey,
    })
  })

  return parsedLines.slice(0, 15)
}

export function splitRiotId(riotId: string): { gameName: string; tagLine: string } | null {
  const clean = riotId.trim()
  const hashIdx = clean.lastIndexOf('#')
  if (hashIdx <= 0 || hashIdx >= clean.length - 1) return null
  const gameName = clean.slice(0, hashIdx).trim()
  const tagLine = clean.slice(hashIdx + 1).trim()
  if (!gameName || !tagLine || gameName.length > 32 || tagLine.length > 10) {
    return null
  }
  return { gameName, tagLine }
}

/**
 * Kéo lịch sử đấu TFT thông qua Worker proxy cục bộ hoặc Cloudflare Worker của riêng bạn.
 * `riotApiKey` chỉ nằm trong RAM và truyền qua header `X-Riot-Token`, không bao giờ lưu trữ.
 */
export async function fetchTftHistoryViaProxy(params: {
  proxyBaseUrl: string
  riotId: string
  region: TftImportRegion
  riotApiKey: string
  count?: number
  fetchImpl?: typeof fetch
}): Promise<{ riotId: string; matches: ParsedTftImportMatch[] }> {
  const split = splitRiotId(params.riotId)
  if (!split) {
    throw new Error('Riot ID chưa đúng định dạng. Ví dụ hợp lệ: TenGame#VN2')
  }
  const cleanKey = params.riotApiKey.trim()
  if (!/^RGAPI-[A-Za-z0-9-]{8,96}$/.test(cleanKey)) {
    throw new Error('Riot API Key phải bắt đầu bằng "RGAPI-" (lấy miễn phí tại developer.riotgames.com).')
  }
  const base = params.proxyBaseUrl.trim().replace(/\/+$/, '')
  if (!/^https?:\/\/.+/.test(base)) {
    throw new Error('URL Worker Proxy không hợp lệ (ví dụ: http://127.0.0.1:8787).')
  }

  const fetchFn = params.fetchImpl ?? fetch
  const res = await fetchFn(`${base}/v1/tft/history`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Riot-Token': cleanKey,
    },
    body: JSON.stringify({
      gameName: split.gameName,
      tagLine: split.tagLine,
      region: params.region,
      count: params.count ?? 5,
    }),
  })

  const payload = (await res.json().catch(() => null)) as
    | {
        ok?: boolean
        message?: string
        riotId?: string
        matches?: Array<{
          riotMatchId: string
          placement: number
          matchDate: string
          durationMinutes: number
          compPlayed: string
          suggestedMistakeCategory: TftMistakeCategory
          lessonNote: string
        }>
      }
    | null

  if (!res.ok || !payload?.ok) {
    throw new Error(
      payload?.message || `Không thể lấy lịch sử đấu TFT từ proxy (HTTP ${res.status}).`
    )
  }

  const matches: ParsedTftImportMatch[] = (payload.matches ?? []).map((item) => ({
    sourceId: item.riotMatchId,
    placement: item.placement,
    compPlayed: item.compPlayed,
    mistakeCategory: item.suggestedMistakeCategory,
    lessonNote: item.lessonNote,
    durationMinutes: item.durationMinutes,
    matchDate: item.matchDate,
  }))

  return {
    riotId: payload.riotId ?? `${split.gameName}#${split.tagLine}`,
    matches,
  }
}

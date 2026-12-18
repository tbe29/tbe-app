/**
 * MyLife AI Gateway | Riot TFT Match History Proxy (`POST /v1/tft/history`)
 *
 * Bảo mật & Quyền riêng tư:
 * - Header `X-Riot-Token` chỉ đọc tạm thời trong RAM cho phiên request hiện tại,
 *   TUYỆT ĐỐI KHÔNG log, KHÔNG lưu D1, KHÔNG trả lại trong body/error.
 * - Chỉ kéo dữ liệu trận TFT công khai của Riot Games API, không chạm Finance/Journal.
 * - Hoạt động hoàn toàn 0₫ trên Wrangler local (`127.0.0.1:8787`) hoặc Cloudflare Workers Free Tier.
 */

export type TftProxyRegion = 'VN2' | 'SEA' | 'KR' | 'JP1' | 'NA1' | 'EUW1'

export interface NormalizedTftProxyMatch {
  readonly riotMatchId: string
  readonly placement: number
  readonly matchDate: string
  readonly durationMinutes: number
  readonly compPlayed: string
  readonly level: number
  readonly lastRound: number
  readonly suggestedMistakeCategory:
    | 'economy'
    | 'positioning'
    | 'rolling_tempo'
    | 'itemization'
    | 'pivot_transition'
    | 'augment_choice'
    | 'scouting'
    | 'other'
  readonly lessonNote: string
}

interface RiotAccountResponse {
  puuid?: string
  gameName?: string
  tagLine?: string
}

interface RiotTftTrait {
  name?: string
  num_units?: number
  tier_current?: number
}

interface RiotTftUnit {
  character_id?: string
  tier?: number
  itemNames?: string[]
}

interface RiotTftParticipant {
  puuid?: string
  placement?: number
  level?: number
  last_round?: number
  time_eliminated?: number
  traits?: RiotTftTrait[]
  units?: RiotTftUnit[]
}

interface RiotTftMatchResponse {
  metadata?: { match_id?: string }
  info?: {
    game_datetime?: number
    game_length?: number
    participants?: RiotTftParticipant[]
  }
}

const REGION_CLUSTERS: Record<
  TftProxyRegion,
  { readonly account: 'asia' | 'americas' | 'europe'; readonly match: 'sea' | 'asia' | 'americas' | 'europe' }
> = {
  VN2: { account: 'asia', match: 'sea' },
  SEA: { account: 'asia', match: 'sea' },
  KR: { account: 'asia', match: 'asia' },
  JP1: { account: 'asia', match: 'asia' },
  NA1: { account: 'americas', match: 'americas' },
  EUW1: { account: 'europe', match: 'europe' },
}

export function resolveTftCorsHeaders(origin: string | null): Record<string, string> {
  const allowed =
    origin !== null &&
    (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin) ||
      origin === 'https://lucent-chebakia-a74962.netlify.app')
  return {
    'Access-Control-Allow-Origin': allowed && origin ? origin : 'http://127.0.0.1:4173',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Riot-Token',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
}

function cleanRiotName(raw: string): string {
  return raw
    .replace(/^TFT\d+_/i, '')
    .replace(/^Set\d+_/i, '')
    .replace(/_/g, ' ')
    .trim()
}

function inferMistakeFromParticipant(p: RiotTftParticipant): NormalizedTftProxyMatch['suggestedMistakeCategory'] {
  const placement = typeof p.placement === 'number' ? p.placement : 4
  const level = typeof p.level === 'number' ? p.level : 8
  const lastRound = typeof p.last_round === 'number' ? p.last_round : 30
  if (placement >= 6 && level <= 7 && lastRound <= 28) return 'economy'
  if (placement >= 5 && level <= 8) return 'rolling_tempo'
  if (placement >= 3 && placement <= 5) return 'positioning'
  return 'scouting'
}

export function normalizeRiotTftMatch(
  rawMatch: RiotTftMatchResponse,
  puuid: string
): NormalizedTftProxyMatch | null {
  const participants = rawMatch.info?.participants
  if (!Array.isArray(participants)) return null
  const me = participants.find((p) => p.puuid === puuid)
  if (!me) return null

  const placement = Math.max(1, Math.min(8, Math.round(Number(me.placement ?? 4))))
  const level = Math.max(1, Math.min(11, Math.round(Number(me.level ?? 8))))
  const lastRound = Math.max(1, Math.round(Number(me.last_round ?? 28)))
  const durationMinutes = Math.max(
    5,
    Math.min(90, Math.round(Number(me.time_eliminated ?? rawMatch.info?.game_length ?? 1800) / 60))
  )

  const gameDatetime =
    typeof rawMatch.info?.game_datetime === 'number' && rawMatch.info.game_datetime > 0
      ? new Date(rawMatch.info.game_datetime)
      : new Date()
  const matchDate = gameDatetime.toISOString().slice(0, 10)

  const activeTraits = (me.traits ?? [])
    .filter((t) => (t.tier_current ?? 0) > 0 && typeof t.name === 'string')
    .sort((a, b) => (b.num_units ?? 0) - (a.num_units ?? 0))
    .slice(0, 3)
    .map((t) => `${t.num_units ?? ''} ${cleanRiotName(t.name!)}`.trim())

  const topUnits = (me.units ?? [])
    .filter((u) => typeof u.character_id === 'string')
    .sort((a, b) => (b.itemNames?.length ?? 0) - (a.itemNames?.length ?? 0))
    .slice(0, 3)
    .map((u) => cleanRiotName(u.character_id!))

  const compPlayed =
    activeTraits.length > 0
      ? activeTraits.slice(0, 2).join(' · ').slice(0, 76)
      : topUnits.length > 0
        ? topUnits.join(' / ').slice(0, 76)
        : `Đội hình Lv.${level}`

  const lessonParts = [`Riot TFT Lv.${level}`, `Round ${lastRound}`]
  if (activeTraits.length > 0) lessonParts.push(`Tộc/Hệ: ${activeTraits.join(', ')}`)
  if (topUnits.length > 0) lessonParts.push(`Chủ lực: ${topUnits.join(', ')}`)

  return {
    riotMatchId: rawMatch.metadata?.match_id ?? `riot_${matchDate}_${placement}`,
    placement,
    matchDate,
    durationMinutes,
    compPlayed,
    level,
    lastRound,
    suggestedMistakeCategory: inferMistakeFromParticipant(me),
    lessonNote: lessonParts.join(' · ').slice(0, 240),
  }
}

function mapRiotHttpError(status: number): { status: number; code: string; message: string } {
  if (status === 401 || status === 403) {
    return {
      status: 401,
      code: 'RIOT_API_KEY_INVALID',
      message:
        'Riot API Key không hợp lệ hoặc đã hết hạn 24 giờ. Hãy tạo lại key tại developer.riotgames.com.',
    }
  }
  if (status === 404) {
    return {
      status: 404,
      code: 'RIOT_ACCOUNT_NOT_FOUND',
      message: 'Không tìm thấy Riot ID này. Hãy kiểm tra lại định dạng TenGame#Tag và máy chủ.',
    }
  }
  if (status === 429) {
    return {
      status: 429,
      code: 'RIOT_RATE_LIMITED',
      message: 'Riot API đang giới hạn tốc độ truy vấn. Vui lòng đợi vài giây rồi thử lại.',
    }
  }
  return {
    status: 502,
    code: 'RIOT_UPSTREAM_ERROR',
    message: `Riot Games API phản hồi mã lỗi ${status}. Vui lòng thử lại sau.`,
  }
}

export async function handleTftHistoryProxyRequest(
  request: Request,
  bodyText: string,
  options?: { fetchImpl?: typeof fetch }
): Promise<Response> {
  const origin = request.headers.get('Origin')
  const corsHeaders = resolveTftCorsHeaders(origin)
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...corsHeaders,
      },
    })

  const riotToken = (request.headers.get('X-Riot-Token') ?? '').trim()
  if (!riotToken || !/^RGAPI-[A-Za-z0-9-]{8,96}$/.test(riotToken)) {
    return json(
      {
        ok: false,
        code: 'MISSING_OR_INVALID_RIOT_TOKEN',
        message:
          'Thiếu hoặc sai định dạng header X-Riot-Token (bắt đầu bằng RGAPI-…). Key chỉ dùng tạm thời và không lưu trên server.',
      },
      400
    )
  }

  let parsed: Record<string, unknown>
  try {
    const raw = JSON.parse(bodyText || '{}') as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid')
    }
    parsed = raw as Record<string, unknown>
  } catch {
    return json(
      { ok: false, code: 'INVALID_JSON', message: 'Payload JSON không hợp lệ.' },
      400
    )
  }

  const gameName = typeof parsed.gameName === 'string' ? parsed.gameName.trim() : ''
  const tagLine = typeof parsed.tagLine === 'string' ? parsed.tagLine.trim().replace(/^#/, '') : ''
  const regionRaw = typeof parsed.region === 'string' ? parsed.region.trim().toUpperCase() : 'VN2'
  const countRaw = typeof parsed.count === 'number' ? Math.round(parsed.count) : 5
  const count = Math.max(1, Math.min(10, Number.isFinite(countRaw) ? countRaw : 5))

  if (!gameName || gameName.length > 32 || !tagLine || tagLine.length > 10) {
    return json(
      {
        ok: false,
        code: 'INVALID_RIOT_ID',
        message: 'Hãy nhập đúng Riot ID gồm Tên (<=32 ký tự) và Tag (VD: TenGame#VN2).',
      },
      400
    )
  }

  const cluster = REGION_CLUSTERS[regionRaw as TftProxyRegion]
  if (!cluster) {
    return json(
      {
        ok: false,
        code: 'UNSUPPORTED_REGION',
        message: 'Máy chủ không được hỗ trợ. Chọn VN2, SEA, KR, JP1, NA1 hoặc EUW1.',
      },
      400
    )
  }

  const fetchFn = options?.fetchImpl ?? fetch
  const riotHeaders = { 'X-Riot-Token': riotToken }

  try {
    // 1. Resolve PUUID via Riot Account-v1
    const accountUrl = `https://${cluster.account}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`
    const accRes = await fetchFn(accountUrl, { method: 'GET', headers: riotHeaders })
    if (!accRes.ok) {
      const mapped = mapRiotHttpError(accRes.status)
      return json({ ok: false, code: mapped.code, message: mapped.message }, mapped.status)
    }
    const account = (await accRes.json()) as RiotAccountResponse
    if (!account.puuid) {
      return json(
        { ok: false, code: 'RIOT_PUUID_MISSING', message: 'Riot API không trả về PUUID cho tài khoản này.' },
        502
      )
    }

    // 2. Fetch recent TFT match IDs
    const idsUrl = `https://${cluster.match}.api.riotgames.com/tft/match/v1/matches/by-puuid/${encodeURIComponent(account.puuid)}/ids?start=0&count=${count}`
    const idsRes = await fetchFn(idsUrl, { method: 'GET', headers: riotHeaders })
    if (!idsRes.ok) {
      const mapped = mapRiotHttpError(idsRes.status)
      return json({ ok: false, code: mapped.code, message: mapped.message }, mapped.status)
    }
    const matchIds = (await idsRes.json()) as unknown
    if (!Array.isArray(matchIds) || matchIds.length === 0) {
      return json({
        ok: true,
        riotId: `${account.gameName ?? gameName}#${account.tagLine ?? tagLine}`,
        region: regionRaw,
        matches: [],
      })
    }

    // 3. Fetch details for each match (capped at count <= 10)
    const normalized: NormalizedTftProxyMatch[] = []
    for (const rawId of matchIds.slice(0, count)) {
      if (typeof rawId !== 'string' || !rawId.trim()) continue
      const detailUrl = `https://${cluster.match}.api.riotgames.com/tft/match/v1/matches/${encodeURIComponent(rawId)}`
      const detailRes = await fetchFn(detailUrl, { method: 'GET', headers: riotHeaders })
      if (!detailRes.ok) continue
      const matchJson = (await detailRes.json()) as RiotTftMatchResponse
      const parsedMatch = normalizeRiotTftMatch(matchJson, account.puuid)
      if (parsedMatch) normalized.push(parsedMatch)
    }

    return json({
      ok: true,
      riotId: `${account.gameName ?? gameName}#${account.tagLine ?? tagLine}`,
      region: regionRaw,
      matches: normalized,
    })
  } catch {
    return json(
      {
        ok: false,
        code: 'RIOT_NETWORK_ERROR',
        message: 'Không thể kết nối tới Riot Games API từ Worker proxy.',
      },
      502
    )
  }
}

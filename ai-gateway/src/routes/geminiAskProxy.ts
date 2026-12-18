/**
 * MyLife AI Gateway | Zero-Context Gemini Ask Proxy (`POST /v1/ai/gemini-ask`)
 *
 * Nguyên tắc bảo mật & chi phí (0₫ Free Tier):
 * - STRICT ZERO-CONTEXT: Chỉ nhận câu hỏi tự do (`prompt`) + tối đa 6 lượt hội thoại gần nhất;
 *   từ chối mọi trường ngữ cảnh Vault/Finance/Journal và chặn dấu hiệu dữ liệu nhạy cảm.
 * - PROXY-ONLY: Trình duyệt KHÔNG gọi trực tiếp Google; mọi request đi qua Worker này.
 * - KEY SAFETY: Ưu tiên `env.GEMINI_API_KEY` (.dev.vars / Cloudflare Secret); tùy chọn
 *   fallback `X-Gemini-Key` tạm trong RAM nếu server chưa cấu hình. TUYỆT ĐỐI KHÔNG log,
 *   KHÔNG lưu D1, KHÔNG trả key trong response/error, truyền bằng header `x-goog-api-key`.
 * - FAIL-CLOSED: Chặn ngay khi `EMERGENCY_STOP=true`, thiếu key, hoặc model ngoài danh sách Free Tier.
 */

import { isPlaceholderOrInvalidApiKey } from '../providers/aiProvider.ts'
import type { GatewayEnv } from '../types.ts'

export const ALLOWED_GEMINI_ASK_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
] as const

export type AllowedGeminiAskModel = (typeof ALLOWED_GEMINI_ASK_MODELS)[number]

const ALLOWED_MODEL_SET = new Set<string>(ALLOWED_GEMINI_ASK_MODELS)
const MAX_PROMPT_CHARS = 1500
const MAX_HISTORY_TURNS = 6
const MAX_HISTORY_TURN_CHARS = 1000
const MAX_OUTPUT_TOKENS = 1024
const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 48_000

const FORBIDDEN_REQUEST_KEYS = new Set([
  'vault',
  'vaultkey',
  'finance',
  'journal',
  'livingwallet',
  'savingswallet',
  'tasks',
  'notes',
  'studynotes',
  'calendar',
  'context',
  'syntheticcontext',
  'passphrase',
  'backuppassword',
])

const SENSITIVE_TEXT_PATTERNS =
  /\b(pbkdf2|aes-gcm|backuppassword|refresh_token|access_token|livingwallet|savingswallet|journalentries|indexeddb|vault_key)\b|AIza[0-9A-Za-z_-]{10,}|ya29\.[0-9A-Za-z._-]+|RGAPI-[A-Za-z0-9-]{8,}/i

const ZERO_CONTEXT_SYSTEM_INSTRUCTION =
  'Bạn là trợ lý hỏi đáp kiến thức tổng quát trong ứng dụng MyLife (chế độ Zero-Context). ' +
  'Trả lời bằng tiếng Việt rõ ràng, súc tích, thực tế và có cấu trúc gọn gàng cho màn hình điện thoại. ' +
  'Bạn không có quyền truy cập dữ liệu cá nhân, tài chính hay nhật ký của người dùng; không bịa đặt thông tin cá nhân.'

export function resolveGeminiAskCorsHeaders(origin: string | null): Record<string, string> {
  const allowed =
    origin !== null &&
    (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin) ||
      origin === 'https://lucent-chebakia-a74962.netlify.app')
  return {
    'Access-Control-Allow-Origin': allowed && origin ? origin : 'http://127.0.0.1:4173',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Gemini-Key',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
}

function redactSecrets(text: string, secretToHide: string): string {
  let out = text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/ya29\.[0-9A-Za-z._-]+/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key["':\s]+)[^\s"',}]+/gi, '$1[REDACTED]')
  if (secretToHide && secretToHide.trim().length > 0) {
    out = out.split(secretToHide.trim()).join('[REDACTED]')
  }
  return out
}

interface NormalizedTurn {
  readonly role: 'user' | 'model'
  readonly text: string
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>
    }
    finishReason?: string
  }>
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
  }
  error?: {
    code?: number
    message?: string
    status?: string
  }
}

export async function handleGeminiAskProxyRequest(
  request: Request,
  bodyText: string,
  env: GatewayEnv,
  options?: { fetchImpl?: typeof fetch }
): Promise<Response> {
  const corsHeaders = resolveGeminiAskCorsHeaders(request.headers.get('Origin'))
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...corsHeaders,
      },
    })

  // 1. Fail-closed on server-side Emergency Stop
  if (typeof env.EMERGENCY_STOP === 'string' && env.EMERGENCY_STOP.trim().toLowerCase() === 'true') {
    return json(
      {
        ok: false,
        code: 'EMERGENCY_STOP_ACTIVE',
        message: 'Worker đang bật Emergency Stop; tạm ngừng mọi truy vấn Gemini.',
      },
      503
    )
  }

  // 2. Parse & enforce strict Zero-Context schema
  let parsed: Record<string, unknown>
  try {
    const raw = JSON.parse(bodyText || '{}') as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid')
    }
    parsed = raw as Record<string, unknown>
  } catch {
    return json(
      { ok: false, code: 'INVALID_JSON', message: 'Nội dung gửi lên không phải JSON hợp lệ.' },
      400
    )
  }

  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_REQUEST_KEYS.has(key.toLowerCase())) {
      return json(
        {
          ok: false,
          code: 'ZERO_CONTEXT_VIOLATION',
          message: `Chế độ Zero-Context không chấp nhận trường ngữ cảnh cá nhân "${key}".`,
        },
        403
      )
    }
  }

  const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : ''
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) {
    return json(
      {
        ok: false,
        code: 'INVALID_PROMPT',
        message: `Câu hỏi phải từ 1 đến ${MAX_PROMPT_CHARS} ký tự.`,
      },
      400
    )
  }

  const rawModel =
    typeof parsed.model === 'string' && parsed.model.trim()
      ? parsed.model.trim()
      : typeof env.GEMINI_MODEL_ID === 'string' && ALLOWED_MODEL_SET.has(env.GEMINI_MODEL_ID.trim())
        ? env.GEMINI_MODEL_ID.trim()
        : 'gemini-2.5-flash-lite'

  if (!ALLOWED_MODEL_SET.has(rawModel)) {
    return json(
      {
        ok: false,
        code: 'MODEL_NOT_ALLOWED',
        message: `Chỉ hỗ trợ model Free Tier: ${ALLOWED_GEMINI_ASK_MODELS.join(', ')}.`,
      },
      400
    )
  }

  const history: NormalizedTurn[] = []
  if (Array.isArray(parsed.history)) {
    for (const item of parsed.history.slice(-MAX_HISTORY_TURNS)) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const role = rec.role === 'model' ? 'model' : rec.role === 'user' ? 'user' : null
      const text = typeof rec.text === 'string' ? rec.text.trim() : ''
      if (role && text) {
        history.push({ role, text: text.slice(0, MAX_HISTORY_TURN_CHARS) })
      }
    }
  }

  // Block sensitive vault / key / credential markers in prompt or history
  const combinedCheck = `${prompt}\n${history.map((h) => h.text).join('\n')}`
  if (SENSITIVE_TEXT_PATTERNS.test(combinedCheck)) {
    return json(
      {
        ok: false,
        code: 'SENSITIVE_DATA_BLOCKED',
        message: 'Phát hiện dấu hiệu khóa bí mật hoặc dữ liệu nhạy cảm Vault; đã chặn gửi ra ngoài.',
      },
      403
    )
  }

  // 3. Resolve API key: prioritize server secret (`env.GEMINI_API_KEY`), fallback to transient header `X-Gemini-Key`
  const serverKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : ''
  const headerKey = (request.headers.get('X-Gemini-Key') ?? '').trim()
  let activeKey: string
  let keySource: 'server_secret' | 'ram_header_fallback'

  if (!isPlaceholderOrInvalidApiKey(serverKey)) {
    activeKey = serverKey
    keySource = 'server_secret'
  } else if (headerKey && /^AIza[0-9A-Za-z_-]{20,80}$/.test(headerKey)) {
    activeKey = headerKey
    keySource = 'ram_header_fallback'
  } else {
    return json(
      {
        ok: false,
        code: 'GEMINI_KEY_NOT_CONFIGURED',
        message:
          'Worker chưa cấu hình GEMINI_API_KEY (.dev.vars hoặc Cloudflare Secret) và chưa nhận X-Gemini-Key hợp lệ.',
      },
      400
    )
  }

  // 4. Build Zero-Context Gemini REST request (API key strictly in header, never in URL)
  const contents = [
    ...history.map((turn) => ({
      role: turn.role,
      parts: [{ text: turn.text }],
    })),
    {
      role: 'user',
      parts: [{ text: prompt }],
    },
  ]

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(rawModel)}:generateContent`
  const fetchFn = options?.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const upstream = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': activeKey,
      },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: ZERO_CONTEXT_SYSTEM_INSTRUCTION }],
        },
        contents,
        generationConfig: {
          temperature: 0.65,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        },
      }),
      signal: controller.signal,
    })

    const rawBody = await upstream.text()
    const boundedBody = rawBody.slice(0, MAX_RESPONSE_BYTES)

    if (!upstream.ok) {
      if (upstream.status === 401 || upstream.status === 403) {
        return json(
          {
            ok: false,
            code: 'GEMINI_AUTH_FAILED',
            message: 'Gemini API Key bị từ chối hoặc không hợp lệ. Kiểm tra lại key tại Google AI Studio.',
          },
          401
        )
      }
      if (upstream.status === 429) {
        return json(
          {
            ok: false,
            code: 'GEMINI_RATE_LIMITED',
            message: 'Đã chạm giới hạn lượt/phút của Gemini Free Tier. Vui lòng đợi vài giây rồi hỏi lại.',
          },
          429
        )
      }
      return json(
        {
          ok: false,
          code: 'GEMINI_UPSTREAM_ERROR',
          message: redactSecrets(
            `Gemini API trả về lỗi HTTP ${upstream.status}. Vui lòng thử lại sau.`,
            activeKey
          ),
        },
        502
      )
    }

    let data: GeminiGenerateContentResponse
    try {
      data = JSON.parse(boundedBody) as GeminiGenerateContentResponse
    } catch {
      return json(
        {
          ok: false,
          code: 'GEMINI_INVALID_RESPONSE',
          message: 'Phản hồi từ Gemini không đúng định dạng JSON.',
        },
        502
      )
    }

    const parts = data.candidates?.[0]?.content?.parts ?? []
    const answer = parts
      .map((p) => (typeof p.text === 'string' ? p.text : ''))
      .join('\n')
      .trim()

    if (!answer) {
      return json(
        {
          ok: false,
          code: 'GEMINI_EMPTY_ANSWER',
          message: 'Gemini không trả về nội dung cho câu hỏi này. Bạn hãy thử diễn đạt lại ngắn gọn hơn.',
        },
        502
      )
    }

    return json({
      ok: true,
      zeroContext: true,
      model: rawModel,
      keySource,
      answer: redactSecrets(answer, activeKey),
      finishReason: data.candidates?.[0]?.finishReason ?? 'STOP',
      usage: {
        inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      },
    })
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return json(
      {
        ok: false,
        code: isAbort ? 'GEMINI_TIMEOUT' : 'GEMINI_NETWORK_ERROR',
        message: isAbort
          ? 'Yêu cầu tới Gemini bị quá thời gian chờ (15 giây). Hãy thử lại.'
          : 'Không thể kết nối tới Gemini API từ Worker proxy.',
      },
      504
    )
  } finally {
    clearTimeout(timer)
  }
}

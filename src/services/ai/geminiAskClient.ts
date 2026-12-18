/**
 * MyLife – Personal OS | Zero-Context Gemini Ask Client (Proxy-Only)
 *
 * Bảo mật tuyệt đối:
 * - Trình duyệt CHỈ gọi qua Worker Proxy (`POST ${proxyBaseUrl}/v1/ai/gemini-ask`),
 *   TUYỆT ĐỐI KHÔNG gọi thẳng Google API từ trình duyệt.
 * - ZERO-CONTEXT: KHÔNG đọc Vault, KHÔNG gửi Tasks/Notes/Calendar/Finance/Journal.
 * - `localStorage` chỉ lưu `proxyBaseUrl` & `model` (không nhạy cảm).
 * - Khóa dự phòng `ramKey` (nếu dùng) chỉ nằm trong RAM và tự xóa khi khóa Vault.
 * - Tôn trọng tuyệt đối Emergency Stop và Provider Kill Switch cục bộ.
 */

import { detectAiChatIntent } from './aiChatService'
import { getAiHubControlSummary } from './aiControlStore'
import {
  clearRamGeminiFallbackKey,
  getRamGeminiFallbackKey,
  hasRamGeminiFallbackKey,
  notifyGeminiConfigListeners,
  setRamGeminiFallbackKey,
  subscribeGeminiProxyConfig,
} from './geminiRamKeyStore'

export {
  clearRamGeminiFallbackKey,
  getRamGeminiFallbackKey,
  hasRamGeminiFallbackKey,
  setRamGeminiFallbackKey,
  subscribeGeminiProxyConfig,
}

export const GEMINI_PROXY_CONFIG_KEY = 'mylife.geminiProxyConfig.v1'

export type GeminiAskFreeModel = 'gemini-2.5-flash-lite' | 'gemini-2.5-flash'

export const GEMINI_ASK_MODEL_OPTIONS: ReadonlyArray<{
  readonly id: GeminiAskFreeModel
  readonly label: string
  readonly hint: string
}> = [
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite (Khuyên dùng)',
    hint: 'Nhanh nhất · Hạn mức Free Tier cao nhất (0₫)',
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    hint: 'Phân tích sâu hơn · Miễn phí trên Free Tier (0₫)',
  },
]

export interface GeminiProxyConfig {
  readonly proxyBaseUrl: string
  readonly model: GeminiAskFreeModel
}

export interface GeminiZeroContextTurn {
  readonly role: 'user' | 'model'
  readonly text: string
}

export interface GeminiAskProxyReply {
  readonly ok: boolean
  readonly blocked: boolean
  readonly code: string
  readonly model: string
  readonly headline: string
  readonly lines: string[]
  readonly keySource?: 'server_secret' | 'ram_header_fallback'
  readonly needsProxyConfig?: boolean
}

export interface GeminiProxyHealthResult {
  readonly reachable: boolean
  readonly serverKeyConfigured: boolean
  readonly message: string
}

export function validateProxyBaseUrl(rawUrl: string): {
  valid: boolean
  normalized: string
  error?: string
} {
  const trimmed = rawUrl.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return { valid: true, normalized: '' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      valid: false,
      normalized: '',
      error: 'URL Proxy không hợp lệ. Ví dụ: http://127.0.0.1:8787 hoặc https://worker-cua-ban.workers.dev',
    }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalized: '',
      error: 'URL Proxy chỉ chấp nhận giao thức http:// hoặc https://.',
    }
  }
  if (/googleapis\.com$/i.test(parsed.hostname)) {
    return {
      valid: false,
      normalized: '',
      error: 'Trình duyệt không được gọi trực tiếp máy chủ Google; hãy đi qua Worker Proxy (ai-gateway).',
    }
  }
  return { valid: true, normalized: parsed.origin + parsed.pathname.replace(/\/+$/, '') }
}

export function readGeminiProxyConfig(): GeminiProxyConfig {
  const fallback: GeminiProxyConfig = {
    proxyBaseUrl: '',
    model: 'gemini-2.5-flash-lite',
  }
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback
    const raw = window.localStorage.getItem(GEMINI_PROXY_CONFIG_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<GeminiProxyConfig>
    const model: GeminiAskFreeModel =
      parsed.model === 'gemini-2.5-flash' ? 'gemini-2.5-flash' : 'gemini-2.5-flash-lite'
    const urlCheck = validateProxyBaseUrl(
      typeof parsed.proxyBaseUrl === 'string' ? parsed.proxyBaseUrl : ''
    )
    return {
      proxyBaseUrl: urlCheck.valid ? urlCheck.normalized : '',
      model,
    }
  } catch {
    return fallback
  }
}

export function saveGeminiProxyConfig(next: GeminiProxyConfig): GeminiProxyConfig {
  const urlCheck = validateProxyBaseUrl(next.proxyBaseUrl)
  if (!urlCheck.valid) {
    throw new Error(urlCheck.error ?? 'URL Proxy không hợp lệ.')
  }
  const clean: GeminiProxyConfig = {
    proxyBaseUrl: urlCheck.normalized,
    model: next.model === 'gemini-2.5-flash' ? 'gemini-2.5-flash' : 'gemini-2.5-flash-lite',
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(GEMINI_PROXY_CONFIG_KEY, JSON.stringify(clean))
    }
  } catch {
    // Keep gracefully if localStorage is restricted
  }
  notifyGeminiConfigListeners()
  return clean
}

export async function probeGeminiProxyHealth(
  proxyBaseUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<GeminiProxyHealthResult> {
  const check = validateProxyBaseUrl(proxyBaseUrl)
  if (!check.valid || !check.normalized) {
    return {
      reachable: false,
      serverKeyConfigured: false,
      message: check.error ?? 'Hãy nhập URL Worker Proxy trước khi kiểm tra.',
    }
  }
  try {
    const res = await fetchImpl(`${check.normalized}/health`, { method: 'GET' })
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean
      geminiAskProxyAvailable?: boolean
      geminiAskServerKeyConfigured?: boolean
    } | null
    if (!res.ok || !data?.ok) {
      return {
        reachable: false,
        serverKeyConfigured: false,
        message: `Proxy phản hồi mã HTTP ${res.status}. Hãy kiểm tra Worker ai-gateway đang chạy.`,
      }
    }
    const hasKey = data.geminiAskServerKeyConfigured === true
    return {
      reachable: true,
      serverKeyConfigured: hasKey,
      message: hasKey
        ? 'Kết nối Worker Proxy thành công — Server đã có khóa Gemini sẵn sàng (0₫ Free Tier).'
        : 'Kết nối Worker Proxy thành công — Server chưa cài khóa bí mật (có thể cài trong .dev.vars/Secret hoặc dùng khóa dự phòng RAM).',
    }
  } catch {
    return {
      reachable: false,
      serverKeyConfigured: false,
      message: 'Không thể kết nối tới Worker Proxy. Hãy kiểm tra URL hoặc khởi chạy ai-gateway.',
    }
  }
}

export async function askGeminiZeroContextViaProxy(params: {
  prompt: string
  history?: readonly GeminiZeroContextTurn[]
  configOverride?: GeminiProxyConfig
  fetchImpl?: typeof fetch
}): Promise<GeminiAskProxyReply> {
  const trimmedPrompt = params.prompt.trim()
  const config = params.configOverride ?? readGeminiProxyConfig()

  // 1. Respect local Emergency Stop & Kill Switch fail-closed
  const control = getAiHubControlSummary()
  if (control.costSummary.emergencyStop || control.costSummary.providerKillSwitch) {
    return {
      ok: false,
      blocked: true,
      code: 'EMERGENCY_STOP_OR_KILL_SWITCH',
      model: config.model,
      headline: 'Đã chặn bởi Emergency Stop / Kill Switch',
      lines: [
        'Mọi truy vấn Gemini đang tạm ngắt theo công tắc an toàn trong Trung tâm AI.',
        'Hãy tắt Emergency Stop / Kill Switch nếu bạn muốn tiếp tục hỏi Gemini.',
      ],
    }
  }

  // 2. Enforce Zero-Context Finance / Journal / Passphrase hard block BEFORE touching network
  if (detectAiChatIntent(trimmedPrompt) === 'prohibited_private') {
    return {
      ok: false,
      blocked: true,
      code: 'ZERO_CONTEXT_PRIVATE_BLOCKED',
      model: config.model,
      headline: 'Chặn gửi câu hỏi liên quan dữ liệu riêng tư',
      lines: [
        'Chế độ Gemini (Zero-Context) tuyệt đối không xử lý Tài chính, Ví, Nhật ký hay Mật khẩu Vault.',
        'Hãy chuyển sang câu hỏi kiến thức tự do hoặc dùng chế độ Cục bộ offline.',
      ],
    }
  }

  // 3. Require configured Worker Proxy URL (Proxy-Only architecture)
  const urlCheck = validateProxyBaseUrl(config.proxyBaseUrl)
  if (!urlCheck.valid || !urlCheck.normalized) {
    return {
      ok: false,
      blocked: true,
      code: 'PROXY_NOT_CONFIGURED',
      model: config.model,
      headline: 'Chưa cấu hình Worker Proxy cho Gemini',
      lines: [
        'Trình duyệt không gọi thẳng Google để bảo mật khóa. Hãy mở Trung tâm AI để nhập URL Worker Proxy (ai-gateway local hoặc Cloudflare Worker 0₫).',
      ],
      needsProxyConfig: true,
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  const currentRamKey = getRamGeminiFallbackKey()
  if (currentRamKey) {
    headers['X-Gemini-Key'] = currentRamKey
  }

  const fetchFn = params.fetchImpl ?? fetch
  try {
    const res = await fetchFn(`${urlCheck.normalized}/v1/ai/gemini-ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        prompt: trimmedPrompt.slice(0, 1500),
        model: config.model,
        history: (params.history ?? []).slice(-6).map((t) => ({
          role: t.role,
          text: t.text.slice(0, 1000),
        })),
      }),
    })

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean
      code?: string
      message?: string
      model?: string
      answer?: string
      keySource?: 'server_secret' | 'ram_header_fallback'
    } | null

    if (!res.ok || !data?.ok || !data.answer) {
      return {
        ok: false,
        blocked: true,
        code: data?.code ?? `HTTP_${res.status}`,
        model: config.model,
        headline: 'Gemini Proxy chưa thể trả lời',
        lines: [
          data?.message ??
            `Worker Proxy phản hồi lỗi HTTP ${res.status}. Kiểm tra lại kết nối hoặc khóa Free Tier.`,
        ],
        needsProxyConfig: data?.code === 'GEMINI_KEY_NOT_CONFIGURED',
      }
    }

    const answerLines = data.answer
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)

    return {
      ok: true,
      blocked: false,
      code: 'OK',
      model: data.model ?? config.model,
      headline: `Gemini (${data.model ?? config.model} · Zero-Context)`,
      lines: answerLines.length > 0 ? answerLines : [data.answer],
      keySource: data.keySource,
    }
  } catch {
    return {
      ok: false,
      blocked: true,
      code: 'PROXY_UNREACHABLE',
      model: config.model,
      headline: 'Không kết nối được tới Worker Proxy',
      lines: [
        `Không liên lạc được với ${urlCheck.normalized}. Hãy kiểm tra ai-gateway đang chạy hoặc chuyển về chế độ Cục bộ (0₫).`,
      ],
      needsProxyConfig: true,
    }
  }
}

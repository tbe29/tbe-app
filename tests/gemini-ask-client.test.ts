import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AI_CONTROL_STORAGE_KEY,
  askGeminiZeroContextViaProxy,
  clearRamGeminiFallbackKey,
  GEMINI_PROXY_CONFIG_KEY,
  hasRamGeminiFallbackKey,
  mutateAiControlState,
  probeGeminiProxyHealth,
  readGeminiProxyConfig,
  saveGeminiProxyConfig,
  setRamGeminiFallbackKey,
  validateProxyBaseUrl,
} from '../src/services/ai'

function installLocalStorageMock() {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    },
  })
  return store
}

describe('Zero-Context Gemini Ask Client (Proxy-Only & Fail-Closed)', () => {
  let store: Map<string, string>

  beforeEach(() => {
    store = installLocalStorageMock()
    clearRamGeminiFallbackKey()
    store.delete(AI_CONTROL_STORAGE_KEY)
    store.delete(GEMINI_PROXY_CONFIG_KEY)
  })

  afterEach(() => {
    clearRamGeminiFallbackKey()
  })

  it('enforces Proxy-Only URL validation, blocks direct Google hostnames, and never persists RAM keys to localStorage', () => {
    const googleCheck = validateProxyBaseUrl('https://generativelanguage.googleapis.com/v1beta')
    expect(googleCheck.valid).toBe(false)

    const validLocal = validateProxyBaseUrl('http://127.0.0.1:8787/')
    expect(validLocal.valid).toBe(true)
    expect(validLocal.normalized).toBe('http://127.0.0.1:8787')

    saveGeminiProxyConfig({
      proxyBaseUrl: 'http://127.0.0.1:8787/',
      model: 'gemini-2.5-flash',
    })
    setRamGeminiFallbackKey('AIzaSyTransientOnlyKey01234567890123')
    expect(hasRamGeminiFallbackKey()).toBe(true)
    expect(readGeminiProxyConfig()).toEqual({
      proxyBaseUrl: 'http://127.0.0.1:8787',
      model: 'gemini-2.5-flash',
    })

    // Ensure RAM key is NEVER written to localStorage
    const allStored = [...store.values()].join('\n')
    expect(allStored).not.toContain('AIzaSyTransientOnlyKey')

    clearRamGeminiFallbackKey()
    expect(hasRamGeminiFallbackKey()).toBe(false)
  })

  it('blocks Finance/Journal prompts, Emergency Stop, and unconfigured proxy BEFORE fetch; sends Zero-Context payload when configured', async () => {
    let fetchCalls = 0
    let lastBody = ''
    let lastHeaders: Record<string, string> = {}

    const stubFetch: typeof fetch = async (input, init) => {
      fetchCalls += 1
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            geminiAskProxyAvailable: true,
            geminiAskServerKeyConfigured: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      lastBody = String(init?.body ?? '')
      lastHeaders = (init?.headers ?? {}) as Record<string, string>
      return new Response(
        JSON.stringify({
          ok: true,
          zeroContext: true,
          model: 'gemini-2.5-flash-lite',
          keySource: 'server_secret',
          answer: '1. Giữ mốc 10/20/50 vàng.\n2. Không roll sớm ở cấp 5.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // Unconfigured proxy -> blocked without network
    const unconfigured = await askGeminiZeroContextViaProxy({
      prompt: 'Mẹo học từ vựng nhanh',
      fetchImpl: stubFetch,
    })
    expect(unconfigured.blocked).toBe(true)
    expect(unconfigured.code).toBe('PROXY_NOT_CONFIGURED')
    expect(unconfigured.needsProxyConfig).toBe(true)
    expect(fetchCalls).toBe(0)

    saveGeminiProxyConfig({
      proxyBaseUrl: 'http://127.0.0.1:8787',
      model: 'gemini-2.5-flash-lite',
    })

    // Finance / Journal prompt -> hard blocked BEFORE fetch!
    const priv = await askGeminiZeroContextViaProxy({
      prompt: 'Số dư ví sinh hoạt và nhật ký của tôi là bao nhiêu?',
      fetchImpl: stubFetch,
    })
    expect(priv.blocked).toBe(true)
    expect(priv.code).toBe('ZERO_CONTEXT_PRIVATE_BLOCKED')
    expect(fetchCalls).toBe(0)

    // Emergency Stop active -> blocked BEFORE fetch!
    mutateAiControlState(({ governor }) => {
      governor.updatePolicy({ emergencyStop: true })
    })
    const stopped = await askGeminiZeroContextViaProxy({
      prompt: 'Giải thích Active Recall',
      fetchImpl: stubFetch,
    })
    expect(stopped.blocked).toBe(true)
    expect(stopped.code).toBe('EMERGENCY_STOP_OR_KILL_SWITCH')
    expect(fetchCalls).toBe(0)

    // Release Emergency Stop -> probe health + send clean Zero-Context request
    mutateAiControlState(({ governor }) => {
      governor.updatePolicy({ emergencyStop: false })
    })
    const health = await probeGeminiProxyHealth('http://127.0.0.1:8787', stubFetch)
    expect(health.reachable).toBe(true)
    expect(health.serverKeyConfigured).toBe(true)

    const okReply = await askGeminiZeroContextViaProxy({
      prompt: 'Tóm tắt mẹo Eco TFT',
      history: [{ role: 'user', text: 'Xin chào' }],
      fetchImpl: stubFetch,
    })
    expect(okReply.ok).toBe(true)
    expect(okReply.blocked).toBe(false)
    expect(okReply.lines).toHaveLength(2)
    expect(lastHeaders['X-Gemini-Key']).toBeUndefined()

    const sentPayload = JSON.parse(lastBody) as Record<string, unknown>
    expect(Object.keys(sentPayload).sort()).toEqual(['history', 'model', 'prompt'])
  })
})

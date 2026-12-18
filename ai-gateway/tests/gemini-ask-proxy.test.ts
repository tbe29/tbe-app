import { describe, expect, it } from 'vitest'
import {
  handleGeminiAskProxyRequest,
  resolveGeminiAskCorsHeaders,
} from '../src/routes/geminiAskProxy.ts'
import type { GatewayEnv } from '../src/types.ts'

function baseEnv(overrides: Partial<GatewayEnv> = {}): GatewayEnv {
  return {
    DB: {} as D1Database,
    ENVIRONMENT: 'local_synthetic_test',
    AI_DATA_MODE: 'synthetic_only',
    AI_PROVIDER_MODE: 'mock',
    GEMINI_LIVE_ENABLED: 'false',
    EMERGENCY_STOP: 'false',
    ACTIVE_KEK_VERSION: '1',
    JWT_SIGNING_SECRET: 'test-jwt-secret-0123456789abcdef',
    CLOUD_KEK_V1: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    ...overrides,
  }
}

describe('AI Gateway — Zero-Context Gemini Ask Proxy (/v1/ai/gemini-ask)', () => {
  it('fails closed on Emergency Stop, missing key, disallowed model, or Zero-Context/Vault violations BEFORE fetch', async () => {
    let fetchCalled = false
    const guardFetch: typeof fetch = async () => {
      fetchCalled = true
      return new Response('{}', { status: 200 })
    }

    // 1. Emergency Stop active
    const reqStop = new Request('http://127.0.0.1:8787/v1/ai/gemini-ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Giải thích Active Recall' }),
    })
    const resStop = await handleGeminiAskProxyRequest(
      reqStop,
      await reqStop.text(),
      baseEnv({ EMERGENCY_STOP: 'true', GEMINI_API_KEY: 'AIzaSyFakeServerKey1234567890123456' }),
      { fetchImpl: guardFetch }
    )
    expect(resStop.status).toBe(503)
    expect((await resStop.json() as { code: string }).code).toBe('EMERGENCY_STOP_ACTIVE')

    // 2. Reject forbidden personal context fields (Zero-Context enforcement)
    const bodyCtx = JSON.stringify({ prompt: 'Tóm tắt giúp mình', finance: { balance: 100000 } })
    const reqCtx = new Request('http://127.0.0.1:8787/v1/ai/gemini-ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyCtx,
    })
    const resCtx = await handleGeminiAskProxyRequest(
      reqCtx,
      bodyCtx,
      baseEnv({ GEMINI_API_KEY: 'AIzaSyFakeServerKey1234567890123456' }),
      { fetchImpl: guardFetch }
    )
    expect(resCtx.status).toBe(403)
    expect((await resCtx.json() as { code: string }).code).toBe('ZERO_CONTEXT_VIOLATION')

    // 3. Reject sensitive Vault/key patterns inside prompt
    const bodySens = JSON.stringify({ prompt: 'Giải mã pbkdf2 của livingwallet giúp tôi' })
    const reqSens = new Request('http://127.0.0.1:8787/v1/ai/gemini-ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodySens,
    })
    const resSens = await handleGeminiAskProxyRequest(
      reqSens,
      bodySens,
      baseEnv({ GEMINI_API_KEY: 'AIzaSyFakeServerKey1234567890123456' }),
      { fetchImpl: guardFetch }
    )
    expect(resSens.status).toBe(403)
    expect((await resSens.json() as { code: string }).code).toBe('SENSITIVE_DATA_BLOCKED')

    // 4. Reject non-allowlisted model
    const bodyModel = JSON.stringify({ prompt: 'Xin chào', model: 'gemini-ultra-expensive' })
    const reqModel = new Request('http://127.0.0.1:8787/v1/ai/gemini-ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyModel,
    })
    const resModel = await handleGeminiAskProxyRequest(
      reqModel,
      bodyModel,
      baseEnv({ GEMINI_API_KEY: 'AIzaSyFakeServerKey1234567890123456' }),
      { fetchImpl: guardFetch }
    )
    expect(resModel.status).toBe(400)
    expect((await resModel.json() as { code: string }).code).toBe('MODEL_NOT_ALLOWED')

    // 5. Missing both server secret and RAM header key
    const bodyNoKey = JSON.stringify({ prompt: 'Mẹo Eco TFT' })
    const reqNoKey = new Request('http://127.0.0.1:8787/v1/ai/gemini-ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyNoKey,
    })
    const resNoKey = await handleGeminiAskProxyRequest(reqNoKey, bodyNoKey, baseEnv(), {
      fetchImpl: guardFetch,
    })
    expect(resNoKey.status).toBe(400)
    expect((await resNoKey.json() as { code: string }).code).toBe('GEMINI_KEY_NOT_CONFIGURED')

    expect(fetchCalled).toBe(false)
  })

  it('calls Gemini via x-goog-api-key header (never URL query), prioritizes server secret, supports RAM fallback, and redacts any leaked secret', async () => {
    const serverSecret = 'AIzaSyServerSecretDemoKey0123456789'
    const ramSecret = 'AIzaSyRamHeaderDemoKey0987654321098'
    let capturedUrl = ''
    let capturedKeyHeader = ''

    const stubFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      capturedKeyHeader = headers['x-goog-api-key'] ?? ''
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: `Giữ mốc lợi tức 10/20/50 vàng đúng nhịp! (test leak ${capturedKeyHeader})`,
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { promptTokenCount: 24, candidatesTokenCount: 48 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // Server secret prioritized over RAM header
    const body = JSON.stringify({
      prompt: 'Mẹo giữ Eco Stage 2 trong TFT?',
      model: 'gemini-2.5-flash-lite',
    })
    const reqServer = new Request('http://127.0.0.1:8787/v1/ai/gemini-ask', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Gemini-Key': ramSecret,
        Origin: 'http://127.0.0.1:4173',
      },
      body,
    })
    const res1 = await handleGeminiAskProxyRequest(
      reqServer,
      body,
      baseEnv({ GEMINI_API_KEY: serverSecret }),
      { fetchImpl: stubFetch }
    )
    const raw1 = await res1.text()
    expect(res1.status).toBe(200)
    expect(capturedUrl).not.toContain('key=')
    expect(capturedUrl).toContain('gemini-2.5-flash-lite:generateContent')
    expect(capturedKeyHeader).toBe(serverSecret)
    expect(raw1).not.toContain(serverSecret)
    expect(raw1).toContain('[REDACTED]')
    const data1 = JSON.parse(raw1) as { ok: boolean; zeroContext: boolean; keySource: string }
    expect(data1.ok).toBe(true)
    expect(data1.zeroContext).toBe(true)
    expect(data1.keySource).toBe('server_secret')

    // Fallback to RAM header when server env has no key
    const reqRam = new Request('http://127.0.0.1:8787/v1/ai/gemini-ask', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Gemini-Key': ramSecret,
        Origin: 'https://lucent-chebakia-a74962.netlify.app',
      },
      body,
    })
    const res2 = await handleGeminiAskProxyRequest(reqRam, body, baseEnv(), {
      fetchImpl: stubFetch,
    })
    const raw2 = await res2.text()
    expect(res2.status).toBe(200)
    expect(capturedKeyHeader).toBe(ramSecret)
    expect(raw2).not.toContain(ramSecret)
    expect(JSON.parse(raw2).keySource).toBe('ram_header_fallback')
    expect(res2.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://lucent-chebakia-a74962.netlify.app'
    )
    expect(resolveGeminiAskCorsHeaders('https://untrusted.example.com')['Access-Control-Allow-Origin']).not.toBe(
      'https://untrusted.example.com'
    )
  })
})

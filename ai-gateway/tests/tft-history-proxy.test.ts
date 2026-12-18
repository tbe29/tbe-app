import { describe, expect, it } from 'vitest'
import {
  handleTftHistoryProxyRequest,
  normalizeRiotTftMatch,
  resolveTftCorsHeaders,
} from '../src/routes/tftProxy.ts'

describe('AI Gateway — Riot TFT Match History Proxy (/v1/tft/history)', () => {
  it('rejects missing or malformed X-Riot-Token without ever echoing secret values', async () => {
    const fakeSecret = 'INVALID-SECRET-VALUE-999'
    const req = new Request('http://127.0.0.1:8787/v1/tft/history', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Riot-Token': fakeSecret,
        Origin: 'http://127.0.0.1:4173',
      },
      body: JSON.stringify({ gameName: 'Player', tagLine: 'VN2', region: 'VN2' }),
    })

    const res = await handleTftHistoryProxyRequest(req, await req.text())
    const text = await res.text()
    expect(res.status).toBe(400)
    expect(text).not.toContain(fakeSecret)
    expect(JSON.parse(text).code).toBe('MISSING_OR_INVALID_RIOT_TOKEN')
  })

  it('routes VN2 to asia/sea clusters with stubbed fetch and normalizes Riot TFT matches cleanly', async () => {
    const calledUrls: string[] = []
    const stubFetch: typeof fetch = async (input) => {
      const url = String(input)
      calledUrls.push(url)
      if (url.includes('/riot/account/v1/accounts/by-riot-id/')) {
        return new Response(
          JSON.stringify({ puuid: 'puuid_demo_001', gameName: 'Tactician', tagLine: 'VN2' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.includes('/tft/match/v1/matches/by-puuid/')) {
        return new Response(JSON.stringify(['VN2_90001']), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/tft/match/v1/matches/VN2_90001')) {
        return new Response(
          JSON.stringify({
            metadata: { match_id: 'VN2_90001' },
            info: {
              game_datetime: Date.parse('2026-12-18T10:00:00.000Z'),
              game_length: 2100,
              participants: [
                {
                  puuid: 'puuid_demo_001',
                  placement: 2,
                  level: 9,
                  last_round: 38,
                  time_eliminated: 2040,
                  traits: [
                    { name: 'TFT13_Academy', num_units: 6, tier_current: 3 },
                    { name: 'TFT13_Sentinel', num_units: 4, tier_current: 2 },
                  ],
                  units: [
                    { character_id: 'TFT13_Ezreal', tier: 3, itemNames: ['a', 'b', 'c'] },
                    { character_id: 'TFT13_Illaoi', tier: 2, itemNames: ['d', 'e'] },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('Not found', { status: 404 })
    }

    const body = JSON.stringify({ gameName: 'Tactician', tagLine: 'VN2', region: 'VN2', count: 5 })
    const req = new Request('http://127.0.0.1:8787/v1/tft/history', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Riot-Token': 'RGAPI-11111111-2222-3333-4444-555555555555',
        Origin: 'http://127.0.0.1:4173',
      },
      body,
    })

    const res = await handleTftHistoryProxyRequest(req, body, { fetchImpl: stubFetch })
    const rawText = await res.text()
    expect(res.status).toBe(200)
    expect(rawText).not.toContain('RGAPI-11111111')
    expect(calledUrls[0]).toContain('https://asia.api.riotgames.com/riot/account/v1/')
    expect(calledUrls[1]).toContain('https://sea.api.riotgames.com/tft/match/v1/matches/by-puuid/')
    expect(calledUrls[2]).toContain('https://sea.api.riotgames.com/tft/match/v1/matches/VN2_90001')

    const parsed = JSON.parse(rawText)
    expect(parsed.ok).toBe(true)
    expect(parsed.riotId).toBe('Tactician#VN2')
    expect(parsed.matches).toHaveLength(1)
    expect(parsed.matches[0].placement).toBe(2)
    expect(parsed.matches[0].compPlayed).toContain('Academy')
    expect(parsed.matches[0].durationMinutes).toBe(34)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:4173')
  })

  it('maps Riot 401/403 and 404 errors clearly and enforces strict CORS origin matching', async () => {
    const expiredFetch: typeof fetch = async () => new Response('Forbidden', { status: 403 })
    const body = JSON.stringify({ gameName: 'Test', tagLine: 'VN2', region: 'VN2' })
    const req = new Request('http://127.0.0.1:8787/v1/tft/history', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Riot-Token': 'RGAPI-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      },
      body,
    })
    const res = await handleTftHistoryProxyRequest(req, body, { fetchImpl: expiredFetch })
    expect(res.status).toBe(401)
    const data = (await res.json()) as { code: string }
    expect(data.code).toBe('RIOT_API_KEY_INVALID')

    expect(resolveTftCorsHeaders('https://evil.example.com')['Access-Control-Allow-Origin']).not.toBe(
      'https://evil.example.com'
    )
    expect(normalizeRiotTftMatch({}, 'missing')).toBeNull()
  })
})

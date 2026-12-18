import { describe, expect, it } from 'vitest'
import {
  fetchTftHistoryViaProxy,
  parseQuickTftPaste,
  splitRiotId,
} from '../src/features/tft/tftRiotImportService'

describe('TFT Match History Importer (Quick-Paste Offline & Riot Proxy Client)', () => {
  it('parses quick Vietnamese shorthand lines & JSON exports offline without any API key', () => {
    const pasted = [
      'Top 2 | Fast 8 Học Viện | xếp bài | Né khống chế tốt',
      '#6 | Đấu Sĩ 6 | eco | Roll hơi sớm ở 3-2',
    ].join('\n')

    const items = parseQuickTftPaste(pasted, '2026-12-18')
    expect(items).toHaveLength(2)
    expect(items[0].placement).toBe(2)
    expect(items[0].compPlayed).toBe('Fast 8 Học Viện')
    expect(items[0].mistakeCategory).toBe('positioning')
    expect(items[0].lessonNote).toContain('Né khống chế')

    expect(items[1].placement).toBe(6)
    expect(items[1].compPlayed).toBe('Đấu Sĩ 6')
    expect(items[1].mistakeCategory).toBe('economy')

    const jsonItems = parseQuickTftPaste(
      JSON.stringify([
        {
          riotMatchId: 'VN2_1001',
          placement: 1,
          compPlayed: '6 Academy · 4 Sentinel',
          suggestedMistakeCategory: 'scouting',
          durationMinutes: 36,
          matchDate: '2026-12-17',
        },
      ]),
      '2026-12-18'
    )
    expect(jsonItems).toHaveLength(1)
    expect(jsonItems[0].placement).toBe(1)
    expect(jsonItems[0].matchDate).toBe('2026-12-17')
  })

  it('validates Riot ID & API key format and parses stubbed Worker proxy responses safely', async () => {
    expect(splitRiotId('PlayerName#VN2')).toEqual({ gameName: 'PlayerName', tagLine: 'VN2' })
    expect(splitRiotId('NoTagLine')).toBeNull()

    await expect(
      fetchTftHistoryViaProxy({
        proxyBaseUrl: 'http://127.0.0.1:8787',
        riotId: 'Player#VN2',
        region: 'VN2',
        riotApiKey: 'bad-key',
      })
    ).rejects.toThrow(/RGAPI-/)

    let capturedHeader = ''
    const stubFetch: typeof fetch = async (_url, init) => {
      const headers = init?.headers as Record<string, string>
      capturedHeader = headers['X-Riot-Token']
      return new Response(
        JSON.stringify({
          ok: true,
          riotId: 'Player#VN2',
          matches: [
            {
              riotMatchId: 'VN2_555',
              placement: 3,
              matchDate: '2026-12-18',
              durationMinutes: 33,
              compPlayed: '6 Học Viện · 4 Vệ Binh',
              suggestedMistakeCategory: 'positioning',
              lessonNote: 'Riot TFT Lv.8 · Round 35',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const res = await fetchTftHistoryViaProxy({
      proxyBaseUrl: 'http://127.0.0.1:8787',
      riotId: 'Player#VN2',
      region: 'VN2',
      riotApiKey: 'RGAPI-11111111-2222-3333-4444-555555555555',
      fetchImpl: stubFetch,
    })

    expect(capturedHeader).toBe('RGAPI-11111111-2222-3333-4444-555555555555')
    expect(res.riotId).toBe('Player#VN2')
    expect(res.matches).toHaveLength(1)
    expect(res.matches[0].placement).toBe(3)
    expect(res.matches[0].compPlayed).toContain('Học Viện')
  })
})

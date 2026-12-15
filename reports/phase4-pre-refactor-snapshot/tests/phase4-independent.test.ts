import { test } from 'vitest'
import assert from 'node:assert/strict'

const appearance = await import('../src/services/appearancePreferences.ts')
const { selectHomeWalletBalances } = await import('../src/features/homeFinanceProjection.ts')
const { calculateFinanceWalletProjection } = await import('../src/features/financeService.ts')
const { runFinanceSelfTest } = await import('../src/services/finance/financeSelfTest.ts')

function memoryStorage() {
  const values = new Map()
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), values }
}

test('appearance validates stored values and safely falls back', () => {
  assert.deepEqual(appearance.parseAppearancePreferences('{"version":1,"theme":"light","accent":"sky"}'), { theme: 'light', accent: 'sky' })
  for (const raw of [null, '{', '{"version":2,"theme":"light","accent":"sky"}', '{"version":1,"theme":"invalid","accent":"sky"}', '{"version":1,"theme":"dark","accent":"invalid"}']) {
    assert.deepEqual(appearance.parseAppearancePreferences(raw), appearance.DEFAULT_APPEARANCE)
  }
})

test('appearance localStorage read/write lifecycle persists only theme and accent', () => {
  const storage = memoryStorage()
  globalThis.window = { localStorage: storage }
  appearance.saveAppearancePreferences({ theme: 'light', accent: 'rose' })
  assert.deepEqual(appearance.readAppearancePreferences(), { theme: 'light', accent: 'rose' })
  const serialized = [...storage.values.values()][0]
  assert.deepEqual(Object.keys(JSON.parse(serialized)).sort(), ['accent', 'theme', 'version'])
  assert.deepEqual(appearance.readAppearancePreferences(), { theme: 'light', accent: 'rose' }) // app reopen/reload model
})

test('appearance storage exceptions retain safe defaults and do not throw on save', () => {
  globalThis.window = { get localStorage() { throw new Error('blocked') } }
  assert.deepEqual(appearance.readAppearancePreferences(), appearance.DEFAULT_APPEARANCE)
  assert.doesNotThrow(() => appearance.saveAppearancePreferences({ theme: 'dark', accent: 'indigo' }))
})

test('appearance is applied synchronously to document root', () => {
  const root = { dataset: {}, style: {} }
  globalThis.document = { documentElement: root }
  appearance.applyAppearancePreferences({ theme: 'light', accent: 'emerald' })
  assert.deepEqual(root, { dataset: { theme: 'light', accent: 'emerald' }, style: { colorScheme: 'light' } })
})

const timestamp = '2026-12-07T10:00:00.000Z'
const init = { id: 'finance_wallet_initialization', financeModelVersion: 2, type: 'wallet_initialization', livingOpeningBalance: 0, savingsOpeningBalance: 0, effectiveDate: '2026-12-07', createdAt: timestamp, updatedAt: timestamp }
const tx = (type, amount) => ({ id: `fixture-${type}`, financeModelVersion: 2, type, title: 'fixture', amount, date: '2026-12-07', weekId: '2026-12-07', category: 'test', createdAt: timestamp, updatedAt: timestamp })

test('Home selector returns empty for uninitialized Finance', () => {
  assert.equal(selectHomeWalletBalances([], '2026-12-08'), null)
})

test('Home selector returns zero for initialized empty Finance', () => {
  assert.deepEqual(selectHomeWalletBalances([init], '2026-12-08'), { living: 0, savings: 0 })
})

test('Home selector matches existing Finance projection for transactions', () => {
  const records = [{ ...init, livingOpeningBalance: 500_000 }, tx('income', 100_000), tx('expense', 200_000), tx('transfer', 150_000)]
  const home = selectHomeWalletBalances(records, '2026-12-08')
  const direct = calculateFinanceWalletProjection({ initialization: records[0], transactions: records.slice(1), today: '2026-12-08' })
  assert.deepEqual(home, { living: direct.livingBalance, savings: direct.savingsBalance })
  assert.deepEqual(home, { living: 250_000, savings: 150_000 })
})

test('Finance self-test uses its own disposable IndexedDB fixture', async () => {
  globalThis.window = globalThis
  const report = await runFinanceSelfTest()
  assert.equal(report.allPassed, true, report.results.filter((item) => !item.passed).map((item) => item.detail).join('; '))
  assert.equal(report.passedCount, report.totalCount)
})

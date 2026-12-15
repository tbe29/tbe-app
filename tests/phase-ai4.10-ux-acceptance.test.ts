import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { test } from 'vitest'
import { SettingsModuleErrorBoundary } from '../src/features/settings/SettingsModuleErrorBoundary.tsx'

test('SettingsModuleErrorBoundary renders children normally and exposes recovery fallback contract on lazy import error', () => {
  const okHtml = renderToStaticMarkup(
    React.createElement(
      SettingsModuleErrorBoundary,
      { onBack: () => {}, onRetry: () => {} },
      React.createElement('div', null, 'Panel ok'),
    ),
  )
  assert.equal(okHtml.includes('Panel ok'), true)

  const derived = SettingsModuleErrorBoundary.getDerivedStateFromError(
    new Error('Failed to fetch dynamically imported module'),
  )
  assert.equal(derived.hasError, true)
  assert.equal(derived.errorMessage, 'Failed to fetch dynamically imported module')

  const instance = new SettingsModuleErrorBoundary({
    children: null,
    onBack: () => {},
    onRetry: () => {},
  })
  instance.state = derived
  const errHtml = renderToStaticMarkup(instance.render() as React.ReactElement)
  assert.equal(errHtml.includes('Không thể mở mục này.'), true)
  assert.equal(errHtml.includes('Thử tải lại'), true)
  assert.equal(errHtml.includes('Quay về Cài đặt'), true)
})

test('Responsive CSS and loading UX guards stay intact across App.css, FinanceSection, and QuestApprovalSection', () => {
  const appCss = fs.readFileSync(path.resolve('D:/MyLife/src/App.css'), 'utf8')
  assert.equal(appCss.includes('@container finance-panel (max-width: 560px)'), true)
  assert.equal(appCss.includes('@media (max-width: 360px)'), true)
  assert.equal(appCss.includes('.finance-wallet-target-choice') && appCss.includes('flex-wrap: wrap'), true)

  const financeTsx = fs.readFileSync(path.resolve('D:/MyLife/src/features/FinanceSection.tsx'), 'utf8')
  assert.equal(financeTsx.includes('loading && !hasLoadedOnce'), true)
  assert.equal(financeTsx.includes('!hasLoadedRef.current'), true)
  assert.equal(financeTsx.includes('actionInFlightRef.current'), true)

  const questTsx = fs.readFileSync(path.resolve('D:/MyLife/src/features/quest/QuestApprovalSection.tsx'), 'utf8')
  assert.equal(questTsx.includes("rpgStatus === 'PROFILE_INVALID'"), true)
  assert.equal(questTsx.includes('handleRebuildRpg(true)'), true)
  assert.equal(questTsx.includes('isLoading || busyRecordId !== null'), true)
})

import { indexedDB as fakeIndexedDB, IDBKeyRange as fakeIDBKeyRange } from 'fake-indexeddb'
import { createVaultCanary } from '../src/services/encryption/cryptoService.ts'
import { EncryptedRepository } from '../src/services/storage/encryptedRepository.ts'
import { createStudyNote } from '../src/features/studyNoteService.ts'
import { previewQuestIntelligencePipeline } from '../src/features/quest/questIntelligencePipeline.ts'

import { closeAllActiveConnections } from '../src/services/storage/db.ts'

test('previewQuestIntelligencePipeline succeeds cleanly on brand-new Vault with 1 Study Note', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { crypto: globalThis.crypto, indexedDB: fakeIndexedDB, btoa: globalThis.btoa, atob: globalThis.atob, addEventListener: () => {}, removeEventListener: () => {} } })
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: fakeIndexedDB })
  Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, writable: true, value: fakeIDBKeyRange })
  const dbName = `mylife_probe_${Date.now()}`
  try {
    const repo = new EncryptedRepository(dbName)
    const { canary, key } = await createVaultCanary('Ai410#ProbeVault2026!')
    await repo.initializeVaultMetadata({ canary })
    await createStudyNote({ vaultKey: key, repository: repo, input: { title: 'Ôn tập IndexedDB Transaction', subject: 'System', content: 'Kiểm chứng Quest Planner.' }, expectedGeneration: 1 })
    const res = await previewQuestIntelligencePipeline({ vaultKey: key, repository: repo, expectedGeneration: 1 })
    assert.ok(res.recommendationsResult)
    assert.ok(res.plannerResult.plannedProposals.length >= 1)
  } finally {
    closeAllActiveConnections()
    await new Promise<void>((r) => { const req = fakeIndexedDB.deleteDatabase(dbName); req.onsuccess = () => r(); req.onerror = () => r(); })
  }
})

test('Production bundle excludes DEV self-tests and precaches every lazy asset chunk in dist/sw.js', () => {
  const distAssetsDir = path.resolve('D:/MyLife/dist/assets')
  const swPath = path.resolve('D:/MyLife/dist/sw.js')
  assert.equal(fs.existsSync(distAssetsDir), true)
  assert.equal(fs.existsSync(swPath), true)

  const assets = fs.readdirSync(distAssetsDir)
  const swText = fs.readFileSync(swPath, 'utf8')
  for (const file of assets) {
    assert.equal(swText.includes(`/assets/${file}`), true, `dist/sw.js missing /assets/${file}`)
    if (file.endsWith('.js')) {
      const code = fs.readFileSync(path.join(distAssetsDir, file), 'utf8')
      assert.equal(
        /DevSelfTestsSection|runFinanceSelfTest|runBackupSelfTest|testFixtures/.test(code),
        false,
        `Unexpected dev/test symbol in production asset ${file}`,
      )
    }
  }
})

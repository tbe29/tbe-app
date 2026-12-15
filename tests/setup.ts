import { webcrypto } from 'node:crypto'

// Provide standard Web Crypto for pure unit tests and InMemoryVaultRepository AES-GCM checks.
// Browser-lifecycle self-tests requiring window.addEventListener + real IndexedDB are run in Chromium.
Object.defineProperty(globalThis, 'crypto', {
  configurable: true,
  writable: true,
  value: webcrypto,
})

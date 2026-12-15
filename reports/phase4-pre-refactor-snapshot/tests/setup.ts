import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { indexedDB } from 'fake-indexeddb'

Object.defineProperty(globalThis, 'crypto', { configurable: true, writable: true, value: webcrypto })
Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: indexedDB })

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  writable: true,
  value: globalThis,
})

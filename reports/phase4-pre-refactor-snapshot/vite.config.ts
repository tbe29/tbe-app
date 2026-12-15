import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import path from 'node:path'

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from(Array.from(text, (char) => char.charCodeAt(0)))
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (const byte of bytes) {
    a = (a + byte) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function pngChunk(name: string, data: Uint8Array): Uint8Array {
  const type = asciiBytes(name)
  const chunk = new Uint8Array(12 + data.length)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length, false)
  chunk.set(type, 4)
  chunk.set(data, 8)
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)), false)
  return chunk
}

function createIconPng(size: number): Uint8Array {
  const stride = size + 1
  const pixels = new Uint8Array(size * stride)
  for (let y = 0; y < size; y += 1) {
    const ny = y / size
    const offset = y * stride
    pixels[offset] = 0
    for (let x = 0; x < size; x += 1) {
      const nx = x / size
      const outer = nx < 0.08 || nx > 0.92 || ny < 0.08 || ny > 0.92
      const border = !outer && (nx < 0.105 || nx > 0.895 || ny < 0.105 || ny > 0.895)
      const left = nx >= 0.24 && nx <= 0.34 && ny >= 0.28 && ny <= 0.72
      const right = nx >= 0.66 && nx <= 0.76 && ny >= 0.28 && ny <= 0.72
      const diagonalLeft = ny >= 0.28 && ny <= 0.58 && Math.abs(nx - (0.29 + (ny - 0.28) * 0.7)) <= 0.055
      const diagonalRight = ny >= 0.28 && ny <= 0.58 && Math.abs(nx - (0.71 - (ny - 0.28) * 0.7)) <= 0.055
      pixels[offset + x + 1] = outer ? 0 : left || right || diagonalLeft || diagonalRight ? 2 : border ? 3 : 1
    }
  }

  const blocks = Math.ceil(pixels.length / 65535)
  const zlib = new Uint8Array(2 + blocks * 5 + pixels.length + 4)
  zlib[0] = 0x78
  zlib[1] = 0x01
  let pos = 2
  for (let block = 0; block < blocks; block += 1) {
    const start = block * 65535
    const end = Math.min(start + 65535, pixels.length)
    const length = end - start
    zlib[pos] = block === blocks - 1 ? 1 : 0
    zlib[pos + 1] = length & 255
    zlib[pos + 2] = length >>> 8
    zlib[pos + 3] = (~length) & 255
    zlib[pos + 4] = ((~length) >>> 8) & 255
    pos += 5
    zlib.set(pixels.subarray(start, end), pos)
    pos += length
  }
  new DataView(zlib.buffer).setUint32(pos, adler32(pixels), false)

  const ihdr = new Uint8Array(13)
  const header = new DataView(ihdr.buffer)
  header.setUint32(0, size, false)
  header.setUint32(4, size, false)
  ihdr[8] = 8
  ihdr[9] = 3
  const palette = new Uint8Array([49, 46, 129, 79, 70, 229, 255, 255, 255, 129, 140, 248])
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('PLTE', palette),
    pngChunk('IDAT', zlib),
    pngChunk('IEND', new Uint8Array()),
  ]
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let cursor = 0
  for (const part of parts) {
    png.set(part, cursor)
    cursor += part.length
  }
  return png
}

function workerSource(version: string, urls: string[]): string {
  const lines = [
    "const PREFIX = 'mylife-app-shell-'",
    'const VERSION = ' + JSON.stringify(version),
    'const CACHE = PREFIX + VERSION',
    'const PRECACHE = ' + JSON.stringify(urls),
    "function allowed(request, url) {",
    "  if (request.method !== 'GET' || url.origin !== self.location.origin) return false",
    "  if (url.pathname === '/sw.js' || url.pathname.startsWith('/src/') || url.pathname.startsWith('/@') || url.pathname.startsWith('/node_modules/')) return false",
    "  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') return true",
    "  return url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest' || url.pathname === '/favicon.svg'",
    '}',
    'async function pruneOutdatedCaches() {',
    '  const deleted = []',
    '  for (const key of await caches.keys()) {',
    '    if (key.startsWith(PREFIX) && key !== CACHE) { await caches.delete(key); deleted.push(key) }',
    '  }',
    '  return deleted',
    '}',
    "self.addEventListener('install', event => {",
    '  event.waitUntil((async () => {',
    '    const cache = await caches.open(CACHE)',
    '    for (const url of PRECACHE) {',
    "      const response = await fetch(new Request(url, { cache: 'reload' }))",
    "      if (!response.ok || response.type !== 'basic') throw new Error('App asset could not be cached: ' + url)",
    '      await cache.put(url, response.clone())',
    '    }',
    '    if (!self.registration.active) await self.skipWaiting()',
    '  })())',
    '})',
    "self.addEventListener('activate', event => {",
    '  event.waitUntil((async () => { await pruneOutdatedCaches(); await self.clients.claim() })())',
    '})',
    "self.addEventListener('message', event => {",
    "  if (event.data && event.data.type === 'SKIP_WAITING') { self.skipWaiting(); return }",
    "  if (event.data && event.data.type === 'PRUNE_OUTDATED_CACHES') {",
    '    event.waitUntil((async () => {',
    '      const deletedKeys = await pruneOutdatedCaches()',
    "      if (event.ports && event.ports[0]) event.ports[0].postMessage({ ok: true, activeCacheName: CACHE, deletedKeys })",
    '    })())',
    '  }',
    '})',
    "self.addEventListener('fetch', event => {",
    '  const request = event.request',
    '  let url',
    '  try { url = new URL(request.url) } catch { return }',
    '  if (!allowed(request, url)) return',
    "  const isNavigation = request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html'",
    '  event.respondWith((async () => {',
    '    const cache = await caches.open(CACHE)',
    '    if (isNavigation) {',
    '      try {',
    '        const response = await fetch(request)',
    '        if (response.ok && response.type === "basic") { await cache.put("/", response.clone()); await cache.put("/index.html", response.clone()) }',
    '        return response',
    '      } catch {',
    '        const fallback = await cache.match("/index.html") || await cache.match("/")',
    '        return fallback || new Response("MyLife ngoại tuyến; App Shell chưa được lưu.", { status: 503, headers: { "Content-Type": "text/plain;charset=utf-8" } })',
    '      }',
    '    }',
    '    const cached = await cache.match(url.pathname) || await cache.match(request)',
    '    if (cached) return cached',
    '    const response = await fetch(request)',
    '    if (response.ok && response.type === "basic") await cache.put(url.pathname, response.clone())',
    '    return response',
    '  })())',
    '})',
  ]
  return lines.join('\n')
}

function myLifePwaPlugin(): Plugin {
  const icons = new Map([
    ['/icons/apple-touch-icon.png', createIconPng(180)],
    ['/icons/icon-192.png', createIconPng(192)],
    ['/icons/icon-512.png', createIconPng(512)],
  ])
  return {
    name: 'mylife-pwa',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0]
        const icon = path ? icons.get(path) : undefined
        if (!icon) return next()
        res.statusCode = 200
        res.setHeader('Content-Type', 'image/png')
        res.end(icon)
      })
    },
    generateBundle(_options, bundle) {
      for (const [fileName, source] of [
        ['icons/apple-touch-icon.png', icons.get('/icons/apple-touch-icon.png')],
        ['icons/icon-192.png', icons.get('/icons/icon-192.png')],
        ['icons/icon-512.png', icons.get('/icons/icon-512.png')],
      ] as const) {
        if (source) this.emitFile({ type: 'asset', fileName, source })
      }
      const assets = Object.keys(bundle)
        .filter((name) => name.startsWith('assets/') && (name.endsWith('.js') || name.endsWith('.css')))
        .map((name) => '/' + name)
        .sort()
      const version = Date.now().toString(36) + '-' + assets.join('|').length.toString(36)
      const precache = [
        '/',
        '/index.html',
        '/manifest.webmanifest',
        '/favicon.svg',
        '/icons/icon.svg',
        '/icons/apple-touch-icon.png',
        '/icons/icon-192.png',
        '/icons/icon-512.png',
        ...assets,
      ]
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: workerSource(version, precache),
      })
    },
  }
}

export default defineConfig(({ command, mode }) => ({
  plugins: [react(), myLifePwaPlugin()],
  ...(command === 'serve' && mode === 'phase4-test'
    ? {
        resolve: {
          alias: [
            { find: './app/VaultContext', replacement: path.resolve('src/testFixtures/vaultContext.tsx') },
            { find: '../app/VaultContext', replacement: path.resolve('src/testFixtures/vaultContext.tsx') },
            { find: '../../app/VaultContext', replacement: path.resolve('src/testFixtures/vaultContext.tsx') },
            { find: './app/LockGuard', replacement: path.resolve('src/testFixtures/lockGuard.tsx') },
            { find: './financeService', replacement: path.resolve('src/testFixtures/financeService.ts') },
            { find: '../features/financeService', replacement: path.resolve('src/testFixtures/financeService.ts') },
            { find: './settings/profileService', replacement: path.resolve('src/testFixtures/profileService.ts') },
            { find: './profileService', replacement: path.resolve('src/testFixtures/profileService.ts') },
            { find: './taskService', replacement: path.resolve('src/testFixtures/taskService.ts') },
            { find: './goalService', replacement: path.resolve('src/testFixtures/goalService.ts') },
            { find: './habitService', replacement: path.resolve('src/testFixtures/habitService.ts') },
          ],
        },
      }
    : {}),
}))

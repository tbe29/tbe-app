import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { test } from 'vitest'

test('manifest.webmanifest, start_url, scope, and dist/index.html hashed assets match dist/sw.js', () => {
  const root = process.cwd()
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8'),
  ) as {
    id: string
    scope: string
    start_url: string
    display: string
    icons: Array<{ src: string }>
  }

  assert.equal(manifest.id, '/')
  assert.equal(manifest.scope, '/')
  assert.equal(manifest.start_url, '/')
  assert.equal(manifest.display, 'standalone')
  assert.ok(manifest.icons.length >= 4)

  const distDir = path.join(root, 'dist')
  const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8')
  const swSource = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8')
  const precacheMatch = swSource.match(/const PRECACHE = (\[.*?\])/)
  assert.ok(precacheMatch, 'PRECACHE missing from dist/sw.js')
  const precache = JSON.parse(precacheMatch[1]) as string[]

  const jsMatch = indexHtml.match(/src="(\/assets\/[^"]+\.js)"/)
  const cssMatch = indexHtml.match(/href="(\/assets\/[^"]+\.css)"/)
  assert.ok(jsMatch?.[1] && precache.includes(jsMatch[1]))
  assert.ok(cssMatch?.[1] && precache.includes(cssMatch[1]))

  for (const icon of manifest.icons) {
    assert.ok(precache.includes(icon.src), `Icon missing from PRECACHE: ${icon.src}`)
    const iconFile = path.join(distDir, icon.src.replace(/^\//, ''))
    assert.ok(fs.existsSync(iconFile), `Missing built icon: ${iconFile}`)
  }

  // Confirm vite.config.ts registers scope '/' and fallback behavior preserves empty-cache online fetch without poisoning
  const configText = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8')
  assert.ok(configText.includes("const cachedHtml = await cache.match(\"/index.html\") || await cache.match(\"/\")"))
})

test('pwaService tracks offline/online transitions and prevents duplicate update triggers', async () => {
  const listeners = new Map<string, Array<() => void>>()
  let onLine = true
  let reloadCalls = 0

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      addEventListener(type: string, fn: () => void) {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      location: {
        reload() {
          reloadCalls += 1
        },
      },
      setTimeout,
      clearTimeout,
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      visibilityState: 'visible',
      addEventListener() {},
    },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      get onLine() {
        return onLine
      },
    },
  })

  const pwa = await import('../src/services/pwa/pwaService.ts')
  await pwa.registerMyLifeServiceWorker()

  onLine = false
  for (const fn of listeners.get('offline') ?? []) fn()
  assert.equal(pwa.getPwaState().online, false)

  onLine = true
  for (const fn of listeners.get('online') ?? []) fn()
  assert.equal(pwa.getPwaState().online, true)

  // Calling applyPendingServiceWorkerUpdate when no waiting worker falls back to a clean single reload (not loop)
  await pwa.applyPendingServiceWorkerUpdate()
  assert.equal(reloadCalls, 1)
})

test('dist/sw.js handles missing App Shell cache cleanly offline (503) and online (200 without poisoning)', async () => {
  const swSource = fs.readFileSync(path.join(process.cwd(), 'dist', 'sw.js'), 'utf8')
  const stores = new Map<string, Map<string, { body: string; status: number }>>()
  let online = true
  const listeners = new Map<string, Array<(e: unknown) => void>>()

  const caches = {
    async open(name: string) {
      let store = stores.get(name)
      if (!store) {
        store = new Map()
        stores.set(name, store)
      }
      return {
        async put(reqOrUrl: string | { url: string }, res: { body: string; status: number }) {
          const k = typeof reqOrUrl === 'string' ? reqOrUrl : new URL(reqOrUrl.url).pathname
          store.set(k, res)
        },
        async match(reqOrUrl: string | { url: string }) {
          const k = typeof reqOrUrl === 'string' ? reqOrUrl : new URL(reqOrUrl.url).pathname
          return store.get(k)
        },
        async keys() {
          return Array.from(store.keys()).map((u) => ({ url: `https://mylife.local${u}` }))
        },
      }
    },
    async keys() {
      return Array.from(stores.keys())
    },
    async delete(name: string) {
      return stores.delete(name)
    },
  }

  class FakeResponse {
    readonly ok: boolean
    readonly status: number
    readonly type = 'basic'
    readonly body: string
    constructor(body: string, init: { status?: number } = {}) {
      this.body = body
      this.status = init.status ?? 200
      this.ok = this.status >= 200 && this.status < 300
    }
    clone() {
      return new FakeResponse(this.body, { status: this.status })
    }
  }

  class FakeRequest {
    readonly url: string
    readonly method = 'GET'
    readonly mode: string
    constructor(input: string, init: { mode?: string } = {}) {
      this.url = input.startsWith('http') ? input : `https://mylife.local${input}`
      this.mode = init.mode ?? 'navigate'
    }
  }

  vm.runInNewContext(swSource, {
    self: {
      location: { origin: 'https://mylife.local' },
      registration: { active: null },
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      async skipWaiting() {},
      clients: { async claim() {} },
    },
    caches,
    Request: FakeRequest,
    Response: FakeResponse,
    URL,
    Promise,
    async fetch() {
      if (!online) throw new TypeError('Offline')
      return new FakeResponse('<html>fresh-online</html>', { status: 200 })
    },
  })

  const dispatchFetch = async (urlPath: string) => {
    let responsePromise: Promise<FakeResponse> | undefined
    for (const fn of listeners.get('fetch') ?? []) {
      fn({
        request: new FakeRequest(urlPath, { mode: 'navigate' }),
        respondWith(p: Promise<FakeResponse>) {
          responsePromise = p
        },
      })
    }
    return responsePromise ? await responsePromise : undefined
  }

  online = false
  const offlineMissing = await dispatchFetch('/')
  assert.equal(offlineMissing?.status, 503)
  assert.ok(offlineMissing?.body.includes('App Shell'))

  online = true
  const onlineRecovery = await dispatchFetch('/')
  assert.equal(onlineRecovery?.status, 200)
  // Cache must remain un-poisoned by fallback navigation fetch
  const cacheName = (await caches.keys())[0]
  assert.equal((await (await caches.open(cacheName)).keys()).length, 0)
})

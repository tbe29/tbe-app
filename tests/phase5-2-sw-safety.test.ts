import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { test } from 'vitest'
import { buildServiceWorkerSource } from '../vite.config.ts'

interface MemoryResponseInit {
  status?: number
  type?: ResponseType
  headers?: Record<string, string>
}

class MemoryResponse {
  readonly status: number
  readonly ok: boolean
  readonly type: ResponseType
  readonly headers: Map<string, string>
  private readonly body: string

  constructor(body: string, init: MemoryResponseInit = {}) {
    this.body = body
    this.status = init.status ?? 200
    this.ok = this.status >= 200 && this.status < 300
    this.type = init.type ?? 'basic'
    this.headers = new Map(Object.entries(init.headers ?? {}))
  }

  clone(): MemoryResponse {
    return new MemoryResponse(this.body, {
      status: this.status,
      type: this.type,
      headers: Object.fromEntries(this.headers.entries()),
    })
  }

  async text(): Promise<string> {
    return this.body
  }
}

class MemoryRequest {
  readonly url: string
  readonly method: string
  readonly mode: string

  constructor(input: string, init: { method?: string; mode?: string; cache?: string } = {}) {
    this.url = input.startsWith('http') ? input : `https://mylife.local${input}`
    this.method = init.method ?? 'GET'
    this.mode = init.mode ?? 'cors'
  }
}

class MemoryCache {
  readonly entries = new Map<string, MemoryResponse>()

  async put(reqOrUrl: string | MemoryRequest, res: MemoryResponse): Promise<void> {
    const url = typeof reqOrUrl === 'string' ? reqOrUrl : new URL(reqOrUrl.url).pathname
    this.entries.set(url, res.clone())
  }

  async match(reqOrUrl: string | MemoryRequest): Promise<MemoryResponse | undefined> {
    const key = typeof reqOrUrl === 'string' ? reqOrUrl : new URL(reqOrUrl.url).pathname
    return this.entries.get(key)?.clone()
  }

  async keys(): Promise<MemoryRequest[]> {
    return Array.from(this.entries.keys(), (key) => new MemoryRequest(key))
  }
}

class MemoryCacheStorage {
  readonly stores = new Map<string, MemoryCache>()

  async open(name: string): Promise<MemoryCache> {
    let store = this.stores.get(name)
    if (!store) {
      store = new MemoryCache()
      this.stores.set(name, store)
    }
    return store
  }

  async keys(): Promise<string[]> {
    return Array.from(this.stores.keys())
  }

  async delete(name: string): Promise<boolean> {
    return this.stores.delete(name)
  }
}

interface WorkerInstance {
  version: string
  state: 'installing' | 'installed' | 'activating' | 'activated' | 'redundant'
  install: () => Promise<void>
  activate: () => Promise<void>
  fetch: (req: MemoryRequest) => Promise<MemoryResponse | undefined>
  postMessage: (data: unknown, port?: { postMessage: (msg: unknown) => void }) => Promise<void>
}

function createSwBrowserHarness(origin = 'https://mylife.local') {
  const caches = new MemoryCacheStorage()
  const serverFiles = new Map<string, string>()
  let online = true
  let activeWorker: WorkerInstance | null = null
  let waitingWorker: WorkerInstance | null = null
  let claimedClients = 0
  let controllerChanges = 0

  const fetchFromServer = async (req: string | MemoryRequest): Promise<MemoryResponse> => {
    if (!online) {
      throw new TypeError('Failed to fetch (offline)')
    }
    const url = typeof req === 'string' ? req : new URL(req.url).pathname
    const content = serverFiles.get(url)
    if (content === undefined) {
      return new MemoryResponse('Not found', { status: 404 })
    }
    return new MemoryResponse(content, { status: 200, type: 'basic' })
  }

  function instantiateWorker(source: string, versionTag: string): WorkerInstance {
    const listeners = new Map<string, Array<(event: unknown) => void>>()
    const pendingWaits: Promise<unknown>[] = []

    const registration = {
      get active() {
        return activeWorker
      },
      get waiting() {
        return waitingWorker
      },
    }

    const worker: WorkerInstance = {
      version: versionTag,
      state: 'installing',
      async install() {
        pendingWaits.length = 0
        for (const fn of listeners.get('install') ?? []) {
          fn({
            waitUntil(promise: Promise<unknown>) {
              pendingWaits.push(promise)
            },
          })
        }
        await Promise.all(pendingWaits)
        if (worker.state === 'installing') {
          worker.state = 'installed'
          if (activeWorker) {
            waitingWorker = worker
          }
        }
      },
      async activate() {
        worker.state = 'activating'
        pendingWaits.length = 0
        for (const fn of listeners.get('activate') ?? []) {
          fn({
            waitUntil(promise: Promise<unknown>) {
              pendingWaits.push(promise)
            },
          })
        }
        await Promise.all(pendingWaits)
        if (activeWorker && activeWorker !== worker) {
          activeWorker.state = 'redundant'
        }
        if (waitingWorker === worker) {
          waitingWorker = null
        }
        activeWorker = worker
        worker.state = 'activated'
      },
      async fetch(req: MemoryRequest): Promise<MemoryResponse | undefined> {
        let responded: Promise<MemoryResponse> | undefined
        for (const fn of listeners.get('fetch') ?? []) {
          fn({
            request: req,
            respondWith(promise: Promise<MemoryResponse>) {
              responded = promise
            },
          })
        }
        return responded ? await responded : undefined
      },
      async postMessage(data: unknown, port?: { postMessage: (msg: unknown) => void }) {
        pendingWaits.length = 0
        for (const fn of listeners.get('message') ?? []) {
          fn({
            data,
            ports: port ? [port] : [],
            waitUntil(promise: Promise<unknown>) {
              pendingWaits.push(promise)
            },
          })
        }
        await Promise.all(pendingWaits)
      },
    }

    const selfEnv = {
      location: { origin },
      registration,
      caches,
      Request: MemoryRequest,
      Response: MemoryResponse,
      URL,
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      async skipWaiting() {
        await worker.activate()
      },
      clients: {
        async claim() {
          claimedClients += 1
          controllerChanges += 1
        },
      },
    }

    const ctx = vm.createContext({
      self: selfEnv,
      caches,
      fetch: fetchFromServer,
      Request: MemoryRequest,
      Response: MemoryResponse,
      URL,
      Promise,
    })
    vm.runInContext(source, ctx)
    return worker
  }

  return {
    caches,
    serverFiles,
    setOnline(next: boolean) {
      online = next
    },
    get active() {
      return activeWorker
    },
    get waiting() {
      return waitingWorker
    },
    get claimedClients() {
      return claimedClients
    },
    get controllerChanges() {
      return controllerChanges
    },
    instantiateWorker,
  }
}

function buildVersionBundle(version: string, jsFile: string, cssFile: string) {
  const html = `<!doctype html><html><head><script type="module" src="${jsFile}"></script><link rel="stylesheet" href="${cssFile}"></head><body><div id="root">MyLife ${version}</div></body></html>`
  const js = `console.log("MyLife bundle ${version}");`
  const css = `/* ${version} */`
  const precache = [
    '/',
    '/index.html',
    '/manifest.webmanifest',
    '/favicon.svg',
    '/icons/icon.svg',
    '/icons/apple-touch-icon.png',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    jsFile,
    cssFile,
  ]
  const swSource = buildServiceWorkerSource(version, precache)
  return { html, js, css, jsFile, cssFile, swSource, precache }
}

test('V1 -> V2 SW lifecycle guarantees atomic HTML/JS/CSS consistency offline & online without reload loops', async () => {
  const harness = createSwBrowserHarness()
  const v1 = buildVersionBundle('v1', '/assets/index-V1HASH.js', '/assets/index-V1HASH.css')
  const v2 = buildVersionBundle('v2', '/assets/index-V2HASH.js', '/assets/index-V2HASH.css')

  const putStaticShared = () => {
    harness.serverFiles.set('/manifest.webmanifest', '{"name":"MyLife – Personal OS"}')
    harness.serverFiles.set('/favicon.svg', '<svg/>')
    harness.serverFiles.set('/icons/icon.svg', '<svg/>')
    harness.serverFiles.set('/icons/apple-touch-icon.png', 'png180')
    harness.serverFiles.set('/icons/icon-192.png', 'png192')
    harness.serverFiles.set('/icons/icon-512.png', 'png512')
  }

  const deploy = (bundle: ReturnType<typeof buildVersionBundle>, dropOldAssets = true) => {
    if (dropOldAssets) {
      for (const key of Array.from(harness.serverFiles.keys())) {
        if (key.startsWith('/assets/')) harness.serverFiles.delete(key)
      }
    }
    putStaticShared()
    harness.serverFiles.set('/', bundle.html)
    harness.serverFiles.set('/index.html', bundle.html)
    harness.serverFiles.set(bundle.jsFile, bundle.js)
    harness.serverFiles.set(bundle.cssFile, bundle.css)
  }

  // Scenario 1: V1 online, no update
  deploy(v1)
  const sw1 = harness.instantiateWorker(v1.swSource, 'v1')
  await sw1.install()
  assert.equal(harness.active, sw1)
  assert.equal(harness.waiting, null)
  assert.equal(harness.controllerChanges, 1) // first claim does not trigger reload loop in app

  const v1NavOnline = await sw1.fetch(new MemoryRequest('/', { mode: 'navigate' }))
  assert.ok(v1NavOnline?.ok)
  const v1NavHtml = await v1NavOnline!.text()
  assert.ok(v1NavHtml.includes(v1.jsFile))
  assert.ok(v1NavHtml.includes(v1.cssFile))
  const v1JsOnline = await sw1.fetch(new MemoryRequest(v1.jsFile))
  assert.equal(await v1JsOnline?.text(), v1.js)

  // Scenario 2: Deploy V2 (atomic deploy deletes V1 hashed assets on server); V2 installs and waits
  deploy(v2, true)
  const sw2 = harness.instantiateWorker(v2.swSource, 'v2')
  await sw2.install()
  assert.equal(harness.active, sw1)
  assert.equal(harness.waiting, sw2)
  assert.equal(sw2.state, 'installed')
  assert.deepEqual((await harness.caches.keys()).sort(), ['mylife-app-shell-v1', 'mylife-app-shell-v2'])

  // Scenario 3: User still on V1 reloads online while V2 is waiting -> SW1 serves V1 HTML (does NOT poison cache V1!)
  const v1NavWhileV2Waiting = await sw1.fetch(new MemoryRequest('/', { mode: 'navigate' }))
  const stillV1Html = await v1NavWhileV2Waiting!.text()
  assert.ok(stillV1Html.includes(v1.jsFile), 'SW1 must keep serving V1 HTML while V2 is waiting')
  assert.ok(!stillV1Html.includes(v2.jsFile), 'SW1 must never mix V2 HTML into V1 controlled navigation')

  // Verify V1 cache store was NOT overwritten with V2 HTML
  const cacheV1 = await harness.caches.open('mylife-app-shell-v1')
  const storedV1Index = await cacheV1.match('/index.html')
  assert.ok((await storedV1Index!.text()).includes(v1.jsFile))
  assert.equal(await cacheV1.match(v2.jsFile), undefined)

  // Scenario 4 & 5: Network goes offline while V2 is waiting -> reload offline stays 100% consistent on V1
  harness.setOnline(false)
  const v1NavOffline = await sw1.fetch(new MemoryRequest('/', { mode: 'navigate' }))
  assert.equal(v1NavOffline?.status, 200)
  const offlineHtml = await v1NavOffline!.text()
  assert.ok(offlineHtml.includes(v1.jsFile))
  assert.ok(offlineHtml.includes(v1.cssFile))

  const offlineV1Js = await sw1.fetch(new MemoryRequest(v1.jsFile))
  const offlineV1Css = await sw1.fetch(new MemoryRequest(v1.cssFile))
  assert.equal(offlineV1Js?.status, 200)
  assert.equal(offlineV1Css?.status, 200)
  assert.equal(await offlineV1Js?.text(), v1.js)
  assert.equal(await offlineV1Css?.text(), v1.css)

  // Uncached runtime asset fetch offline fails gracefully with 503 instead of throwing
  const offlineMissing = await sw1.fetch(new MemoryRequest('/assets/nonexistent.js'))
  assert.equal(offlineMissing?.status, 503)

  // Scenario 6, 7, 8, 9: Back online -> user accepts update -> V2 activates, prunes V1, single controllerchange
  harness.setOnline(true)
  const controllerBeforeAccept = harness.controllerChanges
  await sw2.postMessage({ type: 'SKIP_WAITING' })

  assert.equal(harness.active, sw2)
  assert.equal(harness.waiting, null)
  assert.equal(sw2.state, 'activated')
  assert.equal(sw1.state, 'redundant')
  assert.equal(harness.controllerChanges - controllerBeforeAccept, 1) // single reload, zero loop
  assert.deepEqual(await harness.caches.keys(), ['mylife-app-shell-v2'])

  // Reopen app under V2 both online and offline -> exact V2 HTML + V2 JS + V2 CSS, no missing hash
  const v2NavOnline = await sw2.fetch(new MemoryRequest('/', { mode: 'navigate' }))
  assert.ok((await v2NavOnline!.text()).includes(v2.jsFile))
  harness.setOnline(false)
  const v2NavOffline = await sw2.fetch(new MemoryRequest('/', { mode: 'navigate' }))
  assert.equal(v2NavOffline?.status, 200)
  assert.ok((await v2NavOffline!.text()).includes(v2.jsFile))
  const v2JsOffline = await sw2.fetch(new MemoryRequest(v2.jsFile))
  const v2CssOffline = await sw2.fetch(new MemoryRequest(v2.cssFile))
  assert.equal(v2JsOffline?.status, 200)
  assert.equal(v2CssOffline?.status, 200)
})

test('built dist/sw.js precaches exact hashed assets from dist/index.html and serves them offline consistently', async () => {
  const distDir = path.resolve(process.cwd(), 'dist')
  const swPath = path.join(distDir, 'sw.js')
  const indexPath = path.join(distDir, 'index.html')
  assert.ok(fs.existsSync(swPath), 'dist/sw.js must exist')
  assert.ok(fs.existsSync(indexPath), 'dist/index.html must exist')

  const swSource = fs.readFileSync(swPath, 'utf8')
  const indexHtml = fs.readFileSync(indexPath, 'utf8')
  const precacheMatch = swSource.match(/const PRECACHE = (\[.*?\])/)
  assert.ok(precacheMatch, 'PRECACHE manifest missing from dist/sw.js')
  const precache: string[] = JSON.parse(precacheMatch[1])

  // Verify hashed JS/CSS references in dist/index.html exist in PRECACHE
  const jsRef = indexHtml.match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
  const cssRef = indexHtml.match(/href="(\/assets\/[^"]+\.css)"/)?.[1]
  assert.ok(jsRef && precache.includes(jsRef), `Hashed JS ${jsRef} missing from PRECACHE`)
  assert.ok(cssRef && precache.includes(cssRef), `Hashed CSS ${cssRef} missing from PRECACHE`)

  // Verify navigation in built dist/sw.js uses Cache-First (does not put '/' or '/index.html' outside install)
  const harness = createSwBrowserHarness()
  for (const urlPath of precache) {
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\//, '')
    const full = path.join(distDir, rel)
    assert.ok(fs.existsSync(full), `Missing precache asset in dist/: ${rel}`)
    harness.serverFiles.set(urlPath, fs.readFileSync(full, 'utf8'))
  }

  const swBuilt = harness.instantiateWorker(swSource, 'built')
  await swBuilt.install()
  assert.equal(harness.active, swBuilt)

  // Replace server HTML with newer future HTML while built SW stays active, verify built SW serves cached HTML
  harness.serverFiles.set('/', '<html>FUTURE V999</html>')
  harness.serverFiles.set('/index.html', '<html>FUTURE V999</html>')

  const navRes = await swBuilt.fetch(new MemoryRequest('/', { mode: 'navigate' }))
  assert.equal(navRes?.status, 200)
  assert.equal(await navRes?.text(), indexHtml)

  harness.setOnline(false)
  const offlineRes = await swBuilt.fetch(new MemoryRequest('/', { mode: 'navigate' }))
  assert.equal(offlineRes?.status, 200)
  assert.equal(await offlineRes?.text(), indexHtml)
})

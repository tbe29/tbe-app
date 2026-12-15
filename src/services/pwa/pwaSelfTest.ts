import type {
  SelfTestItemResult,
  SelfTestSuiteReport,
} from '../encryption/cryptoSelfTest'
import { closeDatabaseConnection, openMyLifeDatabase } from '../storage/db'
import { MYLIFE_DB_NAME, STORE_META, STORE_RECORDS } from '../../types/models'
import {
  requestPruneOldCaches,
  SW_CACHE_PREFIX,
} from './pwaService'

async function databaseCounts(): Promise<string> {
  if (typeof indexedDB.databases !== 'function') return 'unsupported'
  const list = await indexedDB.databases()
  if (!list.some((item) => item.name === MYLIFE_DB_NAME)) return 'absent'
  const db = await openMyLifeDatabase(MYLIFE_DB_NAME)
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_META, STORE_RECORDS], 'readonly')
      const meta = tx.objectStore(STORE_META).count()
      const records = tx.objectStore(STORE_RECORDS).count()
      tx.oncomplete = () => resolve(meta.result + ':' + records.result)
      tx.onerror = () => reject(tx.error ?? new Error('Không thể đọc trạng thái IndexedDB.'))
    })
  } finally {
    closeDatabaseConnection(db)
  }
}

export async function runPwaSelfTest(): Promise<SelfTestSuiteReport> {
  const start = performance.now()
  const results: SelfTestItemResult[] = []
  const add = (id: number, name: string, passed: boolean, detail: string) =>
    results.push({ id, name, passed, detail })

  try {
    const response = await fetch('/manifest.webmanifest', { cache: 'no-store' })
    const manifest = (await response.json()) as {
      name?: unknown
      short_name?: unknown
      display?: unknown
      icons?: Array<{ src?: string }>
    }
    const iconsOk =
      Array.isArray(manifest.icons) &&
      manifest.icons.length >= 4 &&
      (await Promise.all(
        manifest.icons.map(async (icon) => {
          if (!icon.src) return false
          return (await fetch(icon.src, { cache: 'no-store' })).ok
        }),
      )).every(Boolean)
    add(
      1,
      'Manifest và biểu tượng PWA/iOS',
      response.ok &&
        manifest.name === 'MyLife – Personal OS' &&
        manifest.short_name === 'MyLife' &&
        manifest.display === 'standalone' &&
        iconsOk,
      iconsOk
        ? 'Manifest hợp lệ; 4 biểu tượng tải được.'
        : 'Manifest hoặc một biểu tượng bị thiếu.',
    )
  } catch (error) {
    add(
      1,
      'Manifest và biểu tượng PWA/iOS',
      false,
      error instanceof Error ? error.message : 'Không tải được manifest.',
    )
  }

  if (!import.meta.env.PROD) {
    add(
      2,
      'Service Worker production',
      false,
      'Service Worker tắt trong dev để bảo vệ HMR. Hãy chạy build rồi preview.',
    )
    return {
      allPassed: false,
      passedCount: results.filter((item) => item.passed).length,
      totalCount: results.length,
      durationMs: Math.round(performance.now() - start),
      results,
    }
  }

  let registration: ServiceWorkerRegistration | undefined
  try {
    registration = await navigator.serviceWorker.getRegistration('/')
    const controlled =
      registration?.active?.state === 'activated' &&
      navigator.serviceWorker.controller !== null
    add(
      2,
      'Service Worker đang điều khiển trang',
      controlled,
      controlled
        ? 'SW đã kích hoạt và điều khiển trang production.'
        : 'SW chưa điều khiển trang; tải lại trang một lần rồi thử lại.',
    )
  } catch (error) {
    add(
      2,
      'Service Worker đang điều khiển trang',
      false,
      error instanceof Error ? error.message : 'Không đọc được trạng thái SW.',
    )
  }

  let cache: Cache | null = null
  try {
    const names = (await caches.keys()).filter((name) =>
      name.startsWith(SW_CACHE_PREFIX),
    )
    if (names.length === 1) {
      const activeCacheName = names[0]
      cache = await caches.open(activeCacheName)
    }
    const paths = cache
      ? (await cache.keys()).map((request) => new URL(request.url).pathname)
      : []
    const hasShell = paths.includes('/') || paths.includes('/index.html')
    const hasManifest = paths.includes('/manifest.webmanifest')
    const hasPng = [
      '/icons/apple-touch-icon.png',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
    ].every((path) => paths.includes(path))
    const hasJs = paths.some((path) => path.startsWith('/assets/') && path.endsWith('.js'))
    const hasCss = paths.some((path) => path.startsWith('/assets/') && path.endsWith('.css'))
    const passed = names.length === 1 && hasShell && hasManifest && hasPng && hasJs && hasCss
    add(
      3,
      'App Shell và gói JS/CSS nằm trong CacheStorage',
      passed,
      passed
        ? 'Đã có HTML, manifest, PNG, JS và CSS trong cache. Đây chưa phải bài thử mất mạng; cần ngắt mạng rồi tải lại trang để xác nhận offline thực tế.'
        : 'Cache thiếu App Shell hoặc một trong các gói tài nguyên đã build.',
    )
  } catch (error) {
    add(
      3,
      'App Shell và gói JS/CSS nằm trong CacheStorage',
      false,
      error instanceof Error ? error.message : 'Không đọc được CacheStorage.',
    )
  }

  const oldCacheName = SW_CACHE_PREFIX + 'self-test-old-cache'
  try {
    const before = await databaseCounts()
    const dummy = await caches.open(oldCacheName)
    await dummy.put(
      '/self-test-placeholder.txt',
      new Response('temporary cache entry', { status: 200 }),
    )
    const pruneResult = await requestPruneOldCaches()
    const after = await databaseCounts()
    const names = await caches.keys()
    const passed =
      pruneResult.deletedKeys.includes(oldCacheName) &&
      !names.includes(oldCacheName) &&
      names.includes(pruneResult.activeCacheName) &&
      before === after
    add(
      4,
      'Service Worker dọn cache cũ, giữ nguyên IndexedDB',
      passed,
      passed
        ? 'Hàm dọn cache trong SW đã xóa cache thử và IndexedDB không đổi. Việc nâng cấp thật giữa hai build cần kiểm tra thủ công.'
        : 'Không xác nhận được việc dọn cache hoặc IndexedDB đã thay đổi.',
    )
  } catch (error) {
    add(
      4,
      'Service Worker dọn cache cũ, giữ nguyên IndexedDB',
      false,
      error instanceof Error ? error.message : 'Không gọi được hàm dọn cache.',
    )
  } finally {
    await caches.delete(oldCacheName)
  }

  try {
    const names = (await caches.keys()).filter((name) =>
      name.startsWith(SW_CACHE_PREFIX),
    )
    let safe = names.length > 0
    for (const name of names) {
      const current = await caches.open(name)
      for (const request of await current.keys()) {
        const url = new URL(request.url)
        const allowed =
          request.method === 'GET' &&
          url.origin === location.origin &&
          (url.pathname === '/' ||
            url.pathname === '/index.html' ||
            url.pathname === '/manifest.webmanifest' ||
            url.pathname === '/favicon.svg' ||
            url.pathname.startsWith('/assets/') ||
            url.pathname.startsWith('/icons/'))
        if (!allowed) safe = false
      }
    }
    add(
      5,
      'Cache chỉ chứa tài nguyên tĩnh cùng nguồn',
      safe,
      safe
        ? 'Các URL cache đều thuộc App Shell/tài nguyên tĩnh. Không cache IndexedDB. Cần kiểm tra offline riêng bằng cách ngắt mạng và tải lại.'
        : 'Có URL không nằm trong danh sách tài nguyên tĩnh được phép.',
    )
  } catch (error) {
    add(
      5,
      'Cache chỉ chứa tài nguyên tĩnh cùng nguồn',
      false,
      error instanceof Error ? error.message : 'Không kiểm tra được cache.',
    )
  }

  const passedCount = results.filter((item) => item.passed).length
  return {
    allPassed: passedCount === results.length,
    passedCount,
    totalCount: results.length,
    durationMs: Math.round(performance.now() - start),
    results,
  }
}




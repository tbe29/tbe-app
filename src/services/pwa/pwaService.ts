export const SW_CACHE_PREFIX = 'mylife-app-shell-'

export type ServiceWorkerUpdateCheckStatus =
  | 'update_ready'
  | 'installing'
  | 'up_to_date'
  | 'unavailable'
  | 'error'

export interface PwaState {
  production: boolean
  online: boolean
  supported: boolean
  registered: boolean
  updateAvailable: boolean
  isApplyingUpdate: boolean
  activeCacheName: string | null
}

type Listener = () => void

let registration: ServiceWorkerRegistration | null = null
let waitingWorker: ServiceWorker | null = null
let reloadAfterControllerChange = false
const listeners = new Set<Listener>()

export function isNativeCapacitorScheme(): boolean {
  return (
    typeof window !== 'undefined' &&
    /^(?:capacitor|ionic):$/.test(window.location?.protocol ?? '')
  )
}

let state: PwaState = {
  production: import.meta.env.PROD,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  supported:
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    !isNativeCapacitorScheme(),
  registered: false,
  updateAvailable: false,
  isApplyingUpdate: false,
  activeCacheName: null,
}

function emit(): void {
  for (const listener of listeners) listener()
}

function setState(next: Partial<PwaState>): void {
  state = { ...state, ...next }
  emit()
}

export function getPwaState(): PwaState {
  return state
}

export function subscribePwaState(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

async function refreshCacheName(): Promise<void> {
  try {
    const names = (await caches.keys()).filter((name) =>
      name.startsWith(SW_CACHE_PREFIX),
    )
    setState({ activeCacheName: names.length ? names[names.length - 1] : null })
  } catch {
    setState({ activeCacheName: null })
  }
}

function trackRegistration(reg: ServiceWorkerRegistration): void {
  const inspectWaiting = () => {
    if (reg.waiting) {
      waitingWorker = reg.waiting
      setState({ updateAvailable: true })
    }
  }
  inspectWaiting()
  reg.addEventListener('updatefound', () => {
    const installing = reg.installing
    if (!installing) return
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed') {
        if (navigator.serviceWorker.controller) inspectWaiting()
        else void refreshCacheName()
      }
      if (installing.state === 'activated') void refreshCacheName()
    })
  })
}

let listenersStarted = false
function startBrowserListeners(): void {
  if (listenersStarted || typeof window === 'undefined') return
  listenersStarted = true
  window.addEventListener('online', () => {
    setState({ online: true })
    if (import.meta.env.PROD && !isNativeCapacitorScheme()) {
      void checkForServiceWorkerUpdate()
    }
  })
  window.addEventListener('offline', () => setState({ online: false }))
  document.addEventListener('visibilitychange', () => {
    if (
      import.meta.env.PROD &&
      !isNativeCapacitorScheme() &&
      document.visibilityState === 'visible' &&
      navigator.onLine
    ) {
      void checkForServiceWorkerUpdate()
    }
  })
  if (import.meta.env.PROD && !isNativeCapacitorScheme() && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      waitingWorker = null
      void refreshCacheName()
      setState({ updateAvailable: false, isApplyingUpdate: false })
      if (reloadAfterControllerChange) {
        reloadAfterControllerChange = false
        window.location.reload()
      }
    })
  }
}

export async function registerMyLifeServiceWorker(): Promise<void> {
  startBrowserListeners()
  if (isNativeCapacitorScheme()) {
    setState({ supported: false, registered: false })
    return
  }
  if (!import.meta.env.PROD) {
    setState({ production: false, registered: false })
    return
  }
  if (!('serviceWorker' in navigator)) {
    setState({ supported: false, registered: false })
    return
  }
  try {
    registration = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    })
    setState({ production: true, registered: true })
    trackRegistration(registration)
    await refreshCacheName()
  } catch {
    setState({ production: true, registered: false })
  }
}

export async function checkForServiceWorkerUpdateStatus(): Promise<ServiceWorkerUpdateCheckStatus> {
  if (!import.meta.env.PROD || !registration) return 'unavailable'
  try {
    await registration.update()
    if (registration.waiting) {
      waitingWorker = registration.waiting
      setState({ updateAvailable: true })
      return 'update_ready'
    }
    if (registration.installing) {
      return 'installing'
    }
    return 'up_to_date'
  } catch {
    return 'error'
  }
}

export async function checkForServiceWorkerUpdate(): Promise<boolean> {
  const status = await checkForServiceWorkerUpdateStatus()
  return status === 'update_ready' || status === 'installing' || status === 'up_to_date'
}

export async function applyPendingServiceWorkerUpdate(): Promise<void> {
  if (state.isApplyingUpdate) return
  const worker = waitingWorker ?? registration?.waiting
  if (!worker || worker.state === 'redundant') {
    waitingWorker = null
    setState({ updateAvailable: false, isApplyingUpdate: false })
    window.location.reload()
    return
  }
  setState({ isApplyingUpdate: true })
  reloadAfterControllerChange = true
  try {
    worker.postMessage({ type: 'SKIP_WAITING' })
  } catch {
    reloadAfterControllerChange = false
    setState({ isApplyingUpdate: false })
  }
}

export async function requestPruneOldCaches(): Promise<{
  activeCacheName: string
  deletedKeys: string[]
}> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
    throw new Error('Hãy chạy bản production bằng npm.cmd run preview.')
  }
  const reg =
    registration ?? (await navigator.serviceWorker.getRegistration('/')
  )
  const worker = reg?.active
  if (!worker) throw new Error('Chưa có Service Worker đang hoạt động.')

  return new Promise((resolve, reject) => {
    const channel = new MessageChannel()
    const timeout = window.setTimeout(() => {
      channel.port1.close()
      reject(new Error('Service Worker không phản hồi yêu cầu dọn cache.'))
    }, 5000)
    channel.port1.onmessage = (event: MessageEvent) => {
      window.clearTimeout(timeout)
      channel.port1.close()
      const data = event.data as {
        ok?: boolean
        activeCacheName?: string
        deletedKeys?: string[]
      }
      if (!data?.ok || typeof data.activeCacheName !== 'string') {
        reject(new Error('Phản hồi dọn cache từ Service Worker không hợp lệ.'))
        return
      }
      resolve({
        activeCacheName: data.activeCacheName,
        deletedKeys: Array.isArray(data.deletedKeys) ? data.deletedKeys : [],
      })
    }
    worker.postMessage({ type: 'PRUNE_OUTDATED_CACHES' }, [channel.port2])
  })
}


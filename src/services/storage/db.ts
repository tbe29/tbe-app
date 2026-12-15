/**
 * MyLife – Personal OS | IndexedDB Connection & Schema Manager (Milestone 0.3)
 *
 * Quản lý kết nối tới cơ sở dữ liệu IndexedDB (mặc định: mylife_db, version 1).
 * - Tạo hai object store: 'meta' và 'records' trong onupgradeneeded mà không xóa dữ liệu hiện có.
 * - Tuyệt đối không dùng deleteDatabase() hoặc xóa object store để "sửa" lỗi trên DB thật.
 * - Theo dõi các kết nối đang mở để đóng an toàn sau mỗi thao tác hoặc khi trang nhận sự kiện pagehide.
 */

import {
  MYLIFE_DB_NAME,
  MYLIFE_DB_VERSION,
  STORE_META,
  STORE_RECORDS,
} from '../../types/models'

export const INDEX_BY_GENERATION = 'by_generation'
export const INDEX_BY_GENERATION_MODULE = 'by_generation_module'
export const INDEX_BY_UPDATED_AT = 'by_updatedAt'

const activeConnections = new Set<IDBDatabase>()
let pageUnloadListenerRegistered = false

function assertIndexedDbAvailable(): IDBFactory {
  if (typeof window === 'undefined' || !window.indexedDB) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ IndexedDB.')
  }
  return window.indexedDB
}

function ensurePageUnloadCleanupRegistered(): void {
  if (pageUnloadListenerRegistered || typeof window === 'undefined') {
    return
  }
  pageUnloadListenerRegistered = true

  const handlePageUnload = () => {
    closeAllActiveConnections()
  }

  window.addEventListener('pagehide', handlePageUnload)
  window.addEventListener('beforeunload', handlePageUnload)
}

/**
 * Đóng một kết nối IDBDatabase cụ thể và gỡ khỏi danh sách theo dõi.
 */
export function closeDatabaseConnection(db: IDBDatabase | null | undefined): void {
  if (!db) {
    return
  }
  activeConnections.delete(db)
  try {
    db.close()
  } catch {
    // Bỏ qua nếu kết nối đã đóng trước đó
  }
}

/**
 * Đóng toàn bộ các kết nối IndexedDB đang mở của ứng dụng.
 */
export function closeAllActiveConnections(): void {
  for (const db of Array.from(activeConnections)) {
    closeDatabaseConnection(db)
  }
  activeConnections.clear()
}

/**
 * Khởi tạo hoặc nâng cấp cấu trúc object stores bên trong sự kiện onupgradeneeded.
 * Chỉ tạo store/index còn thiếu, tuyệt đối không xóa store hay dữ liệu đang tồn tại.
 */
export function applySchemaUpgrade(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(STORE_META)) {
    db.createObjectStore(STORE_META, { keyPath: 'id' })
  }

  if (!db.objectStoreNames.contains(STORE_RECORDS)) {
    const recordsStore = db.createObjectStore(STORE_RECORDS, {
      keyPath: ['generation', 'id'],
    })
    recordsStore.createIndex(INDEX_BY_GENERATION, 'generation', {
      unique: false,
    })
    recordsStore.createIndex(
      INDEX_BY_GENERATION_MODULE,
      ['generation', 'module'],
      { unique: false }
    )
    recordsStore.createIndex(
      INDEX_BY_UPDATED_AT,
      ['generation', 'updatedAt'],
      { unique: false }
    )
  }
}

/**
 * Mở kết nối tới cơ sở dữ liệu IndexedDB bằng Promise API.
 * Xử lý rõ các sự kiện onupgradeneeded, onerror, onblocked và onversionchange.
 */
export function openMyLifeDatabase(
  dbName: string = MYLIFE_DB_NAME,
  version: number = MYLIFE_DB_VERSION
): Promise<IDBDatabase> {
  const idbFactory = assertIndexedDbAvailable()
  ensurePageUnloadCleanupRegistered()

  return new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false
    const request = idbFactory.open(dbName, version)

    request.onupgradeneeded = (event) => {
      const db = request.result
      const upgradeTx = request.transaction

      if (upgradeTx) {
        upgradeTx.onabort = () => {
          if (!settled) {
            settled = true
            closeDatabaseConnection(db)
            reject(
              new Error('Giao dịch nâng cấp cấu trúc IndexedDB bị hủy (abort).')
            )
          }
        }
        upgradeTx.onerror = () => {
          if (!settled) {
            settled = true
            closeDatabaseConnection(db)
            reject(
              new Error('Phát sinh lỗi trong quá trình khởi tạo object stores.')
            )
          }
        }
      }

      try {
        // Chỉ tạo các store còn thiếu, bảo toàn dữ liệu hiện có
        if (event.oldVersion < 1 || !db.objectStoreNames.contains(STORE_META) || !db.objectStoreNames.contains(STORE_RECORDS)) {
          applySchemaUpgrade(db)
        }
      } catch (err) {
        if (upgradeTx) {
          try {
            upgradeTx.abort()
          } catch {
            // Bỏ qua nếu transaction đã kết thúc
          }
        }
        if (!settled) {
          settled = true
          closeDatabaseConnection(db)
          reject(
            err instanceof Error
              ? err
              : new Error('Không thể nâng cấp cấu trúc cơ sở dữ liệu IndexedDB.')
          )
        }
      }
    }

    request.onblocked = () => {
      if (!settled) {
        settled = true
        reject(
          new Error(
            'Kết nối cơ sở dữ liệu bị chặn (blocked) do có kết nối cũ chưa đóng.'
          )
        )
      }
    }

    request.onerror = () => {
      if (!settled) {
        settled = true
        reject(
          new Error(
            `Không thể mở cơ sở dữ liệu IndexedDB "${dbName}": ${
              request.error?.message ?? 'Lỗi không xác định'
            }`
          )
        )
      }
    }

    request.onsuccess = () => {
      const db = request.result
      activeConnections.add(db)

      db.onversionchange = () => {
        closeDatabaseConnection(db)
      }

      db.onclose = () => {
        activeConnections.delete(db)
      }

      if (!settled) {
        settled = true
        resolve(db)
      } else {
        closeDatabaseConnection(db)
      }
    }
  })
}

/**
 * Chạy một hàm thao tác với kết nối IndexedDB và đảm bảo đóng kết nối ngay trong khối finally.
 */
export async function withDatabaseConnection<T>(
  operation: (db: IDBDatabase) => Promise<T>,
  dbName: string = MYLIFE_DB_NAME
): Promise<T> {
  const db = await openMyLifeDatabase(dbName, MYLIFE_DB_VERSION)
  try {
    return await operation(db)
  } finally {
    closeDatabaseConnection(db)
  }
}

/**
 * Gói một IDBRequest thành Promise.
 */
export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      reject(
        request.error ?? new Error('Yêu cầu truy xuất IndexedDB thất bại.')
      )
  })
}


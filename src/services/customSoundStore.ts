/**
 * tbe / MyLife – Personal OS | Device-Local Custom Audio Store (Isolated IndexedDB)
 *
 * Lưu trữ file âm thanh tự chọn (MP3 / M4A / WAV / AAC / OGG) ngay trên thiết bị:
 * - Dùng IndexedDB tách biệt hoàn toàn (`mylife_custom_audio_db`), KHÔNG động vào
 *   `mylife_db` (Vault mã hóa) và KHÔNG làm nặng file sao lưu `.mylife.json`.
 * - Lưu dạng `ArrayBuffer` để tương thích tuyệt đối với mọi phiên bản iOS Safari.
 */

export const CUSTOM_SOUND_DB_NAME = 'mylife_custom_audio_db'
const CUSTOM_SOUND_DB_VERSION = 1
const STORE_NAME = 'custom_sounds'

export type CustomSoundSlotId =
  | 'augmentOpen'
  | 'reroll'
  | 'augmentLock'
  | 'levelUp'
  | 'ping'
  | 'pingMissing'
  | 'cardSwipe'
  | 'ambient'

export interface CustomSoundMeta {
  readonly slotId: CustomSoundSlotId
  readonly fileName: string
  readonly mimeType: string
  readonly sizeBytes: number
  readonly updatedAt: string
}

export interface CustomSoundRecord extends CustomSoundMeta {
  readonly data: ArrayBuffer
}

const MAX_SFX_BYTES = 3 * 1024 * 1024 // 3 MB
const MAX_AMBIENT_BYTES = 12 * 1024 * 1024 // 12 MB

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
}

const ALLOWED_MIMES = new Set<string>([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/ogg',
  'audio/webm',
])

export function validateCustomAudioFile(
  file: Pick<File, 'name' | 'type' | 'size'>,
  slotId: CustomSoundSlotId
): { ok: true; mimeType: string } | { ok: false; error: string } {
  if (!file || typeof file.size !== 'number' || file.size <= 0) {
    return { ok: false, error: 'Tệp âm thanh trống hoặc không đọc được.' }
  }

  const maxBytes = slotId === 'ambient' ? MAX_AMBIENT_BYTES : MAX_SFX_BYTES
  if (file.size > maxBytes) {
    const limitMb = Math.round(maxBytes / (1024 * 1024))
    return {
      ok: false,
      error: `Tệp quá lớn. Giới hạn tối đa là ${limitMb} MB cho mục này.`,
    }
  }

  const normalizedType = (file.type || '').toLowerCase().split(';')[0].trim()
  const lowerName = (file.name || '').toLowerCase().trim()
  const extMatch = /\.(mp3|wav|m4a|aac|ogg|webm)$/.exec(lowerName)
  const inferredMime = extMatch ? EXT_TO_MIME[`.${extMatch[1]}`] : ''

  if (normalizedType && ALLOWED_MIMES.has(normalizedType)) {
    return {
      ok: true,
      mimeType: normalizedType === 'audio/mp3' ? 'audio/mpeg' : normalizedType,
    }
  }
  if (inferredMime) {
    return { ok: true, mimeType: inferredMime }
  }

  return {
    ok: false,
    error: 'Hãy chọn tệp âm thanh MP3, M4A, WAV hoặc AAC.',
  }
}

function getIndexedDb(): IDBFactory | null {
  if (typeof indexedDB !== 'undefined') return indexedDB
  if (typeof window !== 'undefined' && window.indexedDB) return window.indexedDB
  return null
}

function openCustomSoundDb(dbName = CUSTOM_SOUND_DB_NAME): Promise<IDBDatabase> {
  const idb = getIndexedDb()
  if (!idb) {
    return Promise.reject(new Error('Trình duyệt không hỗ trợ lưu âm thanh cục bộ.'))
  }
  return new Promise((resolve, reject) => {
    const req = idb.open(dbName, CUSTOM_SOUND_DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'slotId' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () =>
      reject(req.error ?? new Error('Không thể mở kho âm thanh cục bộ.'))
  })
}

export async function saveCustomSoundRecord(
  record: CustomSoundRecord,
  dbName = CUSTOM_SOUND_DB_NAME
): Promise<CustomSoundMeta> {
  const db = await openCustomSoundDb(dbName)
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put(record)
      tx.oncomplete = () => resolve()
      tx.onerror = () =>
        reject(tx.error ?? new Error('Không thể lưu tệp âm thanh vào thiết bị.'))
      tx.onabort = () =>
        reject(tx.error ?? new Error('Thao tác lưu âm thanh bị gián đoạn.'))
    })
    return {
      slotId: record.slotId,
      fileName: record.fileName,
      mimeType: record.mimeType,
      sizeBytes: record.sizeBytes,
      updatedAt: record.updatedAt,
    }
  } finally {
    db.close()
  }
}

export async function saveCustomSoundFile(
  slotId: CustomSoundSlotId,
  file: File,
  dbName = CUSTOM_SOUND_DB_NAME
): Promise<{ meta: CustomSoundMeta; record: CustomSoundRecord }> {
  const check = validateCustomAudioFile(file, slotId)
  if (!check.ok) {
    throw new Error(check.error)
  }
  const data = await file.arrayBuffer()
  const record: CustomSoundRecord = {
    slotId,
    fileName: file.name.trim().slice(0, 80) || `${slotId}.audio`,
    mimeType: check.mimeType,
    sizeBytes: data.byteLength,
    updatedAt: new Date().toISOString(),
    data,
  }
  const meta = await saveCustomSoundRecord(record, dbName)
  return { meta, record }
}

export async function deleteCustomSound(
  slotId: CustomSoundSlotId,
  dbName = CUSTOM_SOUND_DB_NAME
): Promise<void> {
  const db = await openCustomSoundDb(dbName)
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(slotId)
      tx.oncomplete = () => resolve()
      tx.onerror = () =>
        reject(tx.error ?? new Error('Không thể xóa tệp âm thanh đã lưu.'))
    })
  } finally {
    db.close()
  }
}

export async function loadAllCustomSoundRecords(
  dbName = CUSTOM_SOUND_DB_NAME
): Promise<CustomSoundRecord[]> {
  const db = await openCustomSoundDb(dbName)
  try {
    return await new Promise<CustomSoundRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).getAll()
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : []
        resolve(rows as CustomSoundRecord[])
      }
      req.onerror = () =>
        reject(req.error ?? new Error('Không thể đọc kho âm thanh cục bộ.'))
    })
  } finally {
    db.close()
  }
}

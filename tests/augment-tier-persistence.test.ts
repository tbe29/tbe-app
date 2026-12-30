import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  __resetAugmentMatchCacheForTests,
  AUGMENT_MATCH_STORAGE_KEY,
  readPersistedAugmentMatch,
  savePersistedAugmentMatch,
} from '../src/features/quest/questAugmentService'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

describe('TFT Augment Match Tier Persistence (Regression Guard)', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    __resetAugmentMatchCacheForTests()
    const storage = createMemoryStorage()
    Object.defineProperty(globalThis, 'window', {
      value: { localStorage: storage },
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    __resetAugmentMatchCacheForTests()
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    })
  })

  it('khóa cố định bậc Lõi 2-1 / 3-2 / 4-2 ngay lần đọc đầu tiên, chuyển màn hình và tải lại không bao giờ tự đổi bậc', () => {
    expect(window.localStorage.getItem(AUGMENT_MATCH_STORAGE_KEY)).toBeNull()

    // Lần mở Trang chủ đầu tiên (chưa chọn Lõi nào)
    const firstVisit = readPersistedAugmentMatch()
    expect(window.localStorage.getItem(AUGMENT_MATCH_STORAGE_KEY)).not.toBeNull()

    // Giả lập người dùng bấm sang Công việc / Tiết kiệm / Học tập rồi quay lại Trang chủ 20 lần
    for (let i = 0; i < 20; i += 1) {
      const revisit = readPersistedAugmentMatch()
      expect(revisit.matchId).toBe(firstVisit.matchId)
      expect(revisit.slots.map((s) => s.tier)).toEqual(
        firstVisit.slots.map((s) => s.tier)
      )
    }

    // Giả lập tải lại toàn bộ trang (xóa cache RAM, chỉ còn localStorage)
    __resetAugmentMatchCacheForTests()
    const afterReload = readPersistedAugmentMatch()
    expect(afterReload.matchId).toBe(firstVisit.matchId)
    expect(afterReload.slots.map((s) => s.tier)).toEqual(
      firstVisit.slots.map((s) => s.tier)
    )
  })

  it('giữ ổn định bậc Lõi trong RAM kể cả khi localStorage bị chặn hoặc lỗi quota', () => {
    Object.defineProperty(globalThis, 'window', {
      value: {
        localStorage: {
          getItem() {
            throw new Error('SecurityError')
          },
          setItem() {
            throw new Error('QuotaExceededError')
          },
        },
      },
      configurable: true,
      writable: true,
    })

    const first = readPersistedAugmentMatch()
    const second = readPersistedAugmentMatch()
    const third = readPersistedAugmentMatch()

    expect(second.matchId).toBe(first.matchId)
    expect(third.matchId).toBe(first.matchId)
    expect(second.slots.map((s) => s.tier)).toEqual(first.slots.map((s) => s.tier))
    expect(third.slots.map((s) => s.tier)).toEqual(first.slots.map((s) => s.tier))
  })

  it('tự động sửa và khóa lại nếu một ô trong localStorage bị thiếu tier hợp lệ', () => {
    window.localStorage.setItem(
      AUGMENT_MATCH_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        matchId: 'match_repaired_1',
        matchNumber: 2,
        createdAt: '2026-12-30T10:00:00.000Z',
        slots: [
          { stage: 1, stageCode: '2-1', tier: 'gold', questId: null },
          { stage: 2, stageCode: '3-2', tier: 'corrupted', questId: null },
          { stage: 3, stageCode: '4-2', tier: 'prismatic', questId: null },
        ],
      })
    )

    const repaired = readPersistedAugmentMatch()
    expect(repaired.slots[0].tier).toBe('gold')
    expect(['silver', 'gold', 'prismatic']).toContain(repaired.slots[1].tier)
    expect(repaired.slots[2].tier).toBe('prismatic')

    // Tải lại sau khi sửa -> không đổi bậc ô số 2 nữa
    __resetAugmentMatchCacheForTests()
    const again = readPersistedAugmentMatch()
    expect(again.slots[1].tier).toBe(repaired.slots[1].tier)

    // Đảm bảo savePersistedAugmentMatch cập nhật đàng hoàng khi bắt đầu Trận mới
    savePersistedAugmentMatch({
      ...again,
      matchNumber: 3,
    })
    expect(readPersistedAugmentMatch().matchNumber).toBe(3)
  })
})

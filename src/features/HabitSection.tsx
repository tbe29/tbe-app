import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useVault } from '../app/vaultContextInstance'
import { StreakFlame } from '../components/LucianMotionPrimitives'
import { useLocalClock } from '../hooks/useLocalClock'
import type { HabitItem } from '../types/models'
import { getLocalDateKey as localDateString } from '../utils/dateKey'
import { focusAndScrollField } from '../utils/focusField'
import {
  computeHabitStats,
  createHabit,
  deleteHabit,
  listHabitsWithEnvelopeMeta,
  toggleHabitDate,
  updateHabit,
} from './habitService'
import type { HabitFilterMode } from './moduleFilters'
import { MutationConflictError } from './mutationGuard'

const WEEKDAYS = [
  { id: 1, short: 'T2', name: 'Thứ Hai' }, { id: 2, short: 'T3', name: 'Thứ Ba' },
  { id: 3, short: 'T4', name: 'Thứ Tư' }, { id: 4, short: 'T5', name: 'Thứ Năm' },
  { id: 5, short: 'T6', name: 'Thứ Sáu' }, { id: 6, short: 'T7', name: 'Thứ Bảy' },
  { id: 0, short: 'CN', name: 'Chủ Nhật' },
]

function recentDays(anchorDate: Date): string[] {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(
      anchorDate.getFullYear(),
      anchorDate.getMonth(),
      anchorDate.getDate() - (6 - index)
    )
    return localDateString(date)
  })
}

function shortDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number)
  return new Intl.DateTimeFormat('vi-VN', { weekday: 'short' }).format(new Date(year, month - 1, day))
}

export function HabitSection() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const [habits, setHabits] = useState<HabitItem[]>([])
  const [envelopeVersions, setEnvelopeVersions] = useState<Record<string, string>>({})
  const [loadedGeneration, setLoadedGeneration] = useState<number | undefined>(undefined)
  const [title, setTitle] = useState('')
  const [activeDays, setActiveDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingGeneration, setEditingGeneration] = useState<number | undefined>(undefined)
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [habitFilter, setHabitFilter] = useState<HabitFilterMode>('all')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const { now, todayKey: today, todayWeekday, syncNow } = useLocalClock()
  const days = recentDays(now)

  const reload = useCallback(async () => {
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    try {
      const result = await listHabitsWithEnvelopeMeta({ vaultKey, repository })
      setHabits(result.habits)
      setEnvelopeVersions(result.envelopeUpdatedAtById)
      setLoadedGeneration(capturedGeneration)
    }
    catch { setError('Không thể tải danh sách thói quen.') }
    finally { setLoading(false) }
  }, [repository, vaultKey, vaultMeta?.activeGeneration])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    void listHabitsWithEnvelopeMeta({ vaultKey, repository })
      .then((result) => {
        if (!cancelled) {
          setHabits(result.habits)
          setEnvelopeVersions(result.envelopeUpdatedAtById)
          setLoadedGeneration(capturedGeneration)
        }
      })
      .catch(() => { if (!cancelled) setError('Không thể tải danh sách thói quen.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [repository, vaultKey, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const reset = () => {
    setTitle('')
    setActiveDays([0, 1, 2, 3, 4, 5, 6])
    setEditingId(null)
    setEditingGeneration(undefined)
  }
  const toggleDay = (day: number) => setActiveDays((current) => current.includes(day) ? current.filter((item) => item !== day) : [...current, day])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!vaultKey) return
    const sessionGeneration = editingId
      ? (editingGeneration ?? loadedGeneration ?? vaultMeta?.activeGeneration)
      : (loadedGeneration ?? vaultMeta?.activeGeneration)
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setSaving(true); setError(null); setNotice(null)
    let savedOk = false
    try {
      if (editingId) {
        // Metadata-only update: reads latest completedDates directly from repository without stale UI snapshot.
        await updateHabit({
          vaultKey,
          repository,
          habitId: editingId,
          input: { title, activeDays },
          expectedGeneration: sessionGeneration,
        })
        setNotice('Đã lưu thay đổi thói quen.')
      } else {
        await createHabit({
          vaultKey,
          repository,
          input: { title, activeDays },
          expectedGeneration: sessionGeneration,
        })
        setNotice('Đã thêm thói quen mới.')
      }
      savedOk = true
      reset(); setIsFormOpen(false)
    } catch (err) {
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError(
            'Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
          )
        } else {
          setError('Thói quen đã thay đổi ở nơi khác. Danh sách vừa được tải lại.')
          await reload()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể lưu thói quen.')
      }
    }
    if (savedOk) {
      try { await refreshVaultState() }
      catch { setNotice('Đã lưu thói quen vào Vault, nhưng chưa đồng bộ lại trạng thái tổng.') }
      await reload()
    }
    setSaving(false)
  }

  const markToday = async (habit: HabitItem) => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    const liveDateKey = localDateString(new Date())
    if (liveDateKey !== today) {
      syncNow()
      setError(null)
      setNotice('Đã sang ngày mới, danh sách hôm nay vừa được cập nhật.')
      await reload()
      return
    }
    setSaving(true); setError(null); setNotice(null)
    const targetCompleted = !habit.completedDates.includes(today)
    let savedOk = false
    try {
      await toggleHabitDate({
        vaultKey,
        repository,
        habitId: habit.id,
        dateKey: today,
        targetCompleted,
        expectedUpdatedAt: habit.updatedAt,
        expectedEnvelopeUpdatedAt: envelopeVersions[habit.id],
        expectedGeneration: sessionGeneration,
      })
      savedOk = true
    } catch (err) {
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError(
            'Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
          )
        } else {
          setError('Thói quen đã thay đổi ở nơi khác. Danh sách vừa được tải lại.')
          await reload()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể lưu trạng thái hôm nay.')
      }
    }
    if (savedOk) {
      try { await refreshVaultState() }
      catch { setNotice('Đã lưu trạng thái thói quen vào Vault, nhưng chưa đồng bộ lại trạng thái tổng.') }
      await reload()
    }
    setSaving(false)
  }

  const openCreateForm = () => {
    reset(); setDeleteId(null); setError(null); setNotice(null); setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('habit-title'))
  }

  const closeForm = () => {
    reset(); setError(null); setIsFormOpen(false)
  }

  const edit = (habit: HabitItem) => {
    setEditingId(habit.id)
    setEditingGeneration(loadedGeneration ?? vaultMeta?.activeGeneration)
    setTitle(habit.title); setActiveDays([...habit.activeDays]); setDeleteId(null); setError(null); setNotice(null); setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('habit-title'))
  }

  const remove = async (id: string) => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setSaving(true); setError(null); setNotice(null)
    let deletedOk = false
    try {
      await deleteHabit({
        vaultKey,
        repository,
        id,
        expectedEnvelopeUpdatedAt: envelopeVersions[id],
        expectedGeneration: sessionGeneration,
      })
      deletedOk = true
      setDeleteId(null); setNotice('Đã xóa thói quen.')
      if (editingId === id) reset()
    } catch (err) {
      setDeleteId(null)
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError(
            'Phiên Vault đã thay đổi ở nơi khác. Thao tác xóa đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
          )
        } else {
          setError('Thói quen vừa được thay đổi ở nơi khác nên chưa xóa. Danh sách vừa được tải lại.')
          await reload()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể xóa thói quen.')
      }
    }
    if (deletedOk) {
      try { await refreshVaultState() }
      catch { setNotice('Đã xóa thói quen khỏi Vault, nhưng chưa đồng bộ lại trạng thái tổng.') }
      await reload()
    }
    setSaving(false)
  }

  const scheduledToday = useCallback(
    (habit: HabitItem) => habit.activeDays.includes(todayWeekday),
    [todayWeekday]
  )
  const todayCount = habits.filter((habit) => scheduledToday(habit)).length
  const doneToday = habits.filter((habit) => scheduledToday(habit) && habit.completedDates.includes(today)).length
  const visibleHabits = useMemo(
    () => (habitFilter === 'today' ? habits.filter((habit) => scheduledToday(habit)) : habits),
    [habitFilter, habits, scheduledToday]
  )

  return (
    <section className="surface-card" aria-labelledby="habits-heading">
      <div className="card-header">
        <h2 id="habits-heading" className="card-title">Thói quen</h2>
        <div className="card-header-meta">
          <span className="phase-tag">Hôm nay {doneToday}/{todayCount}</span>
          {!isFormOpen ? (
            <button type="button" className="selftest-action-btn" onClick={openCreateForm} disabled={loading || saving}>+ Thêm thói quen</button>
          ) : (
            <button type="button" className="theme-toggle-btn" onClick={closeForm} disabled={saving}>← Danh sách</button>
          )}
        </div>
      </div>

      {isFormOpen ? (
        <>
          <form className="habit-form" onSubmit={(event) => void submit(event)}>
            {editingId && <div className="edit-mode-banner" role="status"><span>Đang sửa thói quen…</span></div>}
            <label className="form-field"><span className="form-label">Tên thói quen</span><input id="habit-title" className="form-input" required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Ví dụ: Đọc sách 20 phút" disabled={saving} /></label>
            <fieldset className="habit-day-fieldset"><legend className="form-label">Ngày thực hiện</legend><div className="habit-day-picker">{WEEKDAYS.map((day) => <label key={day.id} className="habit-day-option"><input type="checkbox" checked={activeDays.includes(day.id)} onChange={() => toggleDay(day.id)} disabled={saving} /><span>{day.short}</span><span className="sr-only">{day.name}</span></label>)}</div></fieldset>
            <div className="selftest-button-row"><button className="selftest-action-btn" type="submit" disabled={saving}>{saving ? 'Đang lưu…' : editingId ? 'Lưu thói quen' : 'Thêm thói quen'}</button><button className="theme-toggle-btn" type="button" onClick={closeForm} disabled={saving}>Hủy</button></div>
          </form>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}
        </>
      ) : (
        <>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}{notice && <div className="vault-info-banner" role="status">{notice}</div>}
          {!loading && habits.length > 0 && (
            <div className="module-toolbar">
              <div className="filter-chip-row" role="group" aria-label="Lọc danh sách thói quen">
                <button
                  type="button"
                  className="filter-chip"
                  aria-pressed={habitFilter === 'all'}
                  onClick={() => setHabitFilter('all')}
                >
                  <span>Tất cả</span>
                  <span className="filter-chip-count">{habits.length}</span>
                </button>
                <button
                  type="button"
                  className="filter-chip"
                  aria-pressed={habitFilter === 'today'}
                  onClick={() => setHabitFilter('today')}
                >
                  <span>Lịch hôm nay</span>
                  <span className="filter-chip-count">{todayCount}</span>
                </button>
              </div>
            </div>
          )}
          {loading ? <p className="brand-subtitle" aria-live="polite">Đang tải thói quen…</p> : habits.length === 0 ? <div className="journal-empty-state"><span className="module-item-name">Chưa có thói quen</span><span className="module-item-desc">Bấm “+ Thêm thói quen” ở góc trên để bắt đầu.</span></div> : visibleHabits.length === 0 ? <div className="journal-empty-state"><span className="module-item-name">Hôm nay là ngày nghỉ</span><span className="module-item-desc">Không có thói quen nào được đặt lịch cho hôm nay.</span><button type="button" className="theme-toggle-btn" onClick={() => setHabitFilter('all')}>Xem tất cả thói quen</button></div> : (
            <ul className="habit-list">{visibleHabits.map((habit) => {
              const isScheduled = scheduledToday(habit)
              const isDone = habit.completedDates.includes(today)
              const stats = computeHabitStats(habit, today)
              return <li key={habit.id} className="habit-item">
                <div className="habit-item-heading"><div><h3 className="module-item-name">{habit.title}</h3><span className="module-item-desc">{WEEKDAYS.filter((day) => habit.activeDays.includes(day.id)).map((day) => day.short).join(' · ')}</span></div><span className={isDone ? 'status-pill' : 'phase-tag'}>{isDone ? 'Đã xong hôm nay' : isScheduled ? 'Hôm nay' : 'Ngày nghỉ'}</span></div>
                <div className="habit-streak-row" aria-label={`Chuỗi hiện tại ${stats.currentStreak} ngày, kỷ lục ${stats.longestStreak} ngày, tổng ${stats.totalCompleted} lần hoàn thành`}>
                  <span className={stats.currentStreak > 0 ? 'habit-streak-badge habit-streak-active' : 'habit-streak-badge'}>
                    <StreakFlame active={stats.currentStreak > 0} size={15} /> Chuỗi {stats.currentStreak} ngày
                  </span>
                  {stats.longestStreak > 0 && (
                    <span className="habit-streak-meta">Kỷ lục {stats.longestStreak}</span>
                  )}
                  <span className="habit-streak-meta">Tổng {stats.totalCompleted} ngày</span>
                </div>
                <div className="habit-week-history" aria-label={`Lịch sử 7 ngày của ${habit.title}`}>{days.map((date) => {
                  const done = habit.completedDates.includes(date)
                  const weekday = new Date(`${date}T12:00:00`).getDay()
                  const scheduled = habit.activeDays.includes(weekday)
                  return <div key={date} className="habit-history-day" aria-label={`${shortDate(date)} ${done ? 'đã hoàn thành' : scheduled ? 'chưa hoàn thành' : 'ngày nghỉ'}`}><span>{shortDate(date)}</span><span className={done ? 'habit-history-mark habit-history-done' : scheduled ? 'habit-history-mark habit-history-pending' : 'habit-history-mark'}>{done ? '✓' : scheduled ? '·' : '—'}</span></div>
                })}</div>
                {isScheduled && <label className="habit-today-check"><input className="task-checkbox" type="checkbox" checked={isDone} onChange={() => void markToday(habit)} disabled={saving} /><span>{isDone ? 'Đã hoàn thành hôm nay' : 'Đánh dấu đã hoàn thành hôm nay'}</span></label>}
                <div className="selftest-button-row"><button type="button" className="theme-toggle-btn" onClick={() => edit(habit)} disabled={saving}>Sửa</button><button type="button" className="journal-danger-outline-btn" onClick={() => setDeleteId(deleteId === habit.id ? null : habit.id)} disabled={saving}>Xóa</button></div>
                {deleteId === habit.id && <div className="journal-delete-confirm" role="alertdialog" aria-label="Xác nhận xóa thói quen"><span className="module-item-desc">Xóa thói quen cùng lịch sử hoàn thành?</span><div className="selftest-button-row"><button type="button" className="journal-danger-btn" onClick={() => void remove(habit.id)} disabled={saving}>Xóa thói quen</button><button type="button" className="theme-toggle-btn" onClick={() => setDeleteId(null)} disabled={saving}>Giữ lại</button></div></div>}
              </li>
            })}</ul>
          )}
        </>
      )}
    </section>
  )
}

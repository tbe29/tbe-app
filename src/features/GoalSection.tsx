import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useVault } from '../app/vaultContextInstance'
import type { GoalItem, GoalMilestone } from '../types/models'
import { getLocalDateKey } from '../utils/dateKey'
import { focusAndScrollField } from '../utils/focusField'
import {
  createGoal,
  deleteGoal,
  generateMilestoneId,
  listGoalsWithEnvelopeMeta,
  updateGoal,
} from './goalService'
import {
  filterGoals,
  getGoalDeadlineStatus,
  isGoalCompleted,
  type GoalFilterMode,
} from './moduleFilters'
import { MutationConflictError } from './mutationGuard'

function formatDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number)
  return new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(year, month - 1, day))
}

export function GoalSection() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const [goals, setGoals] = useState<GoalItem[]>([])
  const [envelopeVersions, setEnvelopeVersions] = useState<Record<string, string>>({})
  const [loadedGeneration, setLoadedGeneration] = useState<number | undefined>(undefined)
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [targetDate, setTargetDate] = useState('')
  const [milestones, setMilestones] = useState<GoalMilestone[]>([])
  const [milestoneDraft, setMilestoneDraft] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingEnvelopeUpdatedAt, setEditingEnvelopeUpdatedAt] = useState<string | undefined>(undefined)
  const [editingGeneration, setEditingGeneration] = useState<number | undefined>(undefined)
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [goalFilter, setGoalFilter] = useState<GoalFilterMode>('all')

  const todayKey = getLocalDateKey(new Date())
  const filteredGoals = useMemo(
    () => filterGoals(goals, { filter: goalFilter }),
    [goals, goalFilter]
  )
  const completedGoalsCount = useMemo(
    () => goals.filter((goal) => isGoalCompleted(goal)).length,
    [goals]
  )

  const reload = useCallback(async () => {
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    try {
      const result = await listGoalsWithEnvelopeMeta({ vaultKey, repository })
      setGoals(result.goals)
      setEnvelopeVersions(result.envelopeUpdatedAtById)
      setLoadedGeneration(capturedGeneration)
    }
    catch { setError('Không thể tải danh sách mục tiêu.') }
    finally { setLoading(false) }
  }, [repository, vaultKey, vaultMeta?.activeGeneration])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    void listGoalsWithEnvelopeMeta({ vaultKey, repository })
      .then((result) => {
        if (!cancelled) {
          setGoals(result.goals)
          setEnvelopeVersions(result.envelopeUpdatedAtById)
          setLoadedGeneration(capturedGeneration)
        }
      })
      .catch(() => { if (!cancelled) setError('Không thể tải danh sách mục tiêu.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [repository, vaultKey, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const reset = () => {
    setTitle(''); setNotes(''); setTargetDate(''); setMilestones([]); setMilestoneDraft(''); setEditingId(null)
    setEditingEnvelopeUpdatedAt(undefined); setEditingGeneration(undefined)
  }

  const addMilestone = () => {
    const value = milestoneDraft.trim()
    if (!value) return
    if (milestones.length >= 100) { setError('Mỗi mục tiêu có thể có tối đa 100 mốc.'); return }
    setMilestones((current) => [...current, { id: generateMilestoneId(), title: value, completed: false }])
    setMilestoneDraft(''); setError(null)
  }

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
      const input = { title, notes, targetDate, milestones }
      if (editingId) {
        await updateGoal({
          vaultKey,
          repository,
          id: editingId,
          input,
          expectedEnvelopeUpdatedAt: editingEnvelopeUpdatedAt,
          expectedGeneration: sessionGeneration,
        })
        setNotice('Đã lưu thay đổi mục tiêu.')
      } else {
        await createGoal({
          vaultKey,
          repository,
          input,
          expectedGeneration: sessionGeneration,
        })
        setNotice('Đã thêm mục tiêu mới.')
      }
      savedOk = true
      reset(); setIsFormOpen(false)
    } catch (err) {
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError('Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.')
        } else {
          setError('Mục tiêu đã thay đổi ở nơi khác. Danh sách vừa được tải lại.')
          await reload()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể lưu mục tiêu.')
      }
    }
    if (savedOk) {
      try { await refreshVaultState() }
      catch { setNotice('Đã lưu mục tiêu vào Vault, nhưng chưa đồng bộ lại trạng thái tổng.') }
      await reload()
    }
    setSaving(false)
  }

  const toggleMilestone = (goal: GoalItem, milestoneId: string) => {
    const next = goal.milestones.map((item) => item.id === milestoneId ? { ...item, completed: !item.completed } : item)
    void saveGoal(goal, next)
  }

  const saveGoal = async (goal: GoalItem, nextMilestones: GoalMilestone[]) => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setSaving(true); setError(null); setNotice(null)
    let savedOk = false
    try {
      await updateGoal({
        vaultKey,
        repository,
        id: goal.id,
        input: { title: goal.title, notes: goal.notes, targetDate: goal.targetDate, milestones: nextMilestones },
        expectedUpdatedAt: goal.updatedAt,
        expectedEnvelopeUpdatedAt: envelopeVersions[goal.id],
        expectedGeneration: sessionGeneration,
      })
      savedOk = true
    } catch (err) {
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError('Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.')
        } else {
          setError('Mục tiêu đã thay đổi ở nơi khác. Danh sách vừa được tải lại.')
          await reload()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể cập nhật mục tiêu.')
      }
    }
    if (savedOk) {
      try { await refreshVaultState() }
      catch { setNotice('Đã cập nhật mục tiêu vào Vault, nhưng chưa đồng bộ lại trạng thái tổng.') }
      await reload()
    }
    setSaving(false)
  }

  const openCreateForm = () => {
    reset(); setDeleteId(null); setError(null); setNotice(null); setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('goal-title'))
  }

  const closeForm = () => {
    reset(); setError(null); setIsFormOpen(false)
  }

  const edit = (goal: GoalItem) => {
    setEditingId(goal.id); setEditingEnvelopeUpdatedAt(envelopeVersions[goal.id])
    setEditingGeneration(loadedGeneration ?? vaultMeta?.activeGeneration)
    setTitle(goal.title); setNotes(goal.notes ?? ''); setTargetDate(goal.targetDate ?? ''); setMilestones(goal.milestones.map((item) => ({ ...item })))
    setDeleteId(null); setError(null); setNotice(null); setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('goal-title'))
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
      await deleteGoal({
        vaultKey,
        repository,
        id,
        expectedEnvelopeUpdatedAt: envelopeVersions[id],
        expectedGeneration: sessionGeneration,
      })
      deletedOk = true
      setDeleteId(null); setNotice('Đã xóa mục tiêu.')
      if (editingId === id) reset()
    } catch (err) {
      setDeleteId(null)
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError('Phiên Vault đã thay đổi ở nơi khác. Thao tác xóa đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.')
        } else {
          setError('Mục tiêu vừa được thay đổi ở nơi khác nên chưa xóa. Danh sách vừa được tải lại.')
          await reload()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể xóa mục tiêu.')
      }
    }
    if (deletedOk) {
      try { await refreshVaultState() }
      catch { setNotice('Đã xóa mục tiêu khỏi Vault, nhưng chưa đồng bộ lại trạng thái tổng.') }
      await reload()
    }
    setSaving(false)
  }

  return (
    <section className="surface-card" aria-labelledby="goals-heading">
      <div className="card-header">
        <h2 id="goals-heading" className="card-title">Mục tiêu</h2>
        <div className="card-header-meta">
          <span className="phase-tag">{goals.length} mục tiêu</span>
          {!isFormOpen ? (
            <button type="button" className="selftest-action-btn" onClick={openCreateForm} disabled={loading || saving}>+ Thêm mục tiêu</button>
          ) : (
            <button type="button" className="theme-toggle-btn" onClick={closeForm} disabled={saving}>← Danh sách</button>
          )}
        </div>
      </div>

      {isFormOpen ? (
        <>
          <form className="goal-form" onSubmit={(event) => void submit(event)}>
            {editingId && <div className="edit-mode-banner" role="status"><span>Đang sửa mục tiêu…</span></div>}
            <label className="form-field"><span className="form-label">Tên mục tiêu</span><input id="goal-title" className="form-input" required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Ví dụ: Hoàn thành khóa học" disabled={saving} /></label>
            <label className="form-field"><span className="form-label">Ghi chú (không bắt buộc)</span><textarea className="form-input task-notes" maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} disabled={saving} /></label>
            <label className="form-field"><span className="form-label">Ngày đích (không bắt buộc)</span><input className="form-input" type="date" value={targetDate} onChange={(event) => setTargetDate(event.target.value)} disabled={saving} /></label>
            <div className="form-field"><span className="form-label">Mốc tiến độ (không bắt buộc)</span>
              <div className="goal-milestone-entry"><input className="form-input" maxLength={120} value={milestoneDraft} onChange={(event) => setMilestoneDraft(event.target.value)} placeholder="Thêm một bước nhỏ" disabled={saving} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addMilestone() } }} /><button className="theme-toggle-btn" type="button" onClick={addMilestone} disabled={saving || !milestoneDraft.trim()}>Thêm mốc</button></div>
              {milestones.length > 0 && <ul className="goal-draft-milestones">{milestones.map((milestone) => <li key={milestone.id} className="goal-draft-row"><label><input type="checkbox" checked={milestone.completed} onChange={() => setMilestones((current) => current.map((item) => item.id === milestone.id ? { ...item, completed: !item.completed } : item))} disabled={saving} /> <span>{milestone.title}</span></label><button type="button" className="journal-danger-outline-btn" onClick={() => setMilestones((current) => current.filter((item) => item.id !== milestone.id))} disabled={saving}>Bỏ</button></li>)}</ul>}
            </div>
            <div className="selftest-button-row"><button className="selftest-action-btn" type="submit" disabled={saving}>{saving ? 'Đang lưu…' : editingId ? 'Lưu mục tiêu' : 'Thêm mục tiêu'}</button><button className="theme-toggle-btn" type="button" onClick={closeForm} disabled={saving}>Hủy</button></div>
          </form>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}
        </>
      ) : (
        <>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}{notice && <div className="vault-info-banner" role="status">{notice}</div>}
          {!loading && goals.length > 0 && (
            <div className="module-toolbar">
              <div className="filter-chip-row" role="group" aria-label="Lọc mục tiêu">
                <button
                  type="button"
                  className="filter-chip"
                  aria-pressed={goalFilter === 'all'}
                  onClick={() => setGoalFilter('all')}
                >
                  <span>Tất cả</span>
                  <span className="filter-chip-count">{goals.length}</span>
                </button>
                <button
                  type="button"
                  className="filter-chip"
                  aria-pressed={goalFilter === 'in_progress'}
                  onClick={() => setGoalFilter('in_progress')}
                >
                  <span>Đang thực hiện</span>
                  <span className="filter-chip-count">{goals.length - completedGoalsCount}</span>
                </button>
                <button
                  type="button"
                  className="filter-chip"
                  aria-pressed={goalFilter === 'completed'}
                  onClick={() => setGoalFilter('completed')}
                >
                  <span>Đã đạt 100%</span>
                  <span className="filter-chip-count">{completedGoalsCount}</span>
                </button>
              </div>
            </div>
          )}
          {loading ? <p className="brand-subtitle" aria-live="polite">Đang tải mục tiêu…</p> : goals.length === 0 ? <div className="journal-empty-state"><span className="module-item-name">Chưa có mục tiêu</span><span className="module-item-desc">Bấm “+ Thêm mục tiêu” ở góc trên để bắt đầu.</span></div> : filteredGoals.length === 0 ? <div className="journal-empty-state"><span className="module-item-name">Không có mục tiêu trong nhóm này</span><button type="button" className="theme-toggle-btn" onClick={() => setGoalFilter('all')}>Xem tất cả mục tiêu</button></div> : (
            <ul className="goal-list">{filteredGoals.map((goal) => {
              const done = goal.milestones.filter((item) => item.completed).length
              const percent = goal.milestones.length ? Math.round(done / goal.milestones.length * 100) : 0
              const completed = isGoalCompleted(goal)
              const deadline = getGoalDeadlineStatus(goal.targetDate, completed, todayKey)
              return <li key={goal.id} className="goal-item">
                <div className="card-header"><h3 className="module-item-name">{goal.title}</h3><span className={completed ? 'status-pill' : 'phase-tag'}>{goal.milestones.length ? `${done}/${goal.milestones.length} mốc · ${percent}%` : 'Chưa có mốc'}</span></div>
                {goal.notes && <p className="task-notes-preview">{goal.notes}</p>}
                <div className="goal-progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={`Tiến độ ${goal.title}`}><span style={{ width: `${percent}%` }} /></div>
                {goal.targetDate && (
                  <div className="goal-deadline-row">
                    <span className="task-due">Ngày đích · {formatDate(goal.targetDate)}</span>
                    {deadline && (
                      <span
                        className={
                          deadline.kind === 'overdue'
                            ? 'task-due task-due-overdue'
                            : deadline.kind === 'today' || deadline.kind === 'soon'
                              ? 'goal-deadline-soon'
                              : 'task-due'
                        }
                      >
                        {deadline.label}
                      </span>
                    )}
                  </div>
                )}
                {goal.milestones.length > 0 && <ul className="goal-milestone-list">{goal.milestones.map((milestone) => <li key={milestone.id}><label className="task-check-row"><input className="task-checkbox" type="checkbox" checked={milestone.completed} onChange={() => toggleMilestone(goal, milestone.id)} disabled={saving} /><span className={milestone.completed ? 'task-title task-title-completed' : 'task-title'}>{milestone.title}</span></label></li>)}</ul>}
                <div className="selftest-button-row"><button type="button" className="theme-toggle-btn" onClick={() => edit(goal)} disabled={saving}>Sửa</button><button type="button" className="journal-danger-outline-btn" onClick={() => setDeleteId(deleteId === goal.id ? null : goal.id)} disabled={saving}>Xóa</button></div>
                {deleteId === goal.id && <div className="journal-delete-confirm" role="alertdialog" aria-label="Xác nhận xóa mục tiêu"><span className="module-item-desc">Xóa mục tiêu này và các mốc tiến độ?</span><div className="selftest-button-row"><button type="button" className="journal-danger-btn" onClick={() => void remove(goal.id)} disabled={saving}>Xóa mục tiêu</button><button type="button" className="theme-toggle-btn" onClick={() => setDeleteId(null)} disabled={saving}>Giữ lại</button></div></div>}
              </li>
            })}</ul>
          )}
        </>
      )}
    </section>
  )
}

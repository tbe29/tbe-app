import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useVault } from '../app/vaultContextInstance'
import type { TaskItem } from '../types/models'
import { getLocalDateKey as localDateString } from '../utils/dateKey'
import { focusAndScrollField } from '../utils/focusField'
import {
  countTaskBuckets,
  filterTasks,
  type TaskFilterMode,
} from './moduleFilters'
import {
  createTask,
  deleteTask,
  listTasksWithEnvelopeMeta,
  updateTask,
} from './taskService'
import { MutationConflictError } from './mutationGuard'

function formatDueDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number)
  return new Intl.DateTimeFormat('vi-VN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(year, month - 1, day))
}

export function TaskSection() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const [tasks, setTasks] = useState<TaskItem[]>([])
  const [envelopeVersions, setEnvelopeVersions] = useState<Record<string, string>>({})
  const [loadedGeneration, setLoadedGeneration] = useState<number | undefined>(undefined)
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [editingTask, setEditingTask] = useState<TaskItem | null>(null)
  const [editingEnvelopeUpdatedAt, setEditingEnvelopeUpdatedAt] = useState<string | undefined>(undefined)
  const [editingGeneration, setEditingGeneration] = useState<number | undefined>(undefined)
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [deleteTaskId, setDeleteTaskId] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<TaskFilterMode>('all')
  const [searchQuery, setSearchQuery] = useState('')

  const reloadTasks = useCallback(async () => {
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    try {
      const result = await listTasksWithEnvelopeMeta({ vaultKey, repository })
      setTasks(result.tasks)
      setEnvelopeVersions(result.envelopeUpdatedAtById)
      setLoadedGeneration(capturedGeneration)
    } catch {
      setError('Không thể tải danh sách công việc.')
    } finally {
      setIsLoading(false)
    }
  }, [repository, vaultKey, vaultMeta?.activeGeneration])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    void listTasksWithEnvelopeMeta({ vaultKey, repository })
      .then((result) => {
        if (!cancelled) {
          setTasks(result.tasks)
          setEnvelopeVersions(result.envelopeUpdatedAtById)
          setLoadedGeneration(capturedGeneration)
        }
      })
      .catch(() => {
        if (!cancelled) setError('Không thể tải danh sách công việc.')
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [repository, vaultKey, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const resetForm = () => {
    setTitle('')
    setNotes('')
    setDueDate('')
    setEditingTask(null)
    setEditingEnvelopeUpdatedAt(undefined)
    setEditingGeneration(undefined)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!vaultKey) return
    const sessionGeneration = editingTask
      ? (editingGeneration ?? loadedGeneration ?? vaultMeta?.activeGeneration)
      : (loadedGeneration ?? vaultMeta?.activeGeneration)
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setIsSaving(true)
    setError(null)
    setNotice(null)
    let savedOk = false
    try {
      if (editingTask) {
        await updateTask({
          vaultKey,
          repository,
          id: editingTask.id,
          input: { title, notes, dueDate },
          completed: editingTask.completed,
          expectedUpdatedAt: editingTask.updatedAt,
          expectedEnvelopeUpdatedAt: editingEnvelopeUpdatedAt,
          expectedGeneration: sessionGeneration,
        })
        setNotice('Đã lưu thay đổi công việc.')
      } else {
        await createTask({
          vaultKey,
          repository,
          input: { title, notes, dueDate },
          expectedGeneration: sessionGeneration,
        })
        setNotice('Đã thêm công việc mới.')
      }
      savedOk = true
      resetForm()
      setIsFormOpen(false)
    } catch (err) {
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError(
            'Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
          )
        } else {
          setError('Công việc đã được cập nhật hoặc xóa ở nơi khác. Danh sách vừa được tải lại.')
          await reloadTasks()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể lưu công việc.')
      }
    }
    if (savedOk) {
      try {
        await refreshVaultState()
      } catch {
        setNotice('Đã lưu công việc vào Vault, nhưng chưa đồng bộ lại trạng thái tổng.')
      }
      await reloadTasks()
    }
    setIsSaving(false)
  }

  const handleToggle = async (task: TaskItem) => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setIsSaving(true)
    setError(null)
    setNotice(null)
    let savedOk = false
    try {
      await updateTask({
        vaultKey,
        repository,
        id: task.id,
        completed: !task.completed,
        expectedUpdatedAt: task.updatedAt,
        expectedEnvelopeUpdatedAt: envelopeVersions[task.id],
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
          setError('Công việc đã thay đổi ở nơi khác. Danh sách vừa được tải lại.')
          await reloadTasks()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể cập nhật trạng thái.')
      }
    }
    if (savedOk) {
      try {
        await refreshVaultState()
      } catch {
        setNotice('Đã cập nhật công việc vào Vault, nhưng chưa đồng bộ lại trạng thái tổng.')
      }
      await reloadTasks()
    }
    setIsSaving(false)
  }

  const handleDelete = async (id: string) => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setIsSaving(true)
    setError(null)
    setNotice(null)
    let deletedOk = false
    try {
      await deleteTask({
        vaultKey,
        repository,
        id,
        expectedEnvelopeUpdatedAt: envelopeVersions[id],
        expectedGeneration: sessionGeneration,
      })
      deletedOk = true
      setDeleteTaskId(null)
      setNotice('Đã xóa công việc.')
      if (editingTask?.id === id) resetForm()
    } catch (err) {
      setDeleteTaskId(null)
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError(
            'Phiên Vault đã thay đổi ở nơi khác. Thao tác xóa đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
          )
        } else {
          setError('Công việc vừa được thay đổi ở nơi khác nên chưa xóa. Danh sách vừa được tải lại.')
          await reloadTasks()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể xóa công việc.')
      }
    }
    if (deletedOk) {
      try {
        await refreshVaultState()
      } catch {
        setNotice('Đã xóa công việc khỏi Vault, nhưng chưa đồng bộ lại trạng thái tổng.')
      }
      await reloadTasks()
    }
    setIsSaving(false)
  }

  const openCreateForm = () => {
    resetForm()
    setDeleteTaskId(null)
    setError(null)
    setNotice(null)
    setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('task-title'))
  }

  const closeForm = () => {
    resetForm()
    setError(null)
    setIsFormOpen(false)
  }

  const startEditing = (task: TaskItem) => {
    setEditingTask(task)
    setEditingEnvelopeUpdatedAt(envelopeVersions[task.id])
    setEditingGeneration(loadedGeneration ?? vaultMeta?.activeGeneration)
    setTitle(task.title)
    setNotes(task.notes ?? '')
    setDueDate(task.dueDate ?? '')
    setDeleteTaskId(null)
    setError(null)
    setNotice(null)
    setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('task-title'))
  }

  const today = localDateString()
  const openCount = tasks.filter((task) => !task.completed).length
  const filteredTasks = useMemo(
    () =>
      filterTasks(tasks, {
        filter: statusFilter,
        query: searchQuery,
        todayKey: today,
      }),
    [tasks, statusFilter, searchQuery, today]
  )

  return (
    <section className="surface-card" aria-labelledby="tasks-heading">
      <div className="card-header">
        <h2 id="tasks-heading" className="card-title">Công việc</h2>
        <div className="card-header-meta">
          <span className="phase-tag">{openCount} chưa xong</span>
          {!isFormOpen ? (
            <button
              type="button"
              className="selftest-action-btn"
              onClick={openCreateForm}
              disabled={isLoading || isSaving}
            >
              + Thêm việc
            </button>
          ) : (
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={closeForm}
              disabled={isSaving}
            >
              ← Danh sách
            </button>
          )}
        </div>
      </div>

      {isFormOpen ? (
        <>
          <form className="task-form" onSubmit={(event) => void handleSubmit(event)}>
            {editingTask && (
              <div className="edit-mode-banner" role="status">
                <span>Đang sửa: {editingTask.title}</span>
              </div>
            )}
            <label className="form-field">
              <span className="form-label">Tiêu đề</span>
              <input
                id="task-title"
                className="form-input"
                type="text"
                maxLength={120}
                required
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Ví dụ: Gọi điện cho…"
                disabled={isSaving}
              />
            </label>
            <label className="form-field">
              <span className="form-label">Ghi chú (không bắt buộc)</span>
              <textarea
                className="form-input task-notes"
                maxLength={2000}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                disabled={isSaving}
              />
            </label>
            <label className="form-field">
              <span className="form-label">Ngày đến hạn (không bắt buộc)</span>
              <input
                className="form-input"
                type="date"
                value={dueDate}
                onChange={(event) => setDueDate(event.target.value)}
                disabled={isSaving}
              />
            </label>
            <div className="selftest-button-row">
              <button className="selftest-action-btn" type="submit" disabled={isSaving}>
                {isSaving ? 'Đang lưu…' : editingTask ? 'Lưu thay đổi' : 'Thêm công việc'}
              </button>
              <button className="theme-toggle-btn" type="button" onClick={closeForm} disabled={isSaving}>
                Hủy
              </button>
            </div>
          </form>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}
        </>
      ) : (
        <>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}
          {notice && <div className="vault-info-banner" role="status">{notice}</div>}

          {!isLoading && tasks.length > 0 && (() => {
            const buckets = countTaskBuckets(tasks, today)
            const filterOptions: Array<{ id: TaskFilterMode; label: string; count: number }> = [
              { id: 'all', label: 'Tất cả', count: buckets.all },
              { id: 'active', label: 'Chưa xong', count: buckets.active },
              { id: 'overdue', label: 'Quá hạn', count: buckets.overdue },
              { id: 'completed', label: 'Đã xong', count: buckets.completed },
            ]
            return (
              <div className="module-toolbar">
                <div className="module-search-wrap">
                  <input
                    type="search"
                    className="form-input module-search-input"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Tìm công việc hoặc ghi chú…"
                    aria-label="Tìm công việc"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="module-search-clear"
                      onClick={() => setSearchQuery('')}
                      aria-label="Xóa từ khóa tìm kiếm"
                    >
                      ×
                    </button>
                  )}
                </div>
                <div className="filter-chip-row" role="group" aria-label="Lọc trạng thái công việc">
                  {filterOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="filter-chip"
                      aria-pressed={statusFilter === opt.id}
                      onClick={() => setStatusFilter(opt.id)}
                    >
                      <span>{opt.label}</span>
                      <span className="filter-chip-count">{opt.count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )
          })()}

          {isLoading ? (
            <p className="brand-subtitle" aria-live="polite">Đang tải công việc…</p>
          ) : tasks.length === 0 ? (
            <div className="journal-empty-state">
              <span className="module-item-name">Chưa có công việc</span>
              <span className="module-item-desc">Bấm “+ Thêm việc” ở góc trên để tạo việc đầu tiên.</span>
            </div>
          ) : filteredTasks.length === 0 ? (
            <div className="journal-empty-state">
              <span className="module-item-name">Không tìm thấy công việc phù hợp</span>
              <span className="module-item-desc">Thử đổi bộ lọc hoặc xóa từ khóa tìm kiếm.</span>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => {
                  setStatusFilter('all')
                  setSearchQuery('')
                }}
              >
                Hiện tất cả công việc
              </button>
            </div>
          ) : (
            <ul className="task-list">
              {filteredTasks.map((task) => {
                const isOverdue = !task.completed && task.dueDate !== undefined && task.dueDate < today
                return (
                  <li key={task.id} className="task-item">
                    <label className="task-check-row">
                      <input
                        className="task-checkbox"
                        type="checkbox"
                        checked={task.completed}
                        onChange={() => void handleToggle(task)}
                        disabled={isSaving}
                        aria-label={task.completed ? `Đánh dấu chưa xong: ${task.title}` : `Đánh dấu hoàn thành: ${task.title}`}
                      />
                      <span className={task.completed ? 'task-title task-title-completed' : 'task-title'}>
                        {task.title}
                      </span>
                    </label>
                    {task.notes && <p className="task-notes-preview">{task.notes}</p>}
                    <div className="task-footer">
                      <span className={isOverdue ? 'task-due task-due-overdue' : 'task-due'}>
                        {task.dueDate
                          ? `${isOverdue ? 'Quá hạn · ' : 'Hạn · '}${formatDueDate(task.dueDate)}`
                          : 'Không có ngày đến hạn'}
                      </span>
                      <div className="selftest-button-row">
                        <button type="button" className="theme-toggle-btn" onClick={() => startEditing(task)} disabled={isSaving}>
                          Sửa
                        </button>
                        <button
                          type="button"
                          className="journal-danger-outline-btn"
                          onClick={() => setDeleteTaskId(deleteTaskId === task.id ? null : task.id)}
                          disabled={isSaving}
                        >
                          Xóa
                        </button>
                      </div>
                    </div>
                    {deleteTaskId === task.id && (
                      <div className="journal-delete-confirm" role="alertdialog" aria-label="Xác nhận xóa công việc">
                        <span className="module-item-desc">Xóa công việc này?</span>
                        <div className="selftest-button-row">
                          <button type="button" className="journal-danger-btn" onClick={() => void handleDelete(task.id)} disabled={isSaving}>
                            Xóa công việc
                          </button>
                          <button type="button" className="theme-toggle-btn" onClick={() => setDeleteTaskId(null)} disabled={isSaving}>
                            Giữ lại
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

import { useEffect, useState } from 'react'
import { useVault } from '../app/VaultContext'
import type {
  GoalItem,
  HabitItem,
  PersonalProfile,
  TaskItem,
} from '../types/models'
import type { GoogleCalendarEvent } from './GoogleCalendarSection'
import { listGoals } from './goalService'
import { listHabits, updateHabit } from './habitService'
import { loadPersonalProfile } from './settings/profileService'
import type { SettingsModuleId } from './settings/settingsConstants'
import { listTasks, updateTask } from './taskService'
import { listFinanceRecords } from './financeService'
import { selectHomeWalletBalances } from './homeFinanceProjection'

const HOME_LIST_LIMIT = 5

function getGreeting(hour: number): string {
  if (hour < 12) return 'Chào buổi sáng'
  if (hour < 18) return 'Chào buổi chiều'
  return 'Chào buổi tối'
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatShortDueDate(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  if (!year || !month || !day) return dateKey
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`
}

export function DashboardSection({
  onOpenModule,
  calendarEvents,
  calendarConnected,
  calendarNeedsUpdate,
}: {
  onOpenModule: (moduleId: SettingsModuleId) => void
  calendarEvents: GoogleCalendarEvent[]
  calendarConnected: boolean
  calendarNeedsUpdate: boolean
}) {
  const { repository, vaultKey, vaultMeta, refreshVaultState } = useVault()
  const [now, setNow] = useState(() => new Date())
  const [profile, setProfile] = useState<PersonalProfile | null>(null)
  const [dueTasks, setDueTasks] = useState<TaskItem[]>([])
  const [todayHabits, setTodayHabits] = useState<HabitItem[]>([])
  const [goals, setGoals] = useState<GoalItem[]>([])
  const [walletBalances, setWalletBalances] = useState<{ living: number; savings: number } | null>(null)
  const [habitActionError, setHabitActionError] = useState<string | null>(null)
  const [taskActionError, setTaskActionError] = useState<string | null>(null)
  const [isUpdatingHabit, setIsUpdatingHabit] = useState(false)
  const [isUpdatingTask, setIsUpdatingTask] = useState(false)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void listFinanceRecords({ vaultKey, repository }).then((records) => {
      const balances = selectHomeWalletBalances(records, localDateKey(new Date()))
      if (!cancelled) setWalletBalances(balances)
    }).catch(() => { if (!cancelled) setWalletBalances(null) })
    return () => { cancelled = true }
  }, [repository, vaultKey, vaultMeta?.currentRevision, vaultMeta?.activeGeneration])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void loadPersonalProfile(repository, vaultKey)
      .then((nextProfile) => {
        if (!cancelled) setProfile(nextProfile)
      })
      .catch(() => {
        if (!cancelled) setProfile(null)
      })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.activeGeneration,
    vaultMeta?.currentRevision,
  ])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const todayKey = localDateKey(new Date())
    void listTasks({ vaultKey, repository })
      .then((allTasks) => {
        if (!cancelled) {
          // listTasks sorts incomplete first and dueDate ascending (overdue before today)
          setDueTasks(
            allTasks.filter(
              (task) =>
                !task.completed &&
                Boolean(task.dueDate) &&
                task.dueDate! <= todayKey
            )
          )
        }
      })
      .catch(() => {
        if (!cancelled) setDueTasks([])
      })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.currentRevision,
    vaultMeta?.activeGeneration,
  ])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const weekday = new Date().getDay()
    void listHabits({ vaultKey, repository })
      .then((allHabits) => {
        if (!cancelled) {
          setTodayHabits(
            allHabits.filter((habit) => habit.activeDays.includes(weekday))
          )
        }
      })
      .catch(() => {
        if (!cancelled) setTodayHabits([])
      })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.currentRevision,
    vaultMeta?.activeGeneration,
  ])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void listGoals({ vaultKey, repository })
      .then((allGoals) => {
        if (!cancelled) setGoals(allGoals)
      })
      .catch(() => {
        if (!cancelled) setGoals([])
      })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.currentRevision,
    vaultMeta?.activeGeneration,
  ])

  const toggleHabitToday = async (habit: HabitItem) => {
    if (!vaultKey || isUpdatingHabit) return
    const todayKey = localDateKey(new Date())
    const completedDates = habit.completedDates.includes(todayKey)
      ? habit.completedDates.filter((date) => date !== todayKey)
      : [...habit.completedDates, todayKey]
    setIsUpdatingHabit(true)
    setHabitActionError(null)
    try {
      await updateHabit({ vaultKey, repository, habit, completedDates })
      await refreshVaultState()
    } catch {
      setHabitActionError('Không thể lưu trạng thái thói quen. Thử lại sau.')
    } finally {
      setIsUpdatingHabit(false)
    }
  }

  const toggleTaskCompleted = async (task: TaskItem) => {
    if (!vaultKey || isUpdatingTask) return
    setIsUpdatingTask(true)
    setTaskActionError(null)
    try {
      await updateTask({
        vaultKey,
        repository,
        id: task.id,
        input: {
          title: task.title,
          notes: task.notes,
          dueDate: task.dueDate,
        },
        completed: !task.completed,
      })
      await refreshVaultState()
    } catch {
      setTaskActionError('Không thể cập nhật công việc. Thử lại sau.')
    } finally {
      setIsUpdatingTask(false)
    }
  }

  const dateLabel = new Intl.DateTimeFormat('vi-VN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now)
  const timeLabel = new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(now)

  const todayKey = localDateKey(now)
  const visibleHabits = todayHabits.slice(0, HOME_LIST_LIMIT)
  const completedHabitCount = todayHabits.filter((habit) =>
    habit.completedDates.includes(todayKey)
  ).length

  const visibleTasks = dueTasks.slice(0, HOME_LIST_LIMIT)

  const todayEvents = calendarConnected
    ? calendarEvents
        .filter((event) => {
          const eventDate =
            event.start.date ??
            (event.start.dateTime
              ? localDateKey(new Date(event.start.dateTime))
              : '')
          return eventDate === todayKey
        })
        .sort((a, b) => {
          const aStart = a.start.dateTime ?? `${a.start.date ?? ''}T00:00:00`
          const bStart = b.start.dateTime ?? `${b.start.date ?? ''}T00:00:00`
          return aStart.localeCompare(bStart)
        })
    : []

  const totalMilestones = goals.reduce(
    (sum, goal) => sum + goal.milestones.length,
    0
  )
  const completedMilestones = goals.reduce(
    (sum, goal) => sum + goal.milestones.filter((m) => m.completed).length,
    0
  )
  const milestonePercent =
    totalMilestones > 0
      ? Math.round((completedMilestones / totalMilestones) * 100)
      : 0

  const currentRevision = vaultMeta?.currentRevision ?? 0
  const backedUpRevision = vaultMeta?.lastBackedUpRevision ?? 0
  const hasPendingBackup = currentRevision > backedUpRevision

  return (
    <>
      <section
        className="surface-card dashboard-welcome dashboard-welcome-compact"
        aria-labelledby="dashboard-welcome-heading"
      >
        <div className="dashboard-welcome-copy">
          <p className="dashboard-date">
            {dateLabel} · {timeLabel}
          </p>
          <h2 id="dashboard-welcome-heading" className="dashboard-greeting">
            {profile?.displayName
              ? `${getGreeting(now.getHours())}, ${profile.displayName}!`
              : `${getGreeting(now.getHours())}!`}
          </h2>
        </div>
        {profile?.avatarDataUrl ? (
          <img
            className="dashboard-avatar dashboard-avatar-sm"
            src={profile.avatarDataUrl}
            alt="Ảnh đại diện"
          />
        ) : (
          <div
            className="dashboard-avatar dashboard-avatar-sm dashboard-avatar-empty"
            aria-hidden="true"
          >
            {profile?.displayName.trim().slice(0, 1).toUpperCase() || 'M'}
          </div>
        )}
      </section>

      <section className="dashboard-wallets" aria-label="Số dư hai ví">
        {walletBalances ? <>
          <article className="dashboard-wallet dashboard-wallet-living">
            <span>Ví sinh hoạt</span><strong>{new Intl.NumberFormat('vi-VN').format(walletBalances.living)}₫</strong>
          </article>
          <article className="dashboard-wallet dashboard-wallet-savings">
            <span>Ví tiết kiệm</span><strong>{new Intl.NumberFormat('vi-VN').format(walletBalances.savings)}₫</strong>
          </article>
        </> : <article className="dashboard-wallet-empty">
          <span>Hai ví Finance</span><span>Chưa thiết lập số dư</span>
          <button type="button" className="dashboard-link-btn" onClick={() => onOpenModule('finance')}>Thiết lập trong Tài chính →</button>
        </article>}
      </section>

      {todayHabits.length > 0 && (
        <section
          className="surface-card"
          aria-labelledby="dashboard-habits-heading"
        >
          <div className="card-header">
            <h2 id="dashboard-habits-heading" className="card-title">
              Thói quen hôm nay
            </h2>
            <span className="phase-tag">
              {completedHabitCount}/{todayHabits.length} hoàn thành
            </span>
          </div>
          <ul className="habit-dashboard-list">
            {visibleHabits.map((habit) => {
              const completed = habit.completedDates.includes(todayKey)
              return (
                <li key={habit.id}>
                  <label className="habit-today-check">
                    <input
                      className="task-checkbox"
                      type="checkbox"
                      checked={completed}
                      onChange={() => void toggleHabitToday(habit)}
                      disabled={isUpdatingHabit}
                    />
                    <span
                      className={
                        completed
                          ? 'task-title task-title-completed'
                          : 'task-title'
                      }
                    >
                      {habit.title}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          {habitActionError && (
            <div className="vault-error-banner" role="alert">
              {habitActionError}
            </div>
          )}
          {todayHabits.length > HOME_LIST_LIMIT && (
            <button
              type="button"
              className="dashboard-link-btn"
              onClick={() => onOpenModule('habits')}
            >
              Xem tất cả {todayHabits.length} thói quen →
            </button>
          )}
        </section>
      )}

      {calendarConnected && todayEvents.length > 0 && (
        <section
          className="surface-card"
          aria-labelledby="dashboard-calendar-heading"
        >
          <div className="card-header">
            <h2 id="dashboard-calendar-heading" className="card-title">
              Lịch hôm nay
            </h2>
            <span className="phase-tag">{todayEvents.length} sự kiện</span>
          </div>
          {calendarNeedsUpdate && (
            <p className="vault-info-banner" role="status">
              Đang hiển thị sự kiện từ lần đồng bộ gần nhất; chưa được cập nhật.
              Mở Google Calendar trong Cài đặt để kết nối lại.
            </p>
          )}
          <ul className="calendar-event-list">
            {todayEvents.slice(0, HOME_LIST_LIMIT).map((event) => {
              const eventTime = event.start.date
                ? 'Cả ngày'
                : event.start.dateTime
                  ? new Intl.DateTimeFormat('vi-VN', {
                      hour: '2-digit',
                      minute: '2-digit',
                    }).format(new Date(event.start.dateTime))
                  : 'Chưa có giờ'
              return (
                <li key={event.id} className="calendar-event">
                  <div className="calendar-event-heading">
                    <span className="module-item-name">
                      {event.summary || 'Sự kiện không có tiêu đề'}
                    </span>
                    <span className="phase-tag">{eventTime}</span>
                  </div>
                  {event.location && (
                    <span className="module-item-desc">{event.location}</span>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {dueTasks.length > 0 && (
        <section
          className="surface-card"
          aria-labelledby="dashboard-tasks-heading"
        >
          <div className="card-header">
            <h2 id="dashboard-tasks-heading" className="card-title">
              Việc đến hạn
            </h2>
            <span className="phase-tag">{dueTasks.length} việc</span>
          </div>
          <ul className="task-list">
            {visibleTasks.map((task) => {
              const isOverdue = Boolean(task.dueDate && task.dueDate < todayKey)
              return (
                <li key={task.id} className="task-item task-item-compact">
                  <label className="task-check-row dashboard-task-check">
                    <input
                      className="task-checkbox"
                      type="checkbox"
                      checked={task.completed}
                      onChange={() => void toggleTaskCompleted(task)}
                      disabled={isUpdatingTask}
                    />
                    <span className="task-title">{task.title}</span>
                    {isOverdue && task.dueDate && (
                      <span className="task-due task-due-overdue">
                        Quá hạn {formatShortDueDate(task.dueDate)}
                      </span>
                    )}
                  </label>
                </li>
              )
            })}
          </ul>
          {taskActionError && (
            <div className="vault-error-banner" role="alert">
              {taskActionError}
            </div>
          )}
          {dueTasks.length > HOME_LIST_LIMIT && (
            <button
              type="button"
              className="dashboard-link-btn"
              onClick={() => onOpenModule('tasks')}
            >
              Xem tất cả {dueTasks.length} việc →
            </button>
          )}
        </section>
      )}

      {goals.length > 0 && (
        <section
          className="surface-card"
          aria-labelledby="dashboard-goals-heading"
        >
          <div className="card-header">
            <h2 id="dashboard-goals-heading" className="card-title">
              Mục tiêu
            </h2>
            <span className="phase-tag">
              {totalMilestones > 0
                ? `${goals.length} mục tiêu · ${milestonePercent}%`
                : `${goals.length} mục tiêu`}
            </span>
          </div>
          {totalMilestones > 0 && (
            <div
              className="goal-progress-track"
              role="progressbar"
              aria-valuenow={milestonePercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Hoàn thành ${milestonePercent}% cột mốc mục tiêu`}
            >
              <span style={{ width: `${milestonePercent}%` }} />
            </div>
          )}
          <button
            type="button"
            className="dashboard-link-btn"
            onClick={() => onOpenModule('goals')}
          >
            Xem chi tiết →
          </button>
        </section>
      )}

      {hasPendingBackup && (
        <section
          className="surface-card dashboard-backup-reminder"
          aria-labelledby="dashboard-backup-heading"
        >
          <div className="dashboard-backup-row">
            <div className="dashboard-backup-copy">
              <h2 id="dashboard-backup-heading" className="card-title">
                Có thay đổi chưa sao lưu
              </h2>
              <span className="module-item-desc">
                Phiên bản {currentRevision} (đã sao lưu: {backedUpRevision})
              </span>
            </div>
            <button
              type="button"
              className="dashboard-link-btn"
              onClick={() => onOpenModule('backup-restore')}
            >
              Sao lưu ngay →
            </button>
          </div>
        </section>
      )}
    </>
  )
}

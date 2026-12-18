import { useCallback, useEffect, useMemo, useState } from 'react'
import { useVault } from '../app/vaultContextInstance'
import type { FinanceRecord, GoalItem, HabitItem, TaskItem } from '../types/models'
import { getLocalDateKey as localDateKey } from '../utils/dateKey'
import { listFinanceRecords, summarizeMonthlyFinance } from './financeService'
import { listGoals } from './goalService'
import { listHabits } from './habitService'
import { resolveLocalHabitStartKey } from './moduleFilters'
import { listTasks } from './taskService'

function currentMonthKey(): string {
  return localDateKey(new Date()).slice(0, 7)
}

function countHabitSchedule(habits: HabitItem[], month: string): { planned: number; completed: number } {
  const [year, monthNumber] = month.split('-').map(Number)
  const first = new Date(year, monthNumber - 1, 1)
  const last = new Date(year, monthNumber, 0)
  const today = new Date()
  const cap = month === currentMonthKey() ? today : last
  if (first > today) return { planned: 0, completed: 0 }

  let planned = 0
  let completed = 0
  for (const habit of habits) {
    const habitStartKey = resolveLocalHabitStartKey(habit.createdAt)
    const firstRelevant = habitStartKey > localDateKey(first) ? new Date(`${habitStartKey}T12:00:00`) : first
    for (let day = new Date(firstRelevant); day <= cap; day.setDate(day.getDate() + 1)) {
      if (!habit.activeDays.includes(day.getDay())) continue
      planned += 1
      if (habit.completedDates.includes(localDateKey(day))) completed += 1
    }
  }
  return { planned, completed }
}

function money(value: number): string {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(value)
}

export function AnalyticsSection() {
  const { vaultKey, vaultMeta, repository } = useVault()
  const [month, setMonth] = useState(currentMonthKey)
  const [transactions, setTransactions] = useState<FinanceRecord[]>([])
  const [tasks, setTasks] = useState<TaskItem[]>([])
  const [habits, setHabits] = useState<HabitItem[]>([])
  const [goals, setGoals] = useState<GoalItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadData = useCallback(async () => {
    if (!vaultKey) return
    setLoading(true)
    setError(null)
    try {
      const [nextTransactions, nextTasks, nextHabits, nextGoals] = await Promise.all([
        listFinanceRecords({ vaultKey, repository }),
        listTasks({ vaultKey, repository }),
        listHabits({ vaultKey, repository }),
        listGoals({ vaultKey, repository }),
      ])
      setTransactions(nextTransactions)
      setTasks(nextTasks)
      setHabits(nextHabits)
      setGoals(nextGoals)
    } catch {
      setError('Không thể tổng hợp dữ liệu. Hãy thử tải lại trang.')
    } finally {
      setLoading(false)
    }
  }, [repository, vaultKey])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadData() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadData, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const financeSummary = useMemo(() => summarizeMonthlyFinance(transactions, month), [month, transactions])
  const { income, expenses, transfers, incomeCount, expenseCount } = financeSummary
  const monthTasks = tasks.filter((item) => item.dueDate?.startsWith(month))
  const taskDone = monthTasks.filter((item) => item.completed).length
  const habitStats = useMemo(() => countHabitSchedule(habits, month), [habits, month])
  const habitPercent = habitStats.planned ? Math.round(habitStats.completed / habitStats.planned * 100) : 0
  const allMilestones = goals.flatMap((goal) => goal.milestones)
  const goalDone = allMilestones.filter((milestone) => milestone.completed).length
  const goalPercent = allMilestones.length ? Math.round(goalDone / allMilestones.length * 100) : 0
  const monthLabel = new Intl.DateTimeFormat('vi-VN', { month: 'long', year: 'numeric' }).format(new Date(`${month}-15T12:00:00`))

  return (
    <section className="surface-card" aria-labelledby="analytics-heading">
      <div className="card-header">
        <div className="brand-group"><h2 id="analytics-heading" className="card-title">Phân tích cá nhân</h2><span className="brand-subtitle">Tổng hợp riêng tư theo tháng</span></div>
        <label className="analytics-month-picker"><span className="sr-only">Chọn tháng</span><input type="month" value={month} max={currentMonthKey()} onChange={(event) => setMonth(event.target.value)} disabled={loading} /></label>
      </div>

      {error && <div className="vault-error-banner" role="alert">{error}</div>}
      {loading ? <p className="card-description" aria-live="polite">Đang tổng hợp dữ liệu đã mã hóa…</p> : (
        <>
          <h3 className="analytics-period-heading">{monthLabel}</h3>
          <div className="analytics-card-grid">
            <article className="analytics-metric-card"><span className="module-item-desc">Tổng thu</span><strong>{money(income)}</strong><span className="brand-subtitle">{incomeCount} khoản</span></article>
            <article className="analytics-metric-card"><span className="module-item-desc">Tổng chi</span><strong>{money(expenses)}</strong><span className="brand-subtitle">{expenseCount} khoản</span></article>
            <article className="analytics-metric-card"><span className="module-item-desc">Chênh lệch thu – chi</span><strong>{money(income - expenses)}</strong><span className="brand-subtitle">Tính từ các giao dịch đã nhập</span></article>
            <article className="analytics-metric-card"><span className="module-item-desc">Chuyển vào tiết kiệm</span><strong>{money(transfers)}</strong><span className="brand-subtitle">Chuyển nội bộ, không tính thu/chi</span></article><article className="analytics-metric-card"><span className="module-item-desc">Công việc đến hạn</span><strong>{taskDone}/{monthTasks.length}</strong><span className="brand-subtitle">Đã hoàn thành / tổng số</span></article>
          </div>

          <div className="analytics-progress-group">
            <div className="analytics-progress-item">
              <div className="analytics-progress-heading"><span className="module-item-name">Thói quen</span><span className="phase-tag">{habitStats.completed}/{habitStats.planned} ngày · {habitPercent}%</span></div>
              <div className="goal-progress-track" role="progressbar" aria-valuenow={habitPercent} aria-valuemin={0} aria-valuemax={100} aria-label="Tỷ lệ hoàn thành thói quen trong tháng"><span style={{ width: `${habitPercent}%` }} /></div>
            </div>
            <div className="analytics-progress-item">
              <div className="analytics-progress-heading"><span className="module-item-name">Mốc mục tiêu</span><span className="phase-tag">{goalDone}/{allMilestones.length} mốc · {goalPercent}%</span></div>
              <div className="goal-progress-track" role="progressbar" aria-valuenow={goalPercent} aria-valuemin={0} aria-valuemax={100} aria-label="Tiến độ mốc mục tiêu"><span style={{ width: `${goalPercent}%` }} /></div>
              {goals.length > 0 && <ul className="analytics-goal-list">{goals.map((goal) => {
                const done = goal.milestones.filter((milestone) => milestone.completed).length
                const percent = goal.milestones.length ? Math.round(done / goal.milestones.length * 100) : 0
                return <li key={goal.id}><span>{goal.title}</span><span>{goal.milestones.length ? `${done}/${goal.milestones.length} · ${percent}%` : 'Chưa có mốc'}</span></li>
              })}</ul>}
            </div>
          </div>
          <p className="analytics-privacy-note">Các con số được tính ngay trên thiết bị từ dữ liệu trong Vault; phần này không gửi dữ liệu phân tích ra ngoài.</p>
        </>
      )}
    </section>
  )
}



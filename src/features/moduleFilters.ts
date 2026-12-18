/**
 * MyLife – Personal OS | Pure Module Filter, Search & Deadline Helpers (WS2)
 *
 * Tập hợp các hàm lọc/tìm kiếm thuần túy (deterministic, side-effect-free)
 * cho Tasks, Goals, Study Notes, Journal và múi giờ địa phương cho Analytics.
 */

import type { GoalItem, JournalEntry, StudyNote, TaskItem } from '../types/models'
import { getLocalDateKey } from '../utils/dateKey'

export type TaskFilterMode = 'all' | 'active' | 'overdue' | 'completed'
export type GoalFilterMode = 'all' | 'in_progress' | 'completed'
export type HabitFilterMode = 'today' | 'all'

function normalizeQuery(query: string): string {
  return query.trim().toLocaleLowerCase('vi')
}

export function isTaskOverdue(task: TaskItem, todayKey: string): boolean {
  return !task.completed && task.dueDate !== undefined && task.dueDate < todayKey
}

export function countTaskBuckets(
  tasks: readonly TaskItem[],
  todayKey: string
): { all: number; active: number; overdue: number; completed: number } {
  let active = 0
  let overdue = 0
  let completed = 0
  for (const task of tasks) {
    if (task.completed) {
      completed += 1
    } else {
      active += 1
      if (isTaskOverdue(task, todayKey)) overdue += 1
    }
  }
  return { all: tasks.length, active, overdue, completed }
}

export function filterTasks(
  tasks: readonly TaskItem[],
  params: { filter: TaskFilterMode; query: string; todayKey: string }
): TaskItem[] {
  const q = normalizeQuery(params.query)
  return tasks.filter((task) => {
    if (params.filter === 'active' && task.completed) return false
    if (params.filter === 'completed' && !task.completed) return false
    if (params.filter === 'overdue' && !isTaskOverdue(task, params.todayKey)) return false
    if (!q) return true
    const haystack = `${task.title} ${task.notes ?? ''}`.toLocaleLowerCase('vi')
    return haystack.includes(q)
  })
}

export function isGoalCompleted(goal: GoalItem): boolean {
  return (
    goal.milestones.length > 0 &&
    goal.milestones.every((milestone) => milestone.completed)
  )
}

export function filterGoals(
  goals: readonly GoalItem[],
  params: { filter: GoalFilterMode; query?: string }
): GoalItem[] {
  const q = normalizeQuery(params.query ?? '')
  return goals.filter((goal) => {
    const completed = isGoalCompleted(goal)
    if (params.filter === 'in_progress' && completed) return false
    if (params.filter === 'completed' && !completed) return false
    if (!q) return true
    const milestonesText = goal.milestones.map((m) => m.title).join(' ')
    const haystack = `${goal.title} ${goal.notes ?? ''} ${milestonesText}`.toLocaleLowerCase('vi')
    return haystack.includes(q)
  })
}

export interface GoalDeadlineStatus {
  kind: 'overdue' | 'today' | 'soon' | 'future'
  daysDelta: number
  label: string
}

export function getGoalDeadlineStatus(
  targetDate: string | undefined,
  completed: boolean,
  todayKey: string
): GoalDeadlineStatus | null {
  if (!targetDate || completed) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || !/^\d{4}-\d{2}-\d{2}$/.test(todayKey)) {
    return null
  }
  const [ty, tm, td] = targetDate.split('-').map(Number)
  const [ny, nm, nd] = todayKey.split('-').map(Number)
  const targetMs = Date.UTC(ty, tm - 1, td)
  const todayMs = Date.UTC(ny, nm - 1, nd)
  const daysDelta = Math.round((targetMs - todayMs) / 86_400_000)

  if (daysDelta < 0) {
    return {
      kind: 'overdue',
      daysDelta,
      label: `Quá hạn ${Math.abs(daysDelta)} ngày`,
    }
  }
  if (daysDelta === 0) {
    return { kind: 'today', daysDelta: 0, label: 'Đến hạn hôm nay' }
  }
  if (daysDelta <= 7) {
    return { kind: 'soon', daysDelta, label: `Còn ${daysDelta} ngày` }
  }
  return { kind: 'future', daysDelta, label: `Còn ${daysDelta} ngày` }
}

export function extractUniqueSubjects(notes: readonly StudyNote[]): string[] {
  const map = new Map<string, string>()
  for (const note of notes) {
    const trimmed = note.subject?.trim()
    if (!trimmed) continue
    const key = trimmed.toLocaleLowerCase('vi')
    if (!map.has(key)) {
      map.set(key, trimmed)
    }
  }
  return [...map.values()].sort((a, b) => a.localeCompare(b, 'vi'))
}

export function filterStudyNotes(
  notes: readonly StudyNote[],
  params: { subject: string; query: string }
): StudyNote[] {
  const subjectKey = params.subject.trim().toLocaleLowerCase('vi')
  const q = normalizeQuery(params.query)
  return notes.filter((note) => {
    if (subjectKey) {
      const noteSubject = (note.subject ?? '').trim().toLocaleLowerCase('vi')
      if (noteSubject !== subjectKey) return false
    }
    if (!q) return true
    const haystack = `${note.title} ${note.subject ?? ''} ${note.content}`.toLocaleLowerCase('vi')
    return haystack.includes(q)
  })
}

export function filterJournalEntries(
  entries: readonly JournalEntry[],
  query: string
): JournalEntry[] {
  const q = normalizeQuery(query)
  if (!q) return [...entries]
  return entries.filter((entry) => {
    const haystack = `${entry.title ?? ''} ${entry.content}`.toLocaleLowerCase('vi')
    return haystack.includes(q)
  })
}

export function countJournalTextStats(text: string): { words: number; chars: number } {
  const trimmed = text.trim()
  const words = trimmed ? trimmed.split(/\s+/).length : 0
  return { words, chars: text.length }
}

/**
 * Chuyển đổi ISO timestamp `createdAt` sang khóa ngày YYYY-MM-DD theo múi giờ địa phương
 * (tránh lệch ngày do dùng `.slice(0, 10)` theo UTC).
 */
export function resolveLocalHabitStartKey(createdAtIso: string): string {
  const parsed = new Date(createdAtIso)
  if (Number.isNaN(parsed.getTime())) {
    return createdAtIso.slice(0, 10)
  }
  return getLocalDateKey(parsed)
}

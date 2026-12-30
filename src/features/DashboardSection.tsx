import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { useVault } from '../app/vaultContextInstance'
import { RollingDigits } from '../components/LucianMotionPrimitives'
import { useLocalClock } from '../hooks/useLocalClock'
import type {
  GoalItem,
  HabitItem,
  PersonalProfile,
  TaskItem,
  VaultMetadata,
} from '../types/models'
import { getLocalDateKey as localDateKey } from '../utils/dateKey'
import type { GoogleCalendarEvent } from './GoogleCalendarSection'
import { listFinanceRecords } from './financeService'
import { listGoals } from './goalService'
import { listHabitsWithEnvelopeMeta, toggleHabitDate } from './habitService'
import { selectHomeWalletBalances } from './homeFinanceProjection'
import {
  buildHomeWeekStrip,
  formatCalendarEventTime,
  formatHomeHeroSubtitle,
} from './homeWeekStrip'
import {
  HOME_UNDO_TIMEOUT_MS,
  applySavedHabitToTodayList,
  applySavedTaskToDueList,
  executeHomeUndo,
  formatHomeUndoMessage,
  readSessionScoped,
  type HomeUndoPayload,
  type SessionScoped,
} from './homeUndoService'
import { HomeUndoRejectedError, MutationConflictError } from './mutationGuard'
import { TftAugmentMatchSection } from './quest/TftAugmentMatchSection'
import { playSoundEffect, primeSoundChannel } from '../services/soundEngine'
import { useOptionalFocusTimer } from './focus/focusTimerContext'
import { createFocusTargetFromTask } from './focus/focusTimerEngine'
import { loadPersonalProfile } from './settings/profileService'
import type { SettingsModuleId } from './settings/settingsConstants'
import { listTasksWithEnvelopeMeta, updateTask } from './taskService'

const HOME_LIST_LIMIT = 5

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
  calendarLastSyncedAt,
}: {
  onOpenModule: (moduleId: SettingsModuleId) => void
  calendarEvents: GoogleCalendarEvent[]
  calendarConnected: boolean
  calendarNeedsUpdate: boolean
  calendarLastSyncedAt?: string | null
}) {
  const { repository, vaultKey, vaultMeta, refreshVaultState } = useVault()
  const focusTimer = useOptionalFocusTimer()
  const { now, todayKey, todayWeekday, syncNow } = useLocalClock()
  const [profile, setProfile] = useState<PersonalProfile | null>(null)
  const [dueTasks, setDueTasks] = useState<TaskItem[]>([])
  const [openTasksWithDueDate, setOpenTasksWithDueDate] = useState<TaskItem[]>([])
  const [selectedWeekDateKey, setSelectedWeekDateKey] = useState<string | null>(null)
  const [todayHabits, setTodayHabits] = useState<HabitItem[]>([])
  const [taskEnvelopeVersions, setTaskEnvelopeVersions] = useState<Record<string, string>>({})
  const [habitEnvelopeVersions, setHabitEnvelopeVersions] = useState<Record<string, string>>({})
  const [goals, setGoals] = useState<GoalItem[]>([])
  const [walletBalances, setWalletBalances] = useState<{
    living: number
    savings: number
  } | null>(null)

  const [habitActionErrorState, setHabitActionErrorState] =
    useState<SessionScoped<string> | null>(null)
  const [taskActionErrorState, setTaskActionErrorState] =
    useState<SessionScoped<string> | null>(null)
  const [habitLoadErrorState, setHabitLoadErrorState] =
    useState<SessionScoped<string> | null>(null)
  const [taskLoadErrorState, setTaskLoadErrorState] =
    useState<SessionScoped<string> | null>(null)
  const [habitSyncWarningState, setHabitSyncWarningState] =
    useState<SessionScoped<string> | null>(null)
  const [taskSyncWarningState, setTaskSyncWarningState] =
    useState<SessionScoped<string> | null>(null)

  const [updatingHabitState, setUpdatingHabitState] =
    useState<SessionScoped<true> | null>(null)
  const [updatingTaskState, setUpdatingTaskState] =
    useState<SessionScoped<true> | null>(null)
  const [undoingState, setUndoingState] =
    useState<SessionScoped<true> | null>(null)
  const [retryingSyncState, setRetryingSyncState] =
    useState<SessionScoped<true> | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [undoState, setUndoState] =
    useState<SessionScoped<HomeUndoPayload> | null>(null)

  const mountedRef = useRef(true)
  const undoTimerRef = useRef<number | null>(null)
  const undoSeqRef = useRef(0)
  const sessionEpochRef = useRef(0)
  const vaultContextRef = useRef({
    vaultKey,
    activeGeneration: vaultMeta?.activeGeneration,
  })

  const activeGeneration = vaultMeta?.activeGeneration
  const habitActionError = readSessionScoped(habitActionErrorState, vaultKey, activeGeneration)
  const taskActionError = readSessionScoped(taskActionErrorState, vaultKey, activeGeneration)
  const habitLoadError = readSessionScoped(habitLoadErrorState, vaultKey, activeGeneration)
  const taskLoadError = readSessionScoped(taskLoadErrorState, vaultKey, activeGeneration)
  const habitSyncWarning = readSessionScoped(habitSyncWarningState, vaultKey, activeGeneration)
  const taskSyncWarning = readSessionScoped(taskSyncWarningState, vaultKey, activeGeneration)
  const isUpdatingHabit = Boolean(readSessionScoped(updatingHabitState, vaultKey, activeGeneration))
  const isUpdatingTask = Boolean(readSessionScoped(updatingTaskState, vaultKey, activeGeneration))
  const isUndoing = Boolean(readSessionScoped(undoingState, vaultKey, activeGeneration))
  const isRetryingSync = Boolean(readSessionScoped(retryingSyncState, vaultKey, activeGeneration))
  const undoBanner = readSessionScoped(undoState, vaultKey, activeGeneration)

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
  }, [])

  const isSameActiveSession = useCallback(
    (
      capturedEpoch: number,
      capturedKey: CryptoKey,
      capturedGeneration: number
    ) =>
      mountedRef.current &&
      sessionEpochRef.current === capturedEpoch &&
      vaultContextRef.current.vaultKey === capturedKey &&
      vaultContextRef.current.activeGeneration === capturedGeneration,
    []
  )

  const clearUndoBanner = useCallback(() => {
    clearUndoTimer()
    undoSeqRef.current += 1
    setUndoState(null)
  }, [clearUndoTimer])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearUndoTimer()
    }
  }, [clearUndoTimer])

  // Clear pending Undo timer and bump session epoch whenever Vault key or generation changes.
  useEffect(() => {
    vaultContextRef.current = {
      vaultKey,
      activeGeneration,
    }
    sessionEpochRef.current += 1
    clearUndoTimer()
    return () => {
      clearUndoTimer()
    }
  }, [vaultKey, activeGeneration, clearUndoTimer])

  const scheduleUndoBanner = useCallback(
    (
      payload: HomeUndoPayload,
      capturedEpoch: number,
      capturedKey: CryptoKey,
      capturedGeneration: number
    ) => {
      clearUndoTimer()
      const nextSeq = undoSeqRef.current + 1
      undoSeqRef.current = nextSeq
      setUndoState({
        value: payload,
        vaultKey: capturedKey,
        generation: capturedGeneration,
      })
      undoTimerRef.current = window.setTimeout(() => {
        undoTimerRef.current = null
        if (
          undoSeqRef.current !== nextSeq ||
          !isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)
        ) {
          return
        }
        setUndoState(null)
      }, HOME_UNDO_TIMEOUT_MS)
    },
    [clearUndoTimer, isSameActiveSession]
  )

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void listFinanceRecords({ vaultKey, repository })
      .then((records) => {
        const balances = selectHomeWalletBalances(records, todayKey)
        if (!cancelled) setWalletBalances(balances)
      })
      .catch(() => {
        if (!cancelled) setWalletBalances(null)
      })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.currentRevision,
    activeGeneration,
    todayKey,
    refreshTick,
  ])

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
    activeGeneration,
    vaultMeta?.currentRevision,
    refreshTick,
  ])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const scopedGeneration = activeGeneration ?? 0
    void listTasksWithEnvelopeMeta({ vaultKey, repository })
      .then((result) => {
        if (!cancelled) {
          setTaskLoadErrorState(null)
          setTaskEnvelopeVersions(result.envelopeUpdatedAtById)
          // listTasks sorts incomplete first and dueDate ascending (overdue before today)
          const datedOpen = result.tasks.filter(
            (task) => !task.completed && Boolean(task.dueDate)
          )
          setOpenTasksWithDueDate(datedOpen)
          setDueTasks(datedOpen.filter((task) => task.dueDate! <= todayKey))
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTaskLoadErrorState({
            value: 'Không thể tải công việc đến hạn từ Vault.',
            vaultKey,
            generation: scopedGeneration,
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.currentRevision,
    activeGeneration,
    todayKey,
    refreshTick,
  ])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const scopedGeneration = activeGeneration ?? 0
    void listHabitsWithEnvelopeMeta({ vaultKey, repository })
      .then((result) => {
        if (!cancelled) {
          setHabitLoadErrorState(null)
          setHabitEnvelopeVersions(result.envelopeUpdatedAtById)
          setTodayHabits(
            result.habits.filter((habit) => habit.activeDays.includes(todayWeekday))
          )
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHabitLoadErrorState({
            value: 'Không thể tải thói quen hôm nay từ Vault.',
            vaultKey,
            generation: scopedGeneration,
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    repository,
    vaultKey,
    vaultMeta?.currentRevision,
    activeGeneration,
    todayKey,
    todayWeekday,
    refreshTick,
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
    activeGeneration,
    refreshTick,
  ])

  const handleRetrySync = async () => {
    if (!vaultKey || !vaultMeta || isRetryingSync) return
    const capturedEpoch = sessionEpochRef.current
    const capturedKey = vaultKey
    const capturedGeneration = vaultMeta.activeGeneration
    setRetryingSyncState({
      value: true,
      vaultKey: capturedKey,
      generation: capturedGeneration,
    })
    try {
      await refreshVaultState()
      if (!isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        return
      }
      setHabitSyncWarningState(null)
      setTaskSyncWarningState(null)
      setHabitLoadErrorState(null)
      setTaskLoadErrorState(null)
      setRefreshTick((tick) => tick + 1)
    } catch {
      if (!isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        return
      }
      setRefreshTick((tick) => tick + 1)
    } finally {
      if (isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        setRetryingSyncState(null)
      }
    }
  }

  const toggleHabitToday = async (habit: HabitItem) => {
    if (!vaultKey || !vaultMeta || isUpdatingHabit || isUndoing) return
    const capturedEpoch = sessionEpochRef.current
    const capturedKey = vaultKey
    const capturedGeneration = vaultMeta.activeGeneration
    const currentNow = new Date()
    const liveDateKey = localDateKey(currentNow)

    // Ensure rendered checkbox day and mutation dateKey are always identical across midnight.
    if (liveDateKey !== todayKey) {
      syncNow()
      setHabitActionErrorState(null)
      setHabitSyncWarningState({
        value: 'Đã sang ngày mới, danh sách thói quen hôm nay vừa được cập nhật.',
        vaultKey: capturedKey,
        generation: capturedGeneration,
      })
      setRefreshTick((tick) => tick + 1)
      return
    }

    const actionDateKey = todayKey
    const targetCompleted = !habit.completedDates.includes(actionDateKey)

    setUpdatingHabitState({
      value: true,
      vaultKey: capturedKey,
      generation: capturedGeneration,
    })
    primeSoundChannel()
    setHabitActionErrorState(null)
    setHabitSyncWarningState(null)

    let saved: {
      habit: HabitItem
      vaultMeta: VaultMetadata
      envelopeUpdatedAt: string
      previousCompleted: boolean
      nextCompleted: boolean
    }
    try {
      saved = await toggleHabitDate({
        vaultKey: capturedKey,
        repository,
        habitId: habit.id,
        dateKey: actionDateKey,
        targetCompleted,
        expectedUpdatedAt: habit.updatedAt,
        expectedEnvelopeUpdatedAt: habitEnvelopeVersions[habit.id],
        expectedGeneration: capturedGeneration,
      })
    } catch (err) {
      if (!isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        return
      }
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setHabitActionErrorState({
            value:
              'Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.',
            vaultKey: capturedKey,
            generation: capturedGeneration,
          })
        } else {
          setHabitActionErrorState({
            value: 'Thói quen đã thay đổi ở nơi khác. Đang tải lại trạng thái mới nhất.',
            vaultKey: capturedKey,
            generation: capturedGeneration,
          })
          setRefreshTick((tick) => tick + 1)
        }
      } else {
        setHabitActionErrorState({
          value: 'Không thể lưu trạng thái thói quen. Dữ liệu vẫn giữ nguyên.',
          vaultKey: capturedKey,
          generation: capturedGeneration,
        })
      }
      setUpdatingHabitState(null)
      return
    }

    if (!isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
      return
    }

    const refreshedNow = syncNow()
    setHabitLoadErrorState(null)
    setHabitEnvelopeVersions((prev) => ({
      ...prev,
      [saved.habit.id]: saved.envelopeUpdatedAt,
    }))
    setTodayHabits((prev) =>
      applySavedHabitToTodayList(prev, saved.habit, refreshedNow.getDay())
    )
    if (saved.nextCompleted) {
      playSoundEffect('ping')
    }
    scheduleUndoBanner(
      {
        kind: 'habit',
        id: saved.habit.id,
        title: saved.habit.title,
        dateKey: actionDateKey,
        previousDoneOnDate: saved.previousCompleted,
        nextDoneOnDate: saved.nextCompleted,
        expectedUpdatedAt: saved.habit.updatedAt,
        expectedEnvelopeUpdatedAt: saved.envelopeUpdatedAt,
        expectedGeneration: saved.vaultMeta.activeGeneration,
      },
      capturedEpoch,
      capturedKey,
      capturedGeneration
    )

    try {
      await refreshVaultState()
    } catch {
      if (isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        setHabitSyncWarningState({
          value:
            'Đã lưu trạng thái thói quen vào Vault, nhưng chưa đồng bộ lại được giao diện tổng.',
          vaultKey: capturedKey,
          generation: capturedGeneration,
        })
      }
    } finally {
      if (isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        setUpdatingHabitState(null)
      }
    }
  }

  const toggleTaskCompleted = async (task: TaskItem) => {
    if (!vaultKey || !vaultMeta || isUpdatingTask || isUndoing) return
    primeSoundChannel()
    const capturedEpoch = sessionEpochRef.current
    const capturedKey = vaultKey
    const capturedGeneration = vaultMeta.activeGeneration

    setUpdatingTaskState({
      value: true,
      vaultKey: capturedKey,
      generation: capturedGeneration,
    })
    setTaskActionErrorState(null)
    setTaskSyncWarningState(null)

    let saved: {
      task: TaskItem
      vaultMeta: VaultMetadata
      envelopeUpdatedAt: string
    }
    try {
      saved = await updateTask({
        vaultKey: capturedKey,
        repository,
        id: task.id,
        completed: !task.completed,
        expectedUpdatedAt: task.updatedAt,
        expectedEnvelopeUpdatedAt: taskEnvelopeVersions[task.id],
        expectedGeneration: capturedGeneration,
      })
    } catch (err) {
      if (!isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        return
      }
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setTaskActionErrorState({
            value:
              'Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.',
            vaultKey: capturedKey,
            generation: capturedGeneration,
          })
        } else {
          setTaskActionErrorState({
            value: 'Công việc đã thay đổi ở nơi khác. Đang tải lại danh sách mới nhất.',
            vaultKey: capturedKey,
            generation: capturedGeneration,
          })
          setRefreshTick((tick) => tick + 1)
        }
      } else {
        setTaskActionErrorState({
          value: 'Không thể cập nhật công việc. Dữ liệu vẫn giữ nguyên.',
          vaultKey: capturedKey,
          generation: capturedGeneration,
        })
      }
      setUpdatingTaskState(null)
      return
    }

    if (!isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
      return
    }

    const refreshedNow = syncNow()
    setTaskLoadErrorState(null)
    setTaskEnvelopeVersions((prev) => ({
      ...prev,
      [saved.task.id]: saved.envelopeUpdatedAt,
    }))
    setDueTasks((prev) =>
      applySavedTaskToDueList(prev, saved.task, localDateKey(refreshedNow))
    )
    setOpenTasksWithDueDate((prev) =>
      saved.task.completed
        ? prev.filter((item) => item.id !== saved.task.id)
        : saved.task.dueDate
          ? prev.some((item) => item.id === saved.task.id)
            ? prev.map((item) => (item.id === saved.task.id ? saved.task : item))
            : [...prev, saved.task]
          : prev.filter((item) => item.id !== saved.task.id)
    )
    if (saved.task.completed) {
      playSoundEffect('ping')
    }
    scheduleUndoBanner(
      {
        kind: 'task',
        id: saved.task.id,
        title: saved.task.title,
        previousCompleted: task.completed,
        nextCompleted: saved.task.completed,
        expectedUpdatedAt: saved.task.updatedAt,
        expectedEnvelopeUpdatedAt: saved.envelopeUpdatedAt,
        expectedGeneration: saved.vaultMeta.activeGeneration,
      },
      capturedEpoch,
      capturedKey,
      capturedGeneration
    )

    try {
      await refreshVaultState()
    } catch {
      if (isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        setTaskSyncWarningState({
          value:
            'Đã lưu công việc vào Vault, nhưng chưa đồng bộ lại được giao diện tổng.',
          vaultKey: capturedKey,
          generation: capturedGeneration,
        })
      }
    } finally {
      if (isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        setUpdatingTaskState(null)
      }
    }
  }

  const handleUndo = async () => {
    if (
      !undoBanner ||
      !vaultKey ||
      !vaultMeta ||
      isUndoing ||
      isUpdatingTask ||
      isUpdatingHabit
    ) {
      return
    }
    const targetUndo = undoBanner
    const capturedEpoch = sessionEpochRef.current
    const capturedKey = vaultKey
    const capturedGeneration = vaultMeta.activeGeneration

    clearUndoTimer()
    setUndoingState({
      value: true,
      vaultKey: capturedKey,
      generation: capturedGeneration,
    })
    if (targetUndo.kind === 'task') {
      setTaskActionErrorState(null)
      setTaskSyncWarningState(null)
    } else {
      setHabitActionErrorState(null)
      setHabitSyncWarningState(null)
    }

    try {
      const result = await executeHomeUndo({
        vaultKey: capturedKey,
        repository,
        currentGeneration: capturedGeneration,
        undo: targetUndo,
      })

      if (!isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        return
      }

      clearUndoBanner()
      const refreshedNow = syncNow()
      if (result.kind === 'task') {
        setTaskEnvelopeVersions((prev) => ({
          ...prev,
          [result.task.id]: result.envelopeUpdatedAt,
        }))
        setDueTasks((prev) =>
          applySavedTaskToDueList(prev, result.task, localDateKey(refreshedNow))
        )
        setOpenTasksWithDueDate((prev) =>
          !result.task.completed && result.task.dueDate
            ? prev.some((item) => item.id === result.task.id)
              ? prev.map((item) =>
                  item.id === result.task.id ? result.task : item
                )
              : [...prev, result.task]
            : prev.filter((item) => item.id !== result.task.id)
        )
      } else {
        setHabitEnvelopeVersions((prev) => ({
          ...prev,
          [result.habit.id]: result.envelopeUpdatedAt,
        }))
        setTodayHabits((prev) =>
          applySavedHabitToTodayList(prev, result.habit, refreshedNow.getDay())
        )
      }

      try {
        await refreshVaultState()
      } catch {
        if (isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
          if (result.kind === 'task') {
            setTaskSyncWarningState({
              value:
                'Đã hoàn tác và lưu công việc vào Vault, nhưng chưa đồng bộ lại được giao diện tổng.',
              vaultKey: capturedKey,
              generation: capturedGeneration,
            })
          } else {
            setHabitSyncWarningState({
              value:
                'Đã hoàn tác và lưu thói quen vào Vault, nhưng chưa đồng bộ lại được giao diện tổng.',
              vaultKey: capturedKey,
              generation: capturedGeneration,
            })
          }
        }
      }
    } catch (err) {
      if (!isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        return
      }
      clearUndoBanner()
      const message =
        err instanceof HomeUndoRejectedError ||
        err instanceof MutationConflictError
          ? err.message
          : 'Không thể kiểm tra hoặc hoàn tác thao tác vừa rồi. Dữ liệu hiện tại được giữ nguyên.'

      if (targetUndo.kind === 'task') {
        setTaskActionErrorState({
          value: message,
          vaultKey: capturedKey,
          generation: capturedGeneration,
        })
      } else {
        setHabitActionErrorState({
          value: message,
          vaultKey: capturedKey,
          generation: capturedGeneration,
        })
      }
      setRefreshTick((tick) => tick + 1)
    } finally {
      if (isSameActiveSession(capturedEpoch, capturedKey, capturedGeneration)) {
        setUndoingState(null)
      }
    }
  }

  const heroSubtitle = formatHomeHeroSubtitle(now)
  const timeLabel = new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(now)

  const weekDays = buildHomeWeekStrip({
    now,
    calendarEvents,
    calendarConnected,
    openTasks: openTasksWithDueDate,
  })
  const selectedWeekDay =
    selectedWeekDateKey !== null
      ? (weekDays.find((d) => d.dateKey === selectedWeekDateKey) ?? null)
      : null

  const handleSelectWeekDay = (dateKey: string) => {
    playSoundEffect('topicSelect')
    setSelectedWeekDateKey((prev) => (prev === dateKey ? null : dateKey))
  }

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

  const showHabitsCard =
    todayHabits.length > 0 ||
    undoBanner?.kind === 'habit' ||
    Boolean(habitActionError) ||
    Boolean(habitLoadError) ||
    Boolean(habitSyncWarning)

  const showTasksCard =
    dueTasks.length > 0 ||
    undoBanner?.kind === 'task' ||
    Boolean(taskActionError) ||
    Boolean(taskLoadError) ||
    Boolean(taskSyncWarning)

  const renderUndoBanner = (kind: 'task' | 'habit') => {
    if (!undoBanner || undoBanner.kind !== kind) return null
    return (
      <div className="home-undo-banner" role="status" aria-live="polite">
        <span className="home-undo-message">
          {formatHomeUndoMessage(undoBanner)}
        </span>
        <div className="home-undo-actions">
          <button
            type="button"
            className="home-undo-btn"
            onClick={() => void handleUndo()}
            disabled={isUndoing || isUpdatingTask || isUpdatingHabit}
          >
            {isUndoing ? 'Đang hoàn tác…' : 'Hoàn tác'}
          </button>
          <button
            type="button"
            className="home-undo-dismiss-btn"
            onClick={clearUndoBanner}
            disabled={isUndoing}
            aria-label="Đóng thông báo hoàn tác"
          >
            ✕
          </button>
        </div>
      </div>
    )
  }

  const handleGlowPointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const el = event.currentTarget
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    el.style.setProperty('--mx', `${Math.round(event.clientX - rect.left)}px`)
    el.style.setProperty('--my', `${Math.round(event.clientY - rect.top)}px`)
    el.style.setProperty('--glow-o', '1')
  }, [])

  const handleGlowPointerLeave = useCallback((event: PointerEvent<HTMLElement>) => {
    event.currentTarget.style.setProperty('--glow-o', '0')
  }, [])

  return (
    <>
      <section
        className="home-hero-floating"
        aria-labelledby="dashboard-welcome-heading"
      >
        <div className="home-hero-top">
          <div className="home-hero-identity">
            <h2 id="dashboard-welcome-heading" className="home-hero-name">
              {profile?.displayName?.trim() || 'tbe'}
            </h2>
            <p className="home-hero-subtitle">{heroSubtitle}</p>
          </div>
          <time className="home-hero-clock" dateTime={now.toISOString()}>
            {timeLabel}
          </time>
        </div>

        <div
          className="home-week-strip"
          role="group"
          aria-label="Lịch 7 ngày trong tuần hiện tại"
        >
          {weekDays.map((day) => {
            const isSelected = selectedWeekDateKey === day.dateKey
            const dayClasses = [
              'home-week-day-btn',
              day.isToday ? 'home-week-day-today' : '',
              isSelected ? 'home-week-day-selected' : '',
              day.isPast && !day.isToday ? 'home-week-day-past' : '',
            ]
              .filter(Boolean)
              .join(' ')

            return (
              <button
                key={day.dateKey}
                type="button"
                className={dayClasses}
                aria-pressed={isSelected}
                aria-label={`${day.fullLabel}${day.isToday ? ' (Hôm nay)' : ''}${day.hasEvents ? `, ${day.events.length} sự kiện` : ''}${day.hasTasks ? `, ${day.tasks.length} việc` : ''}`}
                onClick={() => handleSelectWeekDay(day.dateKey)}
              >
                <span className="home-week-day-label">{day.shortWeekday}</span>
                <span className="home-week-day-num">{day.dayNumber}</span>
                <span className="home-week-dots" aria-hidden="true">
                  {day.hasEvents && <span className="home-week-dot home-week-dot-event" />}
                  {day.hasTasks && <span className="home-week-dot home-week-dot-task" />}
                </span>
              </button>
            )
          })}
        </div>

        {selectedWeekDay && (
          <div
            key={selectedWeekDay.dateKey}
            className="surface-card home-day-peek-card tft-step-enter"
            role="region"
            aria-label={`Chi tiết ${selectedWeekDay.fullLabel}`}
          >
            <div className="home-day-peek-header">
              <div className="home-day-peek-title-wrap">
                <strong className="home-day-peek-title">
                  {selectedWeekDay.fullLabel}
                </strong>
                {selectedWeekDay.isToday && (
                  <span className="phase-tag">Hôm nay</span>
                )}
              </div>
              <div className="home-day-peek-actions">
                <button
                  type="button"
                  className="dashboard-link-btn dashboard-header-link"
                  onClick={() => onOpenModule('calendar')}
                >
                  Mở Lịch →
                </button>
                <button
                  type="button"
                  className="home-day-peek-close"
                  onClick={() => setSelectedWeekDateKey(null)}
                  aria-label="Thu gọn xem nhanh ngày"
                >
                  ✕
                </button>
              </div>
            </div>

            {selectedWeekDay.events.length === 0 &&
            selectedWeekDay.tasks.length === 0 ? (
              <p className="home-day-peek-empty">
                Không có sự kiện hay việc đến hạn trong ngày này.
              </p>
            ) : (
              <ul className="home-day-peek-list">
                {selectedWeekDay.events.slice(0, 4).map((event) => (
                  <li key={`ev_${event.id}`} className="home-day-peek-item">
                    <span className="home-week-dot home-week-dot-event" aria-hidden="true" />
                    <span className="home-day-peek-text">
                      {event.summary || 'Sự kiện không có tiêu đề'}
                    </span>
                    <span className="home-day-peek-meta">
                      {formatCalendarEventTime(event)}
                    </span>
                  </li>
                ))}
                {selectedWeekDay.tasks.slice(0, 4).map((task) => (
                  <li key={`tk_${task.id}`} className="home-day-peek-item">
                    <span className="home-week-dot home-week-dot-task" aria-hidden="true" />
                    <span className="home-day-peek-text">{task.title}</span>
                    <span className="home-day-peek-meta">Công việc</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section className="dashboard-wallets dashboard-wallets-single" aria-label="Ví tiết kiệm">
        {walletBalances ? (
          <button
            type="button"
            className="dashboard-wallet dashboard-wallet-savings dashboard-wallet-btn dashboard-wallet-full lucian-glow-card"
            onClick={() => onOpenModule('finance')}
            onPointerMove={handleGlowPointerMove}
            onPointerLeave={handleGlowPointerLeave}
            aria-label={`Mở Ví tiết kiệm — ${new Intl.NumberFormat('vi-VN').format(walletBalances.savings)} đồng`}
          >
            <span className="dashboard-wallet-header">
              <span>Ví tiết kiệm</span>
              <span className="dashboard-wallet-arrow" aria-hidden="true">
                →
              </span>
            </span>
            <strong>
              <RollingDigits
                value={`${new Intl.NumberFormat('vi-VN').format(walletBalances.savings)}₫`}
              />
            </strong>
          </button>
        ) : (
          <button
            type="button"
            className="dashboard-wallet dashboard-wallet-savings dashboard-wallet-btn dashboard-wallet-full lucian-glow-card"
            onClick={() => onOpenModule('finance')}
            onPointerMove={handleGlowPointerMove}
            onPointerLeave={handleGlowPointerLeave}
          >
            <span className="dashboard-wallet-header">
              <span>Ví tiết kiệm</span>
              <span className="dashboard-wallet-arrow" aria-hidden="true">
                Bắt đầu tích lũy →
              </span>
            </span>
            <strong>0₫</strong>
          </button>
        )}
      </section>

      <TftAugmentMatchSection
        onOpenModule={onOpenModule}
        onVaultMutated={() => setRefreshTick((tick) => tick + 1)}
      />

      {showHabitsCard && (
        <section
          className="surface-card"
          aria-labelledby="dashboard-habits-heading"
        >
          <div className="card-header">
            <h2 id="dashboard-habits-heading" className="card-title">
              Thói quen hôm nay
            </h2>
            <div className="card-header-meta">
              <span
                className="phase-tag"
                aria-label={`${completedHabitCount} trên ${todayHabits.length} thói quen đã hoàn thành`}
              >
                {completedHabitCount}/{todayHabits.length}
              </span>
              <button
                type="button"
                className="dashboard-link-btn dashboard-header-link"
                onClick={() => onOpenModule('habits')}
              >
                Quản lý →
              </button>
            </div>
          </div>
          {visibleHabits.length > 0 && (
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
                        disabled={isUpdatingHabit || isUndoing}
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
          )}
          {renderUndoBanner('habit')}
          {habitActionError && (
            <div className="vault-error-banner" role="alert">
              {habitActionError}
            </div>
          )}
          {habitLoadError && (
            <div className="vault-error-banner home-sync-banner" role="alert">
              <span>{habitLoadError}</span>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => void handleRetrySync()}
                disabled={isRetryingSync}
              >
                {isRetryingSync ? 'Đang tải…' : 'Tải lại trạng thái'}
              </button>
            </div>
          )}
          {habitSyncWarning && (
            <div className="vault-warning-box home-sync-banner" role="status">
              <span>{habitSyncWarning}</span>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => void handleRetrySync()}
                disabled={isRetryingSync}
              >
                {isRetryingSync ? 'Đang tải…' : 'Tải lại trạng thái'}
              </button>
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

      {calendarConnected &&
        todayEvents.length > 0 &&
        selectedWeekDateKey !== todayKey && (
        <section
          className="surface-card"
          aria-labelledby="dashboard-calendar-heading"
        >
          <div className="card-header">
            <h2 id="dashboard-calendar-heading" className="card-title">
              Lịch hôm nay
            </h2>
            <div className="card-header-meta">
              <span className="phase-tag">{todayEvents.length} sự kiện</span>
              <button
                type="button"
                className="dashboard-link-btn dashboard-header-link"
                onClick={() => onOpenModule('calendar')}
              >
                Quản lý →
              </button>
            </div>
          </div>
          {calendarNeedsUpdate && (
            <p className="vault-info-banner" role="status">
              Đang hiển thị lịch đã lưu cục bộ
              {calendarLastSyncedAt && !Number.isNaN(Date.parse(calendarLastSyncedAt))
                ? ` lúc ${new Intl.DateTimeFormat('vi-VN', {
                    hour: '2-digit',
                    minute: '2-digit',
                    day: '2-digit',
                    month: '2-digit',
                  }).format(new Date(calendarLastSyncedAt))}`
                : ''}
              ; chưa đồng bộ mới. Mở Google Calendar trong Cài đặt để cập nhật.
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

      {showTasksCard && (
        <section
          className="surface-card"
          aria-labelledby="dashboard-tasks-heading"
        >
          <div className="card-header">
            <h2 id="dashboard-tasks-heading" className="card-title">
              Việc đến hạn
            </h2>
            <div className="card-header-meta">
              <span className="phase-tag">{dueTasks.length} việc</span>
              <button
                type="button"
                className="dashboard-link-btn dashboard-header-link"
                onClick={() => onOpenModule('tasks')}
              >
                Quản lý →
              </button>
            </div>
          </div>
          {visibleTasks.length > 0 && (
            <ul className="task-list">
              {visibleTasks.map((task) => {
                const isOverdue = Boolean(task.dueDate && task.dueDate < todayKey)
                return (
                  <li key={task.id} className="task-item task-item-compact home-task-focus-row">
                    <label className="task-check-row dashboard-task-check">
                      <input
                        className="task-checkbox"
                        type="checkbox"
                        checked={task.completed}
                        onChange={() => void toggleTaskCompleted(task)}
                        disabled={isUpdatingTask || isUndoing}
                      />
                      <span className="task-title">{task.title}</span>
                      {isOverdue && task.dueDate && (
                        <span className="task-due task-due-overdue">
                          Quá hạn {formatShortDueDate(task.dueDate)}
                        </span>
                      )}
                    </label>
                    {focusTimer && !task.completed && (
                      <button
                        type="button"
                        className="task-focus-mini-btn"
                        onClick={() =>
                          focusTimer.openFocusForTarget({
                            target: createFocusTargetFromTask({
                              task,
                              envelopeUpdatedAt: taskEnvelopeVersions[task.id],
                            }),
                            minutes: 25,
                          })
                        }
                        aria-label={`Tập trung cho việc "${task.title}"`}
                        title="Mở bộ đếm tập trung 25p"
                      >
                        ⏱
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {renderUndoBanner('task')}
          {taskActionError && (
            <div className="vault-error-banner" role="alert">
              {taskActionError}
            </div>
          )}
          {taskLoadError && (
            <div className="vault-error-banner home-sync-banner" role="alert">
              <span>{taskLoadError}</span>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => void handleRetrySync()}
                disabled={isRetryingSync}
              >
                {isRetryingSync ? 'Đang tải…' : 'Tải lại trạng thái'}
              </button>
            </div>
          )}
          {taskSyncWarning && (
            <div className="vault-warning-box home-sync-banner" role="status">
              <span>{taskSyncWarning}</span>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => void handleRetrySync()}
                disabled={isRetryingSync}
              >
                {isRetryingSync ? 'Đang tải…' : 'Tải lại trạng thái'}
              </button>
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
            <div className="card-header-meta">
              <span className="phase-tag">
                {totalMilestones > 0
                  ? `${goals.length} mục tiêu · ${milestonePercent}%`
                  : `${goals.length} mục tiêu`}
              </span>
              <button
                type="button"
                className="dashboard-link-btn dashboard-header-link"
                onClick={() => onOpenModule('goals')}
              >
                Quản lý →
              </button>
            </div>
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
        </section>
      )}
    </>
  )
}

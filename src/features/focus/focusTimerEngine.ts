/**
 * tbe / MyLife – Personal OS | Pure Wall-Clock TFT Focus Timer / Pomodoro Engine
 *
 * Thuần tính toán (pure, deterministic, zero DOM/storage side-effects):
 * - Dựa vào mốc thời gian thực `endAtMs` thay vì trừ 1 mỗi giây nên không bị lệch giờ
 *   khi người dùng chuyển tab, khóa màn hình iPhone hoặc thu nhỏ thành mini-pill.
 * - KHÔNG tự cộng XP hay tự hoàn thành Lõi/Task — chỉ chuyển sang trạng thái `completed`
 *   để người dùng chủ động xác nhận qua Deterministic XP Engine.
 */

import type { Quest, QuestCategory } from '../../domain/quest'
import type { TaskItem } from '../../types/models'
import type { AugmentStageCode, QuestAugmentTier } from '../quest/questAugmentService'

export const FOCUS_TIMER_PRESETS = [25, 45, 60] as const
export const DEFAULT_FOCUS_MINUTES = 25
export const MIN_FOCUS_MINUTES = 1
export const MAX_FOCUS_MINUTES = 180

export type FocusTimerStatus = 'idle' | 'running' | 'paused' | 'completed'
export type FocusTargetKind = 'quest' | 'task' | 'study'

export interface FocusTimerTarget {
  readonly kind: FocusTargetKind
  readonly id?: string
  readonly title: string
  readonly category: QuestCategory
  readonly subject?: string
  readonly stageCode?: AugmentStageCode
  readonly tier?: QuestAugmentTier
  readonly xpReward?: number
  /** Giữ nguyên bản thể trong RAM phiên đã mở khóa, tuyệt đối không lưu localStorage */
  readonly quest?: Quest
  readonly task?: TaskItem
  readonly taskEnvelopeUpdatedAt?: string
}

export interface FocusTimerState {
  readonly status: FocusTimerStatus
  readonly plannedMinutes: number
  readonly totalDurationMs: number
  readonly remainingMs: number
  readonly endAtMs: number | null
  readonly startedAtMs: number | null
  readonly completedAtMs: number | null
  readonly target: FocusTimerTarget
  readonly overlayOpen: boolean
  readonly completionHandled: boolean
}

export const DEFAULT_STUDY_FOCUS_TARGET: FocusTimerTarget = {
  kind: 'study',
  title: 'Phiên tập trung sâu',
  category: 'study',
  subject: 'Học tập',
}

export function clampFocusMinutes(minutes: number | undefined | null): number {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes)) {
    return DEFAULT_FOCUS_MINUTES
  }
  return Math.min(MAX_FOCUS_MINUTES, Math.max(MIN_FOCUS_MINUTES, Math.round(minutes)))
}

export function suggestFocusMinutesForQuest(quest: Quest): number {
  if (
    typeof quest.estMinutes === 'number' &&
    Number.isFinite(quest.estMinutes) &&
    quest.estMinutes >= 5 &&
    quest.estMinutes <= 120
  ) {
    return Math.round(quest.estMinutes)
  }
  return DEFAULT_FOCUS_MINUTES
}

export function createFocusTargetFromQuest(params: {
  quest: Quest
  stageCode?: AugmentStageCode
  tier?: QuestAugmentTier
}): FocusTimerTarget {
  return {
    kind: 'quest',
    id: params.quest.id,
    title: params.quest.title,
    category: params.quest.category,
    stageCode: params.stageCode,
    tier: params.tier,
    xpReward: params.quest.reward.xpReward,
    quest: params.quest,
  }
}

export function createFocusTargetFromTask(params: {
  task: TaskItem
  envelopeUpdatedAt?: string
}): FocusTimerTarget {
  return {
    kind: 'task',
    id: params.task.id,
    title: params.task.title,
    category: 'life',
    task: params.task,
    taskEnvelopeUpdatedAt: params.envelopeUpdatedAt,
  }
}

export function createIdleFocusTimerState(params?: {
  target?: FocusTimerTarget
  minutes?: number
  overlayOpen?: boolean
}): FocusTimerState {
  const plannedMinutes = clampFocusMinutes(params?.minutes)
  const totalDurationMs = plannedMinutes * 60_000
  return {
    status: 'idle',
    plannedMinutes,
    totalDurationMs,
    remainingMs: totalDurationMs,
    endAtMs: null,
    startedAtMs: null,
    completedAtMs: null,
    target: params?.target ?? DEFAULT_STUDY_FOCUS_TARGET,
    overlayOpen: params?.overlayOpen ?? false,
    completionHandled: false,
  }
}

export function getRemainingFocusMs(
  state: FocusTimerState,
  nowMs: number
): number {
  if (state.status === 'completed') return 0
  if (state.status === 'running' && state.endAtMs !== null) {
    return Math.max(0, state.endAtMs - nowMs)
  }
  return Math.max(0, state.remainingMs)
}

export function getFocusProgressRatio(
  state: FocusTimerState,
  nowMs: number
): number {
  if (state.totalDurationMs <= 0) return 0
  const remaining = getRemainingFocusMs(state, nowMs)
  const ratio = (state.totalDurationMs - remaining) / state.totalDurationMs
  return Math.min(1, Math.max(0, ratio))
}

export function getElapsedFocusMinutes(
  state: FocusTimerState,
  nowMs: number
): number {
  const remaining = getRemainingFocusMs(state, nowMs)
  const elapsedMs = Math.max(0, state.totalDurationMs - remaining)
  const minutes = Math.round(elapsedMs / 60_000)
  return Math.max(1, minutes || state.plannedMinutes)
}

export function formatFocusCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function startFocusTimer(
  state: FocusTimerState,
  nowMs: number
): FocusTimerState {
  const baseRemaining =
    state.status === 'completed' || state.remainingMs <= 0
      ? state.totalDurationMs
      : state.remainingMs
  return {
    ...state,
    status: 'running',
    remainingMs: baseRemaining,
    endAtMs: nowMs + baseRemaining,
    startedAtMs: state.startedAtMs ?? nowMs,
    completedAtMs: null,
    completionHandled: false,
  }
}

export function pauseFocusTimer(
  state: FocusTimerState,
  nowMs: number
): FocusTimerState {
  if (state.status !== 'running') return state
  const remaining = getRemainingFocusMs(state, nowMs)
  if (remaining <= 0) {
    return {
      ...state,
      status: 'completed',
      remainingMs: 0,
      endAtMs: null,
      completedAtMs: nowMs,
      overlayOpen: true,
    }
  }
  return {
    ...state,
    status: 'paused',
    remainingMs: remaining,
    endAtMs: null,
  }
}

export function resetFocusTimer(
  state: FocusTimerState,
  nextMinutes?: number
): FocusTimerState {
  const plannedMinutes = clampFocusMinutes(nextMinutes ?? state.plannedMinutes)
  const totalDurationMs = plannedMinutes * 60_000
  return {
    ...state,
    status: 'idle',
    plannedMinutes,
    totalDurationMs,
    remainingMs: totalDurationMs,
    endAtMs: null,
    startedAtMs: null,
    completedAtMs: null,
    completionHandled: false,
  }
}

export function tickFocusTimer(
  state: FocusTimerState,
  nowMs: number
): { readonly nextState: FocusTimerState; readonly justCompleted: boolean } {
  if (state.status !== 'running' || state.endAtMs === null) {
    return { nextState: state, justCompleted: false }
  }
  if (nowMs >= state.endAtMs) {
    return {
      nextState: {
        ...state,
        status: 'completed',
        remainingMs: 0,
        endAtMs: null,
        completedAtMs: nowMs,
        overlayOpen: true,
      },
      justCompleted: true,
    }
  }
  return { nextState: state, justCompleted: false }
}

/**
 * Hiển thị mini-pill nổi trên nút AI khi có phiên đang chạy, tạm dừng hoặc vừa xong
 * mà người dùng đang thu nhỏ cửa sổ đồng hồ.
 */
export function shouldShowFocusMiniPill(state: FocusTimerState): boolean {
  return !state.overlayOpen && state.status !== 'idle'
}

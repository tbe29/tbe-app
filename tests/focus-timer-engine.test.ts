import { describe, expect, it } from 'vitest'
import {
  clampFocusMinutes,
  createFocusTargetFromQuest,
  createFocusTargetFromTask,
  createIdleFocusTimerState,
  FOCUS_TIMER_PRESETS,
  formatFocusCountdown,
  getElapsedFocusMinutes,
  getFocusProgressRatio,
  getRemainingFocusMs,
  pauseFocusTimer,
  resetFocusTimer,
  shouldShowFocusMiniPill,
  startFocusTimer,
  suggestFocusMinutesForQuest,
  tickFocusTimer,
} from '../src/features/focus/focusTimerEngine'
import type { Quest } from '../src/domain/quest'
import type { TaskItem } from '../src/types/models'

describe('TFT Focus Timer / Pomodoro Wall-Clock Engine', () => {
  it('chuẩn hóa preset 25/45/60 phút và định dạng đồng hồ chính xác theo ceiling', () => {
    expect(FOCUS_TIMER_PRESETS).toEqual([25, 45, 60])
    expect(clampFocusMinutes(undefined)).toBe(25)
    expect(clampFocusMinutes(0)).toBe(1)
    expect(clampFocusMinutes(500)).toBe(180)
    expect(clampFocusMinutes(45)).toBe(45)

    expect(formatFocusCountdown(25 * 60_000)).toBe('25:00')
    expect(formatFocusCountdown(25 * 60_000 - 100)).toBe('25:00')
    expect(formatFocusCountdown(25 * 60_000 - 1001)).toBe('24:59')
    expect(formatFocusCountdown(60 * 60_000)).toBe('01:00:00')
    expect(formatFocusCountdown(0)).toBe('00:00')
  })

  it('đếm chuẩn theo mốc thời gian thực (wall-clock), chịu được khóa màn hình iPhone và tạm dừng/tiếp tục', () => {
    const t0 = 1_700_000_000_000
    const idle = createIdleFocusTimerState({ minutes: 25, overlayOpen: true })
    expect(shouldShowFocusMiniPill(idle)).toBe(false)

    // Bắt đầu đếm 25 phút
    const running = startFocusTimer(idle, t0)
    expect(running.status).toBe('running')
    expect(running.endAtMs).toBe(t0 + 25 * 60_000)

    // Sau 10 phút màn hình bị khóa rồi mở lại -> còn đúng 15:00
    const after10m = t0 + 10 * 60_000
    expect(getRemainingFocusMs(running, after10m)).toBe(15 * 60_000)
    expect(getFocusProgressRatio(running, after10m)).toBeCloseTo(0.4, 3)

    // Thu nhỏ cửa sổ -> hiện mini-pill nổi trên nút AI
    const minimized = { ...running, overlayOpen: false }
    expect(shouldShowFocusMiniPill(minimized)).toBe(true)

    // Tạm dừng ở phút thứ 10 -> khóa remaining = 15 phút
    const paused = pauseFocusTimer(minimized, after10m)
    expect(paused.status).toBe('paused')
    expect(paused.remainingMs).toBe(15 * 60_000)
    expect(paused.endAtMs).toBeNull()
    expect(shouldShowFocusMiniPill(paused)).toBe(true)

    // Nghỉ 30 phút rồi tiếp tục -> vẫn còn nguyên 15 phút
    const resumedAt = after10m + 30 * 60_000
    const resumed = startFocusTimer(paused, resumedAt)
    expect(resumed.status).toBe('running')
    expect(resumed.endAtMs).toBe(resumedAt + 15 * 60_000)

    // Tick đúng lúc hết giờ -> tự bung overlay xác nhận & báo justCompleted = true
    const doneTick = tickFocusTimer(resumed, resumedAt + 15 * 60_000 + 20)
    expect(doneTick.justCompleted).toBe(true)
    expect(doneTick.nextState.status).toBe('completed')
    expect(doneTick.nextState.remainingMs).toBe(0)
    expect(doneTick.nextState.overlayOpen).toBe(true)
    expect(getElapsedFocusMinutes(doneTick.nextState, resumedAt + 15 * 60_000)).toBe(25)

    // Tick lặp sau khi đã completed -> không báo justCompleted lần hai (chống kêu chuông lặp)
    const repeatTick = tickFocusTimer(doneTick.nextState, resumedAt + 16 * 60_000)
    expect(repeatTick.justCompleted).toBe(false)
  })

  it('gợi ý đúng thời lượng từ Lõi Quest hoặc Task và hỗ trợ đặt lại sạch sẽ', () => {
    const sampleQuest = {
      id: 'quest_1',
      title: 'Phiên học tập trung 45p',
      category: 'study',
      estMinutes: 45,
      reward: { xpReward: 75 },
    } as unknown as Quest
    expect(suggestFocusMinutesForQuest(sampleQuest)).toBe(45)
    const questTarget = createFocusTargetFromQuest({
      quest: sampleQuest,
      stageCode: '2-1',
      tier: 'gold',
    })
    expect(questTarget.kind).toBe('quest')
    expect(questTarget.xpReward).toBe(75)

    const sampleTask: TaskItem = {
      id: 'task_1',
      title: 'Dọn bàn học',
      completed: false,
      priority: 'medium',
      tags: [],
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
    }
    const taskTarget = createFocusTargetFromTask({
      task: sampleTask,
      envelopeUpdatedAt: '2026-12-24T00:00:00.000Z',
    })
    expect(taskTarget.kind).toBe('task')
    expect(taskTarget.category).toBe('life')

    const s1 = startFocusTimer(
      createIdleFocusTimerState({ target: questTarget, minutes: 45 }),
      1000
    )
    const reset = resetFocusTimer(s1, 60)
    expect(reset.status).toBe('idle')
    expect(reset.plannedMinutes).toBe(60)
    expect(reset.remainingMs).toBe(60 * 60_000)
    expect(reset.endAtMs).toBeNull()
  })
})

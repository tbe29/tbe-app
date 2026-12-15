/**
 * Guarded Home Undo orchestration (Phase 6.5 – 6.9).
 * Implements Immediate Persist + Guarded Reverse Mutation with repository CAS:
 * - Never writes without verifying Vault key, generation, record existence, updatedAt, and envelope version.
 * - Never recreates deleted records or overwrites newer edits.
 * - For Habits, toggles only the targeted dateKey on the latest decrypted record.
 */

import { assertValidUnlockedVaultKey } from '../services/backup/backupService'
import type { VaultRepository } from '../services/storage/vaultRepository'
import { validateHabitItem, validateTaskItem } from '../services/validation/validators'
import type { HabitItem, TaskItem, VaultMetadata } from '../types/models'
import { toggleHabitDate } from './habitService'
import { HomeUndoRejectedError, MutationConflictError } from './mutationGuard'
import { sortTasks, updateTask } from './taskService'

export const HOME_UNDO_TIMEOUT_MS = 7000

export interface SessionScoped<T> {
  value: T
  vaultKey: CryptoKey
  generation: number
}

export function readSessionScoped<T>(
  scoped: SessionScoped<T> | null,
  vaultKey: CryptoKey | null,
  generation: number | undefined
): T | null {
  if (!scoped || !vaultKey || typeof generation !== 'number') return null
  if (scoped.vaultKey !== vaultKey || scoped.generation !== generation) return null
  return scoped.value
}

export type HomeUndoPayload =
  | {
      kind: 'task'
      id: string
      title: string
      previousCompleted: boolean
      nextCompleted: boolean
      expectedUpdatedAt: string
      expectedEnvelopeUpdatedAt?: string
      expectedGeneration: number
    }
  | {
      kind: 'habit'
      id: string
      title: string
      dateKey: string
      previousDoneOnDate: boolean
      nextDoneOnDate: boolean
      expectedUpdatedAt: string
      expectedEnvelopeUpdatedAt?: string
      expectedGeneration: number
    }

export type HomeUndoResult =
  | {
      kind: 'task'
      task: TaskItem
      vaultMeta: VaultMetadata
      envelopeUpdatedAt: string
    }
  | {
      kind: 'habit'
      habit: HabitItem
      vaultMeta: VaultMetadata
      envelopeUpdatedAt: string
    }

export function formatHomeUndoMessage(undo: HomeUndoPayload): string {
  if (undo.kind === 'task') {
    return undo.nextCompleted
      ? `Đã hoàn thành “${undo.title}”.`
      : `Đã đánh dấu chưa xong “${undo.title}”.`
  }
  return undo.nextDoneOnDate
    ? `Đã hoàn thành hôm nay: “${undo.title}”.`
    : `Đã bỏ đánh dấu hôm nay: “${undo.title}”.`
}

export function applySavedTaskToDueList(
  currentDueTasks: TaskItem[],
  savedTask: TaskItem,
  todayKey: string
): TaskItem[] {
  const withoutTarget = currentDueTasks.filter((item) => item.id !== savedTask.id)
  const shouldAppearInDueList =
    !savedTask.completed &&
    Boolean(savedTask.dueDate) &&
    savedTask.dueDate! <= todayKey
  if (!shouldAppearInDueList) {
    return withoutTarget
  }
  return sortTasks([...withoutTarget, savedTask])
}

export function applySavedHabitToTodayList(
  currentTodayHabits: HabitItem[],
  savedHabit: HabitItem,
  todayWeekday: number
): HabitItem[] {
  const withoutTarget = currentTodayHabits.filter((item) => item.id !== savedHabit.id)
  if (!savedHabit.activeDays.includes(todayWeekday)) {
    return withoutTarget
  }
  return [...withoutTarget, savedHabit].sort((a, b) =>
    a.title.localeCompare(b.title, 'vi')
  )
}

export async function executeHomeUndo(params: {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  currentGeneration: number | null | undefined
  undo: HomeUndoPayload
}): Promise<HomeUndoResult> {
  try {
    assertValidUnlockedVaultKey(params.vaultKey)
  } catch {
    throw new HomeUndoRejectedError(
      'Phiên Vault đã khóa hoặc thay đổi, không thể hoàn tác.'
    )
  }

  if (
    typeof params.currentGeneration !== 'number' ||
    params.currentGeneration !== params.undo.expectedGeneration
  ) {
    throw new HomeUndoRejectedError(
      'Không thể hoàn tác vì dữ liệu Vault đã chuyển sang phiên bản khác.'
    )
  }

  const latestMeta = await params.repository.getVaultMetadata()
  if (!latestMeta || latestMeta.activeGeneration !== params.undo.expectedGeneration) {
    throw new HomeUndoRejectedError(
      'Không thể hoàn tác vì dữ liệu Vault đã chuyển sang phiên bản khác.'
    )
  }

  if (params.undo.kind === 'task') {
    const record = await params.repository.getDecryptedRecordById<TaskItem>(
      params.vaultKey,
      params.undo.id
    )
    if (!record || record.metadata.module !== 'tasks') {
      throw new HomeUndoRejectedError(
        'Không thể hoàn tác vì công việc này không còn tồn tại.'
      )
    }
    validateTaskItem(record.data)
    if (
      record.data.updatedAt !== params.undo.expectedUpdatedAt ||
      (params.undo.expectedEnvelopeUpdatedAt !== undefined &&
        record.metadata.updatedAt !== params.undo.expectedEnvelopeUpdatedAt) ||
      record.data.completed !== params.undo.nextCompleted
    ) {
      throw new HomeUndoRejectedError(
        'Không thể hoàn tác vì công việc đã được thay đổi ở nơi khác.'
      )
    }

    try {
      const updated = await updateTask({
        vaultKey: params.vaultKey,
        repository: params.repository,
        id: params.undo.id,
        completed: params.undo.previousCompleted,
        expectedUpdatedAt: params.undo.expectedUpdatedAt,
        expectedEnvelopeUpdatedAt:
          params.undo.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
        expectedGeneration: params.undo.expectedGeneration,
      })
      return {
        kind: 'task',
        task: updated.task,
        vaultMeta: updated.vaultMeta,
        envelopeUpdatedAt: updated.envelopeUpdatedAt,
      }
    } catch (err) {
      if (err instanceof MutationConflictError) {
        throw new HomeUndoRejectedError(
          err.message.includes('phiên bản Vault')
            ? 'Không thể hoàn tác vì dữ liệu Vault đã chuyển sang phiên bản khác.'
            : 'Không thể hoàn tác vì công việc vừa được thay đổi ở nơi khác.'
        )
      }
      throw err
    }
  }

  const record = await params.repository.getDecryptedRecordById<HabitItem>(
    params.vaultKey,
    params.undo.id
  )
  if (!record || record.metadata.module !== 'habits') {
    throw new HomeUndoRejectedError(
      'Không thể hoàn tác vì thói quen này không còn tồn tại.'
    )
  }
  validateHabitItem(record.data)
  if (
    record.data.updatedAt !== params.undo.expectedUpdatedAt ||
    (params.undo.expectedEnvelopeUpdatedAt !== undefined &&
      record.metadata.updatedAt !== params.undo.expectedEnvelopeUpdatedAt) ||
    record.data.completedDates.includes(params.undo.dateKey) !==
      params.undo.nextDoneOnDate
  ) {
    throw new HomeUndoRejectedError(
      'Không thể hoàn tác vì thói quen đã được thay đổi ở nơi khác.'
    )
  }

  try {
    const updated = await toggleHabitDate({
      vaultKey: params.vaultKey,
      repository: params.repository,
      habitId: params.undo.id,
      dateKey: params.undo.dateKey,
      targetCompleted: params.undo.previousDoneOnDate,
      expectedUpdatedAt: params.undo.expectedUpdatedAt,
      expectedEnvelopeUpdatedAt:
        params.undo.expectedEnvelopeUpdatedAt ?? record.metadata.updatedAt,
      expectedGeneration: params.undo.expectedGeneration,
    })
    return {
      kind: 'habit',
      habit: updated.habit,
      vaultMeta: updated.vaultMeta,
      envelopeUpdatedAt: updated.envelopeUpdatedAt,
    }
  } catch (err) {
    if (err instanceof MutationConflictError) {
      throw new HomeUndoRejectedError(
        err.message.includes('phiên bản Vault')
          ? 'Không thể hoàn tác vì dữ liệu Vault đã chuyển sang phiên bản khác.'
          : 'Không thể hoàn tác vì thói quen vừa được thay đổi ở nơi khác.'
      )
    }
    throw err
  }
}

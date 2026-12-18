import { listGoalsWithEnvelopeMeta } from '../../features/goalService'
import { listHabitsWithEnvelopeMeta } from '../../features/habitService'
import { loadPersonalProfile } from '../../features/settings/profileService'
import { listStudyNotesWithEnvelopeMeta } from '../../features/studyNoteService'
import { listTasksWithEnvelopeMeta } from '../../features/taskService'
import { assertValidUnlockedVaultKey } from '../backup/backupService'
import type { VaultRepository } from '../storage/vaultRepository'
import { AI_CLOUD_WORKSPACE_ENABLED } from './featureFlag'
import type {
  AllowedAiScopeKey,
  PushSyncEnvelope,
  StudyNoteProjectionItem,
  SyncTombstoneItem,
} from './syncTypes'

const VALID_SCOPES: ReadonlySet<string> = new Set([
  'profile',
  'calendar',
  'tasks',
  'goals',
  'habits',
  'study_notes',
  'tft',
  'progress',
  'memory',
])

export class ProjectionPolicyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectionPolicyError'
  }
}

function normalizeSubjectId(subject?: string): { subjectId: string; subjectName: string } {
  const clean = typeof subject === 'string' && subject.trim().length > 0 ? subject.trim() : 'Chung'
  const slug = clean
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return {
    subjectId: `sub_${slug || 'general'}`,
    subjectName: clean,
  }
}

export interface BuildProjectionParams {
  vaultKey: CryptoKey | null | undefined
  repository: VaultRepository
  deviceId: string
  syncEpoch: number
  timezone?: string
  snapshotDate?: string
  grantedScopes: ReadonlyArray<string>
  studyNoteContentOptInIds?: ReadonlyArray<string>
  tombstones?: ReadonlyArray<SyncTombstoneItem>
  syntheticOnlyFixture: true
  allowWhenFeatureFlagOff?: boolean
}

export async function buildLocalProjectionEnvelope(
  params: BuildProjectionParams
): Promise<PushSyncEnvelope> {
  const allowTestBypassFlag = import.meta.env.MODE === 'test' && params.allowWhenFeatureFlagOff === true
  if (!AI_CLOUD_WORKSPACE_ENABLED && !allowTestBypassFlag) {
    throw new ProjectionPolicyError('Cloud Workspace feature flag đang tắt.')
  }
  if (params.syntheticOnlyFixture !== true) {
    throw new ProjectionPolicyError('Phase AI-2.1 chỉ cho phép projection từ synthetic fixture.')
  }
  assertValidUnlockedVaultKey(params.vaultKey)

  const vaultMeta = await params.repository.getVaultMetadata()
  if (!vaultMeta) {
    throw new ProjectionPolicyError('Vault chưa được khởi tạo.')
  }

  const normalizedScopes: AllowedAiScopeKey[] = []
  for (const rawScope of params.grantedScopes) {
    const clean = rawScope.trim().toLowerCase()
    if (clean === 'finance' || clean === 'journal') {
      throw new ProjectionPolicyError(
        `Phạm vi "${rawScope}" bị khóa vĩnh viễn, tuyệt đối không đưa vào ProjectionBuilder.`
      )
    }
    if (!VALID_SCOPES.has(clean)) {
      throw new ProjectionPolicyError(`Phạm vi "${rawScope}" không hợp lệ.`)
    }
    if (!normalizedScopes.includes(clean as AllowedAiScopeKey)) {
      normalizedScopes.push(clean as AllowedAiScopeKey)
    }
  }

  const scopeSet = new Set<AllowedAiScopeKey>(normalizedScopes)
  const optInNoteSet = new Set(params.studyNoteContentOptInIds ?? [])

  const focusGoals: string[] = []
  const goalProgressPct: Record<string, number> = {}
  if (scopeSet.has('goals') || scopeSet.has('progress')) {
    const { goals } = await listGoalsWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    })
    for (const g of goals.slice(0, 15)) {
      if (scopeSet.has('goals')) {
        focusGoals.push(g.title)
      }
      if (scopeSet.has('progress')) {
        const done = g.milestones.filter((m) => m.completed).length
        const pct = g.milestones.length > 0 ? Math.round((done / g.milestones.length) * 100) : 0
        goalProgressPct[g.id] = pct
      }
    }
  }

  let taskRefs: PushSyncEnvelope['taskRefs'] = []
  let tasksCompleted7d = 0
  if (scopeSet.has('tasks') || scopeSet.has('progress')) {
    const { tasks } = await listTasksWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    })
    tasksCompleted7d = tasks.filter((t) => t.completed).length
    if (scopeSet.has('tasks')) {
      taskRefs = tasks.slice(0, 25).map((t) => ({
        localId: t.id,
        title: t.title,
        ...(t.dueDate ? { dueDate: t.dueDate } : {}),
        completed: t.completed,
        updatedAt: t.updatedAt,
      }))
    }
  }

  const habitCompletionRates: Record<string, number> = {}
  if (scopeSet.has('habits') || scopeSet.has('progress')) {
    const { habits } = await listHabitsWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    })
    for (const h of habits.slice(0, 20)) {
      habitCompletionRates[h.id] = Math.min(1, Number((h.completedDates.length / 7).toFixed(2)))
    }
  }

  const studySubjectsSet = new Set<string>()
  const studyNotes: StudyNoteProjectionItem[] = []
  if (scopeSet.has('study_notes')) {
    const { notes } = await listStudyNotesWithEnvelopeMeta({
      vaultKey: params.vaultKey,
      repository: params.repository,
    })
    for (const note of notes.slice(0, 25)) {
      const { subjectId, subjectName } = normalizeSubjectId(note.subject)
      studySubjectsSet.add(subjectName)
      const isOptIn = optInNoteSet.has(note.id)
      // Strict default: metadata ONLY (subjectId, subjectName, noteTitle). Content excluded unless opt-in per note!
      studyNotes.push({
        noteId: note.id,
        subjectId,
        subjectName,
        noteTitle: note.title,
        contentOptIn: isOptIn,
        ...(isOptIn ? { content: note.content } : {}),
        sourceUpdatedAt: note.updatedAt,
      })
    }
  }

  const constraints: string[] = []
  if (scopeSet.has('profile')) {
    const profile = await loadPersonalProfile(params.repository, params.vaultKey)
    if (profile?.displayName) {
      // Never include avatarDataUrl; only harmless display label metadata if needed
      constraints.push(`alias:${profile.displayName.slice(0, 32)}`)
    }
  }

  const snapshotDate = params.snapshotDate ?? new Date().toISOString().slice(0, 10)
  const timezone = params.timezone ?? 'Asia/Ho_Chi_Minh'

  return {
    schemaVersion: 1,
    synthetic: true,
    deviceId: params.deviceId,
    syncEpoch: params.syncEpoch,
    vaultGeneration: vaultMeta.activeGeneration,
    sourceRevision: vaultMeta.currentRevision,
    idempotencyKey: `sync_${params.deviceId}_g${vaultMeta.activeGeneration}_r${vaultMeta.currentRevision}`,
    timezone,
    grantedScopes: normalizedScopes,
    contextProfile: {
      focusGoals,
      studySubjects: Array.from(studySubjectsSet),
      tftFocusAreas: scopeSet.has('tft') ? ['Economy fundamentals'] : [],
      constraints,
    },
    ...(scopeSet.has('progress')
      ? {
          progressSnapshot: {
            snapshotDate,
            tasksCompleted7d,
            habitCompletionRates,
            goalProgressPct,
            studyMinutes7d: 0,
            tftDrillStats: {},
          },
        }
      : {}),
    taskRefs,
    studyNotes,
    tombstones: (params.tombstones ?? []).slice(0, 25),
  }
}

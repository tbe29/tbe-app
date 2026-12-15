export type AllowedAiScopeKey =
  | 'profile'
  | 'calendar'
  | 'tasks'
  | 'goals'
  | 'habits'
  | 'study_notes'
  | 'tft'
  | 'progress'
  | 'memory'

export interface StudyNoteProjectionItem {
  noteId: string
  subjectId: string
  subjectName: string
  noteTitle: string
  contentOptIn: boolean
  content?: string
  sourceUpdatedAt: string
}

export interface SyncTombstoneItem {
  entityType: 'task' | 'goal' | 'quest' | 'study_note'
  localId: string
  deletedAtLocal: string
}

export interface PushSyncEnvelope {
  schemaVersion: 1
  synthetic: true
  deviceId: string
  syncEpoch: number
  vaultGeneration: number
  sourceRevision: number
  idempotencyKey: string
  timezone: string
  grantedScopes: AllowedAiScopeKey[]
  contextProfile: {
    focusGoals: string[]
    studySubjects: string[]
    tftFocusAreas: string[]
    constraints: string[]
  }
  progressSnapshot?: {
    snapshotDate: string
    tasksCompleted7d: number
    habitCompletionRates: Record<string, number>
    goalProgressPct: Record<string, number>
    studyMinutes7d: number
    tftDrillStats: Record<string, number>
  }
  taskRefs: Array<{
    localId: string
    title: string
    dueDate?: string
    completed: boolean
    updatedAt: string
  }>
  studyNotes: StudyNoteProjectionItem[]
  tombstones: SyncTombstoneItem[]
}

export interface CloudPullQuestItem {
  questId: string
  idempotencyKey: string
  cloudSeq: number
  agentSource: string
  actionKind: 'create_quest' | 'propose_task_update'
  guardLevel: 'L1' | 'L2' | 'L3'
  targetLocalId: string | null
  expectedBaseUpdatedAt: string | null
  expectedVaultGeneration: number
  syncStatus: string
  questPayload: {
    title: string
    notes?: string
    dueDate?: string
    category: 'study' | 'tft' | 'life'
    difficulty: 'easy' | 'medium' | 'hard'
    estMinutes: number
    goalRefId?: string
    reason: string
  }
}

export interface PullApplyOutcome {
  questId: string
  outcome: 'synced' | 'conflict' | 'rejected_deleted_locally' | 'deferred_confirmation'
  localRecordId?: string
}

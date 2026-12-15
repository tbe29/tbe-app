import { decryptCloudJson, resolveKekKeyring } from '../crypto/envelopeCrypto.ts'
import type { AgentKey, GatewayEnv, WorkspaceScopeKey } from '../types.ts'
import { getActiveGrantedScopes, WorkspaceAccessError } from './workspaceStore.ts'

export interface AgentScopedAiContext {
  agentKey: AgentKey
  synthetic: true
  grantedScopes: WorkspaceScopeKey[]
  focusGoals?: string[]
  taskRefs?: Array<{ localId: string; title: string; dueDate?: string; completed: boolean }>
  studySubjects?: string[]
  studyNotes?: Array<{
    noteId: string
    subjectId: string
    subjectName: string
    noteTitle: string
    contentOptIn: boolean
    content?: string
  }>
  tftFocusAreas?: string[]
  progressSummary?: {
    snapshotDate: string
    tasksCompleted7d: number
    studyMinutes7d: number
    tftDrillStats?: Record<string, number>
  }
}

export async function buildAgentScopedAiContext(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  agentKey: AgentKey
}): Promise<AgentScopedAiContext> {
  const grants = await getActiveGrantedScopes({ db: params.db, userId: params.userId })
  const keyring = resolveKekKeyring(params.env)
  const grantedScopes = Array.from(grants.keys())

  const ctxRow = await params.db
    .prepare(
      `SELECT context_id, key_version, iv, enc_profile
       FROM context_profiles
       WHERE user_id = ?`
    )
    .bind(params.userId)
    .first<{ context_id: string; key_version: number; iv: string; enc_profile: string }>()

  let decryptedProfile: {
    focusGoals?: string[]
    studySubjects?: string[]
    tftFocusAreas?: string[]
    taskRefs?: Array<{ localId: string; title: string; dueDate?: string; completed: boolean }>
  } = {}

  if (ctxRow) {
    decryptedProfile = await decryptCloudJson<typeof decryptedProfile>({
      keyring: keyring.keysByVersion,
      envelope: { keyVersion: ctxRow.key_version, iv: ctxRow.iv, ciphertext: ctxRow.enc_profile },
      userId: params.userId,
      table: 'context_profiles',
      recordId: ctxRow.context_id,
    })
  }

  const result: AgentScopedAiContext = {
    agentKey: params.agentKey,
    synthetic: true,
    grantedScopes,
  }

  // Enforce per-agent least privilege: each agent receives ONLY scopes relevant to its role
  if (
    (params.agentKey === 'quest_master' || params.agentKey === 'life_agent' || params.agentKey === 'study_agent') &&
    grants.get('goals')?.allowSendToGemini
  ) {
    result.focusGoals = decryptedProfile.focusGoals ?? []
  }

  if ((params.agentKey === 'quest_master' || params.agentKey === 'life_agent') && grants.get('tasks')?.allowSendToGemini) {
    result.taskRefs = decryptedProfile.taskRefs ?? []
  }

  if (params.agentKey === 'study_agent' && grants.get('study_notes')?.allowSendToGemini) {
    result.studySubjects = decryptedProfile.studySubjects ?? []
    const noteRows = await params.db
      .prepare(
        `SELECT note_id, subject_id, content_opt_in, key_version, iv, enc_metadata, content_iv, enc_content
         FROM study_note_opt_ins
         WHERE user_id = ?
         ORDER BY updated_at DESC
         LIMIT 20`
      )
      .bind(params.userId)
      .all<{
        note_id: string
        subject_id: string
        content_opt_in: number
        key_version: number
        iv: string
        enc_metadata: string
        content_iv: string | null
        enc_content: string | null
      }>()

    const studyNotes: NonNullable<AgentScopedAiContext['studyNotes']> = []
    for (const row of noteRows.results ?? []) {
      const meta = await decryptCloudJson<{
        subjectId: string
        subjectName: string
        noteTitle: string
      }>({
        keyring: keyring.keysByVersion,
        envelope: { keyVersion: row.key_version, iv: row.iv, ciphertext: row.enc_metadata },
        userId: params.userId,
        table: 'study_note_opt_ins_meta',
        recordId: row.note_id,
      })

      let content: string | undefined
      if (row.content_opt_in === 1 && row.content_iv && row.enc_content) {
        const body = await decryptCloudJson<{ content?: string }>({
          keyring: keyring.keysByVersion,
          envelope: { keyVersion: row.key_version, iv: row.content_iv, ciphertext: row.enc_content },
          userId: params.userId,
          table: 'study_note_opt_ins_content',
          recordId: row.note_id,
        })
        content = body.content
      }

      studyNotes.push({
        noteId: row.note_id,
        subjectId: meta.subjectId,
        subjectName: meta.subjectName,
        noteTitle: meta.noteTitle,
        contentOptIn: row.content_opt_in === 1,
        ...(content !== undefined ? { content } : {}),
      })
    }
    result.studyNotes = studyNotes
  }

  if (params.agentKey === 'tft_agent' && grants.get('tft')?.allowSendToGemini) {
    result.tftFocusAreas = decryptedProfile.tftFocusAreas ?? []
  }

  if ((params.agentKey === 'review_agent' || params.agentKey === 'tft_agent') && grants.get('progress')?.allowSendToGemini) {
    const snap = await params.db
      .prepare(
        `SELECT snapshot_id, key_version, iv, enc_metrics
         FROM progress_snapshots
         WHERE user_id = ?
         ORDER BY snapshot_date DESC
         LIMIT 1`
      )
      .bind(params.userId)
      .first<{ snapshot_id: string; key_version: number; iv: string; enc_metrics: string }>()

    if (snap) {
      const metrics = await decryptCloudJson<{
        snapshotDate: string
        tasksCompleted7d: number
        studyMinutes7d: number
        tftDrillStats?: Record<string, number>
      }>({
        keyring: keyring.keysByVersion,
        envelope: { keyVersion: snap.key_version, iv: snap.iv, ciphertext: snap.enc_metrics },
        userId: params.userId,
        table: 'progress_snapshots',
        recordId: snap.snapshot_id,
      })
      result.progressSummary = {
        snapshotDate: metrics.snapshotDate,
        tasksCompleted7d: metrics.tasksCompleted7d,
        studyMinutes7d: metrics.studyMinutes7d,
        ...(params.agentKey === 'tft_agent' && metrics.tftDrillStats
          ? { tftDrillStats: metrics.tftDrillStats }
          : {}),
      }
    }
  }

  return result
}

export function assertContextContainsNoFinanceOrJournal(ctx: unknown): void {
  const json = JSON.stringify(ctx).toLowerCase()
  if (
    json.includes('financemodelversion') ||
    json.includes('livingopeningbalance') ||
    json.includes('savingsopeningbalance') ||
    json.includes('journalentry')
  ) {
    throw new WorkspaceAccessError(
      403,
      'PROTECTED_MODULE_FORBIDDEN',
      'AI Context Builder phát hiện dữ liệu Finance/Journal bị cấm.'
    )
  }
}

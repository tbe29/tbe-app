import { resolveEffectiveOwnerPrincipalForUser } from '../auth/ownerPrincipal.ts'
import { getDateAndMonthInTimezone } from '../cost/costGovernor.ts'
import {
  decryptCloudJson,
  encryptCloudJson,
  resolveKekKeyring,
} from '../crypto/envelopeCrypto.ts'
import type { GatewayEnv, WorkspaceScopeKey } from '../types.ts'
import { assertNoForbiddenRealDataKeys, isPlainObject } from '../validation/requestSchemas.ts'

export const ALLOWED_WORKSPACE_SCOPES: ReadonlySet<WorkspaceScopeKey> = new Set([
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

export class WorkspaceAccessError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'WorkspaceAccessError'
    this.status = status
    this.code = code
  }
}

export interface PermissionGrantInput {
  scopeKey: string
  granted: boolean
  allowSendToGemini: boolean
}

export interface StudyNoteProjectionPayload {
  noteId: string
  subjectId: string
  subjectName: string
  noteTitle: string
  contentOptIn: boolean
  content?: string
  sourceUpdatedAt: string
}

export interface PushSyncEnvelopePayload {
  schemaVersion: 1
  synthetic: true
  deviceId: string
  syncEpoch: number
  vaultGeneration: number
  sourceRevision: number
  idempotencyKey: string
  timezone: string
  grantedScopes: string[]
  contextProfile?: {
    focusGoals?: string[]
    studySubjects?: string[]
    tftFocusAreas?: string[]
    dailyStudyWindow?: { start: string; end: string }
    constraints?: string[]
  }
  progressSnapshot?: {
    snapshotDate: string
    tasksCompleted7d: number
    habitCompletionRates: Record<string, number>
    goalProgressPct: Record<string, number>
    studyMinutes7d: number
    tftDrillStats: Record<string, number>
  }
  taskRefs?: Array<{
    localId: string
    title: string
    dueDate?: string
    completed: boolean
    updatedAt: string
  }>
  studyNotes?: StudyNoteProjectionPayload[]
  tombstones?: Array<{
    entityType: 'task' | 'goal' | 'quest' | 'study_note'
    localId: string
    deletedAtLocal: string
  }>
}

export interface QuestWorkspacePullItem {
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

export function assertAllowedWorkspaceScope(scope: string): WorkspaceScopeKey {
  const lowered = scope.trim().toLowerCase()
  if (lowered === 'finance' || lowered === 'journal') {
    throw new WorkspaceAccessError(
      403,
      'PROTECTED_MODULE_FORBIDDEN',
      `Phạm vi "${scope}" bị khóa cứng, cấm đồng bộ lên Cloud Workspace.`
    )
  }
  if (!ALLOWED_WORKSPACE_SCOPES.has(lowered as WorkspaceScopeKey)) {
    throw new WorkspaceAccessError(400, 'INVALID_SCOPE', `Phạm vi "${scope}" không hợp lệ.`)
  }
  return lowered as WorkspaceScopeKey
}

export async function ensureWorkspaceUserExists(params: {
  db: D1Database
  userId: string
  nowMs: number
}): Promise<void> {
  const nowIso = new Date(params.nowMs).toISOString()
  await params.db
    .prepare(
      `INSERT INTO users (user_id, status, created_at, updated_at)
       VALUES (?, 'active', ?, ?)
       ON CONFLICT(user_id) DO NOTHING`
    )
    .bind(params.userId, nowIso, nowIso)
    .run()
}

export async function setWorkspacePermissionGrants(params: {
  db: D1Database
  userId: string
  grants: PermissionGrantInput[]
  nowMs: number
}): Promise<Array<{ scopeKey: WorkspaceScopeKey; granted: boolean; allowSendToGemini: boolean }>> {
  await ensureWorkspaceUserExists({ db: params.db, userId: params.userId, nowMs: params.nowMs })
  const nowIso = new Date(params.nowMs).toISOString()
  const out: Array<{ scopeKey: WorkspaceScopeKey; granted: boolean; allowSendToGemini: boolean }> = []

  for (const grant of params.grants) {
    const scopeKey = assertAllowedWorkspaceScope(grant.scopeKey)
    const grantedInt = grant.granted ? 1 : 0
    const geminiInt = grant.granted && grant.allowSendToGemini ? 1 : 0
    await params.db
      .prepare(
        `INSERT INTO data_permission_grants (
           user_id, scope_key, granted, allow_send_to_gemini, grant_version, granted_at, revoked_at, updated_at
         ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(user_id, scope_key) DO UPDATE SET
           granted = excluded.granted,
           allow_send_to_gemini = excluded.allow_send_to_gemini,
           grant_version = data_permission_grants.grant_version + 1,
           granted_at = CASE WHEN excluded.granted = 1 THEN excluded.granted_at ELSE data_permission_grants.granted_at END,
           revoked_at = CASE WHEN excluded.granted = 0 THEN excluded.updated_at ELSE NULL END,
           updated_at = excluded.updated_at`
      )
      .bind(
        params.userId,
        scopeKey,
        grantedInt,
        geminiInt,
        grant.granted ? nowIso : null,
        grant.granted ? null : nowIso,
        nowIso
      )
      .run()
    out.push({ scopeKey, granted: grant.granted, allowSendToGemini: geminiInt === 1 })
  }
  return out
}

export async function getActiveGrantedScopes(params: {
  db: D1Database
  userId: string
}): Promise<Map<WorkspaceScopeKey, { allowSendToGemini: boolean }>> {
  const rows = await params.db
    .prepare(
      `SELECT scope_key, allow_send_to_gemini
       FROM data_permission_grants
       WHERE user_id = ? AND granted = 1 AND revoked_at IS NULL`
    )
    .bind(params.userId)
    .all<{ scope_key: WorkspaceScopeKey; allow_send_to_gemini: number }>()

  const map = new Map<WorkspaceScopeKey, { allowSendToGemini: boolean }>()
  for (const row of rows.results ?? []) {
    map.set(row.scope_key, { allowSendToGemini: row.allow_send_to_gemini === 1 })
  }
  return map
}

export async function revokePermissionScopeAndPurgeData(params: {
  db: D1Database
  userId: string
  scopeKey: string
  noteId?: string
  nowMs: number
}): Promise<{ revokedScope: WorkspaceScopeKey; noteId?: string; purgedRows: number }> {
  const scopeKey = assertAllowedWorkspaceScope(params.scopeKey)
  const nowIso = new Date(params.nowMs).toISOString()
  let purgedRows = 0

  if (scopeKey === 'study_notes' && params.noteId) {
    const res = await params.db
      .prepare(
        `UPDATE study_note_opt_ins
         SET content_opt_in = 0, content_iv = NULL, enc_content = NULL, updated_at = ?
         WHERE user_id = ? AND note_id = ?`
      )
      .bind(nowIso, params.userId, params.noteId)
      .run()
    purgedRows += Number(res.meta?.changes ?? 0)
    return { revokedScope: scopeKey, noteId: params.noteId, purgedRows }
  }

  await ensureWorkspaceUserExists({ db: params.db, userId: params.userId, nowMs: params.nowMs })
  await params.db
    .prepare(
      `INSERT INTO data_permission_grants (
         user_id, scope_key, granted, allow_send_to_gemini, grant_version, revoked_at, updated_at
       ) VALUES (?, ?, 0, 0, 1, ?, ?)
       ON CONFLICT(user_id, scope_key) DO UPDATE SET
         granted = 0,
         allow_send_to_gemini = 0,
         grant_version = data_permission_grants.grant_version + 1,
         revoked_at = excluded.revoked_at,
         updated_at = excluded.updated_at`
    )
    .bind(params.userId, scopeKey, nowIso, nowIso)
    .run()

  if (scopeKey === 'study_notes') {
    const r = await params.db
      .prepare(`DELETE FROM study_note_opt_ins WHERE user_id = ?`)
      .bind(params.userId)
      .run()
    purgedRows += Number(r.meta?.changes ?? 0)
  } else if (scopeKey === 'progress') {
    const r = await params.db
      .prepare(`DELETE FROM progress_snapshots WHERE user_id = ?`)
      .bind(params.userId)
      .run()
    purgedRows += Number(r.meta?.changes ?? 0)
  } else if (scopeKey === 'memory') {
    const r = await params.db
      .prepare(`DELETE FROM ai_memories WHERE user_id = ?`)
      .bind(params.userId)
      .run()
    purgedRows += Number(r.meta?.changes ?? 0)
  } else if (scopeKey === 'calendar') {
    const r = await params.db
      .prepare(`DELETE FROM calendar_projections WHERE user_id = ?`)
      .bind(params.userId)
      .run()
    purgedRows += Number(r.meta?.changes ?? 0)
  } else if (scopeKey === 'profile' || scopeKey === 'tasks' || scopeKey === 'goals' || scopeKey === 'habits' || scopeKey === 'tft') {
    const r = await params.db
      .prepare(`DELETE FROM context_profiles WHERE user_id = ?`)
      .bind(params.userId)
      .run()
    purgedRows += Number(r.meta?.changes ?? 0)
  }

  // Cancel pending un-started jobs immediately; for active 'claimed' jobs set cancelled_reason
  // while preserving status='claimed' so the Worker's Mid-Flight Commit Gate aborts commit cleanly and logs job_attempts.
  const cancelledJobs = await params.db
    .prepare(
      `UPDATE job_queue
       SET status = CASE
             WHEN status IN ('queued', 'retry_wait', 'deferred', 'idle', 'triggered') THEN 'cancelled'
             ELSE status
           END,
           cancelled_reason = 'scope_revoked',
           error_code = CASE
             WHEN status IN ('queued', 'retry_wait', 'deferred', 'idle', 'triggered') THEN 'PERMISSION_SCOPE_REVOKED'
             ELSE error_code
           END,
           error_message = CASE
             WHEN status IN ('queued', 'retry_wait', 'deferred', 'idle', 'triggered') THEN 'Quyền dữ liệu đã bị thu hồi.'
             ELSE error_message
           END,
           completed_at = CASE
             WHEN status IN ('queued', 'retry_wait', 'deferred', 'idle', 'triggered') THEN ?
             ELSE completed_at
           END,
           updated_at = ?
       WHERE user_id = ?
         AND (scope = ? OR (',' || scope || ',') LIKE '%,' || ? || ',%')
         AND status IN ('idle', 'triggered', 'queued', 'retry_wait', 'deferred', 'claimed', 'validating', 'gathering', 'gathering_context', 'planning', 'executing')`
    )
    .bind(nowIso, nowIso, params.userId, scopeKey, scopeKey)
    .run()
  purgedRows += Number(cancelledJobs.meta?.changes ?? 0)

  return { revokedScope: scopeKey, purgedRows }
}

export async function pushSyncEnvelopeToWorkspace(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  deviceId: string
  envelope: PushSyncEnvelopePayload
  nowMs: number
}): Promise<{
  syncEpoch: number
  vaultGeneration: number
  lastProjectionRev: number
  storedStudyNotesCount: number
  tombstonesRecorded: number
}> {
  if (params.env.AI_DATA_MODE !== 'synthetic_only' || params.envelope.synthetic !== true) {
    throw new WorkspaceAccessError(
      403,
      'SYNTHETIC_ONLY_ENFORCED',
      'Phase AI-2.1 chỉ cho phép đồng bộ dữ liệu giả lập (synthetic: true).'
    )
  }
  assertNoForbiddenRealDataKeys(params.envelope)
  await ensureWorkspaceUserExists({ db: params.db, userId: params.userId, nowMs: params.nowMs })

  const activeGrants = await getActiveGrantedScopes({ db: params.db, userId: params.userId })
  for (const requestedScope of params.envelope.grantedScopes) {
    const cleanScope = assertAllowedWorkspaceScope(requestedScope)
    if (!activeGrants.has(cleanScope)) {
      throw new WorkspaceAccessError(
        403,
        'PERMISSION_SCOPE_REVOKED',
        `Phạm vi "${cleanScope}" chưa được cấp quyền hoặc đã bị thu hồi ở server.`
      )
    }
  }

  const keyring = resolveKekKeyring(params.env)
  const nowIso = new Date(params.nowMs).toISOString()

  // Handle generation bump: mark older generation pending quests as stale_generation_review
  const prevSync = await params.db
    .prepare(
      `SELECT sync_epoch, vault_generation
       FROM sync_metadata
       WHERE user_id = ? AND device_id = ?`
    )
    .bind(params.userId, params.deviceId)
    .first<{ sync_epoch: number; vault_generation: number }>()

  let nextEpoch = Math.max(prevSync?.sync_epoch ?? 1, params.envelope.syncEpoch)
  if (prevSync && params.envelope.vaultGeneration > prevSync.vault_generation) {
    nextEpoch = Math.max(nextEpoch, prevSync.sync_epoch + 1)
    await params.db
      .prepare(
        `UPDATE quest_workspace
         SET sync_status = 'stale_generation_review', updated_at = ?
         WHERE user_id = ? AND vault_generation < ? AND sync_status = 'pending_pull'`
      )
      .bind(nowIso, params.userId, params.envelope.vaultGeneration)
      .run()
  }

  if (params.envelope.contextProfile || (params.envelope.taskRefs && params.envelope.taskRefs.length > 0)) {
    const contextId = `ctx_${params.userId}`
    const filteredProfile: Record<string, unknown> = {
      synthetic: true,
      focusGoals: activeGrants.has('goals') ? (params.envelope.contextProfile?.focusGoals ?? []) : [],
      studySubjects: activeGrants.has('study_notes') ? (params.envelope.contextProfile?.studySubjects ?? []) : [],
      tftFocusAreas: activeGrants.has('tft') ? (params.envelope.contextProfile?.tftFocusAreas ?? []) : [],
      dailyStudyWindow: activeGrants.has('profile') ? params.envelope.contextProfile?.dailyStudyWindow : undefined,
      constraints: activeGrants.has('profile') ? (params.envelope.contextProfile?.constraints ?? []) : [],
      taskRefs: activeGrants.has('tasks') ? (params.envelope.taskRefs ?? []) : [],
    }
    const enc = await encryptCloudJson({
      keyring: keyring.keysByVersion,
      keyVersion: keyring.activeVersion,
      userId: params.userId,
      table: 'context_profiles',
      recordId: contextId,
      payload: filteredProfile,
    })
    await params.db
      .prepare(
        `INSERT INTO context_profiles (
           context_id, user_id, is_synthetic, key_version, iv, enc_profile, timezone, source_revision, vault_generation, updated_at
         ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(context_id) DO UPDATE SET
           key_version = excluded.key_version,
           iv = excluded.iv,
           enc_profile = excluded.enc_profile,
           timezone = excluded.timezone,
           source_revision = excluded.source_revision,
           vault_generation = excluded.vault_generation,
           updated_at = excluded.updated_at`
      )
      .bind(
        contextId,
        params.userId,
        enc.keyVersion,
        enc.iv,
        enc.ciphertext,
        params.envelope.timezone,
        params.envelope.sourceRevision,
        params.envelope.vaultGeneration,
        nowIso
      )
      .run()
  }

  if (params.envelope.progressSnapshot && activeGrants.has('progress')) {
    const snapshotId = `prg_${params.userId}_${params.envelope.progressSnapshot.snapshotDate}`
    const encMetrics = await encryptCloudJson({
      keyring: keyring.keysByVersion,
      keyVersion: keyring.activeVersion,
      userId: params.userId,
      table: 'progress_snapshots',
      recordId: snapshotId,
      payload: params.envelope.progressSnapshot,
    })
    const expiresAt = new Date(params.nowMs + 180 * 86_400_000).toISOString()
    await params.db
      .prepare(
        `INSERT INTO progress_snapshots (
           snapshot_id, user_id, snapshot_date, source_revision, vault_generation,
           key_version, iv, enc_metrics, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, snapshot_date) DO UPDATE SET
           source_revision = excluded.source_revision,
           vault_generation = excluded.vault_generation,
           key_version = excluded.key_version,
           iv = excluded.iv,
           enc_metrics = excluded.enc_metrics,
           expires_at = excluded.expires_at`
      )
      .bind(
        snapshotId,
        params.userId,
        params.envelope.progressSnapshot.snapshotDate,
        params.envelope.sourceRevision,
        params.envelope.vaultGeneration,
        encMetrics.keyVersion,
        encMetrics.iv,
        encMetrics.ciphertext,
        expiresAt,
        nowIso
      )
      .run()
  }

  let storedStudyNotesCount = 0
  if (params.envelope.studyNotes && params.envelope.studyNotes.length > 0) {
    if (!activeGrants.has('study_notes')) {
      throw new WorkspaceAccessError(403, 'PERMISSION_SCOPE_REVOKED', 'Chưa cấp quyền study_notes.')
    }
    for (const note of params.envelope.studyNotes) {
      const encMeta = await encryptCloudJson({
        keyring: keyring.keysByVersion,
        keyVersion: keyring.activeVersion,
        userId: params.userId,
        table: 'study_note_opt_ins_meta',
        recordId: note.noteId,
        payload: {
          subjectId: note.subjectId,
          subjectName: note.subjectName,
          noteTitle: note.noteTitle,
        },
      })
      let contentIv: string | null = null
      let encContent: string | null = null
      const optInFlag = note.contentOptIn === true && typeof note.content === 'string' && note.content.trim().length > 0 ? 1 : 0
      if (optInFlag === 1) {
        const encryptedBody = await encryptCloudJson({
          keyring: keyring.keysByVersion,
          keyVersion: keyring.activeVersion,
          userId: params.userId,
          table: 'study_note_opt_ins_content',
          recordId: note.noteId,
          payload: { content: note.content },
        })
        contentIv = encryptedBody.iv
        encContent = encryptedBody.ciphertext
      }
      const noteExpires = new Date(params.nowMs + 90 * 86_400_000).toISOString()
      await params.db
        .prepare(
          `INSERT INTO study_note_opt_ins (
             user_id, note_id, subject_id, content_opt_in, key_version, iv, enc_metadata,
             content_iv, enc_content, source_updated_at, expires_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, note_id) DO UPDATE SET
             subject_id = excluded.subject_id,
             content_opt_in = excluded.content_opt_in,
             key_version = excluded.key_version,
             iv = excluded.iv,
             enc_metadata = excluded.enc_metadata,
             content_iv = excluded.content_iv,
             enc_content = excluded.enc_content,
             source_updated_at = excluded.source_updated_at,
             expires_at = excluded.expires_at,
             updated_at = excluded.updated_at`
        )
        .bind(
          params.userId,
          note.noteId,
          note.subjectId,
          optInFlag,
          encMeta.keyVersion,
          encMeta.iv,
          encMeta.ciphertext,
          contentIv,
          encContent,
          note.sourceUpdatedAt,
          noteExpires,
          nowIso
        )
        .run()
      storedStudyNotesCount += 1
    }
  }

  let tombstonesRecorded = 0
  if (params.envelope.tombstones) {
    const tombstoneExpires = new Date(params.nowMs + 90 * 86_400_000).toISOString()
    for (const tomb of params.envelope.tombstones) {
      await params.db
        .prepare(
          `INSERT INTO sync_tombstones (user_id, entity_type, local_id, deleted_at_local, expires_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, entity_type, local_id) DO UPDATE SET
             deleted_at_local = excluded.deleted_at_local,
             expires_at = excluded.expires_at`
        )
        .bind(params.userId, tomb.entityType, tomb.localId, tomb.deletedAtLocal, tombstoneExpires)
        .run()
      tombstonesRecorded += 1
    }
  }

  await params.db
    .prepare(
      `INSERT INTO sync_metadata (
         user_id, device_id, sync_epoch, vault_generation, last_projection_rev,
         last_cloud_seq_pulled, last_local_sync_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         sync_epoch = excluded.sync_epoch,
         vault_generation = excluded.vault_generation,
         last_projection_rev = excluded.last_projection_rev,
         last_local_sync_at = excluded.last_local_sync_at,
         updated_at = excluded.updated_at`
    )
    .bind(
      params.userId,
      params.deviceId,
      nextEpoch,
      params.envelope.vaultGeneration,
      params.envelope.sourceRevision,
      nowIso,
      nowIso
    )
    .run()

  return {
    syncEpoch: nextEpoch,
    vaultGeneration: params.envelope.vaultGeneration,
    lastProjectionRev: params.envelope.sourceRevision,
    storedStudyNotesCount,
    tombstonesRecorded,
  }
}

export async function createCloudQuestProposal(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  idempotencyKey: string
  sourceJobId?: string
  agentSource: string
  actionKind: 'create_quest' | 'propose_task_update'
  guardLevel: 'L1' | 'L2' | 'L3'
  category: 'study' | 'tft' | 'life'
  difficulty: 'easy' | 'medium' | 'hard'
  estMinutes: number
  suggestedDeadline?: string
  goalRefId?: string
  targetLocalId?: string
  vaultGeneration: number
  baseLocalUpdatedAt?: string
  title: string
  notes?: string
  reason: string
  nowMs: number
}): Promise<{ questId: string; cloudSeq: number; deduplicated: boolean }> {
  await ensureWorkspaceUserExists({ db: params.db, userId: params.userId, nowMs: params.nowMs })

  const existing = await params.db
    .prepare(
      `SELECT quest_id, cloud_seq
       FROM quest_workspace
       WHERE user_id = ? AND idempotency_key = ?`
    )
    .bind(params.userId, params.idempotencyKey)
    .first<{ quest_id: string; cloud_seq: number }>()
  if (existing) {
    return { questId: existing.quest_id, cloudSeq: existing.cloud_seq, deduplicated: true }
  }

  const maxSeqRow = await params.db
    .prepare(`SELECT COALESCE(MAX(cloud_seq), 0) AS max_seq FROM quest_workspace WHERE user_id = ?`)
    .bind(params.userId)
    .first<{ max_seq: number }>()
  const nextSeq = Number(maxSeqRow?.max_seq ?? 0) + 1
  const questId = `qst_${crypto.randomUUID()}`
  const keyring = resolveKekKeyring(params.env)
  const encDetails = await encryptCloudJson({
    keyring: keyring.keysByVersion,
    keyVersion: keyring.activeVersion,
    userId: params.userId,
    table: 'quest_workspace',
    recordId: questId,
    payload: {
      title: params.title,
      ...(params.notes ? { notes: params.notes } : {}),
      ...(params.suggestedDeadline ? { dueDate: params.suggestedDeadline } : {}),
      reason: params.reason,
    },
  })
  const nowIso = new Date(params.nowMs).toISOString()

  try {
    await params.db
      .prepare(
        `INSERT INTO quest_workspace (
           quest_id, user_id, source_job_id, idempotency_key, agent_source, action_kind,
           guard_level, category, difficulty, est_minutes, suggested_deadline, goal_ref_id,
           target_local_id, local_record_id, vault_generation, base_local_updated_at,
           status, sync_status, cloud_seq, key_version, iv, enc_details, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'proposed', 'pending_pull', ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        questId,
        params.userId,
        params.sourceJobId ?? null,
        params.idempotencyKey,
        params.agentSource,
        params.actionKind,
        params.guardLevel,
        params.category,
        params.difficulty,
        params.estMinutes,
        params.suggestedDeadline ?? null,
        params.goalRefId ?? null,
        params.targetLocalId ?? null,
        params.vaultGeneration,
        params.baseLocalUpdatedAt ?? null,
        nextSeq,
        encDetails.keyVersion,
        encDetails.iv,
        encDetails.ciphertext,
        nowIso,
        nowIso
      )
      .run()
    return { questId, cloudSeq: nextSeq, deduplicated: false }
  } catch {
    const raceWinner = await params.db
      .prepare(`SELECT quest_id, cloud_seq FROM quest_workspace WHERE user_id = ? AND idempotency_key = ?`)
      .bind(params.userId, params.idempotencyKey)
      .first<{ quest_id: string; cloud_seq: number }>()
    if (raceWinner) {
      return { questId: raceWinner.quest_id, cloudSeq: raceWinner.cloud_seq, deduplicated: true }
    }
    throw new WorkspaceAccessError(500, 'QUEST_CREATE_FAILED', 'Không thể lưu đề xuất Quest.')
  }
}

export async function pullWorkspaceQuestProposals(params: {
  db: D1Database
  env: GatewayEnv
  userId: string
  deviceId: string
  sinceSeq: number
  limit?: number
}): Promise<{
  checkpointSeq: number
  syncEpoch: number
  items: QuestWorkspacePullItem[]
}> {
  const limit = Math.min(25, Math.max(1, params.limit ?? 25))
  const keyring = resolveKekKeyring(params.env)
  const syncRow = await params.db
    .prepare(`SELECT sync_epoch FROM sync_metadata WHERE user_id = ? AND device_id = ?`)
    .bind(params.userId, params.deviceId)
    .first<{ sync_epoch: number }>()

  const rows = await params.db
    .prepare(
      `SELECT quest_id, idempotency_key, cloud_seq, agent_source, action_kind, guard_level,
              category, difficulty, est_minutes, suggested_deadline, goal_ref_id,
              target_local_id, vault_generation, base_local_updated_at, sync_status,
              key_version, iv, enc_details
       FROM quest_workspace
       WHERE user_id = ? AND cloud_seq > ? AND sync_status IN ('pending_pull', 'stale_generation_review')
       ORDER BY cloud_seq ASC
       LIMIT ?`
    )
    .bind(params.userId, params.sinceSeq, limit)
    .all<{
      quest_id: string
      idempotency_key: string
      cloud_seq: number
      agent_source: string
      action_kind: 'create_quest' | 'propose_task_update'
      guard_level: 'L1' | 'L2' | 'L3'
      category: 'study' | 'tft' | 'life'
      difficulty: 'easy' | 'medium' | 'hard'
      est_minutes: number
      suggested_deadline: string | null
      goal_ref_id: string | null
      target_local_id: string | null
      vault_generation: number
      base_local_updated_at: string | null
      sync_status: string
      key_version: number
      iv: string
      enc_details: string
    }>()

  const items: QuestWorkspacePullItem[] = []
  let maxSeq = params.sinceSeq

  for (const row of rows.results ?? []) {
    const details = await decryptCloudJson<{
      title: string
      notes?: string
      dueDate?: string
      reason: string
    }>({
      keyring: keyring.keysByVersion,
      envelope: { keyVersion: row.key_version, iv: row.iv, ciphertext: row.enc_details },
      userId: params.userId,
      table: 'quest_workspace',
      recordId: row.quest_id,
    })
    maxSeq = Math.max(maxSeq, row.cloud_seq)
    items.push({
      questId: row.quest_id,
      idempotencyKey: row.idempotency_key,
      cloudSeq: row.cloud_seq,
      agentSource: row.agent_source,
      actionKind: row.action_kind,
      guardLevel: row.guard_level,
      targetLocalId: row.target_local_id,
      expectedBaseUpdatedAt: row.base_local_updated_at,
      expectedVaultGeneration: row.vault_generation,
      syncStatus: row.sync_status,
      questPayload: {
        title: details.title,
        ...(details.notes ? { notes: details.notes } : {}),
        ...(details.dueDate ? { dueDate: details.dueDate } : {}),
        category: row.category,
        difficulty: row.difficulty,
        estMinutes: row.est_minutes,
        ...(row.goal_ref_id ? { goalRefId: row.goal_ref_id } : {}),
        reason: details.reason,
      },
    })
  }

  return {
    checkpointSeq: maxSeq,
    syncEpoch: syncRow?.sync_epoch ?? 1,
    items,
  }
}

export async function ackWorkspacePullOutcomes(params: {
  db: D1Database
  userId: string
  deviceId: string
  appliedCloudSeq: number
  outcomes: Array<{
    questId: string
    outcome: 'synced' | 'conflict' | 'rejected_deleted_locally'
    localRecordId?: string
  }>
  nowMs: number
}): Promise<{ updated: number; lastCloudSeqPulled: number }> {
  const nowIso = new Date(params.nowMs).toISOString()
  let updated = 0

  for (const item of params.outcomes) {
    const nextStatus =
      item.outcome === 'synced'
        ? 'synced_to_local'
        : item.outcome === 'conflict'
          ? 'conflict_preserved_local'
          : 'rejected'
    const res = await params.db
      .prepare(
        `UPDATE quest_workspace
         SET sync_status = ?, status = ?, local_record_id = COALESCE(?, local_record_id), updated_at = ?
         WHERE quest_id = ? AND user_id = ?`
      )
      .bind(item.outcome, nextStatus, item.localRecordId ?? null, nowIso, item.questId, params.userId)
      .run()
    updated += Number(res.meta?.changes ?? 0)
  }

  await params.db
    .prepare(
      `UPDATE sync_metadata
       SET last_cloud_seq_pulled = MAX(last_cloud_seq_pulled, ?),
           last_cloud_pull_at = ?,
           updated_at = ?
       WHERE user_id = ? AND device_id = ?`
    )
    .bind(params.appliedCloudSeq, nowIso, nowIso, params.userId, params.deviceId)
    .run()

  return { updated, lastCloudSeqPulled: params.appliedCloudSeq }
}

/**
 * Xóa toàn bộ Cloud Workspace theo user_id NHƯNG giữ lại bộ đếm tổng hợp
 * chi phí & số lượt theo tháng (`budget_month_counters`) và theo ngày (`budget_day_counters`)
 * để Cost Governor không bị mất trạng thái qua thao tác xóa/tạo lại workspace.
 */
export async function deleteCloudWorkspacePreservingMonthlyBudget(params: {
  db: D1Database
  env?: GatewayEnv
  userId: string
  ownerPrincipalId?: string
  timezone?: string
  nowMs: number
}): Promise<{ deletedWorkspace: true; retainedMonthKey: string; retainedCostVnd: number }> {
  const { monthKey } = getDateAndMonthInTimezone(params.nowMs, params.timezone)
  const nowIso = new Date(params.nowMs).toISOString()
  const fallbackOwnerPrincipal = await resolveEffectiveOwnerPrincipalForUser({
    db: params.db,
    env: params.env,
    userId: params.userId,
    explicitOwnerPrincipalId: params.ownerPrincipalId,
  })

  const batchStmts: D1PreparedStatement[] = [
    // 1. Aggregate & retain OWNER-SCOPED monthly usage + active unexpired reservations atomically before DELETE
    params.db
      .prepare(
        `INSERT INTO owner_budget_month_counters (
           owner_principal_id, usage_month, retained_cost_vnd, retained_calls, expires_at, updated_at
         )
         SELECT
           agg.owner_principal_id,
           agg.usage_month,
           agg.total_vnd,
           agg.logical_calls,
           strftime('%Y-%m-08T00:00:00.000Z', date(agg.usage_month || '-01', '+1 month')),
           ?
         FROM (
           SELECT
             owner_principal_id,
             usage_month,
             COALESCE(SUM(cost_vnd), 0) AS total_vnd,
             COUNT(DISTINCT logical_job_ref) AS logical_calls
           FROM (
             SELECT
               COALESCE(NULLIF(ul.owner_principal_id, ''), ?) AS owner_principal_id,
               ul.usage_month,
               ul.estimated_cost_vnd AS cost_vnd,
               COALESCE(ul.job_id, ul.usage_id) AS logical_job_ref
             FROM usage_ledger ul
             WHERE ul.user_id = ?
             UNION ALL
             SELECT
               COALESCE(NULLIF(br.owner_principal_id, ''), ?) AS owner_principal_id,
               br.usage_month,
               br.reserved_vnd AS cost_vnd,
               br.job_id AS logical_job_ref
             FROM budget_reservations br
             WHERE br.user_id = ?
               AND br.status = 'reserved'
               AND br.expires_at > ?
               AND NOT EXISTS (
                 SELECT 1
                 FROM usage_ledger ul2
                 WHERE ul2.user_id = br.user_id
                   AND ul2.job_id = br.job_id
                   AND ul2.attempt_no = br.attempt_no
               )
           )
           GROUP BY owner_principal_id, usage_month
         ) AS agg
         WHERE 1 = 1
         ON CONFLICT(owner_principal_id, usage_month) DO UPDATE SET
           retained_cost_vnd = CASE
             WHEN owner_budget_month_counters.expires_at <= excluded.updated_at THEN excluded.retained_cost_vnd
             ELSE owner_budget_month_counters.retained_cost_vnd + excluded.retained_cost_vnd
           END,
           retained_calls = CASE
             WHEN owner_budget_month_counters.expires_at <= excluded.updated_at THEN excluded.retained_calls
             ELSE owner_budget_month_counters.retained_calls + excluded.retained_calls
           END,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`
      )
      .bind(nowIso, fallbackOwnerPrincipal, params.userId, fallbackOwnerPrincipal, params.userId, nowIso),

    // 2. Aggregate & retain OWNER-SCOPED daily usage + active unexpired reservations atomically before DELETE
    params.db
      .prepare(
        `INSERT INTO owner_budget_day_counters (
           owner_principal_id, usage_date, retained_cost_vnd, retained_calls, expires_at, updated_at
         )
         SELECT
           agg.owner_principal_id,
           agg.usage_date,
           agg.total_vnd,
           agg.logical_calls,
           strftime('%Y-%m-%dT00:00:00.000Z', date(agg.usage_date, '+7 days')),
           ?
         FROM (
           SELECT
             owner_principal_id,
             usage_date,
             COALESCE(SUM(cost_vnd), 0) AS total_vnd,
             COUNT(DISTINCT logical_job_ref) AS logical_calls
           FROM (
             SELECT
               COALESCE(NULLIF(ul.owner_principal_id, ''), ?) AS owner_principal_id,
               ul.usage_date,
               ul.estimated_cost_vnd AS cost_vnd,
               COALESCE(ul.job_id, ul.usage_id) AS logical_job_ref
             FROM usage_ledger ul
             WHERE ul.user_id = ?
             UNION ALL
             SELECT
               COALESCE(NULLIF(br.owner_principal_id, ''), ?) AS owner_principal_id,
               br.usage_date,
               br.reserved_vnd AS cost_vnd,
               br.job_id AS logical_job_ref
             FROM budget_reservations br
             WHERE br.user_id = ?
               AND br.status = 'reserved'
               AND br.expires_at > ?
               AND NOT EXISTS (
                 SELECT 1
                 FROM usage_ledger ul2
                 WHERE ul2.user_id = br.user_id
                   AND ul2.job_id = br.job_id
                   AND ul2.attempt_no = br.attempt_no
               )
           )
           GROUP BY owner_principal_id, usage_date
         ) AS agg
         WHERE 1 = 1
         ON CONFLICT(owner_principal_id, usage_date) DO UPDATE SET
           retained_cost_vnd = CASE
             WHEN owner_budget_day_counters.expires_at <= excluded.updated_at THEN excluded.retained_cost_vnd
             ELSE owner_budget_day_counters.retained_cost_vnd + excluded.retained_cost_vnd
           END,
           retained_calls = CASE
             WHEN owner_budget_day_counters.expires_at <= excluded.updated_at THEN excluded.retained_calls
             ELSE owner_budget_day_counters.retained_calls + excluded.retained_calls
           END,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`
      )
      .bind(nowIso, fallbackOwnerPrincipal, params.userId, fallbackOwnerPrincipal, params.userId, nowIso),

    // 3. Retain per-user monthly counters inside the SAME D1 batch for backward compatibility
    params.db
      .prepare(
        `INSERT INTO budget_month_counters (
           user_id, usage_month, retained_cost_vnd, retained_calls, expires_at, updated_at
         )
         SELECT
           agg.user_id,
           agg.usage_month,
           agg.total_vnd,
           agg.logical_calls,
           strftime('%Y-%m-08T00:00:00.000Z', date(agg.usage_month || '-01', '+1 month')),
           ?
         FROM (
           SELECT
             user_id,
             usage_month,
             COALESCE(SUM(cost_vnd), 0) AS total_vnd,
             COUNT(DISTINCT logical_job_ref) AS logical_calls
           FROM (
             SELECT
               ul.user_id,
               ul.usage_month,
               ul.estimated_cost_vnd AS cost_vnd,
               COALESCE(ul.job_id, ul.usage_id) AS logical_job_ref
             FROM usage_ledger ul
             WHERE ul.user_id = ?
             UNION ALL
             SELECT
               br.user_id,
               br.usage_month,
               br.reserved_vnd AS cost_vnd,
               br.job_id AS logical_job_ref
             FROM budget_reservations br
             WHERE br.user_id = ?
               AND br.status = 'reserved'
               AND br.expires_at > ?
               AND NOT EXISTS (
                 SELECT 1
                 FROM usage_ledger ul2
                 WHERE ul2.user_id = br.user_id
                   AND ul2.job_id = br.job_id
                   AND ul2.attempt_no = br.attempt_no
               )
           )
           GROUP BY user_id, usage_month
         ) AS agg
         WHERE 1 = 1
         ON CONFLICT(user_id, usage_month) DO UPDATE SET
           retained_cost_vnd = CASE
             WHEN budget_month_counters.expires_at <= excluded.updated_at THEN excluded.retained_cost_vnd
             ELSE budget_month_counters.retained_cost_vnd + excluded.retained_cost_vnd
           END,
           retained_calls = CASE
             WHEN budget_month_counters.expires_at <= excluded.updated_at THEN excluded.retained_calls
             ELSE budget_month_counters.retained_calls + excluded.retained_calls
           END,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`
      )
      .bind(nowIso, params.userId, params.userId, nowIso),

    // Aggregate & retain daily usage + active unexpired reservations atomically inside the SAME D1 batch before DELETE
    params.db
      .prepare(
        `INSERT INTO budget_day_counters (
           user_id, usage_date, retained_cost_vnd, retained_calls, expires_at, updated_at
         )
         SELECT
           agg.user_id,
           agg.usage_date,
           agg.total_vnd,
           agg.logical_calls,
           strftime('%Y-%m-%dT00:00:00.000Z', date(agg.usage_date, '+7 days')),
           ?
         FROM (
           SELECT
             user_id,
             usage_date,
             COALESCE(SUM(cost_vnd), 0) AS total_vnd,
             COUNT(DISTINCT logical_job_ref) AS logical_calls
           FROM (
             SELECT
               ul.user_id,
               ul.usage_date,
               ul.estimated_cost_vnd AS cost_vnd,
               COALESCE(ul.job_id, ul.usage_id) AS logical_job_ref
             FROM usage_ledger ul
             WHERE ul.user_id = ?
             UNION ALL
             SELECT
               br.user_id,
               br.usage_date,
               br.reserved_vnd AS cost_vnd,
               br.job_id AS logical_job_ref
             FROM budget_reservations br
             WHERE br.user_id = ?
               AND br.status = 'reserved'
               AND br.expires_at > ?
               AND NOT EXISTS (
                 SELECT 1
                 FROM usage_ledger ul2
                 WHERE ul2.user_id = br.user_id
                   AND ul2.job_id = br.job_id
                   AND ul2.attempt_no = br.attempt_no
               )
           )
           GROUP BY user_id, usage_date
         ) AS agg
         WHERE 1 = 1
         ON CONFLICT(user_id, usage_date) DO UPDATE SET
           retained_cost_vnd = CASE
             WHEN budget_day_counters.expires_at <= excluded.updated_at THEN excluded.retained_cost_vnd
             ELSE budget_day_counters.retained_cost_vnd + excluded.retained_cost_vnd
           END,
           retained_calls = CASE
             WHEN budget_day_counters.expires_at <= excluded.updated_at THEN excluded.retained_calls
             ELSE budget_day_counters.retained_calls + excluded.retained_calls
           END,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`
      )
      .bind(nowIso, params.userId, params.userId, nowIso),
  ]

  // Child-to-parent deletion of ALL workspace, auth, memory, and personal data inside the same batch
  batchStmts.push(
    params.db
      .prepare(
        `DELETE FROM auth_nonces
         WHERE device_id IN (SELECT device_id FROM devices WHERE user_id = ?)`
      )
      .bind(params.userId)
  )

  const tablesByUser = [
    'sync_tombstones',
    'sync_metadata',
    'calendar_projections',
    'calendar_connections',
    'study_note_opt_ins',
    'quest_workspace',
    'progress_snapshots',
    'ai_memories',
    'context_profiles',
    'synthetic_contexts',
    'action_logs',
    'budget_reservations',
    'usage_ledger',
    'job_attempts',
    'job_queue',
    'data_permission_grants',
    'agent_state',
    'budget_policies',
    'pairing_codes',
    'devices',
    'users',
  ]
  for (const table of tablesByUser) {
    batchStmts.push(params.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(params.userId))
  }

  await params.db.batch(batchStmts)

  const totalRetainedRow = await params.db
    .prepare(
      `SELECT
         COALESCE(
           (SELECT retained_cost_vnd FROM owner_budget_month_counters WHERE owner_principal_id = ? AND usage_month = ? AND expires_at > ?),
           (SELECT retained_cost_vnd FROM budget_month_counters WHERE user_id = ? AND usage_month = ? AND expires_at > ?),
           0
         ) AS retained_cost_vnd`
    )
    .bind(fallbackOwnerPrincipal, monthKey, nowIso, params.userId, monthKey, nowIso)
    .first<{ retained_cost_vnd: number }>()

  return {
    deletedWorkspace: true,
    retainedMonthKey: monthKey,
    retainedCostVnd: Number(totalRetainedRow?.retained_cost_vnd ?? 0),
  }
}

export function validatePushEnvelopeSchema(raw: unknown): PushSyncEnvelopePayload {
  assertNoForbiddenRealDataKeys(raw)
  if (!isPlainObject(raw)) {
    throw new WorkspaceAccessError(400, 'INVALID_SYNC_SCHEMA', 'SyncEnvelope phải là JSON object.')
  }
  if (raw.synthetic !== true) {
    throw new WorkspaceAccessError(403, 'SYNTHETIC_REQUIRED', 'Phase AI-2.1 yêu cầu synthetic: true.')
  }
  if (
    raw.schemaVersion !== 1 ||
    typeof raw.deviceId !== 'string' ||
    typeof raw.idempotencyKey !== 'string' ||
    typeof raw.timezone !== 'string' ||
    !Number.isSafeInteger(raw.syncEpoch) ||
    !Number.isSafeInteger(raw.vaultGeneration) ||
    !Number.isSafeInteger(raw.sourceRevision) ||
    !Array.isArray(raw.grantedScopes)
  ) {
    throw new WorkspaceAccessError(400, 'INVALID_SYNC_SCHEMA', 'SyncEnvelope thiếu trường bắt buộc.')
  }
  if (Array.isArray(raw.taskRefs) && raw.taskRefs.length > 25) {
    throw new WorkspaceAccessError(400, 'BATCH_TOO_LARGE', 'Tối đa 25 taskRefs mỗi batch để bảo vệ CPU.')
  }
  if (Array.isArray(raw.studyNotes) && raw.studyNotes.length > 25) {
    throw new WorkspaceAccessError(400, 'BATCH_TOO_LARGE', 'Tối đa 25 studyNotes mỗi batch.')
  }
  return raw as unknown as PushSyncEnvelopePayload
}

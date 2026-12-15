-- MyLife Phase AI-2.1: Local Cloud Workspace D1 Schema (v2)
-- Compatible with 0001_ai_gateway_init.sql and 0002_security_and_budget_hardening.sql

CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleting')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS data_permission_grants (
  user_id TEXT NOT NULL,
  scope_key TEXT NOT NULL CHECK (
    scope_key IN (
      'profile',
      'calendar',
      'tasks',
      'goals',
      'habits',
      'study_notes',
      'tft',
      'progress',
      'memory'
    )
  ),
  granted INTEGER NOT NULL DEFAULT 0 CHECK (granted IN (0, 1)),
  allow_send_to_gemini INTEGER NOT NULL DEFAULT 0 CHECK (allow_send_to_gemini IN (0, 1)),
  grant_version INTEGER NOT NULL DEFAULT 1,
  granted_at TEXT,
  revoked_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, scope_key),
  FOREIGN KEY (user_id) REFERENCES users (user_id)
);

CREATE INDEX IF NOT EXISTS idx_perm_user_active
  ON data_permission_grants (user_id, granted, revoked_at);

CREATE TABLE IF NOT EXISTS context_profiles (
  context_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  is_synthetic INTEGER NOT NULL DEFAULT 1 CHECK (is_synthetic = 1),
  key_version INTEGER NOT NULL,
  iv TEXT NOT NULL,
  enc_profile TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  source_revision INTEGER NOT NULL,
  vault_generation INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (user_id)
);

CREATE INDEX IF NOT EXISTS idx_context_profiles_user
  ON context_profiles (user_id, updated_at);

CREATE TABLE IF NOT EXISTS study_note_opt_ins (
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  content_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (content_opt_in IN (0, 1)),
  key_version INTEGER NOT NULL,
  iv TEXT NOT NULL,
  enc_metadata TEXT NOT NULL,
  content_iv TEXT,
  enc_content TEXT,
  source_updated_at TEXT NOT NULL,
  expires_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, note_id),
  FOREIGN KEY (user_id) REFERENCES users (user_id)
);

CREATE INDEX IF NOT EXISTS idx_study_note_opt_ins_user
  ON study_note_opt_ins (user_id, content_opt_in, updated_at);

CREATE TABLE IF NOT EXISTS calendar_connections (
  connection_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'google',
  calendar_id TEXT NOT NULL DEFAULT 'primary',
  scope TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('disconnected', 'connected', 'needs_reconnect', 'revoked')),
  key_version INTEGER NOT NULL,
  iv TEXT NOT NULL,
  enc_tokens TEXT NOT NULL,
  sync_token TEXT,
  last_synced_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, provider, calendar_id),
  FOREIGN KEY (user_id) REFERENCES users (user_id)
);

CREATE TABLE IF NOT EXISTS calendar_projections (
  projection_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  is_all_day INTEGER NOT NULL DEFAULT 0 CHECK (is_all_day IN (0, 1)),
  event_status TEXT NOT NULL CHECK (event_status IN ('confirmed', 'tentative', 'cancelled')),
  key_version INTEGER NOT NULL,
  iv TEXT NOT NULL,
  enc_payload TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, connection_id, external_event_id),
  FOREIGN KEY (user_id) REFERENCES users (user_id),
  FOREIGN KEY (connection_id) REFERENCES calendar_connections (connection_id)
);

CREATE INDEX IF NOT EXISTS idx_cal_proj_window
  ON calendar_projections (user_id, start_at, end_at);

CREATE INDEX IF NOT EXISTS idx_cal_proj_expires
  ON calendar_projections (expires_at);

CREATE TABLE IF NOT EXISTS quest_workspace (
  quest_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_job_id TEXT,
  idempotency_key TEXT NOT NULL,
  agent_source TEXT NOT NULL,
  action_kind TEXT NOT NULL CHECK (action_kind IN ('create_quest', 'propose_task_update')),
  guard_level TEXT NOT NULL CHECK (guard_level IN ('L1', 'L2', 'L3')),
  category TEXT NOT NULL CHECK (category IN ('study', 'tft', 'life')),
  difficulty TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  est_minutes INTEGER NOT NULL,
  suggested_deadline TEXT,
  goal_ref_id TEXT,
  target_local_id TEXT,
  local_record_id TEXT,
  vault_generation INTEGER NOT NULL,
  base_local_updated_at TEXT,
  status TEXT NOT NULL CHECK (
    status IN ('proposed', 'active', 'synced_to_local', 'rejected', 'done', 'conflict_preserved_local')
  ),
  sync_status TEXT NOT NULL CHECK (
    sync_status IN ('pending_pull', 'synced', 'conflict', 'rejected_deleted_locally', 'stale_generation_review')
  ),
  cloud_seq INTEGER NOT NULL,
  key_version INTEGER NOT NULL,
  iv TEXT NOT NULL,
  enc_details TEXT NOT NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, idempotency_key),
  UNIQUE (user_id, cloud_seq),
  FOREIGN KEY (user_id) REFERENCES users (user_id)
);

CREATE INDEX IF NOT EXISTS idx_quest_pull
  ON quest_workspace (user_id, sync_status, cloud_seq);

CREATE INDEX IF NOT EXISTS idx_quest_expires
  ON quest_workspace (expires_at);

CREATE TABLE IF NOT EXISTS progress_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  vault_generation INTEGER NOT NULL,
  key_version INTEGER NOT NULL,
  iv TEXT NOT NULL,
  enc_metrics TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, snapshot_date),
  FOREIGN KEY (user_id) REFERENCES users (user_id)
);

CREATE INDEX IF NOT EXISTS idx_progress_expires
  ON progress_snapshots (expires_at);

CREATE TABLE IF NOT EXISTS ai_memories (
  memory_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('user_confirmed', 'inferred', 'ephemeral')),
  confidence REAL NOT NULL CHECK (confidence >= 0.0 AND confidence <= 1.0),
  key_version INTEGER NOT NULL,
  iv TEXT NOT NULL,
  enc_content TEXT NOT NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (user_id)
);

CREATE INDEX IF NOT EXISTS idx_memories_user_scope
  ON ai_memories (user_id, scope, source_type);

CREATE INDEX IF NOT EXISTS idx_memories_expires
  ON ai_memories (expires_at);

CREATE TABLE IF NOT EXISTS sync_metadata (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  sync_epoch INTEGER NOT NULL DEFAULT 1,
  vault_generation INTEGER NOT NULL DEFAULT 1,
  last_projection_rev INTEGER NOT NULL DEFAULT 0,
  last_cloud_seq_pulled INTEGER NOT NULL DEFAULT 0,
  last_local_sync_at TEXT,
  last_cloud_pull_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id),
  FOREIGN KEY (user_id) REFERENCES users (user_id),
  FOREIGN KEY (device_id) REFERENCES devices (device_id)
);

CREATE TABLE IF NOT EXISTS sync_tombstones (
  user_id TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'goal', 'quest', 'study_note')),
  local_id TEXT NOT NULL,
  deleted_at_local TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (user_id, entity_type, local_id),
  FOREIGN KEY (user_id) REFERENCES users (user_id)
);

CREATE INDEX IF NOT EXISTS idx_tombstones_expires
  ON sync_tombstones (expires_at);

CREATE TABLE IF NOT EXISTS budget_month_counters (
  user_id TEXT NOT NULL,
  usage_month TEXT NOT NULL,
  retained_cost_vnd INTEGER NOT NULL DEFAULT 0,
  retained_calls INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, usage_month)
);

CREATE INDEX IF NOT EXISTS idx_budget_month_counters_expires
  ON budget_month_counters (expires_at);

ALTER TABLE job_queue
  ADD COLUMN base_projection_rev INTEGER NOT NULL DEFAULT 0;

ALTER TABLE job_queue
  ADD COLUMN vault_generation INTEGER NOT NULL DEFAULT 1;

ALTER TABLE job_queue
  ADD COLUMN expires_at TEXT;

ALTER TABLE action_logs
  ADD COLUMN expires_at TEXT;

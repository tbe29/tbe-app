-- MyLife Phase AI-3.1: Background Agent Platform Migration (0004)
-- Compatible with 0001_ai_gateway_init.sql, 0002_security_and_budget_hardening.sql, 0003_cloud_workspace_v2.sql
-- Rebuilds job_queue to expand lifecycle CHECK constraint and add atomic lease, debounce, hash dedup, and recovery metadata
-- while preserving 100% of existing job history and mapping triggered -> queued and failed_dlq -> failed.

CREATE TABLE IF NOT EXISTS job_queue_v4 (
  job_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  job_type TEXT NOT NULL,
  agent_key TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('P0', 'P1', 'P2', 'P3')),
  status TEXT NOT NULL CHECK (status IN (
    'idle',
    'triggered',
    'queued',
    'claimed',
    'validating',
    'gathering',
    'gathering_context',
    'planning',
    'executing',
    'verifying',
    'completed',
    'deferred',
    'retry_wait',
    'failed',
    'failed_dlq',
    'cancelled',
    'expired'
  )),
  scope TEXT NOT NULL,
  model_id TEXT,
  key_version INTEGER,
  iv TEXT,
  enc_input TEXT,
  enc_output TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  base_projection_rev INTEGER NOT NULL DEFAULT 0,
  vault_generation INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT,
  correlation_id TEXT NOT NULL DEFAULT '',
  input_hash TEXT NOT NULL DEFAULT '',
  lease_owner TEXT,
  lease_expires_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  scheduled_for TEXT NOT NULL DEFAULT '',
  debounce_until TEXT,
  deadline_at TEXT,
  cancelled_reason TEXT,
  last_heartbeat_at TEXT,
  updated_at TEXT NOT NULL DEFAULT '',
  UNIQUE (user_id, idempotency_key)
);

INSERT INTO job_queue_v4 (
  job_id, user_id, idempotency_key, job_type, agent_key, priority, status,
  scope, model_id, key_version, iv, enc_input, enc_output,
  retry_count, next_run_at, error_code, error_message,
  created_at, started_at, completed_at,
  base_projection_rev, vault_generation, expires_at,
  correlation_id, input_hash, lease_owner, lease_expires_at,
  attempt_count, next_attempt_at, scheduled_for, debounce_until,
  deadline_at, cancelled_reason, last_heartbeat_at, updated_at
)
SELECT
  job_id,
  user_id,
  idempotency_key,
  job_type,
  agent_key,
  priority,
  CASE status
    WHEN 'triggered' THEN 'queued'
    WHEN 'failed_dlq' THEN 'failed'
    ELSE status
  END,
  scope,
  model_id,
  key_version,
  iv,
  enc_input,
  enc_output,
  retry_count,
  next_run_at,
  error_code,
  error_message,
  created_at,
  started_at,
  completed_at,
  base_projection_rev,
  vault_generation,
  expires_at,
  'mig_' || job_id,
  'legacy_' || job_id,
  NULL,
  NULL,
  retry_count,
  next_run_at,
  COALESCE(next_run_at, created_at),
  NULL,
  NULL,
  NULL,
  started_at,
  COALESCE(completed_at, started_at, created_at)
FROM job_queue;

DROP TABLE job_queue;

ALTER TABLE job_queue_v4 RENAME TO job_queue;

CREATE INDEX IF NOT EXISTS idx_job_queue_user_status
  ON job_queue (user_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_job_queue_dispatch
  ON job_queue (status, priority, scheduled_for, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_job_queue_lease
  ON job_queue (status, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_job_queue_dedup_hash
  ON job_queue (user_id, job_type, input_hash, status);

CREATE INDEX IF NOT EXISTS idx_job_queue_debounce
  ON job_queue (user_id, job_type, debounce_until, status);

CREATE TABLE IF NOT EXISTS job_attempts (
  attempt_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL,
  correlation_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  execution_mode TEXT NOT NULL CHECK (execution_mode IN ('deterministic', 'ai_provider', 'system')),
  provider TEXT,
  model_id TEXT,
  outcome TEXT NOT NULL CHECK (
    outcome IN ('completed', 'deferred', 'retry_wait', 'failed', 'cancelled', 'expired', 'lease_expired')
  ),
  error_code TEXT,
  duration_ms INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE (job_id, attempt_no),
  FOREIGN KEY (job_id) REFERENCES job_queue (job_id)
);

CREATE INDEX IF NOT EXISTS idx_job_attempts_user_created
  ON job_attempts (user_id, started_at);

CREATE INDEX IF NOT EXISTS idx_job_attempts_expires
  ON job_attempts (expires_at);

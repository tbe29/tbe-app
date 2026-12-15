-- MyLife Phase AI-1: Local Synthetic AI Gateway D1 Schema
-- Target: Local Cloudflare D1 Emulator ONLY (synthetic testing, 0 VND)

CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'Test Device',
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_user
  ON pairing_codes (user_id, expires_at);

CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  public_key_spki TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_devices_user_status
  ON devices (user_id, status);

CREATE TABLE IF NOT EXISTS auth_nonces (
  device_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (device_id, nonce)
);

CREATE INDEX IF NOT EXISTS idx_auth_nonces_expires
  ON auth_nonces (expires_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS synthetic_contexts (
  context_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  is_synthetic INTEGER NOT NULL CHECK (is_synthetic = 1),
  key_version INTEGER NOT NULL,
  iv TEXT NOT NULL,
  enc_profile TEXT NOT NULL,
  timezone TEXT NOT NULL,
  source_version INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_synthetic_contexts_user
  ON synthetic_contexts (user_id, updated_at);

CREATE TABLE IF NOT EXISTS agent_state (
  user_id TEXT NOT NULL,
  agent_key TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('active', 'paused', 'safe_mode', 'emergency_stop')),
  last_run_at TEXT,
  last_error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  circuit_open_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, agent_key)
);

CREATE TABLE IF NOT EXISTS budget_policies (
  user_id TEXT PRIMARY KEY,
  ai_data_mode TEXT NOT NULL CHECK (ai_data_mode IN ('synthetic_only', 'personal_paid_blocked')),
  billing_mode TEXT NOT NULL CHECK (billing_mode IN ('mock_free', 'free_synthetic_only', 'billing_unverified')),
  paid_api_locked INTEGER NOT NULL DEFAULT 1 CHECK (paid_api_locked IN (0, 1)),
  monthly_hard_cap_vnd INTEGER NOT NULL DEFAULT 50000,
  internal_stop_vnd INTEGER NOT NULL DEFAULT 45000,
  daily_hard_cap_vnd INTEGER NOT NULL DEFAULT 1600,
  max_tokens_per_call INTEGER NOT NULL DEFAULT 4000,
  max_output_tokens INTEGER NOT NULL DEFAULT 1000,
  max_jobs_per_day INTEGER NOT NULL DEFAULT 25,
  max_retries_per_job INTEGER NOT NULL DEFAULT 2,
  max_concurrency INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_ledger (
  usage_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT,
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  agent_key TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  estimated_cost_vnd INTEGER NOT NULL,
  usage_date TEXT NOT NULL,
  usage_month TEXT NOT NULL,
  billing_mode TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_ledger_user_month
  ON usage_ledger (user_id, usage_month, usage_date);

CREATE TABLE IF NOT EXISTS job_queue (
  job_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  job_type TEXT NOT NULL,
  agent_key TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('P0', 'P1', 'P2', 'P3')),
  status TEXT NOT NULL CHECK (status IN (
    'idle', 'triggered', 'validating', 'gathering',
    'planning', 'executing', 'verifying',
    'completed', 'deferred', 'failed', 'failed_dlq'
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
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_job_queue_user_status
  ON job_queue (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS action_logs (
  action_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT,
  agent_source TEXT NOT NULL,
  action_type TEXT NOT NULL,
  guard_level TEXT NOT NULL CHECK (guard_level IN ('L1', 'L2', 'L3')),
  status TEXT NOT NULL CHECK (status IN (
    'applied', 'pending_confirm', 'rejected', 'blocked', 'failed_validation', 'deferred'
  )),
  key_version INTEGER,
  iv TEXT,
  enc_detail TEXT,
  reversible INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_action_logs_user_created
  ON action_logs (user_id, created_at);

CREATE TABLE IF NOT EXISTS security_audit_logs (
  audit_id TEXT PRIMARY KEY,
  user_id TEXT,
  device_id TEXT,
  event_type TEXT NOT NULL,
  outcome TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_security_audit_created
  ON security_audit_logs (created_at);

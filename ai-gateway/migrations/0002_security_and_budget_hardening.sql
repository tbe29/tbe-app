-- MyLife Phase AI-1.1: Security, Timezone & Atomic Budget Hardening

ALTER TABLE budget_policies
  ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh';

ALTER TABLE usage_ledger
  ADD COLUMN attempt_no INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_ledger_idempotent
  ON usage_ledger (user_id, job_id, attempt_no)
  WHERE job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS budget_reservations (
  reservation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL,
  reserved_vnd INTEGER NOT NULL,
  usage_date TEXT NOT NULL,
  usage_month TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'released')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, job_id, attempt_no)
);

CREATE INDEX IF NOT EXISTS idx_budget_reservations_active
  ON budget_reservations (user_id, status, expires_at);

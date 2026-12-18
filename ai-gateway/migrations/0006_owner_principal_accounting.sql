-- MyLife WS1 (M-1): Server-Verified Owner Principal Accounting Boundary
-- Binds authentication, reservations, usage ledger, and retained budget counters
-- to a server-verified owner_principal_id so creating new workspaces or switching
-- user_id/device_id cannot reset monthly/daily spending or job limits.

ALTER TABLE pairing_codes
  ADD COLUMN owner_principal_id TEXT NOT NULL DEFAULT '';

ALTER TABLE devices
  ADD COLUMN owner_principal_id TEXT NOT NULL DEFAULT '';

ALTER TABLE users
  ADD COLUMN owner_principal_id TEXT NOT NULL DEFAULT '';

ALTER TABLE usage_ledger
  ADD COLUMN owner_principal_id TEXT NOT NULL DEFAULT '';

ALTER TABLE budget_reservations
  ADD COLUMN owner_principal_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_devices_owner_principal
  ON devices (owner_principal_id, status);

CREATE INDEX IF NOT EXISTS idx_usage_ledger_owner_month
  ON usage_ledger (owner_principal_id, usage_month, usage_date);

CREATE INDEX IF NOT EXISTS idx_budget_reservations_owner_active
  ON budget_reservations (owner_principal_id, status, expires_at);

CREATE TABLE IF NOT EXISTS owner_budget_month_counters (
  owner_principal_id TEXT NOT NULL,
  usage_month TEXT NOT NULL,
  retained_cost_vnd INTEGER NOT NULL DEFAULT 0,
  retained_calls INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_principal_id, usage_month)
);

CREATE INDEX IF NOT EXISTS idx_owner_budget_month_expires
  ON owner_budget_month_counters (expires_at);

CREATE TABLE IF NOT EXISTS owner_budget_day_counters (
  owner_principal_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  retained_cost_vnd INTEGER NOT NULL DEFAULT 0,
  retained_calls INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_principal_id, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_owner_budget_day_expires
  ON owner_budget_day_counters (expires_at);

-- MyLife AI-6.14.1 HIGH-2C: Retain daily usage cost and call count across workspace deletion
CREATE TABLE IF NOT EXISTS budget_day_counters (
  user_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  retained_cost_vnd INTEGER NOT NULL DEFAULT 0,
  retained_calls INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_budget_day_counters_expires
  ON budget_day_counters (expires_at);

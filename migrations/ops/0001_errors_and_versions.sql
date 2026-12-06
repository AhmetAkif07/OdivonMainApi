-- Faz 2.2: platform error logs and the app version each tenant runs, out of Firestore.
-- Applied with `wrangler d1 migrations apply odivon-ops-db --remote` (CI) and by the local SQLite
-- adapter (src/shared/ops-db/sqlite-ops-db.ts) for development and tests.

CREATE TABLE IF NOT EXISTS error_logs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  request_id TEXT,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT,
  uid TEXT,
  tenant_id TEXT,
  module TEXT,
  client_version TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_logs_status_created ON error_logs (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_logs_code_created ON error_logs (code, created_at DESC);

CREATE TABLE IF NOT EXISTS client_versions (
  tenant_id TEXT NOT NULL,
  module TEXT NOT NULL,
  version TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_seen_by TEXT,
  PRIMARY KEY (tenant_id, module)
);

CREATE TABLE IF NOT EXISTS client_version_events (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  module TEXT NOT NULL,
  from_version TEXT,
  to_version TEXT NOT NULL,
  at TEXT NOT NULL,
  user_id TEXT,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_client_version_events_tenant_at ON client_version_events (tenant_id, at DESC);

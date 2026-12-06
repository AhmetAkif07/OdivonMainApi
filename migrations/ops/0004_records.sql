-- Faz 2.5: short-lived and per-recipient records out of Firestore: clinic pager calls,
-- notifications, booking OTPs, diet chat messages, SaaS notices. One table for all of them:
-- `kind` is the Firestore collection a row replaces, `owner_id` the recipient / member / client
-- the readers filter on, `expires_at` when the daily retention job deletes the row.
CREATE TABLE IF NOT EXISTS tenant_records (
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  owner_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  doc_json TEXT NOT NULL,
  PRIMARY KEY (tenant_id, kind, id)
);
CREATE INDEX IF NOT EXISTS idx_tenant_records_created ON tenant_records (tenant_id, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenant_records_owner ON tenant_records (tenant_id, kind, owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenant_records_expires ON tenant_records (expires_at);

-- Retention scans of the 2.4 tables.
CREATE INDEX IF NOT EXISTS idx_access_logs_created_all ON access_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_parking_device_events_received ON parking_device_events (received_at);

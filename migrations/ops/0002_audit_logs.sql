-- Faz 2.3: every module's audit trail (gymAuditLogs, hairAuditLogs, platformAuditLogs, ...) in one
-- table. `source` is the former Firestore collection name, `doc_json` the entry exactly as it was
-- stored there; the other columns are copied out of it for filtering.

CREATE TABLE IF NOT EXISTS audit_logs (
  tenant_id TEXT NOT NULL, -- '' for platform entries without a tenant
  source TEXT NOT NULL,
  id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  actor_id TEXT,
  action TEXT,
  entity TEXT,
  entity_id TEXT,
  target_id TEXT,
  doc_json TEXT NOT NULL,
  PRIMARY KEY (tenant_id, source, id)
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_source_created ON audit_logs (tenant_id, source, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_source_created ON audit_logs (source, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs (tenant_id, source, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs (tenant_id, source, target_id, created_at DESC);

-- Gym entries name every member they touched (memberIds): one row per member for the "Geçmiş" tab.
CREATE TABLE IF NOT EXISTS audit_log_members (
  tenant_id TEXT NOT NULL,
  source TEXT NOT NULL,
  member_id TEXT NOT NULL,
  id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, source, member_id, id)
);
CREATE INDEX IF NOT EXISTS idx_audit_log_members_created ON audit_log_members (tenant_id, source, member_id, created_at DESC);

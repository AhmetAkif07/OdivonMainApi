-- Faz 2.4: turnstile events, the turnstile sync queue and the parking agent queues, out of Firestore.
-- doc_json keeps each record exactly as it was stored in Firestore; the columns are copies of the
-- fields the queries filter or order on.

-- gymAccessLogs: one row per turnstile / manual / QR event.
CREATE TABLE IF NOT EXISTS access_logs (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  at TEXT NOT NULL,         -- event time: timestamp, else created_at
  user_id TEXT,
  card TEXT,
  gate_id TEXT,
  direction TEXT,
  status TEXT,
  doc_json TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_access_logs_created ON access_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_access_logs_user ON access_logs (tenant_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_access_logs_card ON access_logs (tenant_id, card, created_at DESC);

-- gymDeviceCommands (kind user_sync): desired state of one member on one gate, leased to agents.
CREATE TABLE IF NOT EXISTS gym_device_sync (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  gate_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL,
  lease_until TEXT,
  updated_at TEXT NOT NULL,
  doc_json TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_gym_device_sync_gate_status ON gym_device_sync (tenant_id, gate_id, status, updated_at);
CREATE INDEX IF NOT EXISTS idx_gym_device_sync_updated ON gym_device_sync (tenant_id, updated_at DESC);

-- parkingDeviceEvents: idempotent intake of parking agent events.
CREATE TABLE IF NOT EXISTS parking_device_events (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  processed INTEGER NOT NULL DEFAULT 0,
  received_at TEXT NOT NULL,
  doc_json TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

-- parkingDeviceCommands: manual overrides waiting for a parking agent.
CREATE TABLE IF NOT EXISTS parking_device_commands (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  lane_id TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  doc_json TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_parking_device_commands_status ON parking_device_commands (tenant_id, status, created_at);

-- One-off per-tenant moves of Firestore state into D1 (e.g. the sync queue), and markers such as
-- the time a tenant's first event went to D1.
CREATE TABLE IF NOT EXISTS tenant_markers (
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (tenant_id, name)
);

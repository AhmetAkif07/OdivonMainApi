-- WhatsApp Cloud API, shared by every product (docs/meta-whatsapp-entegrasyon-plani.md).
-- One Meta app, one webhook: every customer's Messaging account (WABA) sends its events to
-- /api/v1/whatsapp/webhook, which finds the tenant and product through wa_numbers. Nothing here
-- is read from or written to Firestore.

-- A connected Messaging account (WABA). kind 'customer': the tenant's own account, connected through
-- Embedded Signup, with its own business token (AES-256-GCM, WHATSAPP_TOKENS_ENC_KEY).
-- kind 'platform': an account in Odivon's own portfolio, used with the WHATSAPP_ACCESS_TOKEN secret.
CREATE TABLE IF NOT EXISTS wa_accounts (
  waba_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'customer',
  business_id TEXT,
  name TEXT,
  token_enc TEXT,
  token_expires_at TEXT,
  has_payment_method INTEGER,
  onboarding TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  status_detail TEXT,
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_accounts_tenant ON wa_accounts (tenant_id);

-- A business phone number. inbound_product receives incoming messages; products lists (JSON) the
-- products allowed to send from it. waba_id is NULL for numbers linked by id only (beauty's old
-- manual linking), which use the platform token.
CREATE TABLE IF NOT EXISTS wa_numbers (
  phone_number_id TEXT PRIMARY KEY,
  waba_id TEXT,
  tenant_id TEXT NOT NULL,
  branch_id TEXT,
  inbound_product TEXT,
  products TEXT NOT NULL DEFAULT '[]',
  display_phone TEXT,
  verified_name TEXT,
  name_status TEXT,
  quality_rating TEXT,
  messaging_limit TEXT,
  status TEXT,
  pin_enc TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_numbers_tenant ON wa_numbers (tenant_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_wa_numbers_waba ON wa_numbers (waba_id);

-- Message templates as Meta reports them (status, quality, category), per account.
CREATE TABLE IF NOT EXISTS wa_templates (
  waba_id TEXT NOT NULL,
  name TEXT NOT NULL,
  language TEXT NOT NULL,
  template_id TEXT,
  category TEXT,
  status TEXT,
  quality TEXT,
  reason TEXT,
  library_version INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (waba_id, name, language)
);
CREATE INDEX IF NOT EXISTS idx_wa_templates_id ON wa_templates (template_id);

-- Outgoing messages and their delivery status. status only moves forward
-- (accepted < sent < delivered < read; failed is final), whatever order the webhooks arrive in.
CREATE TABLE IF NOT EXISTS wa_messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product TEXT,
  phone_number_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  wamid TEXT,
  kind TEXT NOT NULL,
  template_name TEXT,
  status TEXT NOT NULL,
  status_rank INTEGER NOT NULL DEFAULT 0,
  pricing_category TEXT,
  billable INTEGER,
  error_code INTEGER,
  error_detail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_messages_wamid ON wa_messages (wamid) WHERE wamid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wa_messages_tenant ON wa_messages (tenant_id, created_at DESC);

-- People who wrote to a number: last_inbound_at opens the 24-hour customer service window.
-- marketing_opt_out is set when they stop marketing messages (error 131050) or ask to stop.
CREATE TABLE IF NOT EXISTS wa_contacts (
  phone_number_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  profile_name TEXT,
  last_inbound_at TEXT,
  marketing_opt_out INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (phone_number_id, wa_id)
);
CREATE INDEX IF NOT EXISTS idx_wa_contacts_tenant ON wa_contacts (tenant_id);

-- Meta retries webhooks for up to 7 days and may send an event twice: each processed event's key
-- is kept here (src/shared/ops-db/retention.ts deletes rows older than OPS_RETENTION_DAYS).
CREATE TABLE IF NOT EXISTS wa_webhook_events (
  event_key TEXT PRIMARY KEY,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_webhook_events_received ON wa_webhook_events (received_at);

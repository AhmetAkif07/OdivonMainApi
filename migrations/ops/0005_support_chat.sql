-- Canlı destek (live support chat): one shared inbox for every product that signs in through
-- MainAPI. Conversations and messages live here, not in Firestore, so reading a chat never
-- touches the Firestore read quota. New-message signals go over the LIVE_HUB Durable Object
-- (tenant hub for the user, the `__platform__` hub for the management panel).
CREATE TABLE IF NOT EXISTS support_conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  tenant_name TEXT,
  product TEXT,
  user_id TEXT NOT NULL,
  user_name TEXT,
  user_email TEXT,
  subject TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  assigned_to TEXT,
  unread_agent INTEGER NOT NULL DEFAULT 0,
  unread_user INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT NOT NULL,
  last_message_preview TEXT,
  last_author TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_support_conv_last ON support_conversations (last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_conv_user ON support_conversations (tenant_id, user_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_conv_product ON support_conversations (product, status, last_message_at DESC);

CREATE TABLE IF NOT EXISTS support_messages (
  conversation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  author TEXT NOT NULL,
  author_id TEXT,
  author_name TEXT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, id)
);

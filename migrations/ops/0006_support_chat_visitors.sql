-- Canlı destek on the products' public landing pages: visitors chat without signing in.
-- channel 'web' rows use tenant_id '__visitor__' and a random visitor id as user_id; the visitor
-- proves the conversation is theirs with a secret token whose SHA-256 is kept here.
ALTER TABLE support_conversations ADD COLUMN channel TEXT NOT NULL DEFAULT 'app';
ALTER TABLE support_conversations ADD COLUMN visitor_token_hash TEXT;
ALTER TABLE support_conversations ADD COLUMN page_url TEXT;
CREATE INDEX IF NOT EXISTS idx_support_conv_channel ON support_conversations (channel, last_message_at DESC);

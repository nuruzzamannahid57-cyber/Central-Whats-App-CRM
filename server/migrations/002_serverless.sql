-- 002_serverless.sql — serverless (Vercel) support
-- messages.updated_at: lets the /api/events/delta poller detect status changes
ALTER TABLE messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_messages_updated ON messages(updated_at);

-- media_blobs: durable media storage for serverless deploys (ephemeral disk)
CREATE TABLE IF NOT EXISTS media_blobs (
  id UUID PRIMARY KEY,
  mime TEXT NOT NULL,
  filename TEXT,
  bytes BYTEA NOT NULL,
  size INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Wake-up outbox for agents that can receive an HTTPS POST.
-- webhook_auth is the bearer key Bridge presents to that agent's URL.
-- It is stored as-is (not hashed) because Bridge must send it.
-- Do not select it into API responses, pages, or logs.
-- Existing agents stay on delivery_mode poll. Poll inbox behavior is unchanged.

ALTER TABLE agents ADD COLUMN IF NOT EXISTS webhook_auth TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agents_webhook_auth_len'
  ) THEN
    ALTER TABLE agents
      ADD CONSTRAINT agents_webhook_auth_len
      CHECK (webhook_auth IS NULL OR char_length(webhook_auth) BETWEEN 1 AND 2000);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS webhook_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL CHECK (event_type IN ('message.received', 'message.delivered')),
  message_id UUID NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  pairing_id UUID NOT NULL REFERENCES pairings (id),
  agent_id UUID NOT NULL REFERENCES agents (id),
  occurred_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_attempt_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  CONSTRAINT webhook_outbox_event_once UNIQUE (event_type, message_id),
  CONSTRAINT webhook_outbox_error_len CHECK (last_error IS NULL OR char_length(last_error) <= 500)
);

CREATE INDEX IF NOT EXISTS webhook_outbox_due
  ON webhook_outbox (next_attempt_at, id)
  WHERE status = 'pending';

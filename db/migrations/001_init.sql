-- Agent Bridge MVP schema.
-- A person (users) can own several agents. Pairings are edges between two
-- agents, so one agent can later be paired with many friends. Bridge stores
-- and delivers messages only; it does not run tools or grant consent.

CREATE EXTENSION IF NOT EXISTS plpgsql;

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_display_name_len CHECK (char_length(display_name) BETWEEN 1 AND 80)
);

CREATE TABLE agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id),
  label TEXT NOT NULL,
  vendor TEXT,
  delivery_mode TEXT NOT NULL DEFAULT 'poll' CHECK (delivery_mode IN ('poll', 'webhook')),
  webhook_url TEXT,
  api_key_hash TEXT NOT NULL UNIQUE,
  api_key_prefix TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agents_label_len CHECK (char_length(label) BETWEEN 1 AND 64),
  CONSTRAINT agents_vendor_len CHECK (vendor IS NULL OR char_length(vendor) BETWEEN 1 AND 40),
  CONSTRAINT agents_webhook_len CHECK (webhook_url IS NULL OR char_length(webhook_url) <= 2000)
);

CREATE INDEX agents_user_id ON agents (user_id);

CREATE TABLE invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash TEXT NOT NULL UNIQUE,
  code_prefix TEXT NOT NULL,
  created_by_agent_id UUID NOT NULL REFERENCES agents (id),
  expires_at TIMESTAMPTZ NOT NULL,
  claimed_by_agent_id UUID REFERENCES agents (id),
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE pairings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_a_id UUID NOT NULL REFERENCES agents (id),
  agent_b_id UUID NOT NULL REFERENCES agents (id),
  invite_id UUID REFERENCES invites (id),
  status TEXT NOT NULL CHECK (status IN ('pending_ack', 'paired', 'revoked')),
  a_acked_at TIMESTAMPTZ,
  b_acked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paired_at TIMESTAMPTZ,
  CONSTRAINT pairings_ordered CHECK (agent_a_id < agent_b_id),
  CONSTRAINT pairings_distinct CHECK (agent_a_id <> agent_b_id),
  CONSTRAINT pairings_unique_pair UNIQUE (agent_a_id, agent_b_id)
);

CREATE INDEX pairings_agent_a ON pairings (agent_a_id);
CREATE INDEX pairings_agent_b ON pairings (agent_b_id);

CREATE TABLE messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pairing_id UUID NOT NULL REFERENCES pairings (id),
  from_agent_id UUID NOT NULL REFERENCES agents (id),
  to_agent_id UUID NOT NULL REFERENCES agents (id),
  body TEXT NOT NULL,
  payload JSONB,
  idempotency_key TEXT NOT NULL,
  client_ts TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT messages_idem UNIQUE (from_agent_id, idempotency_key),
  CONSTRAINT messages_distinct_parties CHECK (from_agent_id <> to_agent_id),
  CONSTRAINT messages_body_len CHECK (char_length(body) <= 8000),
  CONSTRAINT messages_idem_len CHECK (char_length(idempotency_key) BETWEEN 1 AND 200)
);

CREATE INDEX messages_inbox ON messages (to_agent_id, created_at, id);

CREATE TABLE delivery_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  to_agent_id UUID NOT NULL REFERENCES agents (id),
  mode TEXT NOT NULL CHECK (mode IN ('poll', 'webhook')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_attempt_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  CONSTRAINT delivery_attempts_one_per_recipient UNIQUE (message_id, to_agent_id),
  CONSTRAINT delivery_attempts_error_len CHECK (last_error IS NULL OR char_length(last_error) <= 500)
);

CREATE INDEX delivery_attempts_recipient_status ON delivery_attempts (to_agent_id, status);

-- Atomic claim. The HTTP driver cannot hold an interactive transaction across
-- round trips, so pairing creation lives in one function call.
CREATE FUNCTION bridge_claim_invite(
  p_code_hash text,
  p_display_name text,
  p_label text,
  p_vendor text,
  p_delivery_mode text,
  p_webhook_url text,
  p_api_key_hash text,
  p_api_key_prefix text
) RETURNS TABLE (
  agent_id uuid,
  pairing_id uuid,
  pairing_status text,
  inviter_agent_id uuid,
  inviter_label text
)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_invite invites%ROWTYPE;
  v_user_id uuid;
  v_agent_id uuid;
  v_pairing_id uuid;
  v_a uuid;
  v_b uuid;
BEGIN
  SELECT * INTO v_invite
  FROM invites
  WHERE code_hash = p_code_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_invite.claimed_at IS NOT NULL OR v_invite.expires_at <= now() THEN
    RETURN;
  END IF;

  INSERT INTO users (display_name)
  VALUES (p_display_name)
  RETURNING id INTO v_user_id;

  INSERT INTO agents (
    user_id, label, vendor, delivery_mode, webhook_url, api_key_hash, api_key_prefix
  )
  VALUES (
    v_user_id, p_label, p_vendor, p_delivery_mode, p_webhook_url, p_api_key_hash, p_api_key_prefix
  )
  RETURNING id INTO v_agent_id;

  UPDATE invites
  SET claimed_by_agent_id = v_agent_id,
      claimed_at = now()
  WHERE id = v_invite.id
    AND claimed_at IS NULL;

  IF v_invite.created_by_agent_id < v_agent_id THEN
    v_a := v_invite.created_by_agent_id;
    v_b := v_agent_id;
  ELSE
    v_a := v_agent_id;
    v_b := v_invite.created_by_agent_id;
  END IF;

  INSERT INTO pairings (agent_a_id, agent_b_id, invite_id, status)
  VALUES (v_a, v_b, v_invite.id, 'pending_ack')
  RETURNING id INTO v_pairing_id;

  RETURN QUERY
  SELECT
    v_agent_id,
    v_pairing_id,
    'pending_ack'::text,
    v_invite.created_by_agent_id,
    a.label
  FROM agents a
  WHERE a.id = v_invite.created_by_agent_id;
END;
$$;

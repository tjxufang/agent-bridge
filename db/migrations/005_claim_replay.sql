-- Replay a successful claim for 10 minutes.
-- agents.api_key_hash stays a SHA-256. The original 201 JSON, which includes
-- the API key, is stored only as AES-256-GCM ciphertext. The idempotency key
-- is stored only as a SHA-256 hash. Expired rows are deleted on the next claim
-- and are never returned. Do not log the nonce, the ciphertext, or the key.
-- Keep the 10-minute interval in sync with CLAIM_REPLAY_WINDOW_MINUTES.

CREATE TABLE IF NOT EXISTS claim_replays (
  idempotency_key_hash TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT claim_replays_key_hash_len CHECK (char_length(idempotency_key_hash) = 64),
  CONSTRAINT claim_replays_code_hash_len CHECK (char_length(code_hash) = 64),
  CONSTRAINT claim_replays_nonce_len CHECK (char_length(nonce) BETWEEN 1 AND 128),
  CONSTRAINT claim_replays_ciphertext_len CHECK (char_length(ciphertext) BETWEEN 1 AND 20000)
);

CREATE INDEX IF NOT EXISTS claim_replays_expires_at ON claim_replays (expires_at);
CREATE INDEX IF NOT EXISTS claim_replays_code_hash ON claim_replays (code_hash);

CREATE OR REPLACE FUNCTION bridge_claim_with_replay(
  p_code_hash text,
  p_idempotency_key_hash text,
  p_display_name text,
  p_label text,
  p_vendor text,
  p_delivery_mode text,
  p_webhook_url text,
  p_api_key_hash text,
  p_api_key_prefix text,
  p_user_id uuid,
  p_agent_id uuid,
  p_pairing_id uuid,
  p_replay_nonce text,
  p_replay_ciphertext text
) RETURNS TABLE (
  outcome text,
  replay_nonce text,
  replay_ciphertext text
)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_invite invites%ROWTYPE;
  v_bound_code text;
  v_nonce text;
  v_ciphertext text;
  v_a uuid;
  v_b uuid;
BEGIN
  DELETE FROM claim_replays WHERE expires_at <= now();

  -- One in-flight claim per idempotency key, so two codes cannot both win.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key_hash, 0));

  DELETE FROM claim_replays
  WHERE idempotency_key_hash = p_idempotency_key_hash
    AND expires_at <= now();

  SELECT code_hash, nonce, ciphertext
  INTO v_bound_code, v_nonce, v_ciphertext
  FROM claim_replays
  WHERE idempotency_key_hash = p_idempotency_key_hash
    AND expires_at > now()
  FOR UPDATE;

  IF FOUND THEN
    IF v_bound_code = p_code_hash THEN
      RETURN QUERY SELECT 'replay'::text, v_nonce, v_ciphertext;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'mismatch'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT * INTO v_invite
  FROM invites
  WHERE code_hash = p_code_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'missing'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  IF v_invite.claimed_at IS NOT NULL THEN
    RETURN QUERY SELECT 'claimed'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  IF v_invite.expires_at <= now() THEN
    RETURN QUERY SELECT 'expired'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  INSERT INTO users (id, display_name)
  VALUES (p_user_id, p_display_name);

  INSERT INTO agents (
    id, user_id, label, vendor, delivery_mode, webhook_url, api_key_hash, api_key_prefix
  )
  VALUES (
    p_agent_id,
    p_user_id,
    p_label,
    p_vendor,
    p_delivery_mode,
    p_webhook_url,
    p_api_key_hash,
    p_api_key_prefix
  );

  UPDATE invites
  SET claimed_by_agent_id = p_agent_id,
      claimed_at = now()
  WHERE id = v_invite.id
    AND claimed_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite claim lost the row' USING ERRCODE = '40001';
  END IF;

  IF v_invite.created_by_agent_id < p_agent_id THEN
    v_a := v_invite.created_by_agent_id;
    v_b := p_agent_id;
  ELSE
    v_a := p_agent_id;
    v_b := v_invite.created_by_agent_id;
  END IF;

  INSERT INTO pairings (id, agent_a_id, agent_b_id, invite_id, status)
  VALUES (p_pairing_id, v_a, v_b, v_invite.id, 'pending_ack');

  INSERT INTO claim_replays (
    idempotency_key_hash, code_hash, nonce, ciphertext, expires_at
  )
  VALUES (
    p_idempotency_key_hash,
    p_code_hash,
    p_replay_nonce,
    p_replay_ciphertext,
    now() + interval '10 minutes'
  );

  RETURN QUERY SELECT 'created'::text, NULL::text, NULL::text;
END;
$$;

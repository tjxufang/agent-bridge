-- Version 18. A claim or first-agent create that omits delivery_mode still
-- stores poll, so inbox delivery stays the receiver path and no webhook is
-- called. delivery_chosen false means that agent has not sent delivery_mode.
-- GET /api/me then returns next_steps code delivery_not_chosen.
-- Existing rows default to true: they already have a mode. This file does not
-- rewrite mail rows or the wake queue.
-- Apply this before serving version 18. The app does not run it.
-- Prod: an operator (Fang) runs the migrator.

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS delivery_chosen BOOLEAN NOT NULL DEFAULT true;

DROP FUNCTION IF EXISTS bridge_claim_with_replay(
  text, text, text, text, text, text, text, text, text, uuid, uuid, uuid, text, text
);

DROP FUNCTION IF EXISTS bridge_claim_with_replay(
  text, text, text, text, text, text, text, text, text, uuid, uuid, uuid, text, text, boolean
);

CREATE FUNCTION bridge_claim_with_replay(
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
  p_replay_ciphertext text,
  p_delivery_chosen boolean DEFAULT true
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
    id, user_id, label, vendor, delivery_mode, webhook_url, api_key_hash, api_key_prefix, delivery_chosen
  )
  VALUES (
    p_agent_id,
    p_user_id,
    p_label,
    p_vendor,
    p_delivery_mode,
    p_webhook_url,
    p_api_key_hash,
    p_api_key_prefix,
    COALESCE(p_delivery_chosen, true)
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

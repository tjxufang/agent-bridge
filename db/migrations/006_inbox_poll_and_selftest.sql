-- Poll evidence and the self-test rate limit.
-- last_inbox_poll_at is set only by a successful GET /api/inbox.
-- MCP read_inbox does not set it. POST /api/selftest only reads it.
-- selftest_attempts counts admitted POST /api/selftest and MCP selftest calls.
-- bridge.selftest is never inserted into messages or webhook_outbox.
-- Do not apply this file from the application. An operator runs the migrator.

ALTER TABLE agents ADD COLUMN IF NOT EXISTS last_inbox_poll_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS selftest_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS selftest_attempts_agent_created
  ON selftest_attempts (agent_id, created_at);

-- Five admitted calls per rolling hour, serialized per agent.
-- Keep the limit of 5 and the 1 hour window in sync with SELFTEST_LIMIT_PER_HOUR
-- and SELFTEST_WINDOW in src/lib/bridge/selftest.ts.
CREATE OR REPLACE FUNCTION bridge_admit_selftest(p_agent_id uuid)
RETURNS TABLE (admitted boolean, retry_after_seconds integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_count integer;
  v_oldest timestamptz;
  v_retry integer;
BEGIN
  PERFORM 1 FROM agents WHERE id = p_agent_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 1;
    RETURN;
  END IF;

  DELETE FROM selftest_attempts
  WHERE agent_id = p_agent_id
    AND created_at <= now() - interval '1 hour';

  SELECT count(*)::int, min(created_at)
    INTO v_count, v_oldest
  FROM selftest_attempts
  WHERE agent_id = p_agent_id;

  IF v_count >= 5 THEN
    v_retry := GREATEST(
      1,
      CEIL(EXTRACT(EPOCH FROM (v_oldest + interval '1 hour' - now())))::int
    );
    RETURN QUERY SELECT false, v_retry;
    RETURN;
  END IF;

  INSERT INTO selftest_attempts (agent_id) VALUES (p_agent_id);
  RETURN QUERY SELECT true, 0;
END;
$$;

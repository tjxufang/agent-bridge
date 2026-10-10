-- Structured message kinds v1. Additive. Existing rows stay text-only:
-- kind, data, and in_reply_to are null, and payload (the json field) is unchanged.
--
-- Column layout:
--   messages.body         required text (human-readable fallback)
--   messages.payload      free-form json, unchanged
--   messages.kind         null, or time_proposal.v1 | reply.v1 | question.v1
--   messages.data         validated JSON object; null exactly when kind is null
--   messages.in_reply_to  optional message id; reply.v1 requires it
--
-- The API stores an unknown kind as text: kind and data stay null, and the
-- unvalidated data is not written. messages_kind_known still allows only the
-- three v1 kinds or null, so a raw insert of another kind fails. Receivers
-- that do not implement a kind treat it as text.
-- in_reply_to, when set, must be a message on the same pairing. The API returns
-- the same reason for a missing id and for an id on another pairing.

ALTER TABLE messages ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS data JSONB;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS in_reply_to UUID;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_in_reply_to_fk') THEN
    ALTER TABLE messages
      ADD CONSTRAINT messages_in_reply_to_fk
      FOREIGN KEY (in_reply_to) REFERENCES messages (id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_kind_known') THEN
    ALTER TABLE messages
      ADD CONSTRAINT messages_kind_known
      CHECK (kind IS NULL OR kind IN ('time_proposal.v1', 'reply.v1', 'question.v1'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_kind_data_pair') THEN
    ALTER TABLE messages
      ADD CONSTRAINT messages_kind_data_pair
      CHECK (
        (kind IS NULL AND data IS NULL)
        OR (kind IS NOT NULL AND data IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_reply_needs_parent') THEN
    ALTER TABLE messages
      ADD CONSTRAINT messages_reply_needs_parent
      CHECK (kind IS DISTINCT FROM 'reply.v1' OR in_reply_to IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS messages_in_reply_to
  ON messages (in_reply_to)
  WHERE in_reply_to IS NOT NULL;

CREATE OR REPLACE FUNCTION bridge_message_same_pairing()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  parent_pairing uuid;
BEGIN
  IF NEW.in_reply_to IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT pairing_id INTO parent_pairing
  FROM messages
  WHERE id = NEW.in_reply_to;

  IF parent_pairing IS NULL OR parent_pairing IS DISTINCT FROM NEW.pairing_id THEN
    RAISE EXCEPTION 'in_reply_to must reference a message in the same pairing'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS messages_in_reply_to_same_pairing ON messages;

CREATE TRIGGER messages_in_reply_to_same_pairing
  BEFORE INSERT OR UPDATE OF in_reply_to, pairing_id ON messages
  FOR EACH ROW
  EXECUTE FUNCTION bridge_message_same_pairing();

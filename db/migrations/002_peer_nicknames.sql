-- Nicknames live on the pairing row, one column per side.
-- a_calls_b is the nickname agent A uses for agent B.
-- b_calls_a is the nickname agent B uses for agent A.
-- Null means that side has not set a nickname. Existing rows stay valid.

ALTER TABLE pairings ADD COLUMN IF NOT EXISTS a_calls_b TEXT;
ALTER TABLE pairings ADD COLUMN IF NOT EXISTS b_calls_a TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pairings_a_calls_b_len'
  ) THEN
    ALTER TABLE pairings
      ADD CONSTRAINT pairings_a_calls_b_len
      CHECK (
        a_calls_b IS NULL
        OR (
          char_length(a_calls_b) BETWEEN 1 AND 64
          AND a_calls_b = btrim(a_calls_b)
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pairings_b_calls_a_len'
  ) THEN
    ALTER TABLE pairings
      ADD CONSTRAINT pairings_b_calls_a_len
      CHECK (
        b_calls_a IS NULL
        OR (
          char_length(b_calls_a) BETWEEN 1 AND 64
          AND b_calls_a = btrim(b_calls_a)
        )
      );
  END IF;
END $$;

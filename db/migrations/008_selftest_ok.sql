-- Time of the last webhook selftest that returned HTTP 2xx.
-- Read only to decide webhook_failing / peer_delivery. A failed probe does not set it.
-- Poll-mode selftest does not set it. This does not rewrite wake rows or inbox rows.
-- Do not apply this file from the application. An operator runs the migrator.

ALTER TABLE agents ADD COLUMN IF NOT EXISTS last_selftest_ok_at TIMESTAMPTZ;

-- Per-agent webhook body format. Default standard keeps existing wakes unchanged.
-- claude_routine is the Anthropic Claude Code Routines fire adapter.
-- Do not apply this file from the application. An operator runs the migrator.

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS webhook_format TEXT NOT NULL DEFAULT 'standard';

ALTER TABLE agents
  ADD CONSTRAINT agents_webhook_format_known
  CHECK (webhook_format IN ('standard', 'claude_routine'));

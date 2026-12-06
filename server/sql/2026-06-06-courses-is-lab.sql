-- Tutorial/Lab tag for modules (label only; attendance math is unchanged).
-- The server also runs this idempotently on boot (server/src/schema.ts), so
-- running it manually is optional. It is additive and safe to re-run.

ALTER TABLE courses
  ADD COLUMN IF NOT EXISTS is_lab BOOLEAN NOT NULL DEFAULT FALSE;

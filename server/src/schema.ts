import { query } from './db.js';

/**
 * Idempotent, additive schema bootstrap. Never drops or truncates data.
 * Memoised so a warm server instance runs it at most once.
 */
let bootstrap: Promise<void> | null = null;

async function runBootstrap(): Promise<void> {
  await query(
    `ALTER TABLE courses
       ADD COLUMN IF NOT EXISTS is_lab BOOLEAN NOT NULL DEFAULT FALSE`,
  );

  // Per-week schedule snapshots. Editing a week writes here, so the default
  // template (timetable_slots) and every other week stay untouched.
  await query(
    `CREATE TABLE IF NOT EXISTS timetable_week_schedules (
       week_start DATE PRIMARY KEY,
       entries JSONB NOT NULL DEFAULT '[]'::jsonb,
       updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
  );
}

export function ensureSchema(): Promise<void> {
  if (!bootstrap) {
    bootstrap = runBootstrap().catch((err) => {
      // Allow a later request to retry after a transient failure.
      bootstrap = null;
      throw err;
    });
  }
  return bootstrap;
}

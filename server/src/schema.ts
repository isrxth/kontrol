import { query } from './db.js';

/**
 * Idempotent, additive schema bootstrap. Never drops or truncates data.
 * Memoised so a warm server instance runs it at most once.
 */
let bootstrap: Promise<void> | null = null;

/** Runs an optional hardening step; a failure is logged but never blocks the API. */
async function bestEffort(label: string, sql: string): Promise<void> {
  try {
    await query(sql);
  } catch (err) {
    console.warn(`[schema] skipped ${label}:`, err instanceof Error ? err.message : err);
  }
}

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

  // ── attendance_logs: bring older databases up to the shapes the routes use ──
  // 1. Slot-scoped logs need a nullable slot_time column.
  await bestEffort(
    'attendance_logs.slot_time',
    `ALTER TABLE attendance_logs ADD COLUMN IF NOT EXISTS slot_time TIME`,
  );

  // 2. Legacy UNIQUE(course_id, log_date) would block logging two periods of
  //    the same module on one day. Drop only that 2-column constraint.
  await bestEffort(
    'attendance_logs legacy unique',
    `DO $$
     DECLARE c record;
     BEGIN
       FOR c IN
         SELECT conname, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
         WHERE conrelid = 'attendance_logs'::regclass AND contype = 'u'
       LOOP
         IF c.def ILIKE '%course_id%' AND c.def ILIKE '%log_date%' AND c.def NOT ILIKE '%slot_time%' THEN
           EXECUTE format('ALTER TABLE attendance_logs DROP CONSTRAINT %I', c.conname);
         END IF;
       END LOOP;
     END $$`,
  );

  // 3. Status CHECK must accept GHOST (added after the original table).
  await bestEffort(
    'attendance_logs status check',
    `DO $$
     DECLARE c record;
     DECLARE has_ghost boolean := false;
     BEGIN
       FOR c IN
         SELECT conname, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
         WHERE conrelid = 'attendance_logs'::regclass AND contype = 'c'
       LOOP
         IF c.def ILIKE '%status%' THEN
           IF c.def ILIKE '%GHOST%' THEN
             has_ghost := true;
           ELSE
             EXECUTE format('ALTER TABLE attendance_logs DROP CONSTRAINT %I', c.conname);
           END IF;
         END IF;
       END LOOP;
       IF NOT has_ghost THEN
         ALTER TABLE attendance_logs
           ADD CONSTRAINT attendance_logs_status_check
           CHECK (status IN ('ATTENDED', 'SKIPPED', 'CANCELLED', 'GHOST'));
       END IF;
     END $$`,
  );

  // 4. ON CONFLICT (course_id, log_date, slot_time) needs a matching unique
  //    index. NULLS NOT DISTINCT keeps quick-action logs (NULL slot_time)
  //    upserting instead of duplicating.
  await bestEffort(
    'attendance_logs unique index',
    `CREATE UNIQUE INDEX IF NOT EXISTS attendance_logs_course_date_slot_uidx
       ON attendance_logs (course_id, log_date, slot_time) NULLS NOT DISTINCT`,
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

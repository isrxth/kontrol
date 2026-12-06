-- Per-week timetable snapshots.
--
-- `timetable_slots` remains the default template that untouched weeks inherit.
-- Each row here is the frozen schedule for one week (keyed by its Monday), so
-- edits to a week never leak into the default or into other weeks.
--
-- Idempotent: safe to run more than once.

CREATE TABLE IF NOT EXISTS timetable_week_schedules (
  week_start DATE PRIMARY KEY,
  entries JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ask PostgREST (Supabase) to pick up the new table immediately.
NOTIFY pgrst, 'reload schema';

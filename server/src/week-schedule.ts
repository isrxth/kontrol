import { randomUUID } from 'node:crypto';
import { query } from './db.js';
import type { CourseRow, TimetableSlotRow } from './types.js';
import { SLOTS, findSlotByStart, normalizeTime } from './slots.js';

/**
 * A single scheduled module inside one week. Week schedules are stored as a
 * JSON snapshot keyed by the Monday of the week, so editing one week never
 * changes the default template or any other week.
 */
export interface WeekEntry {
  id: string;
  courseId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  venue: string | null;
  isCancelled: boolean;
}

export interface WeekEntryDto extends WeekEntry {
  course: { id: string; code: string; name: string };
}

export interface WeekEntryInput {
  id?: string;
  courseId?: string;
  dayOfWeek?: number;
  startTime?: string;
  venue?: string | null;
  isCancelled?: boolean;
}

export function newEntryId(): string {
  return randomUUID();
}

function rowToEntry(row: TimetableSlotRow): WeekEntry {
  return {
    id: row.id,
    courseId: row.course_id,
    dayOfWeek: row.day_of_week,
    startTime: normalizeTime(row.start_time),
    endTime: normalizeTime(row.end_time),
    venue: row.venue,
    isCancelled: row.is_cancelled,
  };
}

function normalizeEntry(entry: WeekEntry): WeekEntry {
  return {
    id: String(entry.id),
    courseId: String(entry.courseId),
    dayOfWeek: Number(entry.dayOfWeek),
    startTime: normalizeTime(String(entry.startTime)),
    endTime: normalizeTime(String(entry.endTime)),
    venue: entry.venue ?? null,
    isCancelled: Boolean(entry.isCancelled),
  };
}

/**
 * Validates a client-supplied entry list and normalises it into storable
 * entries. Returns `{ error }` instead of throwing so routes can answer 400.
 */
export function parseWeekEntries(input: unknown): WeekEntry[] | { error: string } {
  if (!Array.isArray(input)) return { error: 'entries must be an array' };

  const seenPositions = new Set<string>();
  const entries: WeekEntry[] = [];

  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return { error: 'each entry must be an object' };
    const entry = raw as WeekEntryInput;

    const courseId = typeof entry.courseId === 'string' ? entry.courseId.trim() : '';
    if (!courseId) return { error: 'courseId is required for every entry' };

    const dayOfWeek = Number(entry.dayOfWeek);
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 1 || dayOfWeek > 5) {
      return { error: 'dayOfWeek must be an integer 1-5 (Mon-Fri)' };
    }

    if (typeof entry.startTime !== 'string') return { error: 'startTime is required for every entry' };
    const slotDef = findSlotByStart(entry.startTime);
    if (!slotDef) {
      return { error: `startTime must be one of the fixed slots: ${SLOTS.map((s) => s.startTime).join(', ')}` };
    }

    const position = `${dayOfWeek}:${slotDef.startTime}`;
    if (seenPositions.has(position)) {
      return { error: 'two modules cannot share the same slot' };
    }
    seenPositions.add(position);

    if (entry.venue != null && (typeof entry.venue !== 'string' || entry.venue.length > 50)) {
      return { error: 'venue must be a string of at most 50 characters' };
    }

    entries.push({
      id: typeof entry.id === 'string' && entry.id ? entry.id : newEntryId(),
      courseId,
      dayOfWeek,
      startTime: slotDef.startTime,
      endTime: slotDef.endTime,
      venue: entry.venue?.trim() || null,
      isCancelled: Boolean(entry.isCancelled),
    });
  }

  return entries;
}

/** The default template: the base `timetable_slots` table. */
export async function getBaseEntries(): Promise<WeekEntry[]> {
  const rows = await query<TimetableSlotRow>(
    'SELECT * FROM timetable_slots ORDER BY day_of_week ASC, start_time ASC',
  );
  return rows.map(rowToEntry);
}

/**
 * Applies swaps created by the earlier (base-grid + swaps) implementation so
 * existing week data keeps working after the move to snapshots. Missing table
 * or dangling slots are ignored rather than failing the request.
 */
async function applyLegacySwaps(week: string, entries: WeekEntry[]): Promise<WeekEntry[]> {
  let swaps: Array<{ slot_a: string; slot_b: string }>;
  try {
    swaps = await query<{ slot_a: string; slot_b: string }>(
      'SELECT slot_a, slot_b FROM timetable_swaps WHERE week_start = $1',
      [week],
    );
  } catch {
    return entries;
  }
  if (swaps.length === 0) return entries;

  const next = entries.map((entry) => ({ ...entry }));
  const byId = new Map(next.map((entry) => [entry.id, entry]));

  for (const swap of swaps) {
    const a = byId.get(swap.slot_a);
    const b = byId.get(swap.slot_b);
    if (!a || !b) continue;
    // Swap which module runs in each position; rooms stay with the period.
    const courseId = a.courseId;
    a.courseId = b.courseId;
    b.courseId = courseId;
  }

  return next;
}

/** The stored snapshot for a week, or null when the week still tracks the default. */
export async function readStoredWeek(week: string): Promise<WeekEntry[] | null> {
  const rows = await query<{ entries: WeekEntry[] | null }>(
    'SELECT entries FROM timetable_week_schedules WHERE week_start = $1',
    [week],
  );
  if (rows.length === 0) return null;
  const entries = rows[0].entries;
  // JSONB comes back parsed; guard against hand-edited or malformed rows.
  if (!Array.isArray(entries)) return [];
  return entries.map(normalizeEntry);
}

/**
 * Schedule for a week. Uses the stored snapshot when one exists; otherwise
 * derives it from the default template (plus legacy swaps). Never writes.
 */
export async function getWeekEntries(week: string): Promise<WeekEntry[]> {
  const stored = await readStoredWeek(week);
  if (stored) return stored;
  return applyLegacySwaps(week, await getBaseEntries());
}

/**
 * Copies the current default template into a stored snapshot for `week`.
 * Once materialised, the week is frozen and unaffected by later default edits.
 */
export async function materializeWeek(week: string): Promise<WeekEntry[]> {
  const stored = await readStoredWeek(week);
  if (stored) return stored;

  const entries = await applyLegacySwaps(week, await getBaseEntries());
  await query(
    `INSERT INTO timetable_week_schedules (week_start, entries)
     VALUES ($1, $2::jsonb)
     ON CONFLICT (week_start) DO NOTHING`,
    [week, JSON.stringify(entries)],
  );

  const afterInsert = await readStoredWeek(week);
  return afterInsert ?? entries;
}

export async function saveWeekEntries(week: string, entries: WeekEntry[]): Promise<void> {
  await query(
    `INSERT INTO timetable_week_schedules (week_start, entries)
     VALUES ($1, $2::jsonb)
     ON CONFLICT (week_start) DO UPDATE
       SET entries = EXCLUDED.entries, updated_at = now()`,
    [week, JSON.stringify(entries)],
  );
}

/** Drops a week's snapshot so it goes back to following the default template. */
export async function deleteWeekSchedule(week: string): Promise<void> {
  await query('DELETE FROM timetable_week_schedules WHERE week_start = $1', [week]);
}

/** Attaches course code/name and drops entries whose module no longer exists. */
export async function hydrateEntries(entries: WeekEntry[]): Promise<WeekEntryDto[]> {
  if (entries.length === 0) return [];

  const ids = [...new Set(entries.map((entry) => entry.courseId))];
  const courses = await query<Pick<CourseRow, 'id' | 'code' | 'name'>>(
    'SELECT id, code, name FROM courses WHERE id = ANY($1::uuid[])',
    [ids],
  );
  const byId = new Map(courses.map((course) => [course.id, course]));

  return entries
    .filter((entry) => byId.has(entry.courseId))
    .map((entry) => {
      const course = byId.get(entry.courseId)!;
      return {
        ...entry,
        course: { id: course.id, code: course.code, name: course.name },
      };
    });
}

/** True when every referenced module still exists. */
export async function missingCourseIds(entries: WeekEntry[]): Promise<string[]> {
  if (entries.length === 0) return [];
  const ids = [...new Set(entries.map((entry) => entry.courseId))];
  const rows = await query<{ id: string }>(
    'SELECT id FROM courses WHERE id = ANY($1::uuid[])',
    [ids],
  );
  const found = new Set(rows.map((row) => row.id));
  return ids.filter((id) => !found.has(id));
}

/** Removes a deleted module from every stored week snapshot. */
export async function removeCourseFromWeekSchedules(
  client: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> },
  courseId: string,
): Promise<void> {
  const result = await client.query(
    'SELECT week_start, entries FROM timetable_week_schedules',
  ) as { rows: Array<{ week_start: string; entries: WeekEntry[] }> };

  for (const row of result.rows) {
    const entries = Array.isArray(row.entries) ? row.entries : [];
    const next = entries.filter((entry) => entry.courseId !== courseId);
    if (next.length !== entries.length) {
      await client.query(
        'UPDATE timetable_week_schedules SET entries = $2::jsonb WHERE week_start = $1',
        [row.week_start, JSON.stringify(next)],
      );
    }
  }
}

import { Router, json } from 'express';
import { query } from '../db.js';
import type { CourseRow, TimetableSlotDetailRow, TimetableSlotRow } from '../types.js';
import { SLOTS, DATE_PATTERN, TIME_PATTERN, findSlotByStart, normalizeTime } from '../slots.js';
import { dayOfWeekOf, mondayOf, parseDate, todayLocal } from '../dates.js';
import {
  deleteWeekSchedule,
  getWeekEntries,
  hydrateEntries,
  materializeWeek,
  missingCourseIds,
  parseWeekEntries,
  readStoredWeek,
  saveWeekEntries,
  type WeekEntry,
} from '../week-schedule.js';

const router = Router();
router.use(json());

interface SlotWithCourse {
  id: string;
  courseId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  venue: string | null;
  isCancelled: boolean;
  course: { id: string; code: string; name: string };
}

function toSlotDto(row: TimetableSlotDetailRow): SlotWithCourse {
  return {
    id: row.id,
    courseId: row.course_id,
    dayOfWeek: row.day_of_week,
    startTime: normalizeTime(row.start_time),
    endTime: normalizeTime(row.end_time),
    venue: row.venue,
    isCancelled: row.is_cancelled,
    course: { id: row.course_id, code: row.course_code, name: row.course_name },
  };
}

function parseWeekStart(value: unknown): string | { error: string } {
  if (value === undefined || value === null || value === '') return mondayOf(new Date());
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    return { error: 'week must be in YYYY-MM-DD format' };
  }
  return mondayOf(parseDate(value));
}

function thisMonday(): string {
  return mondayOf(new Date());
}

function isPastWeek(week: string): boolean {
  return week < thisMonday();
}

// ── Default template (base grid) ────────────────────────────────────────────
// These routes edit the schedule that every untouched week inherits.

router.get('/', async (_req, res, next) => {
  try {
    const rows = await query<TimetableSlotDetailRow>(
      `SELECT t.*, c.code AS course_code, c.name AS course_name
       FROM timetable_slots t
       JOIN courses c ON c.id = t.course_id
       ORDER BY t.day_of_week ASC, t.start_time ASC`,
    );
    res.json(rows.map(toSlotDto));
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { courseId, dayOfWeek, startTime, endTime, venue } = req.body as {
      courseId?: string;
      dayOfWeek?: number;
      startTime?: string;
      endTime?: string;
      venue?: string | null;
    };
    if (!courseId) return res.status(400).json({ error: 'courseId is required' });
    if (!Number.isInteger(dayOfWeek) || (dayOfWeek ?? 0) < 1 || (dayOfWeek ?? 0) > 5) {
      return res.status(400).json({ error: 'dayOfWeek must be an integer 1-5 (Mon-Fri)' });
    }
    if (typeof startTime !== 'string' || !TIME_PATTERN.test(startTime)) {
      return res.status(400).json({ error: 'startTime must be in HH:MM format' });
    }
    const slotDef = findSlotByStart(startTime);
    if (!slotDef) return res.status(400).json({ error: `startTime must be one of the fixed slots: ${SLOTS.map((s) => s.startTime).join(', ')}` });
    if (endTime !== undefined && normalizeTime(endTime) !== slotDef.endTime) {
      return res.status(400).json({ error: `endTime must be ${slotDef.endTime} for the ${slotDef.startTime} slot` });
    }
    if (venue != null && (typeof venue !== 'string' || venue.length > 50)) {
      return res.status(400).json({ error: 'venue must be a string of at most 50 characters' });
    }

    const [course] = await query<CourseRow>('SELECT id FROM courses WHERE id = $1', [courseId]);
    if (!course) return res.status(404).json({ error: 'course not found' });

    const [occupied] = await query<{ id: string }>(
      'SELECT id FROM timetable_slots WHERE day_of_week = $1 AND start_time = $2',
      [dayOfWeek, slotDef.startTime],
    );
    if (occupied) return res.status(409).json({ error: 'that slot is already occupied' });

    const [row] = await query<TimetableSlotDetailRow>(
      `INSERT INTO timetable_slots (course_id, day_of_week, start_time, end_time, venue)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *,
         (SELECT code FROM courses WHERE id = $1) AS course_code,
         (SELECT name FROM courses WHERE id = $1) AS course_name`,
      [courseId, dayOfWeek, slotDef.startTime, slotDef.endTime, venue?.trim() || null],
    );
    res.status(201).json(toSlotDto(row));
  } catch (err) {
    next(err);
  }
});

router.put('/slots/:id', async (req, res, next) => {
  try {
    const body = req.body as {
      courseId?: string;
      dayOfWeek?: number;
      startTime?: string;
      venue?: string | null;
      isCancelled?: boolean;
    };
    const hasCourse = body.courseId !== undefined;
    const hasMove = body.dayOfWeek !== undefined || body.startTime !== undefined;
    const hasVenue = 'venue' in body;
    const hasCancel = body.isCancelled !== undefined;
    if (!hasCourse && !hasMove && !hasVenue && !hasCancel) {
      return res.status(400).json({ error: 'provide courseId, dayOfWeek/startTime, venue and/or isCancelled' });
    }

    const [slot] = await query<TimetableSlotRow>('SELECT * FROM timetable_slots WHERE id = $1', [req.params.id]);
    if (!slot) return res.status(404).json({ error: 'slot not found' });

    let courseId = slot.course_id;
    let day = slot.day_of_week;
    let start = normalizeTime(slot.start_time);

    if (hasCourse) {
      if (typeof body.courseId !== 'string' || !body.courseId) {
        return res.status(400).json({ error: 'courseId must be a non-empty string' });
      }
      const [course] = await query<CourseRow>('SELECT id FROM courses WHERE id = $1', [body.courseId]);
      if (!course) return res.status(404).json({ error: 'course not found' });
      courseId = body.courseId;
    }
    if (body.dayOfWeek !== undefined) {
      if (!Number.isInteger(body.dayOfWeek) || body.dayOfWeek < 1 || body.dayOfWeek > 5) {
        return res.status(400).json({ error: 'dayOfWeek must be an integer 1-5 (Mon-Fri)' });
      }
      day = body.dayOfWeek;
    }
    if (body.startTime !== undefined) {
      if (typeof body.startTime !== 'string' || !TIME_PATTERN.test(body.startTime)) {
        return res.status(400).json({ error: 'startTime must be in HH:MM format' });
      }
      const slotDef = findSlotByStart(body.startTime);
      if (!slotDef) {
        return res.status(400).json({ error: `startTime must be one of the fixed slots: ${SLOTS.map((s) => s.startTime).join(', ')}` });
      }
      start = slotDef.startTime;
    }
    if (hasVenue) {
      const v = body.venue;
      if (v != null && (typeof v !== 'string' || v.length > 50)) {
        return res.status(400).json({ error: 'venue must be a string of at most 50 characters' });
      }
    }
    if (hasCancel && typeof body.isCancelled !== 'boolean') {
      return res.status(400).json({ error: 'isCancelled must be a boolean' });
    }

    if (day !== slot.day_of_week || start !== normalizeTime(slot.start_time)) {
      const [occupied] = await query<{ id: string }>(
        'SELECT id FROM timetable_slots WHERE day_of_week = $1 AND start_time = $2 AND id <> $3',
        [day, start, slot.id],
      );
      if (occupied) return res.status(409).json({ error: 'that slot is already occupied' });
    }

    const [row] = await query<TimetableSlotDetailRow>(
      `UPDATE timetable_slots SET
         course_id = $2,
         day_of_week = $3,
         start_time = $4,
         end_time = $5,
         venue = $6,
         is_cancelled = $7
       WHERE id = $1
       RETURNING *,
         (SELECT code FROM courses WHERE id = course_id) AS course_code,
         (SELECT name FROM courses WHERE id = course_id) AS course_name`,
      [slot.id, courseId, day, start, findSlotByStart(start)!.endTime,
        hasVenue ? (body.venue?.trim() || null) : slot.venue,
        hasCancel ? body.isCancelled : slot.is_cancelled],
    );
    res.json(toSlotDto(row));
  } catch (err) {
    next(err);
  }
});

router.delete('/slots/:id', async (req, res, next) => {
  try {
    const [slot] = await query<TimetableSlotRow>(
      'DELETE FROM timetable_slots WHERE id = $1 RETURNING id',
      [req.params.id],
    );
    if (!slot) return res.status(404).json({ error: 'slot not found' });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// Exchange the modules of two default slots (rooms stay with the period).
router.post('/slots/swap', async (req, res, next) => {
  try {
    const { slotAId, slotBId } = req.body as { slotAId?: string; slotBId?: string };
    if (!slotAId || !slotBId) return res.status(400).json({ error: 'slotAId and slotBId are required' });
    if (slotAId === slotBId) return res.status(400).json({ error: 'cannot swap a slot with itself' });

    const rows = await query<TimetableSlotRow>(
      'SELECT * FROM timetable_slots WHERE id = ANY($1::uuid[])',
      [[slotAId, slotBId]],
    );
    const a = rows.find((row) => row.id === slotAId);
    const b = rows.find((row) => row.id === slotBId);
    if (!a || !b) return res.status(404).json({ error: 'slot not found' });

    await query(
      `UPDATE timetable_slots
          SET course_id = CASE id WHEN $1::uuid THEN $3::uuid WHEN $2::uuid THEN $4::uuid ELSE course_id END
        WHERE id IN ($1::uuid, $2::uuid)`,
      [a.id, b.id, b.course_id, a.course_id],
    );
    res.json({ swapped: true });
  } catch (err) {
    next(err);
  }
});

// ── Per-week schedule snapshots ─────────────────────────────────────────────

/**
 * Schedule for one week. The current week is snapshotted on first read so it is
 * preserved once it becomes a past week; other weeks fall back to the default
 * template until they are edited.
 */
router.get('/week', async (req, res, next) => {
  try {
    const week = parseWeekStart(req.query.week);
    if (typeof week === 'object') return res.status(400).json({ error: week.error });

    let stored = await readStoredWeek(week);
    // Freeze the current week on first read so it survives into the past.
    if (!stored && week === thisMonday()) {
      stored = await materializeWeek(week);
    }

    res.json({
      weekStart: week,
      isDefault: stored === null,
      isPast: isPastWeek(week),
      entries: await hydrateEntries(stored ?? await getWeekEntries(week)),
    });
  } catch (err) {
    next(err);
  }
});

router.put('/week', async (req, res, next) => {
  try {
    const body = req.body as { week?: string; entries?: unknown };
    const week = parseWeekStart(body.week ?? req.query.week);
    if (typeof week === 'object') return res.status(400).json({ error: week.error });
    if (isPastWeek(week)) {
      return res.status(409).json({ error: 'past weeks are read-only' });
    }

    const parsed = parseWeekEntries(body.entries);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });

    const missing = await missingCourseIds(parsed);
    if (missing.length > 0) {
      return res.status(404).json({ error: 'one or more modules no longer exist' });
    }

    await materializeWeek(week);
    await saveWeekEntries(week, parsed);

    res.json({
      weekStart: week,
      isDefault: false,
      isPast: false,
      entries: await hydrateEntries(parsed),
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/week', async (req, res, next) => {
  try {
    const week = parseWeekStart(req.body?.week ?? req.query.week);
    if (typeof week === 'object') return res.status(400).json({ error: week.error });
    if (isPastWeek(week)) {
      return res.status(409).json({ error: 'past weeks are read-only' });
    }

    await deleteWeekSchedule(week);
    res.json({
      weekStart: week,
      isDefault: true,
      isPast: false,
      entries: await hydrateEntries(await getWeekEntries(week)),
    });
  } catch (err) {
    next(err);
  }
});

// Effective schedule for one date, plus each slot's attendance log status.
router.get('/today', async (req, res, next) => {
  try {
    const dateParam = typeof req.query.date === 'string' && DATE_PATTERN.test(req.query.date)
      ? req.query.date
      : todayLocal();
    const date = parseDate(dateParam);
    const dow = dayOfWeekOf(date);
    if (dow > 5) {
      res.json([]);
      return;
    }
    const week = mondayOf(date);

    const [weekEntries, logRows] = await Promise.all([
      getWeekEntries(week),
      query<{ course_id: string; slot_time: string; status: 'ATTENDED' | 'SKIPPED' | 'CANCELLED' | 'GHOST' }>(
        `SELECT course_id, slot_time::text AS slot_time, status
         FROM attendance_logs
         WHERE log_date = $1 AND slot_time IS NOT NULL`,
        [dateParam],
      ),
    ]);

    const dayEntries: WeekEntry[] = weekEntries
      .filter((entry) => entry.dayOfWeek === dow)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));

    const logStatus = new Map<string, 'ATTENDED' | 'SKIPPED' | 'CANCELLED' | 'GHOST'>();
    for (const log of logRows) {
      logStatus.set(`${log.course_id}|${normalizeTime(log.slot_time)}`, log.status);
    }

    const payload = (await hydrateEntries(dayEntries)).map((entry) => ({
      id: entry.id,
      dayOfWeek: entry.dayOfWeek,
      startTime: entry.startTime,
      endTime: entry.endTime,
      venue: entry.venue,
      isCancelled: entry.isCancelled,
      course: entry.course,
      swappedWith: null,
      logStatus: logStatus.get(`${entry.course.id}|${entry.startTime}`) ?? null,
    }));

    res.json(payload);
  } catch (err) {
    next(err);
  }
});

export default router;

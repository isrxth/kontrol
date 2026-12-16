import { Router, json } from 'express';
import { query } from '../db.js';
import type { AttendanceLogRow, CourseRow } from '../types.js';
import { DATE_PATTERN, TIME_PATTERN, normalizeTime } from '../slots.js';
import { dayOfWeekOf, mondayOf, parseDate, dateOnly, todayLocal, isValidDateOnly } from '../dates.js';
import { getWeekEntries } from '../week-schedule.js';

const router = Router();
router.use(json());

const STATUSES = ['ATTENDED', 'SKIPPED', 'CANCELLED', 'GHOST'] as const;
type LogStatus = (typeof STATUSES)[number];

function toLogDto(row: AttendanceLogRow) {
  return {
    id: row.id,
    courseId: row.course_id,
    logDate: dateOnly(row.log_date),
    slotTime: row.slot_time ? normalizeTime(row.slot_time) : null,
    status: row.status,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

/** All logs in an inclusive date range (used by the timetable week view). */
router.get('/logs/week', async (req, res, next) => {
  try {
    const from = typeof req.query.from === 'string' && DATE_PATTERN.test(req.query.from) && isValidDateOnly(req.query.from)
      ? req.query.from
      : null;
    const to = typeof req.query.to === 'string' && DATE_PATTERN.test(req.query.to) && isValidDateOnly(req.query.to)
      ? req.query.to
      : null;
    if (!from || !to) {
      return res.status(400).json({ error: 'from and to must be valid YYYY-MM-DD dates' });
    }
    if (from > to) {
      return res.status(400).json({ error: 'from must be on or before to' });
    }

    const logs = await query<AttendanceLogRow>(
      `SELECT * FROM attendance_logs
        WHERE log_date >= $1 AND log_date <= $2
        ORDER BY log_date DESC, created_at DESC`,
      [from, to],
    );
    res.json(logs.map(toLogDto));
  } catch (err) {
    next(err);
  }
});

router.get('/:id/logs', async (req, res, next) => {
  try {
    const logs = await query<AttendanceLogRow>(
      'SELECT * FROM attendance_logs WHERE course_id = $1 ORDER BY log_date DESC, created_at DESC',
      [req.params.id],
    );
    res.json(logs.map(toLogDto));
  } catch (err) {
    next(err);
  }
});

router.post('/:id/logs', async (req, res, next) => {
  try {
    const { status, reason, logDate, slotTime } = req.body as {
      status?: string;
      reason?: string;
      logDate?: string;
      slotTime?: string;
    };

    if (!status || !STATUSES.includes(status as LogStatus)) {
      return res.status(400).json({ error: `status must be one of ${STATUSES.join(', ')}` });
    }
    const date = logDate && DATE_PATTERN.test(logDate) && isValidDateOnly(logDate)
      ? logDate
      : todayLocal();

    let slot: string | null = null;
    if (slotTime !== undefined && slotTime !== null) {
      if (typeof slotTime !== 'string' || !TIME_PATTERN.test(slotTime)) {
        return res.status(400).json({ error: 'slotTime must be in HH:MM format' });
      }
      slot = normalizeTime(slotTime);
    }

    const [course] = await query<CourseRow>('SELECT id FROM courses WHERE id = $1', [req.params.id]);
    if (!course) return res.status(404).json({ error: 'course not found' });

    // A slot-context log requires the module to actually sit in that period on
    // that date according to the schedule stored for that week.
    if (slot) {
      const dow = dayOfWeekOf(parseDate(date));
      const week = mondayOf(parseDate(date));
      const entries = await getWeekEntries(week);
      const scheduled = entries.some(
        (entry) =>
          entry.courseId === req.params.id &&
          entry.dayOfWeek === dow &&
          entry.startTime === slot,
      );
      if (!scheduled) {
        return res.status(409).json({ error: 'module is not scheduled in that slot on that date' });
      }
    }

    const [log] = await query<AttendanceLogRow>(
      `INSERT INTO attendance_logs (course_id, log_date, slot_time, status, reason)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (course_id, log_date, slot_time) DO UPDATE
         SET status = EXCLUDED.status,
             reason = EXCLUDED.reason
       RETURNING *`,
      [req.params.id, date, slot, status, reason?.trim() || null],
    );
    res.json(toLogDto(log));
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/logs', async (req, res, next) => {
  try {
    const { logDate, status, slotTime } = req.body as {
      logDate?: string;
      status?: string;
      slotTime?: string;
    };

    if (!logDate || !DATE_PATTERN.test(logDate) || !isValidDateOnly(logDate)) {
      return res.status(400).json({ error: 'logDate must be a valid YYYY-MM-DD date' });
    }

    const [course] = await query<CourseRow>('SELECT id FROM courses WHERE id = $1', [req.params.id]);
    if (!course) return res.status(404).json({ error: 'course not found' });

    const params: unknown[] = [req.params.id, logDate];
    let sql = `DELETE FROM attendance_logs WHERE course_id = $1 AND log_date = $2`;
    if (slotTime !== undefined && slotTime !== null) {
      if (typeof slotTime !== 'string' || !TIME_PATTERN.test(slotTime)) {
        return res.status(400).json({ error: 'slotTime must be in HH:MM format' });
      }
      sql += ` AND slot_time = $${params.length + 1}`;
      params.push(normalizeTime(slotTime));
    }
    if (status && STATUSES.includes(status as LogStatus)) {
      sql += ` AND status = $${params.length + 1}`;
      params.push(status);
    }

    const result = await query(sql, params);
    res.json({ deleted: result.length, logDate, status: status ?? 'any', slotTime: slotTime ?? null });
  } catch (err) {
    next(err);
  }
});

export default router;

import { Router, json } from 'express';
import { pool, query } from '../db.js';
import { calculateRisk, type CourseRow, type CourseStatsRow } from '../types.js';

const router = Router();
router.use(json());

function toCourseDto(row: CourseRow) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    credits: row.credits,
    totalLectures: row.total_lectures,
    requiredRatio: row.required_ratio,
    isLab: row.is_lab,
    createdAt: row.created_at,
  };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

router.get('/', async (_req, res, next) => {
  try {
    const courses = await query<CourseRow>('SELECT * FROM courses ORDER BY code ASC');
    res.json(courses.map(toCourseDto));
  } catch (err) {
    next(err);
  }
});

router.get('/stats', async (_req, res, next) => {
  try {
    const statsRows = await query<CourseStatsRow>(`
      SELECT c.*,
             COUNT(l.*) FILTER (WHERE l.status = 'ATTENDED')::int  AS attended_count,
             COUNT(l.*) FILTER (WHERE l.status = 'GHOST')::int     AS ghost_count,
             COUNT(l.*) FILTER (WHERE l.status = 'SKIPPED')::int   AS skipped_count,
             COUNT(l.*) FILTER (WHERE l.status = 'CANCELLED')::int AS cancelled_count
      FROM courses c
      LEFT JOIN attendance_logs l ON l.course_id = c.id
      GROUP BY c.id
      ORDER BY c.code ASC
    `);

    const payload = statsRows.map((row) => {
      const risk = calculateRisk(
        row.total_lectures,
        row.required_ratio,
        row.skipped_count,
        row.attended_count,
        row.ghost_count,
      );
      return {
        id: row.id,
        code: row.code,
        name: row.name,
        credits: row.credits,
        totalLectures: row.total_lectures,
        requiredRatio: row.required_ratio,
        isLab: row.is_lab,
        attendedCount: row.attended_count,
        ghostCount: row.ghost_count,
        skippedCount: row.skipped_count,
        cancelledCount: row.cancelled_count,
        ...risk,
      };
    });

    res.json(payload);
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const [course] = await query<CourseRow>('SELECT * FROM courses WHERE id = $1', [req.params.id]);
    if (!course) return res.status(404).json({ error: 'course not found' });
    res.json(toCourseDto(course));
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { code, name, totalLectures, requiredRatio, credits, isLab } = (req.body ?? {}) as {
      code?: string;
      name?: string;
      totalLectures?: number;
      requiredRatio?: number;
      credits?: number;
      isLab?: boolean;
    };
    if (!code?.trim() || !name?.trim()) return res.status(400).json({ error: 'code and name are required' });
    if (!Number.isInteger(totalLectures) || (totalLectures ?? 0) < 1) {
      return res.status(400).json({ error: 'totalLectures must be a positive integer' });
    }
    const ratio = requiredRatio ?? 0.8;
    if (typeof ratio !== 'number' || ratio <= 0 || ratio >= 1) {
      return res.status(400).json({ error: 'requiredRatio must be between 0 and 1' });
    }
    if (isLab !== undefined && typeof isLab !== 'boolean') {
      return res.status(400).json({ error: 'isLab must be a boolean' });
    }

    const [course] = await query<CourseRow>(
      `INSERT INTO courses (code, name, credits, total_lectures, required_ratio, is_lab)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name,
             credits = EXCLUDED.credits,
             total_lectures = EXCLUDED.total_lectures,
             required_ratio = EXCLUDED.required_ratio,
             is_lab = EXCLUDED.is_lab
       RETURNING *`,
      [code.trim().toUpperCase(), name.trim(), credits ?? 3, totalLectures, ratio, isLab ?? false],
    );
    res.status(201).json(toCourseDto(course));
  } catch (err) {
    next(err);
  }
});

/**
 * Accepts the camelCase shape used by the client and maps it to columns.
 * Every field is optional; only supplied fields are updated.
 */
router.patch('/:id', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as {
      code?: unknown;
      name?: unknown;
      credits?: unknown;
      totalLectures?: unknown;
      requiredRatio?: unknown;
      isLab?: unknown;
    };

    const setClauses: string[] = [];
    const values: unknown[] = [];
    const push = (column: string, value: unknown) => {
      values.push(value);
      setClauses.push(`${column} = $${values.length + 1}`);
    };

    if ('code' in body) {
      if (typeof body.code !== 'string' || !body.code.trim()) {
        return res.status(400).json({ error: 'code must be a non-empty string' });
      }
      push('code', body.code.trim().toUpperCase());
    }
    if ('name' in body) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return res.status(400).json({ error: 'name must be a non-empty string' });
      }
      push('name', body.name.trim());
    }
    if ('credits' in body) {
      if (!Number.isInteger(body.credits) || (body.credits as number) < 1) {
        return res.status(400).json({ error: 'credits must be a positive integer' });
      }
      push('credits', body.credits);
    }
    if ('totalLectures' in body) {
      if (!Number.isInteger(body.totalLectures) || (body.totalLectures as number) < 1) {
        return res.status(400).json({ error: 'totalLectures must be a positive integer' });
      }
      push('total_lectures', body.totalLectures);
    }
    if ('requiredRatio' in body) {
      if (typeof body.requiredRatio !== 'number' || body.requiredRatio <= 0 || body.requiredRatio >= 1) {
        return res.status(400).json({ error: 'requiredRatio must be between 0 and 1' });
      }
      push('required_ratio', body.requiredRatio);
    }
    if ('isLab' in body) {
      if (typeof body.isLab !== 'boolean') {
        return res.status(400).json({ error: 'isLab must be a boolean' });
      }
      push('is_lab', body.isLab);
    }

    if (setClauses.length === 0) {
      return res.status(400).json({ error: 'no updatable fields provided' });
    }

    const [course] = await query<CourseRow>(
      `UPDATE courses SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
      [req.params.id, ...values],
    );
    if (!course) return res.status(404).json({ error: 'course not found' });
    res.json(toCourseDto(course));
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: 'another module already uses that code' });
    }
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const [course] = await query<CourseRow>('SELECT id FROM courses WHERE id = $1', [req.params.id]);
    if (!course) return res.status(404).json({ error: 'course not found' });

    await client.query('BEGIN');
    // Remove everything that references the module before deleting it, so a
    // schema without ON DELETE CASCADE cannot leave the delete half-applied.
    await client.query('DELETE FROM attendance_logs WHERE course_id = $1', [req.params.id]);
    await client.query(
      `DELETE FROM timetable_swaps
       WHERE slot_a IN (SELECT id FROM timetable_slots WHERE course_id = $1)
          OR slot_b IN (SELECT id FROM timetable_slots WHERE course_id = $1)`,
      [req.params.id],
    );
    await client.query('DELETE FROM timetable_slots WHERE course_id = $1', [req.params.id]);
    await client.query('UPDATE projects SET course_id = NULL WHERE course_id = $1', [req.params.id]);
    await client.query('UPDATE activities SET course_id = NULL WHERE course_id = $1', [req.params.id]);
    await client.query('DELETE FROM courses WHERE id = $1', [req.params.id]);
    await client.query('COMMIT');
    res.status(204).end();
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    next(err);
  } finally {
    client.release();
  }
});

export default router;

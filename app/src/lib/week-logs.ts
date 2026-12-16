import type { LogStatus } from './api';
import { CACHE_KEYS, getCached, setCached } from './offline-store';

export const WEEK_LOGS_EVENT = 'kontrol:week-logs-optimistic';

/** How long an optimistic log may override a server snapshot before it expires. */
const PENDING_TTL_MS = 10_000;

interface PendingLog {
  status: LogStatus | null;
  expiresAt: number;
}

/**
 * Optimistic writes that may still be in flight. Used so a server fetch that
 * raced ahead of the POST can never wipe a just-logged accent off the grid.
 */
const pending = new Map<string, PendingLog>();

export function logKey(courseId: string, logDate: string, slotTime?: string | null): string {
  return `${courseId}|${logDate}|${slotTime ?? ''}`;
}

/** Monday (YYYY-MM-DD) of the week containing a YYYY-MM-DD date. */
export function mondayOfDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  const base = new Date(y, m - 1, d);
  const dow = base.getDay() === 0 ? 7 : base.getDay();
  base.setDate(base.getDate() - (dow - 1));
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}`;
}

export function readWeekLogs(weekStart: string): Map<string, LogStatus> {
  const cached = getCached<Record<string, LogStatus>>(CACHE_KEYS.weekLogsFor(weekStart));
  return new Map(Object.entries(cached ?? {}));
}

export function writeWeekLogs(weekStart: string, logs: Map<string, LogStatus>): void {
  setCached(CACHE_KEYS.weekLogsFor(weekStart), Object.fromEntries(logs));
}

/**
 * Merges a server snapshot with any optimistic writes that are still pending,
 * so a stale response can never hide an accent the user just logged.
 */
export function mergeWeekLogs(weekStart: string, serverLogs: Map<string, LogStatus>): Map<string, LogStatus> {
  const merged = new Map(serverLogs);
  const now = Date.now();

  for (const [key, entry] of pending) {
    if (entry.expiresAt <= now) {
      pending.delete(key);
      continue;
    }
    const date = key.split('|')[1] ?? '';
    if (mondayOfDate(date) !== weekStart) continue;

    const serverStatus = serverLogs.get(key);
    if (entry.status === null) {
      // A clear is confirmed once the server no longer returns that log.
      if (serverStatus === undefined) pending.delete(key);
      else merged.delete(key);
    } else if (serverStatus === entry.status) {
      pending.delete(key);
    } else {
      merged.set(key, entry.status);
    }
  }

  return merged;
}

export interface OptimisticLogDetail {
  weekStart: string;
  key: string;
  status: LogStatus | null;
}

/**
 * Records an optimistic log change (or clear when status is null): writes the
 * week cache immediately and notifies any mounted timetable.
 */
export function applyOptimisticWeekLog(
  weekStart: string,
  courseId: string,
  logDate: string,
  slotTime: string | null | undefined,
  status: LogStatus | null,
): void {
  const key = logKey(courseId, logDate, slotTime);
  if (status) pending.set(key, { status, expiresAt: Date.now() + PENDING_TTL_MS });
  else pending.set(key, { status: null, expiresAt: Date.now() + PENDING_TTL_MS });

  const logs = readWeekLogs(weekStart);
  if (status) logs.set(key, status);
  else logs.delete(key);
  writeWeekLogs(weekStart, logs);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<OptimisticLogDetail>(WEEK_LOGS_EVENT, {
        detail: { weekStart, key, status },
      }),
    );
  }
}

/** Drops a pending optimistic write after the server rejected it. */
export function discardOptimisticWeekLog(key: string): void {
  pending.delete(key);
}

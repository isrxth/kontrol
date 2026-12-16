import { useCallback, useEffect, useState } from 'react';
import {
  api,
  timetableSlots,
  type CourseStats,
  type LogStatus,
  type TimetableCourseInfo,
  type TimetableSlot,
  type TodaySlot,
} from '@/lib/api';
import { mondayOf, shiftWeek } from '@/lib/timetable';
import { CACHE_KEYS, getCached, setCached } from '@/lib/offline-store';

export interface UseTimetableOptions {
  /** Called after any attendance log so parent stats can refresh. */
  onAttendanceLogged?: () => void;
  /** Called before the save round-trip so counts/cards update instantly. */
  onAttendanceOptimistic?: (courseId: string, status: LogStatus) => void;
}

interface LoadedWeek {
  entries: TimetableSlot[];
  /** True when this week has no stored snapshot and follows the default. */
  isDefault: boolean;
}

/**
 * The week cache holds the whole `TimetableWeek` payload (that is what
 * `api.request` stores for `/timetable/week`). Always read `.entries` from it —
 * treating the cached object as the entry array is what blanked the grid.
 */
function readWeekCache(week: string): TimetableSlot[] | null {
  const cached = getCached<{ entries?: TimetableSlot[] }>(CACHE_KEYS.weekFor(week));
  return Array.isArray(cached?.entries) ? cached.entries : null;
}

function writeWeekCache(week: string, entries: TimetableSlot[], isDefault: boolean) {
  setCached(CACHE_KEYS.weekFor(week), {
    weekStart: week,
    isDefault,
    isPast: week < mondayOf(new Date()),
    entries,
  });
}

/** Cached lists can be stale or malformed; never hand a non-array to the grid. */
function asEntries<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * Timetable controller.
 *
 * Model: `timetable_slots` on the server is the **default template** used by
 * every future week. Each week is shown as its own snapshot, so a change made
 * while viewing a week (drag, add, remove, cancel) stays in that week and never
 * leaks into the default or into other weeks. Past weeks are read-only for the
 * schedule but still accept attendance fixes.
 *
 * "Edit default" mode swaps the grid over to the template itself.
 */
export function useTimetable(courses: CourseStats[], options: UseTimetableOptions = {}) {
  const [weekStart, setWeekStart] = useState(() => mondayOf(new Date()));
  const [isDefaultMode, setIsDefaultMode] = useState(false);
  const [weekIsDefault, setWeekIsDefault] = useState(true);
  const [slots, setSlots] = useState<TimetableSlot[]>(
    () => readWeekCache(mondayOf(new Date()))
      ?? asEntries(getCached<TimetableSlot[]>(CACHE_KEYS.timetable))
  );
  const [today, setToday] = useState<TodaySlot[]>(
    () => asEntries(getCached<TodaySlot[]>(CACHE_KEYS.today))
  );
  const [loading, setLoading] = useState(
    () => readWeekCache(mondayOf(new Date())) === null
  );
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const thisWeekStart = mondayOf(new Date());
  const isCurrentWeek = weekStart === thisWeekStart;
  const isPastWeek = weekStart < thisWeekStart;
  /** Past weeks lock the schedule; "Edit default" always unlocks the grid. */
  const canEditSchedule = isDefaultMode || !isPastWeek;

  const courseInfo = useCallback(
    (courseId: string): TimetableCourseInfo => {
      const course = courses.find((c) => c.id === courseId);
      return course
        ? { id: course.id, code: course.code, name: course.name }
        : { id: courseId, code: '', name: '' };
    },
    [courses],
  );

  const loadWeek = useCallback(async (): Promise<LoadedWeek> => {
    if (isDefaultMode) {
      return { entries: asEntries<TimetableSlot>(await api.getTimetable()), isDefault: false };
    }
    const data = await api.getWeekSchedule(weekStart);
    const entries = asEntries<TimetableSlot>(data?.entries);
    writeWeekCache(weekStart, entries, Boolean(data?.isDefault));
    return { entries, isDefault: Boolean(data?.isDefault) };
  }, [isDefaultMode, weekStart]);

  const refetch = useCallback(async () => {
    const [weekData, todayData] = await Promise.all([loadWeek(), api.getToday()]);
    setSlots(asEntries<TimetableSlot>(weekData.entries));
    setWeekIsDefault(weekData.isDefault);
    setToday(asEntries<TodaySlot>(todayData));
  }, [loadWeek]);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      try {
        const [weekData, todayData] = await Promise.all([loadWeek(), api.getToday()]);
        if (cancelled) return;
        setSlots(asEntries<TimetableSlot>(weekData.entries));
        setWeekIsDefault(weekData.isDefault);
        setToday(asEntries<TodaySlot>(todayData));
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load timetable');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [loadWeek]);

  /**
   * Optimistic mutation helper. Applies `optimistic` to state (and the week
   * cache) synchronously, then fires `action()`. A 4xx reverts the snapshot;
   * network failures are absorbed by api.request's outbox.
   */
  const mutate = useCallback(
    async (optimistic: TimetableSlot[], action: () => Promise<unknown>) => {
      const previous = slots;
      const previousIsDefault = weekIsDefault;

      setActionError(null);
      setBusy(true);
      setSlots(optimistic);
      if (isDefaultMode) setCached(CACHE_KEYS.timetable, optimistic);
      else writeWeekCache(weekStart, optimistic, false);
      if (!isDefaultMode) setWeekIsDefault(false);

      try {
        await action();
        void refetch();
      } catch (err) {
        setSlots(previous);
        if (isDefaultMode) setCached(CACHE_KEYS.timetable, previous);
        else writeWeekCache(weekStart, previous, previousIsDefault);
        if (!isDefaultMode) setWeekIsDefault(previousIsDefault);
        setActionError(err instanceof Error ? err.message : 'Action failed');
      } finally {
        setBusy(false);
      }
    },
    [slots, weekIsDefault, isDefaultMode, weekStart, refetch],
  );

  /** Persists the given week entries (no-op in default mode, which uses slot routes). */
  const saveWeek = useCallback(
    (next: TimetableSlot[]) => api.saveWeekSchedule(weekStart, next),
    [weekStart],
  );

  const changeWeek = useCallback((next: string) => {
    setIsDefaultMode(false);
    setWeekStart(next);
    setSlots(readWeekCache(next) ?? []);
  }, []);

  const goPrevWeek = useCallback(
    () => changeWeek(shiftWeek(weekStart, -1)),
    [changeWeek, weekStart],
  );

  const goNextWeek = useCallback(
    () => changeWeek(shiftWeek(weekStart, 1)),
    [changeWeek, weekStart],
  );

  const goToThisWeek = useCallback(
    () => changeWeek(mondayOf(new Date())),
    [changeWeek],
  );

  const toggleDefaultMode = useCallback(() => {
    setIsDefaultMode((value) => !value);
  }, []);

  /** Drops this week's snapshot so it follows the default template again. */
  const resetWeek = useCallback(async () => {
    setActionError(null);
    setBusy(true);
    try {
      const data = await api.resetWeekSchedule(weekStart);
      setSlots(data.entries);
      setWeekIsDefault(true);
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not reset this week');
      return false;
    } finally {
      setBusy(false);
    }
  }, [weekStart]);

  /** Adds a module to a slot, replacing whatever already sits there. */
  const place = useCallback(
    (courseId: string, dayOfWeek: number, slotIndex: number) => {
      const def = timetableSlots.find((s) => s.index === slotIndex);
      if (!def) return;

      const occupant = slots.find(
        (s) => s.dayOfWeek === dayOfWeek && s.startTime === def.startTime,
      );

      if (occupant) {
        if (occupant.courseId === courseId) return;
        const next = slots.map((s) =>
          s.id === occupant.id
            ? { ...s, courseId, course: courseInfo(courseId), isCancelled: false }
            : s,
        );
        void mutate(
          next,
          isDefaultMode
            ? () => api.updateSlot(occupant.id, { courseId })
            : () => saveWeek(next),
        );
        return;
      }

      const newSlot: TimetableSlot = {
        id: `opt_place_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        courseId,
        dayOfWeek,
        startTime: def.startTime,
        endTime: def.endTime,
        venue: null,
        isCancelled: false,
        course: courseInfo(courseId),
      };
      const next = [...slots, newSlot];
      void mutate(
        next,
        isDefaultMode
          ? () => api.placeSlot({ courseId, dayOfWeek, slotIndex })
          : () => saveWeek(next),
      );
    },
    [slots, courseInfo, mutate, isDefaultMode, saveWeek],
  );

  const move = useCallback(
    (slotId: string, dayOfWeek: number, slotIndex: number) => {
      const def = timetableSlots.find((s) => s.index === slotIndex);
      if (!def) return;

      const next = slots.map((s) =>
        s.id === slotId
          ? { ...s, dayOfWeek, startTime: def.startTime, endTime: def.endTime }
          : s,
      );
      void mutate(
        next,
        isDefaultMode
          ? () => api.moveSlot(slotId, { dayOfWeek, slotIndex })
          : () => saveWeek(next),
      );
    },
    [slots, mutate, isDefaultMode, saveWeek],
  );

  const unassign = useCallback(
    (slotId: string) => {
      const next = slots.filter((s) => s.id !== slotId);
      void mutate(
        next,
        isDefaultMode ? () => api.removeSlot(slotId) : () => saveWeek(next),
      );
    },
    [slots, mutate, isDefaultMode, saveWeek],
  );

  const setVenue = useCallback(
    (slotId: string, venue: string | null) => {
      const next = slots.map((s) => (s.id === slotId ? { ...s, venue } : s));
      void mutate(
        next,
        isDefaultMode ? () => api.updateSlot(slotId, { venue }) : () => saveWeek(next),
      );
    },
    [slots, mutate, isDefaultMode, saveWeek],
  );

  const toggleCancelled = useCallback(
    (slotId: string, isCancelled: boolean) => {
      const next = slots.map((s) => (s.id === slotId ? { ...s, isCancelled } : s));
      void mutate(
        next,
        isDefaultMode ? () => api.updateSlot(slotId, { isCancelled }) : () => saveWeek(next),
      );
    },
    [slots, mutate, isDefaultMode, saveWeek],
  );

  /** Exchanges which module runs in two slots (rooms stay with the period). */
  const swap = useCallback(
    (slotAId: string, slotBId: string) => {
      const a = slots.find((s) => s.id === slotAId);
      const b = slots.find((s) => s.id === slotBId);
      if (!a || !b || a.courseId === b.courseId) return;

      const next = slots.map((s) => {
        if (s.id === slotAId) return { ...s, courseId: b.courseId, course: b.course };
        if (s.id === slotBId) return { ...s, courseId: a.courseId, course: a.course };
        return s;
      });
      void mutate(
        next,
        isDefaultMode
          ? () => api.swapBaseSlots(slotAId, slotBId)
          : () => saveWeek(next),
      );
    },
    [slots, mutate, isDefaultMode, saveWeek],
  );

  /** Logs attendance for the module running a period on a given date. */
  const logForCell = useCallback(
    (courseId: string, slotIndex: number, status: LogStatus, reason?: string, logDate?: string) => {
      const slotTime = timetableSlots.find((s) => s.index === slotIndex)?.startTime;
      return (async () => {
        setActionError(null);
        setBusy(true);
        // Show the change immediately; the server round-trip and refetches
        // reconcile in the background.
        options.onAttendanceOptimistic?.(courseId, status);
        try {
          await api.logAttendance(courseId, status, reason, { logDate, slotTime });
          await refetch();
          options.onAttendanceLogged?.();
          return true;
        } catch (err) {
          // Save rejected: pull stats back to server truth and report it.
          options.onAttendanceLogged?.();
          setActionError(err instanceof Error ? err.message : 'Action failed');
          return false;
        } finally {
          setBusy(false);
        }
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refetch, options.onAttendanceOptimistic, options.onAttendanceLogged]
  );

  return {
    courses,
    slots,
    today,
    weekStart,
    isCurrentWeek,
    isPastWeek,
    isDefaultMode,
    isDefaultSchedule: weekIsDefault,
    canEditSchedule,
    goPrevWeek,
    goNextWeek,
    goToThisWeek,
    toggleDefaultMode,
    resetWeek,
    loading,
    error,
    actionError,
    clearActionError: () => setActionError(null),
    busy,
    refetch,
    place,
    move,
    unassign,
    setVenue,
    toggleCancelled,
    swap,
    logForCell,
  };
}

export type TimetableController = ReturnType<typeof useTimetable>;

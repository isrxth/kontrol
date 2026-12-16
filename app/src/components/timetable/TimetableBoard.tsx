import { useMemo, useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  pointerWithin,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useDndSensors } from '@/hooks/useDndSensors';
import { ChevronLeft, ChevronRight, Layers, RefreshCw, Undo2 } from 'lucide-react';
import {
  GlassButton,
} from '@/components/glassyui/glass-button';
import { GlassSheet } from '@/components/ui/GlassSheet';
import {
  timetableSlots, noonBreak, type LogStatus, api,
} from '@/lib/api';
import {
  buildGrid,
  DAY_LABELS,
  DAY_SHORT_LABELS,
  dayOfWeekOf,
  parseCellDroppableId,
  parseDragId,
  unplacedCourses,
  type GridCell,
  dateForDay,
  formatDayHeader,
  formatWeekRange,
  formatDayFull,
  todayLocal,
} from '@/lib/timetable';
import { CACHE_KEYS, getCached, setCached } from '@/lib/offline-store';
import {
  applyOptimisticWeekLog,
  logKey,
  mergeWeekLogs,
  readWeekLogs,
  WEEK_LOGS_EVENT,
  writeWeekLogs,
  type OptimisticLogDetail,
} from '@/lib/week-logs';
import { hapticAction, hapticWarning } from '@/lib/haptics';
import type { TimetableController } from '@/hooks/useTimetable';
import { ModulePalette } from './ModulePalette';
import { SlotCell } from './SlotCell';

interface TimetableBoardProps {
  timetable: TimetableController;
}

interface DragPreview {
  code: string;
  name: string;
}

function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(
    () => window.matchMedia('(min-width: 768px)').matches,
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

export function TimetableBoard({ timetable }: TimetableBoardProps) {
  const {
    courses, slots, loading, error, actionError, clearActionError, busy,
    weekStart, isCurrentWeek, isPastWeek, isDefaultMode, isDefaultSchedule, canEditSchedule,
    goPrevWeek, goNextWeek, goToThisWeek, toggleDefaultMode, resetWeek,
    place, move, unassign, setVenue, toggleCancelled, swap, logForCell, refetch,
  } = timetable;

  const sensors = useDndSensors();
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [venueEdit, setVenueEdit] = useState<{ slotId: string; code: string; venue: string } | null>(null);

  // ── Week-scoped attendance / holiday state ──────────────────────────
  const [weekLogs, setWeekLogs] = useState<Map<string, LogStatus>>(
    () => readWeekLogs(weekStart),
  );
  const [holidayDates, setHolidayDates] = useState<Set<string>>(
    () => new Set(getCached<string[]>(CACHE_KEYS.holidaysFor(weekStart)) ?? []),
  );
  const [openSheet, setOpenSheet] = useState<{ cell: GridCell; date: string } | null>(null);

  const todayDow = dayOfWeekOf(new Date());
  const todayDate = todayLocal();
  const isSchoolDay = todayDow <= 5;
  const isDesktop = useIsDesktop();

  const weekDates = DAY_LABELS.map((_label, i) => dateForDay(weekStart, i + 1));
  const startDate = weekDates[0];
  const endDate = weekDates[4];
  const weekRangeLabel = formatWeekRange(startDate, endDate);

  const grid = useMemo(() => buildGrid(slots), [slots]);
  const paletteCourses = useMemo(() => unplacedCourses(courses, slots), [courses, slots]);

  /**
   * Modules actually running on a weekday this week, as
   * `{ courseId, startTime }` pairs. Used for per-date cancellations so a
   * holiday writes against the module in that period.
   */
  const effectiveDayEntries = useCallback((dayOfWeek: number) => {
    return grid
      .map((row) => row.find((c) => c.dayOfWeek === dayOfWeek))
      .filter((cell): cell is GridCell => Boolean(cell?.cell && !cell.cell.slot.isCancelled))
      .map((cell) => ({ courseId: cell.cell!.course.id, startTime: cell.startTime }));
  }, [grid]);

  // Switching weeks starts from that week's cached logs so accents show on the
  // first frame; the fetch below then reconciles with the server.
  useEffect(() => {
    setWeekLogs(readWeekLogs(weekStart));
    setOpenSheet(null);
    setHolidayDates(new Set(getCached<string[]>(CACHE_KEYS.holidaysFor(weekStart)) ?? []));
  }, [weekStart]);

  // ── Fetch logs for the visible week (one batch request) ─────────────
  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      try {
        const logs = await api.getWeekLogs(startDate, endDate);
        const logMap = new Map<string, LogStatus>();
        const cancelledByDate = new Map<string, Set<string>>();

        for (const log of logs) {
          if (log.logDate < startDate || log.logDate > endDate) continue;
          logMap.set(logKey(log.courseId, log.logDate, log.slotTime), log.status);
          if (log.status === 'CANCELLED' && log.slotTime) {
            const times = cancelledByDate.get(log.logDate) ?? new Set<string>();
            times.add(log.slotTime);
            cancelledByDate.set(log.logDate, times);
          }
        }

        // A day counts as a holiday only when every scheduled class that day is
        // cancelled (not merely one cancelled period).
        const holidaySet = new Set<string>();
        const dates = DAY_LABELS.map((_label, i) => dateForDay(weekStart, i + 1));
        for (const date of dates) {
          const daySlots = slots.filter(
            (s) => dateForDay(weekStart, s.dayOfWeek) === date && !s.isCancelled,
          );
          const cancelledTimes = cancelledByDate.get(date);
          if (daySlots.length > 0 && cancelledTimes && daySlots.every((s) => cancelledTimes.has(s.startTime))) {
            holidaySet.add(date);
          }
        }

        if (!cancelled) {
          // Keep optimistic writes that are still in flight so a stale
          // response can't wipe a just-logged accent.
          const merged = mergeWeekLogs(weekStart, logMap);
          setWeekLogs(merged);
          writeWeekLogs(weekStart, merged);
          setHolidayDates(holidaySet);
        }
      } catch {
        // Network/API failure: keep the cached + optimistic state already shown.
      }
    };

    void run();
    return () => { cancelled = true; };
  }, [slots, weekStart, startDate, endDate]);

  // ── Listen for optimistic logs logged from other surfaces ───────────
  useEffect(() => {
    const onOptimisticLog = (event: Event) => {
      const detail = (event as CustomEvent<OptimisticLogDetail>).detail;
      if (!detail || detail.weekStart !== weekStart) return;
      setWeekLogs((prev) => {
        const next = new Map(prev);
        if (detail.status) next.set(detail.key, detail.status);
        else next.delete(detail.key);
        return next;
      });
    };
    window.addEventListener(WEEK_LOGS_EVENT, onOptimisticLog);
    return () => window.removeEventListener(WEEK_LOGS_EVENT, onOptimisticLog);
  }, [weekStart]);

  // ── Persist holiday state per week so it survives tab switches ──────
  useEffect(() => {
    setCached(CACHE_KEYS.holidaysFor(weekStart), Array.from(holidayDates));
  }, [holidayDates, weekStart]);

  // ── Derive per-cell log status from week logs ───────────────────────
  const cellLogStatus = useCallback((cell: GridCell): LogStatus | null => {
    if (!cell.cell) return null;
    const cellDate = dateForDay(weekStart, cell.dayOfWeek);
    const courseId = cell.cell.course.id;

    // Slot-scoped log (logged from the timetable itself): exact match.
    const exact = weekLogs.get(`${courseId}|${cellDate}|${cell.startTime}`);
    if (exact) return exact;

    // Quick actions log the module for the whole day (no slot time). Only apply
    // that to the grid when the module runs a single period that day, so one tap
    // can never light up two lectures of the same module.
    const courseLevel = weekLogs.get(`${courseId}|${cellDate}|`);
    if (!courseLevel) return null;
    const periodsThatDay = slots.filter(
      (slot) => slot.courseId === courseId && slot.dayOfWeek === cell.dayOfWeek,
    ).length;
    return periodsThatDay === 1 ? courseLevel : null;
  }, [weekLogs, weekStart, slots]);

  const isHolidayDate = useCallback((date: string): boolean => {
    return holidayDates.has(date);
  }, [holidayDates]);

  if (loading) {
    return (
      <div className="rounded-2xl border border-white/15 bg-slate-900/40 p-12 text-center">
        <p className="text-sm text-slate-400">Loading timetable…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-rose-500/30 bg-slate-900/40 p-12 text-center">
        <h3 className="text-xl font-bold text-white">API Offline</h3>
        <p className="mt-2 text-sm text-rose-400">{error}</p>
        <p className="mt-1 text-xs text-slate-500">Make sure the Kontrol API is running on port 3001.</p>
      </div>
    );
  }

  const findCell = (dayOfWeek: number, slotIndex: number) =>
    grid[slotIndex - 1]?.find((c) => c.dayOfWeek === dayOfWeek) ?? null;

  const handleDragStart = (event: DragStartEvent) => {
    if (!canEditSchedule) return;
    const payload = parseDragId(String(event.active.id));
    if (!payload) return;
    if (payload.kind === 'course') {
      const course = courses.find((c) => c.id === payload.courseId);
      if (course) setDragPreview({ code: course.code, name: course.name });
      return;
    }
    const sourceCell = grid.flat().find((c) => c.slot?.id === payload.slotId);
    if (sourceCell?.cell) {
      setDragPreview({ code: sourceCell.cell.course.code, name: sourceCell.cell.course.name });
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setDragPreview(null);
    setOpenMenu(null);
    if (!canEditSchedule) return;

    const active = parseDragId(String(event.active.id));
    const overId = event.over?.id ? String(event.over.id) : null;
    if (!active || !overId) return;

    if (overId === 'palette') {
      if (active.kind === 'slot') void unassign(active.slotId);
      return;
    }

    const target = parseCellDroppableId(overId);
    if (!target) return;
    const targetCell = findCell(target.dayOfWeek, target.slotIndex);
    if (!targetCell) return;

    if (active.kind === 'course') {
      // place() replaces an occupant, so dropping onto a taken slot just works.
      void place(active.courseId, target.dayOfWeek, target.slotIndex);
      return;
    }

    const sourceCell = grid.flat().find((c) => c.slot?.id === active.slotId);
    if (!sourceCell?.slot) return;
    if (sourceCell.dayOfWeek === target.dayOfWeek && sourceCell.slotIndex === target.slotIndex) return;

    if (!targetCell.slot) {
      void move(sourceCell.slot.id, target.dayOfWeek, target.slotIndex);
    } else if (targetCell.slot.id !== sourceCell.slot.id) {
      void swap(sourceCell.slot.id, targetCell.slot.id);
    }
  };

  // ── Handlers ────────────────────────────────────────────────────────
  /**
   * "Cancel class" is scoped to the date on screen: it writes a CANCELLED log
   * for that period only, so future weeks keep the default schedule. A slot
   * cancelled on the base schedule is restored on the base schedule instead.
   */
  const toggleCellCancelled = useCallback(async (cell: GridCell) => {
    if (!cell.cell) return;

    if (cell.cell.slot.isCancelled) {
      if (canEditSchedule) void toggleCancelled(cell.cell.slot.id, false);
      return;
    }

    const cellDate = dateForDay(weekStart, cell.dayOfWeek);
    const courseId = cell.cell.course.id;
    const key = logKey(courseId, cellDate, cell.startTime);
    const wasCancelled = weekLogs.get(key) === 'CANCELLED';
    const previous = new Map(weekLogs);
    const next = new Map(weekLogs);
    if (wasCancelled) next.delete(key);
    else next.set(key, 'CANCELLED');
    setWeekLogs(next);
    writeWeekLogs(weekStart, next);

    try {
      if (wasCancelled) {
        await api.deleteLog(courseId, cellDate, 'CANCELLED', cell.startTime);
      } else {
        await api.logAttendance(courseId, 'CANCELLED', undefined, {
          logDate: cellDate,
          slotTime: cell.startTime,
        });
      }
      void hapticAction();
    } catch {
      setWeekLogs(previous);
      writeWeekLogs(weekStart, previous);
    }
  }, [weekLogs, weekStart, toggleCancelled, canEditSchedule]);

  const handlers = {
    onLog: (cell: GridCell, status: LogStatus) => {
      const course = cell.cell?.course;
      if (course) {
        const cellDate = dateForDay(weekStart, cell.dayOfWeek);
        const previous = cellLogStatus(cell);
        // Flip the cell's accent before the network round-trip; revert if the
        // server rejects the write.
        applyOptimisticWeekLog(weekStart, course.id, cellDate, cell.startTime, status);
        void logForCell(course.id, cell.slotIndex, status, undefined, cellDate).then((ok) => {
          if (!ok) {
            applyOptimisticWeekLog(weekStart, course.id, cellDate, cell.startTime, previous);
          }
        });
        void hapticAction();
      }
    },
    onToggleCancelClass: (cell: GridCell) => {
      void toggleCellCancelled(cell);
    },
    onEditVenue: (cell: GridCell) => {
      if (!canEditSchedule) return;
      if (cell.cell) {
        setVenueEdit({
          slotId: cell.cell.slot.id,
          code: cell.cell.course.code,
          venue: cell.cell.slot.venue ?? '',
        });
      }
    },
    onRemove: (cell: GridCell) => {
      if (!canEditSchedule) return;
      if (cell.cell) void unassign(cell.cell.slot.id);
    },
    onSlotClick: (cell: GridCell) => {
      if (!cell.cell) return;
      const cellDate = dateForDay(weekStart, cell.dayOfWeek);
      setOpenSheet({ cell, date: cellDate });
    },
  };

  // ── Holiday actions ─────────────────────────────────────────────────
  const markHoliday = useCallback(async (dayOfWeek: number, date: string) => {
    const entries = effectiveDayEntries(dayOfWeek);
    if (entries.length === 0) return;

    const prevWeekLogs = new Map(weekLogs);
    const prevHolidayDates = new Set(holidayDates);

    // Optimistically add holiday logs
    for (const entry of entries) {
      weekLogs.set(logKey(entry.courseId, date, entry.startTime), 'CANCELLED');
    }
    setWeekLogs(new Map(weekLogs));
    writeWeekLogs(weekStart, weekLogs);
    setHolidayDates(new Set([...holidayDates, date]));

    let serverError = false;
    await Promise.all(entries.map(async (entry) => {
      try {
        await api.logAttendance(entry.courseId, 'CANCELLED', undefined, { logDate: date, slotTime: entry.startTime });
      } catch {
        serverError = true;
      }
    }));

    if (serverError) {
      setWeekLogs(prevWeekLogs);
      writeWeekLogs(weekStart, prevWeekLogs);
      setHolidayDates(prevHolidayDates);
    } else {
      void hapticAction();
    }
  }, [effectiveDayEntries, weekLogs, holidayDates, weekStart]);

  const undoHoliday = useCallback(async (date: string) => {
    const dayOfWeek = [1, 2, 3, 4, 5].find((d) => dateForDay(weekStart, d) === date);
    const entries = dayOfWeek ? effectiveDayEntries(dayOfWeek) : [];

    const prevWeekLogs = new Map(weekLogs);
    const prevHolidayDates = new Set(holidayDates);

    // Optimistically remove
    for (const entry of entries) {
      weekLogs.delete(logKey(entry.courseId, date, entry.startTime));
    }
    setWeekLogs(new Map(weekLogs));
    writeWeekLogs(weekStart, weekLogs);
    setHolidayDates(new Set([...holidayDates].filter((d) => d !== date)));

    let serverError = false;
    await Promise.all(entries.map(async (entry) => {
      try {
        await api.deleteLog(entry.courseId, date, 'CANCELLED', entry.startTime);
      } catch {
        serverError = true;
      }
    }));

    if (serverError) {
      setWeekLogs(prevWeekLogs);
      writeWeekLogs(weekStart, prevWeekLogs);
      setHolidayDates(prevHolidayDates);
    } else {
      void hapticAction();
    }
  }, [effectiveDayEntries, weekStart, weekLogs, holidayDates]);

  // ── Slot action sheet ───────────────────────────────────────────────
  const renderSlotSheet = () => {
    if (!openSheet) return null;
    const { cell, date } = openSheet;
    const course = cell.cell!.course;
    const slot = cell.cell!.slot;
    const cancelled = slot.isCancelled;
    const isDateHoliday = holidayDates.has(date);
    const currentStatus = cellLogStatus(cell);
    const canLogDate = date <= todayDate;

    return (
      <GlassSheet
        open={Boolean(openSheet)}
        onClose={() => setOpenSheet(null)}
        title={course.code}
        subtitle={`${formatDayFull(date)} • ${slot.startTime}–${slot.endTime}${slot.venue ? ` • ${slot.venue}` : ''}`}
        side="bottom"
      >
        <div className="space-y-3">
          <div className="rounded-xl border border-white/10 bg-white/5 p-3">
            <p className="text-xs text-slate-400">Current status</p>
            <p className="text-sm font-semibold text-white mt-0.5">
              {currentStatus ? currentStatus.charAt(0) + currentStatus.slice(1).toLowerCase() : 'None'}
            </p>
          </div>

          {canLogDate ? (
            <div className="grid grid-cols-3 gap-2">
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => { handlers.onLog(cell, 'ATTENDED'); setOpenSheet(null); }}
                className="text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/10"
              >
                Attend
              </GlassButton>
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (courses.find((c) => c.id === course.id)?.remainingSkips ?? 0 <= 1) void hapticWarning();
                  else void hapticAction();
                  handlers.onLog(cell, 'SKIPPED');
                  setOpenSheet(null);
                }}
                className="text-rose-400 border-rose-500/20 hover:bg-rose-500/10"
              >
                Skip
              </GlassButton>
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => { handlers.onLog(cell, 'GHOST'); setOpenSheet(null); }}
                className="text-violet-400 border-violet-500/20 hover:bg-violet-500/10"
              >
                Ghost
              </GlassButton>
            </div>
          ) : (
            <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-slate-400">
              Attendance can be logged from the day of the class.
            </p>
          )}

          <div className="grid grid-cols-2 gap-2 mt-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => {
                if (isDateHoliday) void undoHoliday(date);
                else void markHoliday(cell.dayOfWeek, date);
                setOpenSheet(null);
              }}
              className="text-amber-400 border-amber-500/20 hover:bg-amber-500/10"
              disabled={cancelled}
            >
              {cancelled ? 'Holiday (base)' : isDateHoliday ? 'Undo Holiday' : 'Holiday'}
            </GlassButton>
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => {
                handleClearLog(cell);
                setOpenSheet(null);
              }}
              className="text-slate-400 border-white/10 hover:bg-white/10"
              disabled={!currentStatus}
            >
              Clear Log
            </GlassButton>
          </div>
        </div>
      </GlassSheet>
    );
  };

  // Clear Log handler: treat as deleting the log for that cell/date. Works for
  // both slot-scoped logs and course-level quick-action logs.
  const handleClearLog = useCallback(async (cell: GridCell) => {
    if (!cell.cell) return;
    const cellDate = dateForDay(weekStart, cell.dayOfWeek);
    const courseId = cell.cell.course.id;
    const exact = weekLogs.get(logKey(courseId, cellDate, cell.startTime));
    const previous = cellLogStatus(cell);

    if (exact) {
      applyOptimisticWeekLog(weekStart, courseId, cellDate, cell.startTime, null);
    } else {
      applyOptimisticWeekLog(weekStart, courseId, cellDate, null, null);
    }

    try {
      if (exact) {
        await api.deleteLog(courseId, cellDate, undefined, cell.startTime);
      } else {
        await api.deleteLog(courseId, cellDate);
      }
      void hapticAction();
    } catch {
      if (exact) {
        applyOptimisticWeekLog(weekStart, courseId, cellDate, cell.startTime, previous);
      } else {
        applyOptimisticWeekLog(weekStart, courseId, cellDate, null, previous);
      }
    }
  }, [weekLogs, weekStart, cellLogStatus]);

  // Wrap onLog to handle CLEAR
  const originalOnLog = handlers.onLog;
  const onLogWithClear = (cell: GridCell, status: LogStatus | 'CLEAR') => {
    if (status === 'CLEAR') {
      handleClearLog(cell);
      return;
    }
    originalOnLog(cell, status as LogStatus);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setDragPreview(null)}
    >
      <div className="space-y-4">
        {/* Week banner */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            {isDefaultMode ? (
              <div className="flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 font-semibold text-amber-300">
                <Layers size={13} /> Default template
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-0.5">
                  <button
                    type="button"
                    onClick={goPrevWeek}
                    aria-label="Previous week"
                    className="rounded-lg p-1.5 text-indigo-300 hover:bg-white/10 transition-all"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span className="px-1 font-semibold text-slate-200">{weekRangeLabel}</span>
                  <button
                    type="button"
                    onClick={goNextWeek}
                    aria-label="Next week"
                    className="rounded-lg p-1.5 text-indigo-300 hover:bg-white/10 transition-all"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
                {!isCurrentWeek && (
                  <button
                    type="button"
                    onClick={goToThisWeek}
                    className="rounded-lg border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-1.5 font-semibold text-indigo-300 hover:bg-indigo-500/20 transition-all"
                  >
                    This week
                  </button>
                )}
              </>
            )}
            <span className="text-xs text-slate-500">
              {isDefaultMode
                ? '· future weeks without a custom schedule use this'
                : isPastWeek
                  ? '· past week · schedule locked, attendance editable'
                  : isDefaultSchedule
                    ? '· default schedule · edits stay in this week'
                    : '· edits stay in this week'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {!isDefaultMode && !isPastWeek && !isDefaultSchedule && (
              <button
                type="button"
                onClick={() => void resetWeek()}
                title="Discard this week's changes and use the default schedule"
                className="flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/10 hover:text-white transition-all"
              >
                <Undo2 size={12} /> Reset to default
              </button>
            )}
            <button
              type="button"
              onClick={toggleDefaultMode}
              className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-all ${
                isDefaultMode
                  ? 'border-amber-400/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                  : 'border-white/10 text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Layers size={12} /> {isDefaultMode ? 'Done editing default' : 'Edit default'}
            </button>
            <button
              type="button"
              onClick={() => void refetch()}
              className="flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/10 hover:text-white transition-all"
            >
              <RefreshCw size={12} /> Refresh
            </button>
          </div>
        </div>

        {isDefaultMode && (
          <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
            Editing the <strong className="font-semibold text-amber-100">default timetable</strong>. Every future
            week that hasn’t been customised will use it — weeks you already changed stay as they are.
          </div>
        )}

        {isPastWeek && !isDefaultMode && (
          <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-slate-400">
            This week is in the past, so its schedule is locked. You can still tap a class to fix its attendance.
          </div>
        )}

        {actionError && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            <span>{actionError}</span>
            <button type="button" onClick={clearActionError} className="shrink-0 text-rose-200 hover:text-white">
              ✕
            </button>
          </div>
        )}

        {isDesktop ? (
          <div className="flex gap-4">
            <ModulePalette
              courses={paletteCourses}
              dragActive={Boolean(dragPreview)}
              locked={!canEditSchedule}
            />

            <div
              className="grid min-w-0 flex-1 gap-2"
              style={{ gridTemplateColumns: '92px repeat(5, minmax(0, 1fr))' }}
            >
              {/* Header row */}
              <div />
              {DAY_LABELS.map((label, i) => {
                const dayOfWeek = i + 1;
                const date = weekDates[i];
                const isToday = isCurrentWeek && isSchoolDay && todayDow === dayOfWeek;
                const isHoliday = isHolidayDate(date);
                return (
                  <div
                    key={label}
                    className={`pb-1 text-center text-xs font-bold tracking-wide rounded-t-xl px-2 py-1.5 transition-colors
                      ${isHoliday
                        ? 'bg-amber-500/10 border border-amber-500/20 text-amber-400'
                        : isToday
                        ? 'text-indigo-300 border-b border-indigo-400/50'
                        : 'text-slate-400'
                      }`}
                  >
                    <div className="flex flex-col items-center gap-0.5">
                      <span>{formatDayHeader(date)}</span>
                      <span className="text-[9px] opacity-70">{DAY_SHORT_LABELS[i]}</span>
                      {isToday && (
                        <span className="ml-0.5 rounded-full bg-indigo-500/20 px-1.5 py-0 text-[8px] font-semibold">Today</span>
                      )}
                      {isHoliday && (
                        <span className="ml-0.5 rounded-full bg-amber-500/20 px-1.5 py-0 text-[8px] font-semibold text-amber-400">Holiday</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void markHoliday(dayOfWeek, date);
                      }}
                      className="mt-1.5 shrink-0 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[9px] font-semibold text-amber-400 hover:bg-amber-500/20 transition-all"
                    >
                      {isHoliday ? 'Undo Holiday' : 'Mark Holiday'}
                    </button>
                  </div>
                );
              })}

              {/* Slot rows, with the noon break between slots 2 and 3 */}
              {timetableSlots.map((def, defIndex) => (
                <SlotRowGroup
                  key={def.index}
                  defIndex={defIndex}
                  cells={grid[defIndex]}
                  openMenu={openMenu}
                  setOpenMenu={setOpenMenu}
                  dragActive={Boolean(dragPreview)}
                  handlers={{ ...handlers, onLog: onLogWithClear }}
                  weekStart={weekStart}
                  todayDate={todayDate}
                  locked={!canEditSchedule}
                  cellLogStatus={cellLogStatus}
                  isHolidayDate={isHolidayDate}
                />
              ))}
            </div>
          </div>
        ) : (
          <MobileBoard
            grid={grid}
            paletteCourses={paletteCourses}
            dragActive={Boolean(dragPreview)}
            todayDow={isSchoolDay ? todayDow : -1}
            isCurrentWeek={isCurrentWeek}
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            handlers={{ ...handlers, onLog: onLogWithClear }}
            weekStart={weekStart}
            todayDate={todayDate}
            locked={!canEditSchedule}
            cellLogStatus={cellLogStatus}
            isHolidayDate={isHolidayDate}
            weekDates={weekDates}
            onMarkHoliday={markHoliday}
            onUndoHoliday={undoHoliday}
          />
        )}
      </div>

      {createPortal(
        <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' }}>
          {dragPreview && (
            <div className="rounded-2xl border border-indigo-400/50 bg-[#161b2e]/95 px-3.5 py-2.5 shadow-2xl backdrop-blur-md scale-[1.03] select-none">
              <span className="text-[10px] font-mono font-semibold text-indigo-300">{dragPreview.code}</span>
              <p className="text-xs font-bold text-white leading-tight">{dragPreview.name}</p>
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}

      {venueEdit && (
        <VenueEditModal
          code={venueEdit.code}
          initialVenue={venueEdit.venue}
          busy={busy}
          onClose={() => setVenueEdit(null)}
          onSave={async (venue) => {
            await setVenue(venueEdit.slotId, venue.trim() || null);
            setVenueEdit(null);
          }}
        />
      )}

      {renderSlotSheet()}
    </DndContext>
  );
}

interface CellHandlers {
  onLog: (cell: GridCell, status: LogStatus) => void;
  onToggleCancelClass: (cell: GridCell) => void;
  onEditVenue: (cell: GridCell) => void;
  onRemove: (cell: GridCell) => void;
  onSlotClick: (cell: GridCell) => void;
}

interface SlotRowGroupProps {
  defIndex: number;
  cells: GridCell[];
  openMenu: string | null;
  setOpenMenu: (id: string | null) => void;
  dragActive: boolean;
  handlers: CellHandlers;
  weekStart: string;
  todayDate: string;
  locked: boolean;
  cellLogStatus: (cell: GridCell) => LogStatus | null;
  isHolidayDate: (date: string) => boolean;
}

function SlotRowGroup({
  defIndex,
  cells,
  openMenu,
  setOpenMenu,
  dragActive,
  handlers,
  weekStart,
  todayDate,
  locked,
  cellLogStatus,
  isHolidayDate,
}: SlotRowGroupProps) {
  const def = timetableSlots[defIndex];
  const breakBefore = defIndex === 2;

  return (
    <>
      {breakBefore && (
        <div className="col-span-6 my-1 flex items-center gap-3 rounded-xl border border-white/5 bg-white/[0.02] px-4 py-1.5">
          <span className="text-[10px] font-mono text-slate-500">
            {noonBreak.startTime} - {noonBreak.endTime}
          </span>
          <span className="text-[10px] font-semibold tracking-widest text-slate-500 uppercase">Noon Break</span>
          <div className="h-px flex-1 bg-white/5" />
        </div>
      )}

      {/* Time label */}
      <div className="flex flex-col justify-center px-1 text-right">
        <span className="font-mono text-[11px] text-slate-400">{def.startTime}</span>
        <span className="font-mono text-[10px] text-slate-600">{def.endTime}</span>
      </div>

      {cells.map((cell) => {
        const menuId = `${cell.dayOfWeek}:${cell.slotIndex}`;
        const cellDate = dateForDay(weekStart, cell.dayOfWeek);
        const isHoliday = isHolidayDate(cellDate);
        return (
          <SlotCell
            key={menuId}
            cell={cell}
            canLog={cellDate <= todayDate}
            logStatus={cellLogStatus(cell)}
            dragActive={dragActive}
            locked={locked}
            menuOpen={openMenu === menuId}
            onToggleMenu={() => setOpenMenu(openMenu === menuId ? null : menuId)}
            onCloseMenu={() => setOpenMenu(null)}
            onLog={(status) => handlers.onLog(cell, status)}
            onToggleCancelClass={() => handlers.onToggleCancelClass(cell)}
            onEditVenue={() => handlers.onEditVenue(cell)}
            onRemove={() => handlers.onRemove(cell)}
            onSlotClick={() => handlers.onSlotClick(cell)}
            isHoliday={isHoliday}
          />
        );
      })}
    </>
  );
}

function VenueEditModal({
  code,
  initialVenue,
  busy,
  onClose,
  onSave,
}: {
  code: string;
  initialVenue: string;
  busy: boolean;
  onClose: () => void;
  onSave: (venue: string) => void;
}) {
  const [venue, setVenue] = useState(initialVenue);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm px-4">
      <div className="w-full max-w-sm rounded-3xl border border-white/15 bg-slate-900/80 p-6 space-y-4">
        <div>
          <h3 className="text-lg font-bold text-white">Edit venue</h3>
          <p className="text-xs text-slate-400 mt-0.5">{code}</p>
        </div>
        <input
          autoFocus
          value={venue}
          onChange={(e) => setVenue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSave(venue);
            if (e.key === 'Escape') onClose();
          }}
          placeholder="e.g. Lab 204"
          maxLength={50}
          className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-indigo-400/60"
        />
        <div className="flex justify-end gap-3 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white transition-all"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onSave(venue)}
            className="rounded-xl bg-indigo-500 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 transition-all"
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface MobileBoardProps {
  grid: GridCell[][];
  paletteCourses: TimetableController['courses'];
  dragActive: boolean;
  todayDow: number;
  isCurrentWeek: boolean;
  openMenu: string | null;
  setOpenMenu: (id: string | null) => void;
  handlers: CellHandlers;
  weekStart: string;
  todayDate: string;
  locked: boolean;
  cellLogStatus: (cell: GridCell) => LogStatus | null;
  isHolidayDate: (date: string) => boolean;
  weekDates: string[];
  onMarkHoliday: (dayOfWeek: number, date: string) => void;
  onUndoHoliday: (date: string) => void;
}

/** <768px: days stack vertically, palette wraps on top. Drag works across all days. */
function MobileBoard({
  grid,
  paletteCourses,
  dragActive,
  todayDow,
  isCurrentWeek,
  openMenu,
  setOpenMenu,
  handlers,
  weekStart,
  todayDate,
  locked,
  cellLogStatus,
  isHolidayDate,
  weekDates,
  onMarkHoliday,
  onUndoHoliday,
}: MobileBoardProps) {
  return (
    <div className="space-y-3">
      <ModulePalette courses={paletteCourses} dragActive={dragActive} compact locked={locked} />

      {DAY_SHORT_LABELS.map((label, dayIndex) => {
        const day = dayIndex + 1;
        const date = weekDates[dayIndex];
        const isToday = isCurrentWeek && day === todayDow;
        const isHoliday = isHolidayDate(date);
        return (
          <div key={day} className={`rounded-2xl border p-2 transition-colors
            ${isHoliday ? 'border-amber-500/20 bg-amber-500/10' : 'border-white/10 bg-white/[0.02]'}`}>
            <div className="flex items-center justify-between px-1 pb-2">
              <div className="flex items-center gap-2">
                <span className={`text-xs font-bold tracking-wide ${isToday ? 'text-indigo-300' : isHoliday ? 'text-amber-400' : 'text-slate-300'}`}>
                  {label}
                  {isToday && (
                    <span className="ml-1.5 rounded-full bg-indigo-500/20 px-1.5 py-0.5 text-[9px] font-semibold">Today</span>
                  )}
                  {isHoliday && (
                    <span className="ml-1.5 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-400">Holiday</span>
                  )}
                </span>
                <span className="font-mono text-[10px] text-slate-500">{formatDayHeader(date)}</span>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isHoliday) {
                    void onUndoHoliday(date);
                  } else {
                    void onMarkHoliday(day, date);
                  }
                }}
                className={`shrink-0 rounded-xl border px-2 py-0.5 text-[9px] font-semibold transition-all
                  ${isHoliday
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20'
                    : 'border-white/10 text-slate-400 hover:bg-white/10 hover:text-white'
                  }`}
              >
                {isHoliday ? 'Undo' : 'Holiday'}
              </button>
            </div>

            <div className="space-y-2">
              {grid.map((slotRow, defIndex) => (
                <MobileSlotRow
                  key={slotRow[0]?.slotIndex ?? defIndex}
                  defIndex={defIndex}
                  cell={slotRow[dayIndex]}
                  canLog={date <= todayDate}
                  openMenu={openMenu}
                  setOpenMenu={setOpenMenu}
                  dragActive={dragActive}
                  locked={locked}
                  handlers={handlers}
                  weekStart={weekStart}
                  cellLogStatus={cellLogStatus}
                  isHolidayDate={isHolidayDate}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface MobileSlotRowProps {
  defIndex: number;
  cell: GridCell;
  canLog: boolean;
  openMenu: string | null;
  setOpenMenu: (id: string | null) => void;
  dragActive: boolean;
  locked: boolean;
  handlers: CellHandlers;
  weekStart: string;
  cellLogStatus: (cell: GridCell) => LogStatus | null;
  isHolidayDate: (date: string) => boolean;
}

function MobileSlotRow({
  defIndex,
  cell,
  canLog,
  openMenu,
  setOpenMenu,
  dragActive,
  locked,
  handlers,
  weekStart,
  cellLogStatus,
  isHolidayDate,
}: MobileSlotRowProps) {
  const def = timetableSlots[defIndex];
  const menuId = `${cell.dayOfWeek}:${cell.slotIndex}`;
  const cellDate = dateForDay(weekStart, cell.dayOfWeek);
  const isHoliday = isHolidayDate(cellDate);

  return (
    <>
      {defIndex === 2 && (
        <div className="flex items-center gap-2 rounded-xl border border-white/5 bg-white/[0.02] px-3 py-1">
          <span className="font-mono text-[9px] text-slate-500">
            {noonBreak.startTime} - {noonBreak.endTime}
          </span>
          <span className="text-[9px] font-semibold uppercase tracking-widest text-slate-500">Noon Break</span>
        </div>
      )}
      <div className="flex items-stretch gap-2">
        <div className="flex w-11 shrink-0 flex-col justify-center text-right">
          <span className="font-mono text-[10px] text-slate-400">{def.startTime}</span>
          <span className="font-mono text-[9px] text-slate-600">{def.endTime}</span>
        </div>
        <div className="min-w-0 flex-1">
          <SlotCell
            cell={cell}
            canLog={canLog}
            logStatus={cellLogStatus(cell)}
            dragActive={dragActive}
            locked={locked}
            menuOpen={openMenu === menuId}
            onToggleMenu={() => setOpenMenu(openMenu === menuId ? null : menuId)}
            onCloseMenu={() => setOpenMenu(null)}
            onLog={(status) => handlers.onLog(cell, status)}
            onToggleCancelClass={() => handlers.onToggleCancelClass(cell)}
            onEditVenue={() => handlers.onEditVenue(cell)}
            onRemove={() => handlers.onRemove(cell)}
            onSlotClick={() => handlers.onSlotClick(cell)}
            isHoliday={isHoliday}
          />
        </div>
      </div>
    </>
  );
}

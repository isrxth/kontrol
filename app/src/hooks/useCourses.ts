import { useCallback, useEffect, useState } from 'react';
import { api, type CourseStats, type LogStatus, type NewCourseInput, type UpdateCourseInput } from '@/lib/api';
import { CACHE_KEYS, getCached, setCached, applyOptimisticAttendance } from '@/lib/offline-store';
import { todayLocal } from '@/lib/dates';
import { applyOptimisticWeekLog, discardOptimisticWeekLog, logKey, mondayOfDate } from '@/lib/week-logs';

export function useCourses() {
  const [courses, setCourses] = useState<CourseStats[]>(
    () => getCached<CourseStats[]>(CACHE_KEYS.courses) ?? []
  );
  const [loading, setLoading] = useState(
    () => !getCached<CourseStats[]>(CACHE_KEYS.courses)
  );
  const [error, setError] = useState<string | null>(null);

  const fetchStats = useCallback(async () => {
    try {
      const data = await api.getCourseStats();
      setCourses(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load courses');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      try {
        const data = await api.getCourseStats();
        if (!cancelled) {
          setCourses(data);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load courses');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();

    const handleExternalUpdate = () => {
      void run();
    };
    const handleOptimisticUpdate = (e: Event) => {
      const custom = e as CustomEvent<{ courses: CourseStats[] }>;
      if (custom.detail?.courses) {
        setCourses(custom.detail.courses);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('kontrol:attendance-updated', handleExternalUpdate);
      window.addEventListener('kontrol:courses-optimistic', handleOptimisticUpdate);
    }

    return () => {
      cancelled = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('kontrol:attendance-updated', handleExternalUpdate);
        window.removeEventListener('kontrol:courses-optimistic', handleOptimisticUpdate);
      }
    };
  }, []);

  const logAttendance = useCallback(async (courseId: string, status: LogStatus, reason?: string) => {
    // Update every surface that shows attendance right away: the course stats
    // (card counts) and the week-log cache/event the timetable reads from.
    applyOptimisticAttendance(courseId, status);
    const logDate = todayLocal();
    const weekStart = mondayOfDate(logDate);
    applyOptimisticWeekLog(weekStart, courseId, logDate, null, status);

    try {
      await api.logAttendance(courseId, status, reason, { logDate });
      // Reconcile with server truth in the background.
      void fetchStats();
    } catch {
      // Save was rejected (not a network drop, which the outbox absorbs):
      // drop the optimistic mark and snap counts back to the server.
      discardOptimisticWeekLog(logKey(courseId, logDate, null));
      applyOptimisticWeekLog(weekStart, courseId, logDate, null, null);
      void fetchStats();
    }
  }, [fetchStats]);

  const addCourse = useCallback(async (input: NewCourseInput) => {
    await api.createCourse(input);
    await fetchStats();
  }, [fetchStats]);

  const updateCourse = useCallback(async (id: string, input: UpdateCourseInput) => {
    const updated = await api.updateCourse(id, input);
    const next = (getCached<CourseStats[]>(CACHE_KEYS.courses) ?? []).map((course) =>
      course.id === id
        ? {
            ...course,
            code: updated.code,
            name: updated.name,
            credits: updated.credits,
            totalLectures: updated.totalLectures,
            requiredRatio: updated.requiredRatio,
            isLab: updated.isLab,
          }
        : course,
    );
    setCached(CACHE_KEYS.courses, next);
    setCourses(next);
    await fetchStats();
  }, [fetchStats]);

  const deleteCourse = useCallback(async (id: string) => {
    const previous = getCached<CourseStats[]>(CACHE_KEYS.courses) ?? [];
    const next = previous.filter((course) => course.id !== id);
    setCached(CACHE_KEYS.courses, next);
    setCourses(next);
    try {
      await api.deleteCourse(id);
    } finally {
      await fetchStats();
    }
  }, [fetchStats]);

  return { courses, loading, error, refetch: fetchStats, logAttendance, addCourse, updateCourse, deleteCourse };
}

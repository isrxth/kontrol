import { Capacitor } from '@capacitor/core';
import { todayLocal } from './dates';
import {
  CACHE_KEYS,
  getCached,
  setCached,
  enqueueOutbox,
  applyOptimisticAttendance,
} from './offline-store';

export interface CourseStats {
  id: string;
  code: string;
  name: string;
  credits: number;
  totalLectures: number;
  requiredRatio: number;
  isLab: boolean;
  attendedCount: number;
  ghostCount: number;
  skippedCount: number;
  cancelledCount: number;
  maxSafeSkips: number;
  remainingSkips: number;
  riskLevel: 'SAFE' | 'WARNING' | 'DANGER';
  attendancePercentage: number;
}

export interface Course {
  id: string;
  code: string;
  name: string;
  credits: number;
  totalLectures: number;
  requiredRatio: number;
  isLab: boolean;
  createdAt: string;
}

export interface AttendanceLog {
  id: string;
  courseId: string;
  logDate: string;
  slotTime: string | null;
  status: 'ATTENDED' | 'SKIPPED' | 'CANCELLED' | 'GHOST';
  reason: string | null;
  createdAt: string;
}

export interface TimetableCourseInfo {
  id: string;
  code: string;
  name: string;
}

export interface TimetableSlot {
  id: string;
  courseId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  venue: string | null;
  isCancelled: boolean;
  course: TimetableCourseInfo;
}

export interface TimetableWeek {
  weekStart: string;
  /** True when the week still follows the default template. */
  isDefault: boolean;
  isPast: boolean;
  entries: TimetableSlot[];
}

export interface TodaySlot {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  venue: string | null;
  isCancelled: boolean;
  course: TimetableCourseInfo;
  swappedWith: { dayOfWeek: number; startTime: string; code: string } | null;
  logStatus: 'ATTENDED' | 'SKIPPED' | 'CANCELLED' | 'GHOST' | null;
}

export interface NewCourseInput {
  code: string;
  name: string;
  totalLectures: number;
  requiredRatio?: number;
  credits?: number;
  isLab?: boolean;
}

export type UpdateCourseInput = Partial<NewCourseInput>;

export type LogStatus = 'ATTENDED' | 'SKIPPED' | 'CANCELLED' | 'GHOST';

export type ProjectStatus = 'IDEA' | 'BUILDING' | 'SHIPPED' | 'PAUSED';
export type ProjectKind = 'PERSONAL' | 'COURSEWORK';export interface Project {
  id: string;
  title: string;
  kind: ProjectKind;
  courseId: string | null;
  courseCode: string | null;
  status: ProjectStatus;
  description: string | null;
  repoUrl: string | null;
  liveUrl: string | null;
  techStack: string[];
  position: number;
  doneTaskCount: number;
  totalTaskCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectTask {
  id: string;
  projectId: string;
  title: string;
  isDone: boolean;
  position: number;
  createdAt: string;
}

export interface NewProjectInput {
  title: string;
  kind: ProjectKind;
  courseId?: string | null;
  status?: ProjectStatus;
  description?: string | null;
  repoUrl?: string | null;
  liveUrl?: string | null;
  techStack?: string[] | null;
}

export type ActivityType = 'EXAM' | 'COURSEWORK' | 'EVENT' | 'OTHER';
export type ActivityPriority = 'LOW' | 'MEDIUM' | 'HIGH';

export interface Activity {
  id: string;
  title: string;
  type: ActivityType;
  courseId: string | null;
  courseCode: string | null;
  dueDate: string | null;
  dueTime: string | null;
  priority: ActivityPriority;
  notes: string | null;
  isDone: boolean;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewActivityInput {
  title: string;
  type: ActivityType;
  courseId?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  priority?: ActivityPriority;
  notes?: string | null;
}

const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform();
export const BASE = isNative
  ? (import.meta.env.VITE_API_URL || 'https://kontrol-omega.vercel.app/api')
  : (import.meta.env.VITE_API_URL || '/api');

let authToken: string | null = null;

function mirrorAuthToNative(token: string | null) {
  if (typeof window === 'undefined') return;
  try {
    const bridge = (window as unknown as { KontrolNativeBridge?: { syncAuth?: (t: string, u: string) => void } }).KontrolNativeBridge;
    if (bridge?.syncAuth) {
      bridge.syncAuth(token || '', BASE);
    }
  } catch {
    // ignore
  }
}

export function setAuthToken(token: string | null) {
  authToken = token;
  if (typeof window !== 'undefined') {
    if (token) {
      localStorage.setItem('kontrol_token', token);
    } else {
      localStorage.removeItem('kontrol_token');
    }
    mirrorAuthToNative(token);
  }
}

export function getAuthToken(): string | null {
  if (authToken) return authToken;
  if (typeof window !== 'undefined') {
    const stored = localStorage.getItem('kontrol_token');
    if (stored) {
      mirrorAuthToNative(stored);
      return stored;
    }
  }
  return null;
}

function getCacheKeyForPath(path: string): string | null {
  if (path === '/courses/stats') return CACHE_KEYS.courses;
  if (path === '/timetable') return CACHE_KEYS.timetable;
  if (path.startsWith('/timetable/week?week=')) {
    const week = decodeURIComponent(path.slice('/timetable/week?week='.length));
    return CACHE_KEYS.weekFor(week);
  }
  if (path === '/timetable/today') return CACHE_KEYS.today;
  if (path === '/projects') return CACHE_KEYS.projects;
  if (path === '/activities') return CACHE_KEYS.activities;
  return null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const cacheKey = method === 'GET' ? getCacheKeyForPath(path) : null;
  const isOnline = typeof navigator === 'undefined' || navigator.onLine;

  const headers = new Headers({ 'Content-Type': 'application/json', ...(init?.headers ?? {}) });
  const token = getAuthToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);

  try {
    if (!isOnline) {
      throw new TypeError('Failed to fetch (offline)');
    }

    const res = await fetch(`${BASE}${path}`, {
      ...init,
      headers,
      credentials: 'include',
    });
    if (res.status === 204) return undefined as T;
    if (res.status === 401) {
      if (typeof window !== 'undefined') {
        localStorage.removeItem('kontrol_token');
        window.dispatchEvent(new Event('kontrol:lock'));
      }
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error ?? 'Unauthorized');
    }
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);

    // Stale-While-Revalidate: save latest successful GET
    if (cacheKey) {
      setCached(cacheKey, body);
    }
    return body as T;
  } catch (err) {
    const isNetworkError =
      err instanceof TypeError ||
      !isOnline ||
      (err instanceof Error && /network|fetch|offline/i.test(err.message));

    if (isNetworkError) {
      // 1. If GET, return cached snapshot if available
      if (method === 'GET' && cacheKey) {
        const cached = getCached<T>(cacheKey);
        if (cached) return cached;
      }

      // 2. If Mutation, enqueue into offline outbox and apply optimistic update
      if (method !== 'GET') {
        const parsedBody = init?.body ? JSON.parse(init.body as string) : undefined;
        enqueueOutbox({
          method,
          path,
          body: parsedBody,
        });

        const logMatch = path.match(/^\/courses\/([^/]+)\/logs$/);
        if (logMatch && parsedBody?.status) {
          applyOptimisticAttendance(logMatch[1], parsedBody.status);
        }

        return {
          id: `opt_${Date.now()}`,
          ...(typeof parsedBody === 'object' ? parsedBody : {}),
        } as T;
      }
    }

    throw err;
  }
}

export const api = {
  getCourseStats: () => request<CourseStats[]>('/courses/stats'),

  getCourse: (id: string) => request<Course>(`/courses/${id}`),

  createCourse: (input: NewCourseInput) =>
    request<Course>('/courses', { method: 'POST', body: JSON.stringify(input) }),

  updateCourse: (id: string, input: UpdateCourseInput) =>
    request<Course>(`/courses/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),

  deleteCourse: (id: string) =>
    request<void>(`/courses/${id}`, { method: 'DELETE' }),

  getLogs: (courseId: string) => request<AttendanceLog[]>(`/courses/${courseId}/logs`),

  getWeekLogs: (from: string, to: string) =>
    request<AttendanceLog[]>(`/courses/logs/week?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),

  logAttendance: (courseId: string, status: LogStatus, reason?: string, options?: { logDate?: string; slotTime?: string }) =>
    request<AttendanceLog>(`/courses/${courseId}/logs`, {
      method: 'POST',
      body: JSON.stringify({ status, reason, logDate: options?.logDate ?? todayLocal(), slotTime: options?.slotTime }),
    }),

  deleteLog: (courseId: string, logDate: string, status?: string, slotTime?: string) =>
    request<void>(`/courses/${courseId}/logs`, {
      method: 'DELETE',
      body: JSON.stringify({ logDate, status, slotTime }),
    }),

  getTimetable: () => request<TimetableSlot[]>('/timetable'),

  placeSlot: (input: { courseId: string; dayOfWeek: number; slotIndex: number; venue?: string | null }) => {
    const def = slotByIndex(input.slotIndex);
    return request<TimetableSlot>('/timetable', {
      method: 'POST',
      body: JSON.stringify({
        courseId: input.courseId,
        dayOfWeek: input.dayOfWeek,
        startTime: def.startTime,
        endTime: def.endTime,
        venue: input.venue ?? null,
      }),
    });
  },

  moveSlot: (slotId: string, input: { dayOfWeek: number; slotIndex: number }) => {
    const def = slotByIndex(input.slotIndex);
    return request<TimetableSlot>(`/timetable/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify({ dayOfWeek: input.dayOfWeek, startTime: def.startTime }),
    });
  },

  updateSlot: (slotId: string, input: { courseId?: string; venue?: string | null; isCancelled?: boolean }) =>
    request<TimetableSlot>(`/timetable/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  removeSlot: (slotId: string) =>
    request<void>(`/timetable/slots/${slotId}`, { method: 'DELETE' }),

  swapBaseSlots: (slotAId: string, slotBId: string) =>
    request<{ swapped: boolean }>('/timetable/slots/swap', {
      method: 'POST',
      body: JSON.stringify({ slotAId, slotBId }),
    }),

  getWeekSchedule: (weekStart: string) =>
    request<TimetableWeek>(`/timetable/week?week=${encodeURIComponent(weekStart)}`),

  saveWeekSchedule: (weekStart: string, entries: TimetableSlot[]) =>
    request<TimetableWeek>('/timetable/week', {
      method: 'PUT',
      body: JSON.stringify({
        week: weekStart,
        entries: entries.map((entry) => ({
          id: entry.id,
          courseId: entry.courseId,
          dayOfWeek: entry.dayOfWeek,
          startTime: entry.startTime,
          venue: entry.venue,
          isCancelled: entry.isCancelled,
        })),
      }),
    }),

  resetWeekSchedule: (weekStart: string) =>
    request<TimetableWeek>('/timetable/week', {
      method: 'DELETE',
      body: JSON.stringify({ week: weekStart }),
    }),

  getToday: (date?: string) =>
    request<TodaySlot[]>(`/timetable/today${date ? `?date=${encodeURIComponent(date)}` : ''}`),

  // --- Build Vault: projects ---
  getProjects: () => request<Project[]>('/projects'),

  createProject: (input: NewProjectInput) =>
    request<Project>('/projects', { method: 'POST', body: JSON.stringify(input) }),

  updateProject: (id: string, input: Partial<NewProjectInput>) =>
    request<Project>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),

  reorderProjects: (status: ProjectStatus, orderedIds: string[]) =>
    request<{ reordered: number }>('/projects/reorder', {
      method: 'POST',
      body: JSON.stringify({ status, orderedIds }),
    }),

  deleteProject: (id: string) =>
    request<void>(`/projects/${id}`, { method: 'DELETE' }),

  getProjectTasks: (projectId: string) =>
    request<ProjectTask[]>(`/projects/${projectId}/tasks`),

  addProjectTask: (projectId: string, title: string) =>
    request<ProjectTask>(`/projects/${projectId}/tasks`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),

  updateProjectTask: (taskId: string, input: { title?: string; isDone?: boolean }) =>
    request<ProjectTask>(`/projects/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteProjectTask: (taskId: string) =>
    request<void>(`/projects/tasks/${taskId}`, { method: 'DELETE' }),

  // --- Work planner: activities ---
  getActivities: () => request<Activity[]>('/activities'),

  createActivity: (input: NewActivityInput) =>
    request<Activity>('/activities', { method: 'POST', body: JSON.stringify(input) }),

  updateActivity: (id: string, input: Partial<NewActivityInput> & { isDone?: boolean }) =>
    request<Activity>(`/activities/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),

  deleteActivity: (id: string) =>
    request<void>(`/activities/${id}`, { method: 'DELETE' }),

  // --- Authentication ---
  authStatus: () => request<{ initialized: boolean; authenticated: boolean }>('/auth/status'),

  authSetupInit: () => request<{ setupToken: string; secret: string; otpauth: string; qrDataUrl: string }>('/auth/setup', { method: 'POST' }),

  authSetupFinalize: (input: { setupToken: string; code: string; pin: string }) =>
    request<{ token: string }>('/auth/setup', { method: 'POST', body: JSON.stringify(input) }),

  verifyTotp: (code: string) => request<{ token: string }>('/auth/verify-totp', { method: 'POST', body: JSON.stringify({ code }) }),

  verifyPin: (pin: string) => request<{ token: string }>('/auth/verify-pin', { method: 'POST', body: JSON.stringify({ pin }) }),

  authLogout: () => request<void>('/auth/logout', { method: 'POST' }),

  resetTotpInit: () => request<{ setupToken: string; secret: string; otpauth: string; qrDataUrl: string }>('/auth/reset-totp/init', { method: 'POST' }),

  resetTotp: (input: { setupToken: string; code: string }) =>
    request<{ ok: boolean }>('/auth/reset-totp', { method: 'POST', body: JSON.stringify(input) }),

  changePin: (input: { currentPin: string; newPin: string }) =>
    request<{ ok: boolean }>('/auth/change-pin', { method: 'POST', body: JSON.stringify(input) }),
};

// Fixed class periods, mirroring server/src/slots.ts
export const timetableSlots = [
  { index: 1, label: '08:15 - 10:15', startTime: '08:15', endTime: '10:15' },
  { index: 2, label: '10:30 - 12:30', startTime: '10:30', endTime: '12:30' },
  { index: 3, label: '13:15 - 15:15', startTime: '13:15', endTime: '15:15' },
  { index: 4, label: '15:30 - 17:30', startTime: '15:30', endTime: '17:30' },
] as const;

export const noonBreak = { startTime: '12:30', endTime: '13:15' } as const;

function slotByIndex(index: number) {
  const def = timetableSlots.find((s) => s.index === index);
  if (!def) throw new Error(`Unknown slot index: ${index}`);
  return def;
}

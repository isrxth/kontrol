import { useState, useEffect, lazy, Suspense } from 'react';
import { ReactiveBackground } from '@/components/ui/ReactiveBackground';
import { GlassPanel } from '@/components/glassyui/glass-panel';
import { DashboardMobileSkeleton } from '@/components/ui/GlassySkeleton';
import { TabErrorBoundary } from '@/components/ui/TabErrorBoundary';
import { ModuleFormModal } from '@/components/ModuleFormModal';
import { syncAllNotifications } from '@/lib/notifications';

const TimetableBoard = lazy(() =>
  import('@/components/timetable/TimetableBoard').then((m) => ({ default: m.TimetableBoard }))
);
const BuildVault = lazy(() =>
  import('@/components/vault/BuildVault').then((m) => ({ default: m.BuildVault }))
);
const SettingsModal = lazy(() =>
  import('@/components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);

import { MobileTopBar } from './MobileTopBar';
import { MobileHeroMetric } from './MobileHeroMetric';
import { ModuleCarousel } from './ModuleCarousel';
import { QuickActionsRow } from './QuickActionsRow';
import { NextLectureBanner } from './NextLectureBanner';
import { UpNextList } from './UpNextList';
import { MobileDock } from './MobileDock';

import type { CourseStats, TodaySlot, LogStatus, NewCourseInput, UpdateCourseInput } from '@/lib/api';
import type { TimetableController } from '@/hooks/useTimetable';
import type { ProjectsController } from '@/hooks/useProjects';
import type { ActivitiesController } from '@/hooks/useActivities';

interface MobileShellProps {
  courses: CourseStats[];
  loading: boolean;
  error: string | null;
  timetable: TimetableController;
  projectsCtrl: ProjectsController;
  activitiesCtrl: ActivitiesController;
  logAttendance: (courseId: string, status: LogStatus, reason?: string) => Promise<void>;
  addCourse: (input: NewCourseInput) => Promise<void>;
  updateCourse: (id: string, input: UpdateCourseInput) => Promise<void>;
  deleteCourse: (id: string) => Promise<void>;
}

function nextLectureSlot(today: TodaySlot[]): TodaySlot | null {
  if (today.length === 0) return null;
  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const toMinutes = (t: string) => {
    const [h, m] = t.split(':').map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  return today.find((s) => !s.isCancelled && toMinutes(s.startTime) > nowMinutes) ?? null;
}

export function MobileShell({
  courses,
  loading,
  error,
  timetable,
  projectsCtrl,
  activitiesCtrl,
  logAttendance,
  addCourse,
  updateCourse,
  deleteCourse,
}: MobileShellProps) {
  const [activeTab, setActiveTab] = useState('overview');
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const selectedCourse = courses.find((c) => c.id === selectedCourseId) ?? courses[0] ?? null;
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingCourse, setEditingCourse] = useState<CourseStats | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);

  useEffect(() => {
    if (courses.length > 0) {
      void syncAllNotifications(courses, timetable.slots, activitiesCtrl.activities, new Set());
    }
  }, [courses, timetable.slots, activitiesCtrl.activities]);

  const nextLecture = nextLectureSlot(timetable.today);

  const handleSaveModule = async (input: NewCourseInput) => {
    if (editingCourse) await updateCourse(editingCourse.id, input);
    else await addCourse(input);
    await timetable.refetch();
  };

  const handleDeleteModule = async (id: string) => {
    await deleteCourse(id);
    await timetable.refetch();
    if (selectedCourseId === id) setSelectedCourseId(null);
  };

  return (
    <div className="relative min-h-screen w-full text-slate-100 antialiased overflow-x-hidden">
      {/* Background */}
      <ReactiveBackground
        colors={['#120f17', '#2460df', '#2140d5', '#002179', '#070707']}
        angle={161}
        flow={1.1}
        silk={0.35}
        grainAmount={0.03}
        scale={1.05}
        contrast={1.15}
        saturation={0.69}
      />

      {/* Top bar */}
      <MobileTopBar onSettings={() => setShowSettingsModal(true)} />

      {/* Tab content */}
      <div
        key={activeTab}
        className="mobile-tab-enter relative z-10"
        style={{ paddingBottom: 'calc(var(--sab, env(safe-area-inset-bottom, 0px)) + 88px)' }}
      >
        {activeTab === 'overview' && (
          <>
            {loading && courses.length === 0 ? (
              <DashboardMobileSkeleton />
            ) : error && courses.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-rose-400 font-semibold">API Offline</p>
                <p className="text-slate-500 text-xs mt-1">{error}</p>
              </div>
            ) : (
              <>
                {/* Hero metric */}
                <MobileHeroMetric courses={courses} />

                {/* Horizontal module carousel */}
                <div className="mb-1">
                  <div className="flex items-center justify-between px-4 mb-2">
                    <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                      Modules
                    </span>
                    {selectedCourse && (
                      <span className="text-[11px] text-indigo-400 font-semibold">
                        {selectedCourse.code} selected
                      </span>
                    )}
                  </div>
                  {courses.length === 0 ? (
                    <div className="px-4">
                      <button
                        onClick={() => setShowAddModal(true)}
                        className="w-full h-[116px] rounded-[20px] border border-dashed border-white/20
                          flex flex-col items-center justify-center gap-2
                          active:scale-[0.98] transition-transform duration-150"
                      >
                        <span className="text-white/40 text-2xl">+</span>
                        <span className="text-white/40 text-xs">Add your first module</span>
                      </button>
                    </div>
                  ) : (
                    <ModuleCarousel
                      courses={courses}
                      selectedCourseId={selectedCourse?.id}
                      onAddModule={() => setShowAddModal(true)}
                      onSelectCourse={(c) => setSelectedCourseId(c.id)}
                      onEditCourse={(c) => setEditingCourse(c)}
                    />
                  )}
                </div>

                {/* Quick actions */}
                <QuickActionsRow
                  selectedCourse={selectedCourse}
                  onLogAttendance={logAttendance}
                  onOpenTimetable={() => setActiveTab('timetable')}
                  onAddTask={() => setActiveTab('projects')}
                />

                {/* Next lecture banner */}
                <div className="px-4 mt-1 mb-2">
                  <NextLectureBanner
                    next={nextLecture}
                    onPress={() => setActiveTab('timetable')}
                  />
                </div>

                {/* Up next list */}
                <UpNextList
                  activities={activitiesCtrl.activities}
                  onViewAll={() => setActiveTab('notifications')}
                />
              </>
            )}
          </>
        )}

        {activeTab === 'timetable' && (
          <div className="px-2 pt-2">
            <TabErrorBoundary resetKey="timetable">
              <Suspense fallback={<div className="p-8 text-center text-slate-400">Loading timetable…</div>}>
                <TimetableBoard timetable={timetable} />
              </Suspense>
            </TabErrorBoundary>
          </div>
        )}

        {activeTab === 'projects' && (
          <div className="px-2 pt-2">
            <TabErrorBoundary resetKey="projects">
              <Suspense fallback={<div className="p-8 text-center text-slate-400">Loading vault…</div>}>
                <BuildVault
                  projectsCtrl={projectsCtrl}
                  activitiesCtrl={activitiesCtrl}
                  courses={courses}
                />
              </Suspense>
            </TabErrorBoundary>
          </div>
        )}

        {activeTab === 'notifications' && (
          <div className="px-4 pt-4">
            <GlassPanel className="p-8 text-center border-white/15 bg-slate-900/40">
              <h3 className="text-lg font-bold text-white">Priority Hub</h3>
              <p className="text-slate-400 text-sm mt-2">Coming soon.</p>
            </GlassPanel>
          </div>
        )}
      </div>

      {/* Floating dock */}
      <MobileDock activeTab={activeTab} setActiveTab={setActiveTab} />

      {/* Add / Edit Module sheet */}
      <ModuleFormModal
        open={showAddModal || Boolean(editingCourse)}
        mode={editingCourse ? 'edit' : 'add'}
        initial={editingCourse}
        onClose={() => {
          setShowAddModal(false);
          setEditingCourse(null);
        }}
        onSubmit={handleSaveModule}
        onDelete={editingCourse ? handleDeleteModule : undefined}
      />

      {/* Settings Modal */}
      {showSettingsModal && (
        <Suspense fallback={null}>
          <SettingsModal open={showSettingsModal} onClose={() => setShowSettingsModal(false)} />
        </Suspense>
      )}
    </div>
  );
}

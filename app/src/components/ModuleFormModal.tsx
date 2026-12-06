import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trash2, X } from 'lucide-react';
import { GlassButton } from '@/components/glassyui/glass-button';
import { GlassInput } from '@/components/glassyui/glass-input';
import { GlassPanel } from '@/components/glassyui/glass-panel';
import { GlassSwitch } from '@/components/glassyui/glass-switch';
import type { CourseStats, NewCourseInput } from '@/lib/api';

interface ModuleFormModalProps {
  open: boolean;
  mode: 'add' | 'edit';
  /** Prefill for edit mode. */
  initial?: CourseStats | null;
  onClose: () => void;
  onSubmit: (input: NewCourseInput) => Promise<void>;
  /** Provided in edit mode when deleting is allowed. */
  onDelete?: (id: string) => Promise<void>;
}

interface FormState {
  code: string;
  name: string;
  totalLectures: string;
  requiredPercent: string;
  isLab: boolean;
}

const EMPTY_FORM: FormState = {
  code: '',
  name: '',
  totalLectures: '',
  requiredPercent: '80',
  isLab: false,
};

/**
 * Shared Add/Edit module form for both the desktop dashboard and the mobile
 * shell. Renders through a portal so parent backdrop-filters cannot clip it.
 */
export function ModuleFormModal({
  open,
  mode,
  initial,
  onClose,
  onSubmit,
  onDelete,
}: ModuleFormModalProps) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Reset the form each time the modal opens (and when switching modules).
  // Keyed on the module id so a background stats refresh cannot wipe what the
  // user is currently typing.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);
    setConfirmDelete(false);
    if (mode === 'edit' && initial) {
      setForm({
        code: initial.code,
        name: initial.name,
        totalLectures: String(initial.totalLectures),
        requiredPercent: String(Math.round(initial.requiredRatio * 100)),
        isLab: initial.isLab,
      });
    } else {
      setForm(EMPTY_FORM);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, initial?.id]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const handleSubmit = async () => {
    setError(null);

    if (!form.code.trim() || !form.name.trim()) {
      setError('Code and name are required.');
      return;
    }
    const totalLectures = Number(form.totalLectures);
    if (!Number.isInteger(totalLectures) || totalLectures < 1) {
      setError('Total lectures must be a positive whole number.');
      return;
    }
    const ratio = Number(form.requiredPercent) / 100;
    if (Number.isNaN(ratio) || ratio <= 0 || ratio >= 1) {
      setError('Requirement must be between 1% and 99%.');
      return;
    }

    try {
      setSaving(true);
      await onSubmit({
        code: form.code.trim(),
        name: form.name.trim(),
        totalLectures,
        requiredRatio: ratio,
        isLab: form.isLab,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save module.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!initial || !onDelete) return;
    setError(null);
    try {
      setSaving(true);
      await onDelete(initial.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete module.');
    } finally {
      setSaving(false);
    }
  };

  const title = mode === 'edit' ? 'Edit Module' : 'Add Module';

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex flex-col justify-end sm:justify-center items-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 overflow-y-auto"
      onClick={() => { if (!saving) onClose(); }}
    >
      <GlassPanel
        className="w-full max-w-md max-h-[92dvh] sm:max-h-[85vh] overflow-y-auto rounded-t-[28px] rounded-b-none sm:rounded-3xl border-b-0 sm:border-b p-5 sm:p-6 space-y-5 border-white/15 bg-slate-900/95 relative shadow-2xl mb-0 sm:my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 bg-white/20 rounded-full mx-auto mb-1 sm:hidden" />

        <div className="flex justify-between items-center">
          <div>
            <h3 className="text-xl font-bold text-white">{title}</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {mode === 'edit' ? 'Update this module or remove it entirely' : 'Track attendance risk for a new course'}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={saving}
            aria-label="Close"
            className="p-2 text-slate-400 hover:text-white hover:bg-white/10 rounded-xl transition-all disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4">
          <GlassInput
            label="Course Code"
            placeholder="e.g. ITM 2104"
            value={form.code}
            onChange={(e) => setForm({ ...form, code: e.target.value })}
          />
          <GlassInput
            label="Course Name"
            placeholder="e.g. Machine Learning"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-4">
            <GlassInput
              label="Total Lectures"
              type="number"
              min={1}
              placeholder="30"
              value={form.totalLectures}
              onChange={(e) => setForm({ ...form, totalLectures: e.target.value })}
            />
            <GlassInput
              label="Required %"
              type="number"
              min={1}
              max={99}
              placeholder="80"
              value={form.requiredPercent}
              onChange={(e) => setForm({ ...form, requiredPercent: e.target.value })}
            />
          </div>

          <div className="flex items-start justify-between gap-4 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">Tutorial / Lab module</p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Adds a LAB tag. Attendance maths stay exactly the same.
              </p>
            </div>
            <GlassSwitch
              size="sm"
              checked={form.isLab}
              onCheckedChange={(checked) => setForm({ ...form, isLab: checked })}
              aria-label="Tutorial or lab module"
              className="mt-0.5 shrink-0"
            />
          </div>
        </div>

        {error && (
          <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2">
            {error}
          </p>
        )}

        {mode === 'edit' && onDelete && (
          <div className="pt-1 border-t border-white/10">
            {confirmDelete ? (
              <div className="space-y-2 pt-3">
                <p className="text-xs text-rose-300">
                  Delete this module? Its timetable slots and attendance logs will be removed. This cannot be undone.
                </p>
                <div className="flex gap-3">
                  <GlassButton
                    variant="ghost"
                    size="md"
                    className="flex-1 text-slate-300"
                    onClick={() => setConfirmDelete(false)}
                    disabled={saving}
                  >
                    Keep module
                  </GlassButton>
                  <GlassButton
                    variant="ghost"
                    size="md"
                    className="flex-1 text-rose-300 border-rose-500/30 hover:bg-rose-500/10"
                    onClick={handleDelete}
                    disabled={saving}
                  >
                    {saving ? 'Deleting…' : 'Delete'}
                  </GlassButton>
                </div>
              </div>
            ) : (
              <GlassButton
                variant="ghost"
                size="sm"
                className="w-full justify-center text-rose-300 border-rose-500/20 hover:bg-rose-500/10"
                onClick={() => setConfirmDelete(true)}
                disabled={saving}
              >
                <Trash2 size={14} className="mr-1.5" /> Delete module
              </GlassButton>
            )}
          </div>
        )}

        <div className="flex justify-end gap-3 pt-1">
          <GlassButton variant="ghost" size="md" onClick={onClose} disabled={saving}>
            Cancel
          </GlassButton>
          <GlassButton variant="primary" size="md" onClick={handleSubmit} disabled={saving}>
            {saving ? 'Saving…' : mode === 'edit' ? 'Save Changes' : 'Add Module'}
          </GlassButton>
        </div>
      </GlassPanel>
    </div>,
    document.body,
  );
}

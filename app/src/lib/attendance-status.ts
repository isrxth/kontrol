import { CheckCircle2, Ghost, XCircle, Ban } from 'lucide-react';

export const LOG_STATUS: Record<string, {
  label: string;
  icon: React.ComponentType<{size?: number}>;
  colorClass: string;
  bgClass: string;
  borderClass: string;
  /** Filled accent for a whole card: border + tint + soft glow. */
  cardClass: string;
  /** Solid colour for the 3px glance bar on a card. */
  barClass: string;
  /** Subtle ring for the slot wrapper behind the card. */
  ringClass: string;
}> = {
  ATTENDED: {
    label: 'Attended',
    icon: CheckCircle2,
    colorClass: 'text-emerald-400',
    bgClass: 'bg-emerald-500/15',
    borderClass: 'border-emerald-500/30',
    cardClass: 'border-emerald-400/55 bg-emerald-500/15 shadow-[0_0_20px_rgba(16,185,129,0.22)]',
    barClass: 'bg-emerald-400',
    ringClass: 'ring-1 ring-emerald-400/25',
  },
  GHOST: {
    label: 'Ghosted',
    icon: Ghost,
    colorClass: 'text-violet-400',
    bgClass: 'bg-violet-500/15',
    borderClass: 'border-violet-500/30',
    cardClass: 'border-violet-400/55 bg-violet-500/15 shadow-[0_0_20px_rgba(139,92,246,0.22)]',
    barClass: 'bg-violet-400',
    ringClass: 'ring-1 ring-violet-400/25',
  },
  SKIPPED: {
    label: 'Skipped',
    icon: XCircle,
    colorClass: 'text-rose-400',
    bgClass: 'bg-rose-500/15',
    borderClass: 'border-rose-500/30',
    cardClass: 'border-rose-400/55 bg-rose-500/15 shadow-[0_0_20px_rgba(244,63,94,0.20)]',
    barClass: 'bg-rose-400',
    ringClass: 'ring-1 ring-rose-400/25',
  },
  CANCELLED: {
    label: 'Cancelled',
    icon: Ban,
    colorClass: 'text-slate-400',
    bgClass: 'bg-slate-500/15',
    borderClass: 'border-slate-500/30',
    cardClass: 'border-slate-500/40 bg-slate-500/10',
    barClass: 'bg-slate-400',
    ringClass: 'ring-1 ring-slate-400/20',
  },
} as const;

export type LogStatusKey = keyof typeof LOG_STATUS;

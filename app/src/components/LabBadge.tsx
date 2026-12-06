import { FlaskConical } from 'lucide-react';

/**
 * Small "LAB" tag for tutorial/lab modules. Purely a label — attendance maths
 * treat lab modules exactly like any other module.
 */
export function LabBadge({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-cyan-300 leading-none ${className}`}
    >
      <FlaskConical size={9} />
      Lab
    </span>
  );
}

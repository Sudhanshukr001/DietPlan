import { ReactNode } from 'react';

export interface PillProps {
  /** Tone controls color scheme: accent, warm, plum, calm, neutral, alert */
  tone?: 'accent' | 'warm' | 'plum' | 'calm' | 'neutral' | 'alert';
  /** Optional icon component */
  icon?: ReactNode;
  /** Size: sm, md */
  size?: 'sm' | 'md';
  /** Additional className */
  className?: string;
}

const toneClasses: Record<string, string> = {
  accent: 'bg-accent text-[var(--color-accent-ink)]',
  warm: 'bg-warm text-[var(--color-warm-soft)]',
  plum: 'bg-plum text-[var(--color-plum-soft)]',
  calm: 'bg-calm text-[var(--color-calm-soft)]',
  neutral: 'bg-surface-2 text-ink-3',
  alert: 'bg-alert text-[var(--color-alert-soft)]',
};

const sizeClasses: Record<string, string> = {
  sm: 'px-1.5 py-0.5 text-[0.65rem] text-xs font-semibold rounded-full',
  md: 'px-2.5 py-1 text-[0.75rem] font-semibold rounded-full',
};

export function Pill({ tone = 'accent', icon, size = 'md', className }: PillProps): React.ReactNode {
  const toneClass = toneClasses[tone] || toneClasses['accent'];
  const sizeClass = sizeClasses[size] || sizeClasses['md'];
  const extraClass = className || '';

  const classList: (string | undefined)[] = [
    'inline-flex items-center gap-1.5 rounded-full',
    toneClass,
    sizeClass,
  ];

  if (extraClass) {
    classList.push(extraClass);
  }

  const classNameResult = classList.filter(
    (c): c is string => c !== undefined
  ).join(' ');

  return (
    <span className={classNameResult}>
      {icon ? (
        <span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">{icon}</span>
      ) : null}
    </span>
  );
}
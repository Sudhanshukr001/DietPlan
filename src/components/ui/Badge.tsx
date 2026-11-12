import { ReactNode } from 'react';

export interface BadgeProps {
  /** Tone controls color scheme: accent, warm, plum, calm, neutral, alert */
  tone?: 'accent' | 'warm' | 'plum' | 'calm' | 'neutral' | 'alert';
  /** Size of the badge */
  size?: 'sm' | 'md' | 'lg';
  /** Optional icon inside the badge */
  children?: ReactNode;
  /** Additional className */
  className?: string;
}

export function Badge({
  tone = 'accent',
  size = 'md',
  children,
  className,
}: BadgeProps): React.ReactNode {
  const tones: Record<string, string> = {
    accent: 'bg-accent text-[var(--color-accent-ink)]',
    warm: 'bg-warm text-[var(--color-warm-soft)]',
    plum: 'bg-plum text-[var(--color-plum-soft)]',
    calm: 'bg-calm text-[var(--color-calm-soft)]',
    neutral: 'bg-surface-2 text-ink-3',
    alert: 'bg-alert text-[var(--color-alert-soft)]',
  };

  const sizes: Record<string, string> = {
    sm: 'px-1.5 py-0.5 text-[0.65rem] text-xs font-semibold',
    md: 'px-2.5 py-1 text-[0.75rem] font-semibold',
    lg: 'px-3.5 py-1.5 text-[0.875rem] font-semibold',
  };

  const toneClass = tones[tone] || tones['accent'];
  const sizeClass = sizes[size] || sizes['md'];

  const classList: (string | undefined)[] = [
    'inline-flex items-center gap-1.5 rounded-full',
    toneClass,
    sizeClass,
  ];

  if (className) {
    classList.push(className);
  }

  const classNameResult = classList.filter(
    (c): c is string => c !== undefined
  ).join(' ');

  return (
    <span className={classNameResult}>
      {children}
    </span>
  );
}
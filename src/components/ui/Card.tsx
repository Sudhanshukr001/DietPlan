import { ReactNode } from 'react';

export interface CardProps {
  /** Tone controls color scheme: accent, warm, plum, calm, neutral */
  tone?: 'accent' | 'warm' | 'plum' | 'calm' | 'neutral';
  /** Additional className */
  className?: string;
  /** Children content */
  children: ReactNode;
}

export function Card({ tone = 'neutral', className, children }: CardProps): React.ReactNode {
  const tones: Record<string, string> = {
    accent: 'bg-surface border-accent-line/80',
    warm: 'bg-surface-2 border-warm-line/80',
    plum: 'bg-surface-2 border-plum-line/80',
    calm: 'bg-surface-2 border-calm-line/80',
    neutral: 'bg-surface border-line/80',
  };

  const toneClass = tones[tone] || tones['neutral'];
  const extraClass = className || '';

  const classList: (string | undefined)[] = [
    'relative rounded-2xl border',
    toneClass,
  ];

  if (extraClass) {
    classList.push(extraClass);
  }

  const classNameResult = classList.filter(
    (c): c is string => c !== undefined
  ).join(' ');

  return (
    <div className={classNameResult}>
      {children}
    </div>
  );
}
export interface MeterProps {
  /** Value from 0 to 1 */
  value: number;
  /** Label text */
  label: string;
  /** Detail/text below the meter */
  detail?: string;
  /** Tone controls color: accent, warm, calm */
  tone?: 'accent' | 'warm' | 'calm';
  /** Suffix text (e.g., "75%") */
  suffix?: string;
  /** Additional className */
  className?: string;
}

export function Meter({
  value,
  label,
  detail,
  tone = 'accent',
  suffix,
  className,
}: MeterProps): React.ReactNode {
  const toneLower = tone as 'accent' | 'warm' | 'calm' | 'accent';

  const toneBase: Record<'accent' | 'warm' | 'calm', string> = {
    accent: 'bg-accent-soft text-accent',
    warm: 'bg-warm-soft text-warm',
    calm: 'bg-calm-soft text-calm',
  };

  const toneClass = toneBase[toneLower] || toneBase['accent'];

  const percentage = Math.round(value * 100);
  const baseClasses = 'rounded-md px-2.5 py-1.5 text-[0.6875rem]';
  const toneModifier = toneClass.split(' ')[0]?.replace('bg-', '') || 'accent';
  const classes = [
    baseClasses,
    'bg-' + toneModifier + '-soft',
    toneClass,
  ];

  if (className) {
    classes.push(className);
  }

  return (
    <div className={classes.join(' ')}>
      <span className="font-medium text-ink">{label}</span>
      {detail ? <span className="block text-ink-2">{detail}</span> : null}
      {suffix ? (
        <span className="mt-0.5 font-medium text-ink-2">{suffix}</span>
      ) : null}
      <span className="mt-1 text-xs font-medium text-ink-2">{percentage}%</span>
    </div>
  );
}
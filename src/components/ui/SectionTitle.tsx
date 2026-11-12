import { ReactNode } from 'react';

export interface SectionTitleProps {
  /** The section title */
  title: string;
  /** Subtitle/hint text */
  hint?: string;
  /** Optional icon */
  icon?: ReactNode;
  /** Action element (e.g., pill or button) */
  action?: ReactNode;
  /** Additional className */
  className?: string;
}

export function SectionTitle({
  title,
  hint,
  icon,
  action,
  className,
}: SectionTitleProps): React.ReactNode {
  return (
    <div className={`flex flex-col sm:flex-row sm:items-center sm:gap-3 mb-2 ${className || ''}`}>
      {icon ? (
        <span className="text-sm align-baseline">
          {icon}
        </span>
      ) : null}
      <span className="flex-1">
        <strong className="text-lg font-semibold tracking-tight text-ink">{title}</strong>
        {hint ? (
          <p className="mt-0.5 text-xs text-ink-3">{hint}</p>
        ) : null}
      </span>
      {action ? (
        <span className="self-start sm:self-auto">{action}</span>
      ) : null}
    </div>
  );
}
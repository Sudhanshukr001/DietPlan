import { ReactNode } from 'react';

export interface EmptyStateProps {
  /** Optional icon component or SVG */
  icon?: ReactNode;
  /** Title text */
  title: string;
  /** Detail/text description */
  detail?: string;
  /** Additional className */
  className?: string;
}

export function EmptyState({
  icon,
  title,
  detail,
  className,
}: EmptyStateProps): React.ReactNode {
  return (
    <div
      className={`mt-4 text-center ${className || ''}`}
    >
      {icon ? <div className="mx-auto mb-3">{icon}</div> : null}
      <h3 className="mb-1 text-lg font-semibold text-ink">{title}</h3>
      {detail ? <p className="text-sm text-ink-2">{detail}</p> : null}
    </div>
  );
}
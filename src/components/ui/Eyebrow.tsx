import { ReactNode } from 'react';

export interface EyebrowProps {
  /** The eyebrow text */
  children: ReactNode;
  /** Additional className */
  className?: string;
}

export function Eyebrow({ children, className }: EyebrowProps): React.ReactNode {
  return (
    <span
      className={`text-xs font-medium text-ink-4 uppercase tracking-wider ${className || ''}`}
    >
      {children}
    </span>
  );
}
import { ReactNode } from 'react';

export interface ButtonProps {
  /** Variant: primary, secondary, ghost, danger */
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  /** Size: sm, md, lg */
  size?: 'sm' | 'md' | 'lg';
  /** Whether the button is disabled */
  disabled?: boolean;
  /** Optional onClick handler */
  onClick?: (e: React.MouseEvent) => void;
  /** Children content */
  children: ReactNode;
  /** Aria label for accessibility */
  'aria-label'?: string;
  /** Additional className */
  className?: string;
}

export function Button({
  variant = 'primary',
  size = 'md',
  disabled = false,
  onClick,
  children,
  'aria-label': ariaLabel,
  className,
}: ButtonProps): React.ReactNode {
  const variants: Record<string, string> = {
    primary: 'bg-accent text-[var(--color-accent-ink)] hover:bg-accent-hover',
    secondary: 'bg-surface-2 text-ink-3 hover:bg-surface-3',
    ghost: 'hover:bg-surface-3 text-ink-2',
    danger: 'bg-alert text-[var(--color-alert-soft)] hover:bg-alert-line',
  };

  const sizes: Record<string, string> = {
    sm: 'h-8 px-2.5 text-[0.6875rem] font-medium',
    md: 'h-10 px-4 text-[0.875rem] font-medium',
    lg: 'h-12 px-6 text-[1rem] font-medium',
  };

  const toneClass = variants[variant] || variants['primary'];
  const sizeClass = sizes[size] || sizes['md'];

  const classList: (string | undefined)[] = [
    'focus-ring inline-flex items-center justify-center rounded-md transition-colors',
    sizeClass,
    toneClass,
    disabled ? 'opacity-60 cursor-not-allowed' : '',
  ];

  if (className) {
    classList.push(className);
  }

  const classNameResult = classList.filter(
    (c): c is string => c !== undefined
  ).join(' ');

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={classNameResult}
      aria-label={ariaLabel}
    >
      {children}
    </button>
  );
}
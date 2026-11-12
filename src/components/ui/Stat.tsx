export interface StatProps {
  /** The value text */
  value: string | number;
  /** The label text */
  label: string;
  /** Additional className */
  className?: string;
}

export function Stat({ value, label, className }: StatProps): React.ReactNode {
  const valueStr = typeof value === 'number' ? value.toString() : String(value);

  return (
    <div className={`text-sm text-ink-2 ${className || ''}`}>
      <span className="font-medium text-ink/0.9">{valueStr}</span>
      <span className="block text-xs text-ink-3/0.6">{label}</span>
    </div>
  );
}
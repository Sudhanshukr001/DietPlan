'use client';

import { Home, CalendarDays, UserRound } from 'lucide-react';

export type TabId = 'today' | 'week' | 'you';

interface BottomNavProps {
  readonly value: TabId;
  readonly onChange: (tab: TabId) => void;
}

function NavItem({
  label,
  icon,
  active,
  onClick,
}: {
  readonly id: TabId;
  readonly label: string;
  readonly icon: React.ReactNode;
  readonly active: boolean;
  readonly onClick: () => void;
}): React.ReactNode {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className="press focus-ring group flex min-h-14 flex-1 flex-col items-center justify-center gap-1 rounded-md"
    >
      <span
        className={`flex h-7 w-14 items-center justify-center rounded-full transition-colors ${
          active ? 'bg-accent-soft-2 text-accent' : 'text-ink-3 group-hover:bg-surface-2'
        }`}
      >
        {icon}
      </span>
      <span className={`text-[0.6875rem] leading-none ${active ? 'font-semibold text-ink' : 'font-medium text-ink-3'}`}>{label}</span>
    </button>
  );
}

export function BottomNav({ value, onChange }: BottomNavProps): React.ReactNode {
  return (
    <nav
      aria-label="Main navigation"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface-glass backdrop-blur-xl supports-[backdrop-filter]:bg-surface-glass"
    >
      <div className="mx-auto flex max-w-2xl items-center justify-between px-3 pb-[env(safe-area-inset-bottom,0px)] pt-1">
        <NavItem
          id="today"
          label="Today"
          icon={<Home size={20} />}
          active={value === 'today'}
          onClick={() => onChange('today')}
        />
        <NavItem
          id="week"
          label="Week"
          icon={<CalendarDays size={20} />}
          active={value === 'week'}
          onClick={() => onChange('week')}
        />
        <NavItem
          id="you"
          label="You"
          icon={<UserRound size={20} />}
          active={value === 'you'}
          onClick={() => onChange('you')}
        />
      </div>
    </nav>
  );
}

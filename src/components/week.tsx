'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, Copy } from 'lucide-react';
import type { AppStore } from '@/lib/app/store';
import type { DayResult } from '@/lib/domain/pipeline';
import type { CalendarDay } from '@/lib/domain/types/index';
import { buildWeeklyGrocery } from '@/lib/domain/grocery';
import { Button, Card } from './ui';
import { GroceryRow } from './today';
import { SLOT_LABEL } from './meal-card';

function formatDay(day: CalendarDay): string {
  return new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );
}

function DayCard({
  day,
  isToday,
  showNumbers,
}: {
  readonly day: DayResult;
  readonly isToday: boolean;
  readonly showNumbers: boolean;
}): ReactNode {
  const [open, setOpen] = useState(isToday);
  const { plan } = day;
  const mains = plan.meals.filter((m) => m.slot === 'lunch' || m.slot === 'dinner');
  return (
    <Card as="li" className="p-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="focus-ring flex w-full items-start gap-3 p-4 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[0.9375rem] font-semibold text-ink">
            {isToday ? 'Today' : formatDay(day.date)}
          </span>
          {open ? null : (
            <span className="mt-1 block text-[0.8125rem] leading-relaxed text-ink-2">
              {mains.map((m) => m.subtitle).join(' · ')}
            </span>
          )}
        </span>
        <span className="nums shrink-0 text-right">
          <span className="block text-sm font-semibold text-ink">₹{Math.round(plan.totalCost.value)}</span>
          {showNumbers ? <span className="block text-xs text-ink-3">{plan.nutrition.actualCalories} kcal</span> : null}
        </span>
        <ChevronDown
          size={16}
          aria-hidden
          className={`mt-0.5 shrink-0 text-ink-3 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open ? (
        <dl className="grid gap-2.5 border-t border-line px-4 py-3.5">
          {plan.meals.map((meal) => (
            <div key={meal.id} className="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-2 text-[0.8125rem] leading-relaxed">
              <dt className="text-ink-3">{SLOT_LABEL[meal.slot]}</dt>
              <dd className="font-medium text-ink">{meal.subtitle}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </Card>
  );
}

export function Week({ store }: { readonly store: AppStore }): ReactNode {
  const { upcoming, today, state, profile, pantryKeys } = store;
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');

  const grocery = useMemo(() => {
    const first = upcoming[0];
    const last = upcoming[upcoming.length - 1];
    if (!first || !last || !profile) return null;
    return buildWeeklyGrocery({
      mealsByDay: upcoming.map((d) => d.plan.meals),
      fromDay: first.date,
      toDay: last.date,
      region: profile.region,
      season: first.season,
      pantry: pantryKeys,
      overrides: state.localPriceOverrides,
      dailyBudget: state.settings.dailyBudget,
    });
  }, [upcoming, profile, pantryKeys, state.localPriceOverrides, state.settings.dailyBudget]);

  const total = upcoming.reduce((sum, d) => sum + d.plan.totalCost.value, 0);
  const budget = state.settings.dailyBudget * upcoming.length;

  const copyList = async (): Promise<void> => {
    if (!grocery) return;
    const text = grocery.groups
      .map((group) => {
        const lines = group.items
          .filter((i) => !i.owned)
          .map((i) => `- ${i.name}: ${i.quantity.label}${i.laterLabel ? ` (+ ${i.laterLabel} later)` : ''}`);
        return lines.length > 0 ? `${group.label}\n${lines.join('\n')}` : '';
      })
      .filter(Boolean)
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied('done');
    } catch {
      setCopied('failed');
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-28 pt-5">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Next 7 days</h1>
        <p className="nums mt-1 text-sm text-ink-2">
          About ₹{Math.round(total)} for the week, from a budget of ₹{budget}.
        </p>
      </header>

      <ul className="grid gap-2.5">
        {upcoming.map((d) => (
          <DayCard
            key={d.date}
            day={d}
            isToday={d.date === today}
            showNumbers={!d.snapshot.advisory.suppressCalorieTargets}
          />
        ))}
      </ul>

      {grocery ? (
        <section aria-labelledby="week-shopping" className="mt-8">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h2 id="week-shopping" className="text-lg font-semibold tracking-tight text-ink">
                Shopping for the week
              </h2>
              <p className="nums text-[0.8125rem] text-ink-2">
                About ₹{Math.round(grocery.totalCost.value)} left to buy. Tick what you have.
              </p>
            </div>
            <Button size="sm" variant="secondary" className="shrink-0 whitespace-nowrap" onClick={() => void copyList()}>
              <Copy size={14} aria-hidden />
              {copied === 'done' ? 'Copied' : 'Copy list'}
            </Button>
          </div>
          {copied === 'failed' ? (
            <p role="alert" className="mb-3 text-xs font-medium text-alert">
              This browser did not allow copying.
            </p>
          ) : null}
          <div className="grid gap-3">
            {grocery.groups.map((group) => (
              <Card key={group.category} className="px-4 pb-1 pt-4">
                <h3 className="flex justify-between text-[0.8125rem] font-semibold text-ink">
                  {group.label}
                  <span className="nums font-medium text-ink-3">₹{Math.round(group.subtotal.value)}</span>
                </h3>
                <ul className="mt-1 divide-y divide-line">
                  {group.items.map((item) => (
                    <li key={item.id}>
                      <GroceryRow item={item} onToggle={() => store.togglePantry(item.foodKey)} />
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

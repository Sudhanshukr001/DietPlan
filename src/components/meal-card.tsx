'use client';

import { useState, type ReactNode } from 'react';
import {
  Apple,
  Check,
  ChevronDown,
  ChevronRight,
  Cookie,
  MoonStar,
  ShieldCheck,
  Sunrise,
  Utensils,
  type LucideIcon,
} from 'lucide-react';
import { formatDuration, formatMinute } from '@/lib/domain/time';
import type { Meal, MealIngredient, MealSlot } from '@/lib/domain/types/index';
import { Badge, Button, Card, Eyebrow } from './ui';
import { Sheet } from './sheet';

export const SLOT_LABEL: Record<MealSlot, string> = {
  breakfast: 'Breakfast',
  fruit: 'Fruit',
  lunch: 'Lunch',
  snack: 'Snack',
  dinner: 'Dinner',
};

export const SLOT_ICON: Record<MealSlot, LucideIcon> = {
  breakfast: Sunrise,
  fruit: Apple,
  lunch: Utensils,
  snack: Cookie,
  dinner: MoonStar,
};

const SLOT_TONE: Record<MealSlot, 'accent' | 'warm' | 'calm' | 'plum'> = {
  breakfast: 'warm',
  fruit: 'plum',
  lunch: 'accent',
  snack: 'calm',
  dinner: 'plum',
};

export function MealCard({
  meal,
  status,
  showNumbers,
  onToggleDone,
  onSkip,
  onUndoSkip,
  onPickIngredient,
}: {
  readonly meal: Meal;
  readonly status: 'open' | 'done' | 'skipped';
  readonly showNumbers: boolean;
  readonly onToggleDone: () => void;
  readonly onSkip: () => void;
  readonly onUndoSkip: () => void;
  readonly onPickIngredient: (item: MealIngredient) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const SlotIcon = SLOT_ICON[meal.slot];
  const settled = status !== 'open';

  return (
    <Card as="article" className="p-4">
      <div className="flex items-start gap-3">
        <Badge tone={SLOT_TONE[meal.slot]}>
          <SlotIcon size={18} strokeWidth={2} />
        </Badge>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3">
            <Eyebrow>
              {SLOT_LABEL[meal.slot]} · <span className="nums">{formatMinute(meal.startMinute)}</span>
            </Eyebrow>
            <p className="nums shrink-0 text-xs font-medium text-ink-3">
              <span className="text-sm font-semibold text-ink">₹{Math.round(meal.cost.value)}</span>
              {showNumbers ? ` · ${Math.round(meal.nutrition.calories)} kcal` : ''}
            </p>
          </div>
          <h3 className={`mt-1 text-base font-semibold leading-snug text-balance ${settled ? 'text-ink-3' : 'text-ink'}`}>
            {meal.subtitle}
          </h3>
        </div>
      </div>

      <ul className="mt-3 divide-y divide-line">
        {meal.ingredients.map((item) => (
          <li key={item.foodKey}>
            <button
              type="button"
              onClick={() => onPickIngredient(item)}
              aria-label={`${item.name}, ${item.portion.label}. Change or remove`}
              className="focus-ring flex min-h-11 w-full items-center gap-2.5 py-2 text-left text-[0.8125rem]"
            >
              <span aria-hidden className="w-5 shrink-0 text-center">
                {item.emoji}
              </span>
              <span className="min-w-0 flex-1 text-ink">{item.name}</span>
              <span className="nums shrink-0 text-xs text-ink-2">{item.portion.label}</span>
              <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-4" />
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-3 flex items-center gap-2">
        {status === 'skipped' ? (
          <Button size="sm" variant="secondary" onClick={onUndoSkip}>
            Skipped. Undo
          </Button>
        ) : (
          <>
            <Button size="sm" variant={status === 'done' ? 'quiet' : 'primary'} onClick={onToggleDone} aria-pressed={status === 'done'}>
              <Check size={15} aria-hidden />
              {status === 'done' ? 'Eaten' : 'Mark eaten'}
            </Button>
            {status === 'open' ? (
              <Button size="sm" variant="ghost" onClick={onSkip}>
                Skip
              </Button>
            ) : null}
          </>
        )}
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} className="ml-auto">
          {open ? 'Hide recipe' : `Recipe · ${formatDuration(meal.prepMinutes)}`}
          <ChevronDown size={14} aria-hidden className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </Button>
      </div>

      {open ? (
        <div className="animate-rise-in mt-3 grid gap-4 border-t border-line pt-4">
          <ol className="grid gap-2.5">
            {meal.prepSteps.map((step, index) => (
              <li key={step} className="flex gap-3 text-[0.8125rem] leading-relaxed text-ink">
                <span className="nums flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[0.6875rem] font-semibold text-ink-2">
                  {index + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
          {meal.alternatives.some((alt) => alt.swaps.length > 0) ? (
            <div>
              <p className="text-xs font-semibold text-ink">If you cannot get something</p>
              <ul className="mt-1.5 grid gap-1.5 text-xs leading-relaxed text-ink-2">
                {meal.alternatives
                  .filter((alt) => alt.swaps.length > 0)
                  .map((alt) => (
                    <li key={alt.label}>
                      <span className="font-semibold text-ink">{alt.label}:</span>{' '}
                      {alt.swaps
                        .map((swap) => {
                          const from = meal.ingredients.find((i) => i.foodKey === swap.from)?.name;
                          return from ? `${swap.toName} in place of ${from}` : swap.toName;
                        })
                        .join(', ')}
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}
          <p className="flex items-start gap-2 text-xs leading-relaxed text-ink-3">
            <ShieldCheck size={13} className="mt-0.5 shrink-0" aria-hidden />
            {meal.whyItMatters}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

/** What someone can do about one food on the plate. */
export function IngredientSheet({
  item,
  owned,
  showNumbers,
  onClose,
  onNotToday,
  onNever,
  onToggleOwned,
}: {
  readonly item: MealIngredient | null;
  readonly owned: boolean;
  readonly showNumbers: boolean;
  readonly onClose: () => void;
  readonly onNotToday: () => void;
  readonly onNever: () => void;
  readonly onToggleOwned: () => void;
}): ReactNode {
  return (
    <Sheet
      open={item !== null}
      title={item?.name ?? ''}
      description={item ? `${item.portion.label}, about ₹${Math.max(1, Math.round(item.cost.value))}` : ''}
      onClose={onClose}
    >
      {item ? (
        <div className="grid gap-4">
          {showNumbers ? (
            <p className="nums text-sm text-ink-2">
              {Math.round(item.nutrition.calories)} kcal · {Math.round(item.nutrition.protein)} g protein ·{' '}
              {Math.round(item.nutrition.fiber)} g fibre
            </p>
          ) : null}
          {item.allergenNote ? <p className="text-xs text-warm">Note: {item.allergenNote}.</p> : null}
          <div className="grid gap-2">
            <Button onClick={onNotToday}>Swap it for today</Button>
            <Button variant="secondary" onClick={onToggleOwned}>
              {owned ? 'I do not have this at home' : 'I already have this at home'}
            </Button>
            <Button variant="ghost" onClick={onNever}>
              Never suggest this
            </Button>
          </div>
          <p className="text-xs leading-relaxed text-ink-3">
            A swap plans the day again with the next best food, so other portions may shift a little.
          </p>
        </div>
      ) : null}
    </Sheet>
  );
}

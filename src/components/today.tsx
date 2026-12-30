'use client';

/**
 * Today.
 *
 * Reads everything from the `DayResult` the pipeline produced — this file makes no
 * calculations of its own. If a number appears here, it came from the domain.
 *
 * Order follows how the day is used: what is next, what to eat, what to buy, and
 * only then water, movement and sleep.
 */

import { useState, type ReactNode } from 'react';
import {
  Activity,
  BadgeIndianRupee,
  Check,
  Clock,
  Droplets,
  Leaf,
  Moon,
  ShieldCheck,
  Timer,
  TrendingUp,
} from 'lucide-react';
import { QUICK_ADD_ML, useAppStore } from '@/lib/app/store';
import { formatCost } from '@/lib/domain/budget';
import { groceryTotal } from '@/lib/domain/grocery';
import { getFood } from '@/lib/domain/data/foods';
import { formatCountdown, formatDuration, formatMinute, humanDate } from '@/lib/domain/time';
import { DISCLAIMER_SHORT } from '@/lib/domain/safety';
import { SLEEP_DISCLAIMER } from '@/lib/domain/sleep';
import { skipOptionsFor } from '@/lib/domain/meals';
import type { GroceryItem, MealIngredient, MealSlot, SkipReason, TimelineEvent } from '@/lib/domain/types/index';
import { Badge, Button, Card, EmptyState, Meter, Notice, Pill, SectionTitle } from './ui';
import { BrandMark } from './brand';
import { IngredientSheet, MealCard, SLOT_LABEL } from './meal-card';
import { PlanSummary } from './plan-summary';
import { Sheet } from './sheet';

/** Reasons offered when someone skips a meal. Plain words, no judgement. */
const SKIP_REASONS: readonly { readonly value: SkipReason; readonly label: string }[] = [
  { value: 'not-hungry', label: 'Not hungry' },
  { value: 'no-time', label: 'No time' },
  { value: 'unavailable', label: 'Could not get it' },
  { value: 'disliked', label: 'Did not want it' },
  { value: 'forgot', label: 'Forgot' },
];

function NowCard({
  event,
  tone,
  countdown,
}: {
  readonly event: TimelineEvent | null;
  readonly tone: string;
  readonly countdown: string;
}): ReactNode {
  if (!event) {
    return (
      <Card tone="accent" className="overflow-hidden">
        <div className="flex items-center gap-2">
          <Pill tone="accent" icon={<Leaf size={12} />}>
            Free time
          </Pill>
        </div>
        <h2 className="mt-2.5 text-xl font-semibold tracking-tight text-ink">Nothing scheduled right now</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-2">
          Enjoy the gap. The next thing appears here when it is time, and your plan stays put either way.
        </p>
      </Card>
    );
  }
  const live = tone === 'live';
  return (
    <Card className="overflow-hidden !p-0">
      <div className="wash-accent relative px-5 pt-5 pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.6875rem] font-bold uppercase tracking-[0.1em] ${
              live ? 'bg-accent text-[var(--color-accent-ink)]' : 'bg-surface text-ink-2 ring-1 ring-inset ring-line'
            }`}
          >
            <span
              aria-hidden
              className={`size-1.5 rounded-full bg-current ${live ? 'animate-pulse-ring' : 'animate-breathe'}`}
            />
            {live ? 'Happening now' : 'Coming up'}
          </span>
          <span className="nums inline-flex items-center gap-1 text-xs font-medium text-ink-2">
            <Clock size={12} aria-hidden />
            {formatMinute(event.startMinute)}–{formatMinute(event.endMinute)}
          </span>
        </div>

        <h2 className="mt-3 flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-balance text-ink">
          <Badge tone="accent" size="md">
            {event.emoji}
          </Badge>
          <span className="min-w-0">{event.title}</span>
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-2">{event.detail}</p>
      </div>

      {event.actions.length > 0 ? (
        <ul className="grid gap-2 px-5 pt-4">
          {event.actions.map((action) => (
            <li key={action} className="flex items-start gap-2.5 text-sm text-ink">
              <span
                aria-hidden
                className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"
              >
                <Leaf size={10} strokeWidth={2.5} />
              </span>
              {action}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3">
        <p className="text-xs leading-relaxed text-ink-3">{event.why}</p>
        <span className="nums shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-[0.6875rem] font-semibold text-ink-2">
          {live ? `Started ${countdown} ago` : countdown}
        </span>
      </div>
    </Card>
  );
}

/** One tickable line of a shopping list. */
export function GroceryRow({
  item,
  onToggle,
}: {
  readonly item: GroceryItem;
  readonly onToggle: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={item.owned}
      className="focus-ring flex min-h-12 w-full items-center gap-3 py-2 text-left"
    >
      <span
        aria-hidden
        className={`flex size-5 shrink-0 items-center justify-center rounded-md border ${
          item.owned ? 'border-accent bg-accent text-[var(--color-accent-ink)]' : 'border-field-border bg-surface'
        }`}
      >
        {item.owned ? <Check size={13} strokeWidth={3} /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-[0.8125rem] font-medium ${item.owned ? 'text-ink-3' : 'text-ink'}`}>
          <span aria-hidden>{item.emoji} </span>
          {item.name}
        </span>
        {item.laterLabel && !item.owned ? (
          <span className="nums block text-xs text-ink-3">+ {item.laterLabel} later in the week</span>
        ) : null}
      </span>
      <span className="nums shrink-0 text-right text-xs text-ink-2">{item.quantity.label}</span>
      {item.owned ? null : (
        <span className="nums w-10 shrink-0 text-right text-[0.8125rem] font-semibold text-ink">
          ₹{Math.max(1, Math.round(item.estimatedCost.value))}
        </span>
      )}
    </button>
  );
}

export function Today(): ReactNode {
  const store = useAppStore();
  const [skipping, setSkipping] = useState<string | null>(null);
  const [picked, setPicked] = useState<MealIngredient | null>(null);
  const { day, today, nowMinute, state } = store;

  if (!day) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-6">
        <Card>
          <p className="text-sm text-ink-2">Preparing your day…</p>
        </Card>
      </div>
    );
  }

  const { resolution, plan, snapshot } = day;
  const progress = snapshot.progress;
  const advisory = snapshot.advisory;
  // The same capped figure the meter uses, so the header and the bar can never
  // disagree about how much has been drunk.
  const hydration = day.consumedMl;
  const toBuy = snapshot.grocery.filter((item) => !item.owned);
  const atHome = snapshot.grocery.filter((item) => item.owned);
  const showNumbers = !advisory.suppressCalorieTargets;
  const excludedToday = state.dayPreferences[today]?.excluded ?? [];
  const skipOptions = skipping
    ? skipOptionsFor(skipping as MealSlot, {
        profile: store.profile!,
        diet: state.diet,
        date: today,
        season: day.season,
        pantry: store.pantryKeys,
        dailyBudget: state.settings.dailyBudget,
        priceOverrides: state.localPriceOverrides,
        targets: { calories: day.targets.calories.value, protein: day.targets.protein.value },
        isRestDay: false,
      })
    : [];
  const skippingMeal = skipping ? plan.meals.find((m) => m.slot === skipping) ?? null : null;
  const skippingEvent = skippingMeal
    ? snapshot.schedule.events.find((e) => e.mealId === skippingMeal.id) ?? null
    : null;
  const skippingEventId =
    skippingEvent?.id ?? (skippingMeal ? `${today}:meal:${skippingMeal.id}` : null);

  const skippedIds = new Set(state.skips.filter((s) => s.date === today).map((s) => s.eventId));
  const doneIds = new Set(
    Object.entries(state.completedEvents)
      .filter(([, d]) => d === today)
      .map(([id]) => id),
  );
  // The movement event is the one non-meal thing the day counts towards "done".
  const exerciseEvent = snapshot.schedule.events.find((e) => e.kind === 'exercise') ?? null;
  const exerciseDone = exerciseEvent !== null && doneIds.has(exerciseEvent.id);
  const windDownLogged = state.sleep.some((s) => s.date === today);

  const doneCount = resolution.completedCount;
  const totalCount = resolution.totalCount;
  const allDone = totalCount > 0 && doneCount >= totalCount;

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-28 pt-5">
      <header className="mb-5 flex items-center gap-3">
        <BrandMark size={36} />
        <div className="min-w-0">
          <p className="text-[0.8125rem] text-ink-3">{humanDate(today)}</p>
          <h1 className="text-xl font-semibold tracking-tight text-balance text-ink sm:text-2xl">
            {store.profile?.name ? `${store.profile.name}, here is today` : 'Here is today'}
          </h1>
        </div>
      </header>

      {!store.canPersist ? (
        <div className="mb-4">
          <Notice>
            This browser is blocking local storage, so today&rsquo;s plan will disappear when you close the tab. Private
            browsing is the usual cause.
          </Notice>
        </div>
      ) : null}

      {advisory.active ? (
        <Card tone="calm" className="mb-4">
          <SectionTitle title="Please check these with your doctor" icon={<ShieldCheck size={16} className="text-calm" />} />
          <ul className="mt-2.5 grid gap-2">
            {advisory.copy.map((line) => (
              <li key={line.condition} className="text-[0.8125rem] leading-relaxed text-ink">
                <span className="font-semibold">{line.headline}:</span> {line.body}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <div className="stack-8">
        <NowCard
          event={resolution.nowEvent}
          tone={resolution.tone}
          countdown={
            resolution.minutesUntilNext !== null ? formatCountdown(resolution.minutesUntilNext) : 'nothing else today'
          }
        />

        <section aria-labelledby="today-meals">
          <h2 id="today-meals" className="mb-3 text-lg font-semibold tracking-tight text-ink">
            Your food for today
          </h2>
          <PlanSummary
            day={day}
            profile={store.profile!}
            diet={state.diet}
            dailyBudget={state.settings.dailyBudget}
            onSetBudget={(dailyBudget) => store.updateSettings({ dailyBudget })}
          />
          {excludedToday.length > 0 ? (
            <div className="mt-3">
              <Notice
                tone="accent"
                action={
                  <Button size="sm" variant="secondary" onClick={() => store.clearExclusions(today)}>
                    Undo swaps
                  </Button>
                }
              >
                Planned without {excludedToday.map((key) => getFood(key)?.name ?? key).join(', ')} today.
              </Notice>
            </div>
          ) : null}
          <ul className="mt-3 grid gap-3">
            {plan.meals.map((meal) => {
              const event = snapshot.schedule.events.find((e) => e.mealId === meal.id) ?? null;
              const eventId = event?.id ?? `${today}:meal:${meal.id}`;
              const done = doneIds.has(eventId);
              return (
                <li key={meal.id}>
                  <MealCard
                    meal={meal}
                    status={done ? 'done' : skippedIds.has(eventId) ? 'skipped' : 'open'}
                    showNumbers={showNumbers}
                    onToggleDone={() => {
                      if (done) store.uncompleteEvent(eventId);
                      else store.completeEvent(eventId, today);
                    }}
                    onSkip={() => setSkipping(meal.slot)}
                    onUndoSkip={() => store.uncompleteEvent(eventId)}
                    onPickIngredient={setPicked}
                  />
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="today-grocery">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 id="today-grocery" className="text-lg font-semibold tracking-tight text-ink">
              Shopping for today
            </h2>
            {toBuy.length > 0 ? (
              <p className="nums text-[0.8125rem] text-ink-2">
                {toBuy.length} items, about ₹{Math.round(groceryTotal(snapshot.grocery).value)}
              </p>
            ) : null}
          </div>
          <Card className="px-4 py-2">
            {toBuy.length === 0 ? (
              <div className="py-2">
                <EmptyState icon="🧺" title="Nothing to buy" detail="Everything in today&rsquo;s plan is already at home." />
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {toBuy.map((item) => (
                  <li key={item.id}>
                    <GroceryRow item={item} onToggle={() => store.togglePantry(item.foodKey)} />
                  </li>
                ))}
              </ul>
            )}
            {atHome.length > 0 ? (
              <details className="border-t border-line">
                <summary className="focus-ring flex min-h-11 cursor-pointer items-center text-xs font-semibold text-ink-2">
                  Already at home ({atHome.length})
                </summary>
                <ul className="divide-y divide-line pb-1">
                  {atHome.map((item) => (
                    <li key={item.id}>
                      <GroceryRow item={item} onToggle={() => store.togglePantry(item.foodKey)} />
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </Card>
        </section>

        <section aria-labelledby="today-water">
          <h2 id="today-water" className="sr-only">
            Water
          </h2>
          <Card>
            <SectionTitle
              title="Water"
              hint={day.hydrationTarget.basis}
              icon={<Droplets size={16} className="text-calm" />}
              action={
                <span className="nums text-sm font-semibold text-ink">
                  {hydration}
                  <span className="text-xs font-medium text-ink-3"> of {day.hydrationTarget.targetMl} ml</span>
                </span>
              }
            />
            <div className="mt-4">
            <Meter
              value={progress.hydration.value}
              label="Drunk so far"
              tone="calm"
              suffix={`${Math.round(progress.hydration.value * 100)}%`}
            />
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2">
              {QUICK_ADD_ML.map((ml) => (
                <Button
                  key={ml}
                  variant="secondary"
                  onClick={() => store.addWater(ml, today, nowMinute)}
                  className="nums"
                >
                  +{ml} ml
                </Button>
              ))}
            </div>
            {day.hydrationTarget.consultNote ? (
              <p className="mt-3 flex items-start gap-2 rounded-md bg-calm-soft px-3 py-2 text-xs leading-relaxed text-ink">
                <ShieldCheck size={13} className="mt-0.5 shrink-0 text-calm" aria-hidden />
                {day.hydrationTarget.consultNote}
              </p>
            ) : null}
          </Card>
        </section>

        <section aria-labelledby="today-progress">
          <h2 id="today-progress" className="sr-only">
            Where you are
          </h2>
          <Card>
            <SectionTitle
              title="How today is going"
              hint={progress.disclaimer}
              action={
                <Pill tone={allDone ? 'accent' : 'neutral'}>{allDone ? 'All done' : `${doneCount} of ${totalCount} done`}</Pill>
              }
            />
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Meter value={progress.nutrition.value} label="Meals" suffix={`${progress.mealsDone} of ${progress.mealsTotal}`} />
              <Meter value={progress.exercise.value} label="Movement" tone="warm" />
              <Meter value={progress.hydration.value} label="Water" tone="calm" />
              <Meter value={progress.sleep.value} label="Sleep routine" tone="calm" />
            </div>
          </Card>
        </section>

        <section aria-labelledby="today-move">
          <h2 id="today-move" className="sr-only">
            Movement
          </h2>
          <Card>
            <SectionTitle
              title={day.workout.name}
              hint={`${day.workout.totalMinutes} min · ${day.workout.noGymNote}`}
              icon={<Activity size={16} className="text-warm" />}
              action={
                <span className="nums inline-flex items-center gap-1 text-sm font-semibold text-ink">
                  <Timer size={14} aria-hidden />
                  {day.workout.totalMinutes}m
                </span>
              }
            />
            <ol className="stagger mt-4 grid gap-2">
              {day.workout.blocks.map((block) => (
                <li
                  key={block.id}
                  className="flex items-center gap-3 rounded-md border border-line bg-surface-2/50 px-3 py-2.5"
                >
                  <Badge tone="warm" size="sm">
                    {block.emoji}
                  </Badge>
                  <span className="min-w-0 flex-1 text-[0.8125rem] font-medium text-ink">{block.name}</span>
                  <span className="nums shrink-0 text-xs text-ink-2">
                    {block.sets ? `${block.sets}×` : ''}
                    {block.reps ?? (block.holdSeconds ? `${block.holdSeconds}s` : `${block.minutes} min`)}
                  </span>
                </li>
              ))}
            </ol>
            <p className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-ink-3">
              <TrendingUp size={13} className="mt-0.5 shrink-0 text-ink-4" aria-hidden />
              {day.workout.whyItMatters}
            </p>
            {exerciseEvent ? (
              <div className="mt-4 border-t border-line pt-3">
                <Button
                  size="sm"
                  variant={exerciseDone ? 'secondary' : 'primary'}
                  onClick={() => {
                    if (!exerciseEvent) return;
                    if (exerciseDone) store.uncompleteEvent(exerciseEvent.id);
                    else store.completeEvent(exerciseEvent.id, today);
                  }}
                >
                  {exerciseDone ? 'Undo done' : 'Mark movement done'}
                </Button>
              </div>
            ) : null}
          </Card>
        </section>

        <section aria-labelledby="today-sleep">
          <h2 id="today-sleep" className="sr-only">
            Tonight
          </h2>
          <Card>
            <SectionTitle
              title="Tonight"
              hint={`Around ${formatMinute(day.sleepPlan.targetBedMinute)}`}
              icon={<Moon size={16} className="text-plum" />}
            />
            <ol className="mt-4 grid gap-0">
              {day.sleepPlan.ladder.map((step, index) => (
                <li key={step.id} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <span
                      aria-hidden
                      className={`mt-0.5 size-2.5 rounded-full ring-4 ring-surface ${
                        index === 0 ? 'bg-plum' : 'bg-line-strong'
                      }`}
                    />
                    {index < day.sleepPlan.ladder.length - 1 ? (
                      <span aria-hidden className="w-px flex-1 bg-line" />
                    ) : null}
                  </div>
                  <div className="pb-4">
                    <span className="nums block text-[0.6875rem] font-semibold text-ink-3">
                      {formatMinute(step.minute)}
                    </span>
                    <span className="mt-0.5 block text-[0.8125rem] font-medium text-ink">
                      <span aria-hidden>{step.emoji} </span>
                      {step.title}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-4">
              <Button
                size="sm"
                variant={windDownLogged ? 'secondary' : 'primary'}
                onClick={() => store.logSleep(today, !windDownLogged)}
              >
                {windDownLogged ? 'Undo wind-down' : 'Mark wind-down done'}
              </Button>
            </div>
            <p className="mt-3 flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-xs leading-relaxed text-ink-3">
              <Moon size={13} className="mt-0.5 shrink-0 text-ink-4" aria-hidden />
              {SLEEP_DISCLAIMER}
            </p>
          </Card>
        </section>
      </div>

      <footer className="hairline mt-8 pt-4">
        <p className="text-xs leading-relaxed text-ink-3">{DISCLAIMER_SHORT}</p>
      </footer>

      <IngredientSheet
        item={picked}
        owned={picked !== null && store.pantryKeys.includes(picked.foodKey)}
        showNumbers={showNumbers}
        onClose={() => setPicked(null)}
        onNotToday={() => {
          if (picked) store.excludeForDay(picked.foodKey, today);
          setPicked(null);
        }}
        onNever={() => {
          if (picked) store.dislikeFood(picked.foodKey);
          setPicked(null);
        }}
        onToggleOwned={() => {
          if (picked) store.togglePantry(picked.foodKey);
          setPicked(null);
        }}
      />

      <Sheet
        open={skipping !== null}
        title={skipping ? `Skipping ${SLOT_LABEL[skipping as MealSlot]}?` : ''}
        description="Pick something instead — nothing here is a lecture."
        onClose={() => setSkipping(null)}
      >
        {skipOptions.length > 0 ? (
          <ul className="grid gap-2">
            {skipOptions.map((option) => (
              <li key={option.headline}>
                <button
                  type="button"
                  onClick={() => {
                    if (skippingEventId) {
                      store.skipEvent(skippingEventId, today, skipping as MealSlot, 'not-hungry');
                    }
                    setSkipping(null);
                  }}
                  className="press focus-ring w-full rounded-md border border-line bg-surface p-3.5 text-left hover:border-accent-line hover:bg-accent-soft"
                >
                  <span className="block text-sm font-semibold text-ink">{option.headline}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-ink-2">{option.detail}</span>
                  <span className="nums mt-1.5 flex flex-wrap items-center gap-2 text-[0.6875rem] text-ink-3">
                    <span className="inline-flex items-center gap-1">
                      <Timer size={11} aria-hidden />
                      {formatDuration(option.minutesToPrepare)}
                    </span>
                    {option.costDelta !== 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <BadgeIndianRupee size={11} aria-hidden />
                        {option.costDelta < 0 ? 'saves' : 'costs'}{' '}
                        {formatCost({
                          value: Math.abs(option.costDelta),
                          range: { low: Math.abs(option.costDelta), high: Math.abs(option.costDelta) },
                          basis: 'derived',
                          confidence: 'medium',
                        })}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon="🍽️"
            title="No swap needed"
            detail="There is nothing better to suggest for this one — eating it as planned is fine."
          />
        )}
        <div className="mt-4 border-t border-line pt-4">
          <p className="mb-2 text-xs font-semibold text-ink">Or just tell us why</p>
          <div className="flex flex-wrap gap-2">
            {SKIP_REASONS.map((reason) => (
              <Button
                key={reason.value}
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (skippingEventId) {
                    store.skipEvent(skippingEventId, today, skipping as MealSlot, reason.value);
                  }
                  setSkipping(null);
                }}
              >
                {reason.label}
              </Button>
            ))}
          </div>
        </div>
      </Sheet>
    </div>
  );
}

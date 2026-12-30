'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, Info, SlidersHorizontal } from 'lucide-react';
import type { DayResult } from '@/lib/domain/pipeline';
import type { DietPreference, Profile } from '@/lib/domain/types/index';
import { DIET_LABELS } from '@/lib/domain/diet';
import { ACTIVITY_LABELS, GOAL_LABELS } from '@/lib/domain/nutrition';
import { Button, Card, Meter, Notice } from './ui';

/** Whether today's food fits this person and this budget, on one card. */
export function PlanSummary({
  day,
  profile,
  diet,
  dailyBudget,
  onSetBudget,
}: {
  readonly day: DayResult;
  readonly profile: Profile;
  readonly diet: DietPreference;
  readonly dailyBudget: number;
  readonly onSetBudget: (rupees: number) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const { nutrition, totalCost, withinBudget, advisoryNotes } = day.plan;
  const cost = Math.round(totalCost.value);
  const spare = dailyBudget - cost;
  // Someone who told us about disordered eating sees food and money, never numbers to hit.
  const showNumbers = !day.snapshot.advisory.suppressCalorieTargets;
  const suggested = nutrition.suggestedBudget;

  return (
    <Card className="p-4">
      <div className="flex items-end justify-between gap-3">
        <p className="nums text-3xl font-semibold tracking-tight text-ink">
          ₹{cost}
          <span className="ml-1.5 text-sm font-medium text-ink-3">of ₹{dailyBudget}</span>
        </p>
        <p className={`nums text-right text-[0.8125rem] font-semibold ${withinBudget ? 'text-accent' : 'text-alert'}`}>
          {spare > 0 ? `₹${spare} to spare` : withinBudget ? 'Uses your full budget' : `₹${-spare} over`}
        </p>
      </div>

      {showNumbers ? (
        <div className="mt-4 grid gap-3.5 sm:grid-cols-3">
          <Meter
            value={nutrition.actualCalories / Math.max(1, nutrition.targetCalories)}
            label="Energy"
            suffix={`${nutrition.actualCalories} / ${nutrition.targetCalories} kcal`}
            tone="warm"
          />
          <Meter
            value={nutrition.actualProtein / Math.max(1, nutrition.targetProtein)}
            label="Protein"
            suffix={`${nutrition.actualProtein} / ${nutrition.targetProtein} g`}
          />
          <Meter
            value={nutrition.fiberGrams / Math.max(1, nutrition.targetFiber)}
            label="Fibre"
            suffix={`${nutrition.fiberGrams} / ${nutrition.targetFiber} g`}
            tone="calm"
          />
        </div>
      ) : null}

      {(showNumbers && nutrition.notes.length > 0) || advisoryNotes.length > 0 ? (
        <div className="mt-4">
          <Notice
            icon={<Info size={15} aria-hidden />}
            action={
              showNumbers && suggested !== null ? (
                <Button size="sm" variant="secondary" onClick={() => onSetBudget(suggested)}>
                  Use ₹{suggested} a day
                </Button>
              ) : undefined
            }
          >
            {[...advisoryNotes, ...(showNumbers ? nutrition.notes : [])].map((note) => (
              <p key={note} className="[&+p]:mt-1.5">
                {note}
              </p>
            ))}
          </Notice>
        </div>
      ) : null}
      {showNumbers && day.targets.guardNote ? (
        <div className="mt-3">
          <Notice tone="calm">{day.targets.guardNote}</Notice>
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="focus-ring mt-3 flex min-h-10 w-full items-center gap-2 rounded-md text-left text-xs font-medium text-ink-2"
      >
        <SlidersHorizontal size={14} aria-hidden className="shrink-0 text-ink-3" />
        <span className="min-w-0 flex-1">
          {DIET_LABELS[diet.dietType]} · {GOAL_LABELS[profile.goal]}
        </span>
        <ChevronDown size={15} aria-hidden className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open ? (
        <dl className="mt-1 grid gap-2 border-t border-line pt-3 text-xs leading-relaxed text-ink-2">
          <div>
            <dt className="font-semibold text-ink">Made for</dt>
            <dd className="nums">
              {profile.age} years, {profile.heightCm} cm, {profile.weightKg} kg. {ACTIVITY_LABELS[profile.activityLevel]}.
            </dd>
          </div>
          {showNumbers ? (
            <div>
              <dt className="font-semibold text-ink">How the targets are worked out</dt>
              <dd>{day.targets.basis}</dd>
            </div>
          ) : null}
          <div>
            <dt className="font-semibold text-ink">About the prices</dt>
            <dd>
              Typical shop prices for your region, for the amount you eat and not the whole packet. Add what you pay
              locally under You.
            </dd>
          </div>
        </dl>
      ) : null}
    </Card>
  );
}

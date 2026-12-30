'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import type { AppStore } from '@/lib/app/store';
import {
  checkAge,
  checkBudget,
  checkHeight,
  checkWeight,
  normaliseNumericText,
  parseNumericText,
  sanitizeNumericText,
} from '@/lib/domain/units';
import { ACTIVITY_LABELS, GOAL_LABELS } from '@/lib/domain/nutrition';
import { ALLERGY_OPTIONS, DIET_LABELS, dislikeOptions } from '@/lib/domain/diet';
import { REGIONS, regionMultiplier } from '@/lib/domain/seasonal';
import { CONDITION_LABELS } from '@/lib/domain/safety';
import { LEVEL_LABELS } from '@/lib/domain/fitness';
import { deriveSchedule } from '@/lib/domain/schedule';
import { formatMinute24, parseMinute24 } from '@/lib/domain/time';
import { getFood } from '@/lib/domain/data/foods';
import type {
  ActivityLevel,
  DeclaredCondition,
  DietType,
  FitnessGoal,
  FitnessLevel,
  Food,
  FoodKey,
  Profile,
  Sex,
} from '@/lib/domain/types/index';
import { Button, Card, Chip, Field, SectionTitle, inputClass, selectClass } from './ui';
import { Sheet } from './sheet';

interface YouProps {
  readonly store: AppStore;
}

function Group({ title, hint, children }: { readonly title: string; readonly hint?: string; readonly children: ReactNode }): ReactNode {
  return (
    <Card>
      <SectionTitle title={title} hint={hint} />
      <div className="mt-4 grid gap-5">{children}</div>
    </Card>
  );
}

function Options<T extends string>({ labels }: { readonly labels: Record<T, string> }): ReactNode {
  return (Object.keys(labels) as T[]).map((key) => (
    <option key={key} value={key}>
      {labels[key]}
    </option>
  ));
}

/** Body numbers and budget, saved together so a half-typed value never reaches the plan. */
function Basics({ store, profile }: { readonly store: AppStore; readonly profile: Profile }): ReactNode {
  const savedBudget = store.state.settings.dailyBudget;
  const [name, setName] = useState(profile.name);
  const [age, setAge] = useState(String(profile.age));
  const [height, setHeight] = useState(String(profile.heightCm));
  const [weight, setWeight] = useState(String(profile.weightKg));
  const [budget, setBudget] = useState(String(savedBudget));
  const [saved, setSaved] = useState(false);

  const values = {
    age: parseNumericText(age),
    height: parseNumericText(height),
    weight: parseNumericText(weight, 1),
    budget: parseNumericText(budget),
  };
  const errors = {
    age: checkAge(values.age).message,
    height: checkHeight(values.height).message,
    weight: checkWeight(values.weight).message,
    budget: checkBudget(values.budget).message,
  };
  const valid = Object.values(errors).every((e) => e === '');
  const changed =
    name.trim() !== profile.name ||
    values.age !== profile.age ||
    values.height !== profile.heightCm ||
    values.weight !== profile.weightKg ||
    values.budget !== savedBudget;

  const number = (
    label: string,
    value: string,
    set: (v: string) => void,
    error: string,
    decimals: 0 | 1 = 0,
  ): ReactNode => (
    <Field label={label} error={error} control>
      <input
        className={`${inputClass} nums`}
        inputMode={decimals ? 'decimal' : 'numeric'}
        value={value}
        aria-invalid={error !== ''}
        onChange={(e) => {
          set(sanitizeNumericText(e.target.value, decimals));
          setSaved(false);
        }}
        onBlur={(e) => set(normaliseNumericText(e.target.value, decimals))}
      />
    </Field>
  );

  const save = (): void => {
    if (!valid) return;
    store.updateProfile({
      name: name.trim(),
      age: values.age ?? profile.age,
      heightCm: values.height ?? profile.heightCm,
      weightKg: values.weight ?? profile.weightKg,
    });
    store.updateSettings({ dailyBudget: values.budget ?? savedBudget });
    setSaved(true);
  };

  return (
    <Group title="You and your budget" hint="Your portions and daily targets come from these.">
      <Field label="Name">
        <input
          className={inputClass}
          value={name}
          placeholder="Optional"
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
          }}
        />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        {number('Age (years)', age, setAge, errors.age)}
        {number('Budget (₹ a day)', budget, setBudget, errors.budget)}
        {number('Height (cm)', height, setHeight, errors.height)}
        {number('Weight (kg)', weight, setWeight, errors.weight, 1)}
      </div>
      <div className="flex items-center gap-3">
        <Button onClick={save} disabled={!valid || !changed}>
          Save changes
        </Button>
        <p role="status" className="text-[0.8125rem] text-ink-2">
          {saved && !changed ? 'Saved. Your plan is updated.' : ''}
        </p>
      </div>
    </Group>
  );
}

/** One food price, committed when the user leaves the field. */
function PriceRow({ store, food, average }: { readonly store: AppStore; readonly food: Food; readonly average: number }): ReactNode {
  const own = store.state.localPriceOverrides[food.key];
  const [text, setText] = useState(own !== undefined ? String(own) : '');
  const commit = (): void => {
    const value = parseNumericText(text);
    const usable = value !== null && value > 0 && value <= 5000;
    if (!usable) setText('');
    store.setLocalPrice(food.key, usable ? value : null);
  };
  const { unit, unitGrams } = food.price;
  const per = unit === 'kg' && unitGrams !== 1000 ? `${unitGrams} g` : unit;
  return (
    <label className="flex min-h-12 items-center gap-3 py-1.5 text-[0.8125rem]">
      <span className="min-w-0 flex-1 text-ink">
        <span aria-hidden>{food.emoji} </span>
        {food.name}
      </span>
      <span className="nums shrink-0 text-xs text-ink-3">₹ per {per}</span>
      <input
        className="field nums min-h-10 !w-20 shrink-0 text-right"
        inputMode="numeric"
        value={text}
        placeholder={String(average)}
        onChange={(e) => setText(sanitizeNumericText(e.target.value))}
        onBlur={commit}
      />
    </label>
  );
}

export function You({ store }: YouProps): ReactNode {
  const p = store.profile;
  const { settings, diet, health } = store.state;
  const [resetting, setResetting] = useState(false);
  const [exercise, setExercise] = useState(String(p?.exerciseMinutesPerDay ?? 30));

  // Only what this week's plan buys: a price list of every food would be a chore.
  const priced = useMemo(() => {
    const keys = new Set<FoodKey>();
    for (const day of store.upcoming) {
      for (const meal of day.plan.meals) {
        for (const item of meal.ingredients) keys.add(item.foodKey === 'roti' ? 'atta' : item.foodKey);
      }
    }
    for (const key of Object.keys(store.state.localPriceOverrides)) keys.add(key as FoodKey);
    return [...keys]
      .map((key) => getFood(key))
      .filter((f): f is Food => f !== undefined)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [store.upcoming, store.state.localPriceOverrides]);

  if (!p) return null;

  const toggleAllergy = (keys: readonly FoodKey[]): void => {
    const hasAll = keys.every((key) => diet.allergies.includes(key));
    const next = hasAll ? diet.allergies.filter((key) => !keys.includes(key)) : [...diet.allergies, ...keys];
    store.updateDiet({ allergies: [...new Set(next)] });
  };

  const toggleDislike = (key: FoodKey): void => {
    store.updateDiet({
      dislikes: diet.dislikes.includes(key) ? diet.dislikes.filter((k) => k !== key) : [...diet.dislikes, key],
    });
  };

  const toggleCondition = (condition: DeclaredCondition): void => {
    const current: readonly DeclaredCondition[] = health.declaredConditions.filter((c) => c !== 'none');
    const next = current.includes(condition) ? current.filter((c) => c !== condition) : [...current, condition];
    store.updateHealth({ declaredConditions: next.length > 0 ? next : ['none'] });
  };

  /** Meal times follow from these three, so all of them are worked out again. */
  const setTime = (field: 'wakeMinute' | 'sleepMinute' | 'exerciseMinute', text: string): void => {
    const minute = parseMinute24(text);
    if (minute === null) return;
    const s = { ...p.schedule, [field]: minute };
    store.updateProfile({
      schedule: deriveSchedule({
        wakeMinute: s.wakeMinute,
        sleepMinute: s.sleepMinute,
        exerciseMinute: s.exerciseMinute,
        chronotype: s.chronotype,
        workPattern: s.workPattern,
        goal: p.goal,
      }),
    });
  };

  const commitExercise = (): void => {
    const minutes = parseNumericText(exercise);
    const usable = minutes !== null && minutes <= 180 ? minutes : p.exerciseMinutesPerDay;
    setExercise(String(usable));
    store.updateProfile({ exerciseMinutesPerDay: usable });
  };

  const dislikeKeys = new Set(dislikeOptions(diet.dietType).map((f) => f.key));
  const dislikes = [
    ...dislikeOptions(diet.dietType),
    // Foods turned off from a meal card must stay reachable, or they could never be turned back on.
    ...diet.dislikes.filter((k) => !dislikeKeys.has(k)).map((k) => getFood(k)).filter((f): f is Food => f !== undefined),
  ];

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-28 pt-5">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">You</h1>
        <p className="mt-1 text-sm text-ink-2">Change anything here and your plan follows.</p>
      </header>

      <div className="grid gap-4">
        <Basics store={store} profile={p} />

        <Group title="Goal and activity">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Your goal">
              <select className={selectClass} value={p.goal} onChange={(e) => store.updateProfile({ goal: e.target.value as FitnessGoal })}>
                <Options labels={GOAL_LABELS} />
              </select>
            </Field>
            <Field label="A normal day">
              <select
                className={selectClass}
                value={p.activityLevel}
                onChange={(e) => store.updateProfile({ activityLevel: e.target.value as ActivityLevel })}
              >
                <Options labels={ACTIVITY_LABELS} />
              </select>
            </Field>
            <Field label="Sex, for the energy formula">
              <select className={selectClass} value={p.sex} onChange={(e) => store.updateProfile({ sex: e.target.value as Sex })}>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
                <option value="prefer-not-to-say">Prefer not to say</option>
              </select>
            </Field>
            <Field label="Region, for prices and local food">
              <select
                className={selectClass}
                value={p.region}
                onChange={(e) => store.updateProfile({ region: e.target.value as Profile['region'] })}
              >
                {REGIONS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Group>

        <Group title="Food">
          <Field label="What you eat">
            <select className={selectClass} value={diet.dietType} onChange={(e) => store.updateDiet({ dietType: e.target.value as DietType })}>
              <Options labels={DIET_LABELS} />
            </select>
          </Field>
          <Field label="Allergies" hint="Never served, and never offered as a swap.">
            <div className="flex flex-wrap gap-2">
              {ALLERGY_OPTIONS.map((option) => (
                <Chip
                  key={option.label}
                  selected={option.keys.every((key) => diet.allergies.includes(key))}
                  onClick={() => toggleAllergy(option.keys)}
                >
                  {option.label}
                </Chip>
              ))}
            </div>
          </Field>
          <Field label="Foods you do not like" hint="Tap to leave them out.">
            <div className="flex flex-wrap gap-2">
              {dislikes.map((food) => (
                <Chip key={food.key} selected={diet.dislikes.includes(food.key)} onClick={() => toggleDislike(food.key)}>
                  {food.name}
                </Chip>
              ))}
            </div>
          </Field>
        </Group>

        <Group title="Prices near you" hint="Leave blank to use the average for your region, shown in grey.">
          <details>
            <summary className="focus-ring flex min-h-11 cursor-pointer items-center text-[0.8125rem] font-semibold text-accent">
              Set prices for this week&rsquo;s {priced.length} foods
            </summary>
            <div className="divide-y divide-line">
              {priced.map((food) => (
                <PriceRow
                  key={food.key}
                  store={store}
                  food={food}
                  average={Math.round(food.price.typicalPrice * regionMultiplier(p.region))}
                />
              ))}
            </div>
          </details>
        </Group>

        <Group title="Daily routine" hint="Meal times are worked out from when you wake and sleep.">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {(
              [
                ['Wake up', 'wakeMinute'],
                ['Sleep', 'sleepMinute'],
                ['Exercise at', 'exerciseMinute'],
              ] as const
            ).map(([label, field]) => (
              <Field key={field} label={label}>
                <input
                  type="time"
                  className={`${inputClass} nums`}
                  value={formatMinute24(p.schedule[field])}
                  onChange={(e) => setTime(field, e.target.value)}
                />
              </Field>
            ))}
            <Field label="Minutes a day">
              <input
                className={`${inputClass} nums`}
                inputMode="numeric"
                value={exercise}
                onChange={(e) => setExercise(sanitizeNumericText(e.target.value))}
                onBlur={commitExercise}
              />
            </Field>
          </div>
          <Field label="Exercise level">
            <select
              className={selectClass}
              value={p.fitnessLevel}
              onChange={(e) => store.updateProfile({ fitnessLevel: e.target.value as FitnessLevel })}
            >
              <Options labels={LEVEL_LABELS} />
            </select>
          </Field>
        </Group>

        <Group title="Health" hint="Changes the wording and warnings we show. It does not change your meals.">
          <div className="flex flex-wrap gap-2">
            {(Object.keys(CONDITION_LABELS) as DeclaredCondition[])
              .filter((c) => c !== 'none')
              .map((condition) => (
                <Chip
                  key={condition}
                  tone="calm"
                  selected={health.declaredConditions.includes(condition)}
                  onClick={() => toggleCondition(condition)}
                >
                  {CONDITION_LABELS[condition]}
                </Chip>
              ))}
          </div>
        </Group>

        <Group title="Appearance">
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'light', label: 'Light', Icon: Sun },
                { id: 'dark', label: 'Dark', Icon: Moon },
                { id: 'system', label: 'System', Icon: Monitor },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={settings.theme === id}
                onClick={() => store.updateSettings({ theme: id })}
                className={`press focus-ring flex min-h-12 items-center justify-center gap-2 rounded-md border text-[0.8125rem] font-semibold ${
                  settings.theme === id ? 'border-accent bg-accent-soft text-accent' : 'border-line-strong bg-surface text-ink-2'
                }`}
              >
                <Icon size={16} aria-hidden />
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.liquidGlass}
            onClick={() => store.updateSettings({ liquidGlass: !settings.liquidGlass })}
            className="focus-ring flex min-h-11 w-full items-center gap-3 rounded-md text-left"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-ink">Liquid Glass</span>
              <span className="block text-xs text-ink-3">Translucent cards with a soft blur.</span>
            </span>
            <span
              aria-hidden
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${settings.liquidGlass ? 'bg-accent' : 'bg-field-border'}`}
            >
              <span
                className={`absolute left-0 top-0.5 size-5 rounded-full bg-white transition-transform ${settings.liquidGlass ? 'translate-x-[1.375rem]' : 'translate-x-0.5'}`}
              />
            </span>
          </button>
        </Group>

        <div className="flex justify-center pt-2">
          <Button variant="ghost" onClick={() => setResetting(true)} className="!text-alert">
            Clear all my data
          </Button>
        </div>
      </div>

      <Sheet
        open={resetting}
        title="Clear all your data?"
        description="This removes your profile and every plan saved on this device. It cannot be undone."
        onClose={() => setResetting(false)}
      >
        <div className="grid gap-2">
          <Button variant="danger" onClick={() => store.reset()}>
            Clear everything
          </Button>
          <Button variant="secondary" onClick={() => setResetting(false)}>
            Keep my data
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

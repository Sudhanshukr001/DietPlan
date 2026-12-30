'use client';

/**
 * Onboarding. Four short screens, no account, no email.
 *
 * Everything collected here is either needed for a safe estimate (age, height,
 * weight, activity) or optional personalisation. The declared-condition step is
 * explicitly framed as "changes the wording, not your plan" so it does not read
 * as a medical intake form.
 */

import { useState, type ReactNode } from 'react';
import { ALLERGY_OPTIONS, DIET_DESCRIPTIONS, DIET_LABELS, dislikeOptions } from '@/lib/domain/diet';
import { CONDITION_LABELS, DISCLAIMER_FULL, SAFETY_VERSION } from '@/lib/domain/safety';
import { REGIONS } from '@/lib/domain/seasonal';
import { ACTIVITY_LABELS, GOAL_DESCRIPTIONS, GOAL_LABELS } from '@/lib/domain/nutrition';
import { LEVEL_DESCRIPTIONS, LEVEL_LABELS } from '@/lib/domain/fitness';
import { defaultDiet, defaultHealth, defaultProfile, defaultSettings } from '@/lib/domain/defaults';
import { previewDay } from '@/lib/domain/preview';
import { BUDGET_TIERS } from '@/lib/domain/budget';
import { contextAt } from '@/lib/app/store';
import { deriveSchedule } from '@/lib/domain/schedule';
import { parseMinute24 } from '@/lib/domain/time';
import {
  AGE_MAX,
  AGE_MIN,
  BUDGET_MAX,
  BUDGET_MIN,
  WEIGHT_KG_MAX,
  WEIGHT_KG_MIN,
  checkAge,
  checkBudget,
  checkHeight,
  checkWeight,
  clampNumber,
  normaliseNumericText,
  parseNumericText,
  cmToFeetInches,
  toHeightCm,
  sanitizeNumericText,
} from '@/lib/domain/units';
import type {
  ActivityLevel,
  DeclaredCondition,
  DietPreference,
  DietType,
  FitnessGoal,
  FitnessLevel,
  FoodKey,
  HealthPreference,
  Profile,
  Sex,
  UserSettings,
} from '@/lib/domain/types/index';
import { ArrowLeft, ArrowRight, Check, Lock, Sparkles, WifiOff } from 'lucide-react';
import { Button, Card, Chip, Choice, Field, inputClass, selectClass } from './ui';
import { BrandMark } from './brand';

interface Draft {
  name: string;
  /**
   * Numeric fields are held as text, not numbers. `Number(e.target.value)` turns
   * a cleared field into 0 and writes it back, so the user can never leave it
   * empty and a typo becomes a silent valid-looking value. Text is parsed once,
   * at validation and at submit, where a failure can actually be reported.
   */
  age: string;
  sex: Sex;
  heightCm: string;
  feet: string;
  inches: string;
  heightUnit: 'cm' | 'ft';
  weightKg: string;
  region: Profile['region'];
  city: string;
  activityLevel: ActivityLevel;
  goal: FitnessGoal;
  fitnessLevel: FitnessLevel;
  dietType: DietType;
  allergies: FoodKey[];
  dislikes: FoodKey[];
  conditions: DeclaredCondition[];
  dailyBudget: string;
  wake: string;
  sleep: string;
  exerciseMinute: string;
  exerciseMinutes: string;
  hasGymAccess: boolean;
}

function initialDraft(): Draft {
  const base = defaultProfile();
  return {
    name: '',
    // Blank on purpose. Pre-filled numbers let someone tap through and get a plan
    // for a body that is not theirs.
    age: '',
    sex: base.sex,
    heightCm: '',
    feet: '',
    inches: '',
    heightUnit: 'cm',
    weightKg: '',
    region: base.region,
    city: '',
    activityLevel: base.activityLevel,
    goal: base.goal,
    fitnessLevel: base.fitnessLevel,
    dietType: 'vegetarian',
    allergies: [],
    dislikes: [],
    conditions: [],
    dailyBudget: '150',
    wake: '07:00',
    sleep: '23:00',
    exerciseMinute: '18:00',
    exerciseMinutes: '30',
    hasGymAccess: false,
  };
}

const STEPS = ['About you', 'Food and money', 'Your routine', 'Anything we should know'] as const;

const STEP_SUBTITLE: readonly string[] = [
  'Just enough for a safe estimate. You can change any of it later.',
  'We plan with what you actually eat and what you actually pay.',
  'Times, movement and what you are working towards.',
  'Optional. It changes the wording we use, not your plan.',
];

export interface OnboardingResult {
  readonly profile: Profile;
  readonly diet: DietPreference;
  readonly health: HealthPreference;
  readonly settings: UserSettings;
}

export function Onboarding({
  onDone,
}: {
  readonly onDone: (result: OnboardingResult) => void;
}): ReactNode {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(initialDraft);
  // Errors wait until someone tries to move on; an empty form is not a mistake yet.
  const [tried, setTried] = useState(false);
  const [now] = useState(() => new Date());

  const set = <K extends keyof Draft>(key: K, value: Draft[K]): void => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const toggleAllergy = (keys: readonly FoodKey[]): void => {
    setDraft((prev) => {
      const has = keys.every((k) => prev.allergies.includes(k));
      const next = has
        ? prev.allergies.filter((k) => !keys.includes(k))
        : [...prev.allergies, ...keys];
      return { ...prev, allergies: [...new Set(next)] };
    });
  };

  const toggleCondition = (condition: DeclaredCondition): void => {
    setDraft((prev) => ({
      ...prev,
      conditions: prev.conditions.includes(condition)
        ? prev.conditions.filter((c) => c !== condition)
        : [...prev.conditions, condition],
    }));
  };

  const age = parseNumericText(draft.age);
  const heightCm =
    draft.heightUnit === 'cm'
      ? parseNumericText(draft.heightCm)
      : toHeightCm({
          unit: 'imperial',
          feet: parseNumericText(draft.feet) ?? 0,
          inches: parseNumericText(draft.inches) ?? 0,
        });
  const weightKg = parseNumericText(draft.weightKg, 1);
  const dailyBudget = parseNumericText(draft.dailyBudget);
  const exerciseMinutes = parseNumericText(draft.exerciseMinutes);

  // One set of bounds, shared with the migration clamp and the You tab, so a
  // value accepted here can never be rewritten somewhere else later.
  const ageCheck = checkAge(age);
  const heightCheck = checkHeight(heightCm);
  const weightCheck = checkWeight(weightKg);
  const budgetCheck = checkBudget(dailyBudget);
  const vitalsOk = ageCheck.ok && heightCheck.ok && weightCheck.ok;
  const budgetProblem = budgetCheck.ok ? '' : budgetCheck.message;
  const valid = vitalsOk && budgetProblem === '';
  const stepOk = step === 0 ? vitalsOk : step === 1 ? budgetCheck.ok : true;

  const buildResult = (): OnboardingResult => {
    const base = defaultProfile();
    const dietBase = defaultDiet();
    const healthBase = defaultHealth();
    const settingsBase = defaultSettings();
    const wake = parseMinute24(draft.wake) ?? base.schedule.wakeMinute;
    const sleep = parseMinute24(draft.sleep) ?? base.schedule.sleepMinute;
    const exercise = parseMinute24(draft.exerciseMinute) ?? base.schedule.exerciseMinute;
    return {
      profile: {
        ...base,
        name: draft.name.trim(),
        age: Math.round(age ?? base.age),
        sex: draft.sex,
        heightCm: Math.round(heightCm ?? base.heightCm),
        weightKg: Math.round((weightKg ?? base.weightKg) * 10) / 10,
        region: draft.region,
        city: draft.city.trim(),
        activityLevel: draft.activityLevel,
        goal: draft.goal,
        fitnessLevel: draft.fitnessLevel,
        exerciseMinutesPerDay: clampNumber(
          exerciseMinutes ?? base.exerciseMinutesPerDay,
          0,
          180,
        ),
        hasGymAccess: draft.hasGymAccess,
        // Meal times are derived from the wake/sleep the user just typed — not
        // left at the 8:30/13:30/20:00 defaults.
        schedule: deriveSchedule({
          wakeMinute: wake,
          sleepMinute: sleep,
          exerciseMinute: exercise,
          chronotype: base.schedule.chronotype,
          workPattern: base.schedule.workPattern,
          goal: draft.goal,
        }),
        acceptedSafetyVersion: SAFETY_VERSION,
        onboardingComplete: true,
      },
      diet: { ...dietBase, dietType: draft.dietType, allergies: [...new Set(draft.allergies)], dislikes: draft.dislikes },
      health: { ...healthBase, declaredConditions: draft.conditions.length > 0 ? draft.conditions : ['none'] },
      settings: {
        ...settingsBase,
        dailyBudget: clampNumber(dailyBudget ?? settingsBase.dailyBudget, BUDGET_MIN, BUDGET_MAX),
      },
    };
  };

  // The real engine on the answers so far, so "is this enough money?" is answered
  // for this person before they commit to it.
  const preview = step === 1 && valid ? previewDay(buildResult(), contextAt(now)) : null;

  const next = (): void => {
    if (!stepOk) {
      setTried(true);
      return;
    }
    setTried(false);
    setStep(step + 1);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  return (
    <div className="mx-auto w-full max-w-xl px-4 pb-[calc(10rem+env(safe-area-inset-bottom,0px))] pt-[max(1.5rem,env(safe-area-inset-top,0px))]">
      <header className="mb-5">
        <div className="flex items-center gap-2.5">
          <BrandMark size={30} />
          <p className="text-sm font-semibold tracking-tight text-ink">Aaj Ka Khana</p>
          <span className="ml-auto nums rounded-full bg-surface-2 px-2.5 py-1 text-[0.6875rem] font-semibold text-ink-2">
            Step {step + 1} of {STEPS.length}
          </span>
        </div>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-balance text-ink">{STEPS[step]}</h1>
        <p className="mt-1 text-sm leading-relaxed text-ink-2">{STEP_SUBTITLE[step]}</p>
        <ol className="mt-4 flex gap-1.5" aria-label="Progress">
          {STEPS.map((label, index) => (
            <li
              key={label}
              className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3"
              aria-current={index === step ? 'step' : undefined}
            >
              <span className={`block h-full rounded-full ${index <= step ? 'w-full bg-accent' : 'w-0'}`} />
            </li>
          ))}
        </ol>
      </header>

      <div className="stack-8">
        {step === 0 ? (
          <Card className="stack-8">
            <Field label="What should we call you?" hint="A name or a nickname. Nothing else is stored.">
              <input
                className={inputClass}
                value={draft.name}
                onChange={(e) => set('name', e.target.value)}
                placeholder="Optional"
                autoComplete="given-name"
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Age (years)" error={tried ? ageCheck.message : ''} control>
                <input
                  className={inputClass}
                  type="number"
                  inputMode="numeric"
                  min={AGE_MIN}
                  max={AGE_MAX}
                  value={draft.age}
                  onChange={(e) => set('age', sanitizeNumericText(e.target.value))}
                  onBlur={(e) => set('age', normaliseNumericText(e.target.value))}
                />
              </Field>
              <Field label="Sex, for energy needs">
                <select
                  className={selectClass}
                  value={draft.sex}
                  onChange={(e) => set('sex', e.target.value as Sex)}
                >
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="other">Other</option>
                  <option value="prefer-not-to-say">Prefer not to say</option>
                </select>
              </Field>
              <div>
                <Field label={draft.heightUnit === 'cm' ? 'Height (cm)' : 'Height (ft, in)'} error={tried ? heightCheck.message : ''} control={draft.heightUnit === 'cm'}>
                  {draft.heightUnit === 'cm' ? (
                    <input
                      className={inputClass}
                      inputMode="numeric"
                      value={draft.heightCm}
                      onChange={(e) => set('heightCm', sanitizeNumericText(e.target.value))}
                    />
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        className={inputClass}
                        inputMode="numeric"
                        aria-label="Feet"
                        value={draft.feet}
                        onChange={(e) => set('feet', sanitizeNumericText(e.target.value))}
                      />
                      <input
                        className={inputClass}
                        inputMode="numeric"
                        aria-label="Inches"
                        value={draft.inches}
                        onChange={(e) => set('inches', sanitizeNumericText(e.target.value))}
                      />
                    </div>
                  )}
                </Field>
                <button
                  type="button"
                  className="focus-ring mt-1 min-h-9 rounded-md text-xs font-semibold text-accent"
                  onClick={() =>
                    setDraft((prev) => {
                      if (prev.heightUnit === 'ft') {
                        return { ...prev, heightUnit: 'cm', heightCm: heightCm === null ? '' : String(heightCm) };
                      }
                      const parts = heightCm === null ? null : cmToFeetInches(heightCm);
                      return {
                        ...prev,
                        heightUnit: 'ft',
                        feet: parts ? String(parts.feet) : '',
                        inches: parts ? String(parts.inches) : '',
                      };
                    })
                  }
                >
                  {draft.heightUnit === 'cm' ? 'Use feet and inches' : 'Use centimetres'}
                </button>
              </div>
              <Field label="Weight (kg)" error={tried ? weightCheck.message : ''} control>
                <input
                  className={inputClass}
                  type="number"
                  inputMode="decimal"
                  min={WEIGHT_KG_MIN}
                  max={WEIGHT_KG_MAX}
                  step={0.5}
                  value={draft.weightKg}
                  onChange={(e) => set('weightKg', sanitizeNumericText(e.target.value, 1))}
                  onBlur={(e) => set('weightKg', normaliseNumericText(e.target.value, 1))}
                />
              </Field>
            </div>
            <Field label="How active is a normal day for you?">
              <select
                className={selectClass}
                value={draft.activityLevel}
                onChange={(e) => set('activityLevel', e.target.value as ActivityLevel)}
              >
                {(Object.keys(ACTIVITY_LABELS) as ActivityLevel[]).map((level) => (
                  <option key={level} value={level}>
                    {ACTIVITY_LABELS[level]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Where do you live?" hint="So the food and prices match your local market.">
              <select
                className={selectClass}
                value={draft.region}
                onChange={(e) => set('region', e.target.value as Profile['region'])}
              >
                {REGIONS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
          </Card>
        ) : null}

        {step === 1 ? (
          <Card className="stack-8">
            <Field label="What do you eat?">
              <div className="grid gap-2">
                {(Object.keys(DIET_LABELS) as DietType[]).map((type) => (
                  <Choice
                    key={type}
                    title={DIET_LABELS[type]}
                    description={DIET_DESCRIPTIONS[type]}
                    selected={draft.dietType === type}
                    onClick={() => set('dietType', type)}
                  />
                ))}
              </div>
            </Field>

            <Field label="Allergies or things you must avoid" hint="Tap everything that applies. These are never substituted.">
              <div className="flex flex-wrap gap-2">
                {ALLERGY_OPTIONS.map((option) => (
                  <Chip
                    key={option.label}
                    selected={option.keys.every((k) => draft.allergies.includes(k))}
                    onClick={() => toggleAllergy(option.keys)}
                  >
                    {option.label}
                  </Chip>
                ))}
              </div>
            </Field>

            <details>
              <summary className="focus-ring flex min-h-11 cursor-pointer items-center text-[0.8125rem] font-semibold text-accent">
                Foods you do not like{draft.dislikes.length > 0 ? ` (${draft.dislikes.length} left out)` : ''}
              </summary>
              <div className="mt-2 flex flex-wrap gap-2">
                {dislikeOptions(draft.dietType).map((food) => (
                  <Chip
                    key={food.key}
                    selected={draft.dislikes.includes(food.key)}
                    onClick={() =>
                      set(
                        'dislikes',
                        draft.dislikes.includes(food.key)
                          ? draft.dislikes.filter((k) => k !== food.key)
                          : [...draft.dislikes, food.key],
                      )
                    }
                  >
                    {food.name}
                  </Chip>
                ))}
              </div>
            </details>

            <Field
              label="What is your food budget for a day?"
              hint="Roughly, for everything you eat."
              error={budgetProblem}
              control
            >
              <div className="relative">
                <span className="nums pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-ink-3">
                  &#8377;
                </span>
                <input
                  className={`${inputClass} nums pl-8`}
                  type="number"
                  inputMode="numeric"
                  min={BUDGET_MIN}
                  max={BUDGET_MAX}
                  step={10}
                  value={draft.dailyBudget}
                  onChange={(e) => set('dailyBudget', sanitizeNumericText(e.target.value))}
                  onBlur={(e) => set('dailyBudget', normaliseNumericText(e.target.value))}
                />
              </div>
            </Field>
            <div className="!mt-3 flex flex-wrap gap-2">
              {BUDGET_TIERS.map((tier) => (
                <Chip
                  key={tier.value}
                  selected={dailyBudget === tier.value}
                  onClick={() => set('dailyBudget', String(tier.value))}
                >
                  {tier.label}
                </Chip>
              ))}
            </div>
            {preview ? (
              <div className="!mt-4 rounded-md bg-accent-soft p-4" aria-live="polite">
                <p className="text-sm font-semibold text-ink">
                  {preview.plan.nutrition.suggestedBudget !== null
                    ? `₹${dailyBudget} is tight for you. Around ₹${preview.plan.nutrition.suggestedBudget} would cover what you need.`
                    : preview.plan.withinBudget
                      ? `₹${dailyBudget} is enough. A day like this comes to about ₹${Math.round(preview.plan.totalCost.value)}.`
                      : `Even a small day comes to about ₹${Math.round(preview.plan.totalCost.value)}.`}
                </p>
                <ul className="mt-2 grid gap-1 text-[0.8125rem] leading-relaxed text-ink-2">
                  {preview.plan.meals.map((meal) => (
                    <li key={meal.id}>{meal.subtitle}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>
        ) : null}

        {step === 2 ? (
          <Card className="stack-8">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Field label="Wake up">
                <input
                  className={inputClass}
                  type="time"
                  value={draft.wake}
                  onChange={(e) => set('wake', e.target.value)}
                />
              </Field>
              <Field label="Sleep">
                <input
                  className={inputClass}
                  type="time"
                  value={draft.sleep}
                  onChange={(e) => set('sleep', e.target.value)}
                />
              </Field>
              <Field label="Exercise time">
                <input
                  className={inputClass}
                  type="time"
                  value={draft.exerciseMinute}
                  onChange={(e) => set('exerciseMinute', e.target.value)}
                />
              </Field>
            </div>
            <Field label="How long do you exercise for?" hint="Minutes in a day. This sets your workout and your water target.">
              <input
                className={`${inputClass} nums`}
                type="number"
                inputMode="numeric"
                min={0}
                max={180}
                value={draft.exerciseMinutes}
                onChange={(e) => set('exerciseMinutes', sanitizeNumericText(e.target.value))}
                onBlur={(e) => set('exerciseMinutes', normaliseNumericText(e.target.value))}
              />
            </Field>
            <Field label="What are you working towards?" hint="Pick one. You can change it any time.">
              <div className="grid gap-2">
                {(Object.keys(GOAL_LABELS) as FitnessGoal[]).map((goal) => (
                  <Choice
                    key={goal}
                    title={GOAL_LABELS[goal]}
                    description={GOAL_DESCRIPTIONS[goal]}
                    selected={draft.goal === goal}
                    onClick={() => set('goal', goal)}
                  />
                ))}
              </div>
            </Field>
            <Field label="How much exercise are you used to?" hint="We start here and adjust, never surprise you.">
              <div className="grid gap-2">
                {(Object.keys(LEVEL_LABELS) as FitnessLevel[]).map((level) => (
                  <Choice
                    key={level}
                    title={LEVEL_LABELS[level]}
                    description={LEVEL_DESCRIPTIONS[level]}
                    selected={draft.fitnessLevel === level}
                    onClick={() => set('fitnessLevel', level)}
                  />
                ))}
              </div>
            </Field>
            <label className="press focus-within:ring-accent flex cursor-pointer items-start gap-3 rounded-md border border-line bg-surface p-3.5 hover:border-line-strong hover:bg-surface-2">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]"
                checked={draft.hasGymAccess}
                onChange={(e) => set('hasGymAccess', e.target.checked)}
              />
              <span className="text-sm font-medium text-ink">
                I have access to a gym
                <span className="mt-0.5 block text-xs font-normal leading-relaxed text-ink-3">
                  Everything works at home with no equipment too. This only adds a few extra options.
                </span>
              </span>
            </label>
          </Card>
        ) : null}

        {step === 3 ? (
          <Card className="stack-8">
            <p className="text-sm leading-relaxed text-ink-2">
              We are a food planner, not a doctor. If any of these apply, we point you to a professional instead of
              guessing.
            </p>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(CONDITION_LABELS) as DeclaredCondition[]).filter((c) => c !== 'none').map((condition) => (
                <Chip
                  key={condition}
                  tone="calm"
                  selected={draft.conditions.includes(condition)}
                  onClick={() => toggleCondition(condition)}
                >
                  {CONDITION_LABELS[condition]}
                </Chip>
              ))}
            </div>
            <ul className="grid gap-2 rounded-md border border-line bg-surface-2/60 p-4">
              {[
                { icon: <Lock size={14} />, text: 'No account, no email, no password' },
                { icon: <WifiOff size={14} />, text: 'Works with no internet connection' },
                { icon: <Check size={14} />, text: 'Everything stays on this device' },
              ].map((item) => (
                <li key={item.text} className="flex items-center gap-2.5 text-xs text-ink-2">
                  <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                    {item.icon}
                  </span>
                  {item.text}
                </li>
              ))}
            </ul>
            <p className="text-xs leading-relaxed text-ink-3">{DISCLAIMER_FULL}</p>
          </Card>
        ) : null}
      </div>

      <footer className="glass fixed inset-x-0 bottom-0 z-20 mx-auto grid w-full max-w-xl grid-cols-[auto_minmax(0,1fr)] items-center gap-3 border-t border-line px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.18)]">
        {tried && !stepOk ? (
          <p role="alert" className="col-span-2 text-xs font-medium leading-relaxed text-alert">
            Please fill in the marked fields first.
          </p>
        ) : null}
        {step > 0 ? (
          <Button variant="secondary" size="lg" onClick={() => setStep(step - 1)} aria-label="Go back a step">
            <ArrowLeft size={17} aria-hidden />
            Back
          </Button>
        ) : null}
        {step < STEPS.length - 1 ? (
          <Button size="lg" onClick={next} fullWidth={step === 0} className={step === 0 ? 'col-span-2' : ''}>
            Continue
            <ArrowRight size={17} aria-hidden />
          </Button>
        ) : (
          <Button size="lg" onClick={() => onDone(buildResult())} disabled={!valid} fullWidth>
            <Sparkles size={17} aria-hidden />
            {valid ? 'Show me my day' : 'Check your details'}
          </Button>
        )}
      </footer>
    </div>
  );
}

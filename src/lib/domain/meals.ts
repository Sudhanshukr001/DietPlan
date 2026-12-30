/**
 * Meal plan engine.
 *
 * Assembles a day of meals from: profile (age, size, goal, activity), diet rules,
 * budget, season, region, schedule and pantry. Everything is deterministic —
 * `buildMealPlan(profile, day, ctx)` returns the same plan every time, which is
 * what lets a DaySnapshot be stored once and replayed months later.
 *
 * Design stance: the engine proposes *concrete everyday Indian food*, never
 * branded products, supplements, or imported ingredients. When it cannot fit
 * something in budget it degrades the portion or swaps within the same food
 * group rather than dropping a meal.
 */

import type {
  AvailabilityMap,
  CalendarDay,
  DailyFocus,
  DailyFocusItem,
  DayPreference,
  DietPreference,
  Estimate,
  Food,
  FoodFocusReason,
  FoodKey,
  FoodSwap,
  Meal,
  MealAlternative,
  MealHistoryEntry,
  MealIngredient,
  MealSlot,
  MinuteOfDay,
  NutritionTotals,
  Profile,
  SeasonId,
} from './types/index';
import { FOODS, getFood, nutritionForGrams, sumNutrition } from './data/foods';
import { costOfPortion, totalCost, cheapestAllowed, EXPENSIVE_EXCLUSIONS } from './budget';
import { dietFilter, isAllowed, type DietFilter } from './diet';
import { isInSeason, rankSubstitutes, regionMultiplier, regionProfile, seasonSafetyNote } from './seasonal';
import { proteinDensity } from './nutrition';
import { clampMinute } from './time';
import { foodSafetyTopicsFor } from './safety';
import { MEAL_WINDOW_MINUTES } from './mealWindows';
import { fitPortions, portionLimit, snapToLimit, type FitItem } from './portionFit';
import { dishTitle, portionLabel } from './dishes';
import {
  daysApart,
  eggServingsFor,
  foodSignal,
  jitter,
  meatChoiceFor,
  meatServingsFor,
  PRODUCE_ROTATION_RULES,
  repetitionPenalty,
  shiftDay,
  weeklyQuota,
} from './rotation';

export interface MealPlanInput {
  readonly profile: Profile;
  readonly diet: DietPreference;
  readonly date: CalendarDay;
  readonly season: SeasonId;
  readonly pantry: readonly FoodKey[];
  readonly dailyBudget: number;
  readonly priceOverrides: Readonly<Partial<Record<FoodKey, number>>>;
  /**
   * Personal energy and protein targets from `dailyTargets()`. These DO reach the
   * portions — they are the difference between a plan that adapts to a 45 kg
   * sedentary person and one that hands everyone the same grams.
   */
  readonly targets: { readonly calories: number; readonly protein: number; readonly fiber?: number };
  readonly isRestDay: boolean;
  /** Recent days the user actually ate, used for the anti-repetition penalty. */
  readonly history?: readonly MealHistoryEntry[];
  /** Per-food user signals from "Available near me". */
  readonly availability?: AvailabilityMap;
  /** Today's explicit user overrides (pin, exclude, lock). */
  readonly dayPreference?: DayPreference;
}

export interface NutritionStatus {
  readonly targetCalories: number;
  readonly actualCalories: number;
  readonly calorieRatio: number;
  readonly targetProtein: number;
  readonly actualProtein: number;
  readonly proteinRatio: number;
  readonly fiberGrams: number;
  readonly targetFiber: number;
  /** Short, honest, non-clinical notes. Empty when the day is well balanced. */
  readonly notes: readonly string[];
  /**
   * Daily budget at which this person's targets fit, when today's budget is what
   * holds the plan back. Null when money is not the limit.
   */
  readonly suggestedBudget: number | null;
}

export interface MealPlan {
  readonly date: CalendarDay;
  readonly meals: readonly Meal[];
  readonly totalNutrition: NutritionTotals;
  readonly totalCost: Estimate<number>;
  readonly withinBudget: boolean;
  readonly varietyCount: number;
  readonly advisoryNotes: readonly string[];
  readonly profileHash: string;
  readonly distinctFoodCount: number;
  /** The vegetable and fruit to buy today, with the reasoning shown to the user. */
  readonly focus: DailyFocus;
  readonly nutrition: NutritionStatus;
  /** Multiplier applied to reach the user's calorie target. Surfaced for tests. */
  readonly energyScale: number;
}

// ---------------------------------------------------------------------------
// Portion scaling
// ---------------------------------------------------------------------------

/**
 * A single scalar that bends every portion in the day. Derived from how far the
 * calorie target is from the baseline plan, clamped so it never produces
 * absurd quantities.
 */
export function portionScale(input: {
  readonly targetCalories: number;
  readonly baseCalories: number;
  readonly weightKg: number;
}): number {
  if (input.baseCalories <= 0) return 1;
  const ratio = input.targetCalories / input.baseCalories;
  // ±18% is the honest range for food-based adjustment without medical guidance.
  const clamped = Math.max(0.82, Math.min(1.18, ratio));
  // Very light or very heavy users get a small extra adjustment.
  const weightAdjust = input.weightKg < 45 ? -0.04 : input.weightKg > 95 ? 0.04 : 0;
  return Math.round((clamped + weightAdjust) * 100) / 100;
}

/**
 * How much to multiply every default portion by to land on the user's energy
 * target.
 *
 * Wider band than `portionScale` because this is a *day-level* correction: a
 * 90 kg active man and a 45 kg sedentary woman have a legitimate ~1.8x gap in
 * energy needs, and pretending otherwise is the bug this replaces.
 */
export function energyScale(targetCalories: number, baseCalories: number): number {
  if (baseCalories <= 0) return 1;
  const ratio = targetCalories / baseCalories;
  return Math.round(Math.max(0.7, Math.min(1.5, ratio)) * 100) / 100;
}

const NEUTRAL_ENERGY_MIN = 0.5;
const NEUTRAL_ENERGY_MAX = 2.4;

// ---------------------------------------------------------------------------
// Ingredient construction
// ---------------------------------------------------------------------------

interface IngredientSpec {
  readonly key: FoodKey;
  /** Neutral serving. The fitting stage turns it into this person's portion. */
  readonly grams: number;
  /** A garnish: eaten with the meal but not what the meal is. */
  readonly optional?: boolean;
  /** The plan still works without it, so it goes first when money or energy is tight. */
  readonly droppable?: boolean;
  readonly prepNote?: string;
}

/** A meal whose foods are chosen but whose portions are not settled yet. */
interface MealDraft {
  readonly slot: MealSlot;
  readonly title: string;
  readonly specs: readonly IngredientSpec[];
  /** Built from what is really on the plate, so a dropped food leaves no stray step. */
  readonly prepSteps: (has: (key: FoodKey) => boolean) => readonly string[];
  readonly prepMinutes: number;
  readonly hydrationMl: number;
  readonly tags: readonly string[];
  readonly startMinute: MinuteOfDay;
  readonly windowMinutes?: number;
}

/** Grams of atta in one gram of cooked roti. */
export const ATTA_PER_ROTI_GRAM = 0.85;

/** The user's own price for a food. Rotis follow whatever they pay for atta. */
export function priceOverride(
  key: FoodKey,
  overrides: Readonly<Partial<Record<FoodKey, number>>>,
): number | undefined {
  const own = overrides[key];
  if (own !== undefined) return own;
  const atta = overrides.atta;
  if (key !== 'roti' || atta === undefined) return undefined;
  const roti = getFood('roti');
  return roti ? (atta * ATTA_PER_ROTI_GRAM * roti.price.unitGrams) / 1000 : undefined;
}

function costFor(ctx: Ctx, key: FoodKey, grams: number): Estimate<number> {
  const override = priceOverride(key, ctx.overrides);
  return costOfPortion(key, grams, {
    multiplier: ctx.multiplier,
    ...(override !== undefined ? { override } : {}),
  });
}

function buildIngredient(ctx: Ctx, spec: IngredientSpec): MealIngredient | null {
  const food = getFood(spec.key);
  if (!food) return null;
  return {
    foodKey: spec.key,
    name: food.name,
    emoji: food.emoji,
    portion: {
      grams: spec.grams,
      gramsLow: Math.max(5, Math.round(spec.grams * 0.85)),
      gramsHigh: Math.round(spec.grams * 1.15),
      label: portionLabel(food, spec.grams),
      unit: food.defaultPortion.unit,
    },
    nutrition: nutritionForGrams(spec.key, spec.grams),
    cost: costFor(ctx, spec.key, spec.grams),
    prepNote: spec.prepNote,
    optional: spec.optional ?? false,
    allergenNote: food.allergens.length > 0 ? `contains ${food.allergens.join(', ')}` : undefined,
  };
}

/** Drops anything the user cannot eat and merges a food listed twice. */
function legalSpecs(specs: readonly IngredientSpec[], filter: DietFilter): readonly IngredientSpec[] {
  const merged = new Map<FoodKey, IngredientSpec>();
  for (const spec of specs) {
    const food = getFood(spec.key);
    if (!food || !isAllowed(food, filter)) continue;
    const existing = merged.get(spec.key);
    merged.set(
      spec.key,
      existing
        ? {
            ...existing,
            grams: existing.grams + spec.grams,
            optional: (existing.optional ?? false) && (spec.optional ?? false),
            droppable: (existing.droppable ?? false) && (spec.droppable ?? false),
          }
        : spec,
    );
  }
  return [...merged.values()];
}

// ---------------------------------------------------------------------------
// Why-it-matters copy (mechanism, never a claim)
// ---------------------------------------------------------------------------

const WHY: Record<MealSlot, (highProtein: boolean) => string> = {
  breakfast: (hp) =>
    hp
      ? 'Protein at breakfast steadies your appetite for the rest of the morning, and the carbohydrate gives you energy to start.'
      : 'Carbohydrate and some fibre at breakfast give you steady energy through the morning. Fruit later in the morning adds what this meal is light on.',
  fruit: () =>
    'Fruit brings vitamin C, which helps your body absorb the iron in dal and leafy greens, plus fibre and water. One serving is plenty.',
  lunch: (hp) =>
    hp
      ? 'Dal or chana gives real protein and fibre, and it is among the cheapest ways to do that. Rice or roti supplies the carbohydrate, and vegetables add micronutrients most meals miss.'
      : 'Dal, rice or roti and a cooked vegetable make a complete, balanced and inexpensive meal.',
  snack: () =>
    'A small snack between meals keeps you from getting hungrier than is comfortable by dinner.',
  dinner: () =>
    'A lighter dinner than lunch suits most people, especially if you exercised earlier. Keep protein in it so you are not hungry before bed.',
};

function whyFor(slot: MealSlot, nutrition: NutritionTotals): string {
  const hp = proteinDensity(nutrition) >= 6;
  return WHY[slot](hp);
}

const PREP_SAFETY: Partial<Record<FoodKey, string>> = {
  egg: 'Boil until the white is fully set — about 8–10 minutes — or scramble it through.',
  chicken: 'Cook until there is no pink or translucent part left. Keep raw chicken separate.',
  fish: 'Cook through until it flakes easily and turns opaque.',
  curd: 'Add off the heat or serve separately so it stays sour and thick.',
  milk: 'Bring to a boil once if you are not sure it has been boiled.',
  potato: 'Boil or fry in a little oil. Do not eat it raw.',
  'mustard-oil': 'Measure a teaspoon or two rather than pouring free — a little is plenty.',
};

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

export function buildMealPlan(input: MealPlanInput): MealPlan {
  const base = dietFilter(input.diet);
  // "I don't have this today" is as binding as "never suggest this", for one day.
  const excluded = input.dayPreference?.excluded ?? [];
  const filter: DietFilter =
    excluded.length > 0 ? { ...base, neverAgain: new Set([...base.neverAgain, ...excluded]) } : base;

  // Rotation needs a memory. On a first day there is none, so the preceding few days
  // are planned and read back. Deterministic, so a rebuilt plan does not change.
  const history = input.history && input.history.length > 0 ? input.history : synthesizeHistory(input, filter);
  const contextual: MealPlanInput = { ...input, history };

  // Step 1: choose foods. Step 2: fit the portions to this person and this budget.
  let ctx = makeCtx(contextual, filter, 0);
  let drafts = draftDay(ctx);
  let fitted = fitDay(ctx, drafts, input.dailyBudget);

  // If portions alone cannot reach the protein target, try adding a real protein
  // source or two. A small handicap stops extra foods winning by a hair.
  if (fitted.protein < input.targets.protein * 0.95) {
    for (const level of [1, 2] as const) {
      const richer = makeCtx(contextual, filter, level);
      const richerDrafts = draftDay(richer);
      const candidate = fitDay(richer, richerDrafts, input.dailyBudget);
      if (candidate.score + 0.05 < fitted.score) {
        ctx = richer;
        drafts = richerDrafts;
        fitted = candidate;
      }
    }
  }

  const meals = separateWindows(
    sortBySlot(drafts.map((draft, i) => finishMeal(ctx, draft, fitted.specs[i] ?? []))),
  );
  return describeDay(ctx, meals, fitted, suggestBudget(ctx, drafts, fitted));
}

/** How many prior days to replay when there is no stored history yet. */
const HISTORY_BOOTSTRAP_DAYS = 5;

function synthesizeHistory(input: MealPlanInput, filter: DietFilter): readonly MealHistoryEntry[] {
  let accumulated: MealHistoryEntry[] = [];
  // Oldest first, so each day sees the ones before it.
  for (let back = HISTORY_BOOTSTRAP_DAYS; back >= 1; back -= 1) {
    const date = shiftDay(input.date, -back);
    // Which foods were eaten is all rotation reads, so portions are never fitted here.
    const drafts = draftDay(makeCtx({ ...input, date, history: accumulated }, filter, 0));
    const meals: Record<string, readonly FoodKey[]> = {};
    for (const draft of drafts) meals[`${date}:${draft.slot}`] = draft.specs.map((s) => s.key);
    accumulated = [{ date, meals }, ...accumulated];
  }
  return accumulated;
}

function makeCtx(input: MealPlanInput, filter: DietFilter, proteinTopUp: 0 | 1 | 2): Ctx {
  const perThousandKcal = input.dailyBudget / Math.max(0.8, input.targets.calories / 1000);
  return {
    input,
    filter,
    multiplier: regionMultiplier(input.profile.region),
    region: regionProfile(input.profile.region),
    overrides: input.priceOverrides,
    history: input.history ?? [],
    availability: input.availability ?? {},
    pantry: new Set(input.pantry),
    dayPreference: input.dayPreference,
    proteinTopUp,
    perThousandKcal,
    comfort: Math.max(0, Math.min(1, (perThousandKcal - 45) / 120)),
    usedToday: new Set(),
  };
}

/** Chooses every food in the day. Each meal sees what earlier ones already used. */
function draftDay(ctx: Ctx): readonly MealDraft[] {
  const drafts: MealDraft[] = [];
  for (const build of [buildBreakfast, buildFruit, buildLunch, buildSnack, buildDinner]) {
    const draft = build(ctx);
    const specs = legalSpecs(draft.specs, ctx.filter);
    drafts.push({ ...draft, specs });
    for (const spec of specs) {
      // Grains are the base of the plate, not a variety signal.
      if (spec.key !== 'rice' && spec.key !== 'roti') ctx.usedToday.add(spec.key);
    }
  }
  return drafts;
}

interface FittedDay {
  readonly specs: readonly (readonly IngredientSpec[])[];
  readonly calories: number;
  readonly protein: number;
  readonly cost: number;
  readonly score: number;
  readonly energyScale: number;
}

/**
 * How far a food's portion follows body size and appetite. Someone who needs twice
 * the energy eats about twice the rice, not twice the spinach.
 */
function flexOf(food: Food): { readonly follow: number; readonly hold: number } {
  switch (food.category) {
    case 'staple':
      return { follow: 1, hold: 0.06 };
    case 'vegetable':
      return food.key === 'onion' || food.key === 'tomato' ? { follow: 0, hold: 0.3 } : { follow: 0.4, hold: 0.25 };
    case 'fruit':
      return { follow: 0.4, hold: 0.2 };
    case 'fat':
      return { follow: 0.6, hold: 0.1 };
    default:
      return { follow: 0.8, hold: 0.05 };
  }
}

function fitDay(ctx: Ctx, drafts: readonly MealDraft[], budget: number): FittedDay {
  const { targets, profile } = ctx.input;
  const flat = drafts.flatMap((draft, meal) =>
    draft.specs.flatMap((spec) => {
      const food = getFood(spec.key);
      return food ? [{ meal, slot: draft.slot, spec, food }] : [];
    }),
  );
  const neutral = flat.reduce((sum, i) => sum + (i.food.nutrition.calories * i.spec.grams) / 100, 0);
  const scale = Math.max(
    NEUTRAL_ENERGY_MIN,
    Math.min(NEUTRAL_ENERGY_MAX, targets.calories / Math.max(1, neutral)),
  );

  const items: FitItem[] = flat.map(({ spec, slot, food }) => {
    const { follow, hold } = flexOf(food);
    const wanted = spec.grams * Math.pow(scale, follow) * (follow > 0 ? goalPortionFactor(profile.goal, slot) : 1);
    const [min, max, step] = portionLimit(food);
    const n = food.nutrition;
    return {
      natural: snapToLimit(food, wanted),
      min,
      max,
      step,
      droppable: spec.droppable ?? false,
      hold,
      kcalPerGram: n.calories / 100,
      proteinPerGram: n.protein / 100,
      fatPerGram: n.fat / 100,
      fiberPerGram: n.fiber / 100,
      // Priced over 10 kg so rounding to paise does not distort a per-gram rate.
      costPerGram: costFor(ctx, food.key, 10_000).value / 10_000,
    };
  });

  const { grams, score } = fitPortions(items, {
    calories: targets.calories,
    protein: targets.protein,
    fiber: targets.fiber ?? 25,
    budget,
  });

  const specs: IngredientSpec[][] = drafts.map(() => []);
  let calories = 0;
  let protein = 0;
  let cost = 0;
  flat.forEach(({ meal, spec }, i) => {
    const g = grams[i] ?? 0;
    const item = items[i];
    if (g <= 0 || !item) return;
    specs[meal]?.push({ ...spec, grams: g });
    calories += g * item.kcalPerGram;
    protein += g * item.proteinPerGram;
    cost += g * item.costPerGram;
  });
  return { specs, calories, protein, cost, score, energyScale: Math.round(scale * 100) / 100 };
}

/**
 * The budget at which these targets do fit, when money is what holds the plan back.
 * Found by re-fitting the same foods, so it is this person's figure, not a generic one.
 */
function suggestBudget(ctx: Ctx, drafts: readonly MealDraft[], fitted: FittedDay): number | null {
  const { targets, dailyBudget } = ctx.input;
  // Measured against what these foods can reach with no money limit at all, so a very
  // large appetite does not make the search look for a budget that cannot exist.
  const free = fitDay(ctx, drafts, Number.MAX_SAFE_INTEGER);
  const energyGoal = Math.min(targets.calories * 0.95, free.calories * 0.97);
  const proteinGoal = Math.min(targets.protein * 0.9, free.protein * 0.95);
  const meets = (day: FittedDay): boolean => day.calories >= energyGoal && day.protein >= proteinGoal;
  const overspent = fitted.cost > dailyBudget * BUDGET_TOLERANCE;
  if ((meets(fitted) && !overspent) || fitted.cost < dailyBudget * 0.9) return null;
  let budget = dailyBudget;
  for (let i = 0; i < 16; i += 1) {
    budget = Math.ceil(Math.max(budget * 1.12, budget + 5) / 5) * 5;
    const day = fitDay(ctx, drafts, budget);
    if (day.cost <= budget && meets(day)) return budget;
  }
  return null;
}

/** Shop prices wobble by more than this, so a few rupees over is not "over budget". */
const BUDGET_TOLERANCE = 1.05;

function describeDay(
  ctx: Ctx,
  meals: readonly Meal[],
  fitted: FittedDay,
  suggestedBudget: number | null,
): MealPlan {
  const { input } = ctx;
  const totalNutrition = sumNutrition(meals.map((m) => m.nutrition));
  const dayCost = totalCost(meals.map((m) => m.cost));
  const withinBudget = dayCost.value <= input.dailyBudget * BUDGET_TOLERANCE;
  const ingredients = meals.flatMap((m) => m.ingredients);

  const plan: MealPlan = {
    date: input.date,
    meals,
    totalNutrition,
    totalCost: dayCost,
    withinBudget,
    varietyCount: new Set(ingredients.map((i) => getFood(i.foodKey)?.category).filter(Boolean)).size,
    advisoryNotes: withinBudget
      ? []
      : [
          `Even with small portions this day comes to about ₹${Math.round(dayCost.value)}, over your ₹${input.dailyBudget} budget. Each meal shows its cheapest swap.`,
        ],
    profileHash: planHash(input),
    distinctFoodCount: new Set(ingredients.map((i) => i.foodKey)).size,
    focus: { vegetable: null, fruit: null },
    nutrition: {
      targetCalories: input.targets.calories,
      actualCalories: Math.round(totalNutrition.calories),
      calorieRatio: 1,
      targetProtein: input.targets.protein,
      actualProtein: Math.round(totalNutrition.protein),
      proteinRatio: 1,
      fiberGrams: Math.round(totalNutrition.fiber),
      targetFiber: input.targets.fiber ?? 25,
      notes: [],
      suggestedBudget,
    },
    energyScale: fitted.energyScale,
  };
  return withFocusAndNutrition(plan, input, ctx.filter);
}

// ---------------------------------------------------------------------------
// Nutrition balance + "what should I buy today"
// ---------------------------------------------------------------------------

function withFocusAndNutrition(plan: MealPlan, input: MealPlanInput, filter: DietFilter): MealPlan {
  const notes: string[] = [];

  const calorieRatio = plan.totalNutrition.calories / Math.max(1, input.targets.calories);
  const proteinRatio = plan.totalNutrition.protein / Math.max(1, input.targets.protein);

  const { suggestedBudget } = plan.nutrition;
  if (suggestedBudget !== null) {
    notes.push(
      `₹${input.dailyBudget} covers about ${Math.min(99, Math.round(Math.min(calorieRatio, proteinRatio) * 100))}% of what you need. Around ₹${suggestedBudget} a day would cover it with the same foods.`,
    );
  } else {
    if (calorieRatio < 0.9) {
      notes.push('This plan is a little light for you. Add a roti or some rice if you are still hungry.');
    } else if (calorieRatio > 1.12) {
      notes.push('This plan is a little more than you need. Skip the snack if you are not hungry.');
    }
    if (proteinRatio < 0.85) {
      const boosters = (['egg', 'curd', 'soy-chunks', 'chana-roasted', 'tofu', 'peanut'] as const)
        .map((key) => usableFood(key, filter))
        .filter((f): f is Food => f !== undefined)
        .slice(0, 2)
        .map((f) => f.name.replace(/\s*\(.*$/, '').toLowerCase());
      notes.push(
        `Protein is short today: about ${Math.round(plan.totalNutrition.protein)} g of ${input.targets.protein} g.${boosters.length > 0 ? ` A serving of ${boosters.join(' or ')} helps.` : ''}`,
      );
    }
  }

  const targetFiber = input.targets.fiber ?? 25;
  if (plan.totalNutrition.fiber < targetFiber * 0.7) {
    notes.push('Fibre is light today. One more vegetable or a piece of fruit helps.');
  }

  const multiplier = regionMultiplier(input.profile.region);
  const allowed = allowedKeysOf(filter);

  const focus: DailyFocus = {
    vegetable: focusItem(plan, input, multiplier, allowed, 'vegetable'),
    fruit: focusItem(plan, input, multiplier, allowed, 'fruit'),
  };

  return {
    ...plan,
    focus,
    nutrition: {
      targetCalories: input.targets.calories,
      actualCalories: Math.round(plan.totalNutrition.calories),
      calorieRatio: Math.round(calorieRatio * 100) / 100,
      targetProtein: input.targets.protein,
      actualProtein: Math.round(plan.totalNutrition.protein),
      proteinRatio: Math.round(proteinRatio * 100) / 100,
      fiberGrams: Math.round(plan.totalNutrition.fiber),
      targetFiber,
      notes,
      suggestedBudget,
    },
  };
}

/**
 * Builds the "today's vegetable / fruit" answer directly from the finished plan,
 * so it can never disagree with what the meals actually say.
 */
function focusItem(
  plan: MealPlan,
  input: MealPlanInput,
  multiplier: number,
  allowed: ReadonlySet<FoodKey>,
  kind: 'vegetable' | 'fruit',
): DailyFocusItem | null {
  const gramsByKey = new Map<FoodKey, number>();
  const slotsByKey = new Map<FoodKey, MealSlot[]>();

  for (const meal of plan.meals) {
    for (const ing of meal.ingredients) {
      if (getFood(ing.foodKey)?.category !== kind) continue;
      if (ing.optional) continue;
      gramsByKey.set(ing.foodKey, (gramsByKey.get(ing.foodKey) ?? 0) + ing.portion.grams);
      const slots = slotsByKey.get(ing.foodKey) ?? [];
      if (!slots.includes(meal.slot)) slots.push(meal.slot);
      slotsByKey.set(ing.foodKey, slots);
    }
  }
  // Nothing required: fall back to the optional serving so the user still has a
  // concrete "buy this" answer rather than a shrug.
  if (gramsByKey.size === 0) {
    for (const meal of plan.meals) {
      for (const ing of meal.ingredients) {
        if (getFood(ing.foodKey)?.category !== kind) continue;
        gramsByKey.set(ing.foodKey, (gramsByKey.get(ing.foodKey) ?? 0) + ing.portion.grams);
        const slots = slotsByKey.get(ing.foodKey) ?? [];
        if (!slots.includes(meal.slot)) slots.push(meal.slot);
        slotsByKey.set(ing.foodKey, slots);
      }
    }
  }

  let best: FoodKey | null = null;
  let bestGrams = 0;
  for (const [key, grams] of gramsByKey) {
    if (grams > bestGrams) {
      best = key;
      bestGrams = grams;
    }
  }
  if (!best) return null;

  const food = getFood(best);
  if (!food) return null;

  const inSeason = isInSeason(food, input.season);
  const local = regionProfile(input.profile.region).localProduce.includes(best);

  const why = focusWhy(food, kind, { inSeason, local, budget: input.dailyBudget, multiplier });

  const alternativeFoods = rankSubstitutes(best, {
    season: input.season,
    region: input.profile.region,
    priceMultiplier: multiplier,
    dietAllowed: allowed,
    category: food.category,
  }).slice(0, 3);

  return {
    kind,
    foodKey: best,
    name: food.name,
    localNames: food.localNames,
    emoji: food.emoji,
    grams: Math.round(bestGrams / 5) * 5,
    buyLabel: focusBuyLabel(best, Math.round(bestGrams / 5) * 5, input.dailyBudget),
    estimatedCost: costOfPortion(best, bestGrams, {
      multiplier,
      override: input.priceOverrides[best],
    }),
    usedIn: slotsByKey.get(best) ?? [],
    why,
    alternatives: alternativeFoods.map((c) => ({
      label: c.name,
      detail: c.reason,
    })),
    inSeason,
  };
}

/**
 * The explanation is derived from the food's own stored micronutrient data and
 * the real season/region signals — nothing here is invented per food.
 */
function focusWhy(
  food: Food,
  kind: 'vegetable' | 'fruit',
  ctx: { readonly inSeason: boolean; readonly local: boolean; readonly budget: number; readonly multiplier: number },
): FoodFocusReason {
  const nutrient = food.nutrition.keyMicronutrients[0];
  const detailParts: string[] = [];

  if (nutrient) {
    detailParts.push(`${nutrient.name} ${nutrient.benefit}.`);
  }
  detailParts.push(
    `${Math.round(food.nutrition.fiber)} g of fibre per 100 g.`,
  );

  let label: string;
  if (ctx.inSeason && ctx.local) {
    label = 'In season near you';
  } else if (ctx.inSeason) {
    label = 'In season';
  } else if (ctx.local) {
    label = 'Commonly available near you';
  } else {
    label = 'Worth buying today';
  }

  if (kind === 'vegetable' && ctx.budget < 100) {
    detailParts.push('One of the cheaper vegetables, which is why it suits a tight budget.');
  }

  return { label, detail: detailParts.join(' ') };
}

function focusBuyLabel(key: FoodKey, grams: number, budget: number): string {
  const food = getFood(key);
  if (!food) return `${grams} g`;
  if (food.price.unitGrams > 0 && grams >= food.price.unitGrams) {
    return `1 kg`;
  }
  if (grams < 200 && budget < 120) return `${grams} g (a small bunch)`;
  return `${grams} g`;
}

/**
 * Two meals can be scheduled close together (lunch at 16:00, snack at 16:30),
 * which would put the user in two places at once and make the timeline lie.
 * Each window is clipped to the moment the next one starts, keeping a minimum
 * window so a meal never disappears entirely.
 */
const MIN_MEAL_WINDOW_MINUTES = 20;

function separateWindows(meals: readonly Meal[]): readonly Meal[] {
  const ordered = [...meals].sort((a, b) => a.startMinute - b.startMinute);
  const out: Meal[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const meal = ordered[i];
    if (!meal) continue;
    const next = ordered[i + 1];
    if (!next || meal.endMinute <= next.startMinute) {
      out.push(meal);
      continue;
    }
    const end = Math.max(meal.startMinute + MIN_MEAL_WINDOW_MINUTES, next.startMinute);
    out.push({ ...meal, endMinute: Math.min(end, 1439) });
  }

  return out;
}

function sortBySlot(meals: readonly Meal[]): readonly Meal[] {
  const order: Record<MealSlot, number> = { breakfast: 0, fruit: 1, lunch: 2, snack: 3, dinner: 4 };
  return [...meals].sort((a, b) => order[a.slot] - order[b.slot]);
}

// ---------------------------------------------------------------------------
// Individual meals
// ---------------------------------------------------------------------------

interface Ctx {
  readonly input: MealPlanInput;
  readonly filter: DietFilter;
  readonly multiplier: number;
  readonly overrides: Readonly<Partial<Record<FoodKey, number>>>;
  readonly history: readonly MealHistoryEntry[];
  readonly availability: AvailabilityMap;
  readonly pantry: ReadonlySet<FoodKey>;
  readonly dayPreference: DayPreference | undefined;
  /** Resolved once per build rather than once per candidate. */
  readonly region: ReturnType<typeof regionProfile>;
  /** 0 none, 1 adds a protein source at dinner, 2 adds one at breakfast as well. */
  readonly proteinTopUp: 0 | 1 | 2;
  /**
   * Rupees per 1,000 kcal this person needs. ₹150 is comfortable for someone small
   * and tight for a large, active one, so choices follow this and not the raw budget.
   */
  readonly perThousandKcal: number;
  /** The same thing as 0 (counting every rupee) to 1 (plenty of room). */
  readonly comfort: number;
  /**
   * Foods already chosen for an earlier meal *today*. Two sattu in one day, or the
   * same vegetable at lunch and dinner, reads as a broken plan to a human even
   * when every individual choice was scored correctly.
   */
  readonly usedToday: Set<FoodKey>;
}

function finishMeal(ctx: Ctx, draft: MealDraft, specs: readonly IngredientSpec[]): Meal {
  const { input } = ctx;
  const ingredients = specs
    .map((spec) => buildIngredient(ctx, spec))
    .filter((i): i is MealIngredient => i !== null);

  const nutrition = sumNutrition(ingredients.map((i) => i.nutrition));
  const start = clampMinute(draft.startMinute);
  const foodKeys = ingredients.map((i) => i.foodKey);
  const safety = foodSafetyTopicsFor(foodKeys);
  const monsoon = seasonSafetyNote(input.season);
  const main = ingredients.filter((i) => !i.optional).map((i) => i.foodKey);

  const prepSteps = [
    ...(monsoon ? [monsoon] : []),
    ...draft.prepSteps((key) => foodKeys.includes(key)),
    ...safety.map((s) => `${s.title}: ${s.detail}`),
  ].slice(0, 7);

  return {
    id: `${input.date}:${draft.slot}`,
    slot: draft.slot,
    date: input.date,
    startMinute: start,
    endMinute: clampMinute(start + (draft.windowMinutes ?? MEAL_WINDOW_MINUTES[draft.slot])),
    title: draft.title,
    subtitle: dishTitle(main.length > 0 ? main : foodKeys, draft.slot),
    ingredients,
    prepSteps,
    prepMinutes: draft.prepMinutes,
    nutrition,
    cost: totalCost(ingredients.map((i) => i.cost)),
    whyItMatters: whyFor(draft.slot, nutrition),
    alternatives:
      draft.slot === 'fruit' ? buildSeasonalAlternatives(ctx, foodKeys) : buildAlternatives(ctx, foodKeys),
    hydrationMl: draft.hydrationMl,
    tags: draft.tags,
    foodSafetyNote: safety.length > 0 ? `${safety.length} food-safety note${safety.length > 1 ? 's' : ''} for this meal` : undefined,
  };
}

/**
 * A food the engine may put in a meal: passes the hard diet rules *and* is not
 * something the user said they would rather avoid. Dislikes are soft in the
 * sense that the plan still works without them, but if we have an alternative
 * we use it — being shown something you dislike every day is a bug, not a
 * preference.
 */
function usableFood(key: FoodKey, filter: DietFilter): Food | undefined {
  const food = getFood(key);
  if (!food) return undefined;
  if (!isAllowed(food, filter)) return undefined;
  if (filter.dislikes.has(key)) return undefined;
  return food;
}

/** One neutral serving of a food; the fitting stage makes it personal. */
function serving(key: FoodKey, extra: Partial<Omit<IngredientSpec, 'key'>> = {}): IngredientSpec {
  return { key, grams: getFood(key)?.defaultPortion.grams ?? 100, ...extra };
}

/** Last resort when every scored option is gone: any food in the pool they can eat. */
function firstAllowed(ctx: Ctx, pool: readonly FoodKey[]): FoodKey | null {
  return pool.find((key) => usableFood(key, ctx.filter) !== undefined) ?? null;
}

/**
 * Which grains go with which breakfast protein. Scoring each on its own produced
 * pairs nobody eats, such as milk with sattu or dal with ragi.
 */
const BREAKFAST_PAIRS: Partial<Record<FoodKey, readonly FoodKey[]>> = {
  milk: ['oats', 'ragi', 'roti', 'poha'],
  curd: ['roti', 'poha', 'idli'],
  sprouts: ['poha', 'roti', 'idli'],
  sattu: ['roti', 'poha'],
  besan: ['roti', 'bread', 'poha'],
  paneer: ['roti', 'bread', 'poha'],
  tofu: ['roti', 'bread', 'poha'],
  egg: ['roti', 'bread', 'poha', 'ragi'],
  'toor-dal': ['idli'],
};

/** Breakfasts a chopped tomato belongs with. */
const TOMATO_AT_BREAKFAST: ReadonlySet<FoodKey> = new Set(['egg', 'besan', 'paneer', 'tofu', 'sprouts']);

function buildBreakfast(ctx: Ctx): MealDraft {
  const { goal, schedule } = ctx.input.profile;
  const specs: IngredientSpec[] = [];

  // Eggs only when the weekly pattern says so, never every single morning.
  const eggs = eggsAllowedToday(ctx);
  const protein = eggs > 0 ? 'egg' : pickBreakfastProtein(ctx);
  if (protein) {
    specs.push(
      protein === 'egg'
        ? serving('egg', { grams: eggs * 50, prepNote: PREP_SAFETY.egg })
        : serving(protein, { prepNote: PROTEIN_PREP[protein] }),
    );
  }

  const carb =
    pickCarb(ctx, 'breakfast', (protein && BREAKFAST_PAIRS[protein]) || CARB_BREAKFAST) ??
    pickCarb(ctx, 'breakfast', [...CARB_BREAKFAST, 'rice']);
  if (carb) specs.push(serving(carb));

  if (protein && TOMATO_AT_BREAKFAST.has(protein) && usableFood('tomato', ctx.filter)) {
    specs.push(serving('tomato', { grams: 60, optional: true, droppable: true }));
  }

  if (ctx.proteinTopUp >= 2) {
    const extra = pickProtein(ctx, 'breakfast', ['milk', 'curd', 'sprouts', 'sattu', 'tofu'], new Set(protein ? [protein] : []));
    if (extra && extra !== protein) specs.push(serving(extra, { droppable: true }));
  }

  return {
    slot: 'breakfast',
    title: 'Breakfast',
    specs,
    prepSteps: breakfastSteps,
    prepMinutes: 15,
    hydrationMl: 350,
    tags: goal === 'build-muscle' || goal === 'gain-weight' ? ['high-protein', 'steady-start'] : ['steady-start'],
    startMinute: schedule.breakfastMinute,
  };
}

const PROTEIN_PREP: Partial<Record<FoodKey, string>> = {
  milk: 'Warm, not boiling. Boil once if you are unsure it has been boiled.',
  curd: PREP_SAFETY['curd'],
  paneer: 'Crumble or cube it and cook 3–4 minutes with onion or tomato in a teaspoon of oil.',
  tofu: 'Press out the water, crumble it and cook 5 minutes with turmeric and salt.',
  peanut: 'Dry-roasted, or raw if you prefer. A small amount is enough.',
  sattu: 'Mix with 300 ml water, a pinch of salt and roasted cumin. Drink fresh.',
  'sattu-drink': 'Mix with water and a pinch of salt. No cooking.',
  chana: 'Soaked overnight if possible, or use the canned version drained and rinsed.',
  'soy-chunks': 'Soak 10 minutes, then boil 5 minutes with salt and drain.',
  sprouts: 'Wash well and eat raw, or toss with onion and salt for a minute.',
  besan: 'Whisk with water, salt and turmeric into a thin batter and cook like a pancake on a hot tawa.',
  'chana-dal': 'Wash once, then cook with a little turmeric and salt.',
  'moong-dal': 'Wash and cook with turmeric and salt until soft.',
  'toor-dal': 'Wash, then cook with turmeric and salt until it thickens.',
  'dal-mix': 'Wash once, then cook with a little turmeric and salt.',
  chicken: PREP_SAFETY['chicken'],
  fish: PREP_SAFETY['fish'],
};

function breakfastSteps(has: (key: FoodKey) => boolean): readonly string[] {
  const steps: string[] = [];
  if (has('toor-dal')) steps.push('Pressure-cook the dal with turmeric, then simmer with any vegetables, tamarind and salt for the sambar.');
  if (has('idli')) steps.push('Steam the idli batter for 10–12 minutes.');
  if (has('egg')) {
    steps.push('Put the eggs in a pan of water, bring to a boil, then 8–10 minutes on low heat.');
    steps.push('Cool them under tap water for a minute, then peel and halve.');
  }
  if (has('besan')) steps.push(PROTEIN_PREP.besan ?? '');
  if (has('paneer')) steps.push('Crumble the paneer and cook it 3–4 minutes with a little oil, salt and turmeric.');
  if (has('tofu')) steps.push(PROTEIN_PREP.tofu ?? '');
  if (has('poha')) steps.push('Rinse the poha, drain, then stir 4 minutes in a little oil with salt and turmeric.');
  if (has('oats')) steps.push(has('milk') ? 'Simmer the oats in the milk for 4–5 minutes.' : 'Simmer the oats in water for 4–5 minutes with a pinch of salt.');
  if (has('ragi')) steps.push(has('milk') ? 'Whisk the ragi into the cold milk, then simmer and stir for 5 minutes.' : 'Whisk the ragi into cold water, then simmer and stir for 5 minutes with a pinch of salt.');
  if (has('roti')) steps.push('Knead the atta with water, roll thin and cook on a dry tawa. No oil needed.');
  if (has('bread')) steps.push('Toast the bread on a dry tawa.');
  if (has('rice')) steps.push('Cook the rice as usual. Start it first so it is ready when you are.');
  if (has('sattu')) steps.push(PROTEIN_PREP.sattu ?? '');
  if (has('sprouts')) steps.push('Rinse the sprouts well, steam 3–4 minutes, and toss with salt and lemon.');
  steps.push('Start with a glass of water before anything else.');
  return steps;
}

function buildFruit(ctx: Ctx): MealDraft {
  const { input } = ctx;
  const fruitKey = pickFruit(ctx, 'fruit') ?? firstAllowed(ctx, FRUIT_POOL) ?? 'banana';
  const fruit = getFood(fruitKey)!;
  return {
    slot: 'fruit',
    title: 'Fruit break',
    specs: [serving(fruitKey)],
    prepSteps: () => [
      `Wash the ${fruit.name.replace(/\s*\(.*$/, '').toLowerCase()} well and cut it if you like.`,
      'Drink a glass of water alongside it.',
    ],
    prepMinutes: 3,
    hydrationMl: 400,
    tags: isInSeason(fruit, input.season) ? ['in-season', 'quick'] : ['quick'],
    startMinute: input.profile.schedule.fruitMinute,
    windowMinutes: 40,
  };
}

/** Regions where rice is the everyday grain at both main meals. */
function isRiceRegion(ctx: Ctx): boolean {
  const local = ctx.region.localProduce;
  return local.includes('rice') && !local.includes('atta');
}

/** The grain for a main meal: what the region eats, then whatever the diet allows. */
function mainGrain(ctx: Ctx, slot: 'lunch' | 'dinner'): FoodKey | null {
  const { input } = ctx;
  const local = ctx.region.localProduce;
  let first: FoodKey = slot === 'lunch' ? 'rice' : 'roti';
  if (isRiceRegion(ctx)) first = 'rice';
  else if (slot === 'lunch') {
    const wheatRegion = local.includes('atta') && !local.includes('rice');
    const rotiDay = wheatRegion && Math.abs(daysApart('2026-01-01', input.date)) % 2 === 1;
    if (rotiDay || (input.profile.goal === 'lose-fat' && ctx.perThousandKcal >= 60)) first = 'roti';
  }
  return firstAllowed(ctx, [first, 'roti', 'rice', 'poha', 'ragi']);
}

/** Two rotis is the neutral main meal; one is a side, not a dinner. */
function mainGrainServing(key: FoodKey): IngredientSpec {
  return key === 'roti' ? serving(key, { grams: 80 }) : serving(key);
}

function pushSabzi(ctx: Ctx, specs: IngredientSpec[], slot: 'lunch' | 'dinner'): void {
  const vegKey = pickVegetable(ctx, slot);
  if (vegKey) specs.push(serving(vegKey));
  if (slot === 'lunch') {
    for (const key of ['onion', 'tomato'] as const) {
      if (key !== vegKey && usableFood(key, ctx.filter)) specs.push(serving(key, { grams: 40, optional: true, droppable: true }));
    }
  }
  if (usableFood('mustard-oil', ctx.filter)) {
    specs.push(serving('mustard-oil', { optional: true, prepNote: PREP_SAFETY['mustard-oil'] }));
  }
}

function buildLunch(ctx: Ctx): MealDraft {
  const { input } = ctx;
  const specs: IngredientSpec[] = [];

  // Rotated by the scorer, so a week is not seven identical bowls. Someone who
  // cannot eat pulses still gets a protein here rather than plain rice.
  const main = pickProtein(ctx, 'lunch', LUNCH_PROTEIN) ?? firstAllowed(ctx, FALLBACK_PROTEIN);
  if (main) specs.push(serving(main, { prepNote: PROTEIN_PREP[main] }));
  const grain = mainGrain(ctx, 'lunch');
  if (grain) specs.push(mainGrainServing(grain));
  pushSabzi(ctx, specs, 'lunch');

  if (ctx.perThousandKcal >= 40 && !ctx.usedToday.has('curd') && usableFood('curd', ctx.filter)) {
    specs.push(serving('curd', { droppable: true, prepNote: PREP_SAFETY.curd }));
  }
  // A mixed salad usually carries onion and carrot, so it stays out of a Jain plan.
  if (ctx.comfort >= 0.4 && input.diet.dietType !== 'jain' && usableFood('salad-plate', ctx.filter)) {
    specs.push(serving('salad-plate', { droppable: true }));
  }

  const mainName = main ? (getFood(main)?.name.replace(/\s*\(.*$/, '').toLowerCase() ?? 'dal') : null;
  return {
    slot: 'lunch',
    title: 'Lunch',
    specs,
    prepSteps: (has) => [
      ...(mainName ? [`Start the ${mainName} first: ${(main && PROTEIN_PREP[main]) ?? 'cook with a little turmeric and salt.'}`] : []),
      has('rice') ? 'Cook the rice in a separate pot.' : has('roti') ? 'Make the rotis while that cooks.' : 'Cook the grain alongside.',
      `For the sabzi, heat the oil, add ${has('onion') ? 'chopped onion, then ' : ''}the vegetable and a splash of water. Cover and cook for 6–8 minutes.`,
      ...(has('curd') ? ['Have the curd with the meal, not stirred into anything hot.'] : []),
    ],
    prepMinutes: 30,
    hydrationMl: 500,
    tags: ['complete-meal', 'balanced'],
    startMinute: input.profile.schedule.lunchMinute,
    windowMinutes: 75,
  };
}

function buildSnack(ctx: Ctx): MealDraft {
  const { input } = ctx;
  const specs: IngredientSpec[] = [];

  const snackKey = pickProtein(ctx, 'snack', SNACK_POOL);
  if (snackKey) specs.push(serving(snackKey, { prepNote: SNACK_PREP[snackKey] }));

  // The partner depends on what the budget has room for.
  const nut: FoodKey = ctx.comfort >= 0.35 && usableFood('almond', ctx.filter) ? 'almond' : 'peanut';
  if (snackKey !== nut && ctx.perThousandKcal >= 40 && usableFood(nut, ctx.filter)) {
    specs.push(serving(nut, { grams: 15, droppable: true, prepNote: SNACK_PREP[nut] }));
  }
  if (specs.length === 0 || ctx.comfort >= 0.6) {
    const fruitKey = bestOf(ctx, 'snack', FRUIT_POOL, ctx.usedToday)?.key ?? firstAllowed(ctx, FRUIT_POOL);
    if (fruitKey && !specs.some((s) => s.key === fruitKey)) specs.push(serving(fruitKey, { droppable: specs.length > 0 }));
  }
  if (input.season === 'summer' && usableFood('buttermilk', ctx.filter)) {
    specs.push(serving('buttermilk', { optional: true, droppable: true, prepNote: 'Add a pinch of salt and roasted cumin.' }));
  }

  return {
    slot: 'snack',
    title: 'Snack',
    specs,
    prepSteps: (has) => [
      ...(has('sprouts') ? ['Rinse the sprouts well, steam 3–4 minutes, and toss with salt and lemon.'] : []),
      ...(has('chana-roasted') || has('peanut') || has('almond')
        ? ['Keep the dry snack in a small tin near where you work, so it is already there.']
        : []),
      'Have it sitting down, with a glass of water.',
    ],
    prepMinutes: 2,
    hydrationMl: 300,
    tags: ['budget', 'no-cook'],
    startMinute: input.profile.schedule.snackMinute,
    windowMinutes: 45,
  };
}

const SNACK_PREP: Partial<Record<FoodKey, string>> = {
  'chana-roasted': 'Buy it ready roasted and keep a handful in a tin.',
  peanut: 'Dry-roasted, or raw if you prefer. A small amount is enough.',
  almond: 'Soak overnight if you like them softer.',
  amla: 'Chew slowly after a meal. It is sharp on an empty stomach.',
  sprouts: 'Rinse well and steam for a few minutes.',
};

function buildDinner(ctx: Ctx): MealDraft {
  const { input } = ctx;
  const specs: IngredientSpec[] = [];

  const main = pickDinnerProtein(ctx);
  if (main) specs.push(serving(main, { prepNote: PROTEIN_PREP[main] }));
  const grain = mainGrain(ctx, 'dinner');
  if (grain) specs.push(mainGrainServing(grain));
  pushSabzi(ctx, specs, 'dinner');

  if (ctx.perThousandKcal >= 55 && !ctx.usedToday.has('milk') && usableFood('milk', ctx.filter)) {
    specs.push(serving('milk', { droppable: true, prepNote: 'Warm, not boiling.' }));
  }
  if (ctx.proteinTopUp >= 1) {
    const booster = pickProtein(ctx, 'dinner', ['soy-chunks', 'curd', 'tofu', 'paneer', 'chana', 'sprouts'], new Set(main ? [main] : []));
    if (booster && booster !== main) specs.push(serving(booster, { droppable: true, prepNote: PROTEIN_PREP[booster] }));
  }

  return {
    slot: 'dinner',
    title: 'Dinner',
    specs,
    prepSteps: (has) => [
      (main && PROTEIN_PREP[main]) ?? 'Cook the main dish until soft and well mixed.',
      `${has('roti') ? 'Make the rotis' : 'Cook the rice'} and cook the vegetable in a separate pan with the oil.`,
      ...(has('milk') ? ['Have the milk warm, a little while after dinner.'] : []),
      'Finish at least an hour before bed if you can.',
    ],
    prepMinutes: 25,
    hydrationMl: 400,
    tags: ['lighter-evening', 'balanced'],
    startMinute: input.profile.schedule.dinnerMinute,
    windowMinutes: 70,
  };
}

// ---------------------------------------------------------------------------
// Candidate scoring
//
// ONE scorer for every food choice in the day. The original engine had four
// near-duplicate pickers with four different weightings, which is why season kept
// beating rotation and every day came back identical. Centralising it is the fix.
//
// Scale note: `repetitionPenalty` can reach -55, while the best seasonal reward is
// +24. Rotation is therefore *able* to outrank seasonality — the property that was
// missing before — while still losing to a genuine allergen veto, which is a hard
// filter and never a score.
// ---------------------------------------------------------------------------

export interface ScoredFood {
  readonly key: FoodKey;
  readonly food: Food;
  readonly score: number;
  readonly reasons: readonly string[];
}

/** Season reward. `all-year` is a mild positive so staples are not punished. */
function seasonScore(food: Food, season: SeasonId): number {
  if (food.seasons.includes('all-year')) return 6;
  return food.seasons.includes(season) ? 24 : -18;
}

/**
 * What one serving takes out of the day's money. The old version compared shop
 * prices per kilo, so dry dal looked dearer than milk although a bowl costs less.
 */
function priceScore(food: Food, ctx: Ctx): number {
  const share = costFor(ctx, food.key, food.defaultPortion.grams).value / Math.max(1, ctx.input.dailyBudget);
  return -Math.min(40, Math.max(0, share - 0.05) * 180);
}

/** Foods worth choosing more often once the budget has room for them. */
const WORTH_MORE: Partial<Record<FoodKey, number>> = {
  paneer: 16,
  tofu: 12,
  almond: 16,
  milk: 5,
  curd: 5,
  oats: 10,
  orange: 6,
  sapodilla: 6,
  pineapple: 6,
};

/** True when the user themselves said they have, want or can get this food. */
function userVouchesFor(key: FoodKey, slot: MealSlot, ctx: Ctx): boolean {
  const signal = ctx.availability[key];
  return (
    ctx.pantry.has(key) ||
    ctx.dayPreference?.pinned[slot] === key ||
    (signal !== undefined && signal.availability !== 'unavailable' && signal.availability !== 'too-expensive')
  );
}

function scoreFood(food: Food, slot: MealSlot, ctx: Ctx): ScoredFood | null {
  const { input, filter } = ctx;
  const key = food.key;

  // Hard rules. No score can bring these back.
  if (!isAllowed(food, filter)) return null;
  if (filter.dislikes.has(key)) return null;
  if (input.dayPreference?.excluded.includes(key)) return null;
  if (NEVER_AUTOBUY.includes(key)) {
    // Grapes, pomegranate, apple, mango, mushroom and coffee are never bought on
    // the user's behalf, at any budget. A ₹400 daily budget is not consent to buy
    // an ₹800/kg fruit every day. They stay selectable only when the user has
    // explicitly marked them available, or pinned them to this meal.
    const signal = ctx.availability[key];
    const explicit = signal !== undefined && signal.availability !== 'unavailable';
    const pinnedHere = ctx.dayPreference?.pinned[slot] === key;
    if (!explicit && !pinnedHere) return null;
  }
  // Tofu is here for people who cannot have paneer. For everyone else it is a
  // speciality item, not something the corner shop has.
  if (key === 'tofu' && usableFood('paneer', filter) && !userVouchesFor(key, slot, ctx)) return null;
  // Paneer and similar sit out on a tight budget unless the user vouches for them.
  if (EXPENSIVE_EXCLUSIONS.includes(key) && input.dailyBudget < 130 && !userVouchesFor(key, slot, ctx)) return null;

  const reasons: string[] = [];
  let score = 0;

  const season = seasonScore(food, input.season);
  score += season;
  if (season >= 24) reasons.push('in season');

  // `regionProfile` is a linear search over REGIONS. Calling it per candidate meant
  // doing it a few hundred times per meal, so it is resolved once per build.
  if (ctx.region.localProduce.includes(key)) {
    score += 18;
    reasons.push('common near you');
  }

  score += priceScore(food, ctx);
  score += (WORTH_MORE[key] ?? 0) * ctx.comfort;

  // User signals from "Available near me" and the favourite control.
  const signal = foodSignal(key, ctx.availability);
  score += signal.score;
  if (signal.reason) reasons.push(signal.reason);

  // Already in the kitchen: use it, and do not put it on the shopping list.
  if (ctx.pantry.has(key)) {
    score += 22;
    reasons.push('you already have this');
  }

  // Protein density matters for protein slots and barely for fruit. Capped
  // deliberately low: soy at 26 g/100g was winning every protein slot outright
  // and a week of soy is not a varied plan.
  score += Math.min(9, food.nutrition.protein * 0.7);

  // Let the user's actual goal and daily protein target influence which protein
  // wins, not only how large its portion becomes. Keep this within a modest band
  // so rotation, local availability and pantry signals still matter.
  const goal = input.profile.goal;
  const proteinFood = food.category === 'protein' || food.category === 'legume' || food.category === 'egg-meat' || food.category === 'dairy';
  if (proteinFood && (slot === 'breakfast' || slot === 'lunch' || slot === 'dinner')) {
    const proteinFocused = goal === 'build-muscle' || goal === 'improve-fitness' || goal === 'lose-fat';
    const targetPressure = Math.min(1.5, Math.max(0.7, input.targets.protein / 70));
    score += Math.min(17, food.nutrition.protein * 0.48 * targetPressure * (proteinFocused ? 1.55 : 1));

    // Under a tight daily budget, prefer affordable protein density while still
    // allowing the user's pantry and variety history to win when appropriate.
    if (ctx.perThousandKcal < 110 && food.nutrition.protein > 0) {
      const rupeesPerProteinGram = costFor(ctx, key, 1000).value / (food.nutrition.protein * 10);
      const valueBonus = Math.max(0, Math.min(12, 12 - rupeesPerProteinGram * 8));
      score += valueBonus * (ctx.perThousandKcal < 60 ? 1.15 : 0.75);
      if (valueBonus >= 6) reasons.push('good protein for your budget');
    }
  }

  // Make weight goals affect the foods chosen as well as serving size. This
  // favors filling, protein/fiber-rich choices for fat loss and energy-dense
  // choices for weight gain, without overriding allergy, budget or rotation rules.
  const kcalPer100g = food.nutrition.calories;
  if (goal === 'gain-weight' && ['breakfast', 'snack', 'lunch', 'dinner'].includes(slot)) {
    score += Math.min(10, Math.max(0, (kcalPer100g - 110) / 32));
  } else if (goal === 'lose-fat') {
    const satiety = food.nutrition.protein * 0.26 + food.nutrition.fiber * 0.48;
    const energyPenalty = Math.max(0, kcalPer100g - 100) * 0.025;
    score += Math.max(-5, Math.min(9, satiety - energyPenalty));
  }

  // The anti-repetition term. Produce is judged across the whole day rather than
  // per slot: "beans again" is what a reader of the week notices, not "beans at
  // lunch again", so it gets the stricter ruleset too.
  const isProduce = food.category === 'vegetable' || food.category === 'fruit';
  const repeat = repetitionPenalty(
    key,
    isProduce ? '*' : slot,
    input.date,
    ctx.history,
    isProduce ? PRODUCE_ROTATION_RULES : undefined,
  );
  score -= repeat;
  if (repeat >= 50) reasons.push('you had this yesterday');
  else if (repeat >= 20) reasons.push('you had this a couple of days ago');

  score += jitter(input.date, slot, key);

  return { key, food, score: Math.round(score * 10) / 10, reasons };
}

/** Ranks a pool and returns the best legal candidate. */
function bestOf(
  ctx: Ctx,
  slot: MealSlot,
  pool: readonly FoodKey[],
  exclude?: ReadonlySet<FoodKey>,
): ScoredFood | null {
  const scored: ScoredFood[] = [];
  for (const key of pool) {
    if (exclude?.has(key)) continue;
    const food = getFood(key);
    if (!food) continue;
    const s = scoreFood(food, slot, ctx);
    if (s) scored.push(s);
  }
  if (scored.length === 0) {
    // Everything was excluded. Relax rather than serve nothing: the caller asks
    // again with no exclusions, and only pays for a duplicate if the pool itself
    // is a single food.
    if (exclude && exclude.size > 0) return bestOf(ctx, slot, pool);
    return null;
  }
  scored.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  return scored[0] ?? null;
}

// ---------------------------------------------------------------------------
// Portion scaling driven by the user's own targets
// ---------------------------------------------------------------------------

/** Shifts food between meals to suit the goal; the day's total is fitted separately. */
function goalPortionFactor(
  goal: Profile['goal'],
  slot: MealSlot,
): number {
  switch (goal) {
    case 'lose-fat':
      return slot === 'dinner' ? 0.82 : slot === 'breakfast' ? 1.05 : 1;
    case 'gain-weight':
      return slot === 'dinner' ? 1.18 : slot === 'snack' ? 1.3 : 1.1;
    case 'build-muscle':
      return slot === 'lunch' || slot === 'dinner' ? 1.14 : 1.08;
    case 'improve-energy':
      return slot === 'breakfast' ? 1.12 : 1;
    case 'improve-fitness':
      return slot === 'breakfast' ? 1.06 : slot === 'snack' ? 1.1 : 1;
    default:
      return 1;
  }
}

// ---------------------------------------------------------------------------
// Pools
// ---------------------------------------------------------------------------

/** Priced for everyday budgets; `localProduce` in `seasonal.ts` adds regional bias. */
const FRUIT_POOL: readonly FoodKey[] = [
  'banana', 'guava', 'papaya', 'orange', 'sapodilla', 'pomelo',
  'watermelon', 'mango', 'pineapple', 'amla', 'jujube', 'apple', 'grapes', 'pomegranate',
];

const VEG_POOL: readonly FoodKey[] = [
  'bottle-gourd', 'gourd', 'pumpkin', 'potato', 'spinach', 'cabbage', 'cauliflower',
  'carrot', 'brinjal', 'beans', 'cucumber', 'onion', 'tomato', 'radish', 'beetroot',
  'mushroom', 'peas', 'methi', 'bathua', 'bhindi',
];

/**
 * Vegetarian breakfast proteins — the fix for a veg plan with no protein anchor.
 *
 * Nuts are deliberately absent: peanut wins any protein-per-rupee ranking, but
 * "peanut and roti" is not a breakfast. Ranking alone is not enough; the pool has
 * to contain only foods that make sense at 8am.
 */
const VEG_BREAKFAST_PROTEIN: readonly FoodKey[] = ['sprouts', 'besan', 'sattu', 'milk', 'curd', 'paneer', 'tofu'];

const LUNCH_PROTEIN: readonly FoodKey[] = ['dal-mix', 'chana-dal', 'moong-dal', 'toor-dal'];

/** For people who cannot eat pulses. Cheapest first. */
const FALLBACK_PROTEIN: readonly FoodKey[] = ['soy-chunks', 'curd', 'egg', 'tofu', 'paneer', 'chicken', 'fish', 'milk'];

const SNACK_POOL: readonly FoodKey[] = ['chana-roasted', 'peanut', 'sprouts'];

/**
 * Dinner proteins, cheapest complete first. Scored, not taken in order.
 *
 * `egg` is here because a boiled egg with dinner is a real meal, but it is only
 * ever added to the pool when today's egg pattern allows eggs at all — otherwise
 * dinner quietly eats the quota and the breakfast pattern means nothing.
 */
const DINNER_PROTEIN: readonly FoodKey[] = [
  'dal-mix', 'chana-dal', 'moong-dal', 'toor-dal', 'chana', 'soy-chunks', 'rajma', 'egg', 'paneer', 'tofu',
];

/**
 * Foods the engine must never buy on the user's behalf.
 *
 * `EXPENSIVE_EXCLUSIONS` in the budget module is a budget-pressure rule — these
 * sit out when money is tight. These are different: they are prestige items that
 * should not appear in an auto-generated plan at *any* budget, because the failure
 * mode is not "too expensive", it is "the app decided a pomegranate was important".
 * They return only when the user marks them available or pins them to a meal.
 */
const NEVER_AUTOBUY: readonly FoodKey[] = [
  'grapes',
  'pomegranate',
  'apple',
  'mango',
  'mushroom',
  'coffee',
];

/**
 * Carbohydrate anchors, per slot.
 *
 * Split by slot on purpose. A single shared pool let rice win breakfast (it is
 * the local staple, so it collects a regional bonus) and the result read as
 * "peanut and rice for breakfast" — a correct answer to the wrong question.
 */
const CARB_BREAKFAST: readonly FoodKey[] = ['roti', 'poha', 'ragi', 'oats'];

// ---------------------------------------------------------------------------
// Slot pickers
// ---------------------------------------------------------------------------

/**
 * The vegetable for a slot.
 *
 * The previous version rewarded season with +30 and "variety" with +16 from a
 * hash of the date, so the same in-season vegetable returned every day for weeks.
 * Now the repetition penalty is the largest single term, so the vegetable genuinely
 * moves through the week.
 */
function pickVegetable(ctx: Ctx, slot: MealSlot): FoodKey | null {
  return bestOf(ctx, slot, VEG_POOL, ctx.usedToday)?.key ?? null;
}

function pickFruit(ctx: Ctx, slot: MealSlot): FoodKey | null {
  const best = bestOf(ctx, slot, FRUIT_POOL);
  if (!best) return null;
  // Respect an explicit pin.
  const pinned = ctx.dayPreference?.pinned[slot];
  if (pinned && getFood(pinned)?.category === 'fruit') return pinned;
  return best.key;
}

/**
 * The protein anchor for a slot.
 *
 * Weekly quota first, then scoring. Quota is what stops "two eggs every morning"
 * and "chicken every evening"; scoring then picks the actual food.
 */
function pickProtein(
  ctx: Ctx,
  slot: MealSlot,
  pool: readonly FoodKey[],
  exclude?: ReadonlySet<FoodKey>,
): FoodKey | null {
  const pinned = ctx.dayPreference?.pinned[slot];
  if (pinned && pool.includes(pinned) && usableFood(pinned, ctx.filter)) return pinned;
  const avoid = new Set<FoodKey>(ctx.usedToday);
  for (const key of exclude ?? []) avoid.add(key);
  return bestOf(ctx, slot, pool, avoid)?.key ?? null;
}

function pickCarb(ctx: Ctx, slot: MealSlot, pool: readonly FoodKey[]): FoodKey | null {
  // Idli needs a wet grinder or ready batter, so it is only offered where it is everyday food.
  const usable = pool.filter((k) => k !== 'idli' || ctx.region.localProduce.includes('idli'));
  return bestOf(ctx, slot, usable)?.key ?? null;
}

/**
 * Dinner protein with the weekly non-veg quota applied.
 *
 * At ₹100–150/day this returns dal, soy or chana — which is the honest answer,
 * because chicken at ₹190/kg twice a week would blow the budget. At ₹260+ the
 * user gets three non-veg servings a week, alternating chicken and fish, never on
 * consecutive days.
 */
function pickDinnerProtein(ctx: Ctx): FoodKey | null {
  const { input } = ctx;
  // Eggs only join the dinner pool on a day whose egg pattern allows them, so
  // dinner cannot quietly spend the week's egg quota.
  const pool = eggsAllowedToday(ctx) > 0 ? DINNER_PROTEIN : DINNER_PROTEIN.filter((k) => k !== 'egg');
  const allowsNonVeg = weeklyQuota('chicken', (k) => {
    const f = getFood(k);
    return !!f && isAllowed(f, ctx.filter);
  }, input.dailyBudget);

  if (allowsNonVeg && allowsNonVeg.perWeek > 0 && meatServingsFor(input.date, input.dailyBudget) > 0) {
    // Someone who eats only one of the two gets that one on every meat day.
    const eats = (['chicken', 'fish'] as const).filter((k) => usableFood(k, ctx.filter));
    const choice = meatChoiceFor(input.date, eats);
    const food = choice ? getFood(choice) : null;
    if (choice && food && isAllowed(food, ctx.filter) && !ctx.filter.dislikes.has(choice)) {
      return choice;
    }
  }

  return pickProtein(ctx, 'dinner', pool) ?? firstAllowed(ctx, FALLBACK_PROTEIN);
}

/**
 * How many eggs the plan is allowed today.
 *
 * Reads straight off the weekly pattern (Mon 2, Tue 0, Wed 2, Thu 1, Fri 0, Sat 1,
 * Sun 0) rather than a fixed daily amount. Returns 0 for diets that forbid eggs.
 */
function eggsAllowedToday(ctx: Ctx): number {
  const food = getFood('egg');
  if (!food || !isAllowed(food, ctx.filter)) return 0;
  if (ctx.filter.dislikes.has('egg')) return 0;
  const pinned = ctx.dayPreference?.pinned.breakfast;
  if (pinned === 'egg') return Math.max(1, eggServingsFor(ctx.input.date));
  return eggServingsFor(ctx.input.date);
}

/**
 * A vegetarian's breakfast protein, for a day the egg pattern gives no eggs.
 *
 * Paneer is deliberately deprioritised rather than forbidden: it is the highest
 * scoring option in the pool on price-per-gram-of-protein alone, so without this
 * it wins every single morning and the daily cost quietly climbs.
 */
function pickBreakfastProtein(ctx: Ctx): FoodKey | null {
  // Where idli is everyday food, idli and sambar joins the rotation.
  const sambar: readonly FoodKey[] =
    ctx.region.localProduce.includes('idli') && usableFood('idli', ctx.filter) ? ['toor-dal'] : [];
  const pool = [...VEG_BREAKFAST_PROTEIN, ...sambar].filter(
    // Paneer at breakfast is a luxury; do not spend it here when curd will do.
    (k) => k !== 'paneer' || ctx.input.dailyBudget >= 180 || userVouchesFor(k, 'breakfast', ctx),
  );
  return pickProtein(ctx, 'breakfast', pool) ?? firstAllowed(ctx, FALLBACK_PROTEIN);
}

// ---------------------------------------------------------------------------
// Alternatives & substitutions
// ---------------------------------------------------------------------------

function buildAlternatives(ctx: Ctx, foodKeys: readonly FoodKey[]): readonly MealAlternative[] {
  const out: MealAlternative[] = [];

  // Vegetarian: only meaningful when the meal actually contains non-veg.
  const nonVeg = foodKeys.filter((k) => {
    const f = getFood(k);
    return f && f.dietTag !== 'veg';
  });
  if (nonVeg.length > 0) {
    const swaps: FoodSwap[] = nonVeg
      .map((from) => {
        const to = bestVegetarianSwapFor(ctx, from);
        return to ? swapOf(ctx, from, to, 'no meat or egg needed') : null;
      })
      .filter((s): s is FoodSwap => s !== null);
    if (swaps.length > 0) {
      out.push({
        kind: 'vegetarian',
        label: 'Vegetarian version',
        swaps,
        note: 'Same meal, no meat or egg.',
      });
    }
  }

  // Budget: cheapest equivalent in each protein group.
  const budgetSwaps = buildBudgetSwaps(ctx, foodKeys);
  if (budgetSwaps.length > 0) {
    out.push({
      kind: 'budget',
      label: 'Cheaper version',
      swaps: budgetSwaps,
      note: 'Cuts the cost of this meal without losing the protein.',
    });
  }

  const seasonal = buildSeasonalAlternatives(ctx, foodKeys.filter((k) => {
    const f = getFood(k);
    return f?.category === 'fruit' || f?.category === 'vegetable';
  }));
  if (seasonal.length > 0) out.push(...seasonal);

  return out;
}

function bestVegetarianSwapFor(ctx: Ctx, from: FoodKey): FoodKey | null {
  const candidates: readonly FoodKey[] =
    from === 'egg'
      ? ['chana', 'dal-mix', 'soy-chunks', 'paneer', 'chana-dal']
      : from === 'chicken' || from === 'fish'
        ? ['dal-mix', 'soy-chunks', 'chana']
        : [];
  return cheapestAllowed(candidates, {
    multiplier: regionMultiplier(ctx.input.profile.region),
    filter: ctx.filter,
    season: ctx.input.season,
    overrides: ctx.overrides,
  });
}

function buildBudgetSwaps(ctx: Ctx, foodKeys: readonly FoodKey[]): readonly FoodSwap[] {
  const multiplier = regionMultiplier(ctx.input.profile.region);
  const swaps: FoodSwap[] = [];

  for (const key of foodKeys) {
    const food = getFood(key);
    if (!food) continue;
    if (food.category !== 'protein' && food.category !== 'legume' && food.category !== 'egg-meat') continue;

    const cheaper = rankSubstitutes(key, {
      season: ctx.input.season,
      region: ctx.input.profile.region,
      priceMultiplier: multiplier,
      dietAllowed: allowedKeysOf(ctx.filter),
      category: food.category,
      maxPricePerKg: food.price.typicalPrice * multiplier,
    }).filter((c) => c.pricePerKg < food.price.typicalPrice * multiplier)[0];

    if (!cheaper) continue;
    swaps.push(
      swapOf(
        ctx,
        key,
        cheaper.key,
        cheaper.local ? 'cheaper and common in your area' : 'cheaper',
      ),
    );
  }

  return swaps.slice(0, 3);
}

function buildSeasonalAlternatives(ctx: Ctx, foodKeys: readonly FoodKey[]): readonly MealAlternative[] {
  if (foodKeys.length === 0) return [];
  const multiplier = regionMultiplier(ctx.input.profile.region);
  const allowed = allowedKeysOf(ctx.filter);

  const out: MealAlternative[] = [];
  for (const key of foodKeys.slice(0, 2)) {
    const food = getFood(key);
    if (!food) continue;
    const candidates = rankSubstitutes(key, {
      season: ctx.input.season,
      region: ctx.input.profile.region,
      priceMultiplier: multiplier,
      dietAllowed: allowed,
      category: food.category,
    }).slice(0, 3);

    if (candidates.length < 2) continue;
    out.push({
      kind: 'seasonal',
      label: 'What is available instead',
      swaps: candidates.map((c) => swapOf(ctx, key, c.key, c.reason)),
      note: 'If the shop does not have it today, these are close and usually cheaper.',
    });
    break;
  }
  return out;
}

function allowedKeysOf(filter: DietFilter): ReadonlySet<FoodKey> {
  return new Set(FOODS.filter((f) => isAllowed(f, filter)).map((f) => f.key));
}

function swapOf(ctx: Ctx, from: FoodKey, to: FoodKey, reason: string): FoodSwap {
  const fromFood = getFood(from);
  const toFood = getFood(to);
  const grams = fromFood?.defaultPortion.grams ?? 100;
  const multiplier = regionMultiplier(ctx.input.profile.region);

  const delta = fromFood && toFood
    ? costOfPortion(to, grams, { multiplier, override: ctx.overrides[to] }).value -
      costOfPortion(from, grams, { multiplier, override: ctx.overrides[from] }).value
    : 0;

  return {
    from,
    to,
    toName: toFood?.name ?? to,
    reason,
    costDelta: Math.round(delta),
  };
}

/** Allergen-safe alternative for a specific food. Used by the swap sheet. */
export function allergySafeAlternatives(
  input: MealPlanInput,
  from: FoodKey,
): readonly FoodSwap[] {
  const food = getFood(from);
  if (!food) return [];
  const declared = new Set<string>([from, ...food.allergens]);

  const allowed = FOODS.filter(
    (f) =>
      f.key !== from &&
      (f.seasons.includes('all-year') || f.seasons.includes(input.season)) &&
      !f.allergens.some((a) => declared.has(a)),
  );

  // Deliberately not restricted to the same category: the allergen-free option
  // for milk or wheat usually lives in a different family entirely, and an
  // empty swap sheet is worse than an unusual one.
  const ranked = rankSubstitutes(from, {
    season: input.season,
    region: input.profile.region,
    priceMultiplier: regionMultiplier(input.profile.region),
    dietAllowed: new Set(allowed.map((f) => f.key)),
  });

  return ranked.slice(0, 3).map((c) => {
    const grams = food.defaultPortion.grams;
    const delta =
      costOfPortion(c.key, grams, { multiplier: regionMultiplier(input.profile.region) }).value -
      costOfPortion(from, grams, { multiplier: regionMultiplier(input.profile.region) }).value;
    return {
      from,
      to: c.key,
      toName: c.name,
      reason: `does not contain ${[from, ...food.allergens].join(' or ')} — ${c.reason}`,
      costDelta: Math.round(delta),
    };
  });
}

// ---------------------------------------------------------------------------
// Skip resolution — never a dead end, always a food decision
// ---------------------------------------------------------------------------

export interface SkipInput {
  readonly plan: MealPlanInput;
  readonly slot: MealSlot;
  readonly filter?: DietFilter;
}

export interface SkipOption {
  readonly headline: string;
  readonly detail: string;
  readonly swaps: readonly FoodSwap[];
  readonly minutesToPrepare: number;
  readonly costDelta: number;
}

export function skipOptionsFor(slot: MealSlot, plan: MealPlanInput): readonly SkipOption[] {
  const multiplier = regionMultiplier(plan.profile.region);
  const filter = dietFilter(plan.diet);

  const proteinFor = (pool: readonly FoodKey[]): FoodKey | null =>
    cheapestAllowed(pool, {
      multiplier,
      filter,
      season: plan.season,
      overrides: plan.priceOverrides,
    });

  switch (slot) {
    case 'breakfast': {
      const out: SkipOption[] = [];
      const alt = proteinFor(['egg', 'chana', 'dal-mix', 'soy-chunks']);
      if (alt) {
        out.push({
          headline: alt === 'sattu' ? 'Sattu drink instead' : `Swap in ${getFood(alt)?.name}`,
          detail: `Replace the usual protein with ${getFood(alt)?.name?.toLowerCase()} — same meal, different protein.`,
          swaps: [{ from: 'egg', to: alt, toName: getFood(alt)?.name ?? alt, reason: 'closest available protein', costDelta: 0 }],
          minutesToPrepare: 8,
          costDelta: 0,
        });
      }
      if (isAllowed(getFood('sattu')!, filter)) {
        out.push({
          headline: 'Sattu drink',
          detail: '40–50 g sattu mixed with 300–400 ml water, a pinch of salt and roasted cumin. No cooking.',
          swaps: [],
          minutesToPrepare: 5,
          costDelta: 0,
        });
      }
      const drink = isAllowed(getFood('milk')!, filter) ? 'a glass of milk' : 'a handful of peanuts';
      const drinkOk = drink !== 'a handful of peanuts' || isAllowed(getFood('peanut')!, filter);
      out.push({
        headline: drinkOk ? `Just fruit and ${drink}` : 'Just fruit',
        detail: `Two bananas or a guava${drinkOk ? ` with ${drink}` : ''}. Perfectly fine as a lighter breakfast.`,
        swaps: [],
        minutesToPrepare: 2,
        costDelta: -10,
      });
      return out;
    }
    case 'lunch':
    case 'dinner': {
      const out: SkipOption[] = [];
      const main = proteinFor(['dal-mix', 'chana-dal', 'moong-dal', 'chana', 'soy-chunks']);
      if (main) {
        out.push({
          headline: `${getFood(main)?.name} and rotis`,
          detail: 'Skip rice instead — two or three rotis with dal and whatever vegetables you have. You lose almost nothing.',
          swaps: [{ from: 'rice', to: 'roti' as FoodKey, toName: 'Rotis', reason: 'uses what is already in the kitchen', costDelta: -6 }],
          minutesToPrepare: 20,
          costDelta: -6,
        });
      }
      const vegOnly = proteinFor(['dal-mix', 'chana-dal', 'toor-dal']);
      if (vegOnly) {
        out.push({
          headline: `Only ${getFood(vegOnly)?.name} and vegetables`,
          detail: 'One bowl of dal with a cooked vegetable is a complete, filling meal on its own.',
          swaps: [],
          minutesToPrepare: 20,
          costDelta: -12,
        });
      }
      out.push({
        headline: 'Leftovers from an earlier meal',
        detail: 'Reheat yesterday\'s dal or sabzi with a roti. Cooking once and eating twice is the cheapest way to do this.',
        swaps: [],
        minutesToPrepare: 10,
        costDelta: -18,
      });
      return out;
    }
    case 'snack':
      return [
        {
          headline: 'Just water and a fruit',
          detail: 'A piece of fruit with water is a fine snack. Not every gap between meals needs food.',
          swaps: [],
          minutesToPrepare: 1,
          costDelta: -8,
        },
        {
          headline: 'A handful of roasted chana',
          detail: 'About 30 g. Keep a small tin at your desk so it is there when you do not feel like cooking.',
          swaps: [],
          minutesToPrepare: 0,
          costDelta: 0,
        },
      ];
    case 'fruit':
      return [
        {
          headline: 'Save it for later in the day',
          detail: 'Move this fruit to your evening snack instead of dropping it entirely.',
          swaps: [],
          minutesToPrepare: 0,
          costDelta: 0,
        },
        {
          headline: 'Skip it, no problem',
          detail: 'You will still get fruit at another point today. Hydration matters more here.',
          swaps: [],
          minutesToPrepare: 0,
          costDelta: 0,
        },
      ];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// Profile hashing (snapshot invalidation)
// ---------------------------------------------------------------------------

/**
 * Identity of the inputs that produced a plan.
 *
 * The diet is folded in deliberately: a vegetarian and an egg-vegetarian with the
 * same body and schedule must not share a hash, or a stored day would be treated
 * as still valid after someone switches diet — and the plan would never update.
 * Everything here changes portions or food choice; nothing purely cosmetic does,
 * so cosmetic edits do not needlessly invalidate a day.
 */
export function profileHash(profile: Profile, diet?: DietPreference): string {
  const s = profile.schedule;
  const raw = [
    profile.weightKg, profile.heightCm, profile.age, profile.sex, profile.goal,
    profile.activityLevel, profile.region, profile.schedule.workPattern,
    s.wakeMinute, s.breakfastMinute, s.lunchMinute, s.dinnerMinute, s.sleepMinute,
    s.exerciseMinute, s.snackMinute, s.fruitMinute,
    diet?.dietType ?? '',
    [...(diet?.allergies ?? [])].sort().join(','),
    [...(diet?.dislikes ?? [])].sort().join(','),
    [...(diet?.neverAgain ?? [])].sort().join(','),
  ].join('|');
  let h = 0;
  for (let i = 0; i < raw.length; i += 1) {
    h = (h * 31 + raw.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

/** Useful for tests and the food-picker UI. */
export const FOOD_DB_SIZE = FOODS.length;

/**
 * Identity of everything that shapes a stored day: the person, plus the money, prices
 * and one-day exclusions. Without the budget in here, changing it left the archived
 * plan at the old one. The pantry is left out on purpose, so ticking a grocery item
 * as bought does not count as a new plan.
 */
function planHash(input: MealPlanInput): string {
  const context = [
    ENGINE_VERSION,
    input.dailyBudget,
    JSON.stringify(Object.entries(input.priceOverrides).sort(([a], [b]) => a.localeCompare(b))),
    [...(input.dayPreference?.excluded ?? [])].sort().join(','),
    JSON.stringify(input.dayPreference?.pinned ?? {}),
  ].join('|');
  let h = 0;
  for (let i = 0; i < context.length; i += 1) h = (h * 31 + context.charCodeAt(i)) >>> 0;
  return `${profileHash(input.profile, input.diet)}-${h.toString(36)}`;
}

/** Bump when the same inputs start producing a different plan. */
const ENGINE_VERSION = 3;

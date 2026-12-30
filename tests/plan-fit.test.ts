import { describe, expect, it } from 'vitest';
import { previewDay } from '@/lib/domain/preview';
import { buildUpcoming } from '@/lib/domain/week';
import { buildWeeklyGrocery, freshPantry } from '@/lib/domain/grocery';
import { fitPortions, type FitItem } from '@/lib/domain/portionFit';
import { ALLERGY_OPTIONS, dietAllowsFood } from '@/lib/domain/diet';
import { getFood } from '@/lib/domain/data/foods';
import { migrate, blankState } from '@/lib/domain/state';
import type { DayInputs, DayResult } from '@/lib/domain/pipeline';
import type { DietType, FoodKey } from '@/lib/domain/types/index';
import { ctxAt, makeDiet, makeHealth, makeProfile, makeSettings, type ProfileOverrides } from './fixtures';

const DAYS = ['12', '13', '14', '15', '16', '17', '18'].map((d) => `2026-01-${d}`);
const at = (date: string) => ctxAt(`${date}T06:00:00.000Z`);

interface Person {
  readonly profile?: ProfileOverrides;
  readonly diet?: Parameters<typeof makeDiet>[0];
  readonly budget: number;
}

function inputs(person: Person, extra: Partial<DayInputs> = {}): DayInputs {
  return {
    profile: makeProfile(person.profile),
    diet: makeDiet(person.diet),
    health: makeHealth(),
    settings: makeSettings({ dailyBudget: person.budget }),
    pantry: [],
    priceOverrides: {},
    hydration: [],
    workouts: [],
    sleep: [],
    skips: [],
    doneEventIds: new Set(),
    snoozed: new Map(),
    streak: 0,
    isRestDay: false,
    history: [],
    availability: {},
    writtenAt: '',
    ...extra,
  };
}

const week = (person: Person, extra: Partial<DayInputs> = {}): readonly DayResult[] =>
  buildUpcoming(
    DAYS.map((date) => ({ date, ctx: at(date) })),
    () => inputs(person, extra),
  );

const foodsOf = (day: DayResult): FoodKey[] => day.plan.meals.flatMap((m) => m.ingredients.map((i) => i.foodKey));
const cost = (days: readonly DayResult[]): number => days.reduce((s, d) => s + d.plan.totalCost.value, 0);

const BODIES: Record<string, ProfileOverrides> = {
  'small, sedentary, losing fat': { weightKg: 45, heightCm: 150, sex: 'female', activityLevel: 'sedentary', goal: 'lose-fat' },
  'medium, moderate, building muscle': { weightKg: 75, heightCm: 175, sex: 'male', activityLevel: 'moderate', goal: 'build-muscle' },
  'large, very active, gaining': { weightKg: 95, heightCm: 185, sex: 'male', activityLevel: 'very-active', goal: 'gain-weight' },
  'heavy, sedentary, losing fat': { weightKg: 90, heightCm: 170, sex: 'male', activityLevel: 'sedentary', goal: 'lose-fat' },
};
const DIETS: readonly DietType[] = ['vegetarian', 'egg-vegetarian', 'non-vegetarian', 'vegan', 'jain'];

describe('the plan fits the person', () => {
  for (const [name, profile] of Object.entries(BODIES)) {
    for (const dietType of DIETS) {
      it(`${name}, ${dietType}: meets targets inside ₹200`, () => {
        for (const day of week({ profile, diet: { dietType }, budget: 200 })) {
          const n = day.plan.nutrition;
          expect(n.actualCalories / n.targetCalories).toBeGreaterThan(0.88);
          expect(n.actualCalories / n.targetCalories).toBeLessThan(1.1);
          expect(n.actualProtein / n.targetProtein).toBeGreaterThan(0.88);
          expect(day.plan.totalCost.value).toBeLessThanOrEqual(200 * 1.05);
          for (const key of foodsOf(day)) expect(dietAllowsFood(dietType, getFood(key)!)).toBe(true);
        }
      });
    }
  }

  it('gives a bigger appetite more grain, not only more of everything', () => {
    const grain = (p: ProfileOverrides): number =>
      previewDay(inputs({ profile: p, budget: 200 }), at('2026-01-14'))
        .plan.meals.flatMap((m) => m.ingredients)
        .filter((i) => getFood(i.foodKey)?.category === 'staple')
        .reduce((s, i) => s + i.nutrition.calories, 0);
    expect(grain(BODIES['large, very active, gaining']!)).toBeGreaterThan(grain(BODIES['small, sedentary, losing fat']!) * 2);
  });

  it('does not cut calories for someone under 18, and says why', () => {
    const teen = previewDay(inputs({ profile: { age: 15, goal: 'lose-fat' }, budget: 150 }), at('2026-01-14'));
    expect(teen.targets.guardNote).toBeTruthy();
  });
});

describe('the plan fits the budget', () => {
  it('stays at a tight budget and names the budget that would cover it', () => {
    const person = { profile: BODIES['large, very active, gaining'], budget: 50 };
    for (const day of week(person)) {
      expect(day.plan.totalCost.value).toBeLessThanOrEqual(50 * 1.05);
      const suggested = day.plan.nutrition.suggestedBudget;
      expect(suggested).not.toBeNull();
      expect(suggested!).toBeGreaterThan(50);
    }
  });

  it('the suggested budget really does cover the day', () => {
    const profile = BODIES['medium, moderate, building muscle'];
    const tight = previewDay(inputs({ profile, budget: 50 }), at('2026-01-14'));
    const better = previewDay(inputs({ profile, budget: tight.plan.nutrition.suggestedBudget! }), at('2026-01-14'));
    expect(better.plan.nutrition.calorieRatio).toBeGreaterThan(0.9);
    expect(better.plan.nutrition.proteinRatio).toBeGreaterThan(0.85);
  });

  it('does not ask for more money when there is enough', () => {
    for (const day of week({ budget: 200 })) expect(day.plan.nutrition.suggestedBudget).toBeNull();
  });

  it('uses a bigger budget on better food', () => {
    const profile = BODIES['medium, moderate, building muscle'];
    expect(cost(week({ profile, budget: 400 }))).toBeGreaterThan(cost(week({ profile, budget: 100 })) * 1.2);
  });

  it("follows the user's own prices", () => {
    const day = previewDay(inputs({ budget: 150 }), at('2026-01-14'));
    const key = day.plan.meals.find((m) => m.slot === 'lunch')!.ingredients[0]!.foodKey;
    const price = getFood(key)!.price.typicalPrice;
    const run = (extra: Partial<DayInputs>) => cost(week({ budget: 150 }, extra));
    expect(run({ priceOverrides: { [key]: price * 3 } })).toBeGreaterThan(run({}));
  });
});

describe('allergies and exclusions', () => {
  for (const option of ALLERGY_OPTIONS) {
    it(`never serves ${option.label}, and still feeds the person`, () => {
      const blocked = new Set(option.keys.flatMap((k) => getFood(k)?.allergens ?? []));
      for (const day of week({ diet: { dietType: 'vegetarian', allergies: [...option.keys] }, budget: 150 })) {
        for (const key of foodsOf(day)) {
          expect(option.keys).not.toContain(key);
          for (const tag of getFood(key)!.allergens) expect(blocked.has(tag)).toBe(false);
        }
        expect(day.plan.nutrition.calorieRatio).toBeGreaterThan(0.85);
        expect(day.plan.nutrition.proteinRatio).toBeGreaterThan(0.85);
      }
    });
  }

  it('leaves out a food swapped for the day', () => {
    const before = previewDay(inputs({ budget: 150 }), at('2026-01-14'));
    const key = before.plan.meals.find((m) => m.slot === 'dinner')!.ingredients[0]!.foodKey;
    const after = week({ budget: 150 }, { dayPreference: { locked: false, pinned: {}, excluded: [key] } })[0]!;
    expect(foodsOf(after)).not.toContain(key);
  });

  it('buying today’s food does not change today’s menu', () => {
    const base = inputs({ budget: 150 });
    const menu = previewDay(base, at('2026-01-14'));
    const bought = buildUpcoming([{ date: '2026-01-14', ctx: at('2026-01-14') }], () => ({
      ...base,
      pantry: foodsOf(menu),
      planningPantry: [],
    }))[0]!;
    expect(foodsOf(bought)).toEqual(foodsOf(menu));
    expect(bought.snapshot.grocery.every((i) => i.owned)).toBe(true);
  });
});

describe('the week', () => {
  it('never repeats a lunch and dinner pair on consecutive days', () => {
    const days = week({ budget: 150 });
    const pair = (d: DayResult): string =>
      d.plan.meals.filter((m) => m.slot === 'lunch' || m.slot === 'dinner').map((m) => m.subtitle).join('|');
    for (let i = 1; i < days.length; i += 1) expect(pair(days[i]!)).not.toBe(pair(days[i - 1]!));
  });

  it('shops for dry pulses, not their cooked weight, and costs what the days cost', () => {
    const days = week({ budget: 150 });
    const list = buildWeeklyGrocery({
      mealsByDay: days.map((d) => d.plan.meals),
      fromDay: DAYS[0]!,
      toDay: DAYS[6]!,
      region: 'bihar',
      season: days[0]!.season,
      pantry: [],
      overrides: {},
      dailyBudget: 150,
    });
    const cooked = days.flatMap((d) => d.plan.meals.flatMap((m) => m.ingredients)).filter((i) => i.foodKey === 'dal-mix');
    const dry = list.groups.flatMap((g) => g.items).find((i) => i.foodKey === 'dal-mix')!;
    expect(dry.quantity.grams).toBeLessThan(cooked.reduce((s, i) => s + i.portion.grams, 0) / 2);
    expect(Math.abs(list.totalCost.value - cost(days)) / cost(days)).toBeLessThan(0.05);
  });

  it('forgets a perishable pantry tick but keeps a dry one', () => {
    const now = Date.parse('2026-01-14T06:00:00Z');
    const tick = { updatedAt: '2026-01-05T06:00:00Z' };
    expect(freshPantry({ spinach: tick, 'dal-mix': tick }, now)).toEqual(['dal-mix']);
  });
});

describe('fitPortions', () => {
  const item = (over: Partial<FitItem>): FitItem => ({
    natural: 100, min: 50, max: 300, step: 10, droppable: false, hold: 0.05,
    kcalPerGram: 1.3, proteinPerGram: 0.03, fatPerGram: 0, fiberPerGram: 0.01, costPerGram: 0.02,
    ...over,
  });

  it('respects limits even when the target cannot be reached', () => {
    const { grams } = fitPortions([item({}), item({ droppable: true })], { calories: 5000, protein: 300, fiber: 25, budget: 1000 });
    expect(grams).toEqual([300, 300]);
  });

  it('drops the optional food first when money runs out', () => {
    const { grams } = fitPortions([item({}), item({ droppable: true, costPerGram: 1 })], { calories: 260, protein: 6, fiber: 2, budget: 6 });
    expect(grams[1]).toBe(0);
    expect(grams[0]).toBeGreaterThan(0);
  });
});

describe('saved data', () => {
  it('keeps the new diet types through a reload', () => {
    for (const dietType of ['vegan', 'jain'] as const) {
      const saved = { ...blankState('2026-01-14'), diet: makeDiet({ dietType }) };
      expect(migrate(JSON.parse(JSON.stringify(saved))).diet.dietType).toBe(dietType);
    }
  });
});

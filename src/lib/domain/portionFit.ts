/**
 * Portion solver.
 *
 * The foods are already chosen; this decides how much of each. It used to be one
 * multiplier applied to everything, which could not work: a light eater hit the
 * minimum portions and was over-fed, a heavy one hit the cap and was under-fed, and
 * the budget was never consulted at all.
 *
 * Here every ingredient moves in kitchen-sized steps (one roti, one egg, half a bowl
 * of dal) between a sensible minimum and maximum, and the solver picks the step that
 * best closes the gap to calories, protein, fibre and budget together.
 *
 * Pure and deterministic: a bounded coordinate descent with a fixed visiting order.
 */

import type { Food, FoodKey } from './types/index';

export interface FitItem {
  /** Grams on the plate before fitting. The solver prefers staying near this. */
  readonly natural: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** May be removed entirely when money or calories are tight. */
  readonly droppable: boolean;
  /** How strongly to hold the natural portion. Vegetables hold, grains flex. */
  readonly hold: number;
  readonly kcalPerGram: number;
  readonly proteinPerGram: number;
  readonly fatPerGram: number;
  readonly fiberPerGram: number;
  readonly costPerGram: number;
}

export interface FitTargets {
  readonly calories: number;
  readonly protein: number;
  readonly fiber: number;
  readonly budget: number;
}

export interface FitResult {
  readonly grams: readonly number[];
  /** Lower is better. Lets the caller compare two different food choices. */
  readonly score: number;
}

// ---------------------------------------------------------------------------
// Sensible portion limits: [min, max, step] in grams on the plate
// ---------------------------------------------------------------------------

type Limit = readonly [min: number, max: number, step: number];

const LIMITS: Partial<Record<FoodKey, Limit>> = {
  rice: [90, 450, 30],
  roti: [40, 240, 40],
  idli: [80, 320, 40],
  bread: [40, 160, 40],
  poha: [30, 120, 10],
  ragi: [30, 100, 10],
  oats: [30, 100, 10],
  sattu: [30, 80, 10],
  besan: [30, 110, 10],
  'dal-mix': [100, 350, 25],
  'toor-dal': [100, 350, 25],
  'moong-dal': [100, 350, 25],
  'chana-dal': [100, 350, 25],
  chana: [80, 250, 20],
  rajma: [80, 250, 20],
  'soy-chunks': [40, 140, 10],
  sprouts: [50, 150, 10],
  egg: [50, 200, 50],
  chicken: [80, 220, 20],
  fish: [80, 220, 20],
  paneer: [40, 150, 10],
  tofu: [50, 200, 10],
  milk: [100, 400, 50],
  curd: [75, 300, 25],
  buttermilk: [100, 300, 50],
  peanut: [10, 50, 5],
  almond: [5, 30, 5],
  'chana-roasted': [20, 80, 5],
  amla: [30, 60, 30],
  onion: [20, 60, 10],
  tomato: [20, 100, 10],
  'mustard-oil': [5, 20, 5],
};

/** Portion limits for any food; produce falls back to rules for its category. */
export function portionLimit(food: Food): Limit {
  const known = LIMITS[food.key];
  if (known) return known;
  const base = food.defaultPortion.grams;
  if (food.category === 'fruit') {
    // Whole fruit moves by the piece; cut fruit by the half bowl.
    const whole = food.defaultPortion.unit === 'piece';
    return whole ? [base, base * 3, base] : [Math.round(base / 2), base * 2, Math.round(base / 2)];
  }
  if (food.category === 'vegetable') return [80, 300, 20];
  return [Math.max(5, Math.round(base / 2)), base * 2, Math.max(5, Math.round(base / 4))];
}

/** Snap to the food's own step, inside its limits. */
export function snapToLimit(food: Food, grams: number): number {
  const [min, max, step] = portionLimit(food);
  const snapped = min + Math.round((grams - min) / step) * step;
  return Math.max(min, Math.min(max, snapped));
}

// ---------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------

const MAX_ROUNDS = 240;
const EPSILON = 1e-6;

interface Totals {
  kcal: number;
  protein: number;
  fat: number;
  fiber: number;
  cost: number;
  drift: number;
}

function penalty(t: Totals, target: FitTargets): number {
  const energy = (t.kcal - target.calories) / Math.max(1, target.calories);
  const proteinShort = Math.max(0, 1 - t.protein / Math.max(1, target.protein));
  const proteinExcess = Math.max(0, t.protein / Math.max(1, target.protein) - 1.3);
  const fiberShort = Math.max(0, 1 - t.fiber / Math.max(1, target.fiber));
  // Going from little fibre to several times the target in a day is hard on the stomach.
  // The ceiling follows appetite (14 g per 1,000 kcal is the usual guide).
  const fiberGuide = Math.max(target.fiber, target.calories * 0.014, 1);
  const fiberExcess = Math.max(0, t.fiber / fiberGuide - 1.8);
  const fatShare = Math.max(0, (t.fat * 9) / Math.max(1, t.kcal) - 0.35);
  const over = Math.max(0, t.cost / Math.max(1, target.budget) - 1);

  return (
    60 * energy * energy +
    30 * proteinShort * proteinShort +
    8 * proteinExcess * proteinExcess +
    2 * fiberShort * fiberShort +
    4 * fiberExcess * fiberExcess +
    20 * fatShare * fatShare +
    // Money is a limit, not a preference: breaking it costs more than missing the rest.
    400 * over * over +
    25 * over +
    t.drift
  );
}

function driftOf(item: FitItem, grams: number): number {
  const d = (grams - item.natural) / Math.max(1, item.natural);
  return item.hold * d * d;
}

export function fitPortions(items: readonly FitItem[], target: FitTargets): FitResult {
  const grams = items.map((i) => i.natural);
  const totals: Totals = { kcal: 0, protein: 0, fat: 0, fiber: 0, cost: 0, drift: 0 };

  const shift = (t: Totals, index: number, next: number): Totals => {
    const item = items[index] as FitItem;
    const d = next - (grams[index] as number);
    return {
      kcal: t.kcal + d * item.kcalPerGram,
      protein: t.protein + d * item.proteinPerGram,
      fat: t.fat + d * item.fatPerGram,
      fiber: t.fiber + d * item.fiberPerGram,
      cost: t.cost + d * item.costPerGram,
      drift: t.drift - driftOf(item, grams[index] as number) + driftOf(item, next),
    };
  };

  let current = totals;
  items.forEach((item, i) => {
    const g = grams[i] as number;
    current = {
      kcal: current.kcal + g * item.kcalPerGram,
      protein: current.protein + g * item.proteinPerGram,
      fat: current.fat + g * item.fatPerGram,
      fiber: current.fiber + g * item.fiberPerGram,
      cost: current.cost + g * item.costPerGram,
      drift: 0,
    };
  });
  let best = penalty(current, target);

  /** The next portion one step up or down, or null at the end of the range. */
  const step = (index: number, direction: 1 | -1): number | null => {
    const item = items[index] as FitItem;
    const g = grams[index] as number;
    if (direction === 1) return g === 0 ? item.min : g + item.step <= item.max ? g + item.step : null;
    if (g === 0) return null;
    if (g - item.step >= item.min) return g - item.step;
    return item.droppable ? 0 : null;
  };

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    let move: { readonly changes: readonly (readonly [number, number])[]; readonly totals: Totals } | null = null;
    let moveScore = best - EPSILON;

    for (let i = 0; i < items.length; i += 1) {
      for (const direction of [1, -1] as const) {
        const next = step(i, direction);
        if (next === null) continue;
        const after = shift(current, i, next);
        const score = penalty(after, target);
        if (score < moveScore) {
          moveScore = score;
          move = { changes: [[i, next]], totals: after };
        }
      }
    }

    // Stuck on single steps: trade one food for another, e.g. less rice, more dal.
    if (!move) {
      for (let i = 0; i < items.length; i += 1) {
        const up = step(i, 1);
        if (up === null) continue;
        const raised = shift(current, i, up);
        for (let j = 0; j < items.length; j += 1) {
          if (j === i) continue;
          const down = step(j, -1);
          if (down === null) continue;
          const after = shift(raised, j, down);
          const score = penalty(after, target);
          if (score < moveScore) {
            moveScore = score;
            move = { changes: [[i, up], [j, down]], totals: after };
          }
        }
      }
    }

    if (!move) break;
    for (const [index, next] of move.changes) grams[index] = next;
    current = move.totals;
    best = moveScore;
  }

  return { grams, score: best };
}

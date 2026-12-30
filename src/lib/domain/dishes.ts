/**
 * What a plate is called.
 *
 * The engine works in ingredients; people cook dishes. "Gram flour + Whole wheat
 * roti" is a shopping list, "Besan chilla with roti" is breakfast.
 */

import type { Food, FoodKey, MealSlot, Portion } from './types/index';
import { getFood } from './data/foods';

const DISH: Partial<Record<FoodKey, string>> = {
  rice: 'Rice',
  roti: 'Roti',
  bread: 'Toast',
  idli: 'Idli',
  poha: 'Poha',
  ragi: 'Ragi porridge',
  oats: 'Oats porridge',
  sattu: 'Sattu drink',
  besan: 'Besan chilla',
  'dal-mix': 'Mixed dal',
  'toor-dal': 'Arhar dal',
  'moong-dal': 'Moong dal',
  'chana-dal': 'Chana dal',
  chana: 'Chole',
  rajma: 'Rajma',
  'soy-chunks': 'Soya chunk curry',
  sprouts: 'Sprouts chaat',
  egg: 'Boiled eggs',
  chicken: 'Chicken curry',
  fish: 'Fish curry',
  paneer: 'Paneer',
  tofu: 'Tofu bhurji',
  milk: 'Milk',
  curd: 'Curd',
  buttermilk: 'Chaas',
  peanut: 'Peanuts',
  almond: 'Almonds',
  'chana-roasted': 'Roasted chana',
  amla: 'Amla',
  'salad-plate': 'Salad',
  spinach: 'Palak sabzi',
  bathua: 'Bathua saag',
  methi: 'Methi sabzi',
  'bottle-gourd': 'Lauki sabzi',
  gourd: 'Karela / torai sabzi',
  bhindi: 'Bhindi sabzi',
  brinjal: 'Baingan sabzi',
  cauliflower: 'Gobi sabzi',
  cabbage: 'Patta gobi sabzi',
  pumpkin: 'Kaddu sabzi',
  potato: 'Aloo sabzi',
  peas: 'Matar sabzi',
  beans: 'Beans sabzi',
};

export function dishName(key: FoodKey, slot: MealSlot): string {
  if (slot === 'breakfast' && key === 'toor-dal') return 'Sambar';
  const known = DISH[key];
  if (known) return known;
  const food = getFood(key);
  if (!food) return key;
  // Bracketed glosses belong in the ingredient list, not in a dish title.
  const plain = food.name.replace(/\s*[(/].*$/, '');
  return food.category === 'vegetable' && slot !== 'breakfast' ? `${plain} sabzi` : plain;
}

export function dishTitle(keys: readonly FoodKey[], slot: MealSlot): string {
  return [...new Set(keys.map((k) => dishName(k, slot)))].join(' + ');
}

// ---------------------------------------------------------------------------
// Portion labels
// ---------------------------------------------------------------------------

function count(n: number): string {
  const whole = Math.floor(n);
  const half = n - whole >= 0.5 ? '½' : '';
  return whole === 0 ? half : `${whole}${half}`;
}

function plural(noun: string, unit: Portion['unit'], n: number): string {
  if (n <= 1) return noun;
  if (unit === 'cup') return noun.replace(/^(\S*\s)?(cup|bowl)\b/, '$1$2s');
  if (/(s|small|medium)$/.test(noun)) return noun;
  return noun.endsWith('potato') ? `${noun}es` : `${noun}s`;
}

/**
 * A label for exactly `grams`, in household units where the food has them. The old
 * labels kept saying "1 medium banana" however far the portion had been scaled.
 */
/** Cup weight where the usual serving is less than a cup. */
const CUP_GRAMS: Partial<Record<FoodKey, number>> = { chana: 170, rajma: 170 };

export function portionLabel(food: Food, grams: number): string {
  if (food.key === 'mustard-oil') return `${count(grams / 5)} tsp (${grams} g)`;
  const base = food.defaultPortion;
  if (base.unit === 'g' || base.unit === 'ml') return `${grams} ${base.unit}`;
  const match = /^(\d+)\s+(.+)$/.exec(base.label);
  if (!match) return `${grams} g`;
  const n = Math.max(0.5, Math.round(((Number(match[1]) * grams) / (CUP_GRAMS[food.key] ?? base.grams)) * 2) / 2);
  const noun = (match[2] ?? '').replace(/s$/, (s) => (n <= 1 && base.unit === 'piece' && !/pieces$/.test(match[2] ?? '') ? '' : s));
  const text = `${count(n)} ${plural(noun, base.unit, n)}`;
  // Counting words are exact for rotis, eggs and idlis; everything else also gets grams.
  return food.key === 'roti' || food.key === 'egg' || food.key === 'idli' ? text : `${text} · ${grams} g`;
}

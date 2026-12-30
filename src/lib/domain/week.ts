/**
 * The next seven days, planned as one week.
 *
 * Each day used to be built on its own from recorded history, which for a future day
 * has a hole in it: nobody has eaten Thursday yet when Friday is planned. Feeding
 * each planned day into the next is what makes the week vary.
 */

import type { CalendarDay, EngineContext, MealHistoryEntry } from './types/index';
import { buildDay, type DayInputs, type DayResult } from './pipeline';
import { ROTATION_WINDOW_DAYS } from './rotation';

export function buildUpcoming(
  contexts: readonly { readonly date: CalendarDay; readonly ctx: EngineContext }[],
  inputsFor: (date: CalendarDay) => DayInputs,
): readonly DayResult[] {
  const out: DayResult[] = [];
  let planned: readonly MealHistoryEntry[] = [];

  for (const { date, ctx } of contexts) {
    const inputs = inputsFor(date);
    const plannedDates = new Set(planned.map((p) => p.date));
    const recorded = inputs.history.filter((h) => !plannedDates.has(h.date));
    const day = buildDay(
      { ...inputs, history: [...planned, ...recorded].slice(0, ROTATION_WINDOW_DAYS) },
      ctx,
    );
    out.push(day);
    planned = [
      {
        date: day.date,
        meals: Object.fromEntries(day.plan.meals.map((m) => [m.id, m.ingredients.map((i) => i.foodKey)])),
      },
      ...planned,
    ];
  }
  return out;
}

/**
 * One sample day for answers that are not saved yet, so the budget question can show
 * what that money really buys this person. Uses the real pipeline, not a rule of thumb.
 */

import type { DietPreference, EngineContext, HealthPreference, Profile, UserSettings } from './types/index';
import { buildDay, type DayResult } from './pipeline';

export function previewDay(
  answers: {
    readonly profile: Profile;
    readonly diet: DietPreference;
    readonly health: HealthPreference;
    readonly settings: UserSettings;
  },
  ctx: EngineContext,
): DayResult {
  return buildDay(
    {
      ...answers,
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
    },
    ctx,
  );
}

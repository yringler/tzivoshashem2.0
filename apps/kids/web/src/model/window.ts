/** The kids' window (current site week + KIDS_LIMITS.weeksBack before it) and day-navigation rules. Pure. */
import { weekStartFriday } from '@th/core/jdn';
import { KIDS_LIMITS, type Jdn, type KidsWindow } from '../contract.js';

/** Same rule as the server (contract KidsWindow); used before the server has answered and for queue hygiene. */
export function computeWindow(todayJdn: Jdn): KidsWindow {
  const current = weekStartFriday(todayJdn);
  const back = KIDS_LIMITS.weeksBack;
  return {
    startJdn: current - 7 * back,
    endJdn: todayJdn,
    currentWeekStartJdn: current,
    weekStartJdns: [current, current - 7, current - 14],
  };
}

/** A day the child may open: inside the window and not in the future. */
export function isSelectableDay(w: KidsWindow, jdn: Jdn): boolean {
  return jdn >= w.startJdn && jdn <= w.endJdn;
}

export function isWindowWeek(w: KidsWindow, weekStartJdn: Jdn): boolean {
  return w.weekStartJdns.includes(weekStartJdn);
}

/** Position of a week in the window: 0 = this week, 1 = last week, 2 = two weeks ago; -1 = outside. */
export function weekPosition(w: KidsWindow, weekStartJdn: Jdn): number {
  return w.weekStartJdns.indexOf(weekStartJdn);
}

export type StepResult = { ok: true; jdn: Jdn } | { ok: false; reason: 'not_yet' | 'thats_all' };

/** Move one day (or `delta` days). Never past today ("not yet"), never before the window ("that's all"). */
export function stepDay(w: KidsWindow, jdn: Jdn, delta: number): StepResult {
  const next = jdn + delta;
  if (next > w.endJdn) return { ok: false, reason: 'not_yet' };
  if (next < w.startJdn) return { ok: false, reason: 'thats_all' };
  return { ok: true, jdn: next };
}

/** Clamp a remembered day into the window (falls back to today). */
export function clampDay(w: KidsWindow, jdn: Jdn | null | undefined): Jdn {
  if (jdn == null || !isSelectableDay(w, jdn)) return w.endJdn;
  return jdn;
}

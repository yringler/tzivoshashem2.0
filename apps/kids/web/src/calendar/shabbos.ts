/**
 * Shabbos / Yom Tov lock (design §4.4, docs/KIDS_APP_PLAN.md §3.7). Pure: lockState(now, city).
 *
 * Locked from candle lighting (sunset − 18 min) on Friday or Erev Yom Tov until nightfall (tzeis, sun 8.5°
 * below the horizon) at the end, chaining Yom Tov into Shabbos and the second day of Yom Tov outside Israel.
 * With a default (time-zone) city the window is padded at each end. A courtesy display, not a halachic
 * safeguard: the server does not enforce it.
 */
import { HDate, HebrewCalendar, Location, Zmanim, flags } from '@hebcal/core';
import { jdnFromYmd, weekday } from '@th/core/jdn';
import { ymdIn } from '../clock.js';
import type { Jdn } from '../contract.js';
import type { City } from './cities.js';

export type LockState = { locked: false } | { locked: true; kind: 'shabbos' | 'yomtov'; until: Date };

export const DEFAULT_PAD_MINUTES = 30;
const CANDLE_MINUTES = 18;
const TZEIS_DEGREES = 8.5;
/** R.D. (hebcal's absolute day) = JDN − 1721425. */
const RD_OFFSET = 1_721_425;

export const hdateOfJdn = (jdn: Jdn): HDate => new HDate(jdn - RD_OFFSET);

interface RestDay {
  rest: boolean;
  yomtov: boolean;
}

function restDay(jdn: Jdn, il: boolean): RestDay {
  const evs = HebrewCalendar.getHolidaysOnDate(hdateOfJdn(jdn), il) ?? [];
  const yomtov = evs.some((e) => (e.getFlags() & flags.CHAG) !== 0);
  return { rest: yomtov || weekday(jdn) === 6, yomtov };
}

function location(city: City): Location {
  return new Location(city.lat, city.lon, city.il, city.tzid, city.name, city.il ? 'IL' : 'XX', undefined, city.elevation);
}

function times(loc: Location, jdn: Jdn): { candles: number; tzeis: number } | null {
  const z = new Zmanim(loc, hdateOfJdn(jdn), false);
  const sunset = z.sunset().getTime();
  const tzeis = z.tzeit(TZEIS_DEGREES).getTime();
  if (!Number.isFinite(sunset) || !Number.isFinite(tzeis)) return null;
  return { candles: sunset - CANDLE_MINUTES * 60_000, tzeis };
}

export function lockState(now: Date, city: City, padMinutes: number = DEFAULT_PAD_MINUTES): LockState {
  const pad = padMinutes * 60_000;
  const t = now.getTime();
  const { y, m, d } = ymdIn(t, city.tzid);
  const today = jdnFromYmd(y, m, d);
  const loc = location(city);

  const chainEnd = (first: Jdn): Date | null => {
    let last = first;
    while (restDay(last + 1, city.il).rest && last - first < 4) last++;
    const tt = times(loc, last);
    return tt ? new Date(tt.tzeis + pad) : null;
  };

  const r0 = restDay(today, city.il);
  if (r0.rest) {
    const tt = times(loc, today);
    if (tt && t < tt.tzeis + pad) {
      const until = chainEnd(today);
      if (until) return { locked: true, kind: r0.yomtov ? 'yomtov' : 'shabbos', until };
    }
  }
  const r1 = restDay(today + 1, city.il);
  if (r1.rest) {
    const tt = times(loc, today);
    if (tt && t >= tt.candles - pad) {
      const until = chainEnd(today + 1);
      if (until) return { locked: true, kind: r0.rest && r0.yomtov ? 'yomtov' : r1.yomtov ? 'yomtov' : 'shabbos', until };
    }
  }
  return { locked: false };
}

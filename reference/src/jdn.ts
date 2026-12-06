import type { Jdn } from './types.js';

/** JDN of 1970-01-01 (Unix epoch). */
const UNIX_EPOCH_JDN = 2_440_588;
const MS_PER_DAY = 86_400_000;

/** Calendar date (local Y/M/D, no time zone shifting) → JDN. */
export function jdnFromYmd(year: number, month1: number, day: number): Jdn {
  return Math.floor(Date.UTC(year, month1 - 1, day) / MS_PER_DAY) + UNIX_EPOCH_JDN;
}

/** JS Date → JDN of its *local* calendar date. */
export function jdnFromDate(d: Date): Jdn {
  return jdnFromYmd(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** JDN → UTC-midnight Date for that calendar date. */
export function dateFromJdn(jdn: Jdn): Date {
  return new Date((jdn - UNIX_EPOCH_JDN) * MS_PER_DAY);
}

/** Day of week, 0 = Sunday … 6 = Saturday. (JDN 0 was a Monday.) */
export function weekday(jdn: Jdn): number {
  return (jdn + 1) % 7;
}

/** The Friday that starts the site's mission week containing `jdn`. Weeks run Fri → Thu. */
export function weekStartFriday(jdn: Jdn): Jdn {
  const offset = (weekday(jdn) - 5 + 7) % 7; // days since Friday
  return jdn - offset;
}

/** Parse the header's data-date "YY-MM-DD" (e.g. "26-12-06"). */
export function jdnFromDataDate(s: string): Jdn | null {
  const m = /^(\d{2})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) return null;
  return jdnFromYmd(2000 + Number(m[1]), Number(m[2]), Number(m[3]));
}

export const DAY_LABELS = ['F', 'ש', 'S', 'M', 'T', 'W', 'T'] as const;

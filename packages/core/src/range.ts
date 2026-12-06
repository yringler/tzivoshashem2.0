import type { Jdn } from './types.js';

/**
 * A date-limited item (e.g. Chanukah) is writable once its range has started (as of today) and the
 * range overlaps the sheet's week. Judging by the *week* rather than only today lets a sheet that is
 * synced after the holiday ended still record it.
 */
export function isRangeActive(range: { start: Jdn; end: Jdn }, weekStartJdn: Jdn, todayJdn: Jdn): boolean {
  return range.start <= todayJdn && range.end >= weekStartJdn && range.start <= weekStartJdn + 6;
}

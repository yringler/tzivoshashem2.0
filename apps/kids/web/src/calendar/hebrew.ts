/** Day labels (design §4.3): the civil date in English and the Jewish date and parsha, transliterated. */
import { Locale, getSedra } from '@hebcal/core';
import { dateFromJdn, weekday } from '@th/core/jdn';
import type { Jdn } from '../contract.js';
import { hdateOfJdn } from './shabbos.js';

const enWeekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });
const enWeekdayShort = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
const enDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export const englishWeekday = (jdn: Jdn): string => enWeekday.format(dateFromJdn(jdn));
/** e.g. "Sun" (the day ribbon's chips). */
export const weekdayShort = (jdn: Jdn): string => enWeekdayShort.format(dateFromJdn(jdn));
const HE_WEEKDAY_LETTERS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'] as const;
const EN_WEEKDAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;
/** Hebrew day letter: א for Sunday … ו for Friday, ש for Shabbos. */
export const hebrewWeekdayLetter = (jdn: Jdn): string => HE_WEEKDAY_LETTERS[weekday(jdn)] ?? '';
/** First letter of the English weekday, e.g. "F" for Friday. */
export const englishWeekdayLetter = (jdn: Jdn): string => EN_WEEKDAY_LETTERS[weekday(jdn)] ?? '';
/** e.g. "Dec 6" */
export const englishDate = (jdn: Jdn): string => enDate.format(dateFromJdn(jdn));
/** Civil day of the month, e.g. 6. */
export const dayOfMonth = (jdn: Jdn): number => dateFromJdn(jdn).getUTCDate();

/** e.g. "26 Kislev" (the Jewish date of the civil day's daytime, Ashkenazi spelling). */
export function jewishDate(jdn: Jdn): string {
  const hd = hdateOfJdn(jdn);
  return `${hd.getDate()} ${Locale.gettext(hd.getMonthName(), 'ashkenazi')}`;
}

/** Strip nikud and teamim (for comparing the site's Hebrew text). */
export function stripNikud(s: string): string {
  return s.replace(/[֑-ׇ]/g, '');
}

/**
 * The parsha read on the Shabbos of a site week (Friday start), transliterated by @hebcal (e.g. "Vayeshev").
 * Yom Tov Shabbosim get hebcal's holiday reading name. Diaspora reading unless `il`.
 */
export function parshaOfWeek(weekStartJdn: Jdn, il = false): string | null {
  try {
    const hd = hdateOfJdn(weekStartJdn + 1);
    const r = getSedra(hd.getFullYear(), il).lookup(hd);
    if (!r.parsha.length) return null;
    return r.parsha.map((p) => Locale.gettext(p, 'ashkenazi')).join('-');
  } catch {
    return null;
  }
}

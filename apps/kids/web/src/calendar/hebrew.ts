/** Hebrew and English day labels (design §4.3). */
import { Locale, gematriya, getSedra } from '@hebcal/core';
import { dateFromJdn, weekday } from '@th/core/jdn';
import type { Jdn } from '../contract.js';
import { hdateOfJdn } from './shabbos.js';

/** Sunday … Saturday. */
const WEEKDAY_LETTERS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'] as const;
const WEEKDAY_NAMES_HE = ['יום ראשון', 'יום שני', 'יום שלישי', 'יום רביעי', 'יום חמישי', 'ערב שבת', 'שבת קודש'] as const;

export const weekdayLetter = (jdn: Jdn): string => WEEKDAY_LETTERS[weekday(jdn)] ?? '';
export const weekdayNameHe = (jdn: Jdn): string => WEEKDAY_NAMES_HE[weekday(jdn)] ?? '';

/** Day of the Hebrew month in letters, e.g. כ״ו. */
export function hebrewDayOfMonth(jdn: Jdn): string {
  return gematriya(hdateOfJdn(jdn).getDate());
}

/** e.g. כ״ו כסלו (the Hebrew date of the civil day's daytime). */
export function hebrewDate(jdn: Jdn): string {
  const hd = hdateOfJdn(jdn);
  return `${gematriya(hd.getDate())} ${Locale.gettext(hd.getMonthName(), 'he-x-NoNikud')}`;
}

const enWeekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });
const enDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export const englishWeekday = (jdn: Jdn): string => enWeekday.format(dateFromJdn(jdn));
/** e.g. "Dec 6" */
export const englishDate = (jdn: Jdn): string => enDate.format(dateFromJdn(jdn));

/** Parsha as the site gives it, without nikud for the label (the original is kept for the serif line). */
export function stripNikud(s: string): string {
  return s.replace(/[֑-ׇ]/g, '');
}

/**
 * The parsha read on the Shabbos of a site week (Friday start), from @hebcal: Hebrew (no nikud) and the English
 * transliteration. A fallback for weeks the site has not sent yet, and the English line next to the site's name.
 * Yom Tov Shabbosim get hebcal's holiday reading name. Diaspora reading unless `il`.
 */
export function parshaOfWeek(weekStartJdn: Jdn, il = false): { he: string; en: string } | null {
  try {
    const hd = hdateOfJdn(weekStartJdn + 1);
    const r = getSedra(hd.getFullYear(), il).lookup(hd);
    if (!r.parsha.length) return null;
    return { he: r.parsha.map((p) => Locale.gettext(p, 'he-x-NoNikud')).join('-'), en: r.parsha.join('-') };
  } catch {
    return null;
  }
}

/** e.g. כ״ג כסלו – כ״ט כסלו (a site week, Friday to Thursday). */
export function hebrewRange(weekStartJdn: Jdn): string {
  return `${hebrewDate(weekStartJdn)} – ${hebrewDate(weekStartJdn + 6)}`;
}

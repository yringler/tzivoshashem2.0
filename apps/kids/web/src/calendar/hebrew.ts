/** Hebrew and English day labels (design §4.3). */
import { Locale, gematriya } from '@hebcal/core';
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

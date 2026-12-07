import { describe, expect, test } from 'vitest';
import { DAY_LABELS, dateFromJdn, jdnFromDataDate, jdnFromDate, jdnFromYmd, weekStartFriday, weekday } from './jdn.js';

describe('jdn', () => {
  test('matches the site day IDs', () => {
    expect(jdnFromYmd(2026, 12, 6)).toBe(2461381);
    expect(jdnFromYmd(2026, 12, 4)).toBe(2461379);
    expect(jdnFromYmd(1970, 1, 1)).toBe(2440588);
    expect(jdnFromYmd(2000, 1, 1)).toBe(2451545); // standard astronomical JDN
  });

  test('handles month/year/leap boundaries', () => {
    expect(jdnFromYmd(2027, 1, 1) - jdnFromYmd(2026, 12, 31)).toBe(1);
    expect(jdnFromYmd(2028, 3, 1) - jdnFromYmd(2028, 2, 28)).toBe(2); // leap year
    expect(jdnFromYmd(2027, 3, 1) - jdnFromYmd(2027, 2, 28)).toBe(1);
  });

  test('dateFromJdn round-trips', () => {
    for (const j of [2440588, 2461379, 2461381, 2470000]) {
      const d = dateFromJdn(j);
      expect(jdnFromYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())).toBe(j);
    }
    expect(dateFromJdn(2461381).toISOString()).toBe('2026-12-06T00:00:00.000Z');
  });

  test('jdnFromDate uses the local calendar date, not UTC', () => {
    expect(jdnFromDate(new Date(2026, 11, 6, 0, 0, 1))).toBe(2461381);
    expect(jdnFromDate(new Date(2026, 11, 6, 23, 59, 59))).toBe(2461381);
  });

  test('weekday: 0=Sunday', () => {
    expect(weekday(2461381)).toBe(0); // Sun 2026-12-06
    expect(weekday(2461379)).toBe(5); // Fri
    expect(weekday(2461380)).toBe(6); // Shabbos
  });

  test('weekStartFriday maps every day of a Fri→Thu week to its Friday', () => {
    for (let i = 0; i < 7; i++) expect(weekStartFriday(2461379 + i)).toBe(2461379);
    expect(weekStartFriday(2461386)).toBe(2461386);
    expect(weekStartFriday(2461378)).toBe(2461372); // Thursday → previous Friday
  });

  test('jdnFromDataDate', () => {
    expect(jdnFromDataDate('26-12-06')).toBe(2461381);
    expect(jdnFromDataDate(' 26-12-06 ')).toBe(2461381);
    expect(jdnFromDataDate('2026-12-06')).toBeNull();
    expect(jdnFromDataDate('')).toBeNull();
  });

  test('DAY_LABELS has 7 Fri→Thu labels', () => {
    expect(DAY_LABELS).toHaveLength(7);
    expect(DAY_LABELS[1]).toBe('ש');
  });
});

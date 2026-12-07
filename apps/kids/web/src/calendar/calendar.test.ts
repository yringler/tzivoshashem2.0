import { describe, expect, it } from 'vitest';
import { cityForTz, padMinutesFor } from './cities.js';
import { dayOfMonth, englishDate, englishWeekday, englishWeekdayLetter, hebrewWeekdayLetter, jewishDate, parshaOfWeek, weekdayShort } from './hebrew.js';
import { lockState } from './shabbos.js';

const NY = cityForTz('America/New_York');
const JLM = cityForTz('Asia/Jerusalem');
const at = (iso: string) => new Date(iso);

describe('Day labels', () => {
  it('2026-12-06 is Sunday 26 Kislev', () => {
    expect(weekdayShort(2461381)).toBe('Sun');
    expect(weekdayShort(2461380)).toBe('Sat');
    expect(dayOfMonth(2461381)).toBe(6);
    expect(jewishDate(2461381)).toBe('26 Kislev');
    expect(englishWeekday(2461381)).toBe('Sunday');
    expect(englishDate(2461381)).toBe('Dec 6');
  });
  it('weekday letters', () => {
    // Friday 2461379 … Thursday 2461385
    const days = [2461379, 2461380, 2461381, 2461382, 2461383, 2461384, 2461385];
    expect(days.map(hebrewWeekdayLetter).join('')).toBe('ושאבגדה');
    expect(days.map(englishWeekdayLetter).join('')).toBe('FSSMTWT');
  });
  it('parsha in English', () => {
    expect(parshaOfWeek(2461379)).toBe('Vayeshev');
  });
});

describe('Shabbos / Yom Tov lock', () => {
  it('Friday 18:00 in New York is locked until after nightfall Saturday', () => {
    const s = lockState(at('2026-12-11T23:00:00Z'), NY); // 18:00 EST
    expect(s.locked).toBe(true);
    if (!s.locked) return;
    expect(s.kind).toBe('shabbos');
    // tzeis Sat 12 Dec ≈ 17:14 EST (+30 min pad)
    expect(s.until.getTime()).toBeGreaterThan(Date.parse('2026-12-12T22:30:00Z'));
    expect(s.until.getTime()).toBeLessThan(Date.parse('2026-12-12T23:15:00Z'));
  });

  it('Friday morning and Motzei Shabbos are unlocked', () => {
    expect(lockState(at('2026-12-11T15:00:00Z'), NY).locked).toBe(false);
    expect(lockState(at('2026-12-13T01:00:00Z'), NY).locked).toBe(false); // Sat 20:00 EST
  });

  it('the pad starts the lock 30 min before candle lighting', () => {
    // sunset Fri 11 Dec 2026 NY ≈ 16:28 EST → candles 16:10, padded 15:40
    expect(lockState(at('2026-12-11T20:50:00Z'), NY).locked).toBe(true); // 15:50
    expect(lockState(at('2026-12-11T20:30:00Z'), NY).locked).toBe(false); // 15:30
  });

  it('Yom Tov running into Shabbos (Pesach 5787: Thu 22 + Fri 23 Apr 2027 in the diaspora)', () => {
    const s = lockState(at('2027-04-21T23:30:00Z'), NY); // Erev Pesach 19:30 EDT
    expect(s.locked).toBe(true);
    if (!s.locked) return;
    expect(s.kind).toBe('yomtov');
    // chain: Thu YT I, Fri YT II, Sat Shabbos → ends Motzei Shabbos 24 Apr
    expect(s.until.toISOString().slice(0, 10)).toBe('2027-04-25');
    const fri = lockState(at('2027-04-23T16:00:00Z'), NY);
    expect(fri).toMatchObject({ locked: true, kind: 'yomtov' });
  });

  it('second day of Yom Tov: New York locked, Jerusalem not', () => {
    expect(lockState(at('2027-04-23T12:00:00Z'), NY).locked).toBe(true); // Fri 08:00 EDT, Pesach II
    expect(lockState(at('2027-04-23T07:00:00Z'), JLM).locked).toBe(false); // Fri 10:00 IDT, Chol Hamoed
    expect(lockState(at('2027-04-29T15:00:00Z'), NY).locked).toBe(true); // Pesach VIII
    expect(lockState(at('2027-04-29T09:00:00Z'), JLM).locked).toBe(false);
  });

  it('unknown zone falls back to its UTC offset', () => {
    const c = cityForTz('Etc/GMT+5', new Date('2026-12-06T00:00:00Z'));
    expect(c.lon).toBe(-75);
    expect(c.lat).toBeCloseTo(40.71, 1);
    expect(c.guessed).toBe(true);
    expect(cityForTz('Not/A_Zone').tzid).toBe('UTC');
  });

  it('a guessed zone uses its standard offset, not the DST one, and the southern hemisphere when DST is in January', () => {
    const summer = new Date('2026-07-11T12:00:00Z');
    // Etc zones have no DST; a DST zone guessed in July must still use standard time.
    const fake = cityForTz('America/Indiana/Knox', summer);
    expect(fake.name).toBe('Indianapolis');
    expect(fake.tzid).toBe('America/Indiana/Knox');
    const nz = cityForTz('Pacific/Chatham', new Date('2026-12-12T00:00:00Z'));
    expect(nz.guessed).toBe(true);
    expect(nz.lat).toBeLessThan(0);
    expect(nz.lon).toBeCloseTo(765 / 4, 0);
    expect(padMinutesFor(nz)).toBe(90);
    expect(padMinutesFor(NY)).toBe(30);
  });

  it('Indianapolis and Brisbane: the lock lasts past real nightfall', () => {
    const ind = cityForTz('America/Indiana/Indianapolis');
    const s = lockState(at('2026-07-12T01:00:00Z'), ind, padMinutesFor(ind)); // Sat 21:00 EDT, before tzeis ~21:50
    expect(s.locked).toBe(true);
    const bne = cityForTz('Australia/Brisbane');
    const b = lockState(at('2026-12-12T08:00:00Z'), bne, padMinutesFor(bne)); // Sat 18:00 AEST, before sunset ~18:40
    expect(b.locked).toBe(true);
  });
});

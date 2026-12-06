import { describe, expect, test } from 'vitest';
import { jdnFromIsoDate, resolveToday, todayJdnIn } from './today.js';

const NOW = new Date('2026-12-06T17:00:00Z'); // Sunday 12:00 in New York and 17:00 UTC; Monday 02:00 in Tokyo
const SUN = 2461381;
const h = (date?: string, tz?: string): Headers => {
  const out = new Headers();
  if (date !== undefined) out.set('X-Client-Date', date);
  if (tz !== undefined) out.set('X-Client-TZ', tz);
  return out;
};
const env = { TIMEZONE: 'America/New_York' };

describe('resolveToday', () => {
  test.each([
    ['client date matching its zone', h('2026-12-06', 'America/New_York'), NOW, { todayJdn: SUN, source: 'client' }],
    ['Tokyo device: already Monday there', h('2026-12-07', 'Asia/Tokyo'), NOW, { todayJdn: SUN + 1, source: 'client' }],
    ['device clock wrong for its zone → zone date', h('2026-12-09', 'America/New_York'), NOW, { todayJdn: SUN, source: 'timezone' }],
    ['zone but no date → zone date', h(undefined, 'Asia/Tokyo'), NOW, { todayJdn: SUN + 1, source: 'timezone' }],
    ['zone but garbage date → zone date', h('yesterday', 'Europe/London'), NOW, { todayJdn: SUN, source: 'timezone' }],
    ['no zone, date within a day of UTC', h('2026-12-05'), NOW, { todayJdn: SUN - 1, source: 'client' }],
    ['no zone, date +1 of UTC', h('2026-12-07'), NOW, { todayJdn: SUN + 1, source: 'client' }],
    ['no zone, date two days off → server default', h('2026-12-08'), NOW, { todayJdn: SUN, source: 'server_default' }],
    ['invalid zone is ignored', h('2026-12-06', 'Mars/Olympus'), NOW, { todayJdn: SUN, source: 'client' }],
    ['invalid zone and implausible date', h('2027-01-01', 'Not/AZone'), NOW, { todayJdn: SUN, source: 'server_default' }],
    ['impossible calendar date', h('2026-02-30'), NOW, { todayJdn: SUN, source: 'server_default' }],
    ['no headers', h(), NOW, { todayJdn: SUN, source: 'server_default' }],
    ['no headers, late Saturday night in New York (UTC is Sunday)', h(), new Date('2026-12-06T03:00:00Z'), { todayJdn: SUN - 1, source: 'server_default' }],
  ])('%s', (_name, headers, now, want) => {
    expect(resolveToday(headers, env, now)).toEqual(want);
  });

  test('falls back to America/New_York when TIMEZONE is unset', () => {
    expect(resolveToday(h(), {}, new Date('2026-12-06T03:00:00Z'))).toEqual({ todayJdn: SUN - 1, source: 'server_default' });
  });

  test('helpers', () => {
    expect(jdnFromIsoDate('2026-12-06')).toBe(SUN);
    expect(jdnFromIsoDate('2026-13-01')).toBeNull();
    expect(jdnFromIsoDate('2026-12-6')).toBeNull();
    expect(todayJdnIn('Pacific/Kiritimati', NOW)).toBe(SUN + 1);
  });
});

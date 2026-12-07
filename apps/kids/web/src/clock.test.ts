import { afterEach, describe, expect, it } from 'vitest';
import { isoFromYmd, localIsoDate, now, setDemoNow, ymdIn } from './clock.js';

describe('clock', () => {
  afterEach(() => setDemoNow(new Date().toISOString()));

  it('uses the demo offset', () => {
    setDemoNow('2026-12-06T17:00:00Z', Date.now());
    expect(Math.abs(now() - Date.parse('2026-12-06T17:00:00Z'))).toBeLessThan(1000);
  });

  it('computes the calendar date in a zone', () => {
    const t = Date.parse('2026-12-07T03:00:00Z');
    expect(ymdIn(t, 'America/New_York')).toEqual({ y: 2026, m: 12, d: 6 });
    expect(ymdIn(t, 'Asia/Jerusalem')).toEqual({ y: 2026, m: 12, d: 7 });
    expect(isoFromYmd({ y: 2026, m: 1, d: 5 })).toBe('2026-01-05');
    expect(localIsoDate(t)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('ignores an invalid zone', () => {
    expect(ymdIn(Date.parse('2026-12-06T12:00:00Z'), 'Not/AZone').y).toBe(2026);
  });
});

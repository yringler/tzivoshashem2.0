import { describe, expect, test } from 'vitest';
import { parseMissionPage } from './parseMissionPage.js';
import { isPesukim } from './missions.js';
import { missionPageHtml } from '@th/testing/samples';

describe('isPesukim', () => {
  test('matches both spellings and only 12 Pesukim missions', () => {
    expect(isPesukim({ section: 'Say the 12 Pesukim', name: 'Say the 12 Pessukim:' })).toBe(true);
    expect(isPesukim({ section: 'Learn the 12 Pesukim', name: 'Learn: Possuk Torah-Words' })).toBe(true);
    expect(isPesukim({ section: 'Say the 12 Pessukim', name: 'x' })).toBe(true);
    expect(isPesukim({ section: 'Davening like a Chayol', name: 'Daily Tehillim' })).toBe(false);
  });

  test('sample: exactly the Say row and the 36 Learn items', () => {
    const week = parseMissionPage(missionPageHtml(), 10001);
    const hits = week.missions.filter(isPesukim);
    expect(hits).toHaveLength(37);
    expect(hits.filter((m) => m.kind === 'daily')).toHaveLength(1);
  });
});

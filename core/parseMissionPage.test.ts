import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseMissionPage } from './parseMissionPage.js';

const html = readFileSync(new URL('../reference/samples/getMissionPage.response.html', import.meta.url), 'utf8');

describe('parseMissionPage (smoke)', () => {
  test('parses sample week', () => {
    const w = parseMissionPage(html, 10001);
    expect(w.weekStartJdn).toBe(2461379);
    expect(w.missions.filter((m) => m.kind === 'daily')).toHaveLength(24);
  });
});

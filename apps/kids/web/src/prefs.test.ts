import { describe, expect, it } from 'vitest';
import { assignColours, defaultPrefs, parsePrefs, pickerOrder } from './prefs.js';

describe('prefs', () => {
  it('parses defensively', () => {
    expect(parsePrefs(null)).toEqual(defaultPrefs());
    expect(parsePrefs('{"langMode":"xx","muted":"yes","childColours":{"1":3,"2":99}}')).toEqual({ ...defaultPrefs(), childColours: { '1': 3 } });
    expect(parsePrefs('nope')).toEqual(defaultPrefs());
  });
  it('colours by position, remembered, no clashes', () => {
    const p = { ...defaultPrefs(), childColours: { '20': 0 } };
    expect(assignColours(p, [10, 20, 30])).toEqual({ '10': 1, '20': 0, '30': 2 });
  });
  it('picker order: last child first', () => {
    const kids = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(pickerOrder(kids, 3).map((k) => k.id)).toEqual([3, 1, 2]);
    expect(pickerOrder(kids, 9).map((k) => k.id)).toEqual([1, 2, 3]);
  });
});

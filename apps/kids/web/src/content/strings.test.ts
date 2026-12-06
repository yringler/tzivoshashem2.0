import { describe, expect, it } from 'vitest';
import { S, numberWords } from './strings.js';

describe('numberWords', () => {
  it('English', () => {
    expect(numberWords(47, 'en')).toBe('forty-seven');
    expect(numberWords(11, 'en')).toBe('eleven');
    expect(numberWords(90, 'en')).toBe('ninety');
  });
  it('Hebrew', () => {
    expect(numberWords(47, 'he')).toBe('ארבעים ושבע');
    expect(numberWords(12, 'he')).toBe('שתים עשרה');
    expect(numberWords(30, 'he')).toBe('שלושים');
  });
  it('rejects out of range', () => {
    expect(() => numberWords(100, 'en')).toThrow();
  });
  it('every string has at least one language', () => {
    for (const [k, v] of Object.entries(S)) expect(v.he || v.en, k).toBeTruthy();
  });
});

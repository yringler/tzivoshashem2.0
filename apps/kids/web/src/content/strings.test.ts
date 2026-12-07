import { describe, expect, it } from 'vitest';
import { S, numberWords } from './strings.js';

describe('numberWords', () => {
  it('English', () => {
    expect(numberWords(47)).toBe('forty-seven');
    expect(numberWords(11)).toBe('eleven');
    expect(numberWords(90)).toBe('ninety');
  });
  it('rejects out of range', () => {
    expect(() => numberWords(100)).toThrow();
  });
  it('every UI string is English only (Hebrew belongs to mission names in the glossary)', () => {
    for (const [k, v] of Object.entries(S)) {
      expect(v.en, k).toBeTruthy();
      expect(v.he, k).toBe('');
    }
  });
});

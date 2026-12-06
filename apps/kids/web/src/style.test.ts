import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

describe('style.css', () => {
  it('uses logical properties only (no left/right in layout; design §5.3)', () => {
    const bad = css
      .split('\n')
      .map((l, i) => [i + 1, l] as const)
      .filter(([, l]) => /(^|[\s;{])(margin|padding|border)-(left|right)\b|(^|[\s;{])(left|right)\s*:|(float|clear|text-align)\s*:\s*(left|right)/.test(l));
    expect(bad).toEqual([]);
  });
  it('has the Hebrew label font variable and the three icon states', () => {
    expect(css).toMatch(/--font-he-label:/);
    for (const s of ['.icon--empty .f', '.icon--locked .f', '.icon--mirror']) expect(css).toContain(s);
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
  });
});

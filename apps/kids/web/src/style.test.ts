import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHILD_COLOURS } from './prefs.js';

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

  it('child-coloured buttons: ink text on the tinted child colour passes AA (4.5:1) for all 8 colours (§6.1)', () => {
    const mix = /--child-btn:\s*color-mix\(in srgb, var\(--child\) (\d+)%, white\)/.exec(css);
    expect(mix).not.toBeNull();
    const pct = Number(mix?.[1]) / 100;
    const primary = /\.big-btn--primary \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(primary).toMatch(/background: var\(--child-btn\)/);
    expect(primary).toMatch(/color: var\(--ink\)/);
    const ink = hex(/--ink: (#[0-9a-f]{6})/i.exec(css)?.[1] ?? '');
    for (const c of CHILD_COLOURS) {
      const bg = hex(c).map((v) => v * pct + 255 * (1 - pct)) as [number, number, number];
      expect(contrast(bg, ink), c).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('the English line on the gold done button and the yellow banner is ink, not muted', () => {
    expect(css).toMatch(/\.big-btn \.label__en,\s*\.banner \.label__en \{\s*color: var\(--ink\);/);
    const ink = hex(/--ink: (#[0-9a-f]{6})/i.exec(css)?.[1] ?? '');
    for (const bg of ['#ffc83d', '#ffe9a8']) {
      // at 85% opacity over the background
      const fg = ink.map((v, i) => v * 0.85 + (hex(bg)[i] ?? 0) * 0.15) as [number, number, number];
      expect(contrast(hex(bg), fg), bg).toBeGreaterThanOrEqual(4.5);
    }
  });
});

function hex(h: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h);
  if (!m) throw new Error(`bad colour ${h}`);
  return [parseInt(m[1] ?? '0', 16), parseInt(m[2] ?? '0', 16), parseInt(m[3] ?? '0', 16)];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

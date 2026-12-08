import { describe, expect, it } from 'vitest';
import type { LayoutCell } from '@th/core/layout';
import { closing } from './image.js';
import { readCell } from './readCells.js';
import { PageCanvas, makeRng } from './testing/synth.js';

const PX = 8;
const box = (x: number, y: number): LayoutCell => ({ kind: 'checkbox', page: 0, missionKey: 'k', rect: { x, y, w: 6.5, h: 6.5 } });

/** 60×30 mm of paper with printed box outlines; `shade(xMm)` multiplies the light. */
function sheet(shade: (xMm: number) => number, draw?: (c: PageCanvas) => void) {
  const c = new PageCanvas({ w: 60, h: 30 }, PX, 245);
  for (const x of [5, 15, 25, 35, 45]) c.strokeRect(box(x, 12).rect, 0.4, 140);
  draw?.(c);
  const rng = makeRng(1);
  const { width, data } = c.img;
  for (let i = 0; i < data.length; i++) {
    const v = data[i]! * shade((i % width) / PX) + rng.gauss() * 4;
    data[i] = Math.max(0, Math.min(255, Math.round(v)));
  }
  return c.img;
}

describe('readCell under uneven light', () => {
  it('a box that is just evenly darker (in shadow) reads empty, wherever the shadow edge falls', () => {
    // Sharp shadow edge at x = 29 mm, 55 % darker on the right: boxes on both sides and the
    // edge right next to the box at x = 25..31.5.
    const img = sheet((x) => (x < 29 ? 1 : 0.45));
    for (const x of [5, 15, 25, 35, 45]) {
      const r = readCell(img, box(x, 12), PX);
      expect(r.kind === 'checkbox' && r.decision, `box at ${x} fill=${r.fillRatio}`).toBe('empty');
    }
  });

  it('a box coloured in solid is still checked (the paper model sees past it)', () => {
    const img = sheet((x) => (x < 29 ? 1 : 0.45), (c) => {
      c.fillRect({ x: 4.5, y: 11.5, w: 7.5, h: 7.5 }, 110);
      c.fillRect({ x: 44.5, y: 11.5, w: 7.5, h: 7.5 }, 110);
    });
    for (const x of [5, 45]) {
      const r = readCell(img, box(x, 12), PX);
      expect(r.kind === 'checkbox' && r.decision, `box at ${x} fill=${r.fillRatio}`).toBe('checked');
    }
  });

  it('closing removes features narrower than the square and keeps a step edge', () => {
    const w = 40;
    const data = new Uint8Array(w).map((_, x) => (x < 20 ? 200 : 80));
    data[8] = 10; // a thin dark line in the lit part
    const out = closing({ width: w, height: 1, data }, 3).data;
    expect(out[8]).toBe(200);
    expect([...out.slice(15, 25)]).toEqual([...data.slice(15, 25)]);
  });
});

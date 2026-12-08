import { describe, expect, it } from 'vitest';
import type { LayoutCell } from '@th/core/layout';
import { closing } from './image.js';
import { paperModel, readCell, readCells } from './readCells.js';
import { PageCanvas, makeRng } from './testing/synth.js';

const PX = 8;
const box = (x: number, y: number): LayoutCell => ({ kind: 'checkbox', page: 0, missionKey: 'k', rect: { x, y, w: 6.5, h: 6.5 } });

/** 60×30 mm of paper with printed box outlines; `shade(xMm)` multiplies the light. */
function sheet(shade: (xMm: number) => number, draw?: (c: PageCanvas) => void, outlines = true) {
  const c = new PageCanvas({ w: 60, h: 30 }, PX, 245);
  if (outlines) for (const x of [5, 15, 25, 35, 45]) c.strokeRect(box(x, 12).rect, 0.4, 140);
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

describe('readCells registration', () => {
  it('finds boxes printed ~1 mm off their layout position and reads them as empty / checked', () => {
    // Layout says boxes at y = 12; the photo has them 0.9 mm right and 0.8 mm down (lens/curl).
    const cells: LayoutCell[] = [5, 15, 25, 35, 45].map((x) => ({ ...box(x, 12), dayIndex: x }));
    const img = sheet(() => 1, (c) => {
      for (const x of [5, 15, 25, 35, 45]) c.strokeRect({ x: x + 0.9, y: 12.8, w: 6.5, h: 6.5 }, 0.4, 140);
      c.polyline([{ x: 26.5, y: 16.5 }, { x: 28, y: 18 }, { x: 31, y: 14 }], 0.6, 90, makeRng(2));
    }, false);
    const layout = { v: 1, layoutHash: 'x', page: { w: 60, h: 30 }, pages: 1, qrRect: { x: 0, y: 0, w: 1, h: 1 }, cells, missions: [] } as never;
    const unregistered = readCells(img, layout, 0, PX, { register: false });
    expect(unregistered.some((r) => r.kind === 'checkbox' && r.decision !== 'empty' && r.dayIndex !== 25)).toBe(true);
    const r = readCells(img, layout, 0, PX, { paper: paperModel(img, PX) });
    expect(r.map((x) => (x.kind === 'checkbox' ? x.decision : ''))).toEqual(['empty', 'empty', 'checked', 'empty', 'empty']);
  });
});

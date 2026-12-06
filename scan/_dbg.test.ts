import { test } from 'vitest';
import { makeTestLayout, randomMarks, renderSheet, photograph } from './testing/synth.js';
import { scanPage } from './pipeline.js';
import { readCells } from './readCells.js';

test('dist', async () => {
  const layout = makeTestLayout('abc12345');
  const stats: Record<string, Record<string, number[]>> = {};
  for (let s = 0; s < 6; s++) {
    const marks = randomMarks(layout, 100 + s);
    const page = renderSheet({ layout, qr: { v: 1, c: 5, w: 2461379, h: 'abc12345' }, marks, seed: 200 + s });
    const ph = photograph(page, layout.page, { seed: 300 + s, pageHeightPx: 2000 + 200 * s, rotationDeg: -8 + 3 * s, keystone: 0.04 * (s % 3), jitter: 0.01, lightMin: 0.55, blur: 1 + (s % 2), noise: 6, rotate180: s % 2 === 1 });
    const res = await scanPage(ph.image, async () => layout);
    for (const dr of [0.15, 0.2, 0.25]) {
      const rd = readCells(res.rectified, layout, 0, 8, { darkRel: dr });
      rd.forEach((r, i) => { const k = marks.get(i) ?? 'none'; ((stats[dr] ??= {})[k] ??= []).push(r.fillRatio); });
    }
  }
  for (const [dr, st] of Object.entries(stats)) for (const [k, v] of Object.entries(st)) { v.sort((a, b) => a - b); console.log(dr, k.padEnd(10), 'n', v.length, 'min', v[0]!.toFixed(3), 'p10', v[Math.floor(v.length*0.1)]!.toFixed(3), 'max', v[v.length-1]!.toFixed(3)); }
});

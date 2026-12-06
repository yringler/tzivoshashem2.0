import { describe, expect, it } from 'vitest';
import { PAGE_LETTER, fiducialRect } from '../core/layout.js';
import { detectMarkers } from './aruco.js';
import { apply } from './homography.js';
import { makeGray, toGray } from './image.js';
import { PageCanvas, drawFiducials, photograph, type PhotoOptions } from './testing/synth.js';

function fiducialPage(): PageCanvas {
  const c = new PageCanvas(PAGE_LETTER, 8);
  drawFiducials(c);
  return c;
}

describe('ArUco DICT_4X4_50 detection', () => {
  const page = fiducialPage();

  const cases: (PhotoOptions & { name: string })[] = [
    { name: 'upright small', seed: 1, pageHeightPx: 1100 },
    { name: 'upright large', seed: 2, pageHeightPx: 3400, blur: 1, noise: 4 },
    { name: 'tilted 8° + keystone', seed: 3, pageHeightPx: 2400, rotationDeg: 8, keystone: 0.1, jitter: 0.015, lightMin: 0.55, blur: 1, noise: 6 },
    { name: 'tilted -7° upside-down', seed: 4, pageHeightPx: 2000, rotationDeg: -7, rotate180: true, keystone: 0.06, noise: 5 },
    { name: 'landscape (90°)', seed: 5, pageHeightPx: 2200, rotationDeg: 90, keystone: 0.05, noise: 5, blur: 1 },
    { name: 'rotated 233°', seed: 6, pageHeightPx: 1800, rotationDeg: 233, noise: 5 },
  ];

  for (const c of cases) {
    it(`finds all four markers with accurate corners: ${c.name}`, () => {
      const photo = photograph(page.img, PAGE_LETTER, c);
      const markers = detectMarkers(toGray(photo.image));
      expect(markers.map((m) => m.id)).toEqual([0, 1, 2, 3]);
      const pxPerMm = (c.pageHeightPx ?? 2600) / PAGE_LETTER.h;
      for (const m of markers) {
        const r = fiducialRect(m.id, PAGE_LETTER);
        const truth = [
          apply(photo.H, r.x, r.y),
          apply(photo.H, r.x + r.w, r.y),
          apply(photo.H, r.x + r.w, r.y + r.h),
          apply(photo.H, r.x, r.y + r.h),
        ];
        m.corners.forEach((p, k) => {
          const err = Math.hypot(p.x - truth[k]!.x, p.y - truth[k]!.y);
          // Within 0.25 mm (and typically far below a pixel).
          expect(err, `id ${m.id} corner ${k}`).toBeLessThan(Math.max(1.5, 0.25 * pxPerMm));
        });
      }
    });
  }

  it('returns nothing for a blank / textured image', () => {
    const g = makeGray(800, 600, 200);
    for (let i = 0; i < g.data.length; i++) g.data[i] = 180 + ((i * 7919) % 50);
    expect(detectMarkers(g)).toEqual([]);
  });

  it('reports only the markers that are visible', () => {
    const c = fiducialPage();
    const r = fiducialRect(2, PAGE_LETTER);
    // Wipe marker 2 (fillRect is darken-only, so paint paper directly).
    const s = c.pxPerMm;
    for (let y = Math.floor((r.y - 1) * s); y < (r.y + r.h + 1) * s; y++) {
      for (let x = Math.floor((r.x - 1) * s); x < (r.x + r.w + 1) * s; x++) c.img.data[y * c.img.width + x] = 245;
    }
    const photo = photograph(c.img, PAGE_LETTER, { seed: 9, pageHeightPx: 2000, rotationDeg: 3 });
    expect(detectMarkers(toGray(photo.image)).map((m) => m.id)).toEqual([0, 1, 3]);
  });
});

import { describe, expect, it } from 'vitest';
import { PAGE_LETTER, fiducialRect, type CellReading, type QrPayload, type SheetLayout } from '../core/layout.js';
import { layoutHash } from '../core/parseMissionPage.js';
import { buildLayout } from '../print/layout.js';
import { sampleWeek } from '../test/samples.js';
import { scanPage, scanPages } from './pipeline.js';
import { makeTestLayout, photograph, randomMarks, renderSheet, type MarkKind, type PhotoOptions } from './testing/synth.js';
import type { RgbaImage } from '../core/layout.js';

const CLEAR: readonly MarkKind[] = ['check', 'x', 'scribble'];

/** Assert every reading against the marks that were drawn. */
function checkReadings(layout: SheetLayout, page: number, marks: Map<number, MarkKind>, readings: CellReading[]): void {
  const cells = layout.cells.map((c, i) => ({ c, i })).filter(({ c }) => c.page === page);
  expect(readings).toHaveLength(cells.length);
  cells.forEach(({ c, i }, k) => {
    const r = readings[k]!;
    expect(r.missionKey).toBe(c.missionKey);
    expect(r.dayIndex).toBe(c.dayIndex);
    const mark = marks.get(i) ?? 'none';
    const label = `cell ${i} (${c.missionKey}/${c.dayIndex ?? '-'}) mark=${mark} fill=${r.fillRatio.toFixed(3)}`;
    if (r.kind === 'checkbox') {
      if (CLEAR.includes(mark)) expect(r.decision, label).toBe('checked');
      else if (mark === 'smallCheck') expect(r.decision, label).not.toBe('empty');
      else if (mark === 'dot') expect(r.decision, label).not.toBe('checked');
      else expect(r.decision, label).toBe('empty');
      expect(r.crop.width).toBeGreaterThan(0);
    } else {
      if (mark === 'digits') expect(r.blank, label).toBe(false);
      else if (mark === 'none') expect(r.blank, label).toBe(true);
    }
  });
}

function synthPhoto(layout: SheetLayout, qr: QrPayload, seed: number, photo: Omit<PhotoOptions, 'seed'>, page = 0) {
  const marks = randomMarks(layout, seed * 7 + 1, page);
  const raster = renderSheet({ layout, qr, marks, seed: seed * 7 + 2, page });
  const ph = photograph(raster, layout.page, { ...photo, seed: seed * 7 + 3 });
  return { marks, image: ph.image };
}

const resolverFor = (...layouts: SheetLayout[]) => async (h: string) => layouts.find((l) => l.layoutHash === h) ?? null;

describe('scanPage on synthetic phone photos (hand-made layout)', () => {
  const layout = makeTestLayout('5ca7f00dfeedbeef');
  const qr: QrPayload = { v: 1, c: 10001, w: 2461379, h: layout.layoutHash };

  const photos: Omit<PhotoOptions, 'seed'>[] = [
    { pageHeightPx: 2000, rotationDeg: 4, keystone: 0.05, jitter: 0.01, lightMin: 0.6, blur: 1, noise: 5 },
    { pageHeightPx: 3000, rotationDeg: -8, keystone: 0.09, jitter: 0.015, lightMin: 0.5, blur: 2, noise: 7 },
    { pageHeightPx: 2600, rotationDeg: 7, keystone: 0.07, jitter: 0.01, lightMin: 0.7, blur: 1, noise: 6, rotate180: true },
    { pageHeightPx: 2300, rotationDeg: -3, keystone: 0.02, lightMin: 0.55, blur: 1, noise: 8, rotate180: true },
  ];

  photos.forEach((p, n) => {
    it(`reads QR + every cell correctly: photo #${n + 1} (${p.pageHeightPx}px, ${p.rotationDeg}°${p.rotate180 ? ', upside down' : ''})`, async () => {
      const { marks, image } = synthPhoto(layout, qr, n + 1, p);
      const t0 = performance.now();
      const res = await scanPage(image, resolverFor(layout));
      const ms = performance.now() - t0;
      console.log(`scanPage ${image.width}x${image.height}: ${ms.toFixed(0)} ms; warnings=${JSON.stringify(res.warnings)}`);
      expect(res.qr).toEqual(qr);
      expect(res.layout.layoutHash).toBe(layout.layoutHash);
      expect(res.pxPerMm).toBe(8);
      expect(res.rectified.width).toBe(Math.round(PAGE_LETTER.w * 8));
      expect(res.warnings).toEqual([]);
      checkReadings(layout, 0, marks, res.readings);
    });
  });

  it('falls back to an affine fit (with a warning) when one fiducial is covered', async () => {
    const marks = randomMarks(layout, 77);
    const raster = renderSheet({ layout, qr, marks, seed: 78 });
    const r = fiducialRect(3, layout.page);
    const s = raster.width / layout.page.w;
    for (let y = Math.floor((r.y - 1) * s); y < (r.y + r.h + 1) * s; y++) {
      for (let x = Math.floor((r.x - 1) * s); x < (r.x + r.w + 1) * s; x++) raster.data[y * raster.width + x] = 110; // a thumb
    }
    const ph = photograph(raster, layout.page, { seed: 79, pageHeightPx: 2400, rotationDeg: 5, noise: 5, blur: 1 });
    const res = await scanPage(ph.image, resolverFor(layout));
    expect(res.warnings.join(' ')).toMatch(/only 3 of 4 fiducials/);
    checkReadings(layout, 0, marks, res.readings);
  });

  it('honours custom thresholds', async () => {
    const { image } = synthPhoto(layout, qr, 1, photos[0]!);
    const res = await scanPage(image, resolverFor(layout), { thresholds: { empty: 0.99, checked: 1, numberBlank: 0.99 } });
    for (const r of res.readings) {
      if (r.kind === 'checkbox') expect(['empty', 'review', 'checked']).toContain(r.decision);
      if (r.kind === 'checkbox' && r.fillRatio <= 0.99) expect(r.decision).toBe('empty');
      if (r.kind === 'number') expect(r.blank).toBe(true);
    }
  });

  it('scanPages scans several images and resolves each layout once', async () => {
    const a = synthPhoto(layout, qr, 11, { pageHeightPx: 2000, rotationDeg: 2, noise: 4 });
    const b = synthPhoto(layout, qr, 12, { pageHeightPx: 2000, rotationDeg: -2, noise: 4, rotate180: true });
    let calls = 0;
    const res = await scanPages([a.image, b.image], async (h) => {
      calls++;
      return h === layout.layoutHash ? layout : null;
    });
    expect(res).toHaveLength(2);
    expect(calls).toBe(1);
    checkReadings(layout, 0, a.marks, res[0]!.readings);
    checkReadings(layout, 0, b.marks, res[1]!.readings);
  });

  describe('errors', () => {
    it('no fiducials', async () => {
      const blank: RgbaImage = { width: 600, height: 800, data: new Uint8ClampedArray(600 * 800 * 4).fill(230) };
      await expect(scanPage(blank, resolverFor(layout))).rejects.toThrow('no fiducials found');
    });

    it('QR not readable', async () => {
      const raster = renderSheet({ layout, qr, marks: new Map(), seed: 5 });
      const q = layout.qrRect;
      const s = raster.width / layout.page.w;
      for (let y = Math.floor(q.y * s); y < (q.y + q.h) * s; y++) {
        for (let x = Math.floor(q.x * s); x < (q.x + q.w) * s; x++) raster.data[y * raster.width + x] = 245;
      }
      const ph = photograph(raster, layout.page, { seed: 6, pageHeightPx: 1800, noise: 3 });
      await expect(scanPage(ph.image, resolverFor(layout))).rejects.toThrow('QR not readable');
    });

    it('unknown layout', async () => {
      const { image } = synthPhoto(layout, qr, 21, { pageHeightPx: 1800, noise: 3 });
      await expect(scanPage(image, resolverFor())).rejects.toThrow(`unknown layout ${layout.layoutHash}`);
    });

    it('page index mismatch', async () => {
      const { image } = synthPhoto(layout, { ...qr, p: 3 }, 22, { pageHeightPx: 1800, noise: 3 });
      await expect(scanPage(image, resolverFor(layout))).rejects.toThrow(/page index mismatch/);
    });

    it('scanPages prefixes the failing image index', async () => {
      const ok = synthPhoto(layout, qr, 23, { pageHeightPx: 1800, noise: 3 });
      const blank: RgbaImage = { width: 600, height: 800, data: new Uint8ClampedArray(600 * 800 * 4).fill(230) };
      await expect(scanPages([ok.image, blank], resolverFor(layout))).rejects.toThrow('image 2: no fiducials found');
    });
  });
});

describe('scanPage with the real print layout (buildLayout of the sample week)', async () => {
  const week = sampleWeek();
  const hash = await layoutHash(week);
  const layout = buildLayout(week, hash);

  for (let page = 0; page < layout.pages; page++) {
    it(`reads page ${page + 1}/${layout.pages}`, async () => {
      const qr: QrPayload = { v: 1, c: week.childId, w: week.weekStartJdn, h: hash };
      if (layout.pages > 1) qr.p = page;
      const { marks, image } = synthPhoto(layout, qr, 31 + page, {
        pageHeightPx: 2800,
        rotationDeg: page % 2 ? -6 : 6,
        keystone: 0.07,
        jitter: 0.01,
        lightMin: 0.6,
        blur: 1,
        noise: 6,
        rotate180: page % 2 === 1,
      }, page);
      const res = await scanPage(image, resolverFor(layout));
      expect(res.qr).toEqual(qr);
      expect(res.layout).toBe(layout);
      checkReadings(layout, page, marks, res.readings);
      expect(res.readings.length).toBeGreaterThan(0);
    });
  }
});

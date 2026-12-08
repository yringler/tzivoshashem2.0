/**
 * End-to-end: the real printed sheet (print/ → Chromium) → pencil marks → simulated phone photo
 * (perspective, light, blur, noise, JPEG) → scanPage. Also the PDF path via decodeImageFile.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { fiducialRect, type QrPayload, type SheetLayout } from '@th/core/layout';
import { layoutHash } from '@th/core/parseMissionPage';
import type { MissionWeek } from '@th/core/types';
import { embeddedFontCss } from '@th/print/fonts-node';
import { renderSheetsHtml } from '@th/print/html';
import { buildLayout } from '@th/print/layout';
import { htmlToPdf, htmlToPng } from '@th/print/pdf';
import { sampleWeek } from '@th/testing/samples';
import { decodeImageBytes, decodeImageFile } from './decode-node.js';
import { toGray } from './image.js';
import { scanPage, scanPages } from './pipeline.js';
import { PageCanvas, drawMark, makeRng, photograph, randomMarks, type PhotoOptions } from './testing/synth.js';

const hasPdftoppm = ((): boolean => {
  try {
    execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('end-to-end with the real printed sheet', () => {
  let week: MissionWeek;
  let layout: SheetLayout;
  let html: string;
  const resolve = async (h: string): Promise<SheetLayout | null> => (h === layout.layoutHash ? layout : null);

  beforeAll(async () => {
    week = sampleWeek();
    layout = buildLayout(week, await layoutHash(week));
    html = await renderSheetsHtml([{ week, child: { first: 'Yosef', last: 'K', firstHe: 'יוסף', lastHe: 'ק' }, layout }], {
      fontCss: embeddedFontCss(),
    });
  }, 120_000);

  it('reads pencil marks from a JPEG "photo" of every printed page', async () => {
    for (let page = 0; page < layout.pages; page++) {
      const png = await htmlToPng(html, page, 254); // 10 px/mm
      const [rgba] = await decodeImageBytes(new Uint8Array(png));
      const canvas = PageCanvas.fromImage(toGray(rgba!), layout.page);
      const marks = randomMarks(layout, 500 + page, page);
      const rng = makeRng(600 + page);
      layout.cells.forEach((cell, i) => {
        if (cell.page === page) drawMark(canvas, cell, marks.get(i) ?? 'none', rng);
      });
      const photo = photograph(canvas.img, layout.page, {
        seed: 700 + page,
        pageHeightPx: 3000,
        rotationDeg: page % 2 ? 5 : -6,
        keystone: 0.07,
        jitter: 0.01,
        lightMin: 0.6,
        blur: 1,
        noise: 5,
        rotate180: page % 2 === 1,
      });
      // Through a real JPEG round trip (q=85) like a phone would produce.
      const jpg = new Uint8Array(jpeg.encode({ width: photo.image.width, height: photo.image.height, data: photo.image.data }, 85).data);
      const [decoded] = await decodeImageBytes(jpg);
      const t0 = performance.now();
      const res = await scanPage(decoded!, resolve);
      console.log(`e2e page ${page + 1}: ${decoded!.width}x${decoded!.height} scanned in ${(performance.now() - t0).toFixed(0)} ms`);

      const expectedQr: QrPayload = { v: 1, c: week.childId, w: week.weekStartJdn, h: layout.layoutHash };
      if (layout.pages > 1) expectedQr.p = page;
      expect(res.qr).toEqual(expectedQr);
      expect(res.warnings).toEqual([]);
      const cells = layout.cells.map((c, i) => ({ c, i })).filter(({ c }) => c.page === page);
      expect(res.readings).toHaveLength(cells.length);
      cells.forEach(({ i }, k) => {
        const r = res.readings[k]!;
        const mark = marks.get(i) ?? 'none';
        const label = `page ${page} cell ${i} ${r.missionKey}/${r.dayIndex ?? '-'} mark=${mark} fill=${r.fillRatio.toFixed(3)}`;
        if (r.kind === 'checkbox') {
          if (mark === 'check' || mark === 'x' || mark === 'scribble') expect(r.decision, label).toBe('checked');
          else if (mark === 'smallCheck') expect(r.decision, label).not.toBe('empty');
          else if (mark === 'dot') expect(r.decision, label).not.toBe('checked');
          else expect(r.decision, label).toBe('empty');
        } else if (mark === 'digits') expect(r.blank, label).toBe(false);
        else if (mark === 'none') expect(r.blank, label).toBe(true);
      });
    }
  }, 180_000);

  // Uneven light. The old reader compared each box with the brightest paper within ~1 cm, so a box
  // just inside a shadow edge read as fully inked. Each photo has a cast shadow and/or a dim, noisy
  // exposure; a third of the empty boxes are coloured in solid to check a filled box still counts.
  const lighting: [string, Partial<PhotoOptions>][] = [
    ['hard shadow', { lightMin: 0.8, shadow: { depth: 0.55, softness: 0.01 } }],
    ['soft shadow', { lightMin: 0.8, shadow: { depth: 0.6, softness: 0.05 } }],
    ['razor-sharp shadow edge', { lightMin: 0.8, shadow: { depth: 0.6, softness: 0.002 } }],
    ['dim room, shadow, vignette', { lightMin: 0.7, blur: 2, exposure: 0.5, shotNoise: 12, noise: 3, shadow: { depth: 0.5, softness: 0.02 }, vignette: 0.4 }],
    ['very dim, noisy', { lightMin: 0.7, exposure: 0.42, shotNoise: 14, noise: 3 }],
    // Lens distortion bends the page so mid-page boxes land ~1 mm off the corner-marker homography;
    // without per-box registration the box's own border falls inside the measured area.
    ['wide-angle lens + sharpening', { lightMin: 0.7, exposure: 0.65, sharpen: 1.2, lens: 0.08 }],
    ['strong lens distortion', { lightMin: 0.8, sharpen: 1, lens: 0.12 }],
  ];
  lighting.forEach(([name, light], n) => {
    it(`ignores lighting/lens: ${name}`, async () => {
      const png = await htmlToPng(html, 0, 254);
      const [rgba] = await decodeImageBytes(new Uint8Array(png));
      const canvas = PageCanvas.fromImage(toGray(rgba!), layout.page);
      const marks = randomMarks(layout, 900 + n, 0);
      let k = 0;
      for (const [i, m] of marks) if (m === 'none' && layout.cells[i]!.kind === 'checkbox' && k++ % 3 === 0) marks.set(i, 'fill');
      const rng = makeRng(910 + n);
      layout.cells.forEach((cell, i) => {
        if (cell.page === 0) drawMark(canvas, cell, marks.get(i) ?? 'none', rng);
      });
      const photo = photograph(canvas.img, layout.page, { seed: 920 + n, pageHeightPx: 3000, rotationDeg: 4, keystone: 0.05, jitter: 0.01, blur: 1, noise: 5, ...light });
      const jpg = new Uint8Array(jpeg.encode({ width: photo.image.width, height: photo.image.height, data: photo.image.data }, 80).data);
      const [decoded] = await decodeImageBytes(jpg);
      const res = await scanPage(decoded!, resolve);
      expect(res.warnings).toEqual([]);
      const cells = layout.cells.map((c, i) => ({ c, i })).filter(({ c }) => c.page === 0);
      cells.forEach(({ i }, j) => {
        const r = res.readings[j]!;
        if (r.kind !== 'checkbox') return;
        const mark = marks.get(i) ?? 'none';
        const label = `${name}: cell ${i} ${r.missionKey}/${r.dayIndex ?? '-'} mark=${mark} fill=${r.fillRatio.toFixed(3)}`;
        if (mark === 'none') expect(r.decision, label).toBe('empty');
        else if (mark === 'fill' || mark === 'check' || mark === 'x' || mark === 'scribble') expect(r.decision, label).not.toBe('empty');
      });
    }, 120_000);
  });

  it('with a corner marker covered, the extra markers still give a full perspective fit', async () => {
    const png = await htmlToPng(html, 0, 254);
    const [rgba] = await decodeImageBytes(new Uint8Array(png));
    const canvas = PageCanvas.fromImage(toGray(rgba!), layout.page);
    const marks = randomMarks(layout, 950, 0);
    const rng = makeRng(951);
    layout.cells.forEach((cell, i) => {
      if (cell.page === 0) drawMark(canvas, cell, marks.get(i) ?? 'none', rng);
    });
    const f = fiducialRect(0, layout.page);
    canvas.fillRect({ x: f.x - 3, y: f.y - 3, w: f.w + 8, h: f.h + 8 }, 120); // a thumb over the top-left corner
    const photo = photograph(canvas.img, layout.page, { seed: 952, pageHeightPx: 3000, rotationDeg: -5, keystone: 0.09, jitter: 0.012, lightMin: 0.7, blur: 1, noise: 5 });
    const res = await scanPage(photo.image, resolve);
    expect(res.warnings).toEqual([]); // 3 corners + 2 mid-edge markers: homography, not the affine fallback
    const cells = layout.cells.map((c, i) => ({ c, i })).filter(({ c }) => c.page === 0);
    cells.forEach(({ i }, j) => {
      const r = res.readings[j]!;
      if (r.kind !== 'checkbox') return;
      const mark = marks.get(i) ?? 'none';
      const label = `cell ${i} mark=${mark} fill=${r.fillRatio.toFixed(3)}`;
      if (mark === 'none') expect(r.decision, label).toBe('empty');
      else if (mark === 'check' || mark === 'x' || mark === 'scribble') expect(r.decision, label).toBe('checked');
    });
  }, 120_000);

  it.skipIf(!hasPdftoppm)('scans the printed PDF directly (decodeImageFile → scanPages): all cells empty', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scan-e2e-'));
    const pdf = join(dir, 'sheet.pdf');
    await htmlToPdf(html, pdf);
    const pages = await decodeImageFile(pdf);
    expect(pages).toHaveLength(layout.pages);
    const results = await scanPages(pages, resolve);
    results.forEach((res, p) => {
      expect(res.qr.h).toBe(layout.layoutHash);
      expect(res.qr.p ?? 0).toBe(p);
      for (const r of res.readings) {
        if (r.kind === 'checkbox') expect(r.decision, `${r.missionKey}/${r.dayIndex} fill=${r.fillRatio}`).toBe('empty');
        else expect(r.blank).toBe(true);
      }
    });
  }, 180_000);
});

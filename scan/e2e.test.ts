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
import type { QrPayload, SheetLayout } from '../core/layout.js';
import { layoutHash } from '../core/parseMissionPage.js';
import type { MissionWeek } from '../core/types.js';
import { embeddedFontCss } from '../print/fonts-node.js';
import { renderSheetsHtml } from '../print/html.js';
import { buildLayout } from '../print/layout.js';
import { htmlToPdf, htmlToPng } from '../print/pdf.js';
import { sampleWeek } from '../test/samples.js';
import { decodeImageBytes, decodeImageFile } from './decode-node.js';
import { toGray } from './image.js';
import { scanPage, scanPages } from './pipeline.js';
import { PageCanvas, drawMark, makeRng, photograph, randomMarks } from './testing/synth.js';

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

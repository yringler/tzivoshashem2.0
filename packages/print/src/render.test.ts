import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { decode } from 'fast-png';
import jsQRModule from 'jsqr';
import { parseMissionPage, layoutHash } from '@th/core/parseMissionPage';
import { ARUCO_4X4_50, FIDUCIAL_IDS, decodeQrPayload, fiducialRect, type SheetLayout } from '@th/core/layout';
import { buildLayout } from './layout.js';
import { renderSheetsHtml, hebrewDate } from './html.js';
import { embeddedFontCss } from './fonts-node.js';
import { htmlToPdf, htmlToPng } from './pdf.js';

type JsQr = typeof import('jsqr').default;
// CJS/ESM interop: the callable may be the module itself or its `.default`.
const jsQR: JsQr =
  typeof jsQRModule === 'function' ? (jsQRModule as unknown as JsQr) : (jsQRModule as unknown as { default: JsQr }).default;

const DPI = 150;
const PX_PER_MM = DPI / 25.4;

interface Gray {
  w: number;
  h: number;
  px: Uint8Array;
}

function toGray(png: Buffer): Gray {
  const img = decode(png);
  const ch = img.channels;
  const out = new Uint8Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) {
    const r = Number(img.data[i * ch]);
    const g = Number(img.data[i * ch + 1]);
    const b = Number(img.data[i * ch + 2]);
    out[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return { w: img.width, h: img.height, px: out };
}

/** Mean gray of a small square around (xMm, yMm). */
function meanAt(g: Gray, xMm: number, yMm: number, rMm = 0.15): number {
  const cx = Math.round(xMm * PX_PER_MM);
  const cy = Math.round(yMm * PX_PER_MM);
  const r = Math.max(0, Math.round(rMm * PX_PER_MM));
  let s = 0;
  let n = 0;
  for (let y = cy - r; y <= cy + r; y++)
    for (let x = cx - r; x <= cx + r; x++) {
      s += g.px[y * g.w + x] ?? 255;
      n++;
    }
  return s / n;
}

/** Darkest pixel along a short line crossing a box edge (robust to ±0.5 mm rounding). */
function darkestAcross(g: Gray, xMm: number, yMm: number, dir: 'h' | 'v'): number {
  let min = 255;
  for (let d = -0.7; d <= 0.7; d += 0.05) {
    const x = Math.round((dir === 'h' ? xMm + d : xMm) * PX_PER_MM);
    const y = Math.round((dir === 'v' ? yMm + d : yMm) * PX_PER_MM);
    min = Math.min(min, g.px[y * g.w + x] ?? 255);
  }
  return min;
}

describe('rendered sample sheet', () => {
  let layout: SheetLayout;
  let html: string;
  let page0: Gray;
  let png0: Buffer;

  beforeAll(async () => {
    const week = parseMissionPage(readFileSync('reference/samples/getMissionPage.response.html', 'utf8'), 10001);
    layout = buildLayout(week, await layoutHash(week));
    html = await renderSheetsHtml([{ week, child: { first: 'Yosef', last: 'K', firstHe: 'יוסף', lastHe: 'ק' }, layout }], { fontCss: embeddedFontCss() });
    png0 = await htmlToPng(html, 0, DPI);
    page0 = toGray(png0);
    await mkdir('out', { recursive: true });
    await writeFile('out/sample-p1.png', png0);
    await htmlToPdf(html, 'out/sample.pdf');
  }, 120_000);

  it('renders a Letter page at the requested DPI', () => {
    expect(Math.abs(page0.w - (215.9 / 25.4) * DPI)).toBeLessThanOrEqual(2);
    expect(Math.abs(page0.h - (279.4 / 25.4) * DPI)).toBeLessThanOrEqual(2);
  });

  it('puts the ArUco fiducials exactly where the layout says', () => {
    for (const id of FIDUCIAL_IDS) {
      const r = fiducialRect(id, layout.page);
      const m = r.w / 6;
      // Border module (black) and every data module.
      expect(meanAt(page0, r.x + m / 2, r.y + m / 2)).toBeLessThan(60);
      const bits = ARUCO_4X4_50[id] ?? [];
      bits.forEach((row, ry) =>
        row.forEach((b, cx) => {
          const v = meanAt(page0, r.x + (cx + 1.5) * m, r.y + (ry + 1.5) * m);
          if (b === 1) expect(v, `id${id} bit ${ry},${cx}`).toBeGreaterThan(200);
          else expect(v, `id${id} bit ${ry},${cx}`).toBeLessThan(60);
        }),
      );
      // Quiet zone just outside is white.
      expect(meanAt(page0, r.x - 1.5, r.y + r.h / 2)).toBeGreaterThan(240);
      expect(meanAt(page0, r.x + r.w + 1.5, r.y + r.h / 2)).toBeGreaterThan(240);
    }
  });

  it('draws box outlines where the layout cells are, with clean interiors', () => {
    const cells = layout.cells.filter((c) => c.page === 0);
    const sample = [cells[0], cells[3], cells[cells.length - 1], cells[Math.floor(cells.length / 2)]];
    for (const c of sample) {
      if (!c) continue;
      const r = c.rect;
      const edge = 0.2; // outline is drawn inside the rect, 0.4 mm thick
      expect(darkestAcross(page0, r.x + edge, r.y + r.h / 2, 'h')).toBeLessThan(190);
      expect(darkestAcross(page0, r.x + r.w - edge, r.y + r.h / 2, 'h')).toBeLessThan(190);
      expect(darkestAcross(page0, r.x + r.w / 2, r.y + edge, 'v')).toBeLessThan(190);
      expect(darkestAcross(page0, r.x + r.w / 2, r.y + r.h - edge, 'v')).toBeLessThan(190);
      expect(meanAt(page0, r.x + r.w / 2, r.y + r.h / 2, r.w / 3)).toBeGreaterThan(250);
    }
  });

  it('has a QR that decodes to the right payload', () => {
    const img = decode(png0);
    const rgba = new Uint8ClampedArray(img.width * img.height * 4);
    for (let i = 0; i < img.width * img.height; i++) {
      for (let k = 0; k < 3; k++) rgba[i * 4 + k] = Number(img.data[i * img.channels + k]);
      rgba[i * 4 + 3] = 255;
    }
    const qr = jsQR(rgba, img.width, img.height);
    expect(qr).not.toBeNull();
    const payload = decodeQrPayload(qr?.data ?? '');
    expect(payload).toEqual({ v: 1, c: 10001, w: 2461379, h: layout.layoutHash, p: 0 });
    // And it sits inside qrRect.
    const loc = qr?.location.topLeftCorner;
    expect((loc?.x ?? 0) / PX_PER_MM).toBeGreaterThan(layout.qrRect.x);
    expect((loc?.y ?? 0) / PX_PER_MM).toBeGreaterThan(layout.qrRect.y);
  });

  it('contains every page, the Hebrew dates and no text inside answer cells', () => {
    expect(html.match(/<section class="page">/g)).toHaveLength(layout.pages);
    expect(html).toContain('כ״ד כסלו');
    expect(hebrewDate(2461379)).toBe('כ״ד כסלו');
    expect(hebrewDate(2461385)).toBe('ל׳ כסלו');
    expect(html).toMatch(/<div class="a box" style="[^"]*"><\/div>/);
  });
});

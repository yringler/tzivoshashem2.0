/**
 * Photo/scan → ScanPageResult. Pure TS (browser-safe).
 *
 * 1. Gray + detect the 4 ArUco fiducials (downscaled for detection, refined at full res).
 * 2. Homography page-mm → image px from the 16 marker corners (affine fallback with 3 markers).
 * 3. Warp onto a Letter page, read the QR, resolve the layout by hash.
 * 4. If the layout's page size is not Letter, re-fit and re-warp; read the cells.
 */
import {
  DEFAULT_THRESHOLDS,
  PAGE_LETTER,
  fiducialRect,
  type CheckboxThresholds,
  type GrayImage,
  type LayoutResolver,
  type RgbaImage,
  type ScanPageResult,
  type SheetLayout,
} from '@th/core/layout';
import { detectMarkers, type DetectedMarker } from './aruco.js';
import { apply, solveAffine, solveHomography, warpToPage, type Mat3 } from './homography.js';
import { toGray, type Point } from './image.js';
import { findQr } from './qr.js';
import { readCells } from './readCells.js';

export interface ScanOptions {
  thresholds?: CheckboxThresholds;
  /** Rectified page resolution. Default 8 px/mm (~203 dpi). */
  pxPerMm?: number;
}

export interface PageFit {
  /** Page mm → image px. */
  H: Mat3;
  markers: DetectedMarker[];
  /** RMS reprojection error of the marker corners, in mm. */
  rmsMm: number;
  warnings: string[];
}

/** Fit page-mm → image-px from detected fiducials for the given page size. */
export function fitPage(markers: readonly DetectedMarker[], page: { w: number; h: number }): PageFit {
  const warnings: string[] = [];
  const src: Point[] = [];
  const dst: Point[] = [];
  for (const m of markers) {
    const r = fiducialRect(m.id, page);
    const mm: Point[] = [
      { x: r.x, y: r.y },
      { x: r.x + r.w, y: r.y },
      { x: r.x + r.w, y: r.y + r.h },
      { x: r.x, y: r.y + r.h },
    ];
    for (let k = 0; k < 4; k++) {
      src.push(mm[k]!);
      dst.push(m.corners[k]!);
    }
  }
  let H: Mat3;
  if (markers.length >= 4) {
    H = solveHomography(src, dst);
  } else {
    const missing = [0, 1, 2, 3].filter((id) => !markers.some((m) => m.id === id));
    warnings.push(`only 3 fiducials found (missing corner id ${missing.join(',')}); using affine fit — perspective is not corrected, some boxes may need checking. Retake with every black square in the photo`);
    H = solveAffine(src, dst);
  }
  // Reprojection error measured in mm (scale image px → mm via the marker size).
  let se = 0;
  let pxPerMm = 0;
  for (const m of markers) pxPerMm += m.size / 14;
  pxPerMm /= markers.length;
  for (let i = 0; i < src.length; i++) {
    const p = apply(H, src[i]!.x, src[i]!.y);
    se += (p.x - dst[i]!.x) ** 2 + (p.y - dst[i]!.y) ** 2;
  }
  const rmsMm = Math.sqrt(se / src.length) / pxPerMm;
  // Each box snaps to its printed outline within ±3 mm (readCells), so ~1 mm of lens bend is
  // harmless; with 6 markers a wide-angle photo routinely shows that much residual.
  if (rmsMm > 2) warnings.push(`fiducial fit is poor (RMS ${rmsMm.toFixed(2)} mm) — page may be curled or folded`);
  return { H, markers: [...markers], rmsMm, warnings };
}

function samePage(a: { w: number; h: number }, b: { w: number; h: number }): boolean {
  return Math.abs(a.w - b.w) < 0.05 && Math.abs(a.h - b.h) < 0.05;
}

/** Scan one page image. Throws Error with a clear message on failure. */
export async function scanPage(img: RgbaImage, resolve: LayoutResolver, opts: ScanOptions = {}): Promise<ScanPageResult> {
  const gray = toGray(img);
  return scanGray(gray, resolve, opts);
}

/** Same as scanPage but from an already-grayscale image. */
export async function scanGray(gray: GrayImage, resolve: LayoutResolver, opts: ScanOptions = {}): Promise<ScanPageResult> {
  const pxPerMm = opts.pxPerMm ?? 8;
  const thresholds = opts.thresholds ?? DEFAULT_THRESHOLDS;
  const warnings: string[] = [];

  const markers = detectMarkers(gray);
  if (markers.length === 0) throw new Error('no fiducials found');
  if (markers.length < 3) {
    throw new Error(`no fiducials found: only ${markers.length} black corner squares detected (need at least 3) — make sure all four corners of the sheet are in the photo`);
  }

  let fit = fitPage(markers, PAGE_LETTER);
  let rectified = warpToPage(gray, fit.H, PAGE_LETTER, pxPerMm);
  const qr = findQr(rectified, pxPerMm, { original: gray });
  if (!qr) throw new Error('QR not readable — retake the photo closer / sharper, with the QR code in focus');
  if (qr.source === 'original') warnings.push('QR was only readable from the unrectified photo; fiducial fit may be off');

  const layout: SheetLayout | null = await resolve(qr.payload.h);
  if (!layout) throw new Error(`unknown layout ${qr.payload.h}`);
  if (layout.layoutHash !== qr.payload.h) throw new Error(`layout hash mismatch: QR says ${qr.payload.h}, resolver returned ${layout.layoutHash}`);

  if (!samePage(layout.page, PAGE_LETTER)) {
    fit = fitPage(markers, layout.page);
    rectified = warpToPage(gray, fit.H, layout.page, pxPerMm);
  }
  warnings.push(...fit.warnings);

  const pageIndex = qr.payload.p ?? 0;
  if (layout.pages > 1 && qr.payload.p === undefined) {
    throw new Error(`page index mismatch: layout ${layout.layoutHash} has ${layout.pages} pages but the QR has no page index`);
  }
  if (pageIndex < 0 || pageIndex >= layout.pages) {
    throw new Error(`page index mismatch: QR says page ${pageIndex + 1} but layout ${layout.layoutHash} has ${layout.pages} page(s)`);
  }

  const readings = readCells(rectified, layout, pageIndex, pxPerMm, { thresholds });
  return { qr: qr.payload, layout, rectified, pxPerMm, readings, warnings };
}

/**
 * Scan several page images sequentially (layouts resolved once per hash). Rejects on the first
 * failing image with its 1-based index prefixed to the message.
 */
export async function scanPages(imgs: readonly RgbaImage[], resolve: LayoutResolver, opts: ScanOptions = {}): Promise<ScanPageResult[]> {
  const cache = new Map<string, Promise<SheetLayout | null>>();
  const cached: LayoutResolver = (h) => {
    let p = cache.get(h);
    if (!p) {
      p = resolve(h);
      cache.set(h, p);
    }
    return p;
  };
  const out: ScanPageResult[] = [];
  for (let i = 0; i < imgs.length; i++) {
    try {
      out.push(await scanPage(imgs[i]!, cached, opts));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(imgs.length > 1 ? `image ${i + 1}: ${msg}` : msg, { cause: e });
    }
  }
  return out;
}

/**
 * Read checkbox / number-comb cells from a rectified page. Pure TS.
 */
import {
  DEFAULT_THRESHOLDS,
  type CellReading,
  type CheckboxThresholds,
  type GrayImage,
  type LayoutCell,
  type Rect,
  type SheetLayout,
} from '../core/layout.js';
import { crop, percentileInBox } from './image.js';

export interface ReadCellsOptions {
  thresholds?: CheckboxThresholds;
  /** Fraction of the box size trimmed from each side before measuring. Default 0.18. */
  inset?: number;
  /** Fraction of the digit box trimmed from each side. Default 0.15. */
  digitInset?: number;
  /**
   * A pixel counts as ink when it is darker than (1 - darkRel) × local paper white.
   * Default 0.18: light pencil is often only ~30–40 % darker than the paper in a phone photo, and
   * blurred stroke edges count only if the threshold is not too strict. Paper noise/JPEG grain stays
   * well under 18 % because white is measured locally (shadows/vignetting cancel out).
   */
  darkRel?: number;
}

export interface InkStats {
  dark: number;
  total: number;
}

/** Local paper-white level around a mm rect (90th percentile of an expanded neighbourhood). */
export function localWhite(page: GrayImage, r: Rect, pxPerMm: number): number {
  const m = Math.max(2.5, 0.6 * Math.min(r.w, r.h));
  const w = percentileInBox(page, (r.x - m) * pxPerMm, (r.y - m) * pxPerMm, (r.x + r.w + m) * pxPerMm, (r.y + r.h + m) * pxPerMm, 0.9);
  return Math.max(w, 40);
}

/** Count ink pixels inside the inset of a mm rect. */
export function inkInRect(page: GrayImage, r: Rect, pxPerMm: number, inset: number, threshold: number): InkStats {
  const x0 = Math.max(0, Math.round((r.x + r.w * inset) * pxPerMm));
  const y0 = Math.max(0, Math.round((r.y + r.h * inset) * pxPerMm));
  const x1 = Math.min(page.width, Math.round((r.x + r.w * (1 - inset)) * pxPerMm));
  const y1 = Math.min(page.height, Math.round((r.y + r.h * (1 - inset)) * pxPerMm));
  let dark = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * page.width;
    for (let x = x0; x < x1; x++) {
      total++;
      if (page.data[row + x]! < threshold) dark++;
    }
  }
  return { dark, total };
}

function cropMm(page: GrayImage, r: Rect, marginMm: number, pxPerMm: number): GrayImage {
  return crop(page, (r.x - marginMm) * pxPerMm, (r.y - marginMm) * pxPerMm, (r.w + 2 * marginMm) * pxPerMm, (r.h + 2 * marginMm) * pxPerMm);
}

export function readCell(page: GrayImage, cell: LayoutCell, pxPerMm: number, opts: ReadCellsOptions = {}): CellReading {
  const th = opts.thresholds ?? DEFAULT_THRESHOLDS;
  const darkRel = opts.darkRel ?? 0.18;
  const white = localWhite(page, cell.rect, pxPerMm);
  const threshold = white * (1 - darkRel);
  if (cell.kind === 'checkbox') {
    const s = inkInRect(page, cell.rect, pxPerMm, opts.inset ?? 0.18, threshold);
    const fillRatio = s.total ? s.dark / s.total : 0;
    const decision = fillRatio <= th.empty ? 'empty' : fillRatio >= th.checked ? 'checked' : 'review';
    const reading: CellReading = {
      kind: 'checkbox',
      missionKey: cell.missionKey,
      fillRatio,
      decision,
      crop: cropMm(page, cell.rect, Math.max(1.5, 0.25 * Math.min(cell.rect.w, cell.rect.h)), pxPerMm),
    };
    if (cell.dayIndex !== undefined) reading.dayIndex = cell.dayIndex;
    return reading;
  }
  let dark = 0;
  let total = 0;
  const boxes = cell.digitRects.length ? cell.digitRects : [cell.rect];
  for (const d of boxes) {
    const s = inkInRect(page, d, pxPerMm, opts.digitInset ?? 0.15, threshold);
    dark += s.dark;
    total += s.total;
  }
  const fillRatio = total ? dark / total : 0;
  const reading: CellReading = {
    kind: 'number',
    missionKey: cell.missionKey,
    fillRatio,
    blank: fillRatio < th.numberBlank,
    crop: cropMm(page, cell.rect, 2, pxPerMm),
  };
  if (cell.dayIndex !== undefined) reading.dayIndex = cell.dayIndex;
  return reading;
}

/** Read every cell of `layout` that lives on page `pageIndex`. */
export function readCells(
  page: GrayImage,
  layout: SheetLayout,
  pageIndex: number,
  pxPerMm: number,
  opts: ReadCellsOptions = {},
): CellReading[] {
  return layout.cells.filter((c) => c.page === pageIndex).map((c) => readCell(page, c, pxPerMm, opts));
}

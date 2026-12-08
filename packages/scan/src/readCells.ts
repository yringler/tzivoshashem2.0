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
} from '@th/core/layout';
import { boxBlur, closing, crop } from './image.js';

export interface ReadCellsOptions {
  thresholds?: CheckboxThresholds;
  /** Fraction of the box size trimmed from each side before measuring. Default 0.18. */
  inset?: number;
  /** Fraction of the digit box trimmed from each side. Default 0.15. */
  digitInset?: number;
  /**
   * A pixel counts as ink when it is darker than (1 - darkRel) × the paper brightness under it.
   * Default 0.18: light pencil is often only ~30–40 % darker than the paper in a phone photo, and
   * blurred stroke edges count only if the threshold is not too strict. Paper noise/JPEG grain stays
   * well under 18 % because the paper level is estimated per pixel (see {@link paperModel}).
   */
  darkRel?: number;
  /** Precomputed {@link paperModel} of `page` (readCells builds it once per page). */
  paper?: PaperModel;
}

export interface InkStats {
  dark: number;
  total: number;
}

/**
 * Lighting model of a rectified page.
 *
 * Why: a phone photo is never evenly lit. A hand or the phone casts a shadow, one side of the sheet
 * is nearer the lamp, the corners fall off. Ink is not "dark" in absolute terms but "darker than
 * the paper right here", so we need the paper's brightness under every pixel, including under the
 * pencil marks themselves.
 *
 * How: a grayscale closing (max filter, then min filter) with a square ~12 mm across. The max
 * filter lets the paper around any feature narrower than the square flood over it (strokes, a
 * coloured-in box, printed borders and labels); the min filter then pulls the result back to where
 * it was everywhere the max filter had nothing to fill. A shadow is much larger than the square,
 * so it survives unchanged, edge included: shadowed paper is compared with shadowed paper. A box
 * that is merely evenly darker than the sheet around it reads as empty.
 *
 * The image is pre-blurred (~0.4 mm) first, because a max filter over thousands of pixels
 * otherwise picks up the brightest speck of sensor noise and overestimates the paper.
 */
export interface PaperModel {
  /** Lightly denoised page (3×3 box blur) for the per-pixel ink test. */
  smooth: GrayImage;
  /** Estimated paper brightness under every pixel. */
  paper: GrayImage;
}

/** Side of the closing square in mm: wider than the largest box (9 mm) plus a scribble's overrun. */
export const PAPER_WINDOW_MM = 12;

export function paperModel(page: GrayImage, pxPerMm: number): PaperModel {
  const smooth = boxBlur(page, pxPerMm >= 6 ? 1 : 0);
  const pre = boxBlur(page, Math.max(1, Math.round(0.4 * pxPerMm)));
  const paper = closing(pre, Math.round((PAPER_WINDOW_MM / 2) * pxPerMm));
  return { smooth, paper };
}

/** Count ink pixels inside the inset of a mm rect: darker than (1 - darkRel) × the paper there. */
export function inkInRect(model: PaperModel, r: Rect, pxPerMm: number, inset: number, darkRel: number): InkStats {
  const { smooth, paper } = model;
  const x0 = Math.max(0, Math.round((r.x + r.w * inset) * pxPerMm));
  const y0 = Math.max(0, Math.round((r.y + r.h * inset) * pxPerMm));
  const x1 = Math.min(smooth.width, Math.round((r.x + r.w * (1 - inset)) * pxPerMm));
  const y1 = Math.min(smooth.height, Math.round((r.y + r.h * (1 - inset)) * pxPerMm));
  const k = 1 - darkRel;
  let dark = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * smooth.width;
    for (let x = x0; x < x1; x++) {
      total++;
      // Floor the paper level so an all-black region (out of frame, a thumb) is not read as paper.
      if (smooth.data[row + x]! < Math.max(paper.data[row + x]!, 40) * k) dark++;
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
  const model = opts.paper ?? paperModel(page, pxPerMm);
  if (cell.kind === 'checkbox') {
    const s = inkInRect(model, cell.rect, pxPerMm, opts.inset ?? 0.18, darkRel);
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
    const s = inkInRect(model, d, pxPerMm, opts.digitInset ?? 0.15, darkRel);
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
  const cells = layout.cells.filter((c) => c.page === pageIndex);
  if (!cells.length) return [];
  const o: ReadCellsOptions = { ...opts, paper: opts.paper ?? paperModel(page, pxPerMm) };
  return cells.map((c) => readCell(page, c, pxPerMm, o));
}

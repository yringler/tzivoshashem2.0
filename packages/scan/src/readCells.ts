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

// ───────────────────────── local registration ─────────────────────────
//
// The four corner markers give a homography, which models a flat page seen in perspective. A real
// phone photo is not quite that: the lens bends straight lines (barrel distortion, worst away from
// the centre) and the paper is rarely perfectly flat. Mid-page a box can land ~1 mm from where the
// homography puts it — enough for the measured area (box minus an 18 % inset) to clip the printed
// border, which then counts as ink and sends an empty box to review.
//
// So every box finds its own printed outline: try every shift within ±3 mm and keep the one where
// all four sides of the outline sit on dark pixels. Taking the weakest side as the score makes it
// specific to a square outline — a check mark or a label darkens one or two sides, not all four.
// Shifts then pass through a consensus with nearby boxes (the distortion varies slowly across the
// page), so a box whose own match was fooled by heavy scribbling inherits its neighbours' shift.

/** How far (mm) a box may be from where the homography puts it. Under half the 7.8 mm box pitch. */
export const REGISTER_SEARCH_MM = 3;
/** Weakest-side relative darkness (0..1) for a box's own outline match to count as found. */
const OUTLINE_MIN_SCORE = 0.12;
/** Boxes within this distance (mm) vote on each other's shift. */
const CONSENSUS_RADIUS_MM = 25;
/** A box keeps its own match when it is within this distance (mm) of its neighbours' consensus. */
const CONSENSUS_TOLERANCE_MM = 0.5;

/** Integral image (w+1)×(h+1) of relative darkness 1 - smooth/paper, scaled to 0..255. */
function darknessIntegral(model: PaperModel): Uint32Array {
  const { smooth, paper } = model;
  const w = smooth.width;
  const h = smooth.height;
  const W = w + 1;
  const ii = new Uint32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const p = Math.max(paper.data[y * w + x]!, 40);
      const v = smooth.data[y * w + x]!;
      row += v >= p ? 0 : Math.round((255 * (p - v)) / p);
      ii[(y + 1) * W + x + 1] = ii[y * W + x + 1]! + row;
    }
  }
  return ii;
}

/** Mean of an integral image over [x0,x1)×[y0,y1) px, clamped; 0 if empty. */
function meanIn(ii: Uint32Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number): number {
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(w, x1);
  y1 = Math.min(h, y1);
  if (x1 <= x0 || y1 <= y0) return 0;
  const W = w + 1;
  return (ii[y1 * W + x1]! - ii[y0 * W + x1]! - ii[y1 * W + x0]! + ii[y0 * W + x0]!) / ((x1 - x0) * (y1 - y0));
}

export interface OutlineMatch {
  /** Shift in mm from the layout rect to the printed outline. */
  dx: number;
  dy: number;
  /** Weakest side's mean relative darkness at the best shift (0..1). */
  score: number;
}

/** Best shift of `r`'s printed outline (0.4 mm border, outer edge = r) within ±searchMm. */
export function matchOutline(ii: Uint32Array, w: number, h: number, r: Rect, pxPerMm: number, searchMm = REGISTER_SEARCH_MM): OutlineMatch {
  const x0 = Math.round(r.x * pxPerMm);
  const y0 = Math.round(r.y * pxPerMm);
  const x1 = Math.round((r.x + r.w) * pxPerMm);
  const y1 = Math.round((r.y + r.h) * pxPerMm);
  // Band over the border line: 0.1 mm outside the outer edge to 0.5 mm inside it (border is 0.4 mm).
  const out = Math.max(1, Math.round(0.1 * pxPerMm));
  const inn = Math.max(2, Math.round(0.5 * pxPerMm));
  const S = Math.round(searchMm * pxPerMm);
  let best = { dx: 0, dy: 0, score: -1 };
  let bestKey = -Infinity;
  for (let dy = -S; dy <= S; dy++) {
    for (let dx = -S; dx <= S; dx++) {
      const X0 = x0 + dx;
      const Y0 = y0 + dy;
      const X1 = x1 + dx;
      const Y1 = y1 + dy;
      const top = meanIn(ii, w, h, X0, Y0 - out, X1, Y0 + inn);
      const bottom = meanIn(ii, w, h, X0, Y1 - inn, X1, Y1 + out);
      const left = meanIn(ii, w, h, X0 - out, Y0, X0 + inn, Y1);
      const right = meanIn(ii, w, h, X1 - inn, Y0, X1 + out, Y1);
      const score = Math.min(top, bottom, left, right) / 255;
      // Tiny preference for small shifts breaks ties along a blurred border.
      const key = score - 1e-4 * Math.hypot(dx, dy);
      if (key > bestKey) {
        bestKey = key;
        best = { dx, dy, score };
      }
    }
  }
  return { dx: best.dx / pxPerMm, dy: best.dy / pxPerMm, score: best.score };
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Per-cell shift (mm) from the layout to the printed outline, smoothed by neighbour consensus. */
export function registerCells(model: PaperModel, cells: readonly LayoutCell[], pxPerMm: number): { dx: number; dy: number }[] {
  const { width: w, height: h } = model.smooth;
  const ii = darknessIntegral(model);
  const matches = cells.map((c) => matchOutline(ii, w, h, c.rect, pxPerMm));
  const centre = cells.map((c) => ({ x: c.rect.x + c.rect.w / 2, y: c.rect.y + c.rect.h / 2 }));
  const found = matches.map((m, i) => ({ m, c: centre[i]! })).filter(({ m }) => m.score >= OUTLINE_MIN_SCORE);
  const global = found.length ? { dx: median(found.map((f) => f.m.dx)), dy: median(found.map((f) => f.m.dy)) } : { dx: 0, dy: 0 };
  return matches.map((m, i) => {
    const near = found.filter((f) => Math.hypot(f.c.x - centre[i]!.x, f.c.y - centre[i]!.y) <= CONSENSUS_RADIUS_MM);
    const cons = near.length ? { dx: median(near.map((f) => f.m.dx)), dy: median(near.map((f) => f.m.dy)) } : global;
    const own = m.score >= OUTLINE_MIN_SCORE && Math.hypot(m.dx - cons.dx, m.dy - cons.dy) <= CONSENSUS_TOLERANCE_MM;
    return own ? { dx: m.dx, dy: m.dy } : cons;
  });
}

function shiftRect(r: Rect, dx: number, dy: number): Rect {
  return { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h };
}

function shiftCell(c: LayoutCell, dx: number, dy: number): LayoutCell {
  if (dx === 0 && dy === 0) return c;
  if (c.kind === 'checkbox') return { ...c, rect: shiftRect(c.rect, dx, dy) };
  return { ...c, rect: shiftRect(c.rect, dx, dy), digitRects: c.digitRects.map((d) => shiftRect(d, dx, dy)) };
}

export interface ReadCellsPageOptions extends ReadCellsOptions {
  /** Snap each cell to its printed outline before reading (default true). */
  register?: boolean;
}

/** Read every cell of `layout` that lives on page `pageIndex`. */
export function readCells(
  page: GrayImage,
  layout: SheetLayout,
  pageIndex: number,
  pxPerMm: number,
  opts: ReadCellsPageOptions = {},
): CellReading[] {
  const cells = layout.cells.filter((c) => c.page === pageIndex);
  if (!cells.length) return [];
  const paper = opts.paper ?? paperModel(page, pxPerMm);
  const o: ReadCellsOptions = { ...opts, paper };
  const shifts = opts.register === false ? null : registerCells(paper, cells, pxPerMm);
  return cells.map((c, i) => readCell(page, shifts ? shiftCell(c, shifts[i]!.dx, shifts[i]!.dy) : c, pxPerMm, o));
}

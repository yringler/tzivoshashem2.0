/**
 * Shared print ⇄ scan contract. Owned by core; print/ produces these, scan/ consumes them.
 * All geometry is in millimetres, origin = top-left of the physical page, y grows downward.
 * Nothing in here may depend on Node APIs (it runs in Cloudflare Workers and the browser too).
 */
import type { ChildId, Jdn } from './types.js';

/** Bump when the renderer's geometry changes; it is folded into layoutHash(). */
export const LAYOUT_VERSION = 3;

export const PAGE_LETTER = { w: 215.9, h: 279.4 } as const;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** QR payload printed on every page. `p` (0-based page index) is present only when pages > 1. */
export interface QrPayload {
  v: 1;
  c: ChildId;
  w: Jdn;
  h: string;
  p?: number;
}

export function encodeQrPayload(p: QrPayload): string {
  return JSON.stringify(p);
}

export function decodeQrPayload(text: string): QrPayload | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null) return null;
  const r = o as Record<string, unknown>;
  if (r['v'] !== 1 || typeof r['c'] !== 'number' || typeof r['w'] !== 'number' || typeof r['h'] !== 'string') return null;
  const out: QrPayload = { v: 1, c: r['c'], w: r['w'], h: r['h'] };
  if (typeof r['p'] === 'number') out.p = r['p'];
  return out;
}

// ───────────────────────── ArUco fiducials ─────────────────────────

/** Fiducial corner positions, in order of ArUco id. */
export type Corner = 'tl' | 'tr' | 'br' | 'bl';
export const FIDUCIAL_CORNERS: readonly Corner[] = ['tl', 'tr', 'br', 'bl'];

/**
 * Every fiducial id printed on a sheet: the four corners, then 4 = bottom middle and 5 = top, just
 * left of the QR. The scanner needs 4 for a full perspective fit; the two extra markers mean one
 * (or two) can be lost to a thumb, a shadow or the photo's edge and the fit is still exact. Sheets
 * printed before ids 4 and 5 existed simply have none of them, and scan as before.
 */
export const FIDUCIAL_IDS: readonly number[] = [0, 1, 2, 3, 4, 5];

/**
 * OpenCV DICT_4X4_50 ids 0..5, inner 4x4 data bits, row-major, 1 = WHITE, 0 = BLACK.
 * Each marker is a 6x6 grid: a 1-module black border around these bits.
 * (Dumped from cv2.aruco.generateImageMarker.)
 */
export const ARUCO_4X4_50: readonly (readonly (readonly (0 | 1)[])[])[] = [
  [[1, 0, 1, 1], [0, 1, 0, 1], [0, 0, 1, 1], [0, 0, 1, 0]],
  [[0, 0, 0, 0], [1, 1, 1, 1], [1, 0, 0, 1], [1, 0, 1, 0]],
  [[0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 1, 0], [1, 1, 0, 1]],
  [[1, 0, 0, 1], [1, 0, 0, 1], [0, 1, 0, 0], [0, 1, 1, 0]],
  [[0, 1, 0, 1], [0, 1, 0, 0], [1, 0, 0, 1], [1, 1, 1, 0]],
  [[0, 1, 1, 1], [1, 0, 0, 1], [1, 1, 0, 0], [1, 1, 0, 1]],
];

/** Fiducial geometry: outer black square size and inset of its outer edge from the page edge. */
export const FIDUCIAL_SIZE_MM = 14;
export const FIDUCIAL_INSET_MM = 8;
/** Keep this much white around each fiducial (quiet zone), in mm. */
export const FIDUCIAL_QUIET_MM = 3;

/** Outer rect of fiducial `id` (0=tl, 1=tr, 2=br, 3=bl, 4=bottom middle, 5=top left of the QR). */
export function fiducialRect(id: number, page: { w: number; h: number }): Rect {
  const s = FIDUCIAL_SIZE_MM;
  const i = FIDUCIAL_INSET_MM;
  const left = i;
  const right = page.w - i - s;
  const top = i;
  const bottom = page.h - i - s;
  switch (id) {
    case 0: return { x: left, y: top, w: s, h: s };
    case 1: return { x: right, y: top, w: s, h: s };
    case 2: return { x: right, y: bottom, w: s, h: s };
    case 3: return { x: left, y: bottom, w: s, h: s };
    case 4: return { x: (page.w - s) / 2, y: bottom, w: s, h: s };
    // Left of the QR (26 mm, 2 mm gap and a quiet zone from the top-right fiducial), with its own quiet zone.
    case 5: return { x: right - FIDUCIAL_QUIET_MM - 2 - 26 - FIDUCIAL_QUIET_MM - s, y: top, w: s, h: s };
    default: throw new RangeError(`fiducial id ${id}`);
  }
}

// ───────────────────────── Layout ─────────────────────────

export type LayoutCell =
  | {
      kind: 'checkbox';
      page: number;
      missionKey: string;
      /** Present for daily missions (0 = Friday … 6 = Thursday); absent for weekly items. */
      dayIndex?: number;
      /** Outer rect of the printed box. Scanner samples an inset of this. */
      rect: Rect;
    }
  | {
      kind: 'number';
      page: number;
      missionKey: string;
      dayIndex?: number;
      /** Outer rect of the whole comb field. */
      rect: Rect;
      /** One rect per digit box, left → right (3 for 0–999). */
      digitRects: Rect[];
    };

export interface LayoutMission {
  key: string;
  section: string;
  name: string;
  kind: 'daily' | 'weeklyCheckbox' | 'weeklyNumber';
}

/**
 * Child-independent: two children with identical mission lists share a layoutHash and thus a layout.
 * Store by `layoutHash` (KV in the Worker, `layouts/<hash>.json` in the CLI). It is also fully
 * deterministic from the MissionWeek, so the scanner may regenerate it from a re-fetched week
 * when the stored copy is missing (only if layoutHash(liveWeek) === qr.h).
 */
export interface SheetLayout {
  v: typeof LAYOUT_VERSION;
  layoutHash: string;
  page: { w: number; h: number };
  pages: number;
  /** Per page: QR rect (same position on every page). */
  qrRect: Rect;
  cells: LayoutCell[];
  missions: LayoutMission[];
}

// ───────────────────────── Images (portable) ─────────────────────────

/** 8-bit RGBA, row-major. Same shape as browser ImageData. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** 8-bit grayscale, row-major, 0 = black. */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

// ───────────────────────── Scan output (scan/ → consumers) ─────────────────────────

export type CellReading =
  | {
      kind: 'checkbox';
      missionKey: string;
      dayIndex?: number;
      /** Dark-pixel fraction of the inset box after binarization, 0..1. */
      fillRatio: number;
      decision: 'checked' | 'empty' | 'review';
      /** Grayscale crop of the box (with a small margin) from the rectified page, for the review report. */
      crop: GrayImage;
    }
  | {
      kind: 'number';
      missionKey: string;
      dayIndex?: number;
      /** Fill ratio of the whole comb; ~0 ⇒ blank (no need to ask the model). */
      fillRatio: number;
      blank: boolean;
      /** Grayscale crop of the whole comb field from the rectified page. */
      crop: GrayImage;
    };

export interface ScanPageResult {
  qr: QrPayload;
  layout: SheetLayout;
  /** Rectified page in grayscale at `pxPerMm` resolution. */
  rectified: GrayImage;
  pxPerMm: number;
  readings: CellReading[];
  warnings: string[];
}

export interface CheckboxThresholds {
  /** fillRatio <= empty ⇒ 'empty'. */
  empty: number;
  /** fillRatio >= checked ⇒ 'checked'. Between ⇒ 'review'. */
  checked: number;
  /** Number comb fillRatio below this ⇒ blank. */
  numberBlank: number;
}

/**
 * Since the scanner estimates paper brightness per pixel and snaps each box to its printed outline,
 * empty boxes read ~0.000 even in shadow or through a distorting lens, while a thin check drawn
 * partly outside the box still reads ~0.12. Stray pencil dots stay at or below ~0.03.
 */
export const DEFAULT_THRESHOLDS: CheckboxThresholds = { empty: 0.03, checked: 0.08, numberBlank: 0.02 };

/** Resolves a stored layout by hash; null if unknown. */
export type LayoutResolver = (layoutHash: string) => Promise<SheetLayout | null>;

/** Re-export for convenience. */
export type { ChildId, Jdn };

/**
 * Scan pages + AI number reads → ScannedSheet (what we'd submit) + review list. Portable (browser/Worker/Node).
 *
 * Policy, reasoned against core/sync.ts planSync:
 *  - checkbox 'checked'  → { checked: true }  → add if not already on the site.
 *  - checkbox 'empty'    → { checked: false } → planSync ignores it unless allowRemovals (then deletes). Safe to always emit.
 *  - checkbox 'review'   → NOT in the sheet; reported. (Emitting false would be harmless additively, but under
 *                          allowRemovals an ambiguous box could un-check real progress.) Parent can override.
 *  - number comb blank (by fill ratio, never sent to the model)
 *                        → planSync maps value null → 0, which only becomes a write ("clear to 0") under allowRemovals.
 *                          So: emitted as { value: null } ONLY when allowRemovals is on; otherwise no cell (no noise).
 *  - number read by AI with confidence ≥ minConfidence → { value, confidence }.
 *  - AI says blank (value null) with good confidence → treated like a blank comb (stray mark).
 *  - AI unreadable / low confidence / no reading → NOT in the sheet; reported for review.
 *  - Overrides (from the parent in the review UI) win over everything and carry confidence 1.
 * Cells on future/unavailable days are still emitted; planSync skips them and reports why.
 */
import type { CellReading, GrayImage, ScanPageResult } from '../core/layout.js';
import type { ScannedCell, ScannedSheet } from '../core/types.js';
import type { NumberReading } from './claude.js';

export type ReviewReason = 'checkbox-ambiguous' | 'number-unread' | 'number-low-confidence';

export interface ReviewItem {
  kind: 'checkbox' | 'number';
  missionKey: string;
  dayIndex?: number;
  reason: ReviewReason;
  /** null when not measured (official-sheet fallback). */
  fillRatio: number | null;
  value?: number | null;
  confidence?: number;
  crop?: GrayImage;
  page?: number;
}

export type CellOverride = { checked: boolean } | { value: number | null } | { skip: true };

export type CellDecision = 'checked' | 'empty' | 'review' | 'blank' | 'number' | 'unread' | 'low-confidence';

/** Every reading with its outcome — drives the review report / UI. */
export interface CellOutcome {
  id: string;
  kind: 'checkbox' | 'number';
  missionKey: string;
  dayIndex?: number;
  page: number;
  fillRatio: number;
  decision: CellDecision;
  value?: number | null;
  confidence?: number;
  override?: CellOverride;
  /** The cell that went into the sheet, if any. */
  cell: ScannedCell | null;
  crop: GrayImage;
}

export interface ToSheetOptions {
  allowRemovals?: boolean;
  /** Numbers below this confidence go to review instead of the sheet. Default 0.7. */
  minConfidence?: number;
  /** Keyed by cellId(missionKey, dayIndex). */
  overrides?: Record<string, CellOverride>;
}

export const cellId = (missionKey: string, dayIndex?: number): string => `${missionKey}@${dayIndex ?? 'w'}`;

function mkCell(missionKey: string, dayIndex: number | undefined, v: { checked: boolean } | { value: number | null }, confidence: number): ScannedCell {
  if ('checked' in v) {
    return dayIndex === undefined ? { missionKey, checked: v.checked, confidence } : { missionKey, dayIndex, checked: v.checked, confidence };
  }
  return dayIndex === undefined ? { missionKey, value: v.value, confidence } : { missionKey, dayIndex, value: v.value, confidence };
}

export function toScannedSheet(
  pages: ScanPageResult[],
  numbers: NumberReading[],
  opts: ToSheetOptions = {},
): { sheet: ScannedSheet; review: ReviewItem[]; outcomes: CellOutcome[] } {
  const first = pages[0];
  if (!first) throw new Error('No pages scanned');
  for (const p of pages) {
    if (p.qr.c !== first.qr.c || p.qr.w !== first.qr.w || p.qr.h !== first.qr.h) {
      throw new Error('Pages belong to different sheets (child/week/layout differ) — scan them separately');
    }
  }
  const minConf = opts.minConfidence ?? 0.7;
  const overrides = opts.overrides ?? {};
  const reads = new Map(numbers.map((n) => [cellId(n.missionKey, n.dayIndex), n]));
  const seen = new Set<string>();
  const cells: ScannedCell[] = [];
  const review: ReviewItem[] = [];
  const outcomes: CellOutcome[] = [];

  pages.forEach((page, pi) => {
    const pageNo = page.qr.p ?? pi;
    for (const r of page.readings) {
      const id = cellId(r.missionKey, r.dayIndex);
      if (seen.has(id)) continue; // same cell on two photos of one page: first wins
      seen.add(id);
      const o = outcome(r, id, pageNo, reads.get(id), minConf, opts.allowRemovals ?? false);
      const ov = overrides[id];
      if (ov) {
        o.override = ov;
        o.cell = 'skip' in ov ? null : mkCell(r.missionKey, r.dayIndex, ov, 1);
      } else if (o.decision === 'review' || o.decision === 'unread' || o.decision === 'low-confidence') {
        const item: ReviewItem = {
          kind: r.kind,
          missionKey: r.missionKey,
          reason: o.decision === 'review' ? 'checkbox-ambiguous' : o.decision === 'unread' ? 'number-unread' : 'number-low-confidence',
          fillRatio: r.fillRatio,
          crop: r.crop,
          page: pageNo,
        };
        if (r.dayIndex !== undefined) item.dayIndex = r.dayIndex;
        if (o.value !== undefined) item.value = o.value;
        if (o.confidence !== undefined) item.confidence = o.confidence;
        review.push(item);
      }
      if (o.cell) cells.push(o.cell);
      outcomes.push(o);
    }
  });

  return {
    sheet: { childId: first.qr.c, weekStartJdn: first.qr.w, layoutHash: first.qr.h, cells },
    review,
    outcomes,
  };
}

function outcome(r: CellReading, id: string, page: number, read: NumberReading | undefined, minConf: number, allowRemovals: boolean): CellOutcome {
  const base = { id, kind: r.kind, missionKey: r.missionKey, page, fillRatio: r.fillRatio, crop: r.crop } as const;
  const day = r.dayIndex !== undefined ? { dayIndex: r.dayIndex } : {};
  if (r.kind === 'checkbox') {
    const cell = r.decision === 'review' ? null : mkCell(r.missionKey, r.dayIndex, { checked: r.decision === 'checked' }, 1);
    return { ...base, ...day, decision: r.decision, cell };
  }
  const blankCell = allowRemovals ? mkCell(r.missionKey, r.dayIndex, { value: null }, 1) : null;
  if (r.blank) return { ...base, ...day, decision: 'blank', cell: blankCell };
  if (!read) return { ...base, ...day, decision: 'unread', value: null, confidence: 0, cell: null };
  const { value, confidence } = read;
  if (confidence < minConf) return { ...base, ...day, decision: value === null ? 'unread' : 'low-confidence', value, confidence, cell: null };
  if (value === null) {
    const cell = allowRemovals ? mkCell(r.missionKey, r.dayIndex, { value: null }, confidence) : null;
    return { ...base, ...day, decision: 'blank', value, confidence, cell };
  }
  return { ...base, ...day, decision: 'number', value, confidence, cell: mkCell(r.missionKey, r.dayIndex, { value }, confidence) };
}

/** The number crops worth sending to the model (non-blank combs), deduped across pages. */
export function numberCropsToRead(pages: ScanPageResult[]): { missionKey: string; dayIndex?: number; crop: GrayImage }[] {
  const seen = new Set<string>();
  const out: { missionKey: string; dayIndex?: number; crop: GrayImage }[] = [];
  for (const p of pages) {
    for (const r of p.readings) {
      if (r.kind !== 'number' || r.blank) continue;
      const id = cellId(r.missionKey, r.dayIndex);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(r.dayIndex !== undefined ? { missionKey: r.missionKey, dayIndex: r.dayIndex, crop: r.crop } : { missionKey: r.missionKey, crop: r.crop });
    }
  }
  return out;
}

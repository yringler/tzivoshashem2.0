/**
 * Sheet geometry: MissionWeek → SheetLayout (the print ⇄ scan contract) plus the purely decorative
 * bits the HTML renderer needs (labels, section headings, day headers, greyed-out cells).
 *
 * PURE: no Node APIs — runs in Cloudflare Workers and the browser too.
 * Deterministic: the output depends only on the week's *shape* (the same things layoutHash() hashes:
 * mission keys/sections/names/kinds and which daily cells are unavailable/number). Never on the child,
 * on checked/value state, or on today's date.
 *
 * All units are mm, origin top-left of the page, y down.
 */
import {
  FIDUCIAL_INSET_MM,
  FIDUCIAL_QUIET_MM,
  FIDUCIAL_SIZE_MM,
  LAYOUT_VERSION,
  PAGE_LETTER,
  type LayoutCell,
  type LayoutMission,
  type Rect,
  type SheetLayout,
} from '@th/core/layout';
import { isPesukim } from '@th/core/missions';
import type { DailyMission, Mission, MissionWeek } from '@th/core/types';

// ───────────────────────── geometry constants ─────────────────────────

export const GEOM = {
  page: PAGE_LETTER,
  /** Content spans x ∈ [left, right]. */
  left: 10,
  right: PAGE_LETTER.w - 10,
  /** First content y on every page (below header + QR). */
  top: 37,
  /** Last content y on every page (above the bottom fiducials' quiet zones). */
  bottom: PAGE_LETTER.h - FIDUCIAL_INSET_MM - FIDUCIAL_SIZE_MM - FIDUCIAL_QUIET_MM - 2.4,
  /** QR square (includes the QR's own 2-module white margin). Left of the top-right fiducial. */
  qr: { x: PAGE_LETTER.w - FIDUCIAL_INSET_MM - FIDUCIAL_SIZE_MM - FIDUCIAL_QUIET_MM - 2 - 26, y: 8, w: 26, h: 26 },
  /** Checkbox side (daily and weekly). */
  box: 9,
  /** Daily grid. */
  dayColW: 17,
  dayHeaderH: 13,
  dailyRowH: 10.5,
  sectionH: 7,
  /** Daily-number block: name line, day captions, then 7 combs across the full width. */
  numberBlockH: 23,
  /** Comb digit box. */
  digitW: 8,
  digitH: 10,
  digits: 3,
  /** Weekly items: two newspaper-style columns. */
  weeklyGap: 6,
  weeklyRowH: 12.5,
  /** Gap after a block before the next one. */
  blockGap: 2.5,
} as const;

const CONTENT_W = GEOM.right - GEOM.left;
const LABEL_W = CONTENT_W - 7 * GEOM.dayColW;
const WEEKLY_COL_W = (CONTENT_W - GEOM.weeklyGap) / 2;

// ───────────────────────── decorations ─────────────────────────

/** Everything the renderer draws that is NOT an answer cell. */
export type Decoration =
  | { t: 'dayHeader'; page: number; rect: Rect; labelRect: Rect; cols: { dayIndex: number; rect: Rect }[] }
  | { t: 'section'; page: number; rect: Rect; title: string; sectionIndex: number; continued: boolean }
  | {
      t: 'dailyRow';
      page: number;
      rect: Rect;
      labelRect: Rect;
      missionKey: string;
      /** Row number within its section (for zebra striping). */
      stripe: number;
      unavailable: { dayIndex: number; rect: Rect }[];
    }
  | {
      t: 'dailyNumber';
      page: number;
      rect: Rect;
      labelRect: Rect;
      missionKey: string;
      /** Caption above each day's comb (all 7 days, available or not). */
      captions: { dayIndex: number; rect: Rect }[];
      unavailable: { dayIndex: number; rect: Rect }[];
    }
  | { t: 'weeklyItem'; page: number; rect: Rect; labelRect: Rect; missionKey: string; stripe: number };

export interface SheetPlan {
  pages: number;
  qrRect: Rect;
  cells: LayoutCell[];
  missions: LayoutMission[];
  decorations: Decoration[];
}

// ───────────────────────── helpers ─────────────────────────

const r2 = (n: number): number => Math.round(n * 100) / 100;
const rect = (x: number, y: number, w: number, h: number): Rect => ({ x: r2(x), y: r2(y), w: r2(w), h: r2(h) });

/** Is this mission printed at all? 12 Pesukim items and read-only (disabled) weekly checkboxes are skipped. */
export function isPrintable(m: Mission): boolean {
  if (isPesukim(m)) return false;
  return !(m.kind === 'weeklyCheckbox' && m.disabled);
}

/** A daily row is a number row if any of its cells is a number input. */
export function isDailyNumberRow(m: DailyMission): boolean {
  return m.cells.some((c) => c.state === 'number');
}

function sectionIndexOf(m: Mission, week: MissionWeek): number {
  const fromKey = Number(m.key.split(':')[0]);
  if (Number.isInteger(fromKey)) return fromKey;
  const i = week.sections.indexOf(m.section);
  return i === -1 ? 0 : i;
}

function combRects(x: number, y: number): { rect: Rect; digitRects: Rect[] } {
  const digitRects: Rect[] = [];
  for (let d = 0; d < GEOM.digits; d++) digitRects.push(rect(x + d * GEOM.digitW, y, GEOM.digitW, GEOM.digitH));
  return { rect: rect(x, y, GEOM.digits * GEOM.digitW, GEOM.digitH), digitRects };
}

/** Consecutive runs of printable missions sharing a section, in page order. */
interface Run {
  section: string;
  sectionIndex: number;
  daily: boolean;
  missions: Mission[];
}

function runsOf(week: MissionWeek): Run[] {
  const runs: Run[] = [];
  for (const m of week.missions) {
    if (!isPrintable(m)) continue;
    const daily = m.kind === 'daily';
    const last = runs[runs.length - 1];
    if (last && last.section === m.section && last.daily === daily) last.missions.push(m);
    else runs.push({ section: m.section, sectionIndex: sectionIndexOf(m, week), daily, missions: [m] });
  }
  return runs;
}

// ───────────────────────── planner ─────────────────────────

/** Full geometry of the sheet (layout cells + decorations). */
export function planSheet(week: MissionWeek): SheetPlan {
  const cells: LayoutCell[] = [];
  const decorations: Decoration[] = [];
  const missions: LayoutMission[] = [];

  let page = 0;
  let y: number = GEOM.top;
  let dayHeaderOnPage = false;

  const newPage = (): void => {
    page++;
    y = GEOM.top;
    dayHeaderOnPage = false;
  };
  const fits = (h: number): boolean => y + h <= GEOM.bottom + 1e-9;

  const placeDayHeader = (): void => {
    const h = GEOM.dayHeaderH;
    const cols = Array.from({ length: 7 }, (_, i) => ({
      dayIndex: i,
      rect: rect(GEOM.left + LABEL_W + i * GEOM.dayColW, y, GEOM.dayColW, h),
    }));
    decorations.push({ t: 'dayHeader', page, rect: rect(GEOM.left, y, CONTENT_W, h), labelRect: rect(GEOM.left, y, LABEL_W, h), cols });
    y += h;
    dayHeaderOnPage = true;
  };

  const placeSection = (run: Run, continued: boolean): void => {
    decorations.push({ t: 'section', page, rect: rect(GEOM.left, y, CONTENT_W, GEOM.sectionH - 1), title: run.section, sectionIndex: run.sectionIndex, continued });
    y += GEOM.sectionH;
  };

  // Weekly region state (two newspaper columns).
  let inWeekly = false;
  let regionTop = 0;
  let col = 0;
  const colY = [0, 0];

  const closeWeekly = (): void => {
    if (!inWeekly) return;
    y = Math.max(colY[0] ?? y, colY[1] ?? y) + GEOM.blockGap;
    inWeekly = false;
  };

  for (const run of runsOf(week)) {
    for (const m of run.missions) {
      missions.push({ key: m.key, section: m.section, name: m.name, kind: m.kind });
    }

    if (run.daily) {
      closeWeekly();
      let first = true;
      let stripe = 0;
      for (const m of run.missions) {
        if (m.kind !== 'daily') continue;
        const numberRow = isDailyNumberRow(m);
        const rowH = numberRow ? GEOM.numberBlockH : GEOM.dailyRowH;
        const needHeader = !numberRow && !dayHeaderOnPage;
        const need = rowH + (first ? GEOM.sectionH : 0) + (needHeader ? GEOM.dayHeaderH : 0);
        if (!fits(need)) {
          newPage();
          if (!numberRow) placeDayHeader();
          placeSection(run, !first);
        } else {
          if (needHeader) placeDayHeader();
          if (first) placeSection(run, false);
        }
        first = false;

        if (numberRow) {
          const top = y;
          const labelRect = rect(GEOM.left, top, CONTENT_W, 6);
          const combW = GEOM.digits * GEOM.digitW;
          const gap = (CONTENT_W - 7 * combW) / 6;
          const captions: { dayIndex: number; rect: Rect }[] = [];
          const unavailable: { dayIndex: number; rect: Rect }[] = [];
          for (let i = 0; i < 7; i++) {
            const x = GEOM.left + i * (combW + gap);
            captions.push({ dayIndex: i, rect: rect(x, top + 6, combW, 5) });
            const comb = combRects(x, top + 11.5);
            const c = m.cells[i];
            if (!c || c.state === 'unavailable') unavailable.push({ dayIndex: i, rect: comb.rect });
            else cells.push({ kind: 'number', page, missionKey: m.key, dayIndex: i, rect: comb.rect, digitRects: comb.digitRects });
          }
          decorations.push({ t: 'dailyNumber', page, rect: rect(GEOM.left, top, CONTENT_W, rowH), labelRect, missionKey: m.key, captions, unavailable });
          y += rowH;
        } else {
          const top = y;
          const by = top + (GEOM.dailyRowH - GEOM.box) / 2;
          const unavailable: { dayIndex: number; rect: Rect }[] = [];
          for (let i = 0; i < 7; i++) {
            const bx = GEOM.left + LABEL_W + i * GEOM.dayColW + (GEOM.dayColW - GEOM.box) / 2;
            const r = rect(bx, by, GEOM.box, GEOM.box);
            const c = m.cells[i];
            if (!c || c.state === 'unavailable') unavailable.push({ dayIndex: i, rect: r });
            else cells.push({ kind: 'checkbox', page, missionKey: m.key, dayIndex: i, rect: r });
          }
          decorations.push({
            t: 'dailyRow',
            page,
            rect: rect(GEOM.left, top, CONTENT_W, GEOM.dailyRowH),
            labelRect: rect(GEOM.left, top, LABEL_W - 1, GEOM.dailyRowH),
            missionKey: m.key,
            stripe: stripe++,
            unavailable,
          });
          y += GEOM.dailyRowH;
        }
      }
      y += GEOM.blockGap;
      continue;
    }

    // Weekly run → two-column flow.
    if (!inWeekly) {
      inWeekly = true;
      regionTop = y;
      col = 0;
      colY[0] = y;
      colY[1] = y;
    }
    const colX = (): number => GEOM.left + col * (WEEKLY_COL_W + GEOM.weeklyGap);
    const advance = (h: number): void => {
      // Move to the next column / page until `h` fits.
      if ((colY[col] ?? 0) + h <= GEOM.bottom + 1e-9) return;
      if (col === 0) {
        col = 1;
        colY[1] = regionTop;
        if ((colY[1] ?? 0) + h <= GEOM.bottom + 1e-9) return;
      }
      newPage();
      regionTop = GEOM.top;
      col = 0;
      colY[0] = regionTop;
      colY[1] = regionTop;
    };
    const placeWeeklySection = (continued: boolean): void => {
      const cy = colY[col] ?? 0;
      decorations.push({ t: 'section', page, rect: rect(colX(), cy, WEEKLY_COL_W, GEOM.sectionH - 1), title: run.section, sectionIndex: run.sectionIndex, continued });
      colY[col] = cy + GEOM.sectionH;
    };

    let first = true;
    let stripe = 0;
    for (const m of run.missions) {
      if (m.kind === 'daily') continue;
      const h = GEOM.weeklyRowH;
      const before = `${page}:${col}`;
      advance(first ? GEOM.sectionH + h : h);
      const moved = before !== `${page}:${col}`;
      if (first || moved) placeWeeklySection(!first);
      first = false;

      const x = colX();
      const top = colY[col] ?? 0;
      const rowRect = rect(x, top, WEEKLY_COL_W, h);
      if (m.kind === 'weeklyCheckbox') {
        const bx = x + WEEKLY_COL_W - GEOM.box - 2;
        const by = top + (h - GEOM.box) / 2;
        cells.push({ kind: 'checkbox', page, missionKey: m.key, rect: rect(bx, by, GEOM.box, GEOM.box) });
        decorations.push({ t: 'weeklyItem', page, rect: rowRect, labelRect: rect(x, top, WEEKLY_COL_W - GEOM.box - 7, h), missionKey: m.key, stripe: stripe++ });
      } else {
        const combW = GEOM.digits * GEOM.digitW;
        const cx = x + WEEKLY_COL_W - combW - 2;
        const comb = combRects(cx, top + (h - GEOM.digitH) / 2);
        cells.push({ kind: 'number', page, missionKey: m.key, rect: comb.rect, digitRects: comb.digitRects });
        decorations.push({ t: 'weeklyItem', page, rect: rowRect, labelRect: rect(x, top, WEEKLY_COL_W - combW - 7, h), missionKey: m.key, stripe: stripe++ });
      }
      colY[col] = top + h;
    }
    colY[col] = (colY[col] ?? 0) + GEOM.blockGap;
  }

  const q = GEOM.qr;
  return { pages: page + 1, qrRect: rect(q.x, q.y, q.w, q.h), cells, missions, decorations };
}

/** The print ⇄ scan contract for this week's shape. Child-independent and deterministic. */
export function buildLayout(week: MissionWeek, layoutHash: string): SheetLayout {
  const plan = planSheet(week);
  return {
    v: LAYOUT_VERSION,
    layoutHash,
    page: { w: PAGE_LETTER.w, h: PAGE_LETTER.h },
    pages: plan.pages,
    qrRect: plan.qrRect,
    cells: plan.cells,
    missions: plan.missions,
  };
}

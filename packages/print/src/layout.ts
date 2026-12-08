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
  /** Everything except daily-number rows flows through two newspaper columns, this far apart. */
  colGap: 6,
  /** Daily checkbox rows: 7 small boxes on the right of the column, label on the left. */
  dayBox: 6.5,
  dayColW: 7.8,
  dayHeaderH: 10,
  dailyRowH: 9,
  sectionH: 7,
  /** Weekly checkbox side. */
  box: 9,
  weeklyRowH: 12.5,
  /** Daily-number block (full width): name line, day captions, then 7 combs. */
  numberBlockH: 23,
  /** Comb digit box. */
  digitW: 8,
  digitH: 10,
  digits: 3,
  /** Gap after a block before the next one. */
  blockGap: 2.5,
} as const;

const CONTENT_W = GEOM.right - GEOM.left;
export const COL_W = (CONTENT_W - GEOM.colGap) / 2;
const DAY_LABEL_W = COL_W - 7 * GEOM.dayColW;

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

/**
 * Full geometry of the sheet (layout cells + decorations).
 *
 * One newspaper flow: daily checkbox rows and weekly items fill the left column to the bottom of the
 * page, then the right column, then the next page. Every column stretch of daily rows starts with its
 * own day header, so a box is never far from its day caption. Daily-number rows (7 combs) are too wide
 * for a column: they close the flow, sit full width below both columns, and the flow reopens under them.
 */
export function planSheet(week: MissionWeek): SheetPlan {
  const cells: LayoutCell[] = [];
  const decorations: Decoration[] = [];
  const missions: LayoutMission[] = [];

  let page = 0;
  /** Full-width cursor (number rows; top of the next column region). */
  let y: number = GEOM.top;

  // Column flow state.
  let open = false;
  let regionTop = 0;
  let col = 0;
  const colY = [0, 0];
  /** What the current stretch of each column ends with: a day header is needed before daily rows unless 'daily'. */
  const tail: ('none' | 'daily' | 'weekly')[] = ['none', 'none'];

  const colX = (): number => GEOM.left + col * (COL_W + GEOM.colGap);
  const cy = (): number => colY[col] ?? 0;
  const fitsCol = (h: number): boolean => cy() + h <= GEOM.bottom + 1e-9;

  const startRegion = (top: number): void => {
    open = true;
    regionTop = top;
    col = 0;
    colY[0] = top;
    colY[1] = top;
    tail[0] = 'none';
    tail[1] = 'none';
  };
  const closeRegion = (): void => {
    if (!open) return;
    y = Math.max(colY[0] ?? y, colY[1] ?? y);
    open = false;
  };
  /** Move to the next column, or the next page. */
  const nextColumn = (): void => {
    if (col === 0) {
      col = 1;
      colY[1] = regionTop;
      tail[1] = 'none';
      return;
    }
    page++;
    y = GEOM.top;
    startRegion(GEOM.top);
  };

  const placeDayHeader = (): void => {
    const x = colX();
    const top = cy();
    const h = GEOM.dayHeaderH;
    const cols = Array.from({ length: 7 }, (_, i) => ({ dayIndex: i, rect: rect(x + DAY_LABEL_W + i * GEOM.dayColW, top, GEOM.dayColW, h) }));
    decorations.push({ t: 'dayHeader', page, rect: rect(x, top, COL_W, h), labelRect: rect(x, top, DAY_LABEL_W, h), cols });
    colY[col] = top + h;
    tail[col] = 'daily';
  };
  const placeColSection = (run: Run, continued: boolean): void => {
    decorations.push({ t: 'section', page, rect: rect(colX(), cy(), COL_W, GEOM.sectionH - 1), title: run.section, sectionIndex: run.sectionIndex, continued });
    colY[col] = cy() + GEOM.sectionH;
  };

  const placeDailyRow = (m: DailyMission, stripe: number): void => {
    const x = colX();
    const top = cy();
    const by = top + (GEOM.dailyRowH - GEOM.dayBox) / 2;
    const unavailable: { dayIndex: number; rect: Rect }[] = [];
    for (let i = 0; i < 7; i++) {
      const bx = x + DAY_LABEL_W + i * GEOM.dayColW + (GEOM.dayColW - GEOM.dayBox) / 2;
      const r = rect(bx, by, GEOM.dayBox, GEOM.dayBox);
      const c = m.cells[i];
      if (!c || c.state === 'unavailable') unavailable.push({ dayIndex: i, rect: r });
      else cells.push({ kind: 'checkbox', page, missionKey: m.key, dayIndex: i, rect: r });
    }
    decorations.push({
      t: 'dailyRow',
      page,
      rect: rect(x, top, COL_W, GEOM.dailyRowH),
      labelRect: rect(x, top, DAY_LABEL_W - 0.8, GEOM.dailyRowH),
      missionKey: m.key,
      stripe,
      unavailable,
    });
    colY[col] = top + GEOM.dailyRowH;
    tail[col] = 'daily';
  };

  const placeWeeklyItem = (m: Mission, stripe: number): void => {
    const x = colX();
    const top = cy();
    const h = GEOM.weeklyRowH;
    const rowRect = rect(x, top, COL_W, h);
    if (m.kind === 'weeklyCheckbox') {
      const bx = x + COL_W - GEOM.box - 2;
      cells.push({ kind: 'checkbox', page, missionKey: m.key, rect: rect(bx, top + (h - GEOM.box) / 2, GEOM.box, GEOM.box) });
      decorations.push({ t: 'weeklyItem', page, rect: rowRect, labelRect: rect(x, top, COL_W - GEOM.box - 7, h), missionKey: m.key, stripe });
    } else {
      const combW = GEOM.digits * GEOM.digitW;
      const comb = combRects(x + COL_W - combW - 2, top + (h - GEOM.digitH) / 2);
      cells.push({ kind: 'number', page, missionKey: m.key, rect: comb.rect, digitRects: comb.digitRects });
      decorations.push({ t: 'weeklyItem', page, rect: rowRect, labelRect: rect(x, top, COL_W - combW - 7, h), missionKey: m.key, stripe });
    }
    colY[col] = top + h;
    tail[col] = 'weekly';
  };

  const placeNumberRow = (m: DailyMission, run: Run, first: boolean): void => {
    closeRegion();
    const rowH = GEOM.numberBlockH;
    const need = rowH + (first ? GEOM.sectionH : 0);
    const continued = !first;
    if (y + need > GEOM.bottom + 1e-9 || (continued && y + rowH > GEOM.bottom + 1e-9)) {
      page++;
      y = GEOM.top;
      decorations.push({ t: 'section', page, rect: rect(GEOM.left, y, CONTENT_W, GEOM.sectionH - 1), title: run.section, sectionIndex: run.sectionIndex, continued });
      y += GEOM.sectionH;
    } else if (first) {
      decorations.push({ t: 'section', page, rect: rect(GEOM.left, y, CONTENT_W, GEOM.sectionH - 1), title: run.section, sectionIndex: run.sectionIndex, continued: false });
      y += GEOM.sectionH;
    }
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
    y += rowH + GEOM.blockGap;
  };

  for (const run of runsOf(week)) {
    for (const m of run.missions) missions.push({ key: m.key, section: m.section, name: m.name, kind: m.kind });

    let first = true;
    let stripe = 0;
    let lastPos = '';
    for (const m of run.missions) {
      if (m.kind === 'daily' && isDailyNumberRow(m)) {
        placeNumberRow(m, run, first);
        first = false;
        lastPos = '';
        continue;
      }
      if (!open) startRegion(y);

      const daily = m.kind === 'daily';
      const rowH = daily ? GEOM.dailyRowH : GEOM.weeklyRowH;
      // Find a column with room for (day header) + (section band) + the row.
      for (;;) {
        const pos = `${page}:${col}`;
        const needSection = first || pos !== lastPos;
        const needHeader = daily && tail[col] !== 'daily';
        const need = rowH + (needSection ? GEOM.sectionH : 0) + (needHeader ? GEOM.dayHeaderH : 0);
        if (fitsCol(need) || (cy() === regionTop && regionTop === GEOM.top)) {
          if (needHeader) placeDayHeader();
          if (needSection) placeColSection(run, !first);
          break;
        }
        nextColumn();
      }
      lastPos = `${page}:${col}`;
      first = false;

      if (m.kind === 'daily') placeDailyRow(m, stripe++);
      else placeWeeklyItem(m, stripe++);
    }
    if (open) colY[col] = cy() + GEOM.blockGap;
  }
  closeRegion();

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

/**
 * Pure rules for the kids' missions site (docs/KIDS_APP_PLAN.md §2.5): the three-week window, the mark planner
 * (boxes can be ticked or unticked; numbers only go up) and the after-write verifier. No I/O and no HTML parser, so the Worker and tests share one copy and
 * the writable flags the UI sees can never drift from what the server enforces.
 */
import { weekStartFriday } from './jdn.js';
import { isRangeActive } from './range.js';
import type { DailyCell, Jdn, Mission, MissionWeek, TaskId, WeeklyCheckboxMission, WeeklyNumberMission, WriteOp } from './types.js';

/** The window is the current site week plus this many weeks before it. */
export const KIDS_WEEKS_BACK = 2;
export const KIDS_NUMBER_MIN = 1;
export const KIDS_NUMBER_MAX = 999;

export interface KidsWindow {
  /** Friday two weeks before the current week. */
  startJdn: Jdn;
  /** = today. Nothing after it is writable. */
  endJdn: Jdn;
  currentWeekStartJdn: Jdn;
  /** [current, previous, two back]. */
  weekStartJdns: readonly [Jdn, Jdn, Jdn];
}

export function kidsWindow(todayJdn: Jdn): KidsWindow {
  const current = weekStartFriday(todayJdn);
  return {
    startJdn: current - 7 * KIDS_WEEKS_BACK,
    endJdn: todayJdn,
    currentWeekStartJdn: current,
    weekStartJdns: [current, current - 7, current - 14],
  };
}

export function isWeekInWindow(weekStartJdn: Jdn, w: KidsWindow): boolean {
  return w.weekStartJdns.includes(weekStartJdn);
}

/**
 * The operations the kids planner can produce. Every WriteOp kind is allowed, but the planner only emits a delete for a
 * checkbox the child unticked, and setNumber only ever raises a value (never lowers it, never clears it to 0).
 */
export type KidsOp = WriteOp;

/** One requested mark (the contract's Mark without clientMarkId; the array index correlates results). */
export type KidsMarkInput =
  | { kind: 'dailyCheck'; taskId: TaskId; dayJdn: Jdn; checked: boolean; missionKey?: string }
  | { kind: 'dailyNumber'; taskId: TaskId; dayJdn: Jdn; value: number; missionKey?: string }
  | { kind: 'weeklyCheck'; taskId: TaskId; checked: boolean; missionKey?: string }
  | { kind: 'weeklyNumber'; taskId: TaskId; value: number; missionKey?: string };

export type KidsRejectReason =
  | 'not_found'
  | 'kind_mismatch'
  | 'future'
  | 'unavailable'
  | 'read_only'
  | 'inactive'
  | 'outside_window'
  | 'not_higher'
  | 'invalid_value'
  | 'week_closed'
  | 'duplicate';

export type KidsVerdict =
  | { i: number; status: 'write'; op: KidsOp }
  | { i: number; status: 'already' }
  | { i: number; status: 'rejected'; reason: KidsRejectReason };

export interface KidsRuleContext {
  todayJdn: Jdn;
  window: KidsWindow;
  /** false when this (past) week is known to refuse writes. Default true. */
  open?: boolean;
}

// ───────────── classification shared with the Worker's week view ─────────────

const norm = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** The "Report Missions" row (the UI turns it into the "I'm done!" button). */
export function isReportMission(m: Mission): boolean {
  return m.kind === 'daily' && (norm(m.section) === 'report your missions daily' || norm(m.name) === 'report missions');
}

/** Disabled on the site, or tester-verified (mechunachId): never written from the kids site. */
export function isWeeklyReadOnly(m: WeeklyCheckboxMission | WeeklyNumberMission): boolean {
  return m.kind === 'weeklyCheckbox' && (m.disabled || m.mechunachId !== null);
}

export function isWeeklyActive(m: WeeklyCheckboxMission | WeeklyNumberMission, weekStartJdn: Jdn, todayJdn: Jdn): boolean {
  return m.activeRange === null || isRangeActive(m.activeRange, weekStartJdn, todayJdn);
}

const dayInWindow = (jdn: Jdn, ctx: KidsRuleContext): boolean => jdn >= ctx.window.startJdn && jdn <= ctx.todayJdn;

/** A daily cell the server would accept a mark for now. */
export function cellWritable(cell: DailyCell, weekStartJdn: Jdn, ctx: KidsRuleContext): boolean {
  if (cell.state !== 'box' && cell.state !== 'number') return false;
  return (ctx.open ?? true) && isWeekInWindow(weekStartJdn, ctx.window) && dayInWindow(cell.jdn, ctx);
}

/** A weekly item the server would accept a mark (tick or untick) for now. */
export function itemWritable(m: WeeklyCheckboxMission | WeeklyNumberMission, weekStartJdn: Jdn, ctx: KidsRuleContext): boolean {
  return (
    (ctx.open ?? true) &&
    isWeekInWindow(weekStartJdn, ctx.window) &&
    !isWeeklyReadOnly(m) &&
    isWeeklyActive(m, weekStartJdn, ctx.todayJdn) &&
    m.jdn <= ctx.todayJdn
  );
}

// ───────────── planner ─────────────

const validValue = (v: number): boolean => Number.isInteger(v) && v >= KIDS_NUMBER_MIN && v <= KIDS_NUMBER_MAX;

type Target =
  | { kind: 'daily'; mission: Extract<Mission, { kind: 'daily' }>; cell: DailyCell }
  | { kind: 'weekly'; mission: WeeklyCheckboxMission | WeeklyNumberMission };

/** Live control lookup by taskId (authoritative; missionKey is only a cross-check). */
function findTarget(live: MissionWeek, mark: KidsMarkInput): Target | 'not_found' | 'kind_mismatch' {
  for (const m of live.missions) {
    if (m.kind === 'daily') {
      const owns = m.cells.some((c) => (c.state === 'box' || c.state === 'number') && c.taskId === mark.taskId);
      if (!owns) continue;
      if (mark.kind !== 'dailyCheck' && mark.kind !== 'dailyNumber') return 'kind_mismatch';
      const cell = m.cells.find((c) => c.jdn === mark.dayJdn);
      if (!cell) return 'not_found';
      if ((cell.state === 'box' || cell.state === 'number') && cell.taskId !== mark.taskId) return 'not_found';
      return { kind: 'daily', mission: m, cell };
    }
    if (m.taskId !== mark.taskId) continue;
    if (mark.kind === 'dailyCheck' || mark.kind === 'dailyNumber') return 'kind_mismatch';
    return { kind: 'weekly', mission: m };
  }
  return 'not_found';
}

const label = (m: Mission, dayIndex?: number): string => `${m.section} / ${m.name}${dayIndex !== undefined ? ` [day ${dayIndex}]` : ''}`;

/**
 * Decides, per mark and in request order, whether to write it, report it as already there, or reject it.
 * jdn, mechunachId and childId of every op come from the live page, never from the request. A delete is produced only
 * for a box the request asks to untick and the live page shows ticked; numbers must be strictly higher than the live value.
 */
export function planKidsMarks(live: MissionWeek, marks: readonly KidsMarkInput[], ctx: KidsRuleContext): KidsVerdict[] {
  const seen = new Set<string>();
  const weekOk = isWeekInWindow(live.weekStartJdn, ctx.window);
  return marks.map((mark, i): KidsVerdict => {
    const reject = (reason: KidsRejectReason): KidsVerdict => ({ i, status: 'rejected', reason });
    if (!weekOk) return reject('outside_window');
    const t = findTarget(live, mark);
    if (t === 'not_found' || t === 'kind_mismatch') return reject(t);

    if (t.kind === 'daily') {
      const c = t.cell;
      const isNumberMark = mark.kind === 'dailyNumber';
      if ((c.state === 'box' && isNumberMark) || (c.state === 'number' && !isNumberMark)) return reject('kind_mismatch');
      const value = mark.kind === 'dailyNumber' ? mark.value : 0;
      const key = `d:${mark.taskId}:${c.jdn}`;
      if (seen.has(key)) return reject('duplicate');
      seen.add(key);
      if (c.jdn > ctx.todayJdn || c.state === 'future') return reject('future');
      if (c.jdn < ctx.window.startJdn) return reject('outside_window');
      if (c.state === 'unavailable') return reject('unavailable');
      if (ctx.open === false) return reject('week_closed');
      if (c.state === 'box') {
        const want = mark.kind === 'dailyCheck' ? mark.checked : true;
        if (c.checked === want) return { i, status: 'already' };
        const op = want ? ('addDaily' as const) : ('deleteDaily' as const);
        return { i, status: 'write', op: { op, childId: live.childId, taskId: c.taskId, jdn: c.jdn, label: label(t.mission, c.dayIndex) } };
      }
      if (!validValue(value)) return reject('invalid_value');
      const cur = c.value ?? 0;
      if (value === cur) return { i, status: 'already' };
      if (value < cur) return reject('not_higher');
      return { i, status: 'write', op: { op: 'setNumber', childId: live.childId, taskId: c.taskId, jdn: c.jdn, value, label: label(t.mission, c.dayIndex) } };
    }

    const m = t.mission;
    const isNumberMark = mark.kind === 'weeklyNumber';
    if ((m.kind === 'weeklyNumber') !== isNumberMark) return reject('kind_mismatch');
    const value = mark.kind === 'weeklyNumber' ? mark.value : 0;
    const key = `w:${m.taskId}`;
    if (seen.has(key)) return reject('duplicate');
    seen.add(key);
    if (isWeeklyReadOnly(m)) return reject('read_only');
    if (!isWeeklyActive(m, live.weekStartJdn, ctx.todayJdn)) return reject('inactive');
    // A weekly item is written for its own day (e.g. Shabbos-bound items for Saturday): never a future day.
    if (m.jdn > ctx.todayJdn) return reject('future');
    if (ctx.open === false) return reject('week_closed');
    if (m.kind === 'weeklyCheckbox') {
      const want = mark.kind === 'weeklyCheck' ? mark.checked : true;
      if (m.checked === want) return { i, status: 'already' };
      const op = want ? ('addWeekly' as const) : ('deleteWeekly' as const);
      return { i, status: 'write', op: { op, childId: live.childId, taskId: m.taskId, jdn: m.jdn, mechunachId: m.mechunachId, label: label(m) } };
    }
    if (!validValue(value)) return reject('invalid_value');
    const cur = m.value ?? 0;
    if (value === cur) return { i, status: 'already' };
    if (value < cur) return reject('not_higher');
    return { i, status: 'write', op: { op: 'setNumber', childId: live.childId, taskId: m.taskId, jdn: m.jdn, value, label: label(m) } };
  });
}

// ───────────── verifier ─────────────

/** Which written marks the re-fetched page shows (numbers: at least the written value; another device may be higher). */
export function verifyKidsMarks(after: MissionWeek, written: readonly { i: number; op: KidsOp }[]): Set<number> {
  const ok = new Set<number>();
  for (const { i, op } of written) {
    if (isVisible(after, op)) ok.add(i);
  }
  return ok;
}

function isVisible(after: MissionWeek, op: KidsOp): boolean {
  for (const m of after.missions) {
    if (m.kind === 'daily') {
      if (op.op === 'addWeekly' || op.op === 'deleteWeekly') continue;
      const c = m.cells.find((x) => (x.state === 'box' || x.state === 'number') && x.taskId === op.taskId && x.jdn === op.jdn);
      if (!c) continue;
      if (op.op === 'addDaily') return c.state === 'box' && c.checked;
      if (op.op === 'deleteDaily') return c.state === 'box' && !c.checked;
      return c.state === 'number' && (c.value ?? 0) >= op.value;
    }
    if (m.taskId !== op.taskId) continue;
    if (op.op === 'addWeekly') return m.kind === 'weeklyCheckbox' && m.checked;
    if (op.op === 'deleteWeekly') return m.kind === 'weeklyCheckbox' && !m.checked;
    if (op.op === 'setNumber') return m.kind === 'weeklyNumber' && (m.value ?? 0) >= op.value;
  }
  return false;
}

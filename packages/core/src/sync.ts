import type { TzivosHashemClient } from './client.js';
import { weekStartFriday } from './jdn.js';
import { parseMissionPage, layoutHash } from './parseMissionPage.js';
import type { ChildId, Jdn, Mission, MissionWeek, ScannedSheet, SyncPlan, WriteOp } from './types.js';

/** The fetched page is not the week that was asked for (e.g. the server ignored `d=`). */
export class WeekMismatchError extends Error {}

/**
 * Fetch + parse a child's week. When `weekJdn` is given, verify the server actually returned that
 * week — if `d=` were ever ignored (OPEN_QUESTIONS #4) we must not write last week's paper onto this week.
 */
export async function fetchWeek(client: TzivosHashemClient, childId: ChildId, weekJdn?: Jdn): Promise<MissionWeek> {
  const week = parseMissionPage(await client.getMissionPageHtml(childId, weekJdn), childId);
  if (weekJdn !== undefined && week.weekStartJdn !== weekStartFriday(weekJdn)) {
    throw new WeekMismatchError(`Asked for the week of JDN ${weekJdn} but the site returned the week starting ${week.weekStartJdn}`);
  }
  return week;
}

const validNumber = (v: number): boolean => Number.isInteger(v) && v >= 0 && v <= 999;

export interface PlanOptions {
  /** Paper is source of truth: un-check things that are blank on paper. Default false (additive only). */
  allowRemovals?: boolean;
  /** Ignore cells below this confidence (if provided by the reader). */
  minConfidence?: number;
  /** "Today" JDN; cells after it are skipped. */
  todayJdn: Jdn;
}

/**
 * A date-limited item (e.g. Chanukah) is writable once its range has started (as of today) and the
 * range overlaps the sheet's week. Judging by the *week* rather than only today lets a sheet that is
 * synced after the holiday ended still record it.
 */
export function isRangeActive(range: { start: Jdn; end: Jdn }, weekStartJdn: Jdn, todayJdn: Jdn): boolean {
  return range.start <= todayJdn && range.end >= weekStartJdn && range.start <= weekStartJdn + 6;
}

const isNum = (c: object): c is { value: number | null } => 'value' in c;

export async function planSync(live: MissionWeek, sheet: ScannedSheet, opts: PlanOptions): Promise<SyncPlan> {
  const ops: WriteOp[] = [];
  const skipped: SyncPlan['skipped'] = [];
  const byKey = new Map<string, Mission>(live.missions.map((m) => [m.key, m]));
  const minConf = opts.minConfidence ?? 0;
  const layoutMismatch = (await layoutHash(live)) !== sheet.layoutHash;

  if (sheet.childId !== live.childId || sheet.weekStartJdn !== live.weekStartJdn) {
    throw new Error('Sheet does not match fetched week/child');
  }

  for (const cell of sheet.cells) {
    const m = byKey.get(cell.missionKey);
    const dayIndex = 'dayIndex' in cell ? cell.dayIndex : undefined;
    const skip = (reason: string): void => void skipped.push({ missionKey: cell.missionKey, dayIndex, reason });
    if (!m) { skip('mission not found (layout changed?)'); continue; }
    if ((cell.confidence ?? 1) < minConf) { skip('low confidence'); continue; }
    const label = `${m.section} / ${m.name}${dayIndex !== undefined ? ` [day ${dayIndex}]` : ''}`;

    if (m.kind === 'daily') {
      if (dayIndex === undefined) { skip('daily mission needs dayIndex'); continue; }
      const c = m.cells[dayIndex];
      if (!c) { skip('no such day'); continue; }
      if (c.jdn > opts.todayJdn || c.state === 'future') { skip('future day'); continue; }
      if (c.state === 'unavailable') { skip('unavailable'); continue; }
      if (c.state === 'number') {
        if (!isNum(cell)) { skip('expected number'); continue; }
        const v = cell.value ?? 0;
        if (!validNumber(v)) { skip('invalid number'); continue; }
        if (v !== (c.value ?? 0) && (v > 0 || opts.allowRemovals)) {
          ops.push({ op: 'setNumber', childId: sheet.childId, taskId: c.taskId, jdn: c.jdn, value: v, label });
        }
        continue;
      }
      if (isNum(cell)) { skip('expected checkbox'); continue; }
      if (cell.checked && !c.checked) ops.push({ op: 'addDaily', childId: sheet.childId, taskId: c.taskId, jdn: c.jdn, label });
      else if (!cell.checked && c.checked && opts.allowRemovals) ops.push({ op: 'deleteDaily', childId: sheet.childId, taskId: c.taskId, jdn: c.jdn, label });
      continue;
    }

    if (m.activeRange && !isRangeActive(m.activeRange, live.weekStartJdn, opts.todayJdn)) {
      skip('outside active range'); continue;
    }

    if (m.kind === 'weeklyCheckbox') {
      if (m.disabled) { skip('read-only'); continue; }
      if (isNum(cell)) { skip('expected checkbox'); continue; }
      if (cell.checked && !m.checked) ops.push({ op: 'addWeekly', childId: sheet.childId, taskId: m.taskId, jdn: m.jdn, mechunachId: m.mechunachId, label });
      else if (!cell.checked && m.checked && opts.allowRemovals) ops.push({ op: 'deleteWeekly', childId: sheet.childId, taskId: m.taskId, jdn: m.jdn, mechunachId: m.mechunachId, label });
      continue;
    }

    // weeklyNumber
    if (!isNum(cell)) { skip('expected number'); continue; }
    const v = cell.value ?? 0;
    if (!validNumber(v)) { skip('invalid number'); continue; }
    if (v !== (m.value ?? 0) && (v > 0 || opts.allowRemovals)) {
      ops.push({ op: 'setNumber', childId: sheet.childId, taskId: m.taskId, jdn: m.jdn, value: v, label });
    }
  }

  return { ops, skipped, layoutMismatch };
}

export async function applyPlan(client: TzivosHashemClient, plan: SyncPlan): Promise<{ done: WriteOp[]; failed: { op: WriteOp; error: string }[] }> {
  const done: WriteOp[] = [];
  const failed: { op: WriteOp; error: string }[] = [];
  for (const op of plan.ops) {
    try {
      switch (op.op) {
        case 'addDaily': await client.addDailyMark(op.childId, op.taskId, op.jdn); break;
        case 'deleteDaily': await client.deleteDailyMark(op.childId, op.taskId, op.jdn); break;
        case 'addWeekly': await client.addWeeklyMark(op.childId, op.taskId, op.jdn, op.mechunachId); break;
        case 'deleteWeekly': await client.deleteWeeklyMark(op.childId, op.taskId, op.jdn, op.mechunachId); break;
        case 'setNumber': await client.setNumber(op.childId, op.taskId, op.jdn, op.value); break;
      }
      done.push(op);
    } catch (e) {
      failed.push({ op, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { done, failed };
}

/** Full cycle: fetch → plan → apply → recompute medals → re-fetch → verify. */
export async function syncSheet(client: TzivosHashemClient, sheet: ScannedSheet, opts: PlanOptions & { dryRun?: boolean }) {
  const live = await fetchWeek(client, sheet.childId, sheet.weekStartJdn);
  const plan = await planSync(live, sheet, opts);
  if (opts.dryRun || plan.ops.length === 0) return { plan, result: null, unverified: [] as WriteOp[] };

  const result = await applyPlan(client, plan);
  await client.updateMedalsRanks(sheet.childId);

  const after = await fetchWeek(client, sheet.childId, sheet.weekStartJdn);
  const replan = await planSync(after, sheet, opts);
  // Anything still planned after applying did not persist.
  return { plan, result, unverified: replan.ops };
}

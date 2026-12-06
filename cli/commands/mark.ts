import { fetchWeek, isRangeActive } from '../../core/sync.js';
import type { Jdn, MissionWeek, WriteOp } from '../../core/types.js';
import type { TzivosHashemClient } from '../../core/client.js';
import {
  loggedInClient,
  parseArgs,
  parseChildId,
  parseIntArg,
  parseWeekArg,
  requireOwnChild,
  todayJdn,
  UsageError,
  usageFail,
} from '../shared.js';
import { isoDate } from './week.js';

export const summary = 'Mark (or --remove) a single mission on the site';
const USAGE =
  'th mark <childId> <missionKey> [--day 0-6] [--value N] [--remove] [--dry-run] [--week <jdn|yyyy-mm-dd>]\n' +
  '  missionKey comes from `th week` (e.g. 1:0). --day is the column, 0 = Friday … 6 = Thursday.';

export interface MarkRequest {
  missionKey: string;
  day?: number;
  value?: number;
  remove: boolean;
}

/** What is currently on the site for the targeted cell. */
export type CellState = { kind: 'box'; checked: boolean } | { kind: 'number'; value: number };

export type MarkDecision =
  | { kind: 'write'; op: WriteOp; desired: CellState }
  | { kind: 'noop'; reason: string }
  | { kind: 'reject'; reason: string };

/** Current state of the targeted cell, or a reason it cannot be written. */
export function targetState(week: MissionWeek, req: MarkRequest, today: Jdn): { state: CellState; taskId: number; jdn: Jdn; mechunachId: string | null; label: string } | { error: string } {
  const m = week.missions.find((x) => x.key === req.missionKey);
  if (!m) return { error: `No mission ${req.missionKey} in the week of ${isoDate(week.weekStartJdn)} (see \`th week\`)` };
  const label = `${m.section} / ${m.name}`;

  if (m.kind === 'daily') {
    if (req.day === undefined) return { error: `${label} is a daily mission: pass --day 0-6 (0 = Friday)` };
    const c = m.cells[req.day];
    if (!c) return { error: `${label}: no day ${req.day}` };
    const dayLabel = `${label} [day ${req.day}, ${isoDate(c.jdn)}]`;
    if (c.state === 'future' || c.jdn > today) return { error: `${dayLabel} is in the future — the site does not allow marking it yet` };
    if (c.state === 'unavailable') return { error: `${dayLabel} is not applicable on that day` };
    if (c.state === 'box') return { state: { kind: 'box', checked: c.checked }, taskId: c.taskId, jdn: c.jdn, mechunachId: null, label: dayLabel };
    return { state: { kind: 'number', value: c.value ?? 0 }, taskId: c.taskId, jdn: c.jdn, mechunachId: null, label: dayLabel };
  }

  if (req.day !== undefined) return { error: `${label} is a weekly mission: drop --day` };
  if (m.activeRange && !isRangeActive(m.activeRange, week.weekStartJdn, today)) {
    return { error: `${label} is only active ${isoDate(m.activeRange.start)}..${isoDate(m.activeRange.end)}` };
  }
  if (m.kind === 'weeklyCheckbox') {
    if (m.disabled) return { error: `${label} is read-only on the site (e.g. verified by a tester)` };
    return { state: { kind: 'box', checked: m.checked }, taskId: m.taskId, jdn: m.jdn, mechunachId: m.mechunachId, label };
  }
  return { state: { kind: 'number', value: m.value ?? 0 }, taskId: m.taskId, jdn: m.jdn, mechunachId: null, label };
}

const sameState = (a: CellState, b: CellState): boolean =>
  a.kind === 'box' && b.kind === 'box' ? a.checked === b.checked : a.kind === 'number' && b.kind === 'number' && a.value === b.value;

const describe = (s: CellState): string => (s.kind === 'box' ? (s.checked ? 'checked' : 'unchecked') : `value ${s.value}`);

/** Validate a single mark against the live week. Pure — no network. */
export function planMark(week: MissionWeek, req: MarkRequest, today: Jdn): MarkDecision {
  if (req.remove && req.value !== undefined) return { kind: 'reject', reason: '--remove and --value are mutually exclusive (use --value 0 to clear a number)' };
  const t = targetState(week, req, today);
  if ('error' in t) return { kind: 'reject', reason: t.error };

  const childId = week.childId;
  const { taskId, jdn, label } = t;
  if (t.state.kind === 'box') {
    if (req.value !== undefined) return { kind: 'reject', reason: `${label} is a checkbox: drop --value` };
    const desired: CellState = { kind: 'box', checked: !req.remove };
    if (sameState(t.state, desired)) return { kind: 'noop', reason: `${label} is already ${describe(desired)}` };
    const isDaily = week.missions.find((m) => m.key === req.missionKey)?.kind === 'daily';
    const op: WriteOp = isDaily
      ? { op: req.remove ? 'deleteDaily' : 'addDaily', childId, taskId, jdn, label }
      : { op: req.remove ? 'deleteWeekly' : 'addWeekly', childId, taskId, jdn, mechunachId: t.mechunachId, label };
    return { kind: 'write', op, desired };
  }

  if (req.value === undefined && !req.remove) return { kind: 'reject', reason: `${label} is a number: pass --value N (or --remove to clear)` };
  const value = req.remove ? 0 : (req.value ?? 0);
  const desired: CellState = { kind: 'number', value };
  if (sameState(t.state, desired)) return { kind: 'noop', reason: `${label} is already ${describe(desired)}` };
  return { kind: 'write', op: { op: 'setNumber', childId, taskId, jdn, value, label }, desired };
}

async function execute(client: TzivosHashemClient, op: WriteOp): Promise<void> {
  switch (op.op) {
    case 'addDaily': return client.addDailyMark(op.childId, op.taskId, op.jdn);
    case 'deleteDaily': return client.deleteDailyMark(op.childId, op.taskId, op.jdn);
    case 'addWeekly': return client.addWeeklyMark(op.childId, op.taskId, op.jdn, op.mechunachId);
    case 'deleteWeekly': return client.deleteWeeklyMark(op.childId, op.taskId, op.jdn, op.mechunachId);
    case 'setNumber': return client.setNumber(op.childId, op.taskId, op.jdn, op.value);
  }
}

export function describeOp(op: WriteOp): string {
  const what = op.op === 'setNumber' ? `set ${op.value}` : op.op.startsWith('add') ? 'check' : 'uncheck';
  return `${what}: ${op.label}`;
}

export async function run(args: string[]): Promise<number> {
  let childId: number;
  let weekJdn: Jdn | undefined;
  let req: MarkRequest;
  let dryRun: boolean;
  try {
    const p = parseArgs(args, {
      string: ['day', 'value', 'week'],
      boolean: ['dry-run', 'remove'],
      alias: { d: 'day', v: 'value', w: 'week', n: 'dry-run' },
    });
    if (p.positionals.length > 2) throw new UsageError(`unexpected argument ${p.positionals[2] ?? ''}`);
    childId = parseChildId(p.positionals[0]);
    const missionKey = p.positionals[1];
    if (missionKey === undefined || !/^\d+:\d+$/.test(missionKey)) throw new UsageError('Missing or malformed <missionKey> (e.g. 1:0; see `th week`)');
    weekJdn = parseWeekArg(p.options.week);
    req = { missionKey, remove: p.flags.remove };
    if (p.options.day !== undefined) req.day = parseIntArg(p.options.day, '--day', { min: 0, max: 6 });
    if (p.options.value !== undefined) req.value = parseIntArg(p.options.value, '--value', { min: 0, max: 999 });
    dryRun = p.flags['dry-run'];
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }

  const client = await loggedInClient();
  let childName: string;
  try {
    childName = await requireOwnChild(client, childId);
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }
  const today = todayJdn();
  const week = await fetchWeek(client, childId, weekJdn);
  const decision = planMark(week, req, today);

  if (decision.kind === 'reject') {
    console.error(`refused: ${decision.reason}`);
    return 1;
  }
  if (decision.kind === 'noop') {
    console.log(`nothing to do: ${decision.reason}`);
    return 0;
  }
  console.log(`${dryRun ? '[dry-run] would ' : ''}${describeOp(decision.op)} (${childName})`);
  if (dryRun) return 0;

  await execute(client, decision.op);
  const awards = await client.updateMedalsRanks(childId);
  if (awards.medal) console.log('  medal awarded!');
  if (awards.rank) console.log(`  promoted! (rank ${String(awards.rank.rank_ord)})`);

  const after = await fetchWeek(client, childId, weekJdn);
  const check = targetState(after, req, today);
  if ('error' in check || !sameState(check.state, decision.desired)) {
    console.error(`UNVERIFIED: re-fetched page does not show ${describe(decision.desired)}${'error' in check ? ` (${check.error})` : ` (shows ${describe(check.state)})`}`);
    return 1;
  }
  console.log(`verified: ${describe(decision.desired)}`);
  return 0;
}

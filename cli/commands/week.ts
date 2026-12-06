import { DAY_LABELS, dateFromJdn } from '../../core/jdn.js';
import { fetchWeek } from '../../core/sync.js';
import type { DailyCell, Jdn, Mission, MissionWeek } from '../../core/types.js';
import { loggedInClient, parseArgs, parseChildId, parseWeekArg, requireOwnChild, todayJdn, UsageError, usageFail } from '../shared.js';

export const summary = 'Print a child\'s mission week as a table';
const USAGE = 'th week <childId> [--week <jdn|yyyy-mm-dd>] [--json]';

/** ISO yyyy-mm-dd for a JDN. */
export const isoDate = (jdn: Jdn): string => dateFromJdn(jdn).toISOString().slice(0, 10);

const cellGlyph = (c: DailyCell): string => {
  switch (c.state) {
    case 'box': return c.checked ? '■' : '□';
    case 'number': return c.value === null ? '_' : String(c.value);
    case 'unavailable': return '×';
    case 'future': return '·';
  }
};

const COL = 4;

function stateOf(m: Mission): string {
  if (m.kind === 'daily') return m.cells.map((c) => cellGlyph(c).padEnd(COL)).join('').trimEnd();
  const notes: string[] = [];
  if (m.kind === 'weeklyCheckbox') {
    notes.push(m.checked ? '■' : '□');
    if (m.disabled) notes.push('(read-only)');
  } else {
    notes.push(m.value === null ? '_' : String(m.value));
    if (m.quota) notes.push(`(quota ${m.quota.amount} ${m.quota.unit})`);
  }
  notes.push(`@${isoDate(m.jdn)}`);
  if (m.activeRange) notes.push(`[active ${isoDate(m.activeRange.start)}..${isoDate(m.activeRange.end)}]`);
  return notes.join(' ');
}

/** Human-readable table. Legend: ■ done □ open · future × n/a _ empty number. */
export function formatWeek(week: MissionWeek, today: Jdn): string {
  const nameW = Math.min(36, Math.max(...week.missions.map((m) => m.name.length), 4));
  const keyW = Math.max(...week.missions.map((m) => m.key.length), 3);
  const prefix = ' '.repeat(keyW + 3 + nameW + 1);
  const lines: string[] = [];
  lines.push(
    `Child ${week.childId} — week of ${isoDate(week.weekStartJdn)} (JDN ${week.weekStartJdn})` +
      (week.parsha ? ` — ${week.parsha}` : '') +
      (week.dateRangeLabel ? ` — ${week.dateRangeLabel}` : ''),
  );
  const days = DAY_LABELS.map((l, i) => (week.weekStartJdn + i === today ? `${l}*` : l).padEnd(COL)).join('');
  const dates = DAY_LABELS.map((_, i) => isoDate(week.weekStartJdn + i).slice(8).padEnd(COL)).join('');
  let section = '';
  for (const m of week.missions) {
    if (m.section !== section) {
      section = m.section;
      lines.push('', `── ${section}`);
      if (m.kind === 'daily') lines.push(`${prefix}${days.trimEnd()}`, `${prefix}${dates.trimEnd()}`);
    }
    const name = m.name.length > nameW ? `${m.name.slice(0, nameW - 1)}…` : m.name.padEnd(nameW);
    lines.push(`${m.key.padEnd(keyW)} ${m.mandatory ? '*' : ' '} ${name} ${stateOf(m)}`);
  }
  lines.push('', 'Legend: ■ done  □ open  · future (not writable yet)  × not applicable  _ empty  * mandatory / today');
  return lines.join('\n');
}

export async function run(args: string[]): Promise<number> {
  let childId: number;
  let weekJdn: Jdn | undefined;
  let json: boolean;
  try {
    const p = parseArgs(args, { string: ['week'], boolean: ['json'], alias: { w: 'week' } });
    if (p.positionals.length > 1) throw new UsageError(`unexpected argument ${p.positionals[1] ?? ''}`);
    childId = parseChildId(p.positionals[0]);
    weekJdn = parseWeekArg(p.options.week);
    json = p.flags.json;
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }
  const client = await loggedInClient();
  try {
    await requireOwnChild(client, childId);
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }
  const week = await fetchWeek(client, childId, weekJdn);
  console.log(json ? JSON.stringify(week, null, 2) : formatWeek(week, todayJdn()));
  return 0;
}

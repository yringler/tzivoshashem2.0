import type { GetChildrenResponse } from '../../core/types.js';
import { loggedInClient, parseArgs, UsageError, usageFail } from '../shared.js';

export const summary = 'List your children (id, name, grade, rank)';
const USAGE = 'th children [--json]';

export interface ChildRow {
  id: number;
  name: string;
  nameHe: string;
  grade: string;
  rank: string;
}

export function childRows(res: GetChildrenResponse): ChildRow[] {
  return Object.values(res.children)
    .map((c) => ({
      id: Number(c.user_id),
      name: `${c.first} ${c.last}`.trim(),
      nameHe: `${c.first_he ?? ''} ${c.last_he ?? ''}`.trim(),
      grade: String(c.grade ?? ''),
      rank: String(c.rank ?? ''),
    }))
    .sort((a, b) => a.id - b.id);
}

export function formatChildren(rows: readonly ChildRow[]): string {
  const header: ChildRow = { id: 0, name: 'NAME', nameHe: '', grade: 'GRADE', rank: 'RANK' };
  const all = [header, ...rows];
  const w = {
    id: Math.max(2, ...rows.map((r) => String(r.id).length)),
    name: Math.max(...all.map((r) => r.name.length)),
    grade: Math.max(...all.map((r) => r.grade.length)),
  };
  return all
    .map((r, i) =>
      [(i === 0 ? 'ID' : String(r.id)).padEnd(w.id), r.name.padEnd(w.name), r.grade.padEnd(w.grade), r.rank, r.nameHe]
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

export async function run(args: string[]): Promise<number> {
  let json: boolean;
  try {
    const parsed = parseArgs(args, { boolean: ['json'] });
    if (parsed.positionals.length > 0) throw new UsageError(`unexpected argument ${parsed.positionals[0] ?? ''}`);
    json = parsed.flags.json;
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }
  const client = await loggedInClient();
  const rows = childRows(await client.getChildren());
  if (json) console.log(JSON.stringify(rows, null, 2));
  else if (rows.length === 0) console.log('(no children on this account)');
  else console.log(formatChildren(rows));
  return 0;
}

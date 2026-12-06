/**
 * Lists mission and section names the kids glossary does not cover (docs/KIDS_APP_PLAN.md §3.4).
 *
 *   pnpm -F @th/kids-app exec tsx scripts/glossary-check.ts            # the reference sample week (default)
 *   TH_USER=… TH_PASS=… pnpm -F @th/kids-app exec tsx scripts/glossary-check.ts --live
 *                                                                      # every child, current week + 2 before (read-only)
 * Exit code 1 when something is unmatched.
 */
import { TzivosHashemClient } from '@th/core/client';
import { jdnFromDate, weekStartFriday } from '@th/core/jdn';
import { fetchWeek } from '@th/core/sync';
import type { Mission, MissionWeek } from '@th/core/types';
import { lookupItem, lookupSection } from '../web/src/content/glossary.js';

const fillable = (m: Mission): boolean => !(m.kind === 'weeklyCheckbox' && (m.disabled || m.mechunachId != null));

function check(label: string, week: MissionWeek, misses: Set<string>): void {
  for (const s of week.sections) if (lookupSection(s).kind !== 'glossary') misses.add(`section  ${JSON.stringify(s)}`);
  for (const m of week.missions) {
    if (!fillable(m)) continue;
    if (lookupItem(m.name, m.campaign).kind !== 'glossary') misses.add(`item     ${JSON.stringify(m.name)} (campaign ${m.campaign ?? '-'}, ${m.kind})`);
  }
  console.log(`checked ${label}: ${week.sections.length} sections, ${week.missions.length} rows`);
}

async function main(): Promise<number> {
  const misses = new Set<string>();
  if (process.argv.includes('--live')) {
    const user = process.env['TH_USER'];
    const pass = process.env['TH_PASS'];
    if (!user || !pass) {
      console.error('--live needs TH_USER and TH_PASS');
      return 2;
    }
    const client = new TzivosHashemClient();
    await client.login(user, pass);
    const children = Object.values((await client.getChildren()).children);
    const current = weekStartFriday(jdnFromDate(new Date()));
    for (const c of children) {
      for (const ws of [current, current - 7, current - 14]) {
        try {
          check(`child ${c.user_id} week ${ws}`, await fetchWeek(client, Number(c.user_id), ws), misses);
        } catch (e) {
          console.warn(`child ${c.user_id} week ${ws}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  } else {
    const { parsedSample } = await import('@th/testing/samples');
    check('reference sample', parsedSample(), misses);
  }
  if (misses.size === 0) {
    console.log('glossary: everything matched');
    return 0;
  }
  console.log(`glossary: ${misses.size} unmatched (they still show, with the site text and a campaign icon):`);
  for (const m of [...misses].sort()) console.log(`  ${m}`);
  return 1;
}

process.exitCode = await main();

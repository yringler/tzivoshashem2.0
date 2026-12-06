import { TzivosHashemClient } from './client.js';
import { jdnFromDate } from './jdn.js';
import { layoutHash, parseMissionPage } from './parseMissionPage.js';
import { syncSheet } from './sync.js';
import type { ScannedSheet } from './types.js';

async function main(): Promise<void> {
  const user = process.env['TH_USER'];
  const pass = process.env['TH_PASS'];
  if (!user || !pass) throw new Error('Set TH_USER and TH_PASS');

  const client = new TzivosHashemClient({ log: (m) => console.error('[th]', m) });
  await client.login(user, pass);

  const fam = await client.getChildren();
  for (const child of Object.values(fam.children)) {
    const childId = Number(child.user_id);
    const week = parseMissionPage(await client.getMissionPageHtml(childId), childId);
    console.log(`\n${child.first} ${child.last} — week from JDN ${week.weekStartJdn} (${week.parsha})`);
    for (const m of week.missions) {
      const state =
        m.kind === 'daily'
          ? m.cells.map((c) => (c.state === 'box' ? (c.checked ? '■' : '□') : c.state === 'number' ? (c.value ?? '_') : c.state === 'unavailable' ? '×' : '·')).join(' ')
          : m.kind === 'weeklyCheckbox' ? (m.checked ? '■' : '□') : String(m.value ?? '_');
      console.log(`  ${m.key.padEnd(6)} ${m.mandatory ? '*' : ' '} ${m.name.padEnd(34)} ${state}`);
    }

    // Example dry-run: pretend the paper said "Modeh Ani" was done today.
    const modeh = week.missions.find((m) => m.kind === 'daily' && m.name.includes('מודה'));
    if (modeh && modeh.kind === 'daily') {
      const today = jdnFromDate(new Date());
      const sheet: ScannedSheet = {
        childId,
        weekStartJdn: week.weekStartJdn,
        layoutHash: await layoutHash(week),
        cells: [{ missionKey: modeh.key, dayIndex: today - week.weekStartJdn, checked: true }],
      };
      const { plan } = await syncSheet(client, sheet, { todayJdn: today, dryRun: true });
      console.log('  dry-run plan:', plan.ops.map((o) => `${o.op} ${o.label}`), plan.skipped);
    }
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

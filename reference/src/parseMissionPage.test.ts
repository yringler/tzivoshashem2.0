import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMissionPage } from './parseMissionPage.js';
import { jdnFromYmd, weekStartFriday } from './jdn.js';

const html = readFileSync(new URL('../samples/getMissionPage.response.html', import.meta.url), 'utf8');

test('JDN matches site day IDs', () => {
  assert.equal(jdnFromYmd(2026, 12, 6), 2461381);
  assert.equal(weekStartFriday(2461381), 2461379);
});

test('parses sample week', () => {
  const w = parseMissionPage(html, 10001);
  assert.equal(w.weekStartJdn, 2461379);
  assert.equal(w.previousWeekJdn, 2461378);
  const daily = w.missions.filter((m) => m.kind === 'daily');
  assert.equal(daily.length, 24);
  for (const m of daily) assert.equal(m.kind === 'daily' && m.cells.length, 7);
  const hallel = daily.find((m) => m.name === 'הלל');
  assert.equal(hallel?.kind === 'daily' && hallel.cells[0]?.state, 'unavailable');
  const job = w.missions.find((m) => m.name === 'Weekly Job');
  assert.ok(job && job.kind === 'weeklyCheckbox' && job.taskId === 17902132 && job.jdn === 2461380);
  const tq = w.missions.find((m) => m.name === 'Tehillim Quota');
  assert.ok(tq && tq.kind === 'weeklyNumber' && tq.taskId === 18255439 && tq.quota?.amount === 12);
});

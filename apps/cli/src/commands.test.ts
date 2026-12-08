import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { childRows, formatChildren, run as runChildren } from './commands/children.js';
import { formatWeek, run as runWeek } from './commands/week.js';
import { planMark, run as runMark, type MarkRequest } from './commands/mark.js';
import { SAMPLE_TODAY_JDN, childrenSample, daily, missionPageHtml, sampleWeek, weeklyNumber } from '@th/testing/samples';

const today = SAMPLE_TODAY_JDN;
const req = (missionKey: string, rest: Partial<MarkRequest> = {}): MarkRequest => ({ missionKey, remove: false, ...rest });

describe('children', () => {
  test('rows and table', () => {
    const rows = childRows(childrenSample());
    expect(rows.map((r) => [r.id, r.name, r.grade, r.rank])).toEqual([
      [10001, 'Yosef K', '3', 'Major'],
      [10002, 'Dovid K', '2', 'Second Lieutenant'],
      [10003, 'Leah K', 'Pre1a', 'Private'],
    ]);
    const table = formatChildren(rows).split('\n');
    expect(table[0]).toMatch(/^ID\s+NAME\s+GRADE\s+RANK$/);
    expect(table[1]).toMatch(/^10001\s+Yosef K\s+3\s+Major\s+יוסף ק$/);
  });
});

describe('week', () => {
  test('formatWeek renders sections, day header and cell glyphs', () => {
    const out = formatWeek(sampleWeek(), today);
    expect(out).toContain('Child 10001 — week of 2026-12-04 (JDN 2461379)');
    expect(out).toContain('── Report Your Missions Daily');
    expect(out).toMatch(/F {3}ש {3}S\* {2}M {3}T {3}W {3}T/);
    expect(out).toMatch(/0:0[ *]+Report Missions\s+□ {3}□ {3}□ {3}· {3}· {3}· {3}·/);
    expect(out).toMatch(/2:4[ *]+הלל\s+× {3}□/);
    expect(out).toMatch(/4:0 .*_ {3}_ {3}_/);
    expect(out).toMatch(/6:0[ *]+Weekly Job\s+□ @2026-12-05/);
    expect(out).toMatch(/7:0 .*Tehillim Quota\s+_ \(quota 12 kapitelach\)/);
    expect(out).toMatch(/12:0 .*■ \(read-only\)/);
    expect(out).toMatch(/10:4 .*\[active 2026-12-09\.\.2026-12-10\]/);
    expect(out).not.toMatch(/admin/i);
  });
});

describe('planMark', () => {
  test('daily box: check today', () => {
    const d = planMark(sampleWeek(), req('0:0', { day: 2 }), today);
    expect(d).toMatchObject({ kind: 'write', op: { op: 'addDaily', childId: 10001, taskId: 17956563, jdn: 2461381 }, desired: { kind: 'box', checked: true } });
  });

  test('daily box: --remove on checked box → deleteDaily; on unchecked → noop', () => {
    const w = sampleWeek();
    const c = daily(w, '0:0').cells[0];
    if (c?.state !== 'box') throw new Error('fixture');
    c.checked = true;
    expect(planMark(w, req('0:0', { day: 0, remove: true }), today)).toMatchObject({ kind: 'write', op: { op: 'deleteDaily', jdn: 2461379 } });
    expect(planMark(w, req('0:0', { day: 1, remove: true }), today).kind).toBe('noop');
    expect(planMark(w, req('0:0', { day: 0 }), today)).toMatchObject({ kind: 'noop', reason: expect.stringMatching(/already checked/) });
  });

  test.each<[string, MarkRequest, RegExp]>([
    ['future day', req('0:0', { day: 3 }), /future/],
    ['future number day', req('4:0', { day: 6, value: 2 }), /future/],
    ['unavailable', req('2:4', { day: 0 }), /not applicable/],
    ['read-only', req('12:0', { remove: true }), /read-only/],
    ['out of active range', req('10:4'), /only active 2026-12-09\.\.2026-12-10/],
    ['unknown key', req('99:0'), /No mission 99:0/],
    ['daily without --day', req('0:0'), /--day/],
    ['weekly with --day', req('6:0', { day: 1 }), /drop --day/],
    ['value on checkbox', req('6:0', { value: 3 }), /checkbox/],
    ['number without value', req('7:0'), /--value/],
    ['remove + value', req('7:0', { value: 1, remove: true }), /mutually exclusive/],
  ])('rejects: %s', (_name, r, reason) => {
    const d = planMark(sampleWeek(), r, today);
    expect(d.kind).toBe('reject');
    if (d.kind === 'reject') expect(d.reason).toMatch(reason);
  });

  test('box dated after today is rejected even if it has an ID', () => {
    expect(planMark(sampleWeek(), req('0:0', { day: 2 }), today - 1).kind).toBe('reject');
  });

  test('numbers: set, same → noop, --remove → 0', () => {
    const w = sampleWeek();
    expect(planMark(w, req('7:0', { value: 12 }), today)).toMatchObject({ kind: 'write', op: { op: 'setNumber', taskId: 18255439, jdn: 2461380, value: 12 } });
    expect(planMark(w, req('4:0', { day: 1, value: 5 }), today)).toMatchObject({ kind: 'write', op: { op: 'setNumber', taskId: 18350548, jdn: 2461380, value: 5 } });
    expect(planMark(w, req('7:0', { remove: true }), today).kind).toBe('noop'); // already empty
    weeklyNumber(w, '7:0').value = 12;
    expect(planMark(w, req('7:0', { value: 12 }), today).kind).toBe('noop');
    expect(planMark(w, req('7:0', { remove: true }), today)).toMatchObject({ kind: 'write', op: { value: 0 } });
  });

  test('weekly checkbox add + in-range holiday item', () => {
    expect(planMark(sampleWeek(), req('6:0'), today)).toMatchObject({ kind: 'write', op: { op: 'addWeekly', taskId: 17902132, jdn: 2461380, mechunachId: null } });
    expect(planMark(sampleWeek(), req('10:4'), 2461384)).toMatchObject({ kind: 'write', op: { op: 'addWeekly' } });
  });
});

// ───────────── end-to-end with mocked fetch ─────────────

const KEY = btoa(`100001:${'c'.repeat(64)}`);

describe('commands (mocked site)', () => {
  let urls: string[];
  let out: string[];
  let err: string[];
  let pageAfterWrite: string;

  beforeEach(() => {
    urls = [];
    out = [];
    err = [];
    pageAfterWrite = missionPageHtml();
    let wrote = false;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 6, 12, 0));
    vi.stubEnv('TH_USER', 'parent');
    vi.stubEnv('TH_PASS', 'pw');
    vi.stubEnv('TH_DEBUG', '');
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      urls.push(url.pathname + url.search);
      switch (url.pathname) {
        case '/mobile/reg/ajax/auth.php':
          return new Response(KEY, { headers: [['set-cookie', 'PHPSESSID=s1; path=/']] });
        case '/mobile/reg/ajax/getChildren.php':
          return new Response(JSON.stringify(childrenSample()));
        case '/mobile/getMissionPage.php':
          return new Response(wrote ? pageAfterWrite : missionPageHtml());
        case '/add_functions.php':
        case '/delete_functions.php':
          wrote = true;
          return new Response('1');
        case '/ajax/updateMedalsRanks.php':
          return new Response('{}');
        default:
          return new Response('nope', { status: 404 });
      }
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test('th children', async () => {
    expect(await runChildren([])).toBe(0);
    expect(out.join('\n')).toContain('10002  Dovid K');
  });

  test('th week rejects a child not on the account (no mission fetch)', async () => {
    expect(await runWeek(['99999'])).toBe(2);
    expect(err.join('\n')).toMatch(/not on this account/);
    expect(urls.some((u) => u.startsWith('/mobile/getMissionPage.php'))).toBe(false);
  });

  test('th week --week yyyy-mm-dd in the current week fetches without d (the site cannot address it by d)', async () => {
    expect(await runWeek(['10001', '--week', '2026-12-06'])).toBe(0);
    expect(urls).toContain('/mobile/getMissionPage.php?id=10001&daily=false&desktop=true');
    expect(urls.some((u) => u.includes('getMissionPage') && u.includes('&d='))).toBe(false);
    expect(out.join('\n')).toContain('Report Missions');
  });

  test('th week fails when the site returns another week than asked', async () => {
    await expect(runWeek(['10001', '--week', '2026-11-27'])).rejects.toThrow(/no page for the week starting JDN 2461372/);
  });

  test('th mark --dry-run makes no write', async () => {
    expect(await runMark(['10001', '0:0', '--day', '2', '--dry-run'])).toBe(0);
    expect(out.join('\n')).toMatch(/\[dry-run\] would check: Report Your Missions Daily \/ Report Missions \[day 2, 2026-12-06\]/);
    expect(urls.some((u) => /_functions\.php/.test(u))).toBe(false);
  });

  test('th mark writes, recomputes medals once, re-fetches and verifies', async () => {
    pageAfterWrite = missionPageHtml().replace(/id='17956563:2461381:0'/, "id='17956563:2461381:1'");
    expect(pageAfterWrite).not.toBe(missionPageHtml());
    expect(await runMark(['10001', '0:0', '--day', '2'])).toBe(0);
    expect(urls.filter((u) => u.includes('_functions.php'))).toEqual([
      '/add_functions.php?function_name=add_daily_task_mark2&parameters=10001,17956563,2461381&update=1',
    ]);
    expect(urls.filter((u) => u === '/ajax/updateMedalsRanks.php')).toHaveLength(1);
    expect(urls.filter((u) => u.startsWith('/mobile/getMissionPage.php'))).toHaveLength(2);
    expect(out.join('\n')).toContain('verified: checked');
  });

  test('th mark reports UNVERIFIED (exit 1) when the re-fetch disagrees', async () => {
    expect(await runMark(['10001', '6:0'])).toBe(1);
    expect(err.join('\n')).toMatch(/UNVERIFIED/);
  });

  test('th mark refuses a future day without writing', async () => {
    expect(await runMark(['10001', '0:0', '--day', '5'])).toBe(1);
    expect(err.join('\n')).toMatch(/refused: .*future/);
    expect(urls.some((u) => u.includes('_functions.php'))).toBe(false);
  });

  test('th mark usage errors exit 2 before any network', async () => {
    expect(await runMark(['10001'])).toBe(2);
    expect(await runMark(['10001', '0:0', '--day', '7'])).toBe(2);
    expect(await runMark(['10001', '0:0', '--value', 'x'])).toBe(2);
    expect(await runMark(['10001', '0:0', '--bogus'])).toBe(2);
    expect(urls).toEqual([]);
  });

  test('nothing secret reaches stdout/stderr', async () => {
    vi.stubEnv('TH_DEBUG', '1');
    await runMark(['10001', '0:0', '--day', '2']);
    const all = [...out, ...err].join('\n');
    expect(all).toContain('[th] GET /add_functions.php');
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(encodeURIComponent(KEY));
    expect(all).not.toContain('PHPSESSID=s1');
    expect(all).not.toMatch(/password=pw/);
    expect(all).not.toContain('panel-heading');
  });
});

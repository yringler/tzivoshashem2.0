import { afterEach, describe, expect, test, vi } from 'vitest';
import { SAMPLE_CHILD_ID, SAMPLE_TODAY_JDN, SAMPLE_WEEK_START_JDN } from '@th/testing/samples';
import { rateLimit } from '@th/server/store';
import type { ApiErrorBody, KidsDailyItem, KidsWeeklyCheckItem, KidsWeeklyNumberItem, Mark, MarksResponse, WeekResponse } from '../../shared/contract.js';
import { createKidsApp } from './app.js';
import { KIDS_RATE } from './limits.js';
import { get, harness, makeEnv, meOf, NY_HEADERS, post, signedInConnected, type Harness, type KidsApp, type TestEnv } from './testing/harness.js';
import type { StatefulFakeSiteOptions } from '@th/testing/statefulFakeSite';

const W = SAMPLE_WEEK_START_JDN; // Friday
const TODAY = SAMPLE_TODAY_JDN; // Sunday
const CHILD = SAMPLE_CHILD_ID;

// Task ids from the sample week (they are the same in every week the fake site builds).
const MODEH_ANI = 17956555; // 1:0, daily box
const NEGEL_VASSER = 17956556; // 1:1, daily box
const PESUKIM_NUM = 18350548; // 4:0, daily number (every day)
const HALLEL = 18195519; // 2:4, day 0 unavailable
const LEARNING_WITH_PARENTS = 17902131; // 5:0, weekly number
const KABOLAS_SHABBOS = 17800158; // 8:0, weekly checkbox (Shabbos)
const REBBE_VIDEO = 17998330; // 5:2, weekly checkbox
const PASUK_LEARNED = 18348702; // 12:0, disabled (read-only)
const KINUS = 18196119; // 10:4, active range starts Thursday

afterEach(() => vi.unstubAllGlobals());

let n = 0;
const id = (): string => `mark${String(++n).padStart(8, '0')}`;
const dailyCheck = (taskId: number, dayJdn: number, missionKey = '1:0', checked = true): Mark => ({ clientMarkId: id(), missionKey, taskId, kind: 'dailyCheck', dayJdn, checked });
const dailyNumber = (taskId: number, dayJdn: number, value: number): Mark => ({ clientMarkId: id(), missionKey: '4:0', taskId, kind: 'dailyNumber', dayJdn, value });
const weeklyCheck = (taskId: number, missionKey = '8:0', checked = true): Mark => ({ clientMarkId: id(), missionKey, taskId, kind: 'weeklyCheck', checked });
const weeklyNumber = (taskId: number, value: number): Mark => ({ clientMarkId: id(), missionKey: '5:0', taskId, kind: 'weeklyNumber', value });

interface Ctx {
  h: Harness;
  app: KidsApp;
  env: TestEnv;
  cookie: string;
}

async function setup(siteOpts: Partial<StatefulFakeSiteOptions> = {}): Promise<Ctx> {
  const h = harness(siteOpts);
  const app = createKidsApp(h.deps());
  const env = makeEnv();
  const cookie = await signedInConnected(app, env, h.mail);
  return { h, app, env, cookie };
}

async function flush(c: Ctx, marks: Mark[], weekStartJdn = W, childId = CHILD): Promise<Response> {
  return c.app.fetch(post('/api/marks', { childId, weekStartJdn, marks }, c.cookie, { headers: NY_HEADERS }), c.env);
}

async function flushOk(c: Ctx, marks: Mark[], weekStartJdn = W): Promise<MarksResponse> {
  const res = await flush(c, marks, weekStartJdn);
  expect(res.status).toBe(200);
  return (await res.json()) as MarksResponse;
}

const statuses = (r: MarksResponse): string[] => r.results.map((x) => (x.status === 'rejected' ? `rejected:${x.reason}` : x.status));
const sitePaths = (c: Ctx): string[] => c.h.site.calls.map((x) => x.path);

function cellOf(r: { week: MarksResponse['week'] }, key: string, dayIndex: number) {
  const item = r.week.items.find((i) => i.key === key) as KidsDailyItem;
  return item.cells[dayIndex];
}

/** No untick was asked for in these flows, so nothing may be deleted, and no number is ever cleared. */
function expectNoRemovals(c: Ctx): void {
  expect(c.h.site.deletes).toEqual([]);
  expect(sitePaths(c).some((p) => p.includes('delete_'))).toBe(false);
  expect(c.h.site.writes.filter((w) => w.fn === 'add_mark' && w.value === 0)).toEqual([]);
}

describe('POST /api/marks: full flush on the stateful fake site', () => {
  test('writes in request order, one updateMedalsRanks, then re-fetch → saved, and the fresh week shows the marks', async () => {
    const c = await setup();
    const callsBefore = c.h.site.calls.length;
    const marks = [dailyCheck(NEGEL_VASSER, W + 2, '1:1'), dailyCheck(MODEH_ANI, W), dailyNumber(PESUKIM_NUM, W + 1, 4), weeklyCheck(KABOLAS_SHABBOS), weeklyNumber(LEARNING_WITH_PARENTS, 3)];
    const r = await flushOk(c, marks);
    expect(statuses(r)).toEqual(['saved', 'saved', 'saved', 'saved', 'saved']);
    expect(r.results.map((x) => x.clientMarkId)).toEqual(marks.map((m) => m.clientMarkId));
    expect(r.today).toEqual({ todayJdn: TODAY, source: 'client' });
    expect(r.awards).toEqual({ medal: false, rank: null });
    expect(r.week.status).toBe('open');

    // Order of site calls in this flush: ownership (children, cold cache) → validate fetch → 5 writes (request
    // order) → one medals → verify fetch.
    const flushCalls = sitePaths(c).slice(callsBefore).map((p) => p.split('?')[0]);
    expect(flushCalls).toEqual([
      '/mobile/reg/ajax/getChildren.php',
      '/mobile/getMissionPage.php',
      '/add_functions.php',
      '/add_functions.php',
      '/add_functions.php',
      '/add_functions.php',
      '/add_functions.php',
      '/ajax/updateMedalsRanks.php',
      '/mobile/getMissionPage.php',
    ]);
    expect(c.h.site.writes.map((w) => [w.fn, w.taskId, w.jdn, w.value ?? null])).toEqual([
      ['add_daily_task_mark2', NEGEL_VASSER, W + 2, null],
      ['add_daily_task_mark2', MODEH_ANI, W, null],
      ['add_mark', PESUKIM_NUM, W + 1, 4],
      ['add_task_mark', KABOLAS_SHABBOS, W + 1, null],
      ['add_mark', LEARNING_WITH_PARENTS, W + 2, 3],
    ]);
    expect(c.h.site.medalsCalls).toEqual([CHILD]);

    expect(cellOf(r, '1:0', 0)).toMatchObject({ state: 'box', checked: true });
    expect(cellOf(r, '1:1', 2)).toMatchObject({ state: 'box', checked: true });
    expect(cellOf(r, '4:0', 1)).toMatchObject({ state: 'number', value: 4 });
    expect(r.week.items.find((i) => i.key === '8:0')).toMatchObject({ checked: true, writable: true });
    expect((r.week.items.find((i) => i.key === '5:0') as KidsWeeklyNumberItem).value).toBe(3);

    // A later GET shows the same.
    const again = (await (await c.app.fetch(get(`/api/week/${CHILD}`, c.cookie, NY_HEADERS), c.env)).json()) as WeekResponse;
    expect(cellOf(again, '1:0', 0)).toMatchObject({ checked: true });
    expectNoRemovals(c);
  });

  test('re-sending the same marks: already, and nothing is written (no medals call either)', async () => {
    const c = await setup();
    await flushOk(c, [dailyCheck(MODEH_ANI, W), dailyNumber(PESUKIM_NUM, W, 5), weeklyCheck(KABOLAS_SHABBOS)]);
    const writes = c.h.site.writes.length;
    const callsBefore = c.h.site.calls.length;
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W), dailyNumber(PESUKIM_NUM, W, 5), weeklyCheck(KABOLAS_SHABBOS)]);
    expect(statuses(r)).toEqual(['already', 'already', 'already']);
    expect(c.h.site.writes.length).toBe(writes);
    expect(c.h.site.medalsCalls.length).toBe(1);
    // Only the validation fetch: it is also the returned week.
    expect(sitePaths(c).slice(callsBefore).map((p) => p.split('?')[0])).toEqual(['/mobile/getMissionPage.php']);
    expect(cellOf(r, '1:0', 0)).toMatchObject({ checked: true });
  });

  test('a past week in the window is writable; the marks land on that week', async () => {
    const c = await setup();
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W - 14), dailyCheck(MODEH_ANI, W - 8)], W - 14);
    expect(statuses(r)).toEqual(['saved', 'saved']);
    expect(r.week.weekStartJdn).toBe(W - 14);
    expect(cellOf(r, '1:0', 6)).toMatchObject({ checked: true });
    const cur = (await (await c.app.fetch(get(`/api/week/${CHILD}`, c.cookie, NY_HEADERS), c.env)).json()) as WeekResponse;
    expect((cur.week.items.find((i) => i.key === '1:0') as KidsDailyItem).cells.some((x) => x.state === 'box' && x.checked)).toBe(false);
  });
});

describe('window enforcement', () => {
  test('a week three back or in the future → 403 outside_window, before any write', async () => {
    const c = await setup();
    for (const wk of [W - 21, W + 7]) {
      const res = await flush(c, [dailyCheck(MODEH_ANI, wk)], wk);
      expect(res.status).toBe(403);
      expect(((await res.json()) as ApiErrorBody).code).toBe('outside_window');
    }
    expect(c.h.site.writes).toEqual([]);
  });

  test('future day in the current week → future; day in another week → not_found', async () => {
    const c = await setup();
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W + 3), dailyCheck(MODEH_ANI, W + 6), dailyCheck(MODEH_ANI, W - 7)]);
    expect(statuses(r)).toEqual(['rejected:future', 'rejected:future', 'rejected:not_found']);
    expect(c.h.site.writes).toEqual([]);
    expect(c.h.site.medalsCalls).toEqual([]);
  });

  test("a device claiming tomorrow's date cannot unlock tomorrow (zone date wins)", async () => {
    const c = await setup();
    const res = await c.app.fetch(
      post('/api/marks', { childId: CHILD, weekStartJdn: W, marks: [dailyCheck(MODEH_ANI, W + 3)] }, c.cookie, { headers: { 'X-Client-Date': '2026-12-07', 'X-Client-TZ': 'America/New_York' } }),
      c.env,
    );
    const r = (await res.json()) as MarksResponse;
    expect(r.today).toEqual({ todayJdn: TODAY, source: 'timezone' });
    expect(statuses(r)).toEqual(['rejected:future']);
  });

  test('without a zone, a date within a day of UTC is accepted (Monday in Asia is still +1 at most)', async () => {
    const c = await setup();
    const res = await c.app.fetch(
      post('/api/marks', { childId: CHILD, weekStartJdn: W, marks: [dailyCheck(MODEH_ANI, W + 3)] }, c.cookie, { headers: { 'X-Client-Date': '2026-12-07' } }),
      c.env,
    );
    const r = (await res.json()) as MarksResponse;
    expect(r.today).toEqual({ todayJdn: TODAY + 1, source: 'client' });
    // The fake site's own "today" is Sunday, so Monday is still a future cell on the live page.
    expect(statuses(r)).toEqual(['rejected:future']);
  });
});

describe('numbers only go up; boxes tick and untick', () => {
  test('numbers: lower → not_higher, equal → already, higher → saved; never a delete, never 0', async () => {
    const c = await setup();
    await flushOk(c, [dailyNumber(PESUKIM_NUM, W, 5), weeklyNumber(LEARNING_WITH_PARENTS, 9)]);
    const r = await flushOk(c, [dailyNumber(PESUKIM_NUM, W, 3), weeklyNumber(LEARNING_WITH_PARENTS, 9), dailyNumber(PESUKIM_NUM, W + 1, 2)]);
    expect(statuses(r)).toEqual(['rejected:not_higher', 'already', 'saved']);
    expect(cellOf(r, '4:0', 0)).toMatchObject({ value: 5 });
    const up = await flushOk(c, [dailyNumber(PESUKIM_NUM, W, 6)]);
    expect(statuses(up)).toEqual(['saved']);
    expectNoRemovals(c);
  });

  test('value 0 (or negative) is a 400 for the whole request; > 999 or fractions are invalid_value', async () => {
    const c = await setup();
    for (const value of [0, -3]) {
      const res = await flush(c, [dailyCheck(MODEH_ANI, W), dailyNumber(PESUKIM_NUM, W, value)]);
      expect(res.status).toBe(400);
      expect(((await res.json()) as ApiErrorBody).code).toBe('bad_request');
    }
    const r = await flushOk(c, [dailyNumber(PESUKIM_NUM, W, 1000), dailyNumber(PESUKIM_NUM, W + 1, 2.5)]);
    expect(statuses(r)).toEqual(['rejected:invalid_value', 'rejected:invalid_value']);
    expect(c.h.site.writes).toEqual([]);
    expectNoRemovals(c);
  });

  test('checked:false unticks a ticked box (daily and weekly) and is "already" on an empty one', async () => {
    const c = await setup();
    await flushOk(c, [dailyCheck(MODEH_ANI, W), weeklyCheck(REBBE_VIDEO, '5:2')]);
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W, '1:0', false), weeklyCheck(REBBE_VIDEO, '5:2', false), dailyCheck(NEGEL_VASSER, W, '1:1', false)]);
    expect(statuses(r)).toEqual(['saved', 'saved', 'already']);
    expect(cellOf(r, '1:0', 0)).toMatchObject({ state: 'box', checked: false });
    expect((r.week.items.find((i) => i.key === '5:2') as KidsWeeklyCheckItem).checked).toBe(false);
    expect(c.h.site.state.get(CHILD)?.has(`${MODEH_ANI}:${W}`)).toBe(false);
    expect(c.h.site.writes.filter((w) => w.fn.startsWith('delete_')).map((w) => w.fn)).toEqual(['delete_daily_task_mark2', 'delete_task_mark']);
    // Tick again after an untick.
    expect(statuses(await flushOk(c, [dailyCheck(MODEH_ANI, W)]))).toEqual(['saved']);
    expect(c.h.site.writes.filter((w) => w.fn === 'add_mark' && w.value === 0)).toEqual([]);
  });

  test('unticking follows the same rules as ticking: read-only, future and closed weeks are refused', async () => {
    const c = await setup();
    const r = await flushOk(c, [weeklyCheck(PASUK_LEARNED, '12:0', false), dailyCheck(MODEH_ANI, W + 3, '1:0', false)]);
    expect(statuses(r)).toEqual(['rejected:read_only', 'rejected:future']);
    expect(c.h.site.deletes).toEqual([]);
  });

  test('a request without checked means tick (older clients); checked must be a boolean', async () => {
    const c = await setup();
    const { checked: _drop, ...legacy } = dailyCheck(MODEH_ANI, W) as Extract<Mark, { kind: 'dailyCheck' }>;
    const res = await c.app.fetch(post('/api/marks', { childId: CHILD, weekStartJdn: W, marks: [legacy] }, c.cookie, { headers: NY_HEADERS }), c.env);
    expect(statuses((await res.json()) as MarksResponse)).toEqual(['saved']);
    for (const bad of [
      { ...legacy, clientMarkId: id(), checked: 'no' },
      { clientMarkId: id(), missionKey: '1:0', taskId: MODEH_ANI, kind: 'dailyUncheck', dayJdn: W },
    ]) {
      const r = await c.app.fetch(post('/api/marks', { childId: CHILD, weekStartJdn: W, marks: [bad] }, c.cookie, { headers: NY_HEADERS }), c.env);
      expect(r.status).toBe(400);
    }
    expectNoRemovals(c);
  });

  test('read-only, inactive, unavailable, unknown and mismatched controls are rejected without writing', async () => {
    const c = await setup();
    const r = await flushOk(c, [
      weeklyCheck(PASUK_LEARNED, '12:0'),
      weeklyCheck(KINUS, '10:4'),
      dailyCheck(HALLEL, W, '2:4'),
      dailyCheck(123456, W),
      weeklyCheck(MODEH_ANI, '1:0'),
      dailyNumber(MODEH_ANI, W, 3),
      dailyCheck(MODEH_ANI, W),
      dailyCheck(MODEH_ANI, W),
    ]);
    expect(statuses(r)).toEqual([
      'rejected:read_only',
      'rejected:inactive',
      'rejected:unavailable',
      'rejected:not_found',
      'rejected:kind_mismatch',
      'rejected:kind_mismatch',
      'saved',
      'rejected:duplicate',
    ]);
    expect(c.h.site.writes.map((w) => w.taskId)).toEqual([MODEH_ANI]);
  });

  test('a mark for a mission that disappeared from the page → not_found (the week changed)', async () => {
    const c = await setup();
    const r = await flushOk(c, [weeklyCheck(99999999, '5:9')]);
    expect(statuses(r)).toEqual(['rejected:not_found']);
  });
});

describe('request validation', () => {
  test('> 30 marks, empty, non-Friday week, bad ids, oversized bodies → 400 bad_request', async () => {
    const c = await setup();
    const many = Array.from({ length: 31 }, (_, i) => dailyCheck(MODEH_ANI, W + (i % 3)));
    const bodies: unknown[] = [
      { childId: CHILD, weekStartJdn: W, marks: many },
      { childId: CHILD, weekStartJdn: W, marks: [] },
      { childId: CHILD, weekStartJdn: W + 1, marks: [dailyCheck(MODEH_ANI, W)] },
      { childId: CHILD, weekStartJdn: W, marks: [{ ...dailyCheck(MODEH_ANI, W), clientMarkId: 'short' }] },
      { childId: CHILD, weekStartJdn: W, marks: [{ ...dailyCheck(MODEH_ANI, W), missionKey: 'x' }] },
      { childId: 'abc', weekStartJdn: W, marks: [dailyCheck(MODEH_ANI, W)] },
      { childId: CHILD, weekStartJdn: W, marks: [{ ...dailyCheck(MODEH_ANI, W), dayJdn: '2461379' }] },
      { childId: CHILD, weekStartJdn: W, marks: [{ ...weeklyNumber(LEARNING_WITH_PARENTS, 3), value: '3' }] },
    ];
    const dupId = dailyCheck(MODEH_ANI, W);
    bodies.push({ childId: CHILD, weekStartJdn: W, marks: [dupId, { ...dupId, dayJdn: W + 1 }] });
    for (const body of bodies) {
      const res = await c.app.fetch(post('/api/marks', body, c.cookie, { headers: NY_HEADERS }), c.env);
      expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(400);
      expect(((await res.json()) as ApiErrorBody).code).toBe('bad_request');
    }
    const huge = await c.app.fetch(post('/api/marks', JSON.stringify({ childId: CHILD, weekStartJdn: W, marks: [], pad: 'x'.repeat(17 * 1024) }), c.cookie), c.env);
    expect(huge.status).toBe(413);
    expect(((await huge.json()) as ApiErrorBody).code).toBe('bad_request');
    expect(c.h.site.writes).toEqual([]);
  });
});

describe('verify after write', () => {
  test('a write the site acknowledges but does not keep → unverified (current week stays open)', async () => {
    const c = await setup({ dropWrites: true });
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W), weeklyCheck(REBBE_VIDEO, '5:2')]);
    expect(statuses(r)).toEqual(['unverified', 'unverified']);
    expect(r.week.status).toBe('open');
    expect(cellOf(r, '1:0', 0)).toMatchObject({ checked: false });
  });

  test('write errors → failed; others in the batch still saved; medals still once', async () => {
    let k = 0;
    const c = await setup({ failRate: 0.5, random: () => (k++ % 2 === 0 ? 0 : 0.9) });
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W), dailyCheck(MODEH_ANI, W + 1), dailyCheck(MODEH_ANI, W + 2)]);
    expect(statuses(r)).toEqual(['failed', 'saved', 'failed']);
    expect(c.h.site.medalsCalls).toEqual([CHILD]);
  });

  test('all writes failing in the current week → failed, no medals call, week not closed', async () => {
    const c = await setup({ failRate: 1, random: () => 0 });
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W)]);
    expect(statuses(r)).toEqual(['failed']);
    expect(r.week.status).toBe('open');
    expect(c.h.site.medalsCalls).toEqual([]);
    const again = await flushOk(c, [dailyCheck(MODEH_ANI, W + 1)]);
    expect(statuses(again)).toEqual(['failed']);
  });
});

describe('closed past weeks', () => {
  test('site refuses a past-week write → failed + status closed; the next flush and GET see week_closed / closed', async () => {
    const c = await setup({ closedPastWeeks: true });
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W - 7), dailyCheck(NEGEL_VASSER, W - 6, '1:1')], W - 7);
    expect(statuses(r)).toEqual(['failed', 'failed']);
    expect(r.week.status).toBe('closed');
    expect((r.week.items.find((i) => i.key === '1:0') as KidsDailyItem).cells.some((x) => x.state === 'box' && x.writable)).toBe(false);
    expect((r.week.items.find((i) => i.key === '8:0') as KidsWeeklyCheckItem).writable).toBe(false);

    const writes = c.h.site.writes.length;
    const next = await flushOk(c, [dailyCheck(MODEH_ANI, W - 5)], W - 7);
    expect(statuses(next)).toEqual(['rejected:week_closed']);
    expect(next.week.status).toBe('closed');
    expect(c.h.site.writes.length).toBe(writes);

    const wk = (await (await c.app.fetch(get(`/api/week/${CHILD}?week=${W - 7}`, c.cookie, NY_HEADERS), c.env)).json()) as WeekResponse;
    expect(wk.week.status).toBe('closed');
    // The current week is unaffected.
    const cur = await flushOk(c, [dailyCheck(MODEH_ANI, W)]);
    expect(statuses(cur)).toEqual(['saved']);
    expect(cur.week.status).toBe('open');
  });

  test('a past week where every write errored (error page, not a refusal) stays open; the marks come back failed', async () => {
    const c = await setup();
    const inner = c.h.site.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/add_functions.php')) return new Response('<html>Too many requests</html>');
      return inner(input, init);
    });
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W - 7), dailyCheck(NEGEL_VASSER, W - 6, '1:1')], W - 7);
    expect(statuses(r)).toEqual(['failed', 'failed']);
    expect(r.week.status).toBe('open');
    vi.stubGlobal('fetch', inner);
    const again = await flushOk(c, [dailyCheck(MODEH_ANI, W - 7)], W - 7);
    expect(statuses(again)).toEqual(['saved']);
  });

  test('a past week where at least one write stuck stays open', async () => {
    let k = 0;
    const c = await setup({ failRate: 0.5, random: () => (k++ === 0 ? 0 : 0.9) });
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W - 7), dailyCheck(MODEH_ANI, W - 6)], W - 7);
    expect(statuses(r)).toEqual(['failed', 'saved']);
    expect(r.week.status).toBe('open');
  });
});

describe('numbers only go up', () => {
  test('a concurrent lower write that lands after ours is raised back once', async () => {
    const c = await setup();
    const inner = c.h.site.fetch;
    let raced = false;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const res = await inner(input, init);
      if (!raced && url.includes('function_name=add_mark') && url.includes(`${LEARNING_WITH_PARENTS}`)) {
        raced = true; // another device writes 4 right after our 5
        await inner(url.replace(/(parameters=[^&]*,)5(&|$)/, '$14$2'), init);
      }
      return res;
    });
    const r = await flushOk(c, [weeklyNumber(LEARNING_WITH_PARENTS, 5)]);
    expect(raced).toBe(true);
    expect(statuses(r)).toEqual(['saved']);
    expect((r.week.items.find((i) => i.key === '5:0') as KidsWeeklyNumberItem).value).toBe(5);
    expectNoRemovals(c);
  });
});

describe('awards', () => {
  test('medal reported by updateMedalsRanks → awards.medal', async () => {
    const c = await setup({ medalEvery: 2 });
    expect((await flushOk(c, [dailyCheck(MODEH_ANI, W)])).awards.medal).toBe(false);
    expect((await flushOk(c, [dailyCheck(MODEH_ANI, W + 1)])).awards).toEqual({ medal: true, rank: null });
  });

  test('promotion → children re-read (cache bypassed) and the new rank returned', async () => {
    const c = await setup({ rankEvery: 1, medalEvery: 0 });
    // Warm the children cache, then let the site promote the child.
    await c.app.fetch(get('/api/children', c.cookie), c.env);
    const kids = c.h.site.options.accounts['alice@example.com']?.children.children[String(CHILD)];
    if (!kids) throw new Error('fixture');
    kids.rank = 'Colonel';
    kids.rankOrd = '8';
    const before = c.h.site.calls.filter((x) => x.path === '/mobile/reg/ajax/getChildren.php').length;
    const r = await flushOk(c, [dailyCheck(MODEH_ANI, W)]);
    expect(r.awards).toEqual({ medal: false, rank: { name: 'Colonel', ord: 8 } });
    expect(c.h.site.calls.filter((x) => x.path === '/mobile/reg/ajax/getChildren.php').length).toBe(before + 1);
  });
});

describe('limits and the per-child lock', () => {
  test('daily marks budget (cost = batch size) → 429 rate_limited with Retry-After', async () => {
    const c = await setup();
    const me = await meOf(c.app, c.env, c.cookie);
    await rateLimit(c.env.DB, `kidsMarks:${me.userId}`, KIDS_RATE.kidsMarks, Date.parse('2026-12-06T17:00:00Z'), KIDS_RATE.kidsMarks.max - 1);
    const ok = await flush(c, [dailyCheck(MODEH_ANI, W)]);
    expect(ok.status).toBe(200);
    const res = await flush(c, [dailyCheck(MODEH_ANI, W + 1), dailyCheck(MODEH_ANI, W + 2)]);
    expect(res.status).toBe(429);
    const body = (await res.json()) as ApiErrorBody;
    expect(body.code).toBe('rate_limited');
    expect(body.retryAfter).toBeGreaterThan(0);
    expect(res.headers.get('Retry-After')).toBe(String(body.retryAfter));
  });

  test('the daily marks budget is charged only for real writes (not busy retries or marks already there)', async () => {
    const c = await setup();
    const me = await meOf(c.app, c.env, c.cookie);
    await rateLimit(c.env.DB, `kidsMarks:${me.userId}`, KIDS_RATE.kidsMarks, Date.parse('2026-12-06T17:00:00Z'), KIDS_RATE.kidsMarks.max - 1);
    const release = c.app.runtime.locks.tryAcquire(me.userId, CHILD);
    for (let k = 0; k < 3; k++) expect((await flush(c, [dailyCheck(MODEH_ANI, W), dailyCheck(MODEH_ANI, W + 1)])).status).toBe(409);
    release?.();
    expect((await flush(c, [dailyCheck(MODEH_ANI, W)])).status).toBe(200); // uses the last unit
    expect((await flush(c, [dailyCheck(MODEH_ANI, W)])).status).toBe(200); // already there: free
    expect((await flush(c, [dailyCheck(MODEH_ANI, W + 1)])).status).toBe(429);
  });

  test('flush requests per hour', async () => {
    const c = await setup();
    const me = await meOf(c.app, c.env, c.cookie);
    await rateLimit(c.env.DB, `kidsFlush:${me.userId}`, KIDS_RATE.kidsFlush, Date.parse('2026-12-06T17:00:00Z'), KIDS_RATE.kidsFlush.max);
    const res = await flush(c, [dailyCheck(MODEH_ANI, W)]);
    expect(res.status).toBe(429);
    expect(c.h.site.writes).toEqual([]);
  });

  test('a second flush for the same child while one runs → 409 busy (retryAfter 2); other children are not blocked', async () => {
    const c = await setup();
    const me = await meOf(c.app, c.env, c.cookie);
    const release = c.app.runtime.locks.tryAcquire(me.userId, CHILD);
    expect(release).not.toBeNull();
    const res = await flush(c, [dailyCheck(MODEH_ANI, W)]);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'busy', retryAfter: 2 });
    expect(res.headers.get('Retry-After')).toBe('2');
    expect((await flush(c, [dailyCheck(MODEH_ANI, W)], W, CHILD + 1)).status).toBe(200);
    release?.();
    expect((await flush(c, [dailyCheck(MODEH_ANI, W)])).status).toBe(200);
    expect(c.app.runtime.locks.isHeld(me.userId, CHILD)).toBe(false);
  });

  test('the lock is released when a flush fails', async () => {
    const c = await setup();
    const me = await meOf(c.app, c.env, c.cookie);
    const inner = c.h.site.fetch;
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('network down');
    });
    const res = await flush(c, [dailyCheck(MODEH_ANI, W)]);
    expect(res.status).toBe(502);
    expect(((await res.json()) as ApiErrorBody).code).toBe('site_unreachable');
    expect(c.app.runtime.locks.isHeld(me.userId, CHILD)).toBe(false);
    vi.stubGlobal('fetch', inner);
    expect((await flush(c, [dailyCheck(MODEH_ANI, W)])).status).toBe(200);
  });
});

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp, defaultDeps, type Deps, type Env } from './app.js';
import { childrenSample, missionPageHtml, sampleWeek, SAMPLE_CHILD_ID, SAMPLE_WEEK_START_JDN } from '../../test/samples.js';
import { layoutHash } from '../../core/parseMissionPage.js';
import type { NumberReading } from '../../scan/claude.js';
import type { ScannedSheet, WriteOp } from '../../core/types.js';

const ORIGIN = 'https://app.example';

class MemKV {
  readonly m = new Map<string, string>();
  async get(k: string): Promise<string | null> {
    return this.m.get(k) ?? null;
  }
  async put(k: string, val: string): Promise<void> {
    this.m.set(k, val);
  }
}

function makeEnv(): Env & { LAYOUTS: MemKV } {
  const assets = {
    fetch: async (req: Request | string) => {
      const url = new URL(typeof req === 'string' ? req : req.url);
      if (url.pathname === '/' || url.pathname === '/index.html') return new Response('<!doctype html><p>app</p>', { headers: { 'Content-Type': 'text/html' } });
      return new Response('nope', { status: 404 });
    },
  };
  return {
    TH_USER: 'parent@example.com',
    TH_PASS: 'site-pass',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    APP_PASSWORD: 'correct horse',
    TIMEZONE: 'America/New_York',
    LAYOUTS: new MemKV(),
    ASSETS: assets,
  } as unknown as Env & { LAYOUTS: MemKV };
}

/** Fake tzivoshashem.com behind global fetch. */
function fakeSite() {
  const calls: string[] = [];
  let sessionValid = true;
  const adminKey = btoa('100001:' + 'ab'.repeat(32));
  const f = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'tzivoshashem.com') throw new Error(`unexpected host ${url.hostname}`);
    calls.push(url.pathname + (url.search.includes('function_name') ? url.search : ''));
    const cookie = new Headers(init?.headers).get('Cookie') ?? '';
    if (url.pathname === '/mobile/reg/ajax/auth.php') {
      sessionValid = true;
      return new Response(adminKey, { headers: { 'Set-Cookie': 'PHPSESSID=0123456789abcdef0123456789abcdef; path=/' } });
    }
    if (!cookie.includes('PHPSESSID') || !sessionValid) return new Response('<html>login</html>');
    if (url.pathname === '/mobile/reg/ajax/getChildren.php') return new Response(JSON.stringify(childrenSample()));
    if (url.pathname === '/mobile/getMissionPage.php') return new Response(missionPageHtml());
    if (url.pathname === '/add_functions.php' || url.pathname === '/delete_functions.php') return new Response('1');
    if (url.pathname === '/ajax/updateMedalsRanks.php') return new Response('{}');
    return new Response('404', { status: 404 });
  });
  return { fetch: f, calls, expire: () => void (sessionValid = false) };
}

const now = new Date('2026-12-06T17:00:00Z'); // Sunday in New York ⇒ todayJdn = 2461381

function deps(over: Partial<Deps> = {}): Deps {
  return { ...defaultDeps, now: () => now, loginFailDelayMs: 0, ...over };
}

async function signIn(app: ReturnType<typeof createApp>, env: Env): Promise<string> {
  const res = await app.fetch(
    new Request(`${ORIGIN}/login`, { method: 'POST', body: new URLSearchParams({ password: 'correct horse', next: '/' }), headers: { Origin: ORIGIN } }),
    env,
  );
  expect(res.status).toBe(303);
  const set = res.headers.get('Set-Cookie') ?? '';
  expect(set).toMatch(/HttpOnly/);
  expect(set).toMatch(/Secure/);
  expect(set).toMatch(/SameSite=Strict/);
  return set.split(';')[0] ?? '';
}

const get = (path: string, cookie?: string) => new Request(`${ORIGIN}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
const post = (path: string, body: unknown, cookie: string, origin = ORIGIN) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', body: JSON.stringify(body), headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: origin } });

let site: ReturnType<typeof fakeSite>;
beforeEach(() => {
  site = fakeSite();
  vi.stubGlobal('fetch', site.fetch);
});
afterEach(() => vi.unstubAllGlobals());

async function sheetWith(cells: ScannedSheet['cells']): Promise<ScannedSheet> {
  return { childId: SAMPLE_CHILD_ID, weekStartJdn: SAMPLE_WEEK_START_JDN, layoutHash: await layoutHash(sampleWeek()), cells };
}

describe('app gate', () => {
  test('everything requires the app password; no-store everywhere', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const api = await app.fetch(get('/api/children'), env);
    expect(api.status).toBe(401);
    expect(api.headers.get('Cache-Control')).toBe('no-store');
    const page = await app.fetch(get('/'), env);
    expect(page.status).toBe(401);
    expect(await page.text()).toContain('name="password"');
    expect((await app.fetch(get('/print/all'), env)).status).toBe(401);
    expect((await app.fetch(get('/api/layout/abc'), env)).status).toBe(401);
    expect(site.calls).toHaveLength(0);
  });

  test('wrong password rejected; right one sets a signed cookie; tampering is rejected', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const bad = await app.fetch(new Request(`${ORIGIN}/login`, { method: 'POST', body: new URLSearchParams({ password: 'nope' }) }), env);
    expect(bad.status).toBe(401);
    expect(bad.headers.get('Set-Cookie')).toBeNull();
    const cookie = await signIn(app, env);
    const ok = await app.fetch(get('/api/children', cookie), env);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { children: { id: number }[]; todayJdn: number };
    expect(body.children.map((c) => c.id)).toEqual([10001, 10002, 10003]);
    expect(body.todayJdn).toBe(2461381);
    expect(JSON.stringify(body)).not.toContain('admin_id');
    const tampered = cookie.replace(/=(\d)/, (_m, d: string) => `=${(Number(d) + 1) % 10}`);
    expect((await app.fetch(get('/api/children', tampered), env)).status).toBe(401);
    // a different APP_PASSWORD invalidates old cookies
    expect((await app.fetch(get('/api/children', cookie), { ...env, APP_PASSWORD: 'changed' })).status).toBe(401);
    // static assets are served only behind the gate
    const index = await app.fetch(get('/', cookie), env);
    expect(index.status).toBe(200);
    expect(index.headers.get('Cache-Control')).toBe('no-store');
  });

  test('cross-origin POSTs are refused', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env);
    const res = await app.fetch(post('/api/plan', {}, cookie, 'https://evil.example'), env);
    expect(res.status).toBe(403);
  });
});

describe('api', () => {
  test('refuses children that are not in the family', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env);
    const res = await app.fetch(get('/api/week/99999', cookie), env);
    expect(res.status).toBe(404);
    expect(site.calls.some((c) => c.includes('getMissionPage'))).toBe(false);
  });

  test('re-logs in when the cached tzivoshashem session expires', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env);
    expect((await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}`, cookie), env)).status).toBe(200);
    site.expire();
    const res = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}?week=2461379`, cookie), env);
    expect(res.status).toBe(200);
    expect(site.calls.filter((c) => c.endsWith('auth.php')).length).toBe(2);
  });

  test('plan → apply: refuses a changed plan, applies the approved one, reports unverified', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env);
    const sheet = await sheetWith([
      { missionKey: '0:0', dayIndex: 0, checked: true, confidence: 1 },
      { missionKey: '0:0', dayIndex: 5, checked: true, confidence: 1 }, // future day
    ]);
    const planRes = await app.fetch(post('/api/plan', { sheet, allowRemovals: false }, cookie), env);
    expect(planRes.status).toBe(200);
    const { plan, layoutMismatch } = (await planRes.json()) as { plan: { ops: WriteOp[]; skipped: { reason: string }[] }; layoutMismatch: boolean };
    expect(layoutMismatch).toBe(false);
    expect(plan.ops).toEqual([expect.objectContaining({ op: 'addDaily', childId: SAMPLE_CHILD_ID, jdn: SAMPLE_WEEK_START_JDN })]);
    expect(plan.skipped).toEqual([expect.objectContaining({ reason: 'future day' })]);

    // The user approved a different plan → 409, nothing written.
    const tampered = [{ ...plan.ops[0], jdn: SAMPLE_WEEK_START_JDN + 1 }];
    const refused = await app.fetch(post('/api/apply', { sheet, expectedOps: tampered }, cookie), env);
    expect(refused.status).toBe(409);
    expect(site.calls.some((c) => c.startsWith('/add_functions'))).toBe(false);
    const extra = await app.fetch(post('/api/apply', { sheet, expectedOps: [] }, cookie), env);
    expect(extra.status).toBe(409);

    const applied = await app.fetch(post('/api/apply', { sheet, expectedOps: plan.ops }, cookie), env);
    expect(applied.status).toBe(200);
    const result = (await applied.json()) as { done: WriteOp[]; failed: unknown[]; unverified: WriteOp[] };
    expect(result.done).toHaveLength(1);
    expect(result.failed).toHaveLength(0);
    const writes = site.calls.filter((c) => c.startsWith('/add_functions'));
    expect(writes).toEqual([`/add_functions.php?function_name=add_daily_task_mark2&parameters=10001,17956563,${SAMPLE_WEEK_START_JDN}&update=1`]);
    expect(site.calls.filter((c) => c === '/ajax/updateMedalsRanks.php')).toHaveLength(1);
    // The fake site never persists, so the re-fetch reports the write as unverified.
    expect(result.unverified).toHaveLength(1);
  });

  test('bad sheets are 400', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env);
    const sheet = await sheetWith([{ missionKey: '5:0', value: 5000 }]);
    expect((await app.fetch(post('/api/plan', { sheet }, cookie), env)).status).toBe(400);
  });

  test('read-numbers forwards crops to the reader with the API key', async () => {
    const seen: { n: number; apiKey: string }[] = [];
    const app = createApp(
      deps({
        readNumbers: async (crops, opts): Promise<NumberReading[]> => {
          seen.push({ n: crops.length, apiKey: opts.apiKey });
          return crops.map((c) => ({ missionKey: c.missionKey, value: 4, confidence: 0.9 }));
        },
      }),
    );
    const env = makeEnv();
    const cookie = await signIn(app, env);
    const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 1, 2));
    const res = await app.fetch(post('/api/read-numbers', { crops: [{ missionKey: '5:0', png }] }, cookie), env);
    expect(res.status).toBe(200);
    expect(seen).toEqual([{ n: 1, apiKey: 'sk-ant-test' }]);
    expect(((await res.json()) as { readings: NumberReading[] }).readings[0]?.value).toBe(4);
  });

  test('print stores the layout in KV; layout route serves it', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env);
    const hash = await layoutHash(sampleWeek());
    expect((await app.fetch(get(`/api/layout/${hash}`, cookie), env)).status).toBe(404);
    const res = await app.fetch(get(`/print/${SAMPLE_CHILD_ID}?week=2461379&autoprint=1`, cookie), env);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain('print()');
    expect(page).not.toMatch(/PHPSESSID|admin=/);
    expect(env.LAYOUTS.m.has(hash)).toBe(true);
    const lay = await app.fetch(get(`/api/layout/${hash}`, cookie), env);
    expect(lay.status).toBe(200);
    expect(((await lay.json()) as { layoutHash: string }).layoutHash).toBe(hash);
  });

  test('scan-official reads the image and plans additively', async () => {
    const app = createApp(
      deps({
        readOfficialSheet: async (_img, week) => ({
          sheet: { childId: week.childId, weekStartJdn: week.weekStartJdn, layoutHash: await layoutHash(week), cells: [{ missionKey: '0:0', dayIndex: 1, checked: true, confidence: 0.9 }] },
          review: [],
        }),
      }),
    );
    const env = makeEnv();
    const cookie = await signIn(app, env);
    const res = await app.fetch(post('/api/scan-official', { childId: SAMPLE_CHILD_ID, week: '2026-12-04', mediaType: 'image/jpeg', image: btoa('jpegbytes') }, cookie), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { plan: { ops: WriteOp[] } };
    expect(body.plan.ops).toEqual([expect.objectContaining({ op: 'addDaily', jdn: SAMPLE_WEEK_START_JDN + 1 })]);
  });
});

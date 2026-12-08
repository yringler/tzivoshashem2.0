import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SAMPLE_CHILD_ID, SAMPLE_TODAY_JDN, SAMPLE_WEEK_START_JDN } from '@th/testing/samples';
import type { ApiErrorBody, ChildrenResponse, KidsDailyItem, KidsWeeklyCheckItem, MeResponse, WeekResponse } from '../../shared/contract.js';
import { createFakeRelay, FAKE_RELAY_KEY, FAKE_RELAY_URL } from '@th/testing/fakeRelay';
import { createKidsApp, defaultDeps } from './app.js';
import { A, B, get, harness, makeEnv, mergeCookies, NY_HEADERS, ORIGIN, post, signIn, signInFull, signedInConnected } from './testing/harness.js';

const W = SAMPLE_WEEK_START_JDN;
const BOB_CHILD = SAMPLE_CHILD_ID + 10000;

afterEach(() => vi.unstubAllGlobals());

async function errorOf(res: Response): Promise<ApiErrorBody> {
  return (await res.json()) as ApiErrorBody;
}

describe('auth required', () => {
  test('every kids API route is 401 signed_out without a session; no-store', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    for (const p of ['/api/me', '/api/children', `/api/week/${SAMPLE_CHILD_ID}`]) {
      const r = await app.fetch(get(p), env);
      expect(r.status).toBe(401);
      expect(r.headers.get('Cache-Control')).toBe('no-store');
      expect(await errorOf(r)).toMatchObject({ code: 'signed_out' });
    }
    for (const [p, body] of [['/api/marks', { childId: 1, weekStartJdn: W, marks: [] }], ['/api/th/connect', { password: 'x' }]] as const) {
      const r = await app.fetch(post(p, body), env);
      expect(r.status).toBe(401);
      expect(await errorOf(r)).toMatchObject({ code: 'signed_out' });
    }
    // A forged / stale cookie is not a session.
    const forged = await app.fetch(get('/api/me', '__Secure-better-auth.session_token=abc.def'), env);
    expect(forged.status).toBe(401);
    expect(h.site.calls.length).toBe(0);
  });

  test('no disconnect, delete, print, AI or layout routes exist here', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env, h.mail);
    for (const [method, p] of [['POST', '/api/th/disconnect'], ['POST', '/api/account/delete'], ['GET', '/print/all'], ['POST', '/api/read-numbers'], ['POST', '/api/apply'], ['GET', '/api/layout/x']] as const) {
      const req = method === 'GET' ? get(p, cookie) : post(p, {}, cookie);
      const r = await app.fetch(req, env);
      if (p.startsWith('/api/')) {
        expect(r.status).toBe(404);
        expect(await errorOf(r)).toMatchObject({ code: 'bad_request' });
      } else {
        expect(r.headers.get('Content-Type')).toMatch(/text\/html/); // SPA shell, no data
      }
    }
  });

  test('only allow-listed Better Auth routes; cross-origin POSTs refused', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    expect((await app.fetch(post('/api/auth/sign-up/email', { email: A, password: 'x'.repeat(12), name: 'x' }), env)).status).toBe(404);
    const cross = await app.fetch(post('/api/auth/sign-in/magic-link', { email: A, callbackURL: '/' }, '', { origin: 'https://evil.example' }), env);
    expect(cross.status).toBe(403);
    expect(await errorOf(cross)).toMatchObject({ code: 'cross_origin' });
    expect(h.mail.sent.length).toBe(0);
  });

  test('magic link points at the kids /auth/confirm page; session cookie is HttpOnly, Secure, SameSite=Lax, host-only', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const { verified } = await signInFull(app, env, h.mail, A);
    expect(h.mail.sent.at(-1)?.text).toContain(`${ORIGIN}/auth/confirm?`);
    const line = verified.headers.getSetCookie().find((l) => l.includes('session_token')) ?? '';
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/Secure/i);
    expect(line).toMatch(/SameSite=Lax/i);
    expect(line).not.toMatch(/Domain=/i);
  });

  test('/auth/confirm is the kids-styled page (English title, sign-in button, no script)', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const res = await app.fetch(new Request(`${ORIGIN}/auth/confirm?token=abcdefgh12345678&callbackURL=/`), makeEnv());
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('My Missions');
    expect(body).toContain('Sign in');
    expect(body).not.toMatch(/[\u0590-\u05FF]/);
    expect(body).toContain('/api/auth/magic-link/verify?token=abcdefgh12345678');
    expect(body).not.toMatch(/<script/i);
    expect(res.headers.get('Content-Security-Policy')).toContain("font-src 'self'");
    expect(res.headers.get('Content-Security-Policy')).not.toContain('script-src');
  });

  test('magic-link requests share the per-email limit (5/hour)', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    for (let i = 0; i < 5; i++) expect((await app.fetch(post('/api/auth/sign-in/magic-link', { email: A, callbackURL: '/' }), env)).status).toBe(200);
    const sixth = await app.fetch(post('/api/auth/sign-in/magic-link', { email: A, callbackURL: '/' }), env);
    expect(sixth.status).toBe(429);
    expect(await errorOf(sixth)).toMatchObject({ code: 'rate_limited' });
  });
});

describe('cross-subdomain cookies (COOKIE_DOMAIN)', () => {
  test('COOKIE_DOMAIN set → Set-Cookie carries Domain=example.org', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv({ COOKIE_DOMAIN: 'example.org', TRUSTED_ORIGINS: 'https://sheets.example.org' });
    const { verified } = await signInFull(app, env, h.mail, A);
    const line = verified.headers.getSetCookie().find((l) => l.includes('session_token')) ?? '';
    expect(line).toMatch(/Domain=\.?example\.org/i);
  });

  test('a session issued on the sibling (sheets) origin is accepted by the kids app: same secret, same DB', async () => {
    const h = harness();
    const shared = makeEnv({ COOKIE_DOMAIN: 'example.org' });
    const sheetsOrigin = 'https://sheets.example.org';
    // An auth instance whose base URL is the sheets origin issues the cookie …
    const sheetsSide = createKidsApp(h.deps());
    const { jar } = await signInFull(sheetsSide, { ...shared, BETTER_AUTH_URL: sheetsOrigin }, h.mail, A, sheetsOrigin);
    // … and the kids Worker (its own base URL, same DB and secret) sees the same user.
    const kids = createKidsApp(h.deps());
    const me = await kids.fetch(get('/api/me', jar), shared);
    expect(me.status).toBe(200);
    expect(((await me.json()) as MeResponse).email).toBe(A);
  });

  test('misconfigured COOKIE_DOMAIN → 503 server_misconfigured (no cookies issued)', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    for (const bad of ['other.org', 'workers.dev', 'not a domain']) {
      const env = makeEnv({ COOKIE_DOMAIN: bad });
      const r = await app.fetch(post('/api/auth/sign-in/magic-link', { email: A, callbackURL: '/' }), env);
      expect(r.status).toBe(503);
      expect(await errorOf(r)).toMatchObject({ code: 'server_misconfigured' });
      const r2 = await app.fetch(get('/api/me', 'x=y'), env);
      expect(r2.status).toBe(503);
    }
    expect(h.mail.sent.length).toBe(0);
  });

  test('TRUSTED_ORIGINS must be https origins', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const r = await app.fetch(get('/api/me', 'x=y'), makeEnv({ TRUSTED_ORIGINS: 'http://sheets.example.org' }));
    expect(r.status).toBe(503);
  });
});

describe('static UI', () => {
  test('index.html: CSP, no camera/microphone/geolocation, SPA fallback', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const page = await app.fetch(get('/'), env);
    expect(page.status).toBe(200);
    const csp = page.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("manifest-src 'self'");
    expect(page.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(page.headers.get('X-Frame-Options')).toBe('DENY');
    const deep = await app.fetch(get('/week/3'), env);
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain('kids');
    expect((await app.fetch(get('/missing.js'), env)).status).toBe(404);
    const js = await app.fetch(get('/app.js'), env);
    expect(js.headers.get('Content-Security-Policy')).toBeNull();
  });
});

describe('/api/me and connect', () => {
  test('me before and after connecting; links; no demo clock', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv({ SHEETS_APP_URL: 'https://sheets.example.org' });
    const cookie = await signIn(app, env, h.mail, A);
    const before = (await (await app.fetch(get('/api/me', cookie), env)).json()) as MeResponse;
    expect(before).toMatchObject({ email: A, connected: false, links: { sheetsApp: 'https://sheets.example.org', officialSite: 'https://tzivoshashem.com' } });
    expect(before.userId).toMatch(/\w+/);
    expect(before.demo).toBeUndefined();
    const notYet = await app.fetch(get('/api/children', cookie), env);
    expect(notYet.status).toBe(409);
    expect(await errorOf(notYet)).toMatchObject({ code: 'not_connected' });

    const wrong = await app.fetch(post('/api/th/connect', { password: 'nope' }, cookie), env);
    expect(wrong.status).toBe(400);
    expect(await errorOf(wrong)).toMatchObject({ code: 'th_rejected' });
    const ok = await app.fetch(post('/api/th/connect', { password: 'alice-pass' }, cookie), env);
    expect(ok.status).toBe(200);
    const after = (await (await app.fetch(get('/api/me', cookie), env)).json()) as MeResponse;
    expect(after.connected).toBe(true);
    expect(after.links.sheetsApp).toBe('https://sheets.example.org');
  });

  test('demo mode exposes the fixed clock', async () => {
    const h = harness();
    const app = createKidsApp(h.deps({ demo: true }));
    const env = makeEnv();
    const cookie = await signIn(app, env, h.mail, A);
    const me = (await (await app.fetch(get('/api/me', cookie), env)).json()) as MeResponse;
    expect(me.demo).toEqual({ nowIso: '2026-12-06T17:00:00.000Z' });
    expect(me.links.sheetsApp).toBeNull();
  });
});

describe('children and ownership', () => {
  test('children: first names, rank, gender only; today + window', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env, h.mail);
    const res = await app.fetch(get('/api/children', cookie, NY_HEADERS), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ChildrenResponse;
    expect(body.children.map((c) => c.id)).toEqual([10001, 10002, 10003]);
    expect(body.children[0]).toEqual({ id: 10001, first: 'Yosef', firstHe: 'יוסף', gender: 'M', rank: 'Major', rankOrd: 7 });
    expect(JSON.stringify(body)).not.toMatch(/last|school|city|grade|mobile_pic/i);
    expect(body.today).toEqual({ todayJdn: SAMPLE_TODAY_JDN, source: 'client' });
    expect(body.window).toEqual({ startJdn: W - 14, endJdn: SAMPLE_TODAY_JDN, currentWeekStartJdn: W, weekStartJdns: [W, W - 7, W - 14] });
    const noHeaders = (await (await app.fetch(get('/api/children', cookie), env)).json()) as ChildrenResponse;
    expect(noHeaders.today.source).toBe('server_default');
  });

  test("another family's child → 404 not_your_child, and no site call is made for it", async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const ca = await signedInConnected(app, env, h.mail, A, 'alice-pass');
    const week = await app.fetch(get(`/api/week/${BOB_CHILD}`, ca), env);
    expect(week.status).toBe(404);
    expect(await errorOf(week)).toMatchObject({ code: 'not_your_child' });
    const marks = await app.fetch(
      post('/api/marks', { childId: BOB_CHILD, weekStartJdn: W, marks: [{ clientMarkId: 'abcdefgh', missionKey: '1:0', taskId: 17956555, kind: 'dailyCheck', dayJdn: W }] }, ca),
      env,
    );
    expect(marks.status).toBe(404);
    expect(await errorOf(marks)).toMatchObject({ code: 'not_your_child' });
    expect(h.site.calls.some((c) => c.path.includes(`id=${BOB_CHILD}`) || c.path.includes(`${BOB_CHILD},`))).toBe(false);
    expect(h.site.writes.length).toBe(0);
    // Bob sees his own child.
    const cb = await signedInConnected(app, env, h.mail, B, 'bob-pass');
    expect((await app.fetch(get(`/api/week/${BOB_CHILD}`, cb), env)).status).toBe(200);
  });
});

describe('GET /api/week', () => {
  test('current week by default: kids shape, writable flags, placement, report role, no pictures', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env, h.mail);
    const res = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}`, cookie, NY_HEADERS), env);
    expect(res.status).toBe(200);
    const { week, today, window } = (await res.json()) as WeekResponse;
    expect(today.todayJdn).toBe(SAMPLE_TODAY_JDN);
    expect(window.currentWeekStartJdn).toBe(W);
    expect(week).toMatchObject({ childId: SAMPLE_CHILD_ID, weekStartJdn: W, shabbosJdn: W + 1, status: 'open' });
    expect(JSON.stringify(week)).not.toContain('pictureUrl');
    const report = week.items.find((i) => i.key === '0:0') as KidsDailyItem;
    expect(report.role).toBe('report');
    const modeh = week.items.find((i) => i.key === '1:0') as KidsDailyItem;
    expect(modeh.role).toBe('mission');
    expect(modeh.cells.map((c) => (c.state === 'box' ? c.writable : c.state))).toEqual([true, true, true, 'future', 'future', 'future', 'future']);
    const byKey = (k: string) => week.items.find((i) => i.key === k) as KidsWeeklyCheckItem;
    expect(byKey('8:0')).toMatchObject({ placement: 'shabbos', writable: true, active: true });
    expect(byKey('5:1')).toMatchObject({ placement: 'week', writable: true });
    expect(byKey('12:0')).toMatchObject({ placement: 'pesukim', writable: false, readOnly: true });
    expect(byKey('10:4')).toMatchObject({ active: false, writable: false });
  });

  test('the two previous weeks are readable and fully writable up to their end; others are 403/400', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env, h.mail);
    for (const wk of [W - 7, W - 14, W - 12 /* any day inside the week */]) {
      const res = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}?week=${wk}`, cookie, NY_HEADERS), env);
      expect(res.status).toBe(200);
      const { week } = (await res.json()) as WeekResponse;
      const modeh = week.items.find((i) => i.key === '1:0') as KidsDailyItem;
      expect(modeh.cells.every((c) => c.state === 'box' && c.writable)).toBe(true);
    }
    for (const wk of [W - 21, W + 7]) {
      const res = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}?week=${wk}`, cookie, NY_HEADERS), env);
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toMatchObject({ code: 'outside_window' });
    }
    const bad = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}?week=2026-12-01`, cookie), env);
    expect(bad.status).toBe(400);
    expect(await errorOf(bad)).toMatchObject({ code: 'bad_request' });
    expect(h.site.calls.filter((c) => c.path.includes(`d=${W - 21}`) || c.path.includes(`d=${W + 7}`)).length).toBe(0);
  });

  test('a device clock a day ahead in its zone falls back to the zone date', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env, h.mail);
    const res = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}`, cookie, { 'X-Client-Date': '2026-12-08', 'X-Client-TZ': 'America/New_York' }), env);
    expect(((await res.json()) as WeekResponse).today).toEqual({ todayJdn: SAMPLE_TODAY_JDN, source: 'timezone' });
  });

  test('a page for another week (site ignored d=) → 502 site_changed', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env, h.mail);
    const inner = h.site.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (u.pathname === '/mobile/getMissionPage.php') u.searchParams.delete('d');
      return inner(u.toString(), init);
    });
    const res = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}?week=${W - 7}`, cookie, NY_HEADERS), env);
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toMatchObject({ code: 'site_changed' });
  });
});

describe('kids Worker source', () => {
  test('contains no way to remove a mark', () => {
    const dir = new URL('.', import.meta.url).pathname;
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files).toContain('marks.ts');
    for (const f of files) {
      const src = readFileSync(join(dir, f), 'utf8');
      for (const banned of ['deleteDailyMark', 'deleteWeeklyMark', 'delete_functions', 'allowRemovals', 'deleteDaily', 'deleteWeekly']) {
        expect(src, `${f} mentions ${banned}`).not.toContain(banned);
      }
    }
  });

  test('cookie jar helper drops cleared cookies', () => {
    const res = new Response(null, { headers: [['Set-Cookie', 'a=1; Path=/'], ['Set-Cookie', 'b=; Max-Age=0']] });
    expect(mergeCookies('b=2', res)).toBe('a=1');
  });
});

describe('tzivoshashem.com blocked / connection relay', () => {
  const cfBlock = async (): Promise<Response> =>
    new Response('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/x"></script></body></html>', {
      status: 403,
      headers: { 'Content-Type': 'text/html; charset=UTF-8', 'cf-ray': '8f1e2d3c4b5a6978-IAD' },
    });

  test('a Cloudflare challenge page on connect → 502 site_unreachable with the blocked message', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const cookie = await signIn(app, env, h.mail, A);
    vi.stubGlobal('fetch', cfBlock);
    const res = await app.fetch(post('/api/th/connect', { password: 'alice-pass' }, cookie), env);
    expect(res.status).toBe(502);
    const body = await errorOf(res);
    expect(body.code).toBe('site_unreachable');
    expect(body.error).toMatch(/^tzivoshashem\.com's Cloudflare protection blocked the request \(HTTP 403, ray 8f1e2d3c4b5a6978-IAD\)/);
    expect(h.logs).toContain('site blocked: HTTP 403 cf-mitigated=- cf-ray=8f1e2d3c4b5a6978-IAD');
  });

  test('a block after connecting: a week read fails once, with no re-login loop', async () => {
    const h = harness();
    const app = createKidsApp(h.deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env, h.mail);
    let siteCalls = 0;
    vi.stubGlobal('fetch', async () => {
      siteCalls++;
      return cfBlock();
    });
    const res = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}`, cookie, NY_HEADERS), env);
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toMatchObject({ code: 'site_unreachable' });
    expect(siteCalls).toBe(1);
  });

  test('with TH_RELAY_URL + TH_RELAY_KEY (production newClient), connect and the week go through the relay', async () => {
    const h = harness();
    const relay = createFakeRelay({ site: h.site.fetch });
    const app = createKidsApp(h.deps({ newClient: defaultDeps.newClient }));
    const env = makeEnv({ TH_RELAY_URL: FAKE_RELAY_URL, TH_RELAY_KEY: FAKE_RELAY_KEY });
    const cookie = await signIn(app, env, h.mail, A);
    vi.stubGlobal('fetch', relay.fetch);
    expect((await app.fetch(post('/api/th/connect', { password: 'alice-pass' }, cookie), env)).status).toBe(200);
    const week = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}`, cookie, NY_HEADERS), env);
    expect(week.status).toBe(200);
    expect(relay.forwarded[0]?.path).toBe('/mobile/reg/ajax/auth.php');
    expect(relay.forwarded.some((f) => f.path.startsWith('/mobile/getMissionPage.php'))).toBe(true);
  });

  test('relay unauthorized → 503 server_misconfigured, not th_rejected', async () => {
    const h = harness();
    const relay = createFakeRelay({ site: h.site.fetch, key: btoa(String.fromCharCode(...new Uint8Array(32).fill(9))) });
    const app = createKidsApp(h.deps({ newClient: defaultDeps.newClient }));
    const env = makeEnv({ TH_RELAY_URL: FAKE_RELAY_URL, TH_RELAY_KEY: FAKE_RELAY_KEY });
    const cookie = await signIn(app, env, h.mail, A);
    vi.stubGlobal('fetch', relay.fetch);
    const res = await app.fetch(post('/api/th/connect', { password: 'alice-pass' }, cookie), env);
    expect(res.status).toBe(503);
    expect(await errorOf(res)).toMatchObject({ code: 'server_misconfigured', error: 'The server is not fully configured. Please tell the app owner.' });
    expect(h.logs).toContain('relay error: unauthorized HTTP 401');
  });
});

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp, defaultDeps, LIMITS, type Deps, type Env } from './app.js';
import { bytesToB64 } from '@th/server/crypto';
import { MemorySender } from '@th/server/email';
import { FakeD1, MIGRATIONS_DIR } from '@th/testing/d1';
import { childrenFor, createFakeSite, type FakeSite } from '@th/testing/fakeSite';
import { createFakeRelay, FAKE_RELAY_KEY, FAKE_RELAY_URL } from '@th/testing/fakeRelay';
import { childrenSample, missionPageHtml, sampleWeek, SAMPLE_CHILD_ID, SAMPLE_WEEK_START_JDN } from '@th/testing/samples';
import { layoutHash } from '@th/core/parseMissionPage';
import type { NumberReading } from '@th/scan/claude';
import type { ScannedSheet, WriteOp } from '@th/core/types';

const ORIGIN = 'https://app.example';
const A = 'alice@example.com';
const B = 'bob@example.com';

class MemKV {
  readonly m = new Map<string, string>();
  async get(k: string): Promise<string | null> {
    return this.m.get(k) ?? null;
  }
  async put(k: string, val: string): Promise<void> {
    this.m.set(k, val);
  }
}

const newKey = (): string => bytesToB64(crypto.getRandomValues(new Uint8Array(32)));

interface TestEnv extends Env {
  LAYOUTS: KVNamespace & MemKV;
  DB: D1Database & FakeD1;
}

function makeEnv(over: Partial<Record<string, string>> = {}): TestEnv {
  const assets = {
    fetch: async (req: Request | string) => {
      const url = new URL(typeof req === 'string' ? req : req.url);
      if (url.pathname === '/' || url.pathname === '/index.html') return new Response('<!doctype html><p>app</p>', { headers: { 'Content-Type': 'text/html' } });
      return new Response('nope', { status: 404 });
    },
  };
  return {
    DB: new FakeD1().applyMigrations(MIGRATIONS_DIR),
    LAYOUTS: new MemKV(),
    ASSETS: assets,
    BETTER_AUTH_SECRET: 'test-secret-'.repeat(4),
    BETTER_AUTH_URL: ORIGIN,
    CREDENTIALS_KEY_V1: newKey(),
    ANTHROPIC_API_KEY: 'sk-ant-test',
    TIMEZONE: 'America/New_York',
    ...over,
  } as unknown as TestEnv;
}

const now = new Date('2026-12-06T17:00:00Z'); // Sunday in New York ⇒ todayJdn = 2461381

let site: FakeSite;
let mail: MemorySender;
let logs: string[];

function deps(over: Partial<Deps> = {}): Deps {
  return { ...defaultDeps, now: () => now, emailSender: () => mail, log: (m) => { logs.push(m); if (process.env["DEBUG_APP"]) console.error(m); }, ...over };
}

beforeEach(() => {
  mail = new MemorySender();
  logs = [];
  site = createFakeSite({
    missionHtml: missionPageHtml(),
    accounts: {
      [A]: { password: 'alice-pass', familyId: 100001, children: childrenSample() },
      [B]: { password: 'bob-pass', familyId: 200002, children: childrenFor(childrenSample(), 10000) },
    },
  });
  vi.stubGlobal('fetch', site.fetch);
});
afterEach(() => vi.unstubAllGlobals());

type App = ReturnType<typeof createApp>;

/** Cookie jar: name=value pairs from Set-Cookie headers. */
function mergeCookies(jar: string, res: Response): string {
  const m = new Map(jar.split('; ').filter(Boolean).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)] as [string, string]));
  for (const line of res.headers.getSetCookie()) {
    const pair = line.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    const [k, val] = [pair.slice(0, eq), pair.slice(eq + 1)];
    if (/Max-Age=0/i.test(line) || val === '') m.delete(k);
    else m.set(k, val);
  }
  return [...m].map(([k, val]) => `${k}=${val}`).join('; ');
}

const get = (path: string, cookie = '') => new Request(`${ORIGIN}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
const post = (path: string, body: unknown, cookie = '', origin = ORIGIN) =>
  new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': '203.0.113.9' },
  });

async function requestLink(app: App, env: Env, email: string): Promise<Response> {
  return app.fetch(post('/api/auth/sign-in/magic-link', { email, callbackURL: '/' }), env);
}

/** Full magic-link flow through the captured email. Returns the session cookie jar. */
async function signIn(app: App, env: Env, email: string): Promise<string> {
  const res = await requestLink(app, env, email);
  expect(res.status).toBe(200);
  const msg = mail.sent.at(-1);
  expect(msg?.to).toBe(email);
  const link = /https:\/\/app\.example\/auth\/confirm\?\S+/.exec(msg?.text ?? '')?.[0];
  expect(link).toBeDefined();
  // The emailed link is an interstitial: GETting it (as a link scanner would) does not consume the token.
  const confirm = await app.fetch(get(new URL(link ?? '').pathname + new URL(link ?? '').search), env);
  expect(confirm.status).toBe(200);
  const page = await confirm.text();
  const href = /href="(\/api\/auth\/magic-link\/verify\?[^"]+)"/.exec(page)?.[1]?.replace(/&amp;/g, '&');
  expect(href).toBeDefined();
  const verified = await app.fetch(get(href ?? ''), env);
  expect([302, 303, 307]).toContain(verified.status);
  const jar = mergeCookies('', verified);
  expect(jar).toMatch(/session_token=/);
  for (const line of verified.headers.getSetCookie()) {
    if (line.includes('session_token')) {
      expect(line).toMatch(/HttpOnly/i);
      expect(line).toMatch(/Secure/i);
      expect(line).toMatch(/SameSite=Lax/i);
    }
  }
  return jar;
}

async function connect(app: App, env: Env, cookie: string, password: string): Promise<Response> {
  return app.fetch(post('/api/th/connect', { password }, cookie), env);
}

async function signedInConnected(app: App, env: Env, email = A, password = 'alice-pass'): Promise<string> {
  const cookie = await signIn(app, env, email);
  const res = await connect(app, env, cookie, password);
  expect(res.status).toBe(200);
  return cookie;
}

async function sheetWith(cells: ScannedSheet['cells']): Promise<ScannedSheet> {
  return { childId: SAMPLE_CHILD_ID, weekStartJdn: SAMPLE_WEEK_START_JDN, layoutHash: await layoutHash(sampleWeek()), cells };
}

describe('accounts (magic link)', () => {
  test('signed-out: API is 401, print redirects, static UI is public; no-store + CSP', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    for (const p of ['/api/me', '/api/children', '/api/layout/abc', `/api/week/${SAMPLE_CHILD_ID}`]) {
      const r = await app.fetch(get(p), env);
      expect(r.status).toBe(401);
      expect(r.headers.get('Cache-Control')).toBe('no-store');
    }
    expect((await app.fetch(post('/api/read-numbers', { crops: [] }), env)).status).toBe(401);
    expect((await app.fetch(get('/print/all'), env)).status).toBe(303);
    const page = await app.fetch(get('/'), env);
    expect(page.status).toBe(200);
    expect(page.headers.get('Content-Security-Policy')).toMatch(/script-src 'self'/);
    expect(site.calls).toHaveLength(0);
  });

  test('magic link: email captured, single use, session works, sign-out ends it', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env, A);
    const me = await app.fetch(get('/api/me', cookie), env);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ email: A, connected: false, ai: { usedToday: 0, dailyLimit: LIMITS.aiPerUserPerDay } });

    // The token cannot be used twice.
    const link = /\/auth\/confirm\?\S+/.exec(mail.sent.at(-1)?.text ?? '')?.[0] ?? '';
    const token = new URL(link, ORIGIN).searchParams.get('token') ?? '';
    const again = await app.fetch(get(`/api/auth/magic-link/verify?token=${encodeURIComponent(token)}&callbackURL=%2F`), env);
    expect(mergeCookies('', again)).not.toMatch(/session_token=/);
    // The stored token is hashed, not the emailed value.
    const rows = (await env.DB.prepare('SELECT identifier FROM verification').all<{ identifier: string }>()).results;
    expect(rows.some((r) => r.identifier.includes(token))).toBe(false);

    const out = await app.fetch(post('/api/auth/sign-out', {}, cookie), env);
    expect(out.status).toBe(200);
    expect((await app.fetch(get('/api/me', cookie), env)).status).toBe(401);
  });

  test('magic link expires after 10 minutes', async () => {
    let t = now.getTime();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t);
    try {
      const app = createApp(deps({ now: () => new Date(t) }));
      const env = makeEnv();
      await requestLink(app, env, A);
      const link = /\/auth\/confirm\?\S+/.exec(mail.sent.at(-1)?.text ?? '')?.[0] ?? '';
      t += 11 * 60 * 1000;
      vi.setSystemTime(t);
      const token = new URL(link, ORIGIN).searchParams.get('token') ?? '';
      const res = await app.fetch(get(`/api/auth/magic-link/verify?token=${encodeURIComponent(token)}&callbackURL=%2F`), env);
      expect(mergeCookies('', res)).not.toMatch(/session_token=/);
    } finally {
      vi.useRealTimers();
    }
  });

  test('magic-link requests are rate-limited per email and per IP; bad emails rejected', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    expect((await requestLink(app, env, 'not-an-email')).status).toBe(400);
    for (let i = 0; i < LIMITS.rate.magicLinkPerEmail.max; i++) expect((await requestLink(app, env, A)).status).toBe(200);
    const limited = await requestLink(app, env, A);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBeTruthy();
    expect(((await limited.json()) as { code: string }).code).toBe('rate_limited');
    expect(mail.sent).toHaveLength(LIMITS.rate.magicLinkPerEmail.max);
    // per IP: other addresses from the same IP run into the IP bucket
    let status = 200;
    for (let i = 0; i < LIMITS.rate.magicLinkPerIp.max && status === 200; i++) status = (await requestLink(app, env, `x${i}@example.com`)).status;
    expect(status).toBe(429);
  });

  test('only allow-listed Better Auth endpoints are reachable', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    expect((await app.fetch(post('/api/auth/sign-up/email', { email: A, password: 'x'.repeat(12), name: 'x' }), env)).status).toBe(404);
    expect((await app.fetch(post('/api/auth/sign-in/email', { email: A, password: 'x'.repeat(12) }), env)).status).toBe(404);
    expect((await app.fetch(post('/api/auth/update-user', { name: 'x' }), env)).status).toBe(404);
  });

  test('cross-origin POSTs are refused', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env, A);
    expect((await app.fetch(post('/api/plan', {}, cookie, 'https://evil.example'), env)).status).toBe(403);
    expect((await app.fetch(post('/api/auth/sign-in/magic-link', { email: B }, '', 'https://evil.example'), env)).status).toBe(403);
  });

  test('a stale host-only session cookie from before COOKIE_DOMAIN does not block signing in', async () => {
    const app = createApp(deps());
    // Before: host-only cookies, old secret (what browsers kept from the sheets app's first deploys).
    const stale = (await signIn(app, makeEnv(), A)).split('; ').find((p) => p.startsWith('__Secure-better-auth.session_token=')) ?? '';
    expect(stale).not.toBe('');
    // After pairing: new secret, shared-domain cookies.
    const env = makeEnv({ BETTER_AUTH_SECRET: 'paired-secret-'.repeat(3), COOKIE_DOMAIN: 'app.example' });
    await requestLink(app, env, A);
    const link = /https:\/\/app\.example\/auth\/confirm\?\S+/.exec(mail.sent.at(-1)?.text ?? '')?.[0] ?? '';
    const page = await (await app.fetch(get(new URL(link).pathname + new URL(link).search, stale), env)).text();
    const href = /href="(\/api\/auth\/magic-link\/verify\?[^"]+)"/.exec(page)?.[1]?.replace(/&amp;/g, '&') ?? '';
    const verified = await app.fetch(get(href, stale), env);
    const setCookies = verified.headers.getSetCookie();
    const fresh = (setCookies.find((l) => l.startsWith('__Secure-better-auth.session_token=') && /Domain=app\.example/i.test(l)) ?? '').split(';')[0] ?? '';
    expect(fresh).toMatch(/session_token=.+/);
    // The verify response also expires the host-only copy (no Domain attribute), so the browser drops the stale one.
    const clearsHostOnly = setCookies.some((l) => l.startsWith('__Secure-better-auth.session_token=;') && /Max-Age=0/i.test(l) && !/Domain=/i.test(l));
    expect(clearsHostOnly).toBe(true);
    expect((await app.fetch(get('/api/me', fresh), env)).status).toBe(200);
    // A browser that still sends both (host-only first: older) gets its stale copy cleared on the 401.
    const both = await app.fetch(get('/api/me', `${stale}; ${fresh}`), env);
    expect(both.status).toBe(401);
    expect(both.headers.getSetCookie().some((l) => l.startsWith('__Secure-better-auth.session_token=;') && !/Domain=/i.test(l))).toBe(true);
    // The shared cookie is never expired by this.
    expect(both.headers.getSetCookie().some((l) => /Domain=/i.test(l))).toBe(false);
  });

  test('a deployed app without email configured refuses instead of logging links', async () => {
    const app = createApp({ ...deps(), emailSender: undefined });
    const env = makeEnv();
    const res = await requestLink(app, env, A);
    expect(res.status).toBe(503);
  });
});

describe('connecting tzivoshashem.com', () => {
  test('the username is the sign-in email; the password is verified before saving and stored encrypted', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env, A);
    const notYet = await app.fetch(get('/api/children', cookie), env);
    expect(notYet.status).toBe(409);
    expect(((await notYet.json()) as { code: string }).code).toBe('not_connected');

    const bad = await connect(app, env, cookie, 'wrong');
    expect(bad.status).toBe(400);
    const badBody = (await bad.json()) as { error: string; code: string };
    expect(badBody.code).toBe('th_rejected');
    expect(badBody.error).toContain('username must be this email address');
    expect(site.logins).toEqual([{ username: A, ok: false }]);
    expect(await env.DB.prepare('SELECT * FROM th_credential').first()).toBeNull();

    expect((await connect(app, env, cookie, 'alice-pass')).status).toBe(200);
    const row = await env.DB.prepare('SELECT ciphertext, iv, key_version FROM th_credential').first<{ ciphertext: string; iv: string; key_version: number }>();
    expect(row?.key_version).toBe(1);
    expect(JSON.stringify(row)).not.toContain('alice-pass');
    expect(atob(row?.ciphertext ?? '')).not.toContain('alice-pass');

    const kids = await app.fetch(get('/api/children', cookie), env);
    expect(kids.status).toBe(200);
    expect(((await kids.json()) as { children: { id: number }[] }).children.map((c) => c.id)).toEqual([10001, 10002, 10003]);
    expect(JSON.stringify(logs)).not.toContain('alice-pass');
  });

  test('disconnect deletes the ciphertext and stops site access at once', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env);
    expect((await app.fetch(get('/api/children', cookie), env)).status).toBe(200);
    expect((await app.fetch(post('/api/th/disconnect', {}, cookie), env)).status).toBe(200);
    expect(await env.DB.prepare('SELECT * FROM th_credential').first()).toBeNull();
    const after = await app.fetch(get('/api/children', cookie), env);
    expect(after.status).toBe(409);
  });

  test('disconnect in another isolate invalidates this isolate’s cached site session', async () => {
    const app1 = createApp(deps());
    const app2 = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app1, env);
    expect((await app1.fetch(get('/api/children', cookie), env)).status).toBe(200);
    expect((await app2.fetch(post('/api/th/disconnect', {}, cookie), env)).status).toBe(200);
    expect((await app1.fetch(get('/api/children', cookie), env)).status).toBe(409);
  });

  test('a password changed on the site asks the user to reconnect', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env);
    const app2 = createApp(deps()); // fresh isolate: must log in from the stored password
    const acct = { password: 'new-pass', familyId: 100001, children: childrenSample() };
    vi.stubGlobal('fetch', createFakeSite({ missionHtml: missionPageHtml(), accounts: { [A]: acct } }).fetch);
    const res = await app2.fetch(get('/api/children', cookie), env);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('reconnect');
  });

  test('key rotation: a V1 row still works after V2 is added and is re-encrypted with V2', async () => {
    const env = makeEnv();
    const cookie = await signedInConnected(createApp(deps()), env);
    const rotated = { ...env, CREDENTIALS_KEY_V2: newKey() } as TestEnv;
    const before = await env.DB.prepare('SELECT ciphertext, updated_at FROM th_credential').first<{ ciphertext: string; updated_at: number }>();
    const res = await createApp(deps()).fetch(get('/api/children', cookie), rotated);
    expect(res.status).toBe(200);
    const after = await env.DB.prepare('SELECT ciphertext, key_version, updated_at FROM th_credential').first<{ ciphertext: string; key_version: number; updated_at: number }>();
    expect(after?.key_version).toBe(2);
    expect(after?.ciphertext).not.toBe(before?.ciphertext);
    expect(after?.updated_at).toBe(before?.updated_at);
    expect(logs.some((l) => l.includes('from key v1 to v2'))).toBe(true);
    // Once re-encrypted, V1 can be deleted.
    const onlyV2 = { ...rotated, CREDENTIALS_KEY_V1: undefined } as unknown as TestEnv;
    expect((await createApp(deps()).fetch(get('/api/children', cookie), onlyV2)).status).toBe(200);
    // A row whose key is gone asks the user to reconnect instead of crashing.
    const lostKey = { ...env, CREDENTIALS_KEY_V1: undefined, CREDENTIALS_KEY_V3: newKey() } as unknown as TestEnv;
    const lost = await createApp(deps()).fetch(get('/api/children', cookie), lostKey);
    expect(lost.status).toBe(409);
    expect(((await lost.json()) as { code: string }).code).toBe('reconnect');
  });

  test('delete my account removes the user, sessions, credentials and usage', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env);
    expect((await app.fetch(post('/api/account/delete', {}, cookie), env)).status).toBe(400);
    const res = await app.fetch(post('/api/account/delete', { confirm: 'DELETE' }, cookie), env);
    expect(res.status).toBe(200);
    for (const t of ['"user"', '"session"', '"account"', 'th_credential']) {
      expect((await env.DB.prepare(`SELECT count(*) AS n FROM ${t}`).first<{ n: number }>())?.n).toBe(0);
    }
    expect((await app.fetch(get('/api/me', cookie), env)).status).toBe(401);
  });
});

describe('per-user isolation', () => {
  test('each user sees only their own family; children of another family are refused before any site call', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const ca = await signedInConnected(app, env, A, 'alice-pass');
    const cb = await signedInConnected(app, env, B, 'bob-pass');
    const kidsA = ((await (await app.fetch(get('/api/children', ca), env)).json()) as { children: { id: number }[] }).children.map((c) => c.id);
    const kidsB = ((await (await app.fetch(get('/api/children', cb), env)).json()) as { children: { id: number }[] }).children.map((c) => c.id);
    expect(kidsA).toEqual([10001, 10002, 10003]);
    expect(kidsB).toEqual([20001, 20002, 20003]);

    site.calls.length = 0;
    // B asks for A's child: 404, and no mission page is fetched with anyone's session.
    expect((await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}`, cb), env)).status).toBe(404);
    expect((await app.fetch(get(`/print/${SAMPLE_CHILD_ID}`, cb), env)).status).toBe(404);
    const sheet = await sheetWith([{ missionKey: '0:0', dayIndex: 0, checked: true, confidence: 1 }]);
    expect((await app.fetch(post('/api/plan', { sheet }, cb), env)).status).toBe(404);
    expect((await app.fetch(post('/api/apply', { sheet, expectedOps: [] }, cb), env)).status).toBe(404);
    expect(site.calls.some((c) => c.path.includes('getMissionPage') || c.path.startsWith('/add_functions'))).toBe(false);

    // A's own child works, and every site call made for A used A's site session.
    site.calls.length = 0;
    expect((await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}`, ca), env)).status).toBe(200);
    expect(site.calls.length).toBeGreaterThan(0);
    expect(site.calls.every((c) => c.account === A)).toBe(true);
  });

  test('a credential row copied to another user cannot be decrypted (AAD = user id)', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    await signedInConnected(app, env, A, 'alice-pass');
    const cb = await signIn(app, env, B);
    const b = await env.DB.prepare('SELECT id FROM "user" WHERE email = ?1').bind(B).first<{ id: string }>();
    await env.DB.prepare(
      `INSERT INTO th_credential (user_id, ciphertext, iv, key_version, created_at, updated_at)
       SELECT ?1, ciphertext, iv, key_version, created_at, updated_at FROM th_credential LIMIT 1`,
    ).bind(b?.id).run();
    const res = await createApp(deps()).fetch(get('/api/children', cb), env);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('reconnect');
    expect(site.logins.filter((l) => l.ok && l.username === B)).toHaveLength(0);
  });
});

describe('api', () => {
  test('re-logs in when the cached site session expires', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env);
    expect((await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}`, cookie), env)).status).toBe(200);
    site.expireAll();
    const res = await app.fetch(get(`/api/week/${SAMPLE_CHILD_ID}?week=2461379`, cookie), env);
    expect(res.status).toBe(200);
    expect(site.logins.filter((l) => l.ok)).toHaveLength(2);
  });

  test('plan → apply: refuses a changed plan, applies the approved one, reports unverified', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env);
    const sheet = await sheetWith([
      { missionKey: '0:0', dayIndex: 0, checked: true, confidence: 1 },
      { missionKey: '0:0', dayIndex: 5, checked: true, confidence: 1 }, // future day
    ]);
    const planRes = await app.fetch(post('/api/plan', { sheet, allowRemovals: false }, cookie), env);
    expect(planRes.status).toBe(200);
    const { plan } = (await planRes.json()) as { plan: { ops: WriteOp[]; skipped: { reason: string }[] } };
    expect(plan.ops).toEqual([expect.objectContaining({ op: 'addDaily', childId: SAMPLE_CHILD_ID, jdn: SAMPLE_WEEK_START_JDN })]);
    expect(plan.skipped).toEqual([expect.objectContaining({ reason: 'future day' })]);

    const tampered = [{ ...plan.ops[0], jdn: SAMPLE_WEEK_START_JDN + 1 }];
    expect((await app.fetch(post('/api/apply', { sheet, expectedOps: tampered }, cookie), env)).status).toBe(409);
    expect(site.calls.some((c) => c.path.startsWith('/add_functions'))).toBe(false);

    const applied = await app.fetch(post('/api/apply', { sheet, expectedOps: plan.ops }, cookie), env);
    expect(applied.status).toBe(200);
    const result = (await applied.json()) as { done: WriteOp[]; failed: unknown[]; unverified: WriteOp[] };
    expect(result.done).toHaveLength(1);
    expect(site.calls.filter((c) => c.path.startsWith('/add_functions')).map((c) => c.path)).toEqual([
      `/add_functions.php?function_name=add_daily_task_mark2&parameters=10001,17956563,${SAMPLE_WEEK_START_JDN}&update=1`,
    ]);
    expect(result.unverified).toHaveLength(1);
  });

  test('apply is rate-limited per user', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env);
    const sheet = await sheetWith([]);
    let last = 200;
    for (let i = 0; i <= LIMITS.rate.apply.max; i++) last = (await app.fetch(post('/api/apply', { sheet, expectedOps: [] }, cookie), env)).status;
    expect(last).toBe(429);
  });

  test('bad sheets are 400', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env);
    const sheet = await sheetWith([{ missionKey: '5:0', value: 5000 }]);
    expect((await app.fetch(post('/api/plan', { sheet }, cookie), env)).status).toBe(400);
  });

  test('print stores the layout in KV; layout route needs a session and serves it', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signedInConnected(app, env);
    const hash = await layoutHash(sampleWeek());
    expect((await app.fetch(get(`/api/layout/${hash}`, cookie), env)).status).toBe(404);
    const res = await app.fetch(get(`/print/${SAMPLE_CHILD_ID}?week=2461379&autoprint=1`, cookie), env);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain('print()');
    expect(page).not.toMatch(/PHPSESSID|admin=/);
    expect(env.LAYOUTS.m.has(hash)).toBe(true);
    expect((await app.fetch(get(`/api/layout/${hash}`), env)).status).toBe(401);
    const lay = await app.fetch(get(`/api/layout/${hash}`, cookie), env);
    expect(((await lay.json()) as { layoutHash: string }).layoutHash).toBe(hash);
  });
});

const PNG = (w = 224, h = 112): string => {
  const b = new Uint8Array(40);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return bytesToB64(b);
};
const JPEG = (w: number, h: number): string => {
  const b = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  return bytesToB64(b);
};

describe('AI cost controls', () => {
  function reader(seen: { n: number; model: string | undefined }[]): Deps['readNumbers'] {
    return async (crops, opts): Promise<NumberReading[]> => {
      seen.push({ n: crops.length, model: opts.model });
      return crops.map((c) => ({ missionKey: c.missionKey, value: 4, confidence: 0.9 }));
    };
  }

  test('read-numbers: needs a connected account, validates crops, uses the configured model', async () => {
    const seen: { n: number; model: string | undefined }[] = [];
    const app = createApp(deps({ readNumbers: reader(seen) }));
    const env = makeEnv({ CLAUDE_MODEL: 'claude-test-model' });
    const cookie = await signIn(app, env, A);
    const body = { crops: [{ missionKey: '5:0', png: PNG() }] };
    expect((await app.fetch(post('/api/read-numbers', body, cookie), env)).status).toBe(409);
    expect((await connect(app, env, cookie, 'alice-pass')).status).toBe(200);
    const ok = await app.fetch(post('/api/read-numbers', body, cookie), env);
    expect(ok.status).toBe(200);
    expect(seen).toEqual([{ n: 1, model: 'claude-test-model' }]);

    const tooMany = { crops: Array.from({ length: LIMITS.maxCrops + 1 }, () => ({ missionKey: '5:0', png: PNG() })) };
    expect((await app.fetch(post('/api/read-numbers', tooMany, cookie), env)).status).toBe(400);
    expect((await app.fetch(post('/api/read-numbers', { crops: [{ missionKey: '5:0', png: PNG(2000, 100) }] }, cookie), env)).status).toBe(413);
    expect((await app.fetch(post('/api/read-numbers', { crops: [{ missionKey: '5:0', png: btoa('not a png at all, not at all') }] }, cookie), env)).status).toBe(400);
    const big = bytesToB64(new Uint8Array(LIMITS.maxCropBytes + 10));
    expect((await app.fetch(post('/api/read-numbers', { crops: [{ missionKey: '5:0', png: big }] }, cookie), env)).status).toBe(413);
    expect(seen).toHaveLength(1);
  });

  test('per-user daily quota, then the global kill switch', async () => {
    const seen: { n: number; model: string | undefined }[] = [];
    const app = createApp(deps({ readNumbers: reader(seen) }));
    const env = makeEnv({ AI_DAILY_USER_LIMIT: '2', AI_DAILY_GLOBAL_LIMIT: '3' });
    const ca = await signedInConnected(app, env, A, 'alice-pass');
    const cb = await signedInConnected(app, env, B, 'bob-pass');
    const body = { crops: [{ missionKey: '5:0', png: PNG() }] };
    expect((await app.fetch(post('/api/read-numbers', body, ca), env)).status).toBe(200);
    expect((await app.fetch(post('/api/read-numbers', body, ca), env)).status).toBe(200);
    const userCap = await app.fetch(post('/api/read-numbers', body, ca), env);
    expect(userCap.status).toBe(429);
    const userBody = (await userCap.json()) as { code: string; error: string };
    expect(userBody.code).toBe('quota_user');
    expect(userBody.error).toMatch(/today’s 2 AI reads/);
    expect((await app.fetch(post('/api/read-numbers', body, cb), env)).status).toBe(200);
    const globalCap = await app.fetch(post('/api/read-numbers', body, cb), env);
    expect(globalCap.status).toBe(429);
    expect(((await globalCap.json()) as { code: string }).code).toBe('quota_global');
    expect(seen).toHaveLength(3);
    // B's refused call was refunded: B used 1 today.
    expect(((await (await app.fetch(get('/api/me', cb), env)).json()) as { ai: { usedToday: number } }).ai.usedToday).toBe(1);
    // A new day resets the quota.
    const tomorrow = createApp(deps({ readNumbers: reader(seen), now: () => new Date(now.getTime() + 24 * 3600 * 1000) }));
    expect((await tomorrow.fetch(post('/api/read-numbers', body, ca), env)).status).toBe(200);
  });

  test('AI_DAILY_GLOBAL_LIMIT=0 disables AI entirely', async () => {
    const seen: { n: number; model: string | undefined }[] = [];
    const app = createApp(deps({ readNumbers: reader(seen) }));
    const env = makeEnv({ AI_DAILY_GLOBAL_LIMIT: '0' });
    const cookie = await signedInConnected(app, env);
    const res = await app.fetch(post('/api/read-numbers', { crops: [{ missionKey: '5:0', png: PNG() }] }, cookie), env);
    expect(res.status).toBe(429);
    expect(seen).toHaveLength(0);
  });

  test('scan-official: size limits, ownership, quota', async () => {
    const app = createApp(
      deps({
        readOfficialSheet: async (_img, week) => ({
          sheet: { childId: week.childId, weekStartJdn: week.weekStartJdn, layoutHash: await layoutHash(week), cells: [{ missionKey: '0:0', dayIndex: 1, checked: true, confidence: 0.9 }] },
          review: [],
        }),
      }),
    );
    const env = makeEnv({ AI_DAILY_USER_LIMIT: '1' });
    const cookie = await signedInConnected(app, env);
    const req = (image: string, childId = SAMPLE_CHILD_ID) => post('/api/scan-official', { childId, week: '2026-12-04', mediaType: 'image/jpeg', image }, cookie);
    expect((await app.fetch(req(JPEG(3000, 2000)), env)).status).toBe(413);
    expect((await app.fetch(req(PNG()), env)).status).toBe(400);
    expect((await app.fetch(req(JPEG(1600, 1200), 99999), env)).status).toBe(404);
    const ok = await app.fetch(req(JPEG(1600, 1200)), env);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { plan: { ops: WriteOp[] } }).plan.ops).toEqual([expect.objectContaining({ op: 'addDaily', jdn: SAMPLE_WEEK_START_JDN + 1 })]);
    expect((await app.fetch(req(JPEG(1600, 1200)), env)).status).toBe(429);
  });
});

describe('tzivoshashem.com blocked / connection relay', () => {
  const cfBlock = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith('https://tzivoshashem.com/')) throw new TypeError(`unexpected fetch ${url}`);
    return new Response('<!DOCTYPE html><title>Just a moment...</title>', {
      status: 403,
      headers: { 'Content-Type': 'text/html; charset=UTF-8', 'cf-mitigated': 'challenge', 'cf-ray': '8f1e2d3c4b5a6978-IAD' },
    });
  };
  const relayEnv = (over: Partial<Record<string, string>> = {}): TestEnv => makeEnv({ TH_RELAY_URL: FAKE_RELAY_URL, TH_RELAY_KEY: FAKE_RELAY_KEY, ...over });

  test('a Cloudflare 403 on connect → 502 with the "Cloudflare protection blocked" message, logged with cf-ray', async () => {
    const app = createApp(deps());
    const env = makeEnv();
    const cookie = await signIn(app, env, A);
    vi.stubGlobal('fetch', cfBlock);
    const res = await connect(app, env, cookie, 'alice-pass');
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('site_unreachable');
    expect(body.error).toMatch(/^tzivoshashem\.com's Cloudflare protection blocked the request \(HTTP 403, cf-mitigated: challenge, ray 8f1e2d3c4b5a6978-IAD\)/);
    expect(body.error).not.toContain('alice-pass');
    expect(logs).toContain('site blocked: HTTP 403 cf-mitigated=challenge cf-ray=8f1e2d3c4b5a6978-IAD');
    expect(await env.DB.prepare('SELECT * FROM th_credential').first()).toBeNull();
  });

  test('with TH_RELAY_URL + TH_RELAY_KEY, connect and reads go through the relay', async () => {
    const relay = createFakeRelay({ site: site.fetch });
    const app = createApp(deps());
    const env = relayEnv();
    const cookie = await signIn(app, env, A);
    vi.stubGlobal('fetch', relay.fetch);
    expect((await connect(app, env, cookie, 'alice-pass')).status).toBe(200);
    const kids = await app.fetch(get('/api/children', cookie), env);
    expect(kids.status).toBe(200);
    expect(relay.forwarded.map((f) => f.path.split('?')[0])).toEqual(['/mobile/reg/ajax/auth.php', '/mobile/reg/ajax/getChildren.php']);
    expect(relay.outer.every((o) => o.url === `${FAKE_RELAY_URL}/v1/relay`)).toBe(true);
  });

  test('a relay key mismatch → 503 "not fully configured", never "wrong password"', async () => {
    const relay = createFakeRelay({ site: site.fetch, key: btoa(String.fromCharCode(...new Uint8Array(32).fill(9))) });
    const app = createApp(deps());
    const env = relayEnv();
    const cookie = await signIn(app, env, A);
    vi.stubGlobal('fetch', relay.fetch);
    const res = await connect(app, env, cookie, 'alice-pass');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('The server is not fully configured. Please tell the app owner.');
    expect(site.logins).toEqual([]);
    expect(logs).toContain('relay error: unauthorized HTTP 401');
  });

  test('an invalid TH_RELAY_URL → 503 "not fully configured" with no request sent', async () => {
    const app = createApp(deps());
    const env = relayEnv({ TH_RELAY_URL: 'https://th-relay.example.com/forward?to=x' });
    const cookie = await signIn(app, env, A);
    const res = await connect(app, env, cookie, 'alice-pass');
    expect(res.status).toBe(503);
    expect(site.logins).toEqual([]);
  });
});

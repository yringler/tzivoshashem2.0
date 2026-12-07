/** Test harness for the kids Worker: FakeD1 + the stateful fake site + a captured magic-link flow. Tests only. */
import { expect, vi } from 'vitest';
import { TzivosHashemClient } from '@th/core/client';
import { bytesToB64 } from '@th/server/crypto';
import { MemorySender } from '@th/server/email';
import { FakeD1, MIGRATIONS_DIR } from '@th/testing/d1';
import { childrenFor } from '@th/testing/fakeSite';
import { childrenSample, missionPageHtml, SAMPLE_TODAY_JDN } from '@th/testing/samples';
import { createStatefulFakeSite, type StatefulFakeSite, type StatefulFakeSiteOptions } from '@th/testing/statefulFakeSite';
import { createKidsApp, defaultDeps, type Deps, type Env } from '../app.js';
import type { MeResponse } from '../../../shared/contract.js';

export const ORIGIN = 'https://kids.example.org';
export const A = 'alice@example.com';
export const B = 'bob@example.com';
/** Sunday 2026-12-06 in New York ⇒ today = 2461381, current week starts Friday 2461379. */
export const NOW = new Date('2026-12-06T17:00:00Z');

export type TestEnv = Env & { DB: D1Database & FakeD1 };
export type KidsApp = ReturnType<typeof createKidsApp>;

export const newKey = (): string => bytesToB64(crypto.getRandomValues(new Uint8Array(32)));

export function makeEnv(over: Partial<Record<string, string>> = {}, db?: FakeD1): TestEnv {
  const assets = {
    fetch: async (req: Request | string) => {
      const url = new URL(typeof req === 'string' ? req : req.url);
      if (url.pathname === '/' || url.pathname === '/index.html') return new Response('<!doctype html><p>kids</p>', { headers: { 'Content-Type': 'text/html' } });
      if (url.pathname === '/app.js') return new Response('/* js */', { headers: { 'Content-Type': 'text/javascript' } });
      return new Response('nope', { status: 404 });
    },
  };
  return {
    DB: db ?? new FakeD1().applyMigrations(MIGRATIONS_DIR),
    ASSETS: assets,
    BETTER_AUTH_SECRET: 'test-secret-'.repeat(4),
    BETTER_AUTH_URL: ORIGIN,
    CREDENTIALS_KEY_V1: newKey(),
    TIMEZONE: 'America/New_York',
    ...over,
  } as unknown as TestEnv;
}

export interface Harness {
  site: StatefulFakeSite;
  mail: MemorySender;
  logs: string[];
  deps: (over?: Partial<Deps>) => Deps;
}

/** Installs the stateful fake site as global fetch (call vi.unstubAllGlobals() in afterEach). */
export function harness(siteOpts: Partial<StatefulFakeSiteOptions> = {}): Harness {
  const mail = new MemorySender();
  const logs: string[] = [];
  const site = createStatefulFakeSite({
    sampleHtml: missionPageHtml(),
    todayJdn: () => SAMPLE_TODAY_JDN,
    accounts: {
      [A]: { password: 'alice-pass', familyId: 100001, children: childrenSample() },
      [B]: { password: 'bob-pass', familyId: 200002, children: childrenFor(childrenSample(), 10000) },
    },
    ...siteOpts,
  });
  vi.stubGlobal('fetch', site.fetch);
  const deps = (over: Partial<Deps> = {}): Deps => ({
    ...defaultDeps,
    newClient: () => new TzivosHashemClient({ writeDelayMs: 0, rememberCredentials: false }),
    now: () => NOW,
    emailSender: () => mail,
    log: (m) => {
      logs.push(m);
      if (process.env['DEBUG_APP']) console.error(m);
    },
    ...over,
  });
  return { site, mail, logs, deps };
}

/** Cookie jar: name=value pairs from Set-Cookie headers. */
export function mergeCookies(jar: string, res: Response): string {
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

export const get = (path: string, cookie = '', headers: Record<string, string> = {}, origin = ORIGIN): Request =>
  new Request(`${origin}${path}`, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });

export const post = (path: string, body: unknown, cookie = '', opts: { origin?: string; headers?: Record<string, string>; base?: string } = {}): Request =>
  new Request(`${opts.base ?? ORIGIN}${path}`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      'Content-Type': 'application/json',
      Origin: opts.origin ?? opts.base ?? ORIGIN,
      'CF-Connecting-IP': '203.0.113.9',
      ...opts.headers,
    },
  });

/** Full magic-link flow through the captured email. Returns the response that set the session and the cookie jar. */
export async function signInFull(app: KidsApp, env: Env, mail: MemorySender, email: string, base = ORIGIN): Promise<{ jar: string; verified: Response }> {
  const res = await app.fetch(post('/api/auth/sign-in/magic-link', { email, callbackURL: '/' }, '', { base }), env);
  expect(res.status).toBe(200);
  const msg = mail.sent.at(-1);
  expect(msg?.to).toBe(email);
  const link = /https?:\/\/[^\s]+\/auth\/confirm\?\S+/.exec(msg?.text ?? '')?.[0];
  expect(link).toBeDefined();
  const u = new URL(link ?? '');
  expect(u.origin).toBe(base);
  const confirm = await app.fetch(get(u.pathname + u.search, '', {}, base), env);
  expect(confirm.status).toBe(200);
  const href = /href="(\/api\/auth\/magic-link\/verify\?[^"]+)"/.exec(await confirm.text())?.[1]?.replace(/&amp;/g, '&');
  expect(href).toBeDefined();
  const verified = await app.fetch(get(href ?? '', '', {}, base), env);
  expect([302, 303, 307]).toContain(verified.status);
  const jar = mergeCookies('', verified);
  expect(jar).toMatch(/session_token=/);
  return { jar, verified };
}

export async function signIn(app: KidsApp, env: Env, mail: MemorySender, email: string): Promise<string> {
  return (await signInFull(app, env, mail, email)).jar;
}

export async function signedInConnected(app: KidsApp, env: Env, mail: MemorySender, email = A, password = 'alice-pass'): Promise<string> {
  const cookie = await signIn(app, env, mail, email);
  const res = await app.fetch(post('/api/th/connect', { password }, cookie), env);
  expect(res.status).toBe(200);
  return cookie;
}

export async function meOf(app: KidsApp, env: Env, cookie: string): Promise<MeResponse> {
  const res = await app.fetch(get('/api/me', cookie), env);
  expect(res.status).toBe(200);
  return (await res.json()) as MeResponse;
}

/** Headers a device in New York on the test clock sends. */
export const NY_HEADERS = { 'X-Client-Date': '2026-12-06', 'X-Client-TZ': 'America/New_York' };

/**
 * The kids' missions Worker (docs/KIDS_APP_PLAN.md §2): magic-link accounts shared with the sheets app (same D1 and
 * secrets), the family's own tzivoshashem.com session, and an additive-only JSON API for the kids UI.
 *
 * There is deliberately no disconnect, account deletion, removal, AI, print or layout route: the parent area links to
 * the sheets app and the official site for those. Every /api route except the allow-listed /api/auth endpoints needs a
 * session with a verified email. Everything is `Cache-Control: no-store`. Never logs secrets, cookies or page HTML.
 */
import { TzivosHashemClient } from '@th/core/client';
import { weekStartFriday } from '@th/core/jdn';
import { isWeekInWindow, kidsWindow } from '@th/core/kids';
import { expireHostOnlyAuthCookies, sessionUser, type AuthEnv, type SessionUser } from '@th/server/auth';
import type { EmailSender } from '@th/server/email';
import { relayFromEnv, type SharedEnv } from '@th/server/env';
import { authFor, enforceRate, handleAuth, handleConnect } from '@th/server/handlers';
import { html, json, originGuard, withHeaders } from '@th/server/http';
import { KIDS_PAGE_CSP, confirmPage } from '@th/server/pages';
import { createSiteSessions, type SiteSessions } from '@th/server/site';
import * as store from '@th/server/store';
import { resolveToday } from '@th/server/today';
import { childIdOf } from '@th/server/validate';
import { OFFICIAL_SITE_URL, type ChildrenResponse, type MeResponse, type WeekResponse } from '../../shared/contract.js';
import { ownKid, toKidChild } from './children.js';
import { errorJson, kidsError, kidsErrorResponse } from './errors.js';
import { KIDS_RATE, KIDS_SERVER } from './limits.js';
import { fetchLiveWeek } from './liveWeek.js';
import { ClosedWeeks, FlushLocks } from './locks.js';
import { handleMarks } from './marks.js';
import { toKidsWeek } from './toKidsWeek.js';

export const APP_NAME = 'My Missions';

export interface Env extends SharedEnv {
  ASSETS: Fetcher;
  /** The paper-sheets app's public URL (parent-area links to disconnect / delete). Empty = no link. */
  SHEETS_APP_URL?: string;
}

export interface Deps {
  /** Gets the env so the client can go through the connection relay (TH_RELAY_URL / TH_RELAY_KEY). */
  newClient: (env: SharedEnv) => TzivosHashemClient;
  now: () => Date;
  /** Email sender override (tests, demo). Default: Resend, or the console on localhost. */
  emailSender?: (env: AuthEnv, baseURL: string) => EmailSender;
  log: (msg: string) => void;
  /** Local demo server only: /api/me tells the UI to use the server's fixed clock. */
  demo?: boolean;
}

export const defaultDeps: Deps = {
  newClient: (env) => new TzivosHashemClient({ writeDelayMs: KIDS_SERVER.writeDelayMs, rememberCredentials: false, relay: relayFromEnv(env) }),
  now: () => new Date(),
  log: (m) => console.log(m),
};

/** Per-isolate state shared by the route handlers. */
export interface KidsRuntime {
  deps: Deps;
  sessions: SiteSessions;
  locks: FlushLocks;
  closed: ClosedWeeks;
}

export const KIDS_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self' https://stats.torahlearningtools.com; connect-src 'self' https://stats.torahlearningtools.com; font-src 'self'; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
export const KIDS_PERMISSIONS = 'camera=(), microphone=(), geolocation=()';

/** `?week=`: a 7-digit JDN inside the wanted week; omitted = current week. Other formats → 400. */
export function parseKidsWeekParam(s: string | null): number | undefined {
  if (s === null || s.trim() === '') return undefined;
  if (!/^\d{7}$/.test(s.trim())) throw kidsError(400, 'bad_request', 'week must be a JDN');
  return Number(s.trim());
}

export function createKidsApp(deps: Deps = defaultDeps): { fetch(req: Request, env: Env): Promise<Response>; runtime: KidsRuntime } {
  const rt: KidsRuntime = { deps, sessions: createSiteSessions(deps), locks: new FlushLocks(), closed: new ClosedWeeks() };
  const { sessions } = rt;
  const nowMs = (): number => deps.now().getTime();

  async function handleMe(env: Env, user: SessionUser): Promise<Response> {
    const res: MeResponse = {
      userId: user.id,
      email: user.email,
      connected: (await store.credentialStamp(env.DB, user.id)) !== null,
      links: { sheetsApp: env.SHEETS_APP_URL?.trim() || null, officialSite: OFFICIAL_SITE_URL },
      ...(deps.demo ? { demo: { nowIso: deps.now().toISOString() } } : {}),
    };
    return json(res);
  }

  async function handleChildren(req: Request, env: Env, user: SessionUser): Promise<Response> {
    await enforceRate(env.DB, 'kidsRead', user.id, KIDS_RATE.kidsRead, nowMs(), 'requests');
    const today = resolveToday(req.headers, env, deps.now());
    const res: ChildrenResponse = {
      children: (await sessions.familyChildren(env, user)).map(toKidChild),
      today,
      window: kidsWindow(today.todayJdn),
    };
    return json(res);
  }

  async function handleWeek(req: Request, env: Env, user: SessionUser, rawId: string, url: URL): Promise<Response> {
    await enforceRate(env.DB, 'kidsRead', user.id, KIDS_RATE.kidsRead, nowMs(), 'requests');
    const childId = childIdOf(rawId);
    const param = parseKidsWeekParam(url.searchParams.get('week'));
    await ownKid(sessions, env, user, childId);
    const today = resolveToday(req.headers, env, deps.now());
    const window = kidsWindow(today.todayJdn);
    const weekStartJdn = weekStartFriday(param ?? today.todayJdn);
    if (!isWeekInWindow(weekStartJdn, window)) throw kidsError(403, 'outside_window', 'This week is not in the window.');
    const week = await fetchLiveWeek(sessions, env, user, childId, weekStartJdn, deps.log);
    const open = !rt.closed.isClosed(user.id, childId, weekStartJdn, nowMs());
    const res: WeekResponse = { week: toKidsWeek(week, { todayJdn: today.todayJdn, window, open }), today, window };
    return json(res);
  }

  async function route(req: Request, env: Env, url: URL, user: SessionUser): Promise<Response> {
    const path = url.pathname;
    const method = req.method;
    let m: RegExpExecArray | null;
    if (path === '/api/me' && method === 'GET') return handleMe(env, user);
    if (path === '/api/th/connect' && method === 'POST') return handleConnect(req, env, user, sessions, nowMs());
    if (path === '/api/children' && method === 'GET') return handleChildren(req, env, user);
    if ((m = /^\/api\/week\/(\d{1,10})$/.exec(path)) && method === 'GET') return handleWeek(req, env, user, m[1] ?? '', url);
    if (path === '/api/marks' && method === 'POST') return handleMarks(rt, req, env, user);
    return errorJson(404, { error: 'Not found', code: 'bad_request' });
  }

  async function serveStatic(req: Request, env: Env, url: URL): Promise<Response> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return errorJson(405, { error: 'Method not allowed', code: 'bad_request' });
    let asset = await env.ASSETS.fetch(req);
    // SPA fallback: unknown paths without a file extension get the app shell.
    if (asset.status === 404 && !/\.[A-Za-z0-9]{1,8}$/.test(url.pathname)) {
      asset = await env.ASSETS.fetch(new Request(new URL('/index.html', url).toString(), { method: req.method }));
    }
    return withHeaders(asset, asset.headers.get('Content-Type')?.includes('text/html') ? { 'Content-Security-Policy': KIDS_CSP } : {});
  }

  async function handle(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      // CSRF belt-and-braces on top of SameSite=Lax cookies: cross-origin POSTs are refused.
      if (originGuard(req, url)) return errorJson(403, { error: 'Cross-origin request refused', code: 'cross_origin' });
      const path = url.pathname;
      if (path.startsWith('/api/auth/')) return await handleAuth(req, env, url, { appName: APP_NAME, nowMs: nowMs(), emailSender: deps.emailSender });
      if (path === '/auth/confirm' && req.method === 'GET') return html(confirmPage(url.searchParams, { appName: APP_NAME, theme: 'kids' }), 200, { 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': KIDS_PAGE_CSP });
      if (!path.startsWith('/api/')) return await serveStatic(req, env, url);

      const user = await sessionUser(authFor(env, req, { appName: APP_NAME, emailSender: deps.emailSender }), req);
      if (!user || !user.emailVerified) return errorJson(401, { error: 'Not signed in', code: 'signed_out' });
      return await route(req, env, url, user);
    } catch (e) {
      return kidsErrorResponse(e, deps.log);
    }
  }

  return {
    runtime: rt,
    async fetch(req: Request, env: Env): Promise<Response> {
      return expireHostOnlyAuthCookies(env, req, withHeaders(await handle(req, env), { 'Permissions-Policy': KIDS_PERMISSIONS }));
    },
  };
}

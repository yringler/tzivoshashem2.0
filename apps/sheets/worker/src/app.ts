/**
 * The Worker app (multi-tenant): Better Auth magic-link accounts, per-user encrypted tzivoshashem.com
 * credentials, JSON API, printable sheets and the static UI (web/dist).
 *
 * Every /api (except the allow-listed /api/auth endpoints) and /print route needs a session. Site access uses
 * the signed-in user's own credentials only (per-user sessions: @th/server/site).
 * Everything is `Cache-Control: no-store`. Never logs secrets, cookies, passwords or raw mission HTML.
 */
import Anthropic from '@anthropic-ai/sdk';
import { TzivosHashemClient } from '@th/core/client';
import { jdnFromYmd, weekStartFriday } from '@th/core/jdn';
import type { SheetLayout } from '@th/core/layout';
import { layoutHash } from '@th/core/parseMissionPage';
import { applyPlan, planSync } from '@th/core/sync';
import type { Jdn, MissionWeek, ScannedSheet } from '@th/core/types';
import { buildLayout } from '@th/print/layout';
import { renderSheetsHtml } from '@th/print/html';
import { ClaudeReadError, DEFAULT_MODEL, readNumbers, readOfficialSheet } from '@th/scan/claude';
import { base64ToBytes } from '@th/scan/png';
import { AUTH_ROUTES, authBaseUrl, cookieDomainFor, createAuth, emailSenderFor, expireHostOnlyAuthCookies, sessionUser, type SessionUser } from '@th/server/auth';
import type { EmailSender } from '@th/server/email';
import { relayFromEnv, type SharedEnv } from '@th/server/env';
import { BASE_HEADERS, baseErrorResponse, html, HttpError, json, originGuard, readJson, withHeaders } from '@th/server/http';
import { confirmPage } from '@th/server/pages';
import { createSiteSessions, NOT_CONNECTED } from '@th/server/site';
import * as store from '@th/server/store';
import { todayJdnIn } from '@th/server/today';
import { imageInfo } from './imageInfo.js';
import * as v from './validate.js';

export type { ChildSummary } from '@th/server/children';
export { todayJdnIn };

export interface Env extends SharedEnv {
  LAYOUTS: KVNamespace;
  ASSETS: Fetcher;
  ANTHROPIC_API_KEY?: string;
  /** Overrides the Claude model (default: @th/scan/claude DEFAULT_MODEL). */
  CLAUDE_MODEL?: string;
  /** AI calls (read-numbers, scan-official) per user per UTC day. */
  AI_DAILY_USER_LIMIT?: string;
  /** AI calls for the whole app per UTC day — the cost kill switch. 0 disables AI. */
  AI_DAILY_GLOBAL_LIMIT?: string;
}

export interface Deps {
  readNumbers: typeof readNumbers;
  readOfficialSheet: typeof readOfficialSheet;
  /** Gets the env so the client can go through the connection relay (TH_RELAY_URL / TH_RELAY_KEY). */
  newClient: (env: SharedEnv) => TzivosHashemClient;
  now: () => Date;
  /** Email sender override (tests, demo). Default: Resend, or the console on localhost. */
  emailSender?: (env: Env, baseURL: string) => EmailSender;
  log: (msg: string) => void;
}

export const defaultDeps: Deps = {
  readNumbers,
  readOfficialSheet,
  newClient: (env) => new TzivosHashemClient({ writeDelayMs: 250, rememberCredentials: false, relay: relayFromEnv(env) }),
  now: () => new Date(),
  log: (m) => console.log(m),
};

/** Abuse/cost limits. AI limits can be changed with vars; the rest are code constants. */
export const LIMITS = {
  aiPerUserPerDay: 20,
  aiGlobalPerDay: 300,
  maxCrops: 60,
  maxCropBytes: 64 * 1024,
  maxCropPx: { w: 600, h: 300 },
  maxOfficialBytes: 1536 * 1024,
  maxOfficialPx: 2000,
  maxJsonBody: 256 * 1024,
  maxReadNumbersBody: 60 * 90 * 1024,
  maxOfficialBody: 2200 * 1024,
  rate: {
    magicLinkPerEmail: { window: 3600, max: 5 },
    magicLinkPerIp: { window: 3600, max: 20 },
    connect: { window: 3600, max: 10 },
    site: { window: 3600, max: 300 },
    apply: { window: 3600, max: 30 },
    ai: { window: 600, max: 10 },
    account: { window: 3600, max: 20 },
  },
} as const;

export const APP_CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self' https://stats.torahlearningtools.com; connect-src 'self' https://stats.torahlearningtools.com; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** `?week=` → a JDN inside the target week (JDN or yyyy-mm-dd); null/'' → undefined (current week). */
export function parseWeekParam(s: string | null): Jdn | undefined {
  if (s === null || s.trim() === '') return undefined;
  const t = s.trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (ymd) return jdnFromYmd(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  if (/^\d{7}$/.test(t)) return v.jdnOf(Number(t), 'week');
  throw new HttpError(400, 'week must be a JDN or yyyy-mm-dd');
}

function intVar(s: string | undefined, fallback: number): number {
  if (s === undefined || s.trim() === '') return fallback;
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

export const aiLimits = (env: Env): store.QuotaLimits => ({
  perUser: intVar(env.AI_DAILY_USER_LIMIT, LIMITS.aiPerUserPerDay),
  global: intVar(env.AI_DAILY_GLOBAL_LIMIT, LIMITS.aiGlobalPerDay),
});

export function createApp(deps: Deps = defaultDeps): { fetch(req: Request, env: Env): Promise<Response> } {
  const sessions = createSiteSessions(deps);
  const { siteFor, familyChildren, ownChild, fetchWeek } = sessions;
  const nowMs = (): number => deps.now().getTime();

  async function limit(env: Env, bucket: keyof typeof LIMITS.rate, id: string, what: string): Promise<void> {
    const r = await store.rateLimit(env.DB, `${bucket}:${id}`, LIMITS.rate[bucket], nowMs());
    if (!r.allowed) {
      const mins = Math.ceil(r.retryAfter / 60);
      throw new HttpError(429, `Too many ${what}. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`, { code: 'rate_limited', retryAfter: r.retryAfter }, { 'Retry-After': String(r.retryAfter) });
    }
  }

  const today = (env: Env): Jdn => todayJdnIn(env.TIMEZONE || 'America/New_York', deps.now());

  // ───────────── AI ─────────────

  function claudeOpts(env: Env): { apiKey: string; model: string } {
    if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, 'Reading with AI is not configured on this server.');
    return { apiKey: env.ANTHROPIC_API_KEY, model: env.CLAUDE_MODEL || DEFAULT_MODEL };
  }

  async function consumeAi(env: Env, user: SessionUser): Promise<void> {
    await limit(env, 'ai', user.id, 'AI reads in a short time');
    const q = await store.consumeAiQuota(env.DB, user.id, aiLimits(env), nowMs());
    if (q.ok) return;
    if (q.scope === 'user') {
      throw new HttpError(429, `You’ve used today’s ${q.limit} AI reads. They reset at midnight UTC — you can still type the numbers in yourself.`, { code: 'quota_user', limit: q.limit });
    }
    throw new HttpError(429, 'AI reading is paused for today because the app reached its daily budget. You can still type the numbers in yourself.', { code: 'quota_global' });
  }

  // ───────────── route handlers ─────────────

  async function handleMagicLink(req: Request, env: Env): Promise<void> {
    const body = (await req.clone().json().catch(() => null)) as unknown;
    const email = typeof body === 'object' && body !== null && 'email' in body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
    await limit(env, 'magicLinkPerIp', ip, 'sign-in emails from this network');
    await limit(env, 'magicLinkPerEmail', email, 'sign-in emails for this address');
  }

  async function handleAuth(req: Request, env: Env, url: URL): Promise<Response> {
    const allowed = AUTH_ROUTES.some((r) => r.method === req.method && r.path === url.pathname);
    if (!allowed) return json({ error: 'Not found' }, 404);
    if (url.pathname === '/api/auth/sign-in/magic-link') await handleMagicLink(req, env);
    const baseURL = authBaseUrl(env, req);
    const auth = createAuth(env, { baseURL, email: (deps.emailSender ?? emailSenderFor)(env, baseURL) });
    return withHeaders(await auth.handler(req));
  }

  async function handleMe(env: Env, user: SessionUser): Promise<Response> {
    const stamp = await store.credentialStamp(env.DB, user.id);
    const lim = aiLimits(env);
    return json({
      email: user.email,
      connected: stamp !== null,
      ai: { usedToday: await store.aiUsageToday(env.DB, user.id, nowMs()), dailyLimit: lim.perUser },
    });
  }

  async function handleConnect(req: Request, env: Env, user: SessionUser): Promise<Response> {
    const body = await readJson(req, 8 * 1024);
    const pw = body['password'];
    if (typeof pw !== 'string' || pw.length === 0 || pw.length > 200) throw new HttpError(400, 'Please enter your Tzivos Hashem password.');
    await limit(env, 'connect', user.id, 'password attempts');
    if ((await sessions.connect(env, user, pw)) === 'rejected') {
      return json(
        {
          error: `tzivoshashem.com did not accept this password for ${user.email}. Your Tzivos Hashem username must be this email address — if your account there uses a different username or email, change it on tzivoshashem.com (or sign in here with that email).`,
          code: 'th_rejected',
        },
        400,
      );
    }
    return json({ connected: true });
  }

  async function handleDisconnect(env: Env, user: SessionUser): Promise<Response> {
    await limit(env, 'account', user.id, 'account changes');
    await store.deleteCredential(env.DB, user.id);
    sessions.invalidate(user.id);
    return json({ connected: false });
  }

  async function handleDeleteAccount(req: Request, env: Env, user: SessionUser): Promise<Response> {
    const body = await readJson(req, 1024);
    if (body['confirm'] !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
    await store.deleteUserEverything(env.DB, user);
    sessions.invalidate(user.id);
    const secure = new URL(req.url).protocol === 'https:';
    const res = json({ deleted: true });
    // With COOKIE_DOMAIN the session cookies were set with Domain=…, and only a matching Domain clears them.
    const domain = cookieDomainFor(env, authBaseUrl(env, req));
    for (const name of ['better-auth.session_token', 'better-auth.session_data', '__Secure-better-auth.session_token', '__Secure-better-auth.session_data']) {
      for (const d of domain ? ['', `; Domain=${domain}`] : ['']) {
        res.headers.append('Set-Cookie', `${name}=; Path=/${d}; Max-Age=0; HttpOnly; SameSite=Lax${secure || name.startsWith('__Secure-') ? '; Secure' : ''}`);
      }
    }
    return res;
  }

  async function handlePrint(req: Request, env: Env, user: SessionUser, target: string, url: URL): Promise<Response> {
    await limit(env, 'site', user.id, 'requests');
    const weekJdn = parseWeekParam(url.searchParams.get('week'));
    const kids = target === 'all' ? await familyChildren(env, user) : [await ownChild(env, user, v.childIdOf(target))];
    if (kids.length === 0) throw new HttpError(404, 'No children on this account');
    const sheets: { week: MissionWeek; child: { first: string; last: string; firstHe?: string; lastHe?: string }; layout: SheetLayout }[] = [];
    for (const kid of kids) {
      const week = await fetchWeek(env, user, kid.id, weekJdn);
      const hash = await layoutHash(week);
      const layout = buildLayout(week, hash);
      await env.LAYOUTS.put(hash, JSON.stringify(layout));
      const child: { first: string; last: string; firstHe?: string; lastHe?: string } = { first: kid.first, last: kid.last };
      if (kid.firstHe) child.firstHe = kid.firstHe;
      if (kid.lastHe) child.lastHe = kid.lastHe;
      sheets.push({ week, child, layout });
    }
    const fontCss = await loadFontCss(req, env);
    let page = await renderSheetsHtml(sheets, { fontCss, title: 'Mission sheets' });
    const nonce = crypto.randomUUID().replace(/-/g, '');
    if (url.searchParams.get('autoprint') === '1') {
      const s = `<script nonce="${nonce}">addEventListener('load',function(){document.fonts.ready.then(function(){setTimeout(function(){print()},250)})})</script>`;
      page = page.includes('</body>') ? page.replace('</body>', `${s}</body>`) : page + s;
    }
    return html(page, 200, {
      'Content-Security-Policy': `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    });
  }

  async function loadFontCss(req: Request, env: Env): Promise<string> {
    try {
      const r = await env.ASSETS.fetch(new Request(new URL('/fonts/fonts.css', req.url).toString()));
      return r.ok ? await r.text() : '';
    } catch {
      return '';
    }
  }

  async function handleReadNumbers(req: Request, env: Env, user: SessionUser): Promise<Response> {
    const body = await readJson(req, LIMITS.maxReadNumbersBody);
    const raw = body['crops'];
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > LIMITS.maxCrops) throw new HttpError(400, `crops must be an array of 1–${LIMITS.maxCrops}`);
    const crops = raw.map((c: unknown) => {
      const o = v.obj(c, 'crop');
      if (typeof o['png'] !== 'string' || o['png'].length > Math.ceil((LIMITS.maxCropBytes * 4) / 3) + 4) throw new HttpError(413, `Each crop must be a base64 PNG ≤ ${LIMITS.maxCropBytes / 1024} KB`);
      const png = base64ToBytes(o['png']);
      const info = imageInfo(png);
      if (!info || info.type !== 'png') throw new HttpError(400, 'crop.png is not a PNG');
      if (info.width > LIMITS.maxCropPx.w || info.height > LIMITS.maxCropPx.h || png.length > LIMITS.maxCropBytes) throw new HttpError(413, 'Crop too large');
      const day = v.optDayIndex(o['dayIndex']);
      const missionKey = v.missionKey(o['missionKey']);
      return day === undefined ? { missionKey, png } : { missionKey, dayIndex: day, png };
    });
    const context = Array.isArray(body['context'])
      ? (body['context'] as unknown[]).slice(0, 200).flatMap((c) => {
          const o = v.obj(c, 'context');
          return typeof o['name'] === 'string' ? [{ missionKey: v.missionKey(o['missionKey']), name: o['name'].slice(0, 120) }] : [];
        })
      : undefined;
    // Only accounts that connected a real tzivoshashem.com login can spend AI calls.
    if ((await store.credentialStamp(env.DB, user.id)) === null) throw new HttpError(409, NOT_CONNECTED, { code: 'not_connected' });
    const opts = claudeOpts(env);
    await consumeAi(env, user);
    const readings = await deps.readNumbers(crops, { ...opts, ...(context ? { context } : {}) });
    return json({ readings });
  }

  async function planFor(env: Env, user: SessionUser, sheet: ScannedSheet, allowRemovals: boolean, minConfidence: number | undefined) {
    await ownChild(env, user, sheet.childId);
    const live = await fetchWeek(env, user, sheet.childId, sheet.weekStartJdn);
    if (live.weekStartJdn !== sheet.weekStartJdn) throw new HttpError(409, 'The site returned a different week than the sheet');
    const plan = await planSync(live, sheet, { allowRemovals, todayJdn: today(env), ...(minConfidence !== undefined ? { minConfidence } : {}) });
    return { live, plan };
  }

  const missionsOf = (w: MissionWeek) => w.missions.map((m) => ({ key: m.key, section: m.section, name: m.name, kind: m.kind }));

  async function handlePlan(req: Request, env: Env, user: SessionUser): Promise<Response> {
    await limit(env, 'site', user.id, 'requests');
    const body = await readJson(req, LIMITS.maxJsonBody);
    const sheet = v.sheet(body['sheet']);
    const { live, plan } = await planFor(env, user, sheet, v.optBool(body['allowRemovals'], 'allowRemovals'), v.optConfidence(body['minConfidence'], 'minConfidence'));
    return json({ plan, layoutMismatch: plan.layoutMismatch, liveLayoutHash: await layoutHash(live), missions: missionsOf(live) });
  }

  async function handleApply(req: Request, env: Env, user: SessionUser): Promise<Response> {
    await limit(env, 'apply', user.id, 'saves');
    const body = await readJson(req, LIMITS.maxJsonBody);
    const sheet = v.sheet(body['sheet']);
    const allowRemovals = v.optBool(body['allowRemovals'], 'allowRemovals');
    const minConfidence = v.optConfidence(body['minConfidence'], 'minConfidence');
    const expected = v.expectedOps(body['expectedOps']);
    const { plan } = await planFor(env, user, sheet, allowRemovals, minConfidence);
    if (v.opsFingerprint(plan.ops) !== v.opsFingerprint(expected)) {
      throw new HttpError(409, 'The plan changed since you reviewed it (the site was updated). Please review again.', { plan });
    }
    if (plan.ops.length === 0) return json({ done: [], failed: [], unverified: [], plan });
    const c = (await siteFor(env, user)).client;
    const result = await applyPlan(c, plan);
    let medals: unknown = null;
    try {
      medals = await c.updateMedalsRanks(sheet.childId);
    } catch {
      medals = null;
    }
    const after = await fetchWeek(env, user, sheet.childId, sheet.weekStartJdn);
    const replan = await planSync(after, sheet, { allowRemovals, todayJdn: today(env), ...(minConfidence !== undefined ? { minConfidence } : {}) });
    return json({ done: result.done, failed: result.failed, unverified: replan.ops, medals, plan });
  }

  async function handleScanOfficial(req: Request, env: Env, user: SessionUser): Promise<Response> {
    await limit(env, 'site', user.id, 'requests');
    const body = await readJson(req, LIMITS.maxOfficialBody);
    const childId = v.childIdOf(body['childId']);
    const mediaType = body['mediaType'];
    if (mediaType !== 'image/jpeg' && mediaType !== 'image/png') throw new HttpError(400, 'mediaType must be image/jpeg or image/png');
    if (typeof body['image'] !== 'string') throw new HttpError(400, 'image must be base64');
    const bytes = base64ToBytes(body['image']);
    if (bytes.length > LIMITS.maxOfficialBytes) throw new HttpError(413, `Image too large (max ${Math.round(LIMITS.maxOfficialBytes / 1024)} KB) — downscale it first`);
    const info = imageInfo(bytes);
    if (!info || `image/${info.type}` !== mediaType) throw new HttpError(400, 'image is not a valid JPEG/PNG');
    if (Math.max(info.width, info.height) > LIMITS.maxOfficialPx) throw new HttpError(413, `Image too large (max ${LIMITS.maxOfficialPx} px on the long side)`);
    const weekJdn = typeof body['week'] === 'string' ? parseWeekParam(body['week']) : typeof body['week'] === 'number' ? v.jdnOf(body['week'], 'week') : undefined;
    const allowRemovals = v.optBool(body['allowRemovals'], 'allowRemovals');
    await ownChild(env, user, childId);
    const opts = claudeOpts(env);
    const week = await fetchWeek(env, user, childId, weekJdn);
    await consumeAi(env, user);
    const res = await deps.readOfficialSheet({ bytes, mediaType }, week, { ...opts, allowRemovals });
    const plan = await planSync(week, res.sheet, { allowRemovals, todayJdn: today(env) });
    return json({ sheet: res.sheet, review: res.review, plan, missions: missionsOf(week), weekStartJdn: week.weekStartJdn, parsha: week.parsha });
  }

  async function route(req: Request, env: Env, url: URL, user: SessionUser): Promise<Response> {
    const path = url.pathname;
    const method = req.method;
    let m: RegExpExecArray | null;

    if (path === '/api/me' && method === 'GET') return handleMe(env, user);
    if (path === '/api/th/connect' && method === 'POST') return handleConnect(req, env, user);
    if (path === '/api/th/disconnect' && method === 'POST') return handleDisconnect(env, user);
    if (path === '/api/account/delete' && method === 'POST') return handleDeleteAccount(req, env, user);
    if (path === '/api/children' && method === 'GET') {
      await limit(env, 'site', user.id, 'requests');
      return json({ children: await familyChildren(env, user), todayJdn: today(env), currentWeekJdn: weekStartFriday(today(env)) });
    }
    if ((m = /^\/api\/week\/(\d{1,10})$/.exec(path)) && method === 'GET') {
      await limit(env, 'site', user.id, 'requests');
      const id = v.childIdOf(m[1]);
      await ownChild(env, user, id);
      const week = await fetchWeek(env, user, id, parseWeekParam(url.searchParams.get('week')));
      return json({ week, layoutHash: await layoutHash(week) });
    }
    if ((m = /^\/print\/(all|\d{1,10})$/.exec(path)) && method === 'GET') return handlePrint(req, env, user, m[1] ?? '', url);
    if ((m = /^\/api\/layout\/([0-9a-zA-Z_-]{1,128})$/.exec(path)) && method === 'GET') {
      // Layouts hold mission names and box positions only (no child data), so they are shared between accounts.
      const stored = await env.LAYOUTS.get(m[1] ?? '');
      if (stored === null) return json({ error: 'Unknown layout — print the sheet from this app (or the CLI) first' }, 404);
      return new Response(stored, { headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' } });
    }
    if (path === '/api/read-numbers' && method === 'POST') return handleReadNumbers(req, env, user);
    if (path === '/api/plan' && method === 'POST') return handlePlan(req, env, user);
    if (path === '/api/apply' && method === 'POST') return handleApply(req, env, user);
    if (path === '/api/scan-official' && method === 'POST') return handleScanOfficial(req, env, user);
    return json({ error: 'Not found' }, 404);
  }

  async function handle(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      // CSRF belt-and-braces on top of SameSite=Lax cookies: cross-origin POSTs are refused.
      const refused = originGuard(req, url);
      if (refused) return refused;
      const path = url.pathname;
      if (path.startsWith('/api/auth/')) return await handleAuth(req, env, url);
      if (path === '/auth/confirm' && req.method === 'GET') return html(confirmPage(url.searchParams, { appName: 'Mission Sheets' }), 200, { 'Referrer-Policy': 'no-referrer' });

      const isApi = path.startsWith('/api/');
      const isPrint = path.startsWith('/print/');
      if (!isApi && !isPrint) {
        // Static UI: public files (no data in them). The app shell decides which screen to show via /api/me.
        if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
        const asset = await env.ASSETS.fetch(req);
        return withHeaders(asset, asset.headers.get('Content-Type')?.includes('text/html') ? { 'Content-Security-Policy': APP_CSP } : {});
      }

      const baseURL = authBaseUrl(env, req);
      const auth = createAuth(env, { baseURL, email: (deps.emailSender ?? emailSenderFor)(env, baseURL) });
      const user = await sessionUser(auth, req);
      if (!user) {
        if (isPrint) return new Response(null, { status: 303, headers: { ...BASE_HEADERS, Location: '/' } });
        return json({ error: 'Not signed in', code: 'signed_out' }, 401);
      }
      if (!user.emailVerified) return json({ error: 'Email not verified', code: 'signed_out' }, 401);
      return await route(req, env, url, user);
    } catch (e) {
      return errorResponse(e, deps.log);
    }
  }

  return {
    async fetch(req: Request, env: Env): Promise<Response> {
      return expireHostOnlyAuthCookies(env, req, await handle(req, env));
    },
  };
}

function errorResponse(e: unknown, log: (m: string) => void): Response {
  return baseErrorResponse(e, log, (err, msg) => {
    if (/^Sheet does not match/.test(msg)) return json({ error: msg }, 409);
    if (err instanceof Anthropic.RateLimitError) return json({ error: 'The AI reader is busy. Please try again in a minute.' }, 503);
    if (err instanceof Anthropic.APIError) return json({ error: `AI reading failed${err.status ? ` (HTTP ${err.status})` : ''}. Please try again or type the numbers in.` }, 502);
    if (err instanceof ClaudeReadError) return json({ error: `Reading failed: ${msg}` }, 502);
    return null;
  });
}

/**
 * The Worker app (multi-tenant): Better Auth magic-link accounts, per-user encrypted tzivoshashem.com
 * credentials, JSON API, printable sheets and the static UI (web/dist).
 *
 * Every /api (except the allow-listed /api/auth endpoints) and /print route needs a session. Site access uses
 * the signed-in user's own credentials only: a per-user TzivosHashemClient cached per isolate (bounded LRU +
 * TTL, keyed by user id, invalidated when the stored credential changes or disappears).
 * Everything is `Cache-Control: no-store`. Never logs secrets, cookies, passwords or raw mission HTML.
 */
import Anthropic from '@anthropic-ai/sdk';
import { AuthError, TzivosHashemClient, redact } from '../../core/client.js';
import { jdnFromYmd, weekStartFriday } from '../../core/jdn.js';
import type { SheetLayout } from '../../core/layout.js';
import { layoutHash, parseMissionPage } from '../../core/parseMissionPage.js';
import { applyPlan, planSync } from '../../core/sync.js';
import type { ChildId, GetChildrenResponse, Jdn, MissionWeek, ScannedSheet } from '../../core/types.js';
import { buildLayout } from '../../print/layout.js';
import { renderSheetsHtml } from '../../print/html.js';
import { ClaudeReadError, DEFAULT_MODEL, readNumbers, readOfficialSheet } from '../../scan/claude.js';
import { base64ToBytes } from '../../scan/png.js';
import { AUTH_ROUTES, authBaseUrl, ConfigError, createAuth, emailSenderFor, sessionUser, type AuthEnv, type SessionUser } from './auth.js';
import { CredentialKeyError, DecryptError, loadKeyRing, openPassword, sealPassword } from './crypto.js';
import { EmailError, type EmailSender } from './email.js';
import { imageInfo } from './imageInfo.js';
import { TtlLru } from './lru.js';
import { confirmPage } from './pages.js';
import * as store from './store.js';
import * as v from './validate.js';

export interface Env extends AuthEnv {
  DB: D1Database;
  LAYOUTS: KVNamespace;
  ASSETS: Fetcher;
  ANTHROPIC_API_KEY?: string;
  /** Overrides the Claude model (default: scan/claude.ts DEFAULT_MODEL). */
  CLAUDE_MODEL?: string;
  /** AI calls (read-numbers, scan-official) per user per UTC day. */
  AI_DAILY_USER_LIMIT?: string;
  /** AI calls for the whole app per UTC day — the cost kill switch. 0 disables AI. */
  AI_DAILY_GLOBAL_LIMIT?: string;
  /** IANA zone used for "today" (future days are never written). Default America/New_York. */
  TIMEZONE?: string;
  /** Credential keys: CREDENTIALS_KEY_V1, CREDENTIALS_KEY_V2, … (see crypto.ts). */
  [credentialKey: `CREDENTIALS_KEY_V${number}`]: string | undefined;
}

export interface Deps {
  readNumbers: typeof readNumbers;
  readOfficialSheet: typeof readOfficialSheet;
  newClient: () => TzivosHashemClient;
  now: () => Date;
  /** Email sender override (tests, demo). Default: Resend, or the console on localhost. */
  emailSender?: (env: Env, baseURL: string) => EmailSender;
  log: (msg: string) => void;
}

export const defaultDeps: Deps = {
  readNumbers,
  readOfficialSheet,
  newClient: () => new TzivosHashemClient({ writeDelayMs: 250, rememberCredentials: false }),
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

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

const CHILDREN_TTL_MS = 5 * 60 * 1000;
const SITE_CACHE_MAX = 200;
const SITE_CACHE_TTL_MS = 20 * 60 * 1000;

const BASE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000',
};
export const APP_CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
  const out = new Response(res.body, res);
  for (const [k, val] of Object.entries({ ...BASE_HEADERS, ...extra })) out.headers.set(k, val);
  return out;
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...headers } });

const html = (body: string, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { ...BASE_HEADERS, 'Content-Security-Policy': PAGE_CSP, 'Content-Type': 'text/html; charset=utf-8', ...headers } });

export interface ChildSummary {
  id: ChildId;
  first: string;
  last: string;
  firstHe: string;
  lastHe: string;
  grade: string;
  rank: string;
}

function summarizeChildren(res: GetChildrenResponse): ChildSummary[] {
  return Object.values(res.children)
    .map((c) => ({
      id: Number(c.user_id),
      first: String(c.first ?? ''),
      last: String(c.last ?? ''),
      firstHe: String(c.first_he ?? ''),
      lastHe: String(c.last_he ?? ''),
      grade: String(c.grade ?? ''),
      rank: String(c.rank ?? ''),
    }))
    .filter((c) => Number.isInteger(c.id) && c.id > 0)
    .sort((a, b) => a.id - b.id);
}

/** "today" as a JDN in the family's time zone. */
export function todayJdnIn(tz: string, now: Date): Jdn {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error('date formatting failed');
  return jdnFromYmd(Number(m[1]), Number(m[2]), Number(m[3]));
}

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

const NOT_CONNECTED = 'Connect your Tzivos Hashem account first.';

/** Per-user site session (never shared between users). */
interface UserSite {
  client: TzivosHashemClient;
  /** th_credential.updated_at the session was created from. */
  stamp: number;
  children: { at: number; list: ChildSummary[] } | null;
}

/** "Login failed (HTTP 200)" = the site answered but did not accept the credentials. Anything else = unreachable/blocked. */
const isRejection = (e: unknown): boolean => e instanceof AuthError && /\(HTTP 2\d\d\)/.test(e.message);

export function createApp(deps: Deps = defaultDeps): { fetch(req: Request, env: Env): Promise<Response> } {
  const sites = new TtlLru<string, UserSite>(SITE_CACHE_MAX, SITE_CACHE_TTL_MS);
  const loggingIn = new Map<string, Promise<UserSite>>();
  const nowMs = (): number => deps.now().getTime();

  async function limit(env: Env, bucket: keyof typeof LIMITS.rate, id: string, what: string): Promise<void> {
    const r = await store.rateLimit(env.DB, `${bucket}:${id}`, LIMITS.rate[bucket], nowMs());
    if (!r.allowed) {
      const mins = Math.ceil(r.retryAfter / 60);
      throw new HttpError(429, `Too many ${what}. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`, { code: 'rate_limited', retryAfter: r.retryAfter }, { 'Retry-After': String(r.retryAfter) });
    }
  }

  // ───────────── per-user site sessions ─────────────

  async function loginSite(env: Env, user: SessionUser): Promise<UserSite> {
    const row = await store.getCredential(env.DB, user.id);
    if (!row) throw new HttpError(409, NOT_CONNECTED, { code: 'not_connected' });
    const ring = await loadKeyRing(env);
    let password: string;
    try {
      const opened = await openPassword(ring, user.id, row);
      password = opened.password;
      if (opened.stale) {
        await store.resealCredential(env.DB, user.id, await sealPassword(ring, user.id, password), row.updatedAt);
        deps.log(`credentials: re-encrypted a row from key v${row.keyVersion} to v${ring.current.version}`);
      }
    } catch (e) {
      if (!(e instanceof DecryptError)) throw e;
      deps.log(`credentials: cannot decrypt a row with key v${row.keyVersion} (${e.message})`);
      throw new HttpError(409, 'Please enter your Tzivos Hashem password again.', { code: 'reconnect' });
    }
    const client = deps.newClient();
    try {
      await client.login(user.email, password);
    } catch (e) {
      if (isRejection(e)) {
        throw new HttpError(409, 'tzivoshashem.com no longer accepts your saved password. Please enter it again.', { code: 'reconnect' });
      }
      throw siteError(e);
    }
    const site: UserSite = { client, stamp: row.updatedAt, children: null };
    sites.set(user.id, site, nowMs());
    return site;
  }

  async function siteFor(env: Env, user: SessionUser): Promise<UserSite> {
    // One cheap read per request: a disconnect/reconnect in any isolate invalidates this isolate's cache.
    const stamp = await store.credentialStamp(env.DB, user.id);
    if (stamp === null) {
      sites.delete(user.id);
      throw new HttpError(409, NOT_CONNECTED, { code: 'not_connected' });
    }
    const cached = sites.get(user.id, nowMs());
    if (cached && cached.stamp === stamp) return cached;
    sites.delete(user.id);
    let p = loggingIn.get(user.id);
    if (!p) {
      p = loginSite(env, user).finally(() => loggingIn.delete(user.id));
      loggingIn.set(user.id, p);
    }
    return p;
  }

  /** Runs `fn` with the user's site session; on AuthError logs in afresh once. */
  async function withSite<T>(env: Env, user: SessionUser, fn: (c: TzivosHashemClient) => Promise<T>): Promise<T> {
    const s = await siteFor(env, user);
    try {
      return await fn(s.client);
    } catch (e) {
      if (!(e instanceof AuthError)) throw e;
      sites.delete(user.id);
      const again = await siteFor(env, user);
      try {
        return await fn(again.client);
      } catch (e2) {
        if (e2 instanceof AuthError) sites.delete(user.id);
        throw siteError(e2);
      }
    }
  }

  async function familyChildren(env: Env, user: SessionUser): Promise<ChildSummary[]> {
    const s = await siteFor(env, user);
    if (s.children && nowMs() - s.children.at < CHILDREN_TTL_MS) return s.children.list;
    const list = summarizeChildren(await withSite(env, user, (c) => c.getChildren()));
    const cur = sites.get(user.id, nowMs());
    if (cur) cur.children = { at: nowMs(), list };
    return list;
  }

  /** Only ever touch this user's own children (the site does not obviously enforce it). */
  async function ownChild(env: Env, user: SessionUser, id: ChildId): Promise<ChildSummary> {
    const kid = (await familyChildren(env, user)).find((c) => c.id === id);
    if (!kid) throw new HttpError(404, 'Not one of your children');
    return kid;
  }

  async function fetchWeek(env: Env, user: SessionUser, childId: ChildId, weekJdn: Jdn | undefined): Promise<MissionWeek> {
    const pageHtml = await withSite(env, user, (c) => c.getMissionPageHtml(childId, weekJdn));
    return parseMissionPage(pageHtml, childId);
  }

  const today = (env: Env): Jdn => todayJdnIn(env.TIMEZONE || 'America/New_York', deps.now());

  async function readJson(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
    const len = Number(req.headers.get('Content-Length') ?? '0');
    if (len > maxBytes) throw new HttpError(413, 'Request too large');
    const text = await req.text();
    if (text.length > maxBytes) throw new HttpError(413, 'Request too large');
    try {
      return v.obj(JSON.parse(text) as unknown);
    } catch (e) {
      if (e instanceof v.BadRequest) throw e;
      throw new HttpError(400, 'Body must be JSON');
    }
  }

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
    const ring = await loadKeyRing(env); // fail before contacting the site if keys are misconfigured
    const client = deps.newClient();
    try {
      await client.login(user.email, pw);
    } catch (e) {
      if (isRejection(e)) {
        return json(
          {
            error: `tzivoshashem.com did not accept this password for ${user.email}. Your Tzivos Hashem username must be this email address — if your account there uses a different username or email, change it on tzivoshashem.com (or sign in here with that email).`,
            code: 'th_rejected',
          },
          400,
        );
      }
      throw siteError(e);
    }
    const now = nowMs();
    await store.putCredential(env.DB, user.id, await sealPassword(ring, user.id, pw), now);
    sites.set(user.id, { client, stamp: now, children: null }, now);
    return json({ connected: true });
  }

  async function handleDisconnect(env: Env, user: SessionUser): Promise<Response> {
    await limit(env, 'account', user.id, 'account changes');
    await store.deleteCredential(env.DB, user.id);
    sites.delete(user.id);
    return json({ connected: false });
  }

  async function handleDeleteAccount(req: Request, env: Env, user: SessionUser): Promise<Response> {
    const body = await readJson(req, 1024);
    if (body['confirm'] !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
    await store.deleteUserEverything(env.DB, user);
    sites.delete(user.id);
    const secure = new URL(req.url).protocol === 'https:';
    const res = json({ deleted: true });
    for (const name of ['better-auth.session_token', 'better-auth.session_data', '__Secure-better-auth.session_token', '__Secure-better-auth.session_data']) {
      res.headers.append('Set-Cookie', `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure || name.startsWith('__Secure-') ? '; Secure' : ''}`);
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

  return {
    async fetch(req: Request, env: Env): Promise<Response> {
      const url = new URL(req.url);
      try {
        // CSRF belt-and-braces on top of SameSite=Lax cookies: cross-origin POSTs are refused.
        if (req.method === 'POST') {
          const origin = req.headers.get('Origin');
          const fetchSite = req.headers.get('Sec-Fetch-Site');
          if ((origin !== null && origin !== url.origin) || fetchSite === 'cross-site') return json({ error: 'Cross-origin request refused' }, 403);
        }
        const path = url.pathname;
        if (path.startsWith('/api/auth/')) return await handleAuth(req, env, url);
        if (path === '/auth/confirm' && req.method === 'GET') return html(confirmPage(url.searchParams), 200, { 'Referrer-Policy': 'no-referrer' });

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
    },
  };
}

function siteError(e: unknown): Error {
  if (e instanceof HttpError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof AuthError || e instanceof TypeError) {
    return new HttpError(
      502,
      `Could not reach tzivoshashem.com (${redact(msg).slice(0, 120)}). If this keeps happening the site may be blocking requests from Cloudflare Workers.`,
      { code: 'site_unreachable' },
    );
  }
  return e instanceof Error ? e : new Error(msg);
}

function errorResponse(e: unknown, log: (m: string) => void): Response {
  if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status, e.headers);
  if (e instanceof v.BadRequest) return json({ error: e.message }, 400);
  const msg = redact(e instanceof Error ? e.message : String(e));
  if (e instanceof AuthError) return json({ error: siteError(e).message, code: 'site_unreachable' }, 502);
  if (e instanceof ConfigError || e instanceof CredentialKeyError) {
    log(`config error: ${msg}`);
    return json({ error: 'The server is not fully configured. Please tell the app owner.' }, 503);
  }
  if (e instanceof EmailError) {
    log(`email error: ${msg}`);
    return json({ error: 'Could not send the email. Please try again later.' }, 502);
  }
  if (/^Sheet does not match/.test(msg)) return json({ error: msg }, 409);
  if (e instanceof Anthropic.RateLimitError) return json({ error: 'The AI reader is busy. Please try again in a minute.' }, 503);
  if (e instanceof Anthropic.APIError) return json({ error: `AI reading failed${e.status ? ` (HTTP ${e.status})` : ''}. Please try again or type the numbers in.` }, 502);
  if (e instanceof ClaudeReadError) return json({ error: `Reading failed: ${msg}` }, 502);
  log(`unhandled: ${msg.slice(0, 300)}`);
  return json({ error: 'Server error' }, 500);
}

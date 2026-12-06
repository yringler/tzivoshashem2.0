/**
 * The Worker app: app-password gate, JSON API, printable sheets, static assets (web/dist).
 * Everything is `Cache-Control: no-store`. Never logs secrets, cookies or raw mission HTML.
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
import { ClaudeReadError, readNumbers, readOfficialSheet } from '../../scan/claude.js';
import { base64ToBytes } from '../../scan/png.js';
import { COOKIE_NAME, clearCookie, makeSessionToken, passwordMatches, readCookie, sessionCookie, verifySessionToken } from './auth.js';
import { loginPage } from './pages.js';
import * as v from './validate.js';

export interface Env {
  TH_USER: string;
  TH_PASS: string;
  ANTHROPIC_API_KEY: string;
  APP_PASSWORD: string;
  /** Optional separate cookie-signing secret (defaults to APP_PASSWORD). */
  SESSION_SECRET?: string;
  /** IANA zone used for "today" (future days are never written). Default America/New_York. */
  TIMEZONE?: string;
  ANTHROPIC_MODEL?: string;
  LAYOUTS: KVNamespace;
  ASSETS: Fetcher;
}

export interface Deps {
  readNumbers: typeof readNumbers;
  readOfficialSheet: typeof readOfficialSheet;
  newClient: () => TzivosHashemClient;
  now: () => Date;
  /** Delay after a wrong app password (ms). */
  loginFailDelayMs: number;
}

export const defaultDeps: Deps = {
  readNumbers,
  readOfficialSheet,
  newClient: () => new TzivosHashemClient({ writeDelayMs: 250 }),
  now: () => new Date(),
  loginFailDelayMs: 600,
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const MAX_BODY = 12 * 1024 * 1024;
const CHILDREN_TTL_MS = 5 * 60 * 1000;

const BASE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin', // 'no-referrer' would make browsers send `Origin: null` on our own form POSTs
  'X-Frame-Options': 'DENY',
};
const APP_CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
  const out = new Response(res.body, res);
  for (const [k, val] of Object.entries({ ...BASE_HEADERS, ...extra })) out.headers.set(k, val);
  return out;
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...headers } });

const html = (body: string, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { ...BASE_HEADERS, 'Content-Security-Policy': APP_CSP, 'Content-Type': 'text/html; charset=utf-8', ...headers } });

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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

/** Per-isolate state: logged-in tzivoshashem session and a short-lived children cache. */
export function createApp(deps: Deps = defaultDeps): { fetch(req: Request, env: Env): Promise<Response> } {
  let client: TzivosHashemClient | null = null;
  let loggingIn: Promise<TzivosHashemClient> | null = null;
  let children: { at: number; list: ChildSummary[] } | null = null;

  async function site(env: Env): Promise<TzivosHashemClient> {
    if (client) return client;
    if (!loggingIn) {
      loggingIn = (async () => {
        const c = deps.newClient();
        try {
          await c.login(env.TH_USER, env.TH_PASS);
        } catch (e) {
          throw siteError(e);
        }
        client = c;
        return c;
      })().finally(() => {
        loggingIn = null;
      });
    }
    return loggingIn;
  }

  /** Runs `fn` with the cached session; on AuthError logs in afresh once (the client also re-auths reads itself). */
  async function withSite<T>(env: Env, fn: (c: TzivosHashemClient) => Promise<T>): Promise<T> {
    const c = await site(env);
    try {
      return await fn(c);
    } catch (e) {
      if (!(e instanceof AuthError)) throw e;
      client = null;
      try {
        return await fn(await site(env));
      } catch (e2) {
        if (e2 instanceof AuthError) client = null;
        throw siteError(e2);
      }
    }
  }

  async function familyChildren(env: Env): Promise<ChildSummary[]> {
    const now = deps.now().getTime();
    if (children && now - children.at < CHILDREN_TTL_MS) return children.list;
    const list = summarizeChildren(await withSite(env, (c) => c.getChildren()));
    children = { at: now, list };
    return list;
  }

  /** Only ever touch this family's own children (the site does not obviously enforce it). */
  async function ownChild(env: Env, id: ChildId): Promise<ChildSummary> {
    const kid = (await familyChildren(env)).find((c) => c.id === id);
    if (!kid) throw new HttpError(404, 'Not one of your children');
    return kid;
  }

  async function fetchWeek(env: Env, childId: ChildId, weekJdn: Jdn | undefined): Promise<MissionWeek> {
    const pageHtml = await withSite(env, (c) => c.getMissionPageHtml(childId, weekJdn));
    return parseMissionPage(pageHtml, childId);
  }

  const today = (env: Env): Jdn => todayJdnIn(env.TIMEZONE || 'America/New_York', deps.now());

  async function readJson(req: Request): Promise<Record<string, unknown>> {
    const len = Number(req.headers.get('Content-Length') ?? '0');
    if (len > MAX_BODY) throw new HttpError(413, 'Request too large');
    const text = await req.text();
    if (text.length > MAX_BODY * 1.4) throw new HttpError(413, 'Request too large');
    try {
      return v.obj(JSON.parse(text) as unknown);
    } catch (e) {
      if (e instanceof v.BadRequest) throw e;
      throw new HttpError(400, 'Body must be JSON');
    }
  }

  const secretOf = (env: Env): string => env.SESSION_SECRET || env.APP_PASSWORD;

  async function isAuthed(req: Request, env: Env): Promise<boolean> {
    return verifySessionToken(secretOf(env), readCookie(req, COOKIE_NAME), deps.now().getTime());
  }

  // ───────────── route handlers ─────────────

  async function handleLogin(req: Request, env: Env): Promise<Response> {
    const form = await req.formData().catch(() => null);
    const pw = form?.get('password');
    const nextRaw = form?.get('next');
    const next = typeof nextRaw === 'string' && nextRaw.startsWith('/') && !nextRaw.startsWith('//') ? nextRaw : '/';
    if (!env.APP_PASSWORD) return html(loginPage({ error: 'APP_PASSWORD is not configured on the server.' }), 500);
    if (typeof pw !== 'string' || !(await passwordMatches(pw, env.APP_PASSWORD))) {
      await sleep(deps.loginFailDelayMs);
      return html(loginPage({ error: 'Wrong password — try again.', next }), 401);
    }
    const token = await makeSessionToken(secretOf(env), deps.now().getTime());
    return new Response(null, { status: 303, headers: { ...BASE_HEADERS, Location: next, 'Set-Cookie': sessionCookie(token) } });
  }

  async function handlePrint(req: Request, env: Env, target: string, url: URL): Promise<Response> {
    const weekJdn = parseWeekParam(url.searchParams.get('week'));
    const kids = target === 'all' ? await familyChildren(env) : [await ownChild(env, v.childIdOf(target))];
    if (kids.length === 0) throw new HttpError(404, 'No children on this account');
    const sheets: { week: MissionWeek; child: { first: string; last: string; firstHe?: string; lastHe?: string }; layout: SheetLayout }[] = [];
    for (const kid of kids) {
      const week = await fetchWeek(env, kid.id, weekJdn);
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

  async function handleReadNumbers(req: Request, env: Env): Promise<Response> {
    const body = await readJson(req);
    const raw = body['crops'];
    if (!Array.isArray(raw) || raw.length > 100) throw new HttpError(400, 'crops must be an array (≤100)');
    const crops = raw.map((c: unknown) => {
      const o = v.obj(c, 'crop');
      if (typeof o['png'] !== 'string' || o['png'].length > 400_000) throw new HttpError(400, 'crop.png must be base64 PNG (≤300KB)');
      const png = base64ToBytes(o['png']);
      if (png[0] !== 0x89 || png[1] !== 0x50) throw new HttpError(400, 'crop.png is not a PNG');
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
    const readings = await deps.readNumbers(crops, { apiKey: env.ANTHROPIC_API_KEY, ...(env.ANTHROPIC_MODEL ? { model: env.ANTHROPIC_MODEL } : {}), ...(context ? { context } : {}) });
    return json({ readings });
  }

  async function planFor(env: Env, sheet: ScannedSheet, allowRemovals: boolean, minConfidence: number | undefined) {
    await ownChild(env, sheet.childId);
    const live = await fetchWeek(env, sheet.childId, sheet.weekStartJdn);
    if (live.weekStartJdn !== sheet.weekStartJdn) throw new HttpError(409, 'The site returned a different week than the sheet');
    const plan = await planSync(live, sheet, { allowRemovals, todayJdn: today(env), ...(minConfidence !== undefined ? { minConfidence } : {}) });
    return { live, plan };
  }

  const missionsOf = (w: MissionWeek) => w.missions.map((m) => ({ key: m.key, section: m.section, name: m.name, kind: m.kind }));

  async function handlePlan(req: Request, env: Env): Promise<Response> {
    const body = await readJson(req);
    const sheet = v.sheet(body['sheet']);
    const { live, plan } = await planFor(env, sheet, v.optBool(body['allowRemovals'], 'allowRemovals'), v.optConfidence(body['minConfidence'], 'minConfidence'));
    return json({ plan, layoutMismatch: plan.layoutMismatch, liveLayoutHash: await layoutHash(live), missions: missionsOf(live) });
  }

  async function handleApply(req: Request, env: Env): Promise<Response> {
    const body = await readJson(req);
    const sheet = v.sheet(body['sheet']);
    const allowRemovals = v.optBool(body['allowRemovals'], 'allowRemovals');
    const minConfidence = v.optConfidence(body['minConfidence'], 'minConfidence');
    const expected = v.expectedOps(body['expectedOps']);
    const { plan } = await planFor(env, sheet, allowRemovals, minConfidence);
    if (v.opsFingerprint(plan.ops) !== v.opsFingerprint(expected)) {
      throw new HttpError(409, 'The plan changed since you reviewed it (the site was updated). Please review again.', { plan });
    }
    if (plan.ops.length === 0) return json({ done: [], failed: [], unverified: [], plan });
    const c = await site(env);
    const result = await applyPlan(c, plan);
    let medals: unknown = null;
    try {
      medals = await c.updateMedalsRanks(sheet.childId);
    } catch {
      medals = null;
    }
    const after = await fetchWeek(env, sheet.childId, sheet.weekStartJdn);
    const replan = await planSync(after, sheet, { allowRemovals, todayJdn: today(env), ...(minConfidence !== undefined ? { minConfidence } : {}) });
    return json({ done: result.done, failed: result.failed, unverified: replan.ops, medals, plan });
  }

  async function handleScanOfficial(req: Request, env: Env): Promise<Response> {
    const body = await readJson(req);
    const childId = v.childIdOf(body['childId']);
    await ownChild(env, childId);
    const mediaType = body['mediaType'];
    if (mediaType !== 'image/jpeg' && mediaType !== 'image/png' && mediaType !== 'image/webp') throw new HttpError(400, 'mediaType must be image/jpeg, image/png or image/webp');
    if (typeof body['image'] !== 'string') throw new HttpError(400, 'image must be base64');
    const bytes = base64ToBytes(body['image']);
    if (bytes.length > 5 * 1024 * 1024) throw new HttpError(413, 'Image too large (max 5 MB) — downscale it first');
    const weekJdn = typeof body['week'] === 'string' ? parseWeekParam(body['week']) : typeof body['week'] === 'number' ? v.jdnOf(body['week'], 'week') : undefined;
    const allowRemovals = v.optBool(body['allowRemovals'], 'allowRemovals');
    const week = await fetchWeek(env, childId, weekJdn);
    const res = await deps.readOfficialSheet({ bytes, mediaType }, week, {
      apiKey: env.ANTHROPIC_API_KEY,
      allowRemovals,
      ...(env.ANTHROPIC_MODEL ? { model: env.ANTHROPIC_MODEL } : {}),
    });
    const plan = await planSync(week, res.sheet, { allowRemovals, todayJdn: today(env) });
    return json({ sheet: res.sheet, review: res.review, plan, missions: missionsOf(week), weekStartJdn: week.weekStartJdn, parsha: week.parsha });
  }

  async function route(req: Request, env: Env, url: URL): Promise<Response> {
    const path = url.pathname;
    const method = req.method;
    let m: RegExpExecArray | null;

    if (path === '/api/children' && method === 'GET') return json({ children: await familyChildren(env), todayJdn: today(env), currentWeekJdn: weekStartFriday(today(env)) });
    if ((m = /^\/api\/week\/(\d{1,10})$/.exec(path)) && method === 'GET') {
      const id = v.childIdOf(m[1]);
      await ownChild(env, id);
      const week = await fetchWeek(env, id, parseWeekParam(url.searchParams.get('week')));
      return json({ week, layoutHash: await layoutHash(week) });
    }
    if ((m = /^\/print\/(all|\d{1,10})$/.exec(path)) && method === 'GET') return handlePrint(req, env, m[1] ?? '', url);
    if ((m = /^\/api\/layout\/([0-9a-zA-Z_-]{1,128})$/.exec(path)) && method === 'GET') {
      const stored = await env.LAYOUTS.get(m[1] ?? '');
      if (stored === null) return json({ error: 'Unknown layout — print the sheet from this app (or the CLI) first' }, 404);
      return new Response(stored, { headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' } });
    }
    if (path === '/api/read-numbers' && method === 'POST') return handleReadNumbers(req, env);
    if (path === '/api/plan' && method === 'POST') return handlePlan(req, env);
    if (path === '/api/apply' && method === 'POST') return handleApply(req, env);
    if (path === '/api/scan-official' && method === 'POST') return handleScanOfficial(req, env);
    if (path.startsWith('/api/')) return json({ error: 'Not found' }, 404);

    // Static UI (web/dist) — only after the gate.
    if (method !== 'GET' && method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
    const asset = await env.ASSETS.fetch(req);
    return withHeaders(asset, asset.headers.get('Content-Type')?.includes('text/html') ? { 'Content-Security-Policy': APP_CSP } : {});
  }

  return {
    async fetch(req: Request, env: Env): Promise<Response> {
      const url = new URL(req.url);
      try {
        // CSRF belt-and-braces on top of SameSite=Strict: cross-origin POSTs are refused.
        if (req.method === 'POST') {
          const origin = req.headers.get('Origin');
          const fetchSite = req.headers.get('Sec-Fetch-Site');
          if ((origin !== null && origin !== url.origin) || fetchSite === 'cross-site') return json({ error: 'Cross-origin request refused' }, 403);
        }
        if (url.pathname === '/login') {
          if (req.method === 'POST') return await handleLogin(req, env);
          return html(loginPage({ next: url.searchParams.get('next') ?? '/' }));
        }
        if (url.pathname === '/logout' && req.method === 'POST') {
          return new Response(null, { status: 303, headers: { ...BASE_HEADERS, Location: '/login', 'Set-Cookie': clearCookie() } });
        }
        if (!(await isAuthed(req, env))) {
          if (url.pathname.startsWith('/api/')) return json({ error: 'Not signed in' }, 401);
          return html(loginPage({ next: url.pathname + url.search }), 401);
        }
        return await route(req, env, url);
      } catch (e) {
        return errorResponse(e);
      }
    },
  };
}

function siteError(e: unknown): Error {
  if (e instanceof HttpError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof AuthError) {
    return new HttpError(502, `Could not sign in to tzivoshashem.com (${redact(msg)}). If this keeps happening the site may be blocking requests from Cloudflare Workers — use the CLI from home instead.`);
  }
  return e instanceof Error ? e : new Error(msg);
}

function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
  if (e instanceof v.BadRequest) return json({ error: e.message }, 400);
  const msg = redact(e instanceof Error ? e.message : String(e));
  if (e instanceof AuthError) return json({ error: siteError(e).message }, 502);
  if (/^Sheet does not match/.test(msg)) return json({ error: msg }, 409);
  if (e instanceof Anthropic.APIError) return json({ error: `Claude API error${e.status ? ` (HTTP ${e.status})` : ''}: ${msg.slice(0, 200)}` }, 502);
  if (e instanceof ClaudeReadError) return json({ error: `Reading failed: ${msg}` }, 502);
  return json({ error: `Server error: ${msg.slice(0, 300)}` }, 500);
}

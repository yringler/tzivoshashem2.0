import type {
  AddFunction,
  ChildId,
  DeleteFunction,
  GetChildrenResponse,
  Jdn,
  TaskId,
  UpdateMedalsRanksResponse,
  WriteResponse,
} from './types.js';
import { weekStartFriday } from './jdn.js';
import { RELAY_CONTENT_TYPE, RELAY_PATH, RelayKeyError, importRelayKey, openResponse, sealRequest, type RelayMethod } from './relayEnvelope.js';

const BASE = 'https://tzivoshashem.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

/** The site returned (or can only return) a different week than the one asked for. */
export class WeekMismatchError extends Error {}

/** JDN from the mission page's `<a id="previous" … href="…&d=<jdn>">`; null if absent. */
export function previousWeekLinkJdn(html: string): Jdn | null {
  const tag = /<a\b[^>]*\bid=["']previous["'][^>]*>/i.exec(html)?.[0];
  const m = tag ? /[?&;]d=(\d+)/.exec(tag) : null;
  return m ? Number(m[1]) : null;
}

export class AuthError extends Error {}

/**
 * tzivoshashem.com's Cloudflare protection blocked or challenged the request (not a wrong password, not an expired
 * session). Extends AuthError so existing "could not reach the site" handling still applies, but it is never
 * retried by re-logging in. The message carries only the status and the `cf-mitigated` / `cf-ray` values.
 */
export class SiteBlockedError extends AuthError {
  constructor(
    readonly status: number,
    readonly cfMitigated: string | null,
    readonly cfRay: string | null,
  ) {
    const parts = [`HTTP ${status}`];
    if (cfMitigated) parts.push(`cf-mitigated: ${cfMitigated}`);
    if (cfRay) parts.push(`cf-ray: ${cfRay}`);
    super(`Blocked by tzivoshashem.com's Cloudflare protection (${parts.join(', ')})`);
    this.name = 'SiteBlockedError';
  }
}

/**
 * The connection relay failed (it said so with `X-Relay-Error`, could not be reached, answered something we cannot
 * open, or is misconfigured); the site itself gave no answer. Codes: the relay's own (`unauthorized`, `stale`,
 * `replay`, `not_found`, `too_large`, `busy`, `upstream_timeout`, `upstream_unreachable`), `http_<status>` (a non-200 reply
 * without `X-Relay-Error`), plus `unreachable` (fetch to the relay failed), `bad_response` (the sealed reply did not
 * open: wrong key, tampered, or not an envelope) and `misconfigured` (bad relay URL or key).
 * Extends AuthError like SiteBlockedError, and is likewise never retried by re-logging in.
 */
export class RelayError extends AuthError {
  constructor(
    readonly code: string,
    readonly status: number | null = null,
  ) {
    super(`Connection relay error: ${code}${status !== null ? ` (HTTP ${status})` : ''}`);
    this.name = 'RelayError';
  }
}

/**
 * Relay codes that mean the server's relay setup is wrong (key mismatch, clock skew, client/relay version mismatch),
 * not a transient network problem. Everything else (upstream_*, unreachable, http_5xx) is "could not reach".
 */
export const RELAY_CONFIG_CODES: ReadonlySet<string> = new Set(['unauthorized', 'stale', 'replay', 'bad_response', 'not_found', 'too_large', 'misconfigured']);

/** True for errors that re-logging in cannot fix (blocked by the site's firewall, relay failure). */
export const isAccessError = (e: unknown): e is SiteBlockedError | RelayError => e instanceof SiteBlockedError || e instanceof RelayError;
export class WriteError extends Error {}
/** The site answered the write with an explicit `false`: it refused it (unlike an error page or a dropped connection). */
export class WriteRefusedError extends WriteError {}

export interface ClientOptions {
  baseUrl?: string;
  /** Delay between write calls (ms). Be gentle with the server. */
  writeDelayMs?: number;
  /** Log function; receives already-redacted strings. */
  log?: (msg: string) => void;
  /**
   * Keep the username/password in memory so reads can re-authenticate transparently (default true, CLI).
   * The Worker passes false: it decrypts the stored password only at the moment it logs in.
   */
  rememberCredentials?: boolean;
  /**
   * Send every request through the connection relay (apps/relay) instead of straight to the site: each request is
   * sealed with the shared AES key (relayEnvelope.ts) and POSTed to `url + RELAY_PATH`; the sealed reply is opened
   * and handled exactly like a direct site response. Origin/Referer inside the envelope still name the site.
   * `url` must be a bare `https://` origin (a trailing slash is tolerated), else RelayError('misconfigured') at
   * construction. `key` is a CryptoKey or the base64 key (imported once, on first use; a bad one →
   * RelayError('misconfigured')). The key never travels and is never logged.
   */
  relay?: { url: string; key: CryptoKey | string };
}

/** Validates and normalizes a relay base URL: `https:`, no credentials, no path beyond `/`, no query or fragment. */
export function normalizeRelayUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new RelayError('misconfigured');
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash || raw.includes('?') || raw.includes('#')) {
    throw new RelayError('misconfigured');
  }
  return u.origin;
}

/** Cloudflare challenge / block / error page markers (only checked on 403/503 text/html bodies). */
const CF_PAGE_RE =
  /Just a moment|Attention Required|cf-error|id="cf-wrapper"|challenge-platform|cf-browser-verification|Error 10(?:0\d|1\d|20)\b|Sorry, you have been blocked/i;

/** Strip secrets from anything we might log. */
export function redact(s: string): string {
  return s
    .replace(/(admin=)[^&;\s"']+/gi, '$1<redacted>')
    .replace(/(PHPSESSID=)[^&;\s"']+/gi, '$1<redacted>')
    .replace(/(password=)[^&;\s"']+/gi, '$1<redacted>');
}

const safeAtob = (s: string): string => {
  try {
    return atob(s);
  } catch {
    return '';
  }
};

/** auth.php returns the key as plain text; tolerate a JSON-quoted or percent-encoded variant. */
function normalizeAuthBody(text: string): string {
  let body = text.trim();
  if (/^"[^"]*"$/.test(body)) body = body.slice(1, -1);
  if (/%[0-9A-Fa-f]{2}/.test(body)) {
    try {
      body = decodeURIComponent(body);
    } catch {
      /* leave as-is; validation below rejects it */
    }
  }
  return body.trim();
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Minimal cookie-jar client. Single host, so a Map<name,value> is enough.
 * Portable: Node 22+ and Cloudflare Workers (global fetch/atob; uses Headers.getSetCookie when available).
 */
export class TzivosHashemClient {
  /** The site's origin: used for Origin/Referer and the print URL. */
  private readonly base: string;
  /** Relay mode: the relay's origin and (lazily imported, once) key. Null = direct. */
  private readonly relay: { url: string; key: CryptoKey | string } | null;
  private relayKeyPromise: Promise<CryptoKey> | null = null;
  private readonly writeDelayMs: number;
  private readonly log: (msg: string) => void;
  private readonly cookies = new Map<string, string>();
  private credentials: { username: string; password: string } | null = null;
  private readonly rememberCredentials: boolean;

  constructor(opts: ClientOptions = {}) {
    this.base = opts.baseUrl ?? BASE;
    if (opts.relay) {
      if (!opts.relay.key) throw new RelayError('misconfigured');
      this.relay = { url: normalizeRelayUrl(opts.relay.url), key: opts.relay.key };
    } else {
      this.relay = null;
    }
    this.writeDelayMs = opts.writeDelayMs ?? 200;
    this.log = opts.log ?? (() => undefined);
    this.rememberCredentials = opts.rememberCredentials ?? true;
  }

  get adminKey(): string | null {
    return this.cookies.get('admin') ?? null;
  }

  /** Family ID decoded from the admin key (base64 "familyId:hash"). */
  get familyId(): number | null {
    const key = this.adminKey;
    if (!key) return null;
    try {
      const decoded = atob(decodeURIComponent(key));
      const id = Number(decoded.split(':')[0]);
      return Number.isFinite(id) ? id : null;
    } catch {
      return null;
    }
  }

  // ───────────── low-level ─────────────

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private storeSetCookies(res: Response): void {
    const h = res.headers as Headers & { getSetCookie?: () => string[] };
    this.storeCookieLines(h.getSetCookie?.() ?? (res.headers.get('set-cookie') ? [res.headers.get('set-cookie') as string] : []));
  }

  private storeCookieLines(list: readonly string[]): void {
    for (const line of list) {
      const [pair] = line.split(';');
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }

  private async request(
    path: string,
    init: { method?: 'GET' | 'POST'; form?: Record<string, string>; referer?: string; xhr?: boolean } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
      Origin: this.base,
      Referer: init.referer ?? `${this.base}/mobile/reg/parent_detail.html`,
    };
    if (init.xhr !== false) headers['X-Requested-With'] = 'XMLHttpRequest';
    const cookie = this.cookieHeader();
    if (cookie) headers['Cookie'] = cookie;

    let body: string | undefined;
    if (init.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      body = new URLSearchParams(init.form).toString();
    }

    const method = init.method ?? 'GET';
    this.log(`${method} ${redact(path)}${this.relay ? ' (via relay)' : ''}`);
    if (this.relay) {
      const { res, setCookies } = await this.viaRelay(this.relay.url, method, path, headers, body);
      await this.checkAccess(res);
      this.storeCookieLines(setCookies);
      return res;
    }
    const res = await fetch(this.base + path, { method, headers, body, redirect: 'manual' });
    await this.checkAccess(res);
    this.storeSetCookies(res);
    return res;
  }

  private relayKey(key: CryptoKey | string): Promise<CryptoKey> {
    if (typeof key !== 'string') return Promise.resolve(key);
    this.relayKeyPromise ??= importRelayKey(key).catch((e: unknown) => {
      if (e instanceof RelayKeyError) throw new RelayError('misconfigured');
      throw e;
    });
    return this.relayKeyPromise;
  }

  /**
   * One request through the relay: seal, POST to `relay + RELAY_PATH`, open the sealed reply, and rebuild it as the
   * site's own Response (Set-Cookie lines are returned separately and fed straight into the cookie jar, since a
   * constructed Response may drop Set-Cookie headers).
   */
  private async viaRelay(
    relayUrl: string,
    method: RelayMethod,
    path: string,
    headers: Record<string, string>,
    body: string | undefined,
  ): Promise<{ res: Response; setCookies: string[] }> {
    const key = await this.relayKey(this.relay?.key ?? '');
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const { wire, requestId } = await sealRequest(key, { method, path, headers: lower, body: body ?? null });
    let outer: Response;
    try {
      outer = await fetch(relayUrl + RELAY_PATH, {
        method: 'POST',
        headers: { 'Content-Type': RELAY_CONTENT_TYPE },
        body: wire,
        redirect: 'manual',
      });
    } catch {
      throw new RelayError('unreachable');
    }
    const ctype = (outer.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (outer.status !== 200 || ctype !== RELAY_CONTENT_TYPE) {
      await outer.body?.cancel().catch(() => undefined);
      const code = (outer.headers.get('x-relay-error') ?? '').trim().slice(0, 40).replace(/[^a-z0-9_-]/gi, '');
      throw new RelayError(code || `http_${outer.status}`, outer.status);
    }
    let inner: Awaited<ReturnType<typeof openResponse>>;
    try {
      inner = await openResponse(key, requestId, new Uint8Array(await outer.arrayBuffer()));
    } catch {
      throw new RelayError('bad_response');
    }
    if (!Number.isInteger(inner.status) || inner.status < 200 || inner.status > 599) throw new RelayError('bad_response');
    const nullBody = inner.status === 204 || inner.status === 205 || inner.status === 304;
    const res = new Response(nullBody ? null : inner.body, { status: inner.status, headers: inner.headers });
    return { res, setCookies: inner.setCookies };
  }

  /** Throws SiteBlockedError for Cloudflare blocks/challenges (direct, or the site's reply inside the relay envelope). */
  private async checkAccess(res: Response): Promise<void> {
    if (res.ok) return;
    const cfMitigated = res.headers.get('cf-mitigated');
    const cfRay = res.headers.get('cf-ray');
    const clean = (v: string | null): string | null => (v ? v.trim().slice(0, 64).replace(/[^\w.-]/g, '') || null : null);
    if (cfMitigated) {
      await res.body?.cancel();
      throw new SiteBlockedError(res.status, clean(cfMitigated), clean(cfRay));
    }
    if ((res.status === 403 || res.status === 503) && /text\/html/i.test(res.headers.get('content-type') ?? '')) {
      const text = await res.clone().text();
      if (CF_PAGE_RE.test(text.slice(0, 64 * 1024))) throw new SiteBlockedError(res.status, null, clean(cfRay));
    }
  }

  // ───────────── auth ─────────────

  async login(username: string, password: string): Promise<void> {
    this.cookies.clear();
    this.credentials = this.rememberCredentials ? { username, password } : null;
    const res = await this.request('/mobile/reg/ajax/auth.php', {
      method: 'POST',
      form: { username, password },
      referer: `${this.base}/mobile/reg/`,
    });
    const body = normalizeAuthBody(await res.text());
    // Success body is the admin key: base64("<familyId>:<hex>"). (UNVERIFIED: exact failure format —
    // anything that is not a base64 "id:hash" string is treated as failure; see docs/VERIFY_LIVE.md.)
    const looksLikeKey = /^[A-Za-z0-9+/]+=*$/.test(body) && /^\d+:/.test(safeAtob(body));
    if (!res.ok || !looksLikeKey || !this.cookies.has('PHPSESSID')) {
      this.cookies.clear();
      throw new AuthError(`Login failed (HTTP ${res.status})`);
    }
    // The browser's JS stores this as the `admin` cookie. Percent-encode it so PHP's cookie
    // urldecode() gives back the exact key ('+' would otherwise become a space). If the server
    // ever sets the cookie itself, trust its value instead.
    if (!this.cookies.has('admin')) this.cookies.set('admin', encodeURIComponent(body));
  }

  /** Re-login once if a call looks unauthenticated. */
  private async withReauth<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AuthError && !isAccessError(e) && this.credentials) {
        await this.login(this.credentials.username, this.credentials.password);
        return fn();
      }
      throw e;
    }
  }

  // ───────────── reads ─────────────

  async getChildren(): Promise<GetChildrenResponse> {
    return this.withReauth(async () => {
      const key = this.adminKey;
      if (!key) throw new AuthError('Not logged in');
      const res = await this.request('/mobile/reg/ajax/getChildren.php', {
        method: 'POST',
        form: { admin: decodeURIComponent(key) },
      });
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new AuthError('getChildren returned non-JSON (session expired?)');
      }
      if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { children?: unknown }).children !== 'object') {
        throw new AuthError('getChildren returned no children object (session expired?)');
      }
      return parsed as GetChildrenResponse;
    });
  }

  /** Raw HTML of the mission week. `weekJdn` = any day in the target week; omit for current. */
  /**
   * Raw HTML of a whole Fri→Thu mission week. `weekJdn` = any day in the target week; omit for the current week.
   *
   * The site's `d=` is the LAST day of a 7-day window, not "a day in the week":
   *  - no `d`                       → the current week (Fri→Thu), full page;
   *  - `d` = Thursday of a PAST week → that week, full page;
   *  - any other `d` (incl. this week's not-yet-arrived Thursday, which is clamped to today) → a misaligned window
   *    holding only the date-ranged special missions — no daily grid, no regular weekly sections.
   * A real week page's "previous" link points at the day before it starts; a misaligned one points at d−7. So we
   * try the current week first, then the past-week form, and accept only a page whose previous link is start−1.
   * Future weeks can't be served by the site at all → WeekMismatchError.
   */
  async getMissionPageHtml(childId: ChildId, weekJdn?: Jdn): Promise<string> {
    if (weekJdn === undefined) return this.fetchMissionPage(childId);
    const start = weekStartFriday(weekJdn);
    const current = await this.fetchMissionPage(childId);
    if (previousWeekLinkJdn(current) === start - 1) return current;
    const past = await this.fetchMissionPage(childId, start + 6);
    if (previousWeekLinkJdn(past) === start - 1) return past;
    const cur = previousWeekLinkJdn(current);
    throw new WeekMismatchError(
      `The site has no page for the week starting JDN ${start}` +
        (cur !== null && start > cur + 1 ? ' (future weeks open on their Friday)' : ''),
    );
  }

  private async fetchMissionPage(childId: ChildId, d?: Jdn): Promise<string> {
    return this.withReauth(async () => {
      const q = new URLSearchParams({ id: String(childId), daily: 'false', desktop: 'true' });
      if (d !== undefined) q.set('d', String(d));
      const res = await this.request(`/mobile/getMissionPage.php?${q.toString()}`, {
        referer: `${this.base}/mobile/missionsNew.html?id=${childId}`,
      });
      const html = await res.text();
      if (!html.includes('panel-heading')) throw new AuthError('Mission page missing content (session expired?)');
      return html;
    });
  }

  // ───────────── writes ─────────────

  private async callFunction(
    file: 'add_functions.php' | 'delete_functions.php',
    fn: AddFunction | DeleteFunction,
    params: (string | number | null)[],
  ): Promise<void> {
    // Mirror the site's Array.toString(): null/undefined → "".
    const parameters = params.map((p) => (p === null ? '' : String(p))).join(',');
    const path = `/${file}?function_name=${fn}&parameters=${parameters}&update=1`;
    const res = await this.request(path, { referer: `${this.base}/mobile/missionsNew.html` });
    const text = (await res.text()).trim();
    let parsed: WriteResponse;
    try {
      parsed = JSON.parse(text) as WriteResponse;
    } catch {
      throw new WriteError(`${fn}: non-JSON response`);
    }
    if (parsed === false || parsed === 0 || parsed === '0') throw new WriteRefusedError(`${fn}: server returned false`);
    await sleep(this.writeDelayMs);
  }

  addDailyMark(childId: ChildId, taskId: TaskId, jdn: Jdn): Promise<void> {
    return this.callFunction('add_functions.php', 'add_daily_task_mark2', [childId, taskId, jdn]);
  }
  deleteDailyMark(childId: ChildId, taskId: TaskId, jdn: Jdn): Promise<void> {
    return this.callFunction('delete_functions.php', 'delete_daily_task_mark2', [childId, taskId, jdn]);
  }
  addWeeklyMark(childId: ChildId, taskId: TaskId, jdn: Jdn, mechunachId: string | null = null): Promise<void> {
    return this.callFunction('add_functions.php', 'add_task_mark', [childId, taskId, jdn, mechunachId]);
  }
  deleteWeeklyMark(childId: ChildId, taskId: TaskId, jdn: Jdn, mechunachId: string | null = null): Promise<void> {
    return this.callFunction('delete_functions.php', 'delete_task_mark', [childId, taskId, jdn, mechunachId]);
  }
  /** Overwrites the value. 0 clears. */
  setNumber(childId: ChildId, taskId: TaskId, jdn: Jdn, value: number): Promise<void> {
    if (!Number.isInteger(value) || value < 0 || value > 999) throw new RangeError(`bad value ${value}`);
    return this.callFunction('add_functions.php', 'add_mark', [childId, taskId, jdn, value]);
  }

  /** Recompute medals/rank (what the site calls after each write). Call once after a batch. */
  async updateMedalsRanks(childId: ChildId): Promise<UpdateMedalsRanksResponse> {
    let res: Response;
    try {
      res = await this.request('/ajax/updateMedalsRanks.php', {
        method: 'POST',
        form: { user: String(childId) },
        referer: `${this.base}/mobile/missionsNew.html?id=${childId}`,
      });
    } catch (e) {
      // Best effort, like a non-JSON answer: a block here must not turn the writes already made into a failure.
      if (isAccessError(e)) {
        this.log(`updateMedalsRanks skipped: ${e.message}`);
        return {};
      }
      throw e;
    }
    try {
      return (await res.json()) as UpdateMedalsRanksResponse;
    } catch {
      return {};
    }
  }

  /** Official print sheet URL (contains the admin key — treat as a secret). */
  printUrl(childId: ChildId): string {
    const key = this.adminKey;
    if (!key) throw new AuthError('Not logged in');
    return `${this.base}/mission_report/newParentPrint.php?id=${childId}&admin=${key}`;
  }
}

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

const BASE = 'https://tzivoshashem.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

export class AuthError extends Error {}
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
}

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
  private readonly base: string;
  private readonly writeDelayMs: number;
  private readonly log: (msg: string) => void;
  private readonly cookies = new Map<string, string>();
  private credentials: { username: string; password: string } | null = null;
  private readonly rememberCredentials: boolean;

  constructor(opts: ClientOptions = {}) {
    this.base = opts.baseUrl ?? BASE;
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
    const list = h.getSetCookie?.() ?? (res.headers.get('set-cookie') ? [res.headers.get('set-cookie') as string] : []);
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
    const url = this.base + path;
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

    this.log(`${init.method ?? 'GET'} ${redact(path)}`);
    const res = await fetch(url, { method: init.method ?? 'GET', headers, body, redirect: 'manual' });
    this.storeSetCookies(res);
    return res;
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
      if (e instanceof AuthError && this.credentials) {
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
  async getMissionPageHtml(childId: ChildId, weekJdn?: Jdn): Promise<string> {
    return this.withReauth(async () => {
      const q = new URLSearchParams({ id: String(childId), daily: 'false', desktop: 'true' });
      if (weekJdn !== undefined) q.set('d', String(weekJdn));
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
    const res = await this.request('/ajax/updateMedalsRanks.php', {
      method: 'POST',
      form: { user: String(childId) },
      referer: `${this.base}/mobile/missionsNew.html?id=${childId}`,
    });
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

/**
 * Fake tzivoshashem.com with several families (tests + local demo). Each account is username (email) +
 * password; a PHPSESSID belongs to the account that logged in, and getChildren returns only that family.
 * The mission page is the redacted sample for any child id (the real site's ownership checks are unknown —
 * the app must enforce ownership itself, which is what the tests check via `calls`).
 */
import type { GetChildrenResponse } from '../core/types.js';

export interface FakeAccount {
  password: string;
  familyId: number;
  children: GetChildrenResponse;
}

export interface FakeSiteOptions {
  accounts: Record<string, FakeAccount>;
  missionHtml: string;
  /** Used for any username not in `accounts` (demo: every email works with this account's password). */
  anyUsername?: FakeAccount;
}

export interface FakeSite {
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** path (+ query for writes and mission pages) and the account the session belonged to */
  calls: { path: string; account: string | null }[];
  logins: { username: string; ok: boolean }[];
  /** Invalidate every session (forces re-login). */
  expireAll(): void;
}

export function childrenFor(base: GetChildrenResponse, idOffset: number): GetChildrenResponse {
  const children: GetChildrenResponse['children'] = {};
  for (const [k, c] of Object.entries(base.children)) {
    const id = String(Number(c.user_id) + idOffset);
    children[idOffset ? id : k] = { ...c, user_id: id };
  }
  return { ...base, children };
}

export function createFakeSite(opts: FakeSiteOptions): FakeSite {
  const sessions = new Map<string, string>(); // PHPSESSID → username
  const calls: FakeSite['calls'] = [];
  const logins: FakeSite['logins'] = [];
  let n = 0;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'tzivoshashem.com') throw new Error(`unexpected host ${url.hostname}`);
    const cookie = new Headers(init?.headers).get('Cookie') ?? '';
    const sid = /PHPSESSID=([^;]+)/.exec(cookie)?.[1] ?? '';
    const who = sessions.get(sid) ?? null;
    const detail = url.search.includes('function_name') || url.pathname.includes('getMissionPage') ? url.search : '';
    calls.push({ path: url.pathname + detail, account: who });
    if (url.pathname === '/mobile/reg/ajax/auth.php') {
      const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
      const username = form.get('username') ?? '';
      const acct = opts.accounts[username] ?? opts.anyUsername;
      const ok = !!acct && acct.password === form.get('password');
      logins.push({ username, ok });
      if (!ok) return new Response('0'); // the real failure body is unknown; anything that isn't a key = failure
      const id = `sess${String(++n).padStart(28, '0')}`;
      sessions.set(id, username);
      return new Response(btoa(`${acct.familyId}:${'ab'.repeat(32)}`), { headers: { 'Set-Cookie': `PHPSESSID=${id}; path=/` } });
    }
    if (!who) return new Response('<html>login</html>');
    const acct = opts.accounts[who] ?? opts.anyUsername;
    if (!acct) return new Response('<html>login</html>');
    if (url.pathname === '/mobile/reg/ajax/getChildren.php') return new Response(JSON.stringify(acct.children));
    if (url.pathname === '/mobile/getMissionPage.php') return new Response(opts.missionHtml);
    if (url.pathname === '/add_functions.php' || url.pathname === '/delete_functions.php') return new Response('1');
    if (url.pathname === '/ajax/updateMedalsRanks.php') return new Response('{}');
    return new Response('404', { status: 404 });
  };
  return { fetch: fetchImpl, calls, logins, expireAll: () => sessions.clear() };
}

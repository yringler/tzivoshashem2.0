/**
 * Per-user tzivoshashem.com sessions, shared by the Worker apps. Site access uses the signed-in user's own
 * credentials only: a per-user TzivosHashemClient cached per isolate (bounded LRU + TTL, keyed by user id,
 * invalidated when the stored credential changes or disappears).
 */
import { AuthError, isAccessError, type TzivosHashemClient } from '@th/core/client';
import { parseMissionPage } from '@th/core/parseMissionPage';
import { assertWholeWeek } from '@th/core/sync';
import type { ChildId, Jdn, MissionWeek } from '@th/core/types';
import type { SessionUser } from './auth.js';
import { summarizeChildren, type ChildSummary } from './children.js';
import { DecryptError, loadKeyRing, openPassword, sealPassword } from './crypto.js';
import type { SharedEnv } from './env.js';
import { accessErrorLog, HttpError, siteError } from './http.js';
import { TtlLru } from './lru.js';
import * as store from './store.js';

const CHILDREN_TTL_MS = 5 * 60 * 1000;
const SITE_CACHE_MAX = 200;
const SITE_CACHE_TTL_MS = 20 * 60 * 1000;

export const NOT_CONNECTED = 'Connect your Tzivos Hashem account first.';

/**
 * "Login failed (HTTP 200)" = the site itself answered 2xx but did not accept the credentials. Anything else
 * (unreachable, blocked by Cloudflare, a relay failure) is never a rejection: it must not read as "wrong password".
 */
export const isRejection = (e: unknown): boolean => e instanceof AuthError && !isAccessError(e) && /\(HTTP 2\d\d\)/.test(e.message);

export { siteError };

export interface SiteDeps {
  /** A fresh client for one user's session. Gets the env so it can use the relay (see relayFromEnv). */
  newClient: (env: SharedEnv) => TzivosHashemClient;
  now: () => Date;
  log: (msg: string) => void;
}

/** Per-user site session (never shared between users). */
export interface UserSite {
  client: TzivosHashemClient;
  /** th_credential.updated_at the session was created from. */
  stamp: number;
  children: { at: number; list: ChildSummary[] } | null;
}

export interface SiteSessions {
  siteFor(env: SharedEnv, user: SessionUser): Promise<UserSite>;
  /** Runs `fn` with the user's site session; on AuthError logs in afresh once. */
  withSite<T>(env: SharedEnv, user: SessionUser, fn: (c: TzivosHashemClient) => Promise<T>): Promise<T>;
  /** The family's children (cached 5 minutes per isolate; `fresh` bypasses the cache, e.g. after a promotion). */
  familyChildren(env: SharedEnv, user: SessionUser, opts?: { fresh?: boolean }): Promise<ChildSummary[]>;
  /** Only ever touch this user's own children (the site does not obviously enforce it). */
  ownChild(env: SharedEnv, user: SessionUser, id: ChildId): Promise<ChildSummary>;
  fetchWeek(env: SharedEnv, user: SessionUser, childId: ChildId, weekJdn: Jdn | undefined): Promise<MissionWeek>;
  /**
   * Checks the password by logging in with the user's email, then stores it sealed and caches the session.
   * 'rejected' = the site answered but did not accept it (nothing stored). Unreachable → HttpError 502.
   */
  connect(env: SharedEnv, user: SessionUser, password: string): Promise<'connected' | 'rejected'>;
  /** Drops this isolate's cached session (after disconnect / account deletion). */
  invalidate(userId: string): void;
}

export function createSiteSessions(deps: SiteDeps): SiteSessions {
  const sites = new TtlLru<string, UserSite>(SITE_CACHE_MAX, SITE_CACHE_TTL_MS);
  const loggingIn = new Map<string, Promise<UserSite>>();
  const nowMs = (): number => deps.now().getTime();
  /** Logs blocked / relay failures (status, cf-ray, cf-mitigated) so `wrangler tail` shows them, then maps the error. */
  const failed = (e: unknown): Error => {
    const line = accessErrorLog(e);
    if (line) deps.log(line);
    return siteError(e);
  };

  async function loginSite(env: SharedEnv, user: SessionUser): Promise<UserSite> {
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
    const client = deps.newClient(env);
    try {
      await client.login(user.email, password);
    } catch (e) {
      if (isRejection(e)) {
        throw new HttpError(409, 'tzivoshashem.com no longer accepts your saved password. Please enter it again.', { code: 'reconnect' });
      }
      throw failed(e);
    }
    const site: UserSite = { client, stamp: row.updatedAt, children: null };
    sites.set(user.id, site, nowMs());
    return site;
  }

  async function siteFor(env: SharedEnv, user: SessionUser): Promise<UserSite> {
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

  async function withSite<T>(env: SharedEnv, user: SessionUser, fn: (c: TzivosHashemClient) => Promise<T>): Promise<T> {
    const s = await siteFor(env, user);
    try {
      return await fn(s.client);
    } catch (e) {
      if (!(e instanceof AuthError)) throw e;
      // Blocked / relay failure: logging in again cannot help (and would only hit the block again).
      if (isAccessError(e)) throw failed(e);
      sites.delete(user.id);
      const again = await siteFor(env, user);
      try {
        return await fn(again.client);
      } catch (e2) {
        if (e2 instanceof AuthError && !isAccessError(e2)) sites.delete(user.id);
        throw failed(e2);
      }
    }
  }

  async function familyChildren(env: SharedEnv, user: SessionUser, opts: { fresh?: boolean } = {}): Promise<ChildSummary[]> {
    const s = await siteFor(env, user);
    if (!opts.fresh && s.children && nowMs() - s.children.at < CHILDREN_TTL_MS) return s.children.list;
    const list = summarizeChildren(await withSite(env, user, (c) => c.getChildren()));
    const cur = sites.get(user.id, nowMs());
    if (cur) cur.children = { at: nowMs(), list };
    return list;
  }

  async function ownChild(env: SharedEnv, user: SessionUser, id: ChildId): Promise<ChildSummary> {
    const kid = (await familyChildren(env, user)).find((c) => c.id === id);
    if (!kid) throw new HttpError(404, 'Not one of your children');
    return kid;
  }

  async function fetchWeek(env: SharedEnv, user: SessionUser, childId: ChildId, weekJdn: Jdn | undefined): Promise<MissionWeek> {
    const pageHtml = await withSite(env, user, (c) => c.getMissionPageHtml(childId, weekJdn));
    const week = parseMissionPage(pageHtml, childId);
    assertWholeWeek(week);
    return week;
  }

  async function connect(env: SharedEnv, user: SessionUser, password: string): Promise<'connected' | 'rejected'> {
    const ring = await loadKeyRing(env); // fail before contacting the site if keys are misconfigured
    const client = deps.newClient(env);
    try {
      await client.login(user.email, password);
    } catch (e) {
      if (isRejection(e)) return 'rejected';
      throw failed(e);
    }
    const now = nowMs();
    await store.putCredential(env.DB, user.id, await sealPassword(ring, user.id, password), now);
    sites.set(user.id, { client, stamp: now, children: null }, now);
    return 'connected';
  }

  return { siteFor, withSite, familyChildren, ownChild, fetchWeek, connect, invalidate: (userId) => sites.delete(userId) };
}

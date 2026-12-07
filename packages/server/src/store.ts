/**
 * The app's own D1 tables (see migrations/0002_app.sql): encrypted tzivoshashem.com credentials, daily AI
 * quotas and fixed-window rate limits. Better Auth owns `user`, `session`, `account`, `verification`, `rateLimit`.
 * No mission data or photos are stored.
 */
import type { Sealed } from './crypto.js';

export interface CredentialRow extends Sealed {
  /** ms since epoch; changes whenever the password is (re)saved — used to invalidate cached site sessions. */
  updatedAt: number;
}

export async function getCredential(db: D1Database, userId: string): Promise<CredentialRow | null> {
  const r = await db
    .prepare('SELECT ciphertext, iv, key_version, updated_at FROM th_credential WHERE user_id = ?1')
    .bind(userId)
    .first<{ ciphertext: string; iv: string; key_version: number; updated_at: number }>();
  return r ? { ciphertext: r.ciphertext, iv: r.iv, keyVersion: Number(r.key_version), updatedAt: Number(r.updated_at) } : null;
}

/** Cheap existence/version probe (no ciphertext read). */
export async function credentialStamp(db: D1Database, userId: string): Promise<number | null> {
  const r = await db.prepare('SELECT updated_at FROM th_credential WHERE user_id = ?1').bind(userId).first<{ updated_at: number }>();
  return r ? Number(r.updated_at) : null;
}

export async function putCredential(db: D1Database, userId: string, sealed: Sealed, nowMs: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO th_credential (user_id, ciphertext, iv, key_version, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT(user_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, key_version = excluded.key_version, updated_at = excluded.updated_at`,
    )
    .bind(userId, sealed.ciphertext, sealed.iv, sealed.keyVersion, nowMs)
    .run();
}

/** Re-seal under a new key without changing updated_at (lazy key rotation must not drop cached sessions). */
export async function resealCredential(db: D1Database, userId: string, sealed: Sealed, expectUpdatedAt: number): Promise<void> {
  await db
    .prepare('UPDATE th_credential SET ciphertext = ?2, iv = ?3, key_version = ?4 WHERE user_id = ?1 AND updated_at = ?5')
    .bind(userId, sealed.ciphertext, sealed.iv, sealed.keyVersion, expectUpdatedAt)
    .run();
}

export async function deleteCredential(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM th_credential WHERE user_id = ?1').bind(userId).run();
}

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** "Delete my account": everything keyed to this user, in one batch (D1 batches run as a transaction). */
export async function deleteUserEverything(db: D1Database, user: { id: string; email: string }): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM th_credential WHERE user_id = ?1').bind(user.id),
    db.prepare('DELETE FROM ai_usage WHERE scope = ?1').bind(`user:${user.id}`),
    db.prepare("DELETE FROM app_rate_limit WHERE key LIKE ?1 ESCAPE '\\'").bind(`%:${likeEscape(user.id)}`),
    db.prepare("DELETE FROM app_rate_limit WHERE key LIKE ?1 ESCAPE '\\'").bind(`%:${likeEscape(user.email.toLowerCase())}`),
    // Pending magic links for this address (value is JSON containing the email).
    db.prepare(`DELETE FROM "verification" WHERE "value" LIKE ?1 ESCAPE '\\'`).bind(`%${likeEscape(JSON.stringify(user.email))}%`),
    db.prepare('DELETE FROM "session" WHERE "userId" = ?1').bind(user.id),
    db.prepare('DELETE FROM "account" WHERE "userId" = ?1').bind(user.id),
    db.prepare('DELETE FROM "user" WHERE "id" = ?1').bind(user.id),
  ]);
}

// ───────────── AI quota ─────────────

export interface QuotaLimits {
  perUser: number;
  global: number;
}

export type QuotaResult = { ok: true; userUsed: number } | { ok: false; scope: 'user' | 'global'; limit: number };

const utcDay = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);

/** Atomically count one unit against `scope` for today if it is under `limit`. Returns the new count or null. */
async function bump(db: D1Database, scope: string, day: string, limit: number): Promise<number | null> {
  if (limit <= 0) return null;
  const r = await db
    .prepare(
      `INSERT INTO ai_usage (scope, day, count) VALUES (?1, ?2, 1)
       ON CONFLICT(scope, day) DO UPDATE SET count = count + 1 WHERE count < ?3
       RETURNING count`,
    )
    .bind(scope, day, limit)
    .first<{ count: number }>();
  return r ? Number(r.count) : null;
}

async function unbump(db: D1Database, scope: string, day: string): Promise<void> {
  await db.prepare('UPDATE ai_usage SET count = count - 1 WHERE scope = ?1 AND day = ?2 AND count > 0').bind(scope, day).run();
}

/** One AI call: user quota first, then the global kill switch (refunding the user unit if the global cap is hit). */
export async function consumeAiQuota(db: D1Database, userId: string, limits: QuotaLimits, nowMs: number): Promise<QuotaResult> {
  const day = utcDay(nowMs);
  const used = await bump(db, `user:${userId}`, day, limits.perUser);
  if (used === null) return { ok: false, scope: 'user', limit: limits.perUser };
  const g = await bump(db, 'global', day, limits.global);
  if (g === null) {
    await unbump(db, `user:${userId}`, day);
    return { ok: false, scope: 'global', limit: limits.global };
  }
  return { ok: true, userUsed: used };
}

export async function aiUsageToday(db: D1Database, userId: string, nowMs: number): Promise<number> {
  const r = await db
    .prepare('SELECT count FROM ai_usage WHERE scope = ?1 AND day = ?2')
    .bind(`user:${userId}`, utcDay(nowMs))
    .first<{ count: number }>();
  return r ? Number(r.count) : 0;
}

// ───────────── rate limits ─────────────

export interface RateRule {
  /** seconds */
  window: number;
  max: number;
}

/**
 * Fixed-window counter, one atomic UPSERT. `cost` counts that many units at once (e.g. a batch of marks); a
 * request that would cross `max` is refused, and its units still count (the window is spent either way).
 */
export async function rateLimit(
  db: D1Database,
  key: string,
  rule: RateRule,
  nowMs: number,
  cost = 1,
): Promise<{ allowed: boolean; retryAfter: number }> {
  if (!Number.isInteger(cost) || cost < 1) throw new RangeError(`bad rate limit cost ${cost}`);
  const now = Math.floor(nowMs / 1000);
  const r = await db
    .prepare(
      `INSERT INTO app_rate_limit (key, window_start, count) VALUES (?1, ?2, ?4)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN window_start <= ?2 - ?3 THEN ?4 ELSE count + ?4 END,
         window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END
       RETURNING count, window_start`,
    )
    .bind(key, now, rule.window, cost)
    .first<{ count: number; window_start: number }>();
  const count = Number(r?.count ?? cost);
  const start = Number(r?.window_start ?? now);
  return { allowed: count <= rule.max, retryAfter: Math.max(1, start + rule.window - now) };
}

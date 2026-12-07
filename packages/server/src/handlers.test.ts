import { describe, expect, test } from 'vitest';
import { FakeD1, MIGRATIONS_DIR } from '@th/testing/d1';
import { ConfigError, cookieDomainFor, trustedOriginsFor } from './auth.js';
import { enforceRate } from './handlers.js';
import { HttpError } from './http.js';
import { rateLimit } from './store.js';

describe('rateLimit cost', () => {
  test('counts n units in one UPSERT and resets with the window', async () => {
    const db = new FakeD1().applyMigrations(MIGRATIONS_DIR) as unknown as D1Database;
    const rule = { window: 60, max: 10 };
    const t0 = 1_000_000_000;
    expect(await rateLimit(db, 'k:u', rule, t0, 4)).toMatchObject({ allowed: true });
    expect(await rateLimit(db, 'k:u', rule, t0, 6)).toMatchObject({ allowed: true });
    expect(await rateLimit(db, 'k:u', rule, t0)).toMatchObject({ allowed: false, retryAfter: 60 });
    expect(await rateLimit(db, 'k:u', rule, t0 + 61_000, 10)).toMatchObject({ allowed: true });
    await expect(rateLimit(db, 'k:u', rule, t0, 0)).rejects.toThrow(RangeError);
  });

  test('enforceRate throws a coded 429 with Retry-After', async () => {
    const db = new FakeD1().applyMigrations(MIGRATIONS_DIR) as unknown as D1Database;
    await enforceRate(db, 'b', 'u', { window: 3600, max: 2 }, 0, 'things', 2);
    const e = await enforceRate(db, 'b', 'u', { window: 3600, max: 2 }, 0, 'things').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HttpError);
    if (!(e instanceof HttpError)) return;
    expect(e.status).toBe(429);
    expect(e.extra).toEqual({ code: 'rate_limited', retryAfter: 3600 });
    expect(e.headers).toEqual({ 'Retry-After': '3600' });
  });
});

describe('cookie domain and trusted origins', () => {
  const kids = 'https://kids.example.org';
  test('unset → host-only', () => {
    expect(cookieDomainFor({ DB: null as unknown as D1Database }, kids)).toBeNull();
    expect(cookieDomainFor({ DB: null as unknown as D1Database, COOKIE_DOMAIN: ' ' }, 'http://localhost:8789')).toBeNull();
  });
  test('the app host must be the domain or under it; public suffixes refused', () => {
    const env = (d: string) => ({ DB: null as unknown as D1Database, COOKIE_DOMAIN: d });
    expect(cookieDomainFor(env('example.org'), kids)).toBe('example.org');
    expect(cookieDomainFor(env('.Example.org'), kids)).toBe('example.org');
    expect(cookieDomainFor(env('example.org'), 'https://example.org')).toBe('example.org');
    expect(() => cookieDomainFor(env('ample.org'), kids)).toThrow(ConfigError);
    expect(() => cookieDomainFor(env('other.org'), kids)).toThrow(ConfigError);
    expect(() => cookieDomainFor(env('workers.dev'), 'https://kids.me.workers.dev')).toThrow(ConfigError);
    expect(cookieDomainFor(env('me.workers.dev'), 'https://kids.me.workers.dev')).toBe('me.workers.dev');
    expect(() => cookieDomainFor(env('localhost'), 'http://localhost:8789')).toThrow(ConfigError);
  });
  test('trusted origins: base URL plus https (or localhost) origins', () => {
    const env = (t: string) => ({ DB: null as unknown as D1Database, TRUSTED_ORIGINS: t });
    expect(trustedOriginsFor(env(''), kids)).toEqual([kids]);
    expect(trustedOriginsFor(env(' https://sheets.example.org/ , http://localhost:8787'), kids)).toEqual([kids, 'https://sheets.example.org', 'http://localhost:8787']);
    expect(() => trustedOriginsFor(env('http://sheets.example.org'), kids)).toThrow(ConfigError);
    expect(() => trustedOriginsFor(env('https://sheets.example.org/path'), kids)).toThrow(ConfigError);
    expect(() => trustedOriginsFor(env('nonsense'), kids)).toThrow(ConfigError);
  });
});

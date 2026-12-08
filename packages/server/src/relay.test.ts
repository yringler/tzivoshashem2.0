import { describe, expect, test } from 'vitest';
import { AuthError, RelayError, SiteBlockedError } from '@th/core/client';
import { ConfigError } from './auth.js';
import { relayFromEnv, type SharedEnv } from './env.js';
import { accessErrorLog, baseErrorResponse, HttpError, siteError } from './http.js';
import { isRejection } from './site.js';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
const env = (over: Partial<SharedEnv>): SharedEnv => ({ ...over }) as SharedEnv;

describe('relayFromEnv', () => {
  test('direct unless both TH_RELAY_URL and TH_RELAY_KEY are non-empty', () => {
    expect(relayFromEnv(env({}))).toBeUndefined();
    expect(relayFromEnv(env({ TH_RELAY_URL: 'https://r.example.com' }))).toBeUndefined();
    expect(relayFromEnv(env({ TH_RELAY_KEY: KEY }))).toBeUndefined();
    expect(relayFromEnv(env({ TH_RELAY_URL: ' ', TH_RELAY_KEY: KEY }))).toBeUndefined();
  });

  test('normalizes the URL (trailing slash)', () => {
    expect(relayFromEnv(env({ TH_RELAY_URL: 'https://r.example.com/', TH_RELAY_KEY: KEY }))).toEqual({ url: 'https://r.example.com', key: KEY });
  });

  test.each(['http://r.example.com', 'https://r.example.com/x', 'https://r.example.com/?a=1', 'r.example.com'])('bad URL %j → ConfigError', (url) => {
    expect(() => relayFromEnv(env({ TH_RELAY_URL: url, TH_RELAY_KEY: KEY }))).toThrow(ConfigError);
  });

  test('bad key → ConfigError that does not echo the key', () => {
    for (const key of ['not base64!!', btoa('short')]) {
      const err = (() => {
        try {
          relayFromEnv(env({ TH_RELAY_URL: 'https://r.example.com', TH_RELAY_KEY: key }));
        } catch (e) {
          return e;
        }
        return null;
      })();
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).not.toContain(key);
    }
  });
});

describe('isRejection', () => {
  test('only a genuine 2xx site answer is a rejection', () => {
    expect(isRejection(new AuthError('Login failed (HTTP 200)'))).toBe(true);
    expect(isRejection(new AuthError('Login failed (HTTP 403)'))).toBe(false);
    expect(isRejection(new SiteBlockedError(403, 'challenge', 'abc'))).toBe(false);
    for (const code of ['unauthorized', 'stale', 'bad_response', 'http_200', 'upstream_timeout']) {
      expect(isRejection(new RelayError(code, 200))).toBe(false);
    }
  });
});

describe('siteError', () => {
  const asHttp = (e: unknown): HttpError => {
    const out = siteError(e);
    expect(out).toBeInstanceOf(HttpError);
    return out as HttpError;
  };

  test('blocked → 502 site_unreachable with the Cloudflare wording, status and ray', () => {
    const he = asHttp(new SiteBlockedError(403, 'challenge', '8f1e-IAD'));
    expect(he.status).toBe(502);
    expect(he.extra).toEqual({ code: 'site_unreachable' });
    expect(he.message).toMatch(/^tzivoshashem\.com's Cloudflare protection blocked the request \(HTTP 403, cf-mitigated: challenge, ray 8f1e-IAD\)/);
  });

  test.each(['unauthorized', 'stale', 'replay', 'bad_response', 'not_found', 'too_large', 'misconfigured'])('relay %s → 503 server not fully configured', (code) => {
    const he = asHttp(new RelayError(code, 401));
    expect(he.status).toBe(503);
    expect(he.message).toBe('The server is not fully configured. Please tell the app owner.');
    expect(he.extra).toEqual({ code: 'server_misconfigured' });
  });

  test('relay upstream failures → 502 "through the relay"; relay down → 502 "the connection relay"', () => {
    expect(asHttp(new RelayError('upstream_timeout', 504)).message).toMatch(/^Could not reach tzivoshashem\.com through the relay \(upstream_timeout\)/);
    expect(asHttp(new RelayError('upstream_unreachable', 502)).status).toBe(502);
    const busy = asHttp(new RelayError('busy', 503));
    expect(busy.status).toBe(502);
    expect(busy.message).toMatch(/^Could not reach tzivoshashem\.com through the relay \(busy\)/);
    expect(isRejection(new RelayError('busy', 503))).toBe(false);
    const down = asHttp(new RelayError('unreachable'));
    expect(down.message).toMatch(/^Could not reach the connection relay \(unreachable\)/);
    expect(down.extra).toEqual({ code: 'site_unreachable' });
  });

  test('a generic AuthError keeps the old "Could not reach" text', () => {
    expect(asHttp(new AuthError('Login failed (HTTP 500)')).message).toMatch(/^Could not reach tzivoshashem\.com \(Login failed \(HTTP 500\)\)/);
  });

  test('accessErrorLog shows status, cf-mitigated, cf-ray, relay code', () => {
    expect(accessErrorLog(new SiteBlockedError(403, 'challenge', 'r1'))).toBe('site blocked: HTTP 403 cf-mitigated=challenge cf-ray=r1');
    expect(accessErrorLog(new RelayError('unauthorized', 401))).toBe('relay error: unauthorized HTTP 401');
    expect(accessErrorLog(new AuthError('x'))).toBeNull();
  });

  test('baseErrorResponse maps a raw relay config error to 503 and logs it', async () => {
    const logs: string[] = [];
    const res = baseErrorResponse(new RelayError('unauthorized', 401), (m) => logs.push(m));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'The server is not fully configured. Please tell the app owner.' });
    expect(logs).toEqual(['relay error: unauthorized HTTP 401']);
  });
});

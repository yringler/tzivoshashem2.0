import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import {
  importRelayKey,
  openResponse,
  RELAY_MAX_SKEW_MS,
  RELAY_PATH,
  sealRequest,
  type RelayRequest,
  type RelayResponse,
} from '@th/core/relayEnvelope';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRelayHandler, ReplayCache } from './relay.js';
import { createRelayServer, loadConfig } from './server.js';

const KEY_B64 = randomBytes(32).toString('base64');
const OTHER_KEY_B64 = randomBytes(32).toString('base64');
let key: CryptoKey;
let otherKey: CryptoKey;

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

type UpstreamBehavior = (seen: Seen, res: ServerResponse) => void;

let upstream: Server;
let upstreamUrl: string;
let seen: Seen[] = [];
let behavior: UpstreamBehavior = (_s, res) => res.end('upstream-ok');

let relay: Server;
let relayUrl: string;
let logs: string[] = [];

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

async function startRelay(
  opts: { upstream?: string; timeoutMs?: number; replayCacheSize?: number } = {},
): Promise<{ server: Server; url: string }> {
  const server = createRelayServer({
    key,
    upstream: opts.upstream ?? `${upstreamUrl}/`, // trailing slash tolerated
    timeoutMs: opts.timeoutMs ?? 2_000,
    replayCacheSize: opts.replayCacheSize,
    log: (line) => logs.push(line),
  });
  return { server, url: await listen(server) };
}

interface RawReply {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** Raw node:http client. */
function send(
  method: string,
  path: string,
  headers: Record<string, string | number> = {},
  body?: Uint8Array | string,
  base = relayUrl,
): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}${path}`, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function sendWire(wire: Uint8Array, base = relayUrl): Promise<RawReply> {
  return send('POST', RELAY_PATH, { 'content-type': 'application/octet-stream' }, wire, base);
}

/** Seals `inner`, posts it, and opens the sealed reply. */
async function relayCall(
  inner: RelayRequest,
  base = relayUrl,
): Promise<{ raw: RawReply; reply: RelayResponse }> {
  const { wire, requestId } = await sealRequest(key, inner);
  const raw = await sendWire(wire, base);
  expect(raw.status).toBe(200);
  expect(raw.headers['content-type']).toBe('application/octet-stream');
  expect(raw.headers['x-relay-error']).toBeUndefined();
  return { raw, reply: await openResponse(key, requestId, raw.body) };
}

function expectRelayError(r: RawReply, status: number, code: string): void {
  expect(r.status).toBe(status);
  expect(r.headers['x-relay-error']).toBe(code);
  expect(JSON.parse(r.body.toString('utf8'))).toEqual({ error: code });
}

const text = (b: Uint8Array) => Buffer.from(b).toString('utf8');

const GET_MISSIONS: RelayRequest = { method: 'GET', path: '/mobile/getMissionPage.php?childId=5', headers: {}, body: null };

beforeAll(async () => {
  key = await importRelayKey(KEY_B64);
  otherKey = await importRelayKey(OTHER_KEY_B64);
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const s = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks) };
      seen.push(s);
      behavior(s, res);
    });
  });
  upstreamUrl = await listen(upstream);
  ({ server: relay, url: relayUrl } = await startRelay());
});

afterAll(async () => {
  await close(relay);
  await close(upstream);
});

afterEach(() => {
  seen = [];
  logs = [];
  behavior = (_s, res) => res.end('upstream-ok');
});

describe('envelope auth', () => {
  it('401 unauthorized for an envelope sealed with the wrong key', async () => {
    const { wire } = await sealRequest(otherKey, GET_MISSIONS);
    expectRelayError(await sendWire(wire), 401, 'unauthorized');
    expect(seen).toHaveLength(0);
  });

  it('401 unauthorized for an empty or garbage body', async () => {
    expectRelayError(await sendWire(new Uint8Array(0)), 401, 'unauthorized');
    expectRelayError(await sendWire(randomBytes(200)), 401, 'unauthorized');
    expect(seen).toHaveLength(0);
  });

  it('401 unauthorized for a tampered envelope', async () => {
    const { wire } = await sealRequest(key, GET_MISSIONS);
    const tampered = new Uint8Array(wire);
    tampered[tampered.length - 20]! ^= 0x01;
    expectRelayError(await sendWire(tampered), 401, 'unauthorized');
    expect(seen).toHaveLength(0);
  });

  it('401 stale for an envelope outside the time window (past and future)', async () => {
    for (const skew of [-(RELAY_MAX_SKEW_MS + 5_000), RELAY_MAX_SKEW_MS + 5_000]) {
      const { wire } = await sealRequest(key, GET_MISSIONS, Date.now() + skew);
      expectRelayError(await sendWire(wire), 401, 'stale');
    }
    expect(seen).toHaveLength(0);
  });

  it('401 replay for the same wire bytes sent twice', async () => {
    const { wire, requestId } = await sealRequest(key, GET_MISSIONS);
    const first = await sendWire(wire);
    expect(first.status).toBe(200);
    expect(text((await openResponse(key, requestId, first.body)).body)).toBe('upstream-ok');
    expectRelayError(await sendWire(wire), 401, 'replay');
    expect(seen).toHaveLength(1);
  });

  it('no key header exists: X-Relay-Key is ignored and not forwarded', async () => {
    const { wire, requestId } = await sealRequest(key, GET_MISSIONS);
    const r = await send('POST', RELAY_PATH, { 'x-relay-key': 'whatever' }, wire);
    expect(r.status).toBe(200);
    await openResponse(key, requestId, r.body);
    expect(seen[0]!.headers['x-relay-key']).toBeUndefined();
  });
});

describe('outer routing', () => {
  it('404 for any outer path or method other than POST /v1/relay', async () => {
    const { wire } = await sealRequest(key, GET_MISSIONS);
    expectRelayError(await send('POST', '/mobile/getMissionPage.php', {}, wire), 404, 'not_found');
    expectRelayError(await send('GET', RELAY_PATH), 404, 'not_found');
    expectRelayError(await send('PUT', RELAY_PATH, {}, wire), 404, 'not_found');
    expect(seen).toHaveLength(0);
  });

  it('/healthz answers ok without a key or upstream call', async () => {
    const r = await send('GET', '/healthz');
    expect(r.status).toBe(200);
    expect(r.body.toString()).toBe('ok');
    expect(seen).toHaveLength(0);
  });
});

describe('decrypted allow-list', () => {
  it('404 for a disallowed decrypted path', async () => {
    const { wire } = await sealRequest(key, { method: 'GET', path: '/wp-admin/?x=1', headers: {}, body: null });
    expectRelayError(await sendWire(wire), 404, 'not_found');
    expect(seen).toHaveLength(0);
  });

  it('404 for a disallowed decrypted method on an allowed path', async () => {
    const cases: RelayRequest[] = [
      { method: 'GET', path: '/mobile/reg/ajax/auth.php', headers: {}, body: null },
      { method: 'POST', path: '/mobile/getMissionPage.php', headers: {}, body: 'x=1' },
    ];
    for (const c of cases) {
      const { wire } = await sealRequest(key, c);
      expectRelayError(await sendWire(wire), 404, 'not_found');
    }
    expect(seen).toHaveLength(0);
  });
});

describe('forwarding', () => {
  it('forwards method, path, query, allow-listed headers and the exact decrypted body', async () => {
    const body = 'u=%D7%A9&p=a%26b%3D&name=שלום';
    const { reply } = await relayCall({
      method: 'POST',
      path: '/mobile/reg/ajax/auth.php?a=1&b=%20x&c',
      headers: {
        cookie: 'PHPSESSID=abc; other=1',
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'user-agent': 'th-test',
        accept: 'application/json',
        'accept-language': 'he',
        'cache-control': 'no-cache',
        origin: 'https://tzivoshashem.com',
        Referer: 'https://tzivoshashem.com/mobile/',
        'x-requested-with': 'XMLHttpRequest',
        'x-forwarded-for': '1.2.3.4',
        forwarded: 'for=1.2.3.4',
        'cf-connecting-ip': '1.2.3.4',
        host: 'evil.example',
        'x-custom': 'nope',
        authorization: 'Bearer nope',
      },
      body,
    });
    expect(reply.status).toBe(200);
    expect(text(reply.body)).toBe('upstream-ok');
    expect(seen).toHaveLength(1);
    const s = seen[0]!;
    expect(s.method).toBe('POST');
    expect(s.url).toBe('/mobile/reg/ajax/auth.php?a=1&b=%20x&c');
    expect(s.body.equals(Buffer.from(body, 'utf8'))).toBe(true);
    expect(s.headers.cookie).toBe('PHPSESSID=abc; other=1');
    expect(s.headers['content-type']).toBe('application/x-www-form-urlencoded; charset=UTF-8');
    expect(s.headers['user-agent']).toBe('th-test');
    expect(s.headers.accept).toBe('application/json');
    expect(s.headers['accept-language']).toBe('he');
    expect(s.headers['cache-control']).toBe('no-cache');
    expect(s.headers.origin).toBe('https://tzivoshashem.com');
    expect(s.headers.referer).toBe('https://tzivoshashem.com/mobile/');
    expect(s.headers['x-requested-with']).toBe('XMLHttpRequest');
    expect(s.headers.host).not.toBe('evil.example');
    for (const dropped of ['x-relay-key', 'x-forwarded-for', 'forwarded', 'cf-connecting-ip', 'x-custom', 'authorization']) {
      expect(s.headers[dropped]).toBeUndefined();
    }
    const clientAdded = new Set(['host', 'connection', 'content-length', 'accept-encoding', 'sec-fetch-mode', 'transfer-encoding']);
    const allowed = new Set(['cookie', 'content-type', 'user-agent', 'accept', 'accept-language', 'cache-control', 'origin', 'referer', 'x-requested-with']);
    for (const name of Object.keys(s.headers)) {
      expect(allowed.has(name) || clientAdded.has(name), name).toBe(true);
    }
  });

  it('forwards GET with its query string and no body', async () => {
    await relayCall({ method: 'GET', path: '/mobile/getMissionPage.php?childId=5&week=2026-12-06', headers: {}, body: null });
    expect(seen[0]!.method).toBe('GET');
    expect(seen[0]!.url).toBe('/mobile/getMissionPage.php?childId=5&week=2026-12-06');
    expect(seen[0]!.body.length).toBe(0);
  });

  it('seals selected upstream headers and every Set-Cookie, in order', async () => {
    behavior = (_s, res) => {
      res.setHeader('content-type', 'application/json');
      res.setHeader('set-cookie', [
        'a=1; Path=/; Domain=tzivoshashem.com; HttpOnly',
        'b=2; Path=/',
        'c=3; Expires=Wed, 09 Jun 2027 10:18:14 GMT',
      ]);
      res.setHeader('cf-ray', 'abc-IAD');
      res.setHeader('x-powered-by', 'PHP');
      res.end('{"ok":true}');
    };
    const { raw, reply } = await relayCall({ method: 'POST', path: '/mobile/reg/ajax/getChildren.php', headers: {}, body: 'x=1' });
    expect(reply.status).toBe(200);
    expect(text(reply.body)).toBe('{"ok":true}');
    expect(reply.headers).toEqual({ 'content-type': 'application/json', 'cf-ray': 'abc-IAD' });
    expect(reply.setCookies).toEqual([
      'a=1; Path=/; Domain=tzivoshashem.com; HttpOnly',
      'b=2; Path=/',
      'c=3; Expires=Wed, 09 Jun 2027 10:18:14 GMT',
    ]);
    // Nothing from upstream leaks onto the outer (plaintext) response.
    expect(raw.headers['set-cookie']).toBeUndefined();
    expect(raw.headers['cf-ray']).toBeUndefined();
    expect(raw.body.includes(Buffer.from('{"ok":true}'))).toBe(false);
  });

  it('seals a 302 with Location and does not follow it', async () => {
    behavior = (s, res) => {
      if (s.url.startsWith('/elsewhere')) return res.end('followed');
      res.writeHead(302, { location: '/elsewhere', 'set-cookie': 'sess=1' });
      res.end();
    };
    const { reply } = await relayCall({ method: 'GET', path: '/add_functions.php?x=1', headers: {}, body: null });
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe('/elsewhere');
    expect(reply.setCookies).toEqual(['sess=1']);
    expect(seen).toHaveLength(1);
  });

  it('seals an upstream 403 challenge inside an outer 200 with no X-Relay-Error', async () => {
    behavior = (_s, res) => {
      res.writeHead(403, { 'cf-mitigated': 'challenge', 'content-type': 'text/html' });
      res.end('<html>Just a moment...</html>');
    };
    const { reply } = await relayCall({ method: 'GET', path: '/delete_functions.php?x=1', headers: {}, body: null });
    expect(reply.status).toBe(403);
    expect(reply.headers['cf-mitigated']).toBe('challenge');
    expect(text(reply.body)).toBe('<html>Just a moment...</html>');
  });

  it('carries binary upstream bodies intact', async () => {
    const bin = randomBytes(5000);
    behavior = (_s, res) => res.end(bin);
    const { reply } = await relayCall(GET_MISSIONS);
    expect(Buffer.from(reply.body).equals(bin)).toBe(true);
  });
});

describe('failures', () => {
  it('504 upstream_timeout when upstream is too slow', async () => {
    const pending: ServerResponse[] = [];
    behavior = (_s, res) => void pending.push(res);
    const slow = await startRelay({ timeoutMs: 150 });
    try {
      const { wire } = await sealRequest(key, { method: 'POST', path: '/ajax/updateMedalsRanks.php', headers: {}, body: 'x=1' });
      expectRelayError(await sendWire(wire, slow.url), 504, 'upstream_timeout');
    } finally {
      for (const p of pending) p.end();
      await close(slow.server);
    }
  });

  it('502 upstream_unreachable when upstream is down, with no details', async () => {
    const dead = createServer();
    const deadUrl = await listen(dead);
    await close(dead);
    const r2 = await startRelay({ upstream: deadUrl });
    try {
      const { wire } = await sealRequest(key, GET_MISSIONS);
      const r = await sendWire(wire, r2.url);
      expectRelayError(r, 502, 'upstream_unreachable');
      expect(r.body.toString()).not.toMatch(/ECONNREFUSED|at /);
    } finally {
      await close(r2.server);
    }
  });

  it('413 too_large for an encrypted body over 256 KiB (declared length)', async () => {
    expectRelayError(await sendWire(Buffer.alloc(256 * 1024 + 1, 0x61)), 413, 'too_large');
    expect(seen).toHaveLength(0);
  });

  it('413 too_large for a chunked body that grows past 256 KiB while streaming', async () => {
    const r = await new Promise<{ status: number; error?: string }>((resolve, reject) => {
      const req = httpRequest(
        `${relayUrl}${RELAY_PATH}`,
        { method: 'POST', headers: { 'transfer-encoding': 'chunked' } },
        (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode ?? 0, error: res.headers['x-relay-error'] as string }));
        },
      );
      req.on('error', reject);
      for (let i = 0; i < 40; i++) req.write(Buffer.alloc(8 * 1024, 0x62));
      req.end();
    });
    expect(r.status).toBe(413);
    expect(r.error).toBe('too_large');
    expect(seen).toHaveLength(0);
  });

  it('accepts a large envelope under the limit', async () => {
    const body = 'x='.concat('a'.repeat(150 * 1024));
    const { reply } = await relayCall({ method: 'POST', path: '/mobile/reg/ajax/auth.php', headers: {}, body });
    expect(reply.status).toBe(200);
    expect(seen[0]!.body.length).toBe(body.length);
  });

  it('503 busy when the replay cache is full of live entries', async () => {
    const tiny = await startRelay({ replayCacheSize: 2 });
    try {
      await relayCall(GET_MISSIONS, tiny.url);
      await relayCall(GET_MISSIONS, tiny.url);
      const { wire } = await sealRequest(key, GET_MISSIONS);
      expectRelayError(await sendWire(wire, tiny.url), 503, 'busy');
      expect(seen).toHaveLength(2);
    } finally {
      await close(tiny.server);
    }
  });
});

describe('ReplayCache', () => {
  it('expires entries after the window and frees space instead of evicting live ones', () => {
    const c = new ReplayCache(2, 1_000);
    expect(c.add('a', 0, 0)).toBe(true);
    expect(c.add('b', 500, 500)).toBe(true);
    expect(c.has('a', 900)).toBe(true);
    expect(c.add('c', 900, 900)).toBe(false); // full, all live
    expect(c.has('a', 1_001)).toBe(false);
    expect(c.add('c', 1_001, 1_001)).toBe(true); // 'a' expired and was pruned
    expect(c.has('b', 1_001)).toBe(true);
    expect(c.size).toBe(2);
  });
});

describe('logging', () => {
  it('logs only the outer path, route name, status and code: no decrypted path, query, cookies, body or key', async () => {
    behavior = (_s, res) => {
      res.setHeader('set-cookie', 'SESSIONSECRET=resp-cookie-value');
      res.end('BODYSECRET-RESP');
    };
    await relayCall({
      method: 'POST',
      path: '/mobile/reg/ajax/auth.php?password=QUERYSECRET',
      headers: { cookie: 'PHPSESSID=COOKIESECRET' },
      body: 'password=BODYSECRET',
    });
    const { wire } = await sealRequest(key, { method: 'GET', path: '/secret-admin-path?token=QUERYSECRET2', headers: {}, body: null });
    await sendWire(wire);
    const { wire: bad } = await sealRequest(otherKey, GET_MISSIONS);
    await sendWire(bad);
    await send('GET', '/healthz?probe=QUERYSECRET3');

    expect(logs).toHaveLength(4);
    expect(logs[0]).toMatch(/^POST \/v1\/relay 200 \d+ms auth$/);
    expect(logs[1]).toMatch(/^POST \/v1\/relay 404 \d+ms not_found$/);
    expect(logs[2]).toMatch(/^POST \/v1\/relay 401 \d+ms unauthorized$/);
    expect(logs[3]).toMatch(/^GET \/healthz 200 \d+ms$/);
    const all = logs.join('\n');
    for (const secret of [
      'QUERYSECRET',
      'COOKIESECRET',
      'BODYSECRET',
      'resp-cookie-value',
      'PHPSESSID',
      KEY_B64,
      '/mobile',
      'secret-admin-path',
      '?',
    ]) {
      expect(all).not.toContain(secret);
    }
  });
});

describe('startup', () => {
  it('loadConfig refuses a missing or invalid RELAY_KEY without echoing it', async () => {
    await expect(loadConfig({})).rejects.toThrow(/RELAY_KEY is missing/);
    await expect(loadConfig({ RELAY_SECRET: KEY_B64 })).rejects.toThrow(/RELAY_KEY/);
    const short = randomBytes(16).toString('base64');
    await expect(loadConfig({ RELAY_KEY: short })).rejects.toThrow(/RELAY_KEY is invalid/);
    await expect(loadConfig({ RELAY_KEY: '!!!not base64!!!' })).rejects.toThrow(/RELAY_KEY is invalid/);
    await loadConfig({ RELAY_KEY: short }).catch((e: Error) => expect(e.message).not.toContain(short));
  });

  it('loadConfig accepts a valid key and PORT', async () => {
    const c = await loadConfig({ RELAY_KEY: KEY_B64 });
    expect(c.port).toBe(8080);
    expect(c.key.algorithm.name).toBe('AES-GCM');
    expect((await loadConfig({ RELAY_KEY: KEY_B64, PORT: '9000' })).port).toBe(9000);
  });

  it('createRelayHandler requires a key', () => {
    expect(() => createRelayHandler({} as never)).toThrow();
  });

  it('the entry point exits non-zero with an invalid key', () => {
    const main = fileURLToPath(new URL('./main.ts', import.meta.url));
    const bad = randomBytes(16).toString('base64');
    const r = spawnSync(process.execPath, ['--import', 'tsx', main], {
      env: { ...process.env, RELAY_KEY: bad, PORT: '0' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('refusing to start');
    expect(r.stderr).not.toContain(bad);
  });
});

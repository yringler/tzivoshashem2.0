/**
 * End to end: the real TzivosHashemClient (relay mode) → the real relay handler (node:http) → a fake
 * tzivoshashem.com. Both halves are otherwise only tested against fakes of each other.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RelayError, SiteBlockedError, TzivosHashemClient } from '@th/core/client';
import { bytesToBase64, importRelayKey } from '@th/core/relayEnvelope';
import { createFakeSite } from '@th/testing/fakeSite';
import { createRelayHandler } from './relay.js';

const SAMPLES = new URL('../../../reference/samples/', import.meta.url);
const missionHtml = readFileSync(new URL('getMissionPage.response.html', SAMPLES), 'utf8');
const children = JSON.parse(readFileSync(new URL('getChildren.response.json', SAMPLES), 'utf8'));
const RELAY_ORIGIN = 'https://relay.e2e.test';

let server: Server;
let port = 0;
let blocked = false;
const site = createFakeSite({ missionHtml, accounts: {}, anyUsername: { password: 'right', familyId: 100001, children } });
const keyB64 = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
const realFetch = globalThis.fetch;

beforeAll(async () => {
  const handler = createRelayHandler({
    key: await importRelayKey(keyB64),
    log: () => undefined,
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) =>
      blocked
        ? new Response('<html><title>Just a moment...</title></html>', { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge', 'cf-ray': 'abc123-IAD' } })
        : site.fetch(input, init)) as typeof fetch,
  });
  server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  // The client only accepts https relay URLs: route that origin to the local plain-http relay.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (u.startsWith(RELAY_ORIGIN)) return realFetch(`http://127.0.0.1:${port}${u.slice(RELAY_ORIGIN.length)}`, init);
    if (u.startsWith('https://tzivoshashem.com')) throw new Error('direct site call in relay mode');
    return realFetch(input, init);
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((r) => server.close(() => r()));
});

const client = (key = keyB64): TzivosHashemClient => new TzivosHashemClient({ relay: { url: RELAY_ORIGIN, key }, writeDelayMs: 0 });

describe('client → relay → site', () => {
  it('logs in, reads children and the mission page, and writes', async () => {
    blocked = false;
    const c = client();
    await c.login('parent@example.com', 'right');
    expect(c.familyId).toBe(100001);
    const kids = await c.getChildren();
    expect(Object.keys(kids.children).length).toBeGreaterThan(0);
    const childId = Number(Object.keys(kids.children)[0]);
    expect(await c.getMissionPageHtml(childId)).toContain('panel-heading');
    await c.setNumber(childId, 1, 2460000, 3);
    expect(site.calls.some((x) => x.path.startsWith('/add_functions.php') && x.account === 'parent@example.com')).toBe(true);
  });

  it('reports a wrong password as a site rejection, not a relay error', async () => {
    blocked = false;
    await expect(client().login('parent@example.com', 'wrong')).rejects.toThrow(/Login failed \(HTTP 200\)/);
  });

  it('surfaces a Cloudflare block behind the relay as SiteBlockedError', async () => {
    blocked = true;
    const err = await client().login('parent@example.com', 'right').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteBlockedError);
    expect(String((err as Error).message)).toContain('abc123-IAD');
  });

  it('a Worker with the wrong key is refused by the relay', async () => {
    blocked = false;
    const err = await client(bytesToBase64(new Uint8Array(32))).login('parent@example.com', 'right').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RelayError);
    expect((err as RelayError).code).toBe('unauthorized');
  });
});

/**
 * A fake connection relay (apps/relay) for tests: opens the sealed request with the shared key, forwards it to a
 * fake site as a plain request to https://tzivoshashem.com, and seals the site's reply. Relay-side failures answer
 * like the real relay: plain status + `X-Relay-Error: <code>` + `{"error":"<code>"}`. Tests only.
 */
import { importRelayKey, openRequest, RelayEnvelopeError, RELAY_CONTENT_TYPE, RELAY_PATH, sealResponse } from '@th/core/relayEnvelope';

export const FAKE_RELAY_URL = 'https://th-relay-test-uk.a.run.app';
/** A fixed test key (base64 of 32 bytes). */
export const FAKE_RELAY_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256)));

type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface FakeRelayOptions {
  /** The site the relay forwards to (called with https://tzivoshashem.com + path). */
  site: FetchFn;
  url?: string;
  /** The relay's key (base64). Default FAKE_RELAY_KEY. */
  key?: string;
  /** Requests to other hosts (default: throw). */
  fallback?: FetchFn;
}

export interface FakeRelay {
  fetch: FetchFn;
  /** Decrypted requests the relay forwarded (method, path, lower-case headers). */
  forwarded: { method: string; path: string; headers: Record<string, string> }[];
  /** Raw (outer) requests the relay received: URL + headers, as a real network observer would see them. */
  outer: { url: string; headers: Record<string, string> }[];
}

const relayError = (status: number, code: string): Response =>
  new Response(JSON.stringify({ error: code }), { status, headers: { 'Content-Type': 'application/json', 'X-Relay-Error': code } });

export function createFakeRelay(opts: FakeRelayOptions): FakeRelay {
  const base = opts.url ?? FAKE_RELAY_URL;
  const keyP = importRelayKey(opts.key ?? FAKE_RELAY_KEY);
  const forwarded: FakeRelay['forwarded'] = [];
  const outer: FakeRelay['outer'] = [];
  const fetchImpl: FetchFn = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(base)) {
      if (opts.fallback) return opts.fallback(input, init);
      throw new TypeError(`fake relay: unexpected fetch ${url}`);
    }
    outer.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    if (new URL(url).pathname !== RELAY_PATH || init?.method !== 'POST') return relayError(404, 'not_found');
    const key = await keyP;
    const wire = new Uint8Array(await new Response(init.body).arrayBuffer());
    let opened: Awaited<ReturnType<typeof openRequest>>;
    try {
      opened = await openRequest(key, wire);
    } catch (e) {
      if (e instanceof RelayEnvelopeError) return relayError(401, e.code === 'stale' ? 'stale' : 'unauthorized');
      throw e;
    }
    const { req, requestId } = opened;
    forwarded.push({ method: req.method, path: req.path, headers: req.headers });
    const up = await opts.site(`https://tzivoshashem.com${req.path}`, {
      method: req.method,
      headers: req.headers,
      body: req.body ?? undefined,
      redirect: 'manual',
    });
    const headers: Record<string, string> = {};
    for (const h of ['content-type', 'location', 'cf-mitigated', 'cf-ray']) {
      const v = up.headers.get(h);
      if (v !== null) headers[h] = v;
    }
    const sealed = await sealResponse(key, requestId, {
      status: up.status,
      headers,
      setCookies: up.headers.getSetCookie(),
      body: new Uint8Array(await up.arrayBuffer()),
    });
    return new Response(sealed, { status: 200, headers: { 'Content-Type': RELAY_CONTENT_TYPE } });
  };
  return { fetch: fetchImpl, forwarded, outer };
}

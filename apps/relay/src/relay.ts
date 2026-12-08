// Stateless relay: Worker -> relay (Cloud Run) -> tzivoshashem.com, over an AES-GCM envelope
// (@th/core/relayEnvelope). A successful decrypt is the authentication. This carries parents' passwords and
// session cookies: never log bodies, headers, the decrypted path or query strings.
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  openRequest,
  RELAY_CONTENT_TYPE,
  RELAY_MAX_SKEW_MS,
  RELAY_PATH,
  RelayEnvelopeError,
  bytesToBase64,
  sealResponse,
} from '@th/core/relayEnvelope';

export const DEFAULT_UPSTREAM = 'https://tzivoshashem.com';
export const DEFAULT_TIMEOUT_MS = 20_000;
/** Limit on the ENCRYPTED request body. */
export const MAX_BODY_BYTES = 256 * 1024;
export const DEFAULT_REPLAY_CACHE_SIZE = 50_000;

/** Allow-listed `METHOD path` (decrypted, no query) → short name used in logs. Anything else is a 404. */
export const ALLOWED_ROUTES: ReadonlyMap<string, string> = new Map([
  ['POST /mobile/reg/ajax/auth.php', 'auth'],
  ['POST /mobile/reg/ajax/getChildren.php', 'getChildren'],
  ['GET /mobile/getMissionPage.php', 'missionPage'],
  ['GET /add_functions.php', 'add'],
  ['GET /delete_functions.php', 'delete'],
  ['POST /ajax/updateMedalsRanks.php', 'medals'],
]);

/** Request headers forwarded upstream (lower case). Everything else is dropped. */
export const FORWARDED_REQUEST_HEADERS: readonly string[] = [
  'cookie',
  'content-type',
  'user-agent',
  'accept',
  'accept-language',
  'cache-control',
  'origin',
  'referer',
  'x-requested-with',
];

/** Single-valued upstream response headers sealed into the reply (Set-Cookie is carried separately). */
export const RETURNED_RESPONSE_HEADERS: readonly string[] = ['content-type', 'location', 'cf-mitigated', 'cf-ray'];

export type RelayErrorCode =
  | 'unauthorized'
  | 'stale'
  | 'replay'
  | 'not_found'
  | 'too_large'
  | 'busy'
  | 'upstream_timeout'
  | 'upstream_unreachable';

const ERROR_STATUS: Record<RelayErrorCode, number> = {
  unauthorized: 401,
  stale: 401,
  replay: 401,
  not_found: 404,
  too_large: 413,
  busy: 503,
  upstream_timeout: 504,
  upstream_unreachable: 502,
};

export interface RelayOptions {
  /** AES-GCM key from importRelayKey. */
  key: CryptoKey;
  /** Upstream origin, default https://tzivoshashem.com. Tests inject a local server. */
  upstream?: string;
  fetchImpl?: typeof fetch;
  /** Receives one line per request: method, outer path, status, ms, route name or error code. */
  log?: (line: string) => void;
  timeoutMs?: number;
  maxBodyBytes?: number;
  replayCacheSize?: number;
  /** Clock, injectable for tests. */
  now?: () => number;
}

export type RelayHandler = (req: IncomingMessage, res: ServerResponse) => void;

/**
 * Remembers request ids (the envelope IV) until their envelope would be stale anyway.
 * Cloud Run runs one instance, so this is complete. When full, refuses new ids instead of evicting live ones.
 */
export class ReplayCache {
  private readonly seen = new Map<string, number>();
  constructor(
    private readonly capacity: number,
    private readonly ttlMs: number = RELAY_MAX_SKEW_MS,
  ) {}

  get size(): number {
    return this.seen.size;
  }

  has(id: string, now: number): boolean {
    const expires = this.seen.get(id);
    return expires !== undefined && expires >= now;
  }

  /** Records `id` (valid until sentAt + ttl). Returns false if the cache is full of live entries. */
  add(id: string, sentAt: number, now: number): boolean {
    this.prune(now, this.seen.size >= this.capacity);
    if (this.seen.size >= this.capacity) return false;
    this.seen.set(id, sentAt + this.ttlMs);
    return true;
  }

  /** Drops expired entries: from the front only (cheap, roughly insertion-ordered), or a full sweep. */
  private prune(now: number, full: boolean): void {
    for (const [id, expires] of this.seen) {
      if (expires < now) this.seen.delete(id);
      else if (!full) break;
    }
  }
}

class BodyTooLargeError extends Error {}

/** Reads the body, rejecting as soon as it passes `limit` bytes (never buffers past the limit). */
function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (err: Error | null, body?: Buffer) => {
      if (done) return;
      done = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      if (err) reject(err);
      else resolve(body!);
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        // Keep draining (discarding) so the 413 can be delivered; nothing more is stored.
        req.resume();
        finish(new BodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => finish(null, Buffer.concat(chunks, size));
    const onError = (err: Error) => finish(err);
    const onAborted = () => finish(new Error('request aborted'));
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}

export function createRelayHandler(options: RelayOptions): RelayHandler {
  const { key } = options;
  if (!key || typeof key !== 'object') throw new Error('relay key is required');
  const upstream = (options.upstream ?? DEFAULT_UPSTREAM).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((line: string) => console.log(line));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const now = options.now ?? Date.now;
  const replay = new ReplayCache(options.replayCacheSize ?? DEFAULT_REPLAY_CACHE_SIZE);

  return (req, res) => {
    const started = Date.now();
    const method = (req.method ?? 'GET').toUpperCase();
    const rawUrl = req.url ?? '/';
    const q = rawUrl.indexOf('?');
    const outerPath = q === -1 ? rawUrl : rawUrl.slice(0, q);
    let route: string | undefined;

    const writeLog = (status: number, code?: string) => {
      // Outer path only (no query); the decrypted path is logged only as its allow-list name.
      const safePath = outerPath.startsWith('/') ? outerPath.slice(0, 100) : '-';
      const extra = [route, code].filter(Boolean).join(' ');
      log(`${method} ${safePath} ${status} ${Date.now() - started}ms${extra ? ` ${extra}` : ''}`);
    };

    const sendError = (code: RelayErrorCode, closeConnection = false) => {
      const status = ERROR_STATUS[code];
      if (!res.headersSent) {
        const body = JSON.stringify({ error: code });
        res.writeHead(status, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'x-relay-error': code,
          'cache-control': 'no-store',
          ...(closeConnection ? { connection: 'close' } : {}),
        });
        res.end(body);
      } else {
        res.destroy();
      }
      writeLog(status, code);
    };

    void (async () => {
      // Not /healthz: Cloud Run's front end reserves paths ending in "z" and answers them with its own 404.
      if (outerPath === '/health' && (method === 'GET' || method === 'HEAD')) {
        res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
        res.end(method === 'HEAD' ? undefined : 'ok');
        writeLog(200);
        return;
      }
      if (method !== 'POST' || outerPath !== RELAY_PATH) {
        req.resume();
        sendError('not_found');
        return;
      }

      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBodyBytes) {
        req.resume();
        sendError('too_large', true);
        return;
      }
      let wire: Buffer;
      try {
        wire = await readBody(req, maxBodyBytes);
      } catch (err) {
        if (err instanceof BodyTooLargeError) sendError('too_large', true);
        else {
          res.destroy();
          writeLog(499);
        }
        return;
      }

      let opened: Awaited<ReturnType<typeof openRequest>>;
      const t = now();
      try {
        opened = await openRequest(key, wire, t);
      } catch (err) {
        sendError(err instanceof RelayEnvelopeError && err.code === 'stale' ? 'stale' : 'unauthorized');
        return;
      }
      const { req: inner, requestId, sentAt } = opened;
      const id = bytesToBase64(requestId);
      if (replay.has(id, t)) {
        sendError('replay');
        return;
      }
      if (!replay.add(id, sentAt, t)) {
        sendError('busy');
        return;
      }

      const iq = inner.path.indexOf('?');
      const innerPath = iq === -1 ? inner.path : inner.path.slice(0, iq);
      const innerSearch = iq === -1 ? '' : inner.path.slice(iq);
      route = ALLOWED_ROUTES.get(`${inner.method} ${innerPath}`);
      if (!route) {
        sendError('not_found');
        return;
      }

      const headers = new Headers();
      const innerHeaders = new Map(Object.entries(inner.headers).map(([k, v]) => [k.toLowerCase(), v]));
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const v = innerHeaders.get(name);
        if (v !== undefined) headers.set(name, v);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onClientGone = () => controller.abort();
      res.on('close', onClientGone);
      let sealed: Uint8Array;
      try {
        const upstreamRes = await fetchImpl(`${upstream}${innerPath}${innerSearch}`, {
          method: inner.method,
          headers,
          body: inner.method === 'POST' && inner.body !== null ? inner.body : undefined,
          redirect: 'manual',
          signal: controller.signal,
        });
        const body = new Uint8Array(await upstreamRes.arrayBuffer());
        const outHeaders: Record<string, string> = {};
        for (const name of RETURNED_RESPONSE_HEADERS) {
          const v = upstreamRes.headers.get(name);
          if (v !== null) outHeaders[name] = v;
        }
        sealed = await sealResponse(key, requestId, {
          status: upstreamRes.status,
          headers: outHeaders,
          setCookies: upstreamRes.headers.getSetCookie(),
          body,
        });
      } catch (err) {
        if (res.destroyed) {
          writeLog(499);
          return;
        }
        sendError(isAbortError(err) || controller.signal.aborted ? 'upstream_timeout' : 'upstream_unreachable');
        return;
      } finally {
        clearTimeout(timer);
        res.off('close', onClientGone);
      }

      res.writeHead(200, {
        'content-type': RELAY_CONTENT_TYPE,
        'content-length': String(sealed.length),
        'cache-control': 'no-store',
      });
      res.end(sealed);
      writeLog(200);
    })().catch(() => {
      // Never leak details to the client.
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"error":"internal"}');
      } else res.destroy();
      writeLog(500);
    });
  };
}

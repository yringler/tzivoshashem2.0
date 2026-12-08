/**
 * Encrypted envelope between the Workers and the tzivoshashem.com relay (apps/relay, Cloud Run).
 *
 * Why on top of HTTPS: the shared key never travels. A request is AES-256-GCM sealed with it, so a successful
 * decrypt IS the authentication; a request sent to the wrong host (typo'd TH_RELAY_URL, a debugging proxy,
 * a logged request) is unreadable and useless. Requests carry a timestamp, and the relay remembers each
 * request id (the IV), so a captured request cannot be replayed. The response is sealed too: it carries the
 * family's admin key (auth.php body) and the PHPSESSID cookie. It is bound to its request (AAD includes the
 * request id), so a response cannot be swapped onto another request.
 *
 * Wire format (both directions): [version=1][12-byte IV][GCM ciphertext+tag], Content-Type application/octet-stream.
 * Portable: WebCrypto only (Cloudflare Workers and Node 22).
 */

export const RELAY_PATH = '/v1/relay';
export const RELAY_CONTENT_TYPE = 'application/octet-stream';
/** Requests older/newer than this (vs the relay's clock) are refused; the relay keeps request ids this long. */
export const RELAY_MAX_SKEW_MS = 120_000;

const VERSION = 1;
const IV_BYTES = 12;
const enc = new TextEncoder();
const dec = new TextDecoder();
/** TextEncoder output typed as ArrayBuffer-backed (Workers types widen it to ArrayBufferLike). */
const utf8 = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(enc.encode(text));
const AAD_REQ = utf8('th-relay/v1/request');
const AAD_RES = utf8('th-relay/v1/response:');

export type RelayMethod = 'GET' | 'POST';

export interface RelayRequest {
  method: RelayMethod;
  /** Path + query on tzivoshashem.com, e.g. "/mobile/reg/ajax/auth.php". */
  path: string;
  /** Request headers to forward (lower-case names). The relay applies its own allow-list. */
  headers: Record<string, string>;
  /** Form body (text), or null for none. */
  body: string | null;
}

export interface RelayResponse {
  status: number;
  /** Selected upstream headers (lower-case names), excluding set-cookie. */
  headers: Record<string, string>;
  /** Every upstream Set-Cookie header, in order. */
  setCookies: string[];
  body: Uint8Array<ArrayBuffer>;
}

/** Bad key material (configuration problem). */
export class RelayKeyError extends Error {}

/** Envelope could not be opened: wrong key, tampered, malformed ('bad_envelope') or outside the time window ('stale'). */
export class RelayEnvelopeError extends Error {
  constructor(readonly code: 'bad_envelope' | 'stale') {
    super(`relay envelope rejected: ${code}`);
  }
}

// ───────────── base64 ─────────────

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ───────────── key ─────────────

/** The shared key: base64 of exactly 32 random bytes (`openssl rand -base64 32`). */
export async function importRelayKey(b64: string): Promise<CryptoKey> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = base64ToBytes(b64.trim());
  } catch {
    throw new RelayKeyError('relay key is not valid base64');
  }
  if (raw.length !== 32) throw new RelayKeyError(`relay key must be 32 bytes (got ${raw.length})`);
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

// ───────────── low level ─────────────

async function seal(key: CryptoKey, plaintext: Uint8Array<ArrayBuffer>, aad: Uint8Array<ArrayBuffer>): Promise<{ wire: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer> }> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext));
  const wire = new Uint8Array(1 + IV_BYTES + ct.length);
  wire[0] = VERSION;
  wire.set(iv, 1);
  wire.set(ct, 1 + IV_BYTES);
  return { wire, iv };
}

async function open(key: CryptoKey, wire: Uint8Array, aad: Uint8Array<ArrayBuffer>): Promise<{ plaintext: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer> }> {
  if (wire.length < 1 + IV_BYTES + 16 || wire[0] !== VERSION) throw new RelayEnvelopeError('bad_envelope');
  const iv = new Uint8Array(wire.subarray(1, 1 + IV_BYTES));
  const ct = new Uint8Array(wire.subarray(1 + IV_BYTES));
  try {
    return { plaintext: new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ct)), iv };
  } catch {
    throw new RelayEnvelopeError('bad_envelope');
  }
}

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

// ───────────── request (Worker → relay) ─────────────

interface RequestPlain {
  m: RelayMethod;
  p: string;
  h: Record<string, string>;
  b: string | null;
  t: number;
}

/** Worker side. `requestId` (the IV) is needed to open the response. */
export async function sealRequest(key: CryptoKey, req: RelayRequest, now: number = Date.now()): Promise<{ wire: Uint8Array<ArrayBuffer>; requestId: Uint8Array<ArrayBuffer> }> {
  const plain: RequestPlain = { m: req.method, p: req.path, h: req.headers, b: req.body, t: now };
  const { wire, iv } = await seal(key, utf8(JSON.stringify(plain)), AAD_REQ);
  return { wire, requestId: iv };
}

/** Relay side. Throws RelayEnvelopeError. The caller must also reject a requestId it has already seen. */
export async function openRequest(key: CryptoKey, wire: Uint8Array, now: number = Date.now()): Promise<{ req: RelayRequest; requestId: Uint8Array<ArrayBuffer>; sentAt: number }> {
  const { plaintext, iv } = await open(key, wire, AAD_REQ);
  let p: RequestPlain;
  try {
    p = JSON.parse(dec.decode(plaintext)) as RequestPlain;
  } catch {
    throw new RelayEnvelopeError('bad_envelope');
  }
  const okHeaders = typeof p.h === 'object' && p.h !== null && Object.values(p.h).every((v) => typeof v === 'string');
  if ((p.m !== 'GET' && p.m !== 'POST') || typeof p.p !== 'string' || !p.p.startsWith('/') || !okHeaders || (p.b !== null && typeof p.b !== 'string') || typeof p.t !== 'number') {
    throw new RelayEnvelopeError('bad_envelope');
  }
  if (Math.abs(now - p.t) > RELAY_MAX_SKEW_MS) throw new RelayEnvelopeError('stale');
  return { req: { method: p.m, path: p.p, headers: p.h, body: p.b }, requestId: iv, sentAt: p.t };
}

// ───────────── response (relay → Worker) ─────────────

interface ResponsePlain {
  s: number;
  h: Record<string, string>;
  c: string[];
  b: string;
}

/** Relay side: seal the upstream response, bound to the request it answers. */
export async function sealResponse(key: CryptoKey, requestId: Uint8Array, res: RelayResponse): Promise<Uint8Array<ArrayBuffer>> {
  const plain: ResponsePlain = { s: res.status, h: res.headers, c: res.setCookies, b: bytesToBase64(res.body) };
  return (await seal(key, utf8(JSON.stringify(plain)), concat(AAD_RES, requestId))).wire;
}

/** Worker side. Throws RelayEnvelopeError('bad_envelope') if the response is not for this request or was tampered with. */
export async function openResponse(key: CryptoKey, requestId: Uint8Array, wire: Uint8Array): Promise<RelayResponse> {
  const { plaintext } = await open(key, wire, concat(AAD_RES, requestId));
  let p: ResponsePlain;
  try {
    p = JSON.parse(dec.decode(plaintext)) as ResponsePlain;
  } catch {
    throw new RelayEnvelopeError('bad_envelope');
  }
  if (typeof p.s !== 'number' || typeof p.h !== 'object' || p.h === null || !Array.isArray(p.c) || typeof p.b !== 'string') {
    throw new RelayEnvelopeError('bad_envelope');
  }
  return { status: p.s, headers: p.h, setCookies: p.c.filter((c): c is string => typeof c === 'string'), body: base64ToBytes(p.b) };
}

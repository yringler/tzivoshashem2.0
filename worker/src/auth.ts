/**
 * App gate: one shared APP_PASSWORD → HMAC-signed session cookie (HttpOnly; Secure; SameSite=Strict).
 * Token = "<expiryMs>.<base64url(HMAC-SHA256(key, 'th-session-v1:' + expiryMs))>".
 * The key is derived from SESSION_SECRET if set, else APP_PASSWORD — so changing the password logs everyone out.
 */
export const COOKIE_NAME = 'th_session';
const SESSION_MS = 30 * 24 * 3600 * 1000;
const enc = new TextEncoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(`th-app-gate:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function hmac(secret: string, msg: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(msg)));
}

const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Constant-time equality of two byte arrays (length leak only). */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** Constant-time password check: compares fixed-length HMAC digests, never the raw strings. */
export async function passwordMatches(given: string, expected: string): Promise<boolean> {
  if (!expected) return false;
  const [a, b] = await Promise.all([hmac('pw-compare', given), hmac('pw-compare', expected)]);
  return bytesEqual(a, b);
}

export async function makeSessionToken(secret: string, nowMs: number): Promise<string> {
  const exp = String(nowMs + SESSION_MS);
  return `${exp}.${b64url(await hmac(secret, `th-session-v1:${exp}`))}`;
}

export async function verifySessionToken(secret: string, token: string | null, nowMs: number): Promise<boolean> {
  if (!token || !secret) return false;
  const m = /^(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!(exp > nowMs)) return false;
  const want = b64url(await hmac(secret, `th-session-v1:${m[1]}`));
  return bytesEqual(enc.encode(want), enc.encode(m[2] ?? ''));
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function sessionCookie(token: string): string {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`;
}

export function clearCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

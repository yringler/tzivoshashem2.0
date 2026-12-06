/** HTTP helpers shared by the Worker apps: errors, security headers, JSON bodies, the POST origin check. */
import { AuthError, redact } from '@th/core/client';
import { ConfigError } from './auth.js';
import { CredentialKeyError } from './crypto.js';
import { EmailError } from './email.js';
import { BadRequest, obj } from './validate.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export const BASE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000',
};
/** CSP for server-rendered pages without script (e.g. the sign-in confirmation page). */
export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
  const out = new Response(res.body, res);
  for (const [k, val] of Object.entries({ ...BASE_HEADERS, ...extra })) out.headers.set(k, val);
  return out;
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...headers } });

export const html = (body: string, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { ...BASE_HEADERS, 'Content-Security-Policy': PAGE_CSP, 'Content-Type': 'text/html; charset=utf-8', ...headers } });

export async function readJson(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get('Content-Length') ?? '0');
  if (len > maxBytes) throw new HttpError(413, 'Request too large');
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Request too large');
  try {
    return obj(JSON.parse(text) as unknown);
  } catch (e) {
    if (e instanceof BadRequest) throw e;
    throw new HttpError(400, 'Body must be JSON');
  }
}

/** CSRF belt-and-braces on top of SameSite=Lax cookies: cross-origin POSTs are refused (403), else null. */
export function originGuard(req: Request, url: URL): Response | null {
  if (req.method !== 'POST') return null;
  const origin = req.headers.get('Origin');
  const fetchSite = req.headers.get('Sec-Fetch-Site');
  if ((origin !== null && origin !== url.origin) || fetchSite === 'cross-site') return json({ error: 'Cross-origin request refused' }, 403);
  return null;
}

/** Site failures other than a refused login → 502 "could not reach" (HttpErrors pass through). */
export function siteError(e: unknown): Error {
  if (e instanceof HttpError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof AuthError || e instanceof TypeError) {
    return new HttpError(
      502,
      `Could not reach tzivoshashem.com (${redact(msg).slice(0, 120)}). If this keeps happening the site may be blocking requests from Cloudflare Workers.`,
      { code: 'site_unreachable' },
    );
  }
  return e instanceof Error ? e : new Error(msg);
}

/**
 * Maps an error to a response: HttpError, BadRequest, AuthError, ConfigError/CredentialKeyError and EmailError
 * here; then `appErrors` (an app's own error types; `msg` is the redacted message); anything else is a logged 500.
 */
export function baseErrorResponse(
  e: unknown,
  log: (m: string) => void,
  appErrors?: (e: unknown, msg: string) => Response | null,
): Response {
  if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status, e.headers);
  if (e instanceof BadRequest) return json({ error: e.message }, 400);
  const msg = redact(e instanceof Error ? e.message : String(e));
  if (e instanceof AuthError) return json({ error: siteError(e).message, code: 'site_unreachable' }, 502);
  if (e instanceof ConfigError || e instanceof CredentialKeyError) {
    log(`config error: ${msg}`);
    return json({ error: 'The server is not fully configured. Please tell the app owner.' }, 503);
  }
  if (e instanceof EmailError) {
    log(`email error: ${msg}`);
    return json({ error: 'Could not send the email. Please try again later.' }, 502);
  }
  const app = appErrors?.(e, msg);
  if (app) return app;
  log(`unhandled: ${msg.slice(0, 300)}`);
  return json({ error: 'Server error' }, 500);
}

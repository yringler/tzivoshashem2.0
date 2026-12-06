/**
 * Route handlers both Worker apps can mount: the allow-listed Better Auth routes (with the magic-link rate
 * limits) and "connect your tzivoshashem.com account". Rate-limit bucket names are shared, so attempts made in
 * either app count against the same limits.
 */
import { AUTH_ROUTES, authBaseUrl, createAuth, emailSenderFor, type AuthEnv, type SessionUser } from './auth.js';
import type { EmailSender } from './email.js';
import type { SharedEnv } from './env.js';
import { HttpError, json, readJson, withHeaders } from './http.js';
import type { SiteSessions } from './site.js';
import { rateLimit, type RateRule } from './store.js';

/** Buckets shared by every app on the D1 database (keys are `${bucket}:${id}`). */
export const SHARED_RATE = {
  magicLinkPerEmail: { window: 3600, max: 5 },
  magicLinkPerIp: { window: 3600, max: 20 },
  connect: { window: 3600, max: 10 },
} as const satisfies Record<string, RateRule>;

/** Counts `cost` units in `${bucket}:${id}`; over the limit → HttpError 429 `rate_limited` with Retry-After. */
export async function enforceRate(db: D1Database, bucket: string, id: string, rule: RateRule, nowMs: number, what: string, cost = 1): Promise<void> {
  const r = await rateLimit(db, `${bucket}:${id}`, rule, nowMs, cost);
  if (r.allowed) return;
  const mins = Math.ceil(r.retryAfter / 60);
  throw new HttpError(
    429,
    `Too many ${what}. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`,
    { code: 'rate_limited', retryAfter: r.retryAfter },
    { 'Retry-After': String(r.retryAfter) },
  );
}

/** Validates the email and applies the per-IP and per-email magic-link limits. */
export async function guardMagicLink(req: Request, env: AuthEnv, nowMs: number): Promise<void> {
  const body = (await req.clone().json().catch(() => null)) as unknown;
  const email = typeof body === 'object' && body !== null && 'email' in body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Please enter a valid email address.', { code: 'bad_request' });
  }
  const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
  await enforceRate(env.DB, 'magicLinkPerIp', ip, SHARED_RATE.magicLinkPerIp, nowMs, 'sign-in emails from this network');
  await enforceRate(env.DB, 'magicLinkPerEmail', email, SHARED_RATE.magicLinkPerEmail, nowMs, 'sign-in emails for this address');
}

export interface AuthRouteOptions {
  appName: string;
  nowMs: number;
  /** Email sender override (tests, demo). Default: Resend, or the console on localhost. */
  emailSender?: ((env: AuthEnv, baseURL: string) => EmailSender) | undefined;
}

/** Builds the per-request Better Auth instance for this app. */
export function authFor(env: AuthEnv, req: Request, opts: Pick<AuthRouteOptions, 'appName' | 'emailSender'>) {
  const baseURL = authBaseUrl(env, req);
  return createAuth(env, { baseURL, appName: opts.appName, email: (opts.emailSender ?? emailSenderFor)(env, baseURL) });
}

/** /api/auth/*: only AUTH_ROUTES are reachable (anything else 404); magic-link requests are rate limited first. */
export async function handleAuth(req: Request, env: AuthEnv, url: URL, opts: AuthRouteOptions): Promise<Response> {
  const allowed = AUTH_ROUTES.some((r) => r.method === req.method && r.path === url.pathname);
  if (!allowed) return json({ error: 'Not found', code: 'bad_request' }, 404);
  if (url.pathname === '/api/auth/sign-in/magic-link') await guardMagicLink(req, env, opts.nowMs);
  return withHeaders(await authFor(env, req, opts).handler(req));
}

/** POST /api/th/connect: `{ password }` → checks it against tzivoshashem.com (username = the account email) and stores it sealed. */
export async function handleConnect(req: Request, env: SharedEnv, user: SessionUser, sessions: SiteSessions, nowMs: number): Promise<Response> {
  const body = await readJson(req, 8 * 1024);
  const pw = body['password'];
  if (typeof pw !== 'string' || pw.length === 0 || pw.length > 200) {
    throw new HttpError(400, 'Please enter your Tzivos Hashem password.', { code: 'bad_request' });
  }
  await enforceRate(env.DB, 'connect', user.id, SHARED_RATE.connect, nowMs, 'password attempts');
  if ((await sessions.connect(env, user, pw)) === 'rejected') {
    return json(
      {
        error: `tzivoshashem.com did not accept this password for ${user.email}. Your Tzivos Hashem username must be this email address. If your account there uses a different username or email, change it on tzivoshashem.com (or sign in here with that email).`,
        code: 'th_rejected',
      },
      400,
    );
  }
  return json({ connected: true });
}

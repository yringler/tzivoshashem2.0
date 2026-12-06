/**
 * Accounts: Better Auth, magic link only, on Cloudflare D1.
 *
 * Workers notes: an auth instance is created per request (bindings and secrets only exist on the request's
 * `env`); Better Auth needs AsyncLocalStorage, so wrangler.toml enables `nodejs_compat`. D1 is passed directly
 * (`database: env.DB`): Better Auth detects the binding and uses its D1 dialect (no interactive transactions).
 */
import { betterAuth } from 'better-auth';
import { magicLink } from 'better-auth/plugins/magic-link';
import { ConsoleSender, EmailError, magicLinkEmail, ResendSender, type EmailSender } from './email.js';

/** Magic links expire after 10 minutes and are consumed on first use. */
export const MAGIC_LINK_TTL_S = 10 * 60;
export const SESSION_TTL_S = 30 * 24 * 3600;
/** Only these Better Auth endpoints are reachable from outside; everything else under /api/auth is 404. */
export const AUTH_ROUTES: readonly { method: 'GET' | 'POST'; path: string }[] = [
  { method: 'POST', path: '/api/auth/sign-in/magic-link' },
  { method: 'GET', path: '/api/auth/magic-link/verify' },
  { method: 'POST', path: '/api/auth/sign-out' },
  { method: 'GET', path: '/api/auth/get-session' },
];

export interface AuthEnv {
  DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  /** Public origin of the app, e.g. https://sheets.example.org (used in magic links and origin checks). */
  BETTER_AUTH_URL?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  /** Optional Reply-To address for outgoing email. */
  EMAIL_REPLY_TO?: string;
}

export class ConfigError extends Error {}

const isLocalUrl = (u: string): boolean => {
  try {
    const h = new URL(u).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  } catch {
    return false;
  }
};

/** Resend when configured; otherwise (local dev only) the console. A deployed app without RESEND_API_KEY refuses. */
export function emailSenderFor(env: AuthEnv, baseURL: string): EmailSender {
  if (env.RESEND_API_KEY) {
    if (!env.EMAIL_FROM) throw new ConfigError('EMAIL_FROM is not configured');
    return new ResendSender(env.RESEND_API_KEY, env.EMAIL_FROM, env.EMAIL_REPLY_TO || undefined);
  }
  if (isLocalUrl(baseURL)) return new ConsoleSender();
  throw new ConfigError('Email is not configured (RESEND_API_KEY)');
}

export function authBaseUrl(env: AuthEnv, req: Request): string {
  if (env.BETTER_AUTH_URL) return env.BETTER_AUTH_URL.replace(/\/+$/, '');
  const origin = new URL(req.url).origin;
  // Without a configured URL only local development is allowed (the Host header is not trusted in production).
  if (isLocalUrl(origin)) return origin;
  throw new ConfigError('BETTER_AUTH_URL is not configured');
}

/**
 * The magic link points to our own confirmation page (/auth/confirm), not straight at the verify endpoint:
 * email link scanners that pre-fetch URLs would otherwise burn the single-use token.
 */
export function confirmUrl(baseURL: string, verifyUrl: string): string {
  const v = new URL(verifyUrl);
  const out = new URL('/auth/confirm', baseURL);
  v.searchParams.forEach((val, key) => out.searchParams.set(key, val));
  return out.toString();
}

export function createAuth(env: AuthEnv, opts: { baseURL: string; email: EmailSender }) {
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) throw new ConfigError('BETTER_AUTH_SECRET must be set (32+ characters)');
  return betterAuth({
    appName: 'Mission Sheets',
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: opts.baseURL,
    basePath: '/api/auth',
    trustedOrigins: [opts.baseURL],
    emailAndPassword: { enabled: false },
    session: { expiresIn: SESSION_TTL_S, updateAge: 24 * 3600 },
    user: { changeEmail: { enabled: false }, deleteUser: { enabled: false } },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 60,
      customRules: {
        '/sign-in/magic-link': { window: 3600, max: 20 },
        '/magic-link/verify': { window: 600, max: 30 },
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      defaultCookieAttributes: { sameSite: 'lax', httpOnly: true },
    },
    telemetry: { enabled: false },
    plugins: [
      magicLink({
        expiresIn: MAGIC_LINK_TTL_S,
        storeToken: 'hashed',
        sendMagicLink: async ({ email, url }) => {
          try {
            await opts.email.send(magicLinkEmail(email, confirmUrl(opts.baseURL, url), MAGIC_LINK_TTL_S / 60));
          } catch (e) {
            throw new EmailError(e instanceof Error ? e.message : 'Email failed');
          }
        },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

export interface SessionUser {
  id: string;
  email: string;
  emailVerified: boolean;
}

export async function sessionUser(auth: Auth, req: Request): Promise<SessionUser | null> {
  const s = await auth.api.getSession({ headers: req.headers });
  if (!s) return null;
  return { id: s.user.id, email: s.user.email, emailVerified: s.user.emailVerified };
}

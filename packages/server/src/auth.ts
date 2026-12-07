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
  /**
   * Share the session cookie between sibling subdomains, e.g. "example.org" for sheets.example.org and
   * kids.example.org. Empty/unset = host-only cookies (one host, localhost, the demo).
   */
  COOKIE_DOMAIN?: string;
  /** Extra origins Better Auth trusts (comma-separated, https:// only except localhost), e.g. the sibling app. */
  TRUSTED_ORIGINS?: string;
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

/** Registrable-domain suffixes a cookie Domain must never be (browsers drop them; they would cover strangers). */
const PUBLIC_SUFFIXES = new Set(['workers.dev', 'pages.dev']);

/**
 * The validated cookie domain from COOKIE_DOMAIN, or null for host-only cookies. The app's own host must be the
 * domain itself or one of its subdomains; a public suffix is refused.
 */
export function cookieDomainFor(env: AuthEnv, baseURL: string): string | null {
  const raw = (env.COOKIE_DOMAIN ?? '').trim().toLowerCase().replace(/^\./, '');
  if (raw === '') return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(raw)) throw new ConfigError(`COOKIE_DOMAIN "${raw}" is not a domain name`);
  if (PUBLIC_SUFFIXES.has(raw)) throw new ConfigError(`COOKIE_DOMAIN cannot be the public suffix ${raw}`);
  const host = new URL(baseURL).hostname.toLowerCase();
  if (host !== raw && !host.endsWith(`.${raw}`)) throw new ConfigError(`COOKIE_DOMAIN ${raw} does not cover this app's host ${host}`);
  return raw;
}

/** baseURL plus TRUSTED_ORIGINS (trimmed; each must be an https:// origin, or http://localhost for development). */
export function trustedOriginsFor(env: AuthEnv, baseURL: string): string[] {
  const out = [baseURL];
  for (const part of (env.TRUSTED_ORIGINS ?? '').split(',')) {
    const t = part.trim().replace(/\/+$/, '');
    if (t === '') continue;
    let u: URL;
    try {
      u = new URL(t);
    } catch {
      throw new ConfigError(`TRUSTED_ORIGINS entry "${t}" is not a URL`);
    }
    if (u.origin !== t) throw new ConfigError(`TRUSTED_ORIGINS entry "${t}" must be a bare origin`);
    if (u.protocol !== 'https:' && !isLocalUrl(t)) throw new ConfigError(`TRUSTED_ORIGINS entry "${t}" must use https://`);
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

export function createAuth(env: AuthEnv, opts: { baseURL: string; email: EmailSender; appName?: string }) {
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) throw new ConfigError('BETTER_AUTH_SECRET must be set (32+ characters)');
  const cookieDomain = cookieDomainFor(env, opts.baseURL);
  return betterAuth({
    appName: opts.appName ?? 'Mission Sheets',
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: opts.baseURL,
    basePath: '/api/auth',
    trustedOrigins: trustedOriginsFor(env, opts.baseURL),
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
      ...(cookieDomain ? { crossSubDomainCookies: { enabled: true, domain: cookieDomain } } : {}),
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

/** Better Auth's cookie names (without the `__Secure-` prefix it adds on https). */
const AUTH_COOKIE_BASES = ['better-auth.session_token', 'better-auth.session_data', 'better-auth.dont_remember'] as const;

/**
 * With COOKIE_DOMAIN set, the shared cookie (`Domain=<COOKIE_DOMAIN>`) and a host-only cookie left from before
 * COOKIE_DOMAIN existed (or signed with a since-replaced BETTER_AUTH_SECRET) have the same name. Browsers send both,
 * the older (host-only) one first, and Better Auth reads only the first: the user stays signed out even right after
 * a successful magic link. This expires the host-only copies: a `Set-Cookie` without `Domain` matches only the
 * host-only cookie, so the shared one is untouched.
 *
 * Only when the request carries a Better Auth cookie and either sends one twice, finishes a sign-in or sign-out, or
 * got a 401.
 */
export function expireHostOnlyAuthCookies(env: AuthEnv, req: Request, res: Response): Response {
  const header = req.headers.get('Cookie') ?? '';
  if (!header.includes('better-auth.')) return res;
  let domain: string | null;
  try {
    domain = cookieDomainFor(env, authBaseUrl(env, req));
  } catch {
    return res;
  }
  if (!domain) return res;
  const names = header.split(';').map((p) => p.slice(0, p.indexOf('=')).trim());
  const duplicated = names.some((n, i) => n.includes('better-auth.') && names.indexOf(n) !== i);
  const path = new URL(req.url).pathname;
  const authStep = path === '/api/auth/magic-link/verify' || path === '/api/auth/sign-out';
  if (!duplicated && !authStep && res.status !== 401) return res;
  const secure = new URL(req.url).protocol === 'https:';
  const out = new Response(res.body, res);
  for (const base of AUTH_COOKIE_BASES) {
    for (const name of [base, `__Secure-${base}`]) {
      if (!names.includes(name)) continue;
      out.headers.append('Set-Cookie', `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure || name.startsWith('__Secure-') ? '; Secure' : ''}`);
    }
  }
  return out;
}

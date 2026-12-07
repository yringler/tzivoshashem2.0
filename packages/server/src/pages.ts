/** Server-rendered pages (no script). */
const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

const STYLE = `body{font:18px/1.45 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f7ff;color:#1e1b4b}
main{background:#fff;padding:28px;border-radius:18px;box-shadow:0 6px 24px #0002;box-sizing:border-box;width:min(92vw,380px);text-align:center}
h1{font-size:24px;margin:0 0 12px}p{margin:0 0 16px}
a.btn{display:block;font-size:20px;padding:16px;border-radius:14px;background:#4f46e5;color:#fff;font-weight:700;text-decoration:none}
.muted{color:#6b7280;font-size:15px;margin-top:16px}`;

/** The kids site's look (cream, ink, Rubik, Hebrew title first; design §3.1). Fonts come from the kids site's /fonts. */
const KIDS_STYLE = `body{font:18px/1.45 Rubik,system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#fff8ec;color:#2d2a4a}
main{background:#fff;padding:28px;border:3px solid #2d2a4a;border-radius:20px;box-sizing:border-box;width:min(92vw,380px);text-align:center}
h1{margin:0 0 12px;display:flex;flex-direction:column;gap:2px}h1 .he{font-size:28px;font-weight:700}h1 .en{font-size:16px;font-weight:400;color:#5d5a72}
p{margin:0 0 16px}a.btn{display:flex;flex-direction:column;align-items:center;padding:14px;border:3px solid #2d2a4a;border-radius:20px;background:#ffc83d;color:#2d2a4a;text-decoration:none;min-height:64px;box-sizing:border-box;justify-content:center}
a.btn .he{font-size:22px;font-weight:700}a.btn .en{font-size:15px}
a.btn:focus-visible{outline:3px solid #2d2a4a;outline-offset:2px;box-shadow:0 0 0 6px #fff}
.muted{color:#5d5a72;font-size:15px;margin-top:16px}`;

/** CSP for the kids-themed page: as PAGE_CSP, plus the kids site's own font stylesheet and fonts. */
export const KIDS_PAGE_CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export interface ConfirmPageOptions {
  appName: string;
  /** 'kids': the kids site's look with a Hebrew title (pass `KIDS_PAGE_CSP` with it). */
  theme?: 'default' | 'kids';
  /** Hebrew app name for the kids theme. */
  appNameHe?: string;
}

/**
 * Step between the email and the single-use verify endpoint. Link scanners that pre-fetch URLs in emails stop
 * here; a person taps the button (a same-site navigation, so the session cookie is set and sent normally).
 */
export function confirmPage(params: URLSearchParams, opts: ConfirmPageOptions): string {
  const app = esc(opts.appName);
  const token = params.get('token') ?? '';
  const ok = /^[A-Za-z0-9_-]{8,256}$/.test(token);
  const verify = new URLSearchParams({ token });
  const cb = params.get('callbackURL');
  if (cb && cb.startsWith('/') && !cb.startsWith('//')) verify.set('callbackURL', cb);
  verify.set('errorCallbackURL', '/?signin=failed');
  if (opts.theme === 'kids') return kidsConfirm(app, esc(opts.appNameHe ?? ''), ok, verify);
  const body = ok
    ? `<h1>⭐ ${app}</h1><p>Tap to finish signing in on this device.</p>
<a class="btn" href="/api/auth/magic-link/verify?${esc(verify.toString())}">Sign in</a>
<p class="muted">The link works once and expires 10 minutes after it was sent.</p>`
    : `<h1>Link not valid</h1><p>This sign-in link is incomplete.</p><a class="btn" href="/">Get a new link</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>${app} — sign in</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function kidsConfirm(app: string, appHe: string, ok: boolean, verify: URLSearchParams): string {
  const title = `<h1>${appHe ? `<span class="he" lang="he" dir="rtl">${appHe}</span>` : ''}<span class="en" lang="en" dir="ltr">${app}</span></h1>`;
  const btn = (he: string, en: string, href: string): string =>
    `<a class="btn" href="${href}"><span class="he" lang="he" dir="rtl">${he}</span><span class="en" lang="en" dir="ltr">${en}</span></a>`;
  const body = ok
    ? `${title}<p lang="en" dir="ltr">Tap to finish signing in on this device.</p>
${btn('התחברו', 'Sign in', `/api/auth/magic-link/verify?${esc(verify.toString())}`)}
<p class="muted" lang="en" dir="ltr">The link works once and expires 10 minutes after it was sent.</p>`
    : `${title}<p lang="en" dir="ltr">This sign-in link is incomplete.</p>${btn('קישור חדש', 'Get a new link', '/')}`;
  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>${appHe ? `${appHe} · ` : ''}${app}</title><link rel="stylesheet" href="/fonts/fonts.css"><style>${KIDS_STYLE}</style></head><body><main>${body}</main></body></html>`;
}

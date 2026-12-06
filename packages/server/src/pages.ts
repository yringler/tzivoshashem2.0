/** Server-rendered pages (no script). */
const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

const STYLE = `body{font:18px/1.45 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f7ff;color:#1e1b4b}
main{background:#fff;padding:28px;border-radius:18px;box-shadow:0 6px 24px #0002;box-sizing:border-box;width:min(92vw,380px);text-align:center}
h1{font-size:24px;margin:0 0 12px}p{margin:0 0 16px}
a.btn{display:block;font-size:20px;padding:16px;border-radius:14px;background:#4f46e5;color:#fff;font-weight:700;text-decoration:none}
.muted{color:#6b7280;font-size:15px;margin-top:16px}`;

/**
 * Step between the email and the single-use verify endpoint. Link scanners that pre-fetch URLs in emails stop
 * here; a person taps the button (a same-site navigation, so the session cookie is set and sent normally).
 */
export function confirmPage(params: URLSearchParams, opts: { appName: string }): string {
  const app = esc(opts.appName);
  const token = params.get('token') ?? '';
  const ok = /^[A-Za-z0-9_-]{8,256}$/.test(token);
  const verify = new URLSearchParams({ token });
  const cb = params.get('callbackURL');
  if (cb && cb.startsWith('/') && !cb.startsWith('//')) verify.set('callbackURL', cb);
  verify.set('errorCallbackURL', '/?signin=failed');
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

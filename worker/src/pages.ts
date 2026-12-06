/** Server-rendered pages that must work before the app gate (assets are behind it). */
const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

export function loginPage(opts: { error?: string; next?: string } = {}): string {
  const next = opts.next && opts.next.startsWith('/') && !opts.next.startsWith('//') ? opts.next : '/';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Mission sheets — sign in</title>
<style>
body{font:18px/1.4 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#eef2ff;color:#1e1b4b}
form{background:#fff;padding:28px;border-radius:18px;box-shadow:0 6px 24px #0002;width:min(92vw,360px)}
h1{font-size:24px;margin:0 0 16px}label{display:block;font-weight:600;margin-bottom:6px}
input{font-size:20px;width:100%;box-sizing:border-box;padding:14px;border:2px solid #c7d2fe;border-radius:12px}
button{margin-top:16px;width:100%;font-size:20px;padding:14px;border:0;border-radius:12px;background:#4f46e5;color:#fff;font-weight:700}
.err{color:#b00020;margin:0 0 12px}
</style></head><body>
<form method="post" action="/login">
<h1>⭐ Mission sheets</h1>
${opts.error ? `<p class="err" role="alert">${esc(opts.error)}</p>` : ''}
<label for="pw">Parent password</label>
<input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
<input type="hidden" name="next" value="${esc(next)}">
<button type="submit">Sign in</button>
</form></body></html>`;
}

/**
 * UI preview without the Worker: serves web/dist and answers /api/* from the in-memory, contract-typed mock
 * (web/src/testing/mockApi.ts) over the reference sample week. For looking at the UI and screenshots only;
 * the real end-to-end demo is `pnpm -F @th/kids-app demo` (demo-server.ts, owned by the Worker side).
 *
 *   pnpm -F @th/kids-app build && pnpm -F @th/kids-app exec tsx scripts/ui-preview.ts
 *     --port=8791 --now=2026-12-06T17:00:00Z --latency=300 --fail-rate=0.1 --closed-past-weeks
 *     --signed-out --not-connected --medal-every=3 --one-child --empty-child=10003
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jdnFromYmd } from '@th/core/jdn';
import { parsedSample } from '@th/testing/samples';
import { ApiError } from '../web/src/api.js';
import type { MarksRequest } from '../web/src/contract.js';
import { SAMPLE_KIDS, createMockApi } from '../web/src/testing/mockApi.js';

const arg = (name: string): string | undefined => {
  const a = process.argv.find((x) => x === `--${name}` || x.startsWith(`--${name}=`));
  return a === undefined ? undefined : (a.split('=')[1] ?? '');
};

const nowIso = arg('now') || '2026-12-06T17:00:00Z';
const now = new Date(nowIso);
const port = Number(arg('port') || 8791);
const tz = 'America/New_York';
const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
const todayJdn = jdnFromYmd(ymd[0] ?? 2026, ymd[1] ?? 12, ymd[2] ?? 6);

const api = createMockApi({
  todayJdn,
  children: arg('one-child') !== undefined ? SAMPLE_KIDS.slice(0, 1) : SAMPLE_KIDS,
  template: parsedSample(),
  emptyChildren: arg('empty-child') ? [Number(arg('empty-child'))] : [],
  closedPastWeeks: arg('closed-past-weeks') !== undefined,
  failRate: Number(arg('fail-rate') || 0),
  latencyMs: Number(arg('latency') || 250),
  medalEvery: Number(arg('medal-every') || 0),
  signedOut: arg('signed-out') !== undefined,
  connected: arg('not-connected') === undefined,
  nowIso,
});

const dist = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'web', 'dist');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
}

async function apiRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  try {
    const p = url.pathname;
    if (p === '/api/auth/sign-in/magic-link') return json(res, 200, await api.requestLink(''));
    if (p === '/api/auth/sign-out') return json(res, 200, await api.signOut());
    if (p === '/api/me') return json(res, 200, await api.me());
    if (p === '/api/children') return json(res, 200, await api.children());
    if (p === '/api/th/connect') return json(res, 200, await api.connect(''));
    const m = /^\/api\/week\/(\d+)$/.exec(p);
    if (m) {
      const w = url.searchParams.get('week');
      return json(res, 200, await api.week(Number(m[1]), w ? Number(w) : undefined));
    }
    if (p === '/api/marks' && req.method === 'POST') return json(res, 200, await api.marks((await body(req)) as MarksRequest));
    return json(res, 404, { error: 'Not found', code: 'bad_request' });
  } catch (e) {
    if (e instanceof ApiError) return json(res, e.status, { error: e.message, code: e.code, ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}) });
    return json(res, 500, { error: String(e), code: 'server_error' });
  }
}

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${port}`);
  if (url.pathname.startsWith('/api/')) return void apiRoute(req, res, url);
  const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
  let file = join(dist, rel);
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  createReadStream(file).pipe(res);
}).listen(port, () => {
  console.log(`kids UI preview (mock API, today JDN ${todayJdn}, clock ${nowIso}): http://localhost:${port}`);
});

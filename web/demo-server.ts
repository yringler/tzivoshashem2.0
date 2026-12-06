/**
 * Local DEMO server for UI work — no secrets, no network: runs the real Worker app (worker/src/app.ts) in Node
 * with a fake tzivoshashem.com backed by the redacted reference samples and a fake Claude reader.
 *
 *   npx tsx web/build.ts && npx tsx web/demo-server.ts      → http://localhost:8788  (password: demo)
 *
 * The fake site does not persist writes, so "Submit" always reports the writes as unverified.
 * For the real thing use `pnpm worker:dev` with a .dev.vars file (see docs/DEPLOY.md).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, defaultDeps, type Env } from '../worker/src/app.js';
import { layoutHash, parseMissionPage } from '../core/parseMissionPage.js';
import { buildLayout } from '../print/layout.js';
import type { NumberReading } from '../scan/claude.js';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const samples = join(here, '..', 'reference', 'samples');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

export async function startDemoServer(port = 8788): Promise<{ url: string; close(): Promise<void> }> {
  const missionHtml = await readFile(join(samples, 'getMissionPage.response.html'), 'utf8');
  const childrenJson = await readFile(join(samples, 'getChildren.response.json'), 'utf8');

  // Fake tzivoshashem.com (only this host is intercepted).
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'tzivoshashem.com') return realFetch(input, init);
    switch (url.pathname) {
      case '/mobile/reg/ajax/auth.php':
        return new Response(btoa(`100001:${'ab'.repeat(32)}`), { headers: { 'Set-Cookie': 'PHPSESSID=demo0000000000000000000000000000; path=/' } });
      case '/mobile/reg/ajax/getChildren.php':
        return new Response(childrenJson);
      case '/mobile/getMissionPage.php':
        return new Response(missionHtml);
      case '/add_functions.php':
      case '/delete_functions.php':
        return new Response('1');
      case '/ajax/updateMedalsRanks.php':
        return new Response('{}');
      default:
        return new Response('not found', { status: 404 });
    }
  }) as typeof fetch;

  const kv = new Map<string, string>();
  // Pre-store the sample week's layout (as if it had been printed from the app).
  const week = parseMissionPage(missionHtml, 10001);
  const hash = await layoutHash(week);
  kv.set(hash, JSON.stringify(buildLayout(week, hash)));

  const env = {
    TH_USER: 'demo', TH_PASS: 'demo', ANTHROPIC_API_KEY: 'demo', APP_PASSWORD: 'demo', TIMEZONE: 'America/New_York',
    LAYOUTS: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v) },
    ASSETS: {
      fetch: async (req: Request | string): Promise<Response> => {
        const u = new URL(typeof req === 'string' ? req : req.url);
        const rel = normalize(u.pathname === '/' ? '/index.html' : u.pathname).replace(/^(\.\.[/\\])+/, '');
        try {
          const body = await readFile(join(dist, rel));
          return new Response(body, { headers: { 'Content-Type': MIME[extname(rel)] ?? 'application/octet-stream' } });
        } catch {
          return new Response('not found', { status: 404 });
        }
      },
    },
  } as unknown as Env;

  // Fake reader: first number 12 (sure), the rest 7 (unsure) so the review screen has something to show.
  const app = createApp({
    ...defaultDeps,
    now: () => new Date('2026-12-06T17:00:00Z'),
    readNumbers: async (crops) =>
      crops.map((c, i) => {
        const r: NumberReading = { missionKey: c.missionKey, value: i === 0 ? 12 : 7, confidence: i === 0 ? 0.96 : 0.55 };
        if (c.dayIndex !== undefined) r.dayIndex = c.dayIndex;
        return r;
      }),
  });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const request = new Request(`http://localhost:${port}${req.url ?? '/'}`, {
        method: req.method ?? 'GET',
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? null : Buffer.concat(chunks),
      });
      const out = await app.fetch(request, env);
      const h: Record<string, string | string[]> = {};
      out.headers.forEach((v, k) => {
        if (k !== 'set-cookie') h[k] = v;
      });
      // Secure cookies are fine on http://localhost in Chromium.
      const cookies = out.headers.getSetCookie();
      if (cookies.length) h['set-cookie'] = cookies;
      res.writeHead(out.status, h);
      res.end(Buffer.from(await out.arrayBuffer()));
    })().catch((e: unknown) => {
      res.writeHead(500);
      res.end(String(e));
    });
  });
  await new Promise<void>((r) => server.listen(port, r));
  return {
    url: `http://localhost:${port}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { url } = await startDemoServer(Number(process.env['PORT'] ?? 8788));
  console.log(`demo: ${url}  (password: demo)`);
}

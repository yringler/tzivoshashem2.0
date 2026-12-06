/**
 * Local DEMO server for UI work — no secrets, no network: runs the real Worker app (worker/src/app.ts) in Node
 * with an in-memory D1 stand-in (node:sqlite + the real migrations), a fake tzivoshashem.com built from the
 * redacted samples, a fake number reader, and an email "sender" that prints the magic link to the console.
 *
 *   pnpm -F @th/sheets-app demo      → http://localhost:8788  (builds web/dist, then runs this file)
 *
 * Sign in with any email, open the printed link, then connect with the password `demo` (anything else shows the
 * "Tzivos Hashem didn't accept that password" path). The fake site does not persist writes, so "Submit" always
 * reports the writes as unverified. Data lives in memory and is gone when the server stops.
 * For the real Worker runtime use `pnpm -F @th/sheets-app dev` (wrangler dev + local D1; see docs/DEPLOY.md).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, defaultDeps, type Env } from '../worker/src/app.js';
import { bytesToB64 } from '@th/server/crypto';
import type { Email, EmailSender } from '@th/server/email';
import { layoutHash, parseMissionPage } from '@th/core/parseMissionPage';
import type { GetChildrenResponse } from '@th/core/types';
import { buildLayout } from '@th/print/layout';
import type { NumberReading } from '@th/scan/claude';
import { FakeD1, MIGRATIONS_DIR } from '@th/testing/d1';
import { createFakeSite } from '@th/testing/fakeSite';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const samples = join(here, '..', '..', '..', 'reference', 'samples');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

export interface DemoServer {
  url: string;
  /** Every email "sent" (the tests and screenshots read the magic link from here). */
  emails: Email[];
  close(): Promise<void>;
}

export async function startDemoServer(port = 8788, opts: { quiet?: boolean } = {}): Promise<DemoServer> {
  const missionHtml = await readFile(join(samples, 'getMissionPage.response.html'), 'utf8');
  const children = JSON.parse(await readFile(join(samples, 'getChildren.response.json'), 'utf8')) as GetChildrenResponse;
  const origin = `http://localhost:${port}`;

  // Fake tzivoshashem.com (only this host is intercepted): any email + password "demo".
  const site = createFakeSite({ missionHtml, accounts: {}, anyUsername: { password: 'demo', familyId: 100001, children } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'tzivoshashem.com') return realFetch(input, init);
    return site.fetch(input, init);
  }) as typeof fetch;

  const kv = new Map<string, string>();
  // Pre-store the sample week's layout (as if it had been printed from the app).
  const week = parseMissionPage(missionHtml, 10001);
  const hash = await layoutHash(week);
  kv.set(hash, JSON.stringify(buildLayout(week, hash)));

  const emails: Email[] = [];
  const sender: EmailSender = {
    async send(email) {
      emails.push(email);
      if (!opts.quiet) console.log(`\n[demo email] to ${email.to}\n${email.text}\n`);
    },
  };

  const env = {
    DB: new FakeD1().applyMigrations(MIGRATIONS_DIR),
    BETTER_AUTH_SECRET: 'demo-secret-not-for-production-0123456789',
    BETTER_AUTH_URL: origin,
    CREDENTIALS_KEY_V1: bytesToB64(crypto.getRandomValues(new Uint8Array(32))),
    ANTHROPIC_API_KEY: 'demo',
    TIMEZONE: 'America/New_York',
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
    emailSender: () => sender,
    log: (m) => void (opts.quiet || console.log(m)),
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
      headers.set('CF-Connecting-IP', req.socket.remoteAddress ?? '127.0.0.1'); // as Cloudflare does
      const request = new Request(`${origin}${req.url ?? '/'}`, {
        method: req.method ?? 'GET',
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? null : Buffer.concat(chunks),
      });
      const out = await app.fetch(request, env);
      const h: Record<string, string | string[]> = {};
      out.headers.forEach((v, k) => {
        if (k !== 'set-cookie') h[k] = v;
      });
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
    url: origin,
    emails,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { url } = await startDemoServer(Number(process.env['PORT'] ?? 8788));
  console.log(`demo: ${url}  (sign in with any email; the link is printed here; Tzivos Hashem password: demo)`);
}

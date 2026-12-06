/**
 * Local DEMO server for the kids UI: no secrets, no network. Runs the real kids Worker app (worker/src/app.ts) in Node
 * with an in-memory D1 stand-in (node:sqlite + the real migrations), a stateful fake tzivoshashem.com built from the
 * redacted sample (it keeps writes; the two past weeks are the sample shifted back), a fixed clock, and an email
 * "sender" that prints the magic link to the console.
 *
 *   pnpm -F @th/kids-app demo          → http://localhost:8789  (builds web/dist, then runs this file)
 *     --now=2026-12-06T17:00:00Z       fake clock for server AND client (MeResponse.demo.nowIso); default as shown
 *     --closed-past-weeks              the site refuses writes to past weeks (closed-week path)
 *     --latency=400                    ms per fake site request (shows saving states)
 *     --fail-rate=0.1                  random write failures (shows "try again")
 *     --port=8789
 *
 * Sign in with any email (the link is printed here), then connect with the password `demo` (anything else shows the
 * "password not accepted" path). The three sample children all work. Data lives in memory and is gone when the server
 * stops. For the real Worker runtime use `pnpm -F @th/kids-app dev` (wrangler dev + local D1).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TzivosHashemClient } from '@th/core/client';
import type { GetChildrenResponse } from '@th/core/types';
import { bytesToB64 } from '@th/server/crypto';
import type { Email, EmailSender } from '@th/server/email';
import { todayJdnIn } from '@th/server/today';
import { FakeD1, MIGRATIONS_DIR } from '@th/testing/d1';
import { createStatefulFakeSite, type StatefulFakeSite } from '@th/testing/statefulFakeSite';
import { createKidsApp, defaultDeps, type Env } from './worker/src/app.js';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'web', 'dist');
const samples = join(here, '..', '..', 'reference', 'samples');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

export const DEMO_PASSWORD = 'demo';
export const DEFAULT_DEMO_NOW = '2026-12-06T17:00:00Z';

export interface KidsDemoOptions {
  port?: number;
  /** ISO instant used as "now" by the server, the fake site and (via /api/me) the UI. */
  now?: string;
  closedPastWeeks?: boolean;
  latencyMs?: number;
  failRate?: number;
  quiet?: boolean;
}

export interface KidsDemoServer {
  url: string;
  /** Every email "sent" (tests read the magic link from here). */
  emails: Email[];
  site: StatefulFakeSite;
  close(): Promise<void>;
}

export async function startKidsDemoServer(opts: KidsDemoOptions = {}): Promise<KidsDemoServer> {
  const port = opts.port ?? 8789;
  const now = new Date(opts.now ?? DEFAULT_DEMO_NOW);
  if (Number.isNaN(now.getTime())) throw new Error(`--now: not a date: ${opts.now}`);
  const log = (m: string): void => void (opts.quiet || console.log(m));

  const sampleHtml = await readFile(join(samples, 'getMissionPage.response.html'), 'utf8');
  const children = JSON.parse(await readFile(join(samples, 'getChildren.response.json'), 'utf8')) as GetChildrenResponse;
  const timezone = 'America/New_York';

  // Fake tzivoshashem.com (only this host is intercepted): any email + password "demo".
  const site = createStatefulFakeSite({
    sampleHtml,
    accounts: {},
    anyUsername: { password: DEMO_PASSWORD, familyId: 100001, children },
    todayJdn: () => todayJdnIn(timezone, now),
    ...(opts.closedPastWeeks ? { closedPastWeeks: true } : {}),
    ...(opts.latencyMs ? { latencyMs: opts.latencyMs } : {}),
    ...(opts.failRate ? { failRate: opts.failRate } : {}),
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'tzivoshashem.com') return realFetch(input, init);
    return site.fetch(input, init);
  }) as typeof fetch;

  const emails: Email[] = [];
  const sender: EmailSender = {
    async send(email) {
      emails.push(email);
      if (!opts.quiet) console.log(`\n[demo email] to ${email.to}\n${email.text}\n`);
    },
  };

  const app = createKidsApp({
    ...defaultDeps,
    newClient: () => new TzivosHashemClient({ writeDelayMs: 0, rememberCredentials: false }),
    now: () => now,
    emailSender: () => sender,
    log,
    demo: true,
  });

  const server = createServer();
  await new Promise<void>((r) => server.listen(port, r));
  const addr = server.address();
  const origin = `http://localhost:${typeof addr === 'object' && addr ? addr.port : port}`;

  const env = {
    DB: new FakeD1().applyMigrations(MIGRATIONS_DIR),
    BETTER_AUTH_SECRET: 'demo-secret-not-for-production-0123456789',
    BETTER_AUTH_URL: origin,
    CREDENTIALS_KEY_V1: bytesToB64(crypto.getRandomValues(new Uint8Array(32))),
    TIMEZONE: timezone,
    SHEETS_APP_URL: 'http://localhost:8788',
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

  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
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

  return {
    url: origin,
    emails,
    site,
    close: () =>
      new Promise((r) => {
        globalThis.fetch = realFetch;
        server.close(() => r());
      }),
  };
}

/** `--name=value` / `--flag` command-line options. */
export function parseDemoArgs(argv: readonly string[]): KidsDemoOptions {
  const out: KidsDemoOptions = {};
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) throw new Error(`unknown argument ${a}`);
    const [name, val] = [m[1], m[2]];
    const num = (): number => {
      const n = Number(val);
      if (val === undefined || !Number.isFinite(n) || n < 0) throw new Error(`--${name} needs a non-negative number`);
      return n;
    };
    switch (name) {
      case 'now':
        if (!val) throw new Error('--now needs an ISO time, e.g. --now=2026-12-11T22:00:00Z');
        out.now = val;
        break;
      case 'closed-past-weeks':
        out.closedPastWeeks = true;
        break;
      case 'latency':
        out.latencyMs = num();
        break;
      case 'fail-rate':
        out.failRate = Math.min(1, num());
        break;
      case 'port':
        out.port = num();
        break;
      case 'quiet':
        out.quiet = true;
        break;
      default:
        throw new Error(`unknown option --${name}`);
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const opts = parseDemoArgs(process.argv.slice(2));
  if (opts.port === undefined && process.env['PORT']) opts.port = Number(process.env['PORT']);
  const { url } = await startKidsDemoServer(opts);
  console.log(`kids demo: ${url}  (sign in with any email; the link is printed here; Tzivos Hashem password: ${DEMO_PASSWORD})`);
  console.log(`  clock ${opts.now ?? DEFAULT_DEMO_NOW}${opts.closedPastWeeks ? ', past weeks closed' : ''}${opts.latencyMs ? `, latency ${opts.latencyMs} ms` : ''}${opts.failRate ? `, fail rate ${opts.failRate}` : ''}`);
}

import { afterEach, describe, expect, test } from 'vitest';
import { parseDemoArgs, startKidsDemoServer, type KidsDemoServer } from '../../demo-server.js';
import type { ChildrenResponse, MarksResponse, MeResponse, WeekResponse } from '../../shared/contract.js';
import { mergeCookies } from './testing/harness.js';

let demo: KidsDemoServer | null = null;
afterEach(async () => {
  await demo?.close();
  demo = null;
});

async function signIn(d: KidsDemoServer, email: string): Promise<string> {
  const post = (path: string, body: unknown, cookie = '') =>
    fetch(`${d.url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: d.url, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  expect((await post('/api/auth/sign-in/magic-link', { email, callbackURL: '/' })).status).toBe(200);
  const link = /http:\/\/localhost:\d+\/auth\/confirm\?\S+/.exec(d.emails.at(-1)?.text ?? '')?.[0] ?? '';
  const page = await (await fetch(link)).text();
  const href = /href="(\/api\/auth\/magic-link\/verify\?[^"]+)"/.exec(page)?.[1]?.replace(/&amp;/g, '&') ?? '';
  const verified = await fetch(`${d.url}${href}`, { redirect: 'manual' });
  const jar = mergeCookies('', verified);
  expect(jar).toMatch(/session_token=/);
  expect((await post('/api/th/connect', { password: 'nope' }, jar)).status).toBe(400);
  expect((await post('/api/th/connect', { password: 'demo' }, jar)).status).toBe(200);
  return jar;
}

describe('kids demo server', () => {
  test('any email + "demo": children, the three weeks, a saved mark, the demo clock', async () => {
    demo = await startKidsDemoServer({ port: 0, quiet: true, now: '2026-12-06T17:00:00Z' });
    const d = demo;
    const cookie = await signIn(d, 'parent@example.com');
    const h = { Cookie: cookie, 'X-Client-Date': '2026-12-06', 'X-Client-TZ': 'America/New_York' };
    const me = (await (await fetch(`${d.url}/api/me`, { headers: h })).json()) as MeResponse;
    expect(me).toMatchObject({ connected: true, demo: { nowIso: '2026-12-06T17:00:00.000Z' } });
    const kids = (await (await fetch(`${d.url}/api/children`, { headers: h })).json()) as ChildrenResponse;
    expect(kids.children.map((c) => c.first)).toEqual(['Yosef', 'Dovid', 'Leah']);
    for (const wk of kids.window.weekStartJdns) {
      const res = await fetch(`${d.url}/api/week/10002?week=${wk}`, { headers: h });
      expect(res.status).toBe(200);
      expect(((await res.json()) as WeekResponse).week.weekStartJdn).toBe(wk);
    }
    const prev = kids.window.weekStartJdns[1];
    const res = await fetch(`${d.url}/api/marks`, {
      method: 'POST',
      headers: { ...h, 'Content-Type': 'application/json', Origin: d.url },
      body: JSON.stringify({ childId: 10002, weekStartJdn: prev, marks: [{ clientMarkId: 'demo-0001', missionKey: '1:0', taskId: 17956555, kind: 'dailyCheck', dayJdn: prev + 4 }] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as MarksResponse;
    expect(body.results).toEqual([{ clientMarkId: 'demo-0001', status: 'saved' }]);
  });

  test('options parse', () => {
    expect(parseDemoArgs(['--now=2026-12-11T22:00:00Z', '--closed-past-weeks', '--latency=400', '--fail-rate=0.1', '--port=9000'])).toEqual({
      now: '2026-12-11T22:00:00Z',
      closedPastWeeks: true,
      latencyMs: 400,
      failRate: 0.1,
      port: 9000,
    });
    expect(() => parseDemoArgs(['--bogus'])).toThrow();
    expect(() => parseDemoArgs(['--latency=x'])).toThrow();
  });
});

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AuthError, TzivosHashemClient, WriteError, redact } from './client.js';
import { childrenSample, missionPageHtml } from '@th/testing/samples';

const BASE = 'https://tzivoshashem.com';
/** base64("100001:<hex>…") — contains '/' and '=' to exercise cookie encoding. */
const ADMIN_KEY = btoa(`100001:${'fb'.repeat(32)}?>`);
const SID = '0123456789abcdef0123456789abcdef';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Responder = (call: Call) => Response;

let calls: Call[];
let routes: Responder[];

function respond(body: string, init: { status?: number; setCookie?: string[] } = {}): Response {
  const headers = new Headers();
  for (const c of init.setCookie ?? []) headers.append('set-cookie', c);
  return new Response(body, { status: init.status ?? 200, headers });
}

const loginOk = (): Response => respond(ADMIN_KEY, { setCookie: [`PHPSESSID=${SID}; path=/`] });

beforeEach(() => {
  calls = [];
  routes = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    const next = routes.shift();
    if (!next) throw new Error(`unexpected fetch ${call.url}`);
    return next(call);
  }));
});
afterEach(() => vi.unstubAllGlobals());

const client = (): TzivosHashemClient => new TzivosHashemClient({ writeDelayMs: 0 });

async function loggedIn(): Promise<TzivosHashemClient> {
  routes.push(loginOk);
  const c = client();
  await c.login('parent@example.com', 'hunter2&x=1');
  return c;
}

describe('login', () => {
  test('posts form credentials, stores PHPSESSID and admin=encodeURIComponent(body)', async () => {
    expect(ADMIN_KEY).toMatch(/[/=]/);
    const c = await loggedIn();
    const [login] = calls;
    expect(login?.url).toBe(`${BASE}/mobile/reg/ajax/auth.php`);
    expect(login?.method).toBe('POST');
    expect(login?.headers['content-type']).toMatch(/^application\/x-www-form-urlencoded/);
    expect(login?.headers['x-requested-with']).toBe('XMLHttpRequest');
    expect(login?.headers['cookie']).toBeUndefined();
    expect(new URLSearchParams(login?.body)).toEqual(new URLSearchParams({ username: 'parent@example.com', password: 'hunter2&x=1' }));

    expect(c.adminKey).toBe(encodeURIComponent(ADMIN_KEY));
    expect(c.familyId).toBe(100001);

    routes.push(() => respond(JSON.stringify(childrenSample())));
    await c.getChildren();
    const cookie = calls[1]?.headers['cookie'] ?? '';
    expect(cookie).toContain(`PHPSESSID=${SID}`);
    expect(cookie).toContain(`admin=${encodeURIComponent(ADMIN_KEY)}`);
  });

  test('tolerates a JSON-quoted or whitespace-padded key body', async () => {
    routes.push(() => respond(`  "${ADMIN_KEY}"\n`, { setCookie: [`PHPSESSID=${SID}`] }));
    const c = client();
    await c.login('u', 'p');
    expect(c.adminKey).toBe(encodeURIComponent(ADMIN_KEY));
  });

  test('prefers an admin cookie the server sets itself', async () => {
    routes.push(() => respond(ADMIN_KEY, { setCookie: [`PHPSESSID=${SID}`, 'admin=SERVERVALUE; path=/'] }));
    const c = client();
    await c.login('u', 'p');
    expect(c.adminKey).toBe('SERVERVALUE');
  });

  test.each([
    ['empty body', () => respond('', { setCookie: [`PHPSESSID=${SID}`] })],
    ['"0" body', () => respond('0', { setCookie: [`PHPSESSID=${SID}`] })],
    ['"false" body', () => respond('false', { setCookie: [`PHPSESSID=${SID}`] })],
    ['error HTML', () => respond('<p>oops! The username or password you entered is incorrect</p>', { setCookie: [`PHPSESSID=${SID}`] })],
    ['base64 without id prefix', () => respond(btoa('nope'), { setCookie: [`PHPSESSID=${SID}`] })],
    ['no PHPSESSID', () => respond(ADMIN_KEY)],
    ['HTTP 500', () => respond(ADMIN_KEY, { status: 500, setCookie: [`PHPSESSID=${SID}`] })],
  ])('failure (%s) → AuthError and no cookies kept', async (_name, r) => {
    routes.push(r);
    const c = client();
    await expect(c.login('u', 'wrong')).rejects.toBeInstanceOf(AuthError);
    expect(c.adminKey).toBeNull();
  });

  test('AuthError message never contains the password', async () => {
    routes.push(() => respond(''));
    await expect(client().login('u', 's3cret-pw')).rejects.toThrow(/^Login failed \(HTTP 200\)$/);
  });
});

describe('reads + reauth', () => {
  test('getChildren posts the decoded admin key in the form', async () => {
    const c = await loggedIn();
    routes.push(() => respond(JSON.stringify(childrenSample())));
    const fam = await c.getChildren();
    expect(Object.keys(fam.children)).toEqual(['10001', '10002', '10003']);
    expect(calls[1]?.url).toBe(`${BASE}/mobile/reg/ajax/getChildren.php`);
    expect(new URLSearchParams(calls[1]?.body).get('admin')).toBe(ADMIN_KEY);
  });

  test('getChildren without login → AuthError (no request made)', async () => {
    await expect(client().getChildren()).rejects.toBeInstanceOf(AuthError);
    expect(calls).toHaveLength(0);
  });

  test('getMissionPageHtml URL: id, daily=false, desktop=true, optional d', async () => {
    const c = await loggedIn();
    routes.push(() => respond(missionPageHtml()), () => respond(missionPageHtml()));
    await c.getMissionPageHtml(10001);
    await c.getMissionPageHtml(10001, 2461378);
    expect(calls[1]?.url).toBe(`${BASE}/mobile/getMissionPage.php?id=10001&daily=false&desktop=true`);
    expect(calls[2]?.url).toBe(`${BASE}/mobile/getMissionPage.php?id=10001&daily=false&desktop=true&d=2461378`);
    expect(calls[1]?.method).toBe('GET');
  });

  test('re-logs in once when the session looks expired, then retries', async () => {
    const c = await loggedIn();
    routes.push(
      () => respond('<html>login</html>'), // expired
      () => respond(ADMIN_KEY, { setCookie: ['PHPSESSID=newsession'] }),
      () => respond(missionPageHtml()),
    );
    const html = await c.getMissionPageHtml(10001);
    expect(html).toContain('panel-heading');
    expect(calls.map((x) => new URL(x.url).pathname)).toEqual([
      '/mobile/reg/ajax/auth.php',
      '/mobile/getMissionPage.php',
      '/mobile/reg/ajax/auth.php',
      '/mobile/getMissionPage.php',
    ]);
    expect(calls[3]?.headers['cookie']).toContain('PHPSESSID=newsession');
  });

  test('reauths only once: a second failure surfaces as AuthError', async () => {
    const c = await loggedIn();
    routes.push(
      () => respond('not json'),
      loginOk,
      () => respond('still not json'),
    );
    await expect(c.getChildren()).rejects.toBeInstanceOf(AuthError);
    expect(calls).toHaveLength(4);
  });

  test('getChildren JSON without children → treated as expired session', async () => {
    const c = await loggedIn();
    routes.push(() => respond('false'), loginOk, () => respond(JSON.stringify(childrenSample())));
    await expect(c.getChildren()).resolves.toHaveProperty('children');
  });
});

describe('writes', () => {
  const path = (i: number): string => {
    const u = calls[i]?.url ?? '';
    return u.slice(BASE.length);
  };

  test('URL formats match API.md exactly (incl. trailing comma for weekly)', async () => {
    const c = await loggedIn();
    for (let i = 0; i < 6; i++) routes.push(() => respond('1'));
    await c.addDailyMark(10001, 17956563, 2461381);
    await c.deleteDailyMark(10001, 17956563, 2461381);
    await c.addWeeklyMark(10001, 17902132, 2461380);
    await c.deleteWeeklyMark(10001, 17902132, 2461380);
    await c.setNumber(10001, 18255439, 2461380, 12);
    await c.addWeeklyMark(10001, 18348702, 2461381, '42');
    expect([1, 2, 3, 4, 5, 6].map(path)).toEqual([
      '/add_functions.php?function_name=add_daily_task_mark2&parameters=10001,17956563,2461381&update=1',
      '/delete_functions.php?function_name=delete_daily_task_mark2&parameters=10001,17956563,2461381&update=1',
      '/add_functions.php?function_name=add_task_mark&parameters=10001,17902132,2461380,&update=1',
      '/delete_functions.php?function_name=delete_task_mark&parameters=10001,17902132,2461380,&update=1',
      '/add_functions.php?function_name=add_mark&parameters=10001,18255439,2461380,12&update=1',
      '/add_functions.php?function_name=add_task_mark&parameters=10001,18348702,2461381,42&update=1',
    ]);
    for (const i of [1, 2, 3, 4, 5, 6]) {
      expect(calls[i]?.method).toBe('GET');
      expect(calls[i]?.headers['cookie']).toContain('PHPSESSID=');
    }
  });

  test.each(['1', '"1"', 'true', ' 1\n'])('success response %j', async (body) => {
    const c = await loggedIn();
    routes.push(() => respond(body));
    await expect(c.addDailyMark(1, 2, 3)).resolves.toBeUndefined();
  });

  test.each(['false', '0', '"0"'])('%s response → WriteError', async (body) => {
    const c = await loggedIn();
    routes.push(() => respond(body));
    await expect(c.addDailyMark(1, 2, 3)).rejects.toBeInstanceOf(WriteError);
  });

  test('non-JSON response → WriteError (writes are never auto-retried)', async () => {
    const c = await loggedIn();
    routes.push(() => respond('<html>login</html>'));
    await expect(c.setNumber(1, 2, 3, 4)).rejects.toThrow(WriteError);
    expect(calls).toHaveLength(2);
  });

  test.each([-1, 1000, 1.5, Number.NaN])('setNumber rejects %s without a request', async (v) => {
    const c = await loggedIn();
    expect(() => c.setNumber(1, 2, 3, v)).toThrow(RangeError);
    expect(calls).toHaveLength(1);
  });

  test('updateMedalsRanks posts user=<child> to /ajax/ and tolerates non-JSON', async () => {
    const c = await loggedIn();
    routes.push(() => respond('{"rank":{"rank_ord":8}}'), () => respond(''));
    expect(await c.updateMedalsRanks(10001)).toEqual({ rank: { rank_ord: 8 } });
    expect(await c.updateMedalsRanks(10001)).toEqual({});
    expect(calls[1]?.url).toBe(`${BASE}/ajax/updateMedalsRanks.php`);
    expect(calls[1]?.method).toBe('POST');
    expect(calls[1]?.body).toBe('user=10001');
  });

  test('printUrl embeds the (encoded) admin key', async () => {
    const c = await loggedIn();
    expect(c.printUrl(10001)).toBe(`${BASE}/mission_report/newParentPrint.php?id=10001&admin=${encodeURIComponent(ADMIN_KEY)}`);
    expect(redact(c.printUrl(10001))).not.toContain(encodeURIComponent(ADMIN_KEY));
  });
});

describe('logging', () => {
  test('log receives only redacted strings', async () => {
    const lines: string[] = [];
    routes.push(loginOk, () => respond('1'));
    const c = new TzivosHashemClient({ writeDelayMs: 0, log: (m) => lines.push(m) });
    await c.login('u', 'pw');
    await c.addDailyMark(1, 2, 3);
    const all = lines.join('\n');
    expect(all).not.toContain(SID);
    expect(all).not.toContain(ADMIN_KEY);
    expect(all).not.toContain(encodeURIComponent(ADMIN_KEY));
    expect(all).not.toContain('pw');
  });
});

describe('redact', () => {
  test('covers admin, PHPSESSID and password in URLs, cookies and form bodies', () => {
    const s = redact(
      `GET /x?id=1&admin=${encodeURIComponent(ADMIN_KEY)}&y=2 Cookie: PHPSESSID=${SID}; admin=${ADMIN_KEY} body username=u&password=hunter2&z=1 "admin=q"`,
    );
    expect(s).not.toContain(SID);
    expect(s).not.toContain(ADMIN_KEY.slice(0, 10));
    expect(s).not.toContain('hunter2');
    expect(s).toContain('id=1');
    expect(s).toContain('&y=2');
    expect(s).toContain('&z=1');
    expect(s.match(/<redacted>/g)).toHaveLength(5);
  });

  test('is case-insensitive', () => {
    expect(redact('phpsessid=abc ADMIN=def Password=ghi')).toBe('phpsessid=<redacted> ADMIN=<redacted> Password=<redacted>');
  });
});

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AuthError, RelayError, SiteBlockedError, TzivosHashemClient, WriteError, normalizeRelayUrl, redact, previousWeekLinkJdn, WeekMismatchError } from './client.js';
import { childrenSample, missionPageHtml } from '@th/testing/samples';
import { createFakeRelay, FAKE_RELAY_KEY, FAKE_RELAY_URL, type FakeRelay } from '@th/testing/fakeRelay';
import { importRelayKey } from './relayEnvelope.js';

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

function respond(body: string, init: { status?: number; setCookie?: string[]; headers?: Record<string, string> } = {}): Response {
  const headers = new Headers(init.headers);
  for (const c of init.setCookie ?? []) headers.append('set-cookie', c);
  return new Response(body, { status: init.status ?? 200, headers });
}

const loginOk = (): Response => respond(ADMIN_KEY, { setCookie: [`PHPSESSID=${SID}; path=/`] });

beforeEach(() => {
  calls = [];
  routes = [];
  vi.stubGlobal('fetch', vi.fn(siteFetch));
});

/** The fake site: records the call and answers with the next route. */
async function siteFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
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
}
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

  test('getMissionPageHtml URL: id, daily=false, desktop=true; no d for the current week', async () => {
    const c = await loggedIn();
    routes.push(() => respond(missionPageHtml()), () => respond(missionPageHtml()));
    await c.getMissionPageHtml(10001);
    // Sample = week starting 2461379 (previous link d=2461378): asking for any day in it needs no `d`.
    await c.getMissionPageHtml(10001, 2461381);
    expect(calls[1]?.url).toBe(`${BASE}/mobile/getMissionPage.php?id=10001&daily=false&desktop=true`);
    expect(calls[2]?.url).toBe(`${BASE}/mobile/getMissionPage.php?id=10001&daily=false&desktop=true`);
    expect(calls).toHaveLength(3);
    expect(calls[1]?.method).toBe('GET');
  });

  test('getMissionPageHtml past week: d = that week\'s Thursday (d is the END of the site\'s 7-day window)', async () => {
    const c = await loggedIn();
    const lastWeek = missionPageHtml().replace('id=10001&d=2461378', 'id=10001&d=2461371');
    routes.push(() => respond(missionPageHtml()), () => respond(lastWeek));
    // Ask with the Friday (what the UI sends) — must still request the Thursday.
    const html = await c.getMissionPageHtml(10001, 2461372);
    expect(html).toBe(lastWeek);
    expect(calls[2]?.url).toBe(`${BASE}/mobile/getMissionPage.php?id=10001&daily=false&desktop=true&d=2461378`);
    expect(previousWeekLinkJdn(html)).toBe(2461371);
  });

  test('getMissionPageHtml rejects a week the site cannot serve (misaligned window / future week)', async () => {
    const c = await loggedIn();
    const stub = missionPageHtml().replace('id=10001&d=2461378', 'id=10001&d=2461375');
    routes.push(() => respond(missionPageHtml()), () => respond(stub));
    await expect(c.getMissionPageHtml(10001, 2461386)).rejects.toBeInstanceOf(WeekMismatchError);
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

const CF_CHALLENGE_HTML =
  '<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><div id="challenge-error-text">Enable JavaScript and cookies to continue</div><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';

describe('relay mode (encrypted envelope)', () => {
  const OTHER_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  let relay: FakeRelay;
  beforeEach(() => {
    relay = createFakeRelay({ site: siteFetch });
    vi.stubGlobal('fetch', relay.fetch);
  });
  const relayClient = (key: string | CryptoKey = FAKE_RELAY_KEY, url = FAKE_RELAY_URL): TzivosHashemClient =>
    new TzivosHashemClient({ writeDelayMs: 0, relay: { url, key } });

  test('reaches the site through the envelope; site Origin/Referer inside; nothing secret outside', async () => {
    routes.push(loginOk, () => respond(missionPageHtml()));
    const c = relayClient(FAKE_RELAY_KEY, `${FAKE_RELAY_URL}/`); // trailing slash tolerated
    await c.login('parent@example.com', 'hunter2');
    await c.getMissionPageHtml(10001);
    // What went over the wire: one endpoint, octet-stream, no key / cookie / path.
    expect(relay.outer.map((o) => o.url)).toEqual([`${FAKE_RELAY_URL}/v1/relay`, `${FAKE_RELAY_URL}/v1/relay`]);
    for (const o of relay.outer) {
      expect(o.headers['content-type']).toBe('application/octet-stream');
      expect(Object.keys(o.headers).sort()).toEqual(['content-type']);
    }
    // What the relay opened and forwarded.
    expect(relay.forwarded[0]).toMatchObject({ method: 'POST', path: '/mobile/reg/ajax/auth.php' });
    expect(relay.forwarded[0]?.headers['origin']).toBe(BASE);
    expect(relay.forwarded[0]?.headers['referer']).toBe(`${BASE}/mobile/reg/`);
    expect(relay.forwarded[0]?.headers['x-requested-with']).toBe('XMLHttpRequest');
    expect(relay.forwarded[1]?.path).toBe('/mobile/getMissionPage.php?id=10001&daily=false&desktop=true');
    expect(relay.forwarded[1]?.headers['referer']).toBe(`${BASE}/mobile/missionsNew.html?id=10001`);
    expect(calls[1]?.headers['cookie']).toContain(`PHPSESSID=${SID}`);
    expect(new URLSearchParams(calls[0]?.body)).toEqual(new URLSearchParams({ username: 'parent@example.com', password: 'hunter2' }));
    expect(c.printUrl(10001)).toMatch(new RegExp(`^${BASE}/mission_report/`));
  });

  test('accepts an imported CryptoKey', async () => {
    routes.push(loginOk);
    await relayClient(await importRelayKey(FAKE_RELAY_KEY)).login('parent@example.com', 'pw');
    expect(relay.forwarded).toHaveLength(1);
  });

  test('every Set-Cookie survives into the cookie jar', async () => {
    routes.push(
      () => respond(ADMIN_KEY, { setCookie: [`PHPSESSID=${SID}; path=/`, 'lang=en; path=/', 'admin=from-server; path=/'] }),
      () => respond(JSON.stringify(childrenSample())),
    );
    const c = relayClient();
    await c.login('parent@example.com', 'pw');
    expect(c.adminKey).toBe('from-server');
    await c.getChildren();
    const cookie = calls[1]?.headers['cookie'] ?? '';
    expect(cookie).toContain(`PHPSESSID=${SID}`);
    expect(cookie).toContain('lang=en');
    expect(cookie).toContain('admin=from-server');
  });

  test('a login rejection (200 "0") through the relay is still a plain AuthError (HTTP 200)', async () => {
    routes.push(() => respond('0'));
    const err = await relayClient().login('parent@example.com', 'pw').catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(RelayError);
    expect((err as Error).message).toBe('Login failed (HTTP 200)');
  });

  test('403 with cf-mitigated inside the envelope → SiteBlockedError', async () => {
    routes.push(() => respond('', { status: 403, headers: { 'cf-mitigated': 'challenge', 'cf-ray': 'abc-IAD' } }));
    const err = await relayClient().login('parent@example.com', 'pw').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteBlockedError);
    expect((err as Error).message).toContain('cf-ray: abc-IAD');
  });

  test('a wrong key on the Worker side → unauthorized from the relay → RelayError (site never called)', async () => {
    const err = await relayClient(OTHER_KEY).login('parent@example.com', 'pw').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RelayError);
    expect(err).toMatchObject({ code: 'unauthorized', status: 401 });
    expect(calls).toHaveLength(0);
    expect((err as Error).message).not.toContain(OTHER_KEY);
  });

  test('X-Relay-Error: unauthorized → RelayError, not a "Login failed (HTTP 2xx)" rejection', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"error":"unauthorized"}', { status: 401, headers: { 'X-Relay-Error': 'unauthorized' } }));
    const err = await relayClient().login('parent@example.com', 'pw').catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'unauthorized' });
    expect((err as Error).message).not.toMatch(/HTTP 2\d\d/);
  });

  test('a non-200 or non-octet-stream reply without X-Relay-Error → http_<status>', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>Service Unavailable</html>', { status: 503, headers: { 'Content-Type': 'text/html' } }));
    await expect(relayClient().login('parent@example.com', 'pw')).rejects.toMatchObject({ code: 'http_503' });
    vi.stubGlobal('fetch', async () => new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } }));
    await expect(relayClient().login('parent@example.com', 'pw')).rejects.toMatchObject({ code: 'http_200' });
  });

  test('a tampered reply → RelayError bad_response', async () => {
    routes.push(loginOk);
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const res = await relay.fetch(input, init);
      const bytes = new Uint8Array(await res.arrayBuffer());
      bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
      return new Response(bytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    });
    await expect(relayClient().login('parent@example.com', 'pw')).rejects.toMatchObject({ code: 'bad_response' });
  });

  test('relay cannot be reached (fetch throws) → RelayError unreachable', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    await expect(relayClient().login('parent@example.com', 'pw')).rejects.toMatchObject({ code: 'unreachable' });
  });

  test('relay errors on a read are not retried by re-logging in', async () => {
    routes.push(loginOk);
    const c = new TzivosHashemClient({ writeDelayMs: 0, relay: { url: FAKE_RELAY_URL, key: FAKE_RELAY_KEY } }); // remembers credentials
    await c.login('parent@example.com', 'pw');
    let n = 0;
    vi.stubGlobal('fetch', async () => {
      n++;
      return new Response('{"error":"upstream_timeout"}', { status: 504, headers: { 'X-Relay-Error': 'upstream_timeout' } });
    });
    await expect(c.getChildren()).rejects.toMatchObject({ code: 'upstream_timeout' });
    expect(n).toBe(1);
    vi.stubGlobal('fetch', async () => {
      n++;
      return new Response('{"error":"busy"}', { status: 503, headers: { 'X-Relay-Error': 'busy' } });
    });
    await expect(c.getMissionPageHtml(10001)).rejects.toMatchObject({ code: 'busy', status: 503 });
    expect(n).toBe(2);
  });

  test('the key is never logged', async () => {
    const lines: string[] = [];
    routes.push(loginOk);
    const c = new TzivosHashemClient({ writeDelayMs: 0, log: (m) => lines.push(m), relay: { url: FAKE_RELAY_URL, key: FAKE_RELAY_KEY } });
    await c.login('parent@example.com', 'pw');
    expect(lines.join('\n')).not.toContain(FAKE_RELAY_KEY);
    expect(lines.join('\n')).toContain('(via relay)');
  });

  test.each([
    'http://th-relay.example.com',
    'https://th-relay.example.com/forward',
    'https://th-relay.example.com/?x=1',
    'https://th-relay.example.com?',
    'https://user:pw@th-relay.example.com',
    'not a url',
    '',
  ])('invalid relay URL %j → RelayError misconfigured at construction', (url) => {
    expect(() => relayClient(FAKE_RELAY_KEY, url)).toThrow(RelayError);
    expect(() => normalizeRelayUrl(url)).toThrow(/misconfigured/);
  });

  test('an empty or invalid key → misconfigured (no request sent)', async () => {
    expect(() => relayClient('')).toThrow(RelayError);
    await expect(relayClient('too-short').login('a@b.c', 'pw')).rejects.toMatchObject({ code: 'misconfigured' });
    expect(relay.outer).toHaveLength(0);
  });
});

describe('direct mode', () => {
  test('unchanged: site URL, no relay call', async () => {
    await loggedIn();
    expect(calls[0]?.url).toBe(`${BASE}/mobile/reg/ajax/auth.php`);
    expect(calls[0]?.headers['origin']).toBe(BASE);
  });
});

describe('Cloudflare blocks', () => {
  test('403 with cf-mitigated → SiteBlockedError with status, cf-mitigated and cf-ray, no secrets or body', async () => {
    routes.push(() => respond('<html>secret-ish body</html>', { status: 403, headers: { 'cf-mitigated': 'challenge', 'cf-ray': '8f1e2d3c4b5a6978-IAD', 'content-type': 'text/html' } }));
    const err = await client().login('parent@example.com', 'hunter2&x=1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteBlockedError);
    expect(err).toBeInstanceOf(AuthError);
    const msg = (err as Error).message;
    expect(msg).toContain('403');
    expect(msg).toContain('cf-mitigated: challenge');
    expect(msg).toContain('8f1e2d3c4b5a6978-IAD');
    expect(msg).not.toMatch(/hunter2|parent@example|secret-ish|PHPSESSID/);
  });

  test('a Cloudflare challenge page (403 text/html, no cf-mitigated) → SiteBlockedError', async () => {
    routes.push(() => respond(CF_CHALLENGE_HTML, { status: 403, headers: { 'content-type': 'text/html; charset=UTF-8', 'cf-ray': 'abc123' } }));
    const err = await client().login('parent@example.com', 'pw').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteBlockedError);
    expect((err as Error).message).not.toContain('Just a moment');
  });

  test('a Cloudflare 1020 error page (403) → SiteBlockedError', async () => {
    routes.push(() => respond('<html><title>Access denied | tzivoshashem.com used Cloudflare to restrict access</title><span class="cf-error-code">1020</span></html>', { status: 403, headers: { 'content-type': 'text/html' } }));
    await expect(client().login('parent@example.com', 'pw')).rejects.toBeInstanceOf(SiteBlockedError);
  });

  test('a plain 403 from the site itself stays a generic AuthError', async () => {
    routes.push(() => respond('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } }));
    const err = await client().login('parent@example.com', 'pw').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthError);
    expect(err).not.toBeInstanceOf(SiteBlockedError);
    expect((err as Error).message).toBe('Login failed (HTTP 403)');
  });

  test('a block on a read is not retried by re-logging in', async () => {
    const c = await loggedIn();
    routes.push(() => respond(CF_CHALLENGE_HTML, { status: 403, headers: { 'content-type': 'text/html' } }));
    await expect(c.getMissionPageHtml(10001)).rejects.toBeInstanceOf(SiteBlockedError);
    expect(calls).toHaveLength(2);
  });

  test('a block on a write surfaces as SiteBlockedError; updateMedalsRanks stays best-effort', async () => {
    const c = await loggedIn();
    const blocked = (): Response => respond('', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    routes.push(blocked, blocked);
    await expect(c.addDailyMark(10001, 3, 2461378)).rejects.toBeInstanceOf(SiteBlockedError);
    await expect(c.updateMedalsRanks(10001)).resolves.toEqual({});
  });

  test('a login rejection (200 "0") is still a plain AuthError with HTTP 200', async () => {
    routes.push(() => respond('0'));
    const err = await client().login('parent@example.com', 'pw').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthError);
    expect(err).not.toBeInstanceOf(SiteBlockedError);
    expect((err as Error).message).toBe('Login failed (HTTP 200)');
  });
});

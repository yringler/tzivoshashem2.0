import { afterEach, describe, expect, test, vi } from 'vitest';
import { loggedInClient, parseArgs, parseIntArg, parseWeekArg, todayJdn, UsageError } from './shared.js';

describe('parseArgs', () => {
  const spec = { string: ['week', 'out'], boolean: ['dry-run', 'yes'], alias: { o: 'out', y: 'yes' } } as const;

  test('positionals, --opt value, --opt=value, flags, aliases', () => {
    const p = parseArgs(['10001', '--week', '2461381', 'x', '--out=dir/', '--dry-run', '-y'], spec);
    expect(p.positionals).toEqual(['10001', 'x']);
    expect(p.options).toEqual({ week: '2461381', out: 'dir/' });
    expect(p.flags).toEqual({ 'dry-run': true, yes: true });
  });

  test('flags default to false; absent options are undefined', () => {
    const p = parseArgs([], spec);
    expect(p.flags).toEqual({ 'dry-run': false, yes: false });
    expect(p.options.week).toBeUndefined();
  });

  test('last value wins; -o alias takes a value; -- ends options', () => {
    const p = parseArgs(['-o', 'a', '--out', 'b', '--', '--dry-run', '-y'], spec);
    expect(p.options.out).toBe('b');
    expect(p.positionals).toEqual(['--dry-run', '-y']);
    expect(p.flags['dry-run']).toBe(false);
  });

  test('negative-looking numbers that are not single-letter aliases are positionals', () => {
    expect(parseArgs(['-12'], spec).positionals).toEqual(['-12']);
  });

  test('errors: unknown option, unknown alias, missing value, value on a flag', () => {
    expect(() => parseArgs(['--dryrun'], spec)).toThrow(UsageError);
    expect(() => parseArgs(['-z'], spec)).toThrow(/Unknown option -z/);
    expect(() => parseArgs(['--week'], spec)).toThrow(/needs a value/);
    expect(() => parseArgs(['--week', '--yes'], spec)).toThrow(/needs a value/);
    expect(() => parseArgs(['--yes=1'], spec)).toThrow(/does not take a value/);
  });

  test('--opt= with explicit empty value is allowed', () => {
    expect(parseArgs(['--week='], spec).options.week).toBe('');
  });
});

describe('parseWeekArg', () => {
  test('undefined → current week', () => expect(parseWeekArg(undefined)).toBeUndefined());
  test('JDN', () => expect(parseWeekArg('2461381')).toBe(2461381));
  test('yyyy-mm-dd', () => {
    expect(parseWeekArg('2026-12-06')).toBe(2461381);
    expect(parseWeekArg(' 2026-12-04 ')).toBe(2461379);
  });
  test.each(['2026-02-30', '2026-13-01', '26-12-06', 'last', '246138', '99999999', ''])('rejects %j', (v) => {
    expect(() => parseWeekArg(v)).toThrow(UsageError);
  });
});

describe('parseIntArg', () => {
  test('ok and range', () => {
    expect(parseIntArg('12', '--value', { min: 0, max: 999 })).toBe(12);
    expect(() => parseIntArg('1000', '--value', { max: 999 })).toThrow(/≤ 999/);
    expect(() => parseIntArg('-1', '--value')).toThrow(UsageError);
    expect(() => parseIntArg('1.5', '--value')).toThrow(UsageError);
    expect(() => parseIntArg('abc', '--day')).toThrow(/--day/);
  });
});

describe('todayJdn', () => {
  test('local calendar date', () => {
    expect(todayJdn(new Date(2026, 11, 6, 23, 30))).toBe(2461381);
    expect(todayJdn(new Date(2026, 11, 7, 0, 5))).toBe(2461382);
  });
});

describe('loggedInClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test('requires TH_USER / TH_PASS', async () => {
    vi.stubEnv('TH_USER', '');
    vi.stubEnv('TH_PASS', 'x');
    await expect(loggedInClient()).rejects.toThrow(/Missing TH_USER/);
  });

  test('logs in with env creds; TH_DEBUG logs are redacted and go to stderr', async () => {
    const key = btoa(`100001:${'a'.repeat(64)}`);
    vi.stubEnv('TH_USER', 'parent');
    vi.stubEnv('TH_PASS', 'secret-pass');
    vi.stubEnv('TH_DEBUG', '1');
    const fetchMock = vi.fn(async () =>
      new Response(key, { headers: [['set-cookie', 'PHPSESSID=deadbeefdeadbeef; path=/']] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const c = await loggedInClient();
    expect(c.familyId).toBe(100001);
    expect(fetchMock).toHaveBeenCalledOnce();
    const out = err.mock.calls.flat().join('\n');
    expect(out).toContain('[th] POST /mobile/reg/ajax/auth.php');
    expect(out).not.toContain('secret-pass');
    expect(out).not.toContain('deadbeef');
    expect(out).not.toContain(key);
    expect(log).not.toHaveBeenCalled();
  });

  test('silent without TH_DEBUG', async () => {
    vi.stubEnv('TH_USER', 'parent');
    vi.stubEnv('TH_PASS', 'p');
    vi.stubEnv('TH_DEBUG', '');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(btoa('1:ab'), { headers: [['set-cookie', 'PHPSESSID=s']] })));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await loggedInClient();
    expect(err).not.toHaveBeenCalled();
  });
});

/**
 * Helpers shared by every `th` command. No third-party deps.
 *
 * Exports: parseArgs, parseWeekArg, parseIntArg, parseChildId, loggedInClient, requireOwnChild, todayJdn,
 * debugLog, UsageError, usageFail.
 */
import { TzivosHashemClient, redact } from '../core/client.js';
import { jdnFromDate, jdnFromYmd, dateFromJdn } from '../core/jdn.js';
import type { ChildId, Jdn } from '../core/types.js';
import { requireEnv } from './env.js';

/** Bad command-line input. Commands should print `.message` (+ usage) and return exit code 2. */
export class UsageError extends Error {}

// ───────────────────────── argument parsing ─────────────────────────

export interface ArgSpec<S extends string, B extends string> {
  /** Options that take a value: `--week 2461379`, `--week=2461379`. */
  string?: readonly S[];
  /** Flags: `--dry-run`. `--no-x` is NOT supported (keep it boring). */
  boolean?: readonly B[];
  /** Short aliases, e.g. `{ o: 'out' }` → `-o out/`. */
  alias?: Readonly<Record<string, S | B>>;
}

export interface ParsedArgs<S extends string, B extends string> {
  positionals: string[];
  /** Value of each string option given (last one wins). */
  options: Partial<Record<S, string>>;
  /** Every boolean flag, false when absent. */
  flags: Record<B, boolean>;
}

/**
 * Tiny argv parser. Unknown `--options` throw UsageError (typos must not silently become writes).
 * Everything after a bare `--` is positional.
 */
export function parseArgs<S extends string = never, B extends string = never>(
  argv: readonly string[],
  spec: ArgSpec<S, B> = {},
): ParsedArgs<S, B> {
  const strings = new Set<string>(spec.string ?? []);
  const booleans = new Set<string>(spec.boolean ?? []);
  const alias: Readonly<Record<string, string>> = spec.alias ?? {};
  const positionals: string[] = [];
  const options: Partial<Record<S, string>> = {};
  const flags = Object.fromEntries((spec.boolean ?? []).map((b) => [b, false])) as Record<B, boolean>;

  const isString = (k: string): k is S => strings.has(k);
  const isBoolean = (k: string): k is B => booleans.has(k);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    let name: string;
    let inline: string | undefined;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      inline = eq === -1 ? undefined : arg.slice(eq + 1);
    } else if (/^-[A-Za-z]$/.test(arg)) {
      const full = alias[arg.slice(1)];
      if (full === undefined) throw new UsageError(`Unknown option ${arg}`);
      name = full;
    } else {
      positionals.push(arg);
      continue;
    }

    if (isBoolean(name)) {
      if (inline !== undefined) throw new UsageError(`--${name} does not take a value`);
      flags[name] = true;
    } else if (isString(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined || (inline === undefined && value.startsWith('--'))) {
        throw new UsageError(`--${name} needs a value`);
      }
      options[name] = value;
    } else {
      throw new UsageError(`Unknown option --${name}`);
    }
  }
  return { positionals, options, flags };
}

/** Parse a non-negative integer argument, or throw UsageError naming the option. */
export function parseIntArg(value: string, what: string, range?: { min?: number; max?: number }): number {
  if (!/^\d+$/.test(value.trim())) throw new UsageError(`${what} must be a non-negative integer (got "${value}")`);
  const n = Number(value);
  if (range?.min !== undefined && n < range.min) throw new UsageError(`${what} must be ≥ ${range.min}`);
  if (range?.max !== undefined && n > range.max) throw new UsageError(`${what} must be ≤ ${range.max}`);
  return n;
}

export function parseChildId(value: string | undefined): ChildId {
  if (value === undefined) throw new UsageError('Missing <childId> (see `th children`)');
  return parseIntArg(value, 'childId', { min: 1 });
}

/** Plausible JDN window for this site (1990 … 2100) — catches typos like 246138. */
const JDN_MIN = jdnFromYmd(1990, 1, 1);
const JDN_MAX = jdnFromYmd(2100, 1, 1);

/**
 * `--week` value → a JDN inside the target week (the site accepts any day of the week as `d`).
 * Accepts a raw JDN (`2461381`) or a calendar date (`2026-12-06`). `undefined` → `undefined` (current week).
 */
export function parseWeekArg(value: string | undefined): Jdn | undefined {
  if (value === undefined) return undefined;
  const v = value.trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (ymd) {
    const [y, m, d] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
    const jdn = jdnFromYmd(y, m, d);
    const back = dateFromJdn(jdn);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() + 1 !== m || back.getUTCDate() !== d) {
      throw new UsageError(`--week: invalid date "${value}"`);
    }
    return jdn;
  }
  if (/^\d+$/.test(v)) {
    const jdn = Number(v);
    if (jdn < JDN_MIN || jdn > JDN_MAX) throw new UsageError(`--week: ${v} is not a plausible JDN (expected ~${jdnFromDate(new Date())})`);
    return jdn;
  }
  throw new UsageError(`--week must be a JDN or yyyy-mm-dd (got "${value}")`);
}

// ───────────────────────── time ─────────────────────────

/** JDN of the *local* calendar date (the family's time zone is the machine's). */
export function todayJdn(now: Date = new Date()): Jdn {
  return jdnFromDate(now);
}

// ───────────────────────── logging / client ─────────────────────────

/** True when TH_DEBUG is set to anything but "" / "0". */
export function debugEnabled(): boolean {
  const v = process.env['TH_DEBUG'];
  return v !== undefined && v !== '' && v !== '0';
}

/** Redacted debug line to stderr (no-op unless TH_DEBUG). Never pass raw HTML here. */
export function debugLog(msg: string): void {
  if (debugEnabled()) console.error(`[th] ${redact(msg)}`);
}

/** A client logged in with TH_USER / TH_PASS (env or .env). Logs (redacted) to stderr when TH_DEBUG is set. */
export async function loggedInClient(opts: { writeDelayMs?: number } = {}): Promise<TzivosHashemClient> {
  const user = requireEnv('TH_USER');
  const pass = requireEnv('TH_PASS');
  const client = new TzivosHashemClient({ writeDelayMs: opts.writeDelayMs ?? 250, log: debugLog });
  await client.login(user, pass);
  debugLog(`logged in (family ${client.familyId ?? '?'})`);
  return client;
}

/**
 * Guard: refuse to touch a child that is not on this account (the site may not enforce it).
 * Returns the child's display name.
 */
export async function requireOwnChild(client: TzivosHashemClient, childId: ChildId): Promise<string> {
  const { children } = await client.getChildren();
  const child = Object.values(children).find((c) => Number(c.user_id) === childId);
  if (!child) {
    const ids = Object.values(children).map((c) => c.user_id).join(', ');
    throw new UsageError(`Child ${childId} is not on this account (yours: ${ids || 'none'}; see \`th children\`)`);
  }
  return `${child.first} ${child.last}`.trim();
}

/** Standard handling for UsageError inside a command's run(): print and return exit code 2. */
export function usageFail(e: UsageError, usage: string): number {
  console.error(`error: ${e.message}\nusage: ${usage}`);
  return 2;
}

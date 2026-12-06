/** "Today" for the never-write-future-days rule. */
import { jdnFromYmd } from '@th/core/jdn';
import type { Jdn } from '@th/core/types';

/** "today" as a JDN in the family's time zone. */
export function todayJdnIn(tz: string, now: Date): Jdn {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error('date formatting failed');
  return jdnFromYmd(Number(m[1]), Number(m[2]), Number(m[3]));
}

export const CLIENT_DATE_HEADER = 'X-Client-Date';
export const CLIENT_TZ_HEADER = 'X-Client-TZ';
export const DEFAULT_TIMEZONE = 'America/New_York';

export interface ResolvedToday {
  todayJdn: Jdn;
  /** client = X-Client-Date accepted; timezone = computed from X-Client-TZ; server_default = the TIMEZONE var. */
  source: 'client' | 'timezone' | 'server_default';
}

const tzValidity = new Map<string, boolean>();

/** Whether Intl accepts this IANA zone (cached per isolate; bounded input length). */
export function isValidTimeZone(tz: string): boolean {
  if (tz.length === 0 || tz.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) return false;
  const known = tzValidity.get(tz);
  if (known !== undefined) return known;
  let ok: boolean;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    ok = true;
  } catch {
    ok = false;
  }
  if (tzValidity.size < 1000) tzValidity.set(tz, ok);
  return ok;
}

/** "YYYY-MM-DD" that is a real calendar date → JDN, else null. */
export function jdnFromIsoDate(s: string): Jdn | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return jdnFromYmd(y, mo, d);
}

/**
 * "Today" for one request from the client's X-Client-Date / X-Client-TZ headers, within limits
 * (docs/KIDS_APP_PLAN.md §2.4): a client can move "today" by at most one day from the true date somewhere on Earth.
 */
export function resolveToday(headers: Headers, env: { TIMEZONE?: string }, now: Date): ResolvedToday {
  const tzRaw = headers.get(CLIENT_TZ_HEADER)?.trim() ?? '';
  const tz = tzRaw !== '' && isValidTimeZone(tzRaw) ? tzRaw : null;
  const clientJdn = jdnFromIsoDate(headers.get(CLIENT_DATE_HEADER)?.trim() ?? '');
  if (tz !== null) {
    const tzJdn = todayJdnIn(tz, now);
    return { todayJdn: tzJdn, source: clientJdn === tzJdn ? 'client' : 'timezone' };
  }
  const utcJdn = todayJdnIn('UTC', now);
  if (clientJdn !== null && clientJdn >= utcJdn - 1 && clientJdn <= utcJdn + 1) return { todayJdn: clientJdn, source: 'client' };
  return { todayJdn: todayJdnIn(env.TIMEZONE || DEFAULT_TIMEZONE, now), source: 'server_default' };
}

/**
 * The UI's clock. Under the demo server, /api/me sends `demo.nowIso` and every "now" is shifted by a fixed
 * offset from it, so the whole UI (Shabbos lock, take-back windows, today) runs on the fake clock.
 */
import { jdnFromYmd } from '@th/core/jdn';
import type { IsoDate, Jdn } from './contract.js';

let offsetMs = 0;

/** Use a fixed "now" (MeResponse.demo.nowIso). The clock keeps running from there. */
export function setDemoNow(nowIso: string, realNow: number = Date.now()): void {
  const t = Date.parse(nowIso);
  if (Number.isFinite(t)) offsetMs = t - realNow;
}

export function now(): number {
  return Date.now() + offsetMs;
}

export function nowDate(): Date {
  return new Date(now());
}

/** The device's IANA time zone ('' when the browser does not say). */
export function deviceTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    return '';
  }
}

export interface Ymd {
  y: number;
  m: number;
  d: number;
}

/** Calendar date of `t` in `timeZone` (device-local when omitted or invalid). */
export function ymdIn(t: number, timeZone?: string): Ymd {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(t));
      const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
      const ymd = { y: get('year'), m: get('month'), d: get('day') };
      if (Number.isFinite(ymd.y) && Number.isFinite(ymd.m) && Number.isFinite(ymd.d)) return ymd;
    } catch {
      /* invalid zone: device-local below */
    }
  }
  const d = new Date(t);
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function isoFromYmd({ y, m, d }: Ymd): IsoDate {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** Device-local calendar date as "YYYY-MM-DD" (sent as X-Client-Date). */
export function localIsoDate(t: number = now()): IsoDate {
  return isoFromYmd(ymdIn(t));
}

/** Device-local calendar date as a JDN (only a placeholder until the server reports `today`). */
export function localJdn(t: number = now()): Jdn {
  const { y, m, d } = ymdIn(t);
  return jdnFromYmd(y, m, d);
}

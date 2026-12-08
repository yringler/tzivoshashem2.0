/**
 * A fake tzivoshashem.com that KEEPS writes (kids Worker tests + the kids demo server). Wraps createFakeSite for
 * accounts, sessions and getChildren, and builds the mission page for any requested week from the sample:
 *
 *   1. shiftWeekHtml     moves every JDN in the sample page by a whole number of weeks
 *   2. materialiseDays   turns future cells on days <= today into box cells (and later days into future cells)
 *   3. applyState        sets the stored marks (checked boxes, number values)
 *
 * All three go through node-html-parser, so the result is read back by the real parser.
 * Delete functions (delete_daily_task_mark2, delete_task_mark) untick a box; they are recorded in `writes` and `deletes`.
 */
import { parse, type HTMLElement } from 'node-html-parser';
import { dateFromJdn, weekStartFriday } from '@th/core/jdn';
import type { ChildId, Jdn, UpdateMedalsRanksResponse } from '@th/core/types';
import { createFakeSite, type FakeSite, type FakeSiteOptions } from './fakeSite.js';

/** Week start of the redacted sample page (Friday 2026-12-04). */
const SAMPLE_PAGE_WEEK_START: Jdn = 2461379;

export interface StatefulFakeSiteOptions extends Omit<FakeSiteOptions, 'missionHtml'> {
  /** The sample mission page (its week starts on SAMPLE_PAGE_WEEK_START). */
  sampleHtml: string;
  /** The site's "today" (decides the current week and which days are materialised). */
  todayJdn: () => Jdn;
  /** Refuse (return false for) writes to days before the current week. */
  closedPastWeeks?: boolean;
  /** Delay per request, ms. */
  latencyMs?: number;
  /** Probability that a write returns false. */
  failRate?: number;
  random?: () => number;
  /** Every n-th updateMedalsRanks call that follows writes reports a medal (default 10; 0 = never). */
  medalEvery?: number;
  /** Every n-th such call reports a promotion (default 0 = never). */
  rankEvery?: number;
  /** Writes return OK but are not kept (exercises the "unverified" path). */
  dropWrites?: boolean;
}

export type MarkState = Map<string, true | number>;

export interface WriteCall {
  fn: string;
  childId: ChildId;
  taskId: number;
  jdn: Jdn;
  value?: number;
  ok: boolean;
}

export interface StatefulFakeSite extends FakeSite {
  /** childId → "taskId:jdn" → true (checked) or a number. */
  state: Map<ChildId, MarkState>;
  writes: WriteCall[];
  deletes: string[];
  medalsCalls: ChildId[];
  options: StatefulFakeSiteOptions;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const dataDateOf = (jdn: Jdn): string => dateFromJdn(jdn).toISOString().slice(2, 10);

const parseHtml = (html: string): HTMLElement => parse(html, { comment: false });

function shiftIds(value: string, delta: number, jdnIndex: number): string {
  const parts = value.split(':');
  const n = Number(parts[jdnIndex]);
  if (parts[jdnIndex] === undefined || !Number.isInteger(n) || n === 0) return value;
  parts[jdnIndex] = String(n + delta);
  return parts.join(':');
}

/** Moves every day id in the page by `deltaDays` (a multiple of 7). */
export function shiftWeekHtml(html: string, deltaDays: number): string {
  if (deltaDays === 0) return html;
  const root = parseHtml(html);
  for (const el of root.querySelectorAll('span.dMarkID')) el.setAttribute('id', shiftIds(el.getAttribute('id') ?? '', deltaDays, 1));
  for (const el of root.querySelectorAll('input.textInput')) el.setAttribute('id', shiftIds(el.getAttribute('id') ?? '', deltaDays, 1));
  for (const el of root.querySelectorAll('input.box-check')) el.setAttribute('value', shiftIds(el.getAttribute('value') ?? '', deltaDays, 1));
  for (const el of root.querySelectorAll('li.task')) {
    const d = el.getAttribute('data');
    const m = d ? /^(\d+):(\d+)$/.exec(d) : null;
    if (m) el.setAttribute('data', `${Number(m[1]) + deltaDays}:${Number(m[2]) + deltaDays}`);
  }
  const prev = root.querySelector('#previous');
  const href = prev?.getAttribute('href');
  if (prev && href) prev.setAttribute('href', href.replace(/([?&]d=)(\d+)/, (_, p: string, n: string) => `${p}${Number(n) + deltaDays}`));
  for (const el of root.querySelectorAll('[data-date]')) {
    const dd = /^(\d{2})-(\d{2})-(\d{2})$/.exec(el.getAttribute('data-date') ?? '');
    if (!dd) continue;
    const jdn = Math.floor(Date.UTC(2000 + Number(dd[1]), Number(dd[2]) - 1, Number(dd[3])) / 86_400_000) + 2_440_588;
    el.setAttribute('data-date', dataDateOf(jdn + deltaDays));
  }
  // The week's date label ("Dec 4 - Dec 10 / כ״ד כסלו - ל׳ כסלו"): shift the English dates and drop the Hebrew half
  // (computing Hebrew dates needs a calendar library this fake does not carry).
  const year = new Date().getUTCFullYear();
  for (const el of root.querySelectorAll('.slick-slider .date')) {
    const english = el.text.split('/')[0]?.trim() ?? '';
    const shifted = english.replace(/\b([A-Z][a-z]{2}) (\d{1,2})\b/g, (whole, mon: string, day: string) => {
      const t = Date.parse(`${mon} ${day}, ${year} 12:00 UTC`);
      if (!Number.isFinite(t)) return whole;
      return SHORT_DATE.format(new Date(t + deltaDays * 86_400_000));
    });
    if (shifted) el.set_content(shifted);
  }
  return root.toString();
}

const SHORT_DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const LETTERS = ['F', 'S', 'S', 'M', 'T', 'W', 'T'] as const;

/** Box cells on days <= today, future cells after it (number rows are left alone: the site shows them every day). */
export function materialiseDays(html: string, weekStartJdn: Jdn, todayJdn: Jdn): string {
  const root = parseHtml(html);
  for (const li of root.querySelectorAll('li.task')) {
    if (!li.classList.contains('daily')) continue;
    const anyMark = li.querySelector('span.dMarkID')?.getAttribute('id');
    const taskId = anyMark ? Number(anyMark.split(':')[0]) : NaN;
    if (!Number.isInteger(taskId) || taskId <= 0) continue;
    li.querySelectorAll('.dailyBoxes > table td').forEach((td, i) => {
      const jdn = weekStartJdn + i;
      const dMark = td.querySelector('span.dMark');
      if (!dMark || td.querySelector('input.textInput') || td.querySelector('.unavilable-box, .unavailable-box')) return;
      const hasBox = td.querySelector('span.dMarkID') !== null;
      if (!hasBox && jdn <= todayJdn) dMark.set_content(`<span class='dMarkID' id='${taskId}:${jdn}:0'></span><span class='unchecked'></span>`);
      else if (hasBox && jdn > todayJdn) dMark.set_content(`<span class='unchecked' style='padding-top: 2px;'>${LETTERS[i] ?? ''}</span>`);
    });
  }
  return root.toString();
}

/** Writes the stored marks into the page (checked boxes, number values). */
export function applyState(html: string, state: MarkState): string {
  if (state.size === 0) return html;
  const root = parseHtml(html);
  for (const el of root.querySelectorAll('span.dMarkID')) {
    const [t, d] = (el.getAttribute('id') ?? '').split(':');
    if (state.get(`${t}:${d}`) !== true) continue;
    el.setAttribute('id', `${t}:${d}:1`);
    el.parentNode?.querySelector('span.unchecked')?.setAttribute('class', 'checked');
  }
  for (const el of root.querySelectorAll('input.box-check')) {
    const [t, d] = (el.getAttribute('value') ?? '').split(':');
    if (state.get(`${t}:${d}`) === true) el.setAttribute('checked', 'checked');
  }
  for (const el of root.querySelectorAll('input.textInput')) {
    const v = state.get(el.getAttribute('id') ?? '');
    if (typeof v === 'number') el.setAttribute('value', String(v));
  }
  return root.toString();
}

export function createStatefulFakeSite(opts: StatefulFakeSiteOptions): StatefulFakeSite {
  const inner = createFakeSite({ ...opts, missionHtml: opts.sampleHtml });
  const state = new Map<ChildId, MarkState>();
  const writes: WriteCall[] = [];
  const deletes: string[] = [];
  const medalsCalls: ChildId[] = [];
  const pageCache = new Map<string, string>();
  let writesSinceMedals = 0;
  let medalsWithWrites = 0;
  const random = opts.random ?? Math.random;

  const stateOf = (childId: ChildId): MarkState => {
    let s = state.get(childId);
    if (!s) state.set(childId, (s = new Map()));
    return s;
  };

  function pageFor(childId: ChildId, weekStart: Jdn): string {
    const today = opts.todayJdn();
    const key = `${weekStart}:${today}`;
    let base = pageCache.get(key);
    if (base === undefined) {
      base = materialiseDays(shiftWeekHtml(opts.sampleHtml, weekStart - SAMPLE_PAGE_WEEK_START), weekStart, today);
      if (pageCache.size > 20) pageCache.clear();
      pageCache.set(key, base);
    }
    return applyState(base, stateOf(childId));
  }

  function write(fn: string, params: string[]): boolean {
    const [childId, taskId, jdn] = [Number(params[0]), Number(params[1]), Number(params[2])];
    const value = fn === 'add_mark' ? Number(params[3]) : undefined;
    const call: WriteCall = { fn, childId, taskId, jdn, ok: false, ...(value !== undefined ? { value } : {}) };
    writes.push(call);
    if (![childId, taskId, jdn].every((n) => Number.isInteger(n) && n > 0)) return false;
    if (opts.closedPastWeeks && jdn < weekStartFriday(opts.todayJdn())) return false;
    if ((opts.failRate ?? 0) > 0 && random() < (opts.failRate ?? 0)) return false;
    call.ok = true;
    writesSinceMedals++;
    if (opts.dropWrites) return true;
    const s = stateOf(childId);
    if (fn.startsWith('delete_')) s.delete(`${taskId}:${jdn}`);
    else if (value === undefined) s.set(`${taskId}:${jdn}`, true);
    else if (value === 0) s.delete(`${taskId}:${jdn}`);
    else s.set(`${taskId}:${jdn}`, value);
    return true;
  }

  function medals(childId: ChildId): UpdateMedalsRanksResponse {
    medalsCalls.push(childId);
    if (writesSinceMedals === 0) return {};
    writesSinceMedals = 0;
    medalsWithWrites++;
    const out: UpdateMedalsRanksResponse = {};
    const medalEvery = opts.medalEvery ?? 10;
    const rankEvery = opts.rankEvery ?? 0;
    if (medalEvery > 0 && medalsWithWrites % medalEvery === 0) out.medal = { subject_id: 1 };
    if (rankEvery > 0 && medalsWithWrites % rankEvery === 0) out.rank = { rank_ord: 8 };
    return out;
  }

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (opts.latencyMs) await sleep(opts.latencyMs);
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const pending = inner.fetch(input, init); // records the call (with its account) synchronously
    const call = inner.calls.at(-1);
    const res = await pending;
    if (!call || call.account === null || url.pathname === '/mobile/reg/ajax/auth.php') return res;
    switch (url.pathname) {
      case '/mobile/getMissionPage.php': {
        const childId = Number(url.searchParams.get('id'));
        const d = url.searchParams.get('d');
        const weekStart = weekStartFriday(d !== null && /^\d{7}$/.test(d) ? Number(d) : opts.todayJdn());
        return new Response(pageFor(childId, weekStart));
      }
      case '/add_functions.php': {
        const fn = url.searchParams.get('function_name') ?? '';
        const params = (url.searchParams.get('parameters') ?? '').split(',');
        if (fn !== 'add_daily_task_mark2' && fn !== 'add_task_mark' && fn !== 'add_mark') return new Response('false');
        return new Response(write(fn, params) ? '1' : 'false');
      }
      case '/delete_functions.php': {
        deletes.push(url.search);
        const fn = url.searchParams.get('function_name') ?? '';
        const params = (url.searchParams.get('parameters') ?? '').split(',');
        if (fn !== 'delete_daily_task_mark2' && fn !== 'delete_task_mark') return new Response('false');
        return new Response(write(fn, params) ? '1' : 'false');
      }
      case '/ajax/updateMedalsRanks.php': {
        const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
        return new Response(JSON.stringify(medals(Number(form.get('user')))));
      }
      default:
        return res;
    }
  };

  return { ...inner, fetch: fetchImpl, state, writes, deletes, medalsCalls, options: opts };
}

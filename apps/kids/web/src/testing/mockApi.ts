/**
 * Contract-typed in-memory API (test and preview only; never bundled into app.js). It turns a parsed site week
 * (core MissionWeek) into contract KidsWeeks for the three weeks of the window and applies marks (ticks, unticks, raised numbers),
 * the way docs/KIDS_APP_PLAN.md §2.5 describes the real Worker. Used by store tests and scripts/ui-preview.ts.
 */
import { isRangeActive } from '@th/core/sync';
import { weekStartFriday } from '@th/core/jdn';
import type { MissionWeek } from '@th/core/types';
import { ApiError } from '../api.js';
import type { KidsApi } from '../api.js';
import type {
  ChildrenResponse,
  KidChild,
  KidsCell,
  KidsItem,
  KidsWeek,
  KidsWindow,
  MarkResult,
  MarksRequest,
  MarksResponse,
  MeResponse,
  TodayInfo,
  WeekResponse,
} from '../contract.js';
import { computeWindow } from '../model/window.js';

export interface MockOptions {
  todayJdn: number;
  children: KidChild[];
  /** The sample week; shifted to every week of the window. */
  template: MissionWeek;
  /** Child ids whose weeks have no missions. */
  emptyChildren?: number[];
  closedPastWeeks?: boolean;
  /** Probability a write fails (0..1). */
  failRate?: number;
  latencyMs?: number;
  medalEvery?: number;
  signedOut?: boolean;
  connected?: boolean;
  nowIso?: string;
}

type State = Map<string, true | number>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Shift the template to another week; cells are boxes up to today, future after; numbers on every day. */
export function shiftWeek(template: MissionWeek, weekStartJdn: number, todayJdn: number, childId: number): MissionWeek {
  const delta = weekStartJdn - template.weekStartJdn;
  let nextTask = 900_000 + (weekStartJdn % 1000) * 100;
  return {
    ...template,
    childId,
    weekStartJdn,
    previousWeekJdn: weekStartJdn - 1,
    missions: template.missions.map((m) => {
      if (m.kind === 'daily') {
        const taskBase = m.cells.find((c) => c.state === 'box' || c.state === 'number');
        const baseId = taskBase && 'taskId' in taskBase ? taskBase.taskId + delta * 10 : nextTask++;
        const isNumber = m.cells.some((c) => c.state === 'number');
        return {
          ...m,
          cells: m.cells.map((c, i) => {
            const jdn = weekStartJdn + i;
            if (c.state === 'unavailable') return { state: 'unavailable' as const, dayIndex: i, jdn };
            if (isNumber) return { state: 'number' as const, dayIndex: i, jdn, taskId: baseId * 10 + i, value: null };
            if (jdn > todayJdn) return { state: 'future' as const, dayIndex: i, jdn };
            return { state: 'box' as const, dayIndex: i, jdn, taskId: baseId * 10 + i, checked: false };
          }),
        };
      }
      const range = m.activeRange ? { start: m.activeRange.start + delta, end: m.activeRange.end + delta } : null;
      const jdn = m.jdn === template.weekStartJdn + 1 ? weekStartJdn + 1 : Math.min(todayJdn, weekStartJdn + 6);
      if (m.kind === 'weeklyCheckbox') return { ...m, taskId: m.taskId + delta * 10, jdn, activeRange: range, checked: m.disabled ? m.checked : false };
      return { ...m, taskId: m.taskId + delta * 10, jdn, activeRange: range, value: null };
    }),
  };
}

export function toKidsWeek(w: MissionWeek, todayJdn: number, closed: boolean, state: State): KidsWeek {
  const shabbosJdn = w.weekStartJdn + 1;
  const items: KidsItem[] = w.missions.map((m, idx): KidsItem => {
    const sectionIndex = Math.max(0, w.sections.indexOf(m.section));
    const base = { key: m.key || `${sectionIndex}:${idx}`, section: m.section, sectionIndex, name: m.name, description: m.description, mandatory: m.mandatory, campaign: m.campaign };
    if (m.kind === 'daily') {
      const cells = m.cells.map((c): KidsCell => {
        if (c.state === 'box') return { ...c, checked: state.get(`${c.taskId}:${c.jdn}`) === true, writable: !closed && c.jdn <= todayJdn };
        if (c.state === 'number') {
          const v = state.get(`${c.taskId}:${c.jdn}`);
          return { ...c, value: typeof v === 'number' ? v : null, writable: !closed && c.jdn <= todayJdn };
        }
        return c;
      });
      return { ...base, kind: 'daily', role: m.section === 'Report Your Missions Daily' ? 'report' : 'mission', cells };
    }
    const active = m.activeRange ? isRangeActive(m.activeRange, w.weekStartJdn, todayJdn) : true;
    if (m.kind === 'weeklyCheckbox') {
      const readOnly = m.disabled || m.mechunachId != null;
      const placement = readOnly ? 'pesukim' : m.jdn === shabbosJdn ? 'shabbos' : 'week';
      const checked = readOnly ? m.checked : state.get(`${m.taskId}:w`) === true;
      return { ...base, kind: 'weeklyCheckbox', taskId: m.taskId, jdn: m.jdn, placement, activeRange: m.activeRange, active, writable: !closed && !readOnly && active && m.jdn <= todayJdn, checked, readOnly };
    }
    const v = state.get(`${m.taskId}:w`);
    return {
      ...base,
      kind: 'weeklyNumber',
      taskId: m.taskId,
      jdn: m.jdn,
      placement: m.jdn === shabbosJdn ? 'shabbos' : 'week',
      activeRange: m.activeRange,
      active,
      writable: !closed && active && m.jdn <= todayJdn,
      value: typeof v === 'number' ? v : null,
      quota: m.quota,
    };
  });
  return {
    childId: w.childId,
    weekStartJdn: w.weekStartJdn,
    shabbosJdn,
    parsha: w.parsha,
    dateRangeLabel: w.dateRangeLabel,
    sections: w.sections,
    items,
    status: closed ? 'closed' : 'open',
  };
}

export interface MockApi extends KidsApi {
  readonly calls: { marks: MarksRequest[] };
  readonly state: Map<number, State>;
}

export function createMockApi(o: MockOptions): MockApi {
  const state = new Map<number, State>();
  const calls = { marks: [] as MarksRequest[] };
  let flushes = 0;
  const window = (): KidsWindow => computeWindow(o.todayJdn);
  const today = (): TodayInfo => ({ todayJdn: o.todayJdn, source: 'client' });
  const own = (childId: number) => {
    if (!o.children.some((c) => c.id === childId)) throw new ApiError(404, 'not_your_child', 'not your child', null);
  };
  const guard = async () => {
    if (o.latencyMs) await sleep(o.latencyMs);
    if (o.signedOut) throw new ApiError(401, 'signed_out', 'signed out', null);
  };
  const st = (childId: number): State => {
    let s = state.get(childId);
    if (!s) state.set(childId, (s = new Map()));
    return s;
  };
  const closedWeek = (ws: number) => !!o.closedPastWeeks && ws < window().currentWeekStartJdn;
  const week = (childId: number, ws: number): KidsWeek => {
    if (o.emptyChildren?.includes(childId)) return { ...toKidsWeek({ ...shiftWeek(o.template, ws, o.todayJdn, childId), missions: [] }, o.todayJdn, false, st(childId)) };
    return toKidsWeek(shiftWeek(o.template, ws, o.todayJdn, childId), o.todayJdn, closedWeek(ws), st(childId));
  };
  return {
    calls,
    state,
    async me(): Promise<MeResponse> {
      await guard();
      return {
        userId: 'user-1',
        email: 'parent@example.com',
        connected: o.connected ?? true,
        links: { sheetsApp: null, officialSite: 'https://tzivoshashem.com' },
        ...(o.nowIso ? { demo: { nowIso: o.nowIso } } : {}),
      };
    },
    async children(): Promise<ChildrenResponse> {
      await guard();
      return { children: o.children, today: today(), window: window() };
    },
    async week(childId, weekJdn): Promise<WeekResponse> {
      await guard();
      own(childId);
      const ws = weekStartFriday(weekJdn ?? o.todayJdn);
      if (!window().weekStartJdns.includes(ws)) throw new ApiError(403, 'outside_window', 'outside window', null);
      return { week: week(childId, ws), today: today(), window: window() };
    },
    async marks(req): Promise<MarksResponse> {
      await guard();
      own(req.childId);
      calls.marks.push(req);
      const live = week(req.childId, req.weekStartJdn);
      const s = st(req.childId);
      const seen = new Set<string>();
      const results: MarkResult[] = req.marks.map((m) => {
        const dayKey = m.kind === 'dailyCheck' || m.kind === 'dailyNumber' ? m.dayJdn : 'w';
        const k = `${m.taskId}:${dayKey}`;
        if (seen.has(k)) return { clientMarkId: m.clientMarkId, status: 'rejected', reason: 'duplicate' };
        seen.add(k);
        if (live.status === 'closed') return { clientMarkId: m.clientMarkId, status: 'rejected', reason: 'week_closed' };
        if (typeof dayKey === 'number' && dayKey > o.todayJdn) return { clientMarkId: m.clientMarkId, status: 'rejected', reason: 'future' };
        const prev = s.get(k);
        if (m.kind === 'dailyNumber' || m.kind === 'weeklyNumber') {
          if (!Number.isInteger(m.value) || m.value < 1 || m.value > 999) return { clientMarkId: m.clientMarkId, status: 'rejected', reason: 'invalid_value' };
          if (typeof prev === 'number' && prev >= m.value) return { clientMarkId: m.clientMarkId, status: prev === m.value ? 'already' : 'rejected', ...(prev === m.value ? {} : { reason: 'not_higher' as const }) } as MarkResult;
        } else if ((prev === true) === m.checked) return { clientMarkId: m.clientMarkId, status: 'already' };
        if (o.failRate && Math.random() < o.failRate) return { clientMarkId: m.clientMarkId, status: 'failed' };
        if ((m.kind === 'dailyCheck' || m.kind === 'weeklyCheck') && !m.checked) s.delete(k);
        else s.set(k, m.kind === 'dailyNumber' || m.kind === 'weeklyNumber' ? m.value : true);
        return { clientMarkId: m.clientMarkId, status: 'saved' };
      });
      flushes++;
      const medal = !!o.medalEvery && flushes % o.medalEvery === 0;
      return { results, week: week(req.childId, req.weekStartJdn), today: today(), awards: { medal, rank: null } };
    },
    async connect() {
      await guard();
      o.connected = true;
      return { connected: true };
    },
    async requestLink() {
      return { status: true };
    },
    async signOut() {
      o.signedOut = true;
      return { success: true };
    },
  };
}

/** The three sample children as the contract shapes them. */
export const SAMPLE_KIDS: KidChild[] = [
  { id: 10001, first: 'Yosef', firstHe: 'יוסף', gender: 'M', rank: 'Major', rankOrd: 7 },
  { id: 10002, first: 'Dovid', firstHe: 'דוד', gender: 'M', rank: 'Second Lieutenant', rankOrd: 4 },
  { id: 10003, first: 'Leah', firstHe: 'לאה', gender: 'F', rank: 'Private', rankOrd: 1 },
];

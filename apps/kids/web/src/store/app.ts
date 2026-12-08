/**
 * The app controller: screen state machine, week cache, queue + flusher wiring, celebrations, Shabbos lock,
 * parent area. Components read state with `useApp(selector)` and call the exported actions.
 */
import { weekStartFriday } from '@th/core/jdn';
import { ApiError, NetworkError, authProblem, httpApi, type KidsApi } from '../api.js';
import { cityForTz, padMinutesFor } from '../calendar/cities.js';
import { type LockState, lockState } from '../calendar/shabbos.js';
import { deviceTz, localJdn, now, nowDate, setDemoNow } from '../clock.js';
import type { Bilingual } from '../content/glossary.js';
import { S } from '../content/strings.js';
import type { ChildId, ErrorCode, Jdn, KidChild, KidsWeek, KidsWindow, MarksResponse, MeResponse, TodayInfo } from '../contract.js';
import { play, setSoundEnabled } from '../feedback/sound.js';
import { type DayModel, type DayTile, allTiles, buildDay, tileServerDone } from '../model/dayItems.js';
import type { DayProgress } from '../model/ribbon.js';
import { countsAsDone, tileState, type TileState } from '../model/tileState.js';
import { clampDay, computeWindow, isSelectableDay, isWindowWeek, stepDay } from '../model/window.js';
import {
  RESUME_KEY,
  assignColours,
  browserStorage,
  clearKidsStorage,
  loadPrefs,
  savePrefs,
  type LangMode,
  type Prefs,
} from '../prefs.js';
import { type AppliedResults, type Batch, type MarkTarget, type QueueData, dropSatisfied, dropWeek, emptyQueue, entryFor, forUser, loadQueue, markChecked, markValue, newClientMarkId, onStart, pruneToWindow, releaseHeld, saveQueue, setNumber, tapCheck } from './queue.js';
import { Flusher } from './flusher.js';
import { createStore, useStore } from './store.js';

// ───────────────────────── State ─────────────────────────

export type Screen =
  | { name: 'boot' }
  | { name: 'signIn'; error?: string }
  | { name: 'inbox'; email: string }
  | { name: 'connect'; error?: string }
  | { name: 'picker' }
  | { name: 'child' }
  | { name: 'askParent'; reason: 'signed_out' | 'connect' }
  | { name: 'resting' };

export type Overlay =
  | { kind: 'help'; tile: DayTile }
  | { kind: 'pad'; tile: DayTile; weekStartJdn: Jdn }
  | { kind: 'thatMany'; tile: DayTile; weekStartJdn: Jdn; value: number }
  | { kind: 'dayDone'; count: number }
  | { kind: 'medal' }
  | { kind: 'rank'; name: string | null }
  | { kind: 'saved' }
  | { kind: 'starRow'; missionKey: string; weekStartJdn: Jdn }
  | { kind: 'pesukim'; weekStartJdn: Jdn }
  | { kind: 'sync' }
  | { kind: 'noInternet' };

export interface WeekSlot {
  week: KidsWeek | null;
  loading: boolean;
  error: ErrorCode | 'network' | null;
  fetchedAt: number;
}

export interface Toast {
  id: number;
  text: Bilingual;
}

export interface AppState {
  screen: Screen;
  me: MeResponse | null;
  children: KidChild[] | null;
  today: TodayInfo | null;
  window: KidsWindow;
  childId: ChildId | null;
  tab: 'day' | 'week';
  dayJdn: Jdn;
  /** The Week tab's week (follows the Day tab; the switcher can move it). */
  weekTabStart: Jdn;
  weeks: Record<string, WeekSlot>;
  queue: QueueData;
  /** `${childId}:${weekStart}` → read-only for this session. */
  closedWeeks: Record<string, true>;
  noMissions: Record<string, true>;
  online: boolean;
  networkDown: boolean;
  sending: boolean;
  overlay: Overlay | null;
  /** Celebration queue shown after the current overlay. */
  pendingOverlays: Overlay[];
  parent: null | 'gate' | 'area';
  lock: LockState;
  prefs: Prefs;
  lastError: { code: string; message: string; at: number } | null;
  /** `${childId}:${jdn}` → "I'm done!" pressed. */
  doneDays: Record<string, true>;
  /** `${childId}:${jdn}:${sectionIndex}` → section celebration already shown. */
  celebrated: Record<string, number>;
  /** tile key → time it was saved (pop + tick animation). */
  justSaved: Record<string, number>;
  /** tile key → time of a refused tap (wiggle). */
  wiggle: Record<string, number>;
  toast: Toast | null;
  noInternetShown: boolean;
  busy: boolean;
}

const initialToday = localJdn();
const initial: AppState = {
  screen: { name: 'boot' },
  me: null,
  children: null,
  today: null,
  window: computeWindow(initialToday),
  childId: null,
  tab: 'day',
  dayJdn: initialToday,
  weekTabStart: weekStartFriday(initialToday),
  weeks: {},
  queue: emptyQueue(),
  closedWeeks: {},
  noMissions: {},
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  networkDown: false,
  sending: false,
  overlay: null,
  pendingOverlays: [],
  parent: null,
  lock: { locked: false },
  prefs: loadPrefs(browserStorage('local')),
  lastError: null,
  doneDays: {},
  celebrated: {},
  justSaved: {},
  wiggle: {},
  toast: null,
  noInternetShown: false,
  busy: false,
};

export const store = createStore<AppState>(initial);
export const useApp = <T>(select: (s: AppState) => T): T => useStore(store, select);

const get = store.getState;
const set = store.setState;

let api: KidsApi = httpApi;
/** Tests and the demo can swap the API. */
export function setApi(a: KidsApi): void {
  api = a;
}

export const weekKey = (childId: ChildId, weekStartJdn: Jdn): string => `${childId}:${weekStartJdn}`;
export const tileUiKey = (childId: ChildId, t: DayTile): string => `${childId}:${t.uiKey}`;

// ───────────────────────── Queue persistence + flusher ─────────────────────────

const local = browserStorage('local');

function setQueue(q: QueueData): void {
  if (q === get().queue) return;
  saveQueue(local, q);
  set({ queue: q });
}

function paused(): boolean {
  const s = get();
  return s.lock.locked || s.screen.name === 'askParent' || s.screen.name === 'connect' || s.screen.name === 'signIn' || s.screen.name === 'inbox' || s.me === null;
}

const flusher = new Flusher({
  getQueue: () => get().queue,
  setQueue,
  postMarks: (req, opts) => api.marks(req, opts),
  now,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  isPaused: paused,
  getWindow: () => (get().today ? get().window : null),
  onResponse,
  onNetworkError,
  onApiError,
  onActivity: () => set({ sending: flusher.sending }),
});

// ───────────────────────── Helpers ─────────────────────────

let toastSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
export function toast(text: Bilingual): void {
  const id = ++toastSeq;
  set({ toast: { id, text } });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (get().toast?.id === id) set({ toast: null });
  }, 1800);
}

function recordError(code: string, message: string): void {
  set({ lastError: { code, message, at: now() } });
}

function showOverlay(o: Overlay): void {
  const s = get();
  if (s.overlay) set({ pendingOverlays: [...s.pendingOverlays, o] });
  else set({ overlay: o });
}

export function closeOverlay(): void {
  const [next, ...rest] = get().pendingOverlays;
  set({ overlay: next ?? null, pendingOverlays: rest });
}

function applyServerToday(today: TodayInfo, window: KidsWindow): void {
  const s = get();
  const patch: Partial<AppState> = { today, window };
  if (!isSelectableDay(window, s.dayJdn)) {
    patch.dayJdn = window.endJdn;
    patch.weekTabStart = window.currentWeekStartJdn;
  }
  if (!isWindowWeek(window, s.weekTabStart)) patch.weekTabStart = weekStartFriday(patch.dayJdn ?? s.dayJdn);
  set(patch);
  setQueue(pruneToWindow(get().queue, window));
}

export function isWeekClosed(s: AppState, childId: ChildId, ws: Jdn): boolean {
  return s.closedWeeks[weekKey(childId, ws)] === true || s.weeks[weekKey(childId, ws)]?.week?.status === 'closed';
}

/** The tile's state from server data + queue. */
export function stateOfTile(s: AppState, childId: ChildId, weekStartJdn: Jdn, t: DayTile): TileState {
  const e = entryFor(s.queue, childId, t.taskId, t.dayJdn);
  return tileState(
    { serverDone: tileServerDone(t), writable: t.writable, closed: isWeekClosed(s, childId, weekStartJdn), control: t.kind === 'dailyNumber' || t.kind === 'weeklyNumber' ? 'number' : 'check' },
    e ? { state: e.state, checked: markChecked(e.mark) } : null,
  );
}

/** Value a number tile shows: the pending value, else the saved one. */
export function valueOfTile(s: AppState, childId: ChildId, t: DayTile): number | null {
  const e = entryFor(s.queue, childId, t.taskId, t.dayJdn);
  const v = e ? markValue(e.mark) : null;
  return v ?? t.value;
}

export function dayModel(s: AppState, childId: ChildId, jdn: Jdn): DayModel | null {
  const week = s.weeks[weekKey(childId, weekStartFriday(jdn))]?.week;
  return week ? buildDay(week, jdn) : null;
}

export function dayProgress(s: AppState, childId: ChildId, jdn: Jdn): DayProgress | null {
  const d = dayModel(s, childId, jdn);
  if (!d) return null;
  const tiles = allTiles(d);
  return { done: tiles.filter((t) => countsAsDone(stateOfTile(s, childId, d.weekStartJdn, t))).length, total: tiles.length };
}

// ───────────────────────── Boot / auth ─────────────────────────

/** A boot skipped because the Shabbos/Yom Tov lock was on: run it when the lock lifts (design §4.4: no network). */
let bootDeferred = false;

export async function boot(): Promise<void> {
  set({ screen: { name: 'boot' } });
  if (get().lock.locked) {
    bootDeferred = true;
    return;
  }
  bootDeferred = false;
  let me: MeResponse;
  try {
    me = await api.me();
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.code === 'signed_out')) {
      set({ screen: { name: 'signIn' }, me: null });
      return;
    }
    recordError(e instanceof ApiError ? e.code : 'network', e instanceof Error ? e.message : String(e));
    set({ screen: { name: 'resting' } });
    return;
  }
  if (me.demo?.nowIso) setDemoNow(me.demo.nowIso);
  set({ me, queue: onStart(forUser(loadQueue(local), me.userId), now()) });
  saveQueue(local, get().queue);
  refreshLock();
  if (get().lock.locked) {
    // The demo clock (or the device clock) says it is Shabbos: stop here, finish when the lock lifts.
    bootDeferred = true;
    return;
  }
  if (!me.connected) {
    set({ screen: { name: 'connect' } });
    return;
  }
  await loadChildren();
}

async function loadChildren(): Promise<void> {
  if (get().lock.locked) return;
  try {
    const res = await api.children();
    const prefs = { ...get().prefs, childColours: assignColours(get().prefs, res.children.map((c) => c.id)) };
    savePrefs(local, prefs);
    set({ children: res.children, prefs, networkDown: false });
    applyServerToday(res.today, res.window);
  } catch (e) {
    handleTopLevelError(e);
    return;
  }
  const s = get();
  const kids = s.children ?? [];
  const resume = readResume();
  const resumeChild = resume && kids.find((c) => c.id === resume.childId);
  if (resumeChild) {
    selectChild(resumeChild.id, resume?.dayJdn);
  } else if (kids.length === 1 && kids[0]) {
    selectChild(kids[0].id);
  } else {
    set({ screen: { name: 'picker' }, childId: null });
    void prefetchChildren();
  }
  void flusher.flushAll();
}

/** Load every child's current week in the background (greys out children without missions on the picker). */
async function prefetchChildren(): Promise<void> {
  for (const c of get().children ?? []) {
    if (get().screen.name !== 'picker') return;
    await ensureWeek(c.id, get().window.currentWeekStartJdn);
  }
}

function handleTopLevelError(e: unknown): void {
  const auth = authProblem(e);
  if (auth) return goAskParent(auth);
  if (e instanceof NetworkError) {
    set({ networkDown: true });
    recordError('network', e.message);
  } else if (e instanceof ApiError) recordError(e.code, e.message);
  set({ screen: { name: 'resting' } });
}

function goAskParent(e: ApiError): void {
  const s = get();
  if (s.childId !== null) writeResume(s.childId, s.dayJdn);
  set({ screen: { name: 'askParent', reason: e.code === 'not_connected' || e.code === 'reconnect' ? 'connect' : 'signed_out' }, overlay: null, pendingOverlays: [] });
}

export function parentFixesIt(): void {
  const s = get();
  if (s.screen.name !== 'askParent') return;
  set({ screen: s.screen.reason === 'connect' ? { name: 'connect' } : { name: 'signIn' } });
}

export async function requestLink(email: string): Promise<void> {
  set({ busy: true });
  try {
    await api.requestLink(email);
    set({ screen: { name: 'inbox', email } });
  } catch (e) {
    set({ screen: { name: 'signIn', error: e instanceof ApiError ? e.message : S.somethingWrong.en } });
  } finally {
    set({ busy: false });
  }
}

export async function connect(password: string): Promise<void> {
  set({ busy: true });
  try {
    await api.connect(password);
    const me = get().me;
    if (me) set({ me: { ...me, connected: true } });
    set({ screen: { name: 'boot' } });
    await loadChildren();
  } catch (e) {
    const msg = e instanceof ApiError && e.code === 'th_rejected' ? S.connectRejected.en : e instanceof ApiError ? e.message : S.somethingWrong.en;
    if (e instanceof ApiError && e.status === 401) return set({ screen: { name: 'signIn' } });
    set({ screen: { name: 'connect', error: msg } });
  } finally {
    set({ busy: false });
  }
}

export async function signOut(): Promise<void> {
  try {
    await api.signOut();
  } catch {
    /* signed out locally anyway */
  }
  flusher.dispose();
  clearKidsStorage([browserStorage('local') as Storage | null, browserStorage('session') as Storage | null]);
  location.reload();
}

const RESUME_MAX_AGE_MS = 6 * 3600_000;
function writeResume(childId: ChildId, dayJdn: Jdn): void {
  try {
    local?.setItem(RESUME_KEY, JSON.stringify({ childId, dayJdn, at: now() }));
  } catch {
    /* ignore */
  }
}
function readResume(): { childId: ChildId; dayJdn: Jdn } | null {
  try {
    const raw = local?.getItem(RESUME_KEY);
    local?.removeItem(RESUME_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { childId?: unknown; dayJdn?: unknown; at?: unknown };
    if (typeof v.childId !== 'number' || typeof v.dayJdn !== 'number' || typeof v.at !== 'number' || now() - v.at > RESUME_MAX_AGE_MS) return null;
    return { childId: v.childId, dayJdn: v.dayJdn };
  } catch {
    return null;
  }
}

// ───────────────────────── Weeks ─────────────────────────

const STALE_MS = 3 * 60_000;

export async function ensureWeek(childId: ChildId, ws: Jdn, opts: { force?: boolean } = {}): Promise<void> {
  const s = get();
  if (s.lock.locked) return;
  const slot = s.weeks[weekKey(childId, ws)];
  if (slot?.loading) return;
  if (slot?.week && !opts.force && now() - slot.fetchedAt < STALE_MS) return;
  if (slot && slot.error && !opts.force && !slot.week && now() - slot.fetchedAt < 10_000) return;
  await loadWeek(childId, ws);
}

function putSlot(key: string, patch: Partial<WeekSlot>): void {
  const prev = get().weeks[key] ?? { week: null, loading: false, error: null, fetchedAt: 0 };
  set({ weeks: { ...get().weeks, [key]: { ...prev, ...patch } } });
}

function acceptWeek(week: KidsWeek): void {
  const key = weekKey(week.childId, week.weekStartJdn);
  putSlot(key, { week, loading: false, error: null, fetchedAt: now() });
  let q = dropSatisfied(get().queue, week);
  if (week.status === 'closed') {
    q = dropWeek(q, week.childId, week.weekStartJdn);
    set({ closedWeeks: { ...get().closedWeeks, [key]: true } });
  }
  setQueue(q);
  if (week.items.length === 0) set({ noMissions: { ...get().noMissions, [String(week.childId)]: true } });
}

async function loadWeek(childId: ChildId, ws: Jdn): Promise<void> {
  const key = weekKey(childId, ws);
  putSlot(key, { loading: true });
  try {
    const res = await api.week(childId, ws);
    applyServerToday(res.today, res.window);
    acceptWeek(res.week);
    set({ networkDown: false });
  } catch (e) {
    putSlot(key, { loading: false, fetchedAt: now(), error: e instanceof ApiError ? e.code : 'network' });
    const auth = authProblem(e);
    if (auth) return goAskParent(auth);
    if (e instanceof NetworkError) {
      set({ networkDown: true });
      recordError('network', e.message);
      return;
    }
    if (!(e instanceof ApiError)) throw e;
    recordError(e.code, e.message);
    if (e.code === 'no_missions') set({ noMissions: { ...get().noMissions, [String(childId)]: true } });
    else if (e.code === 'outside_window') void loadChildren();
    else if (e.code === 'not_your_child') {
      set({ childId: null, screen: { name: 'picker' } });
      void loadChildren();
    }
  }
}

export function retryWeek(): void {
  const s = get();
  if (s.childId === null) return void boot();
  void ensureWeek(s.childId, s.tab === 'day' ? weekStartFriday(s.dayJdn) : s.weekTabStart, { force: true });
}

// ───────────────────────── Navigation ─────────────────────────

export function selectChild(childId: ChildId, dayJdn?: Jdn): void {
  const s = get();
  if (s.childId !== null && s.childId !== childId) void flusher.flushNow(s.childId, { skipHold: true });
  const day = clampDay(s.window, dayJdn ?? s.window.endJdn);
  const prefs = { ...s.prefs, lastChildId: childId };
  savePrefs(local, prefs);
  set({ childId, prefs, screen: { name: 'child' }, tab: 'day', dayJdn: day, weekTabStart: weekStartFriday(day), overlay: null, pendingOverlays: [] });
  void ensureWeek(childId, weekStartFriday(day));
}

export function goPicker(): void {
  const s = get();
  if ((s.children?.length ?? 0) <= 1) return;
  if (s.childId !== null) void flusher.flushNow(s.childId, { skipHold: true });
  set({ screen: { name: 'picker' }, childId: null, overlay: null, pendingOverlays: [] });
}

function leaveDay(): void {
  const id = get().childId;
  if (id !== null) void flusher.flushNow(id, { skipHold: true });
}

export function setDay(jdn: Jdn): void {
  const s = get();
  if (s.childId === null) return;
  if (jdn > s.window.endJdn) {
    toast(S.notYet);
    play('bump');
    return;
  }
  if (!isSelectableDay(s.window, jdn)) {
    toast(S.thatsAll);
    return;
  }
  if (jdn !== s.dayJdn) leaveDay();
  set({ dayJdn: jdn, weekTabStart: weekStartFriday(jdn) });
  void ensureWeek(s.childId, weekStartFriday(jdn));
}

export function moveDay(delta: number): void {
  const s = get();
  const r = stepDay(s.window, s.dayJdn, delta);
  if (!r.ok) {
    toast(r.reason === 'not_yet' ? S.notYet : S.thatsAll);
    if (r.reason === 'not_yet') play('bump');
    return;
  }
  setDay(r.jdn);
}

export function setTab(tab: 'day' | 'week'): void {
  const s = get();
  if (tab === s.tab) return;
  leaveDay();
  set({ tab, weekTabStart: tab === 'week' ? weekStartFriday(s.dayJdn) : s.weekTabStart });
  if (s.childId !== null) void ensureWeek(s.childId, tab === 'week' ? weekStartFriday(s.dayJdn) : weekStartFriday(s.dayJdn));
}

export function setWeekTab(ws: Jdn): void {
  const s = get();
  if (s.childId === null || !isWindowWeek(s.window, ws)) return;
  leaveDay();
  set({ weekTabStart: ws });
  void ensureWeek(s.childId, ws);
}

// ───────────────────────── Filling ─────────────────────────

function target(childId: ChildId, weekStartJdn: Jdn, t: DayTile): MarkTarget | null {
  const me = get().me;
  if (!me) return null;
  return { userId: me.userId, childId, weekStartJdn, missionKey: t.item.key, taskId: t.taskId, dayJdn: t.dayJdn };
}

function refuse(childId: ChildId, t: DayTile, bubble: boolean, weekStartJdn?: Jdn): void {
  set({ wiggle: { ...get().wiggle, [tileUiKey(childId, t)]: now() } });
  play('bump');
  if (bubble) showOverlay({ kind: 'saved' });
  else if (weekStartJdn !== undefined && isWeekClosed(get(), childId, weekStartJdn)) toast(S.weekClosed);
}

/** Tap on a check tile (daily box / weekly checkbox): ticks an empty tile, unticks a ticked one. */
export function tapTile(weekStartJdn: Jdn, t: DayTile): void {
  const s = get();
  const childId = s.childId;
  if (childId === null || s.lock.locked) return;
  const st = stateOfTile(s, childId, weekStartJdn, t);
  if (st === 'locked') return refuse(childId, t, false, weekStartJdn);
  // Ticked on a day or week this site can no longer change (outside the window, or closed): a parent fixes it.
  if (st === 'saved' && (!t.writable || isWeekClosed(s, childId, weekStartJdn))) return refuse(childId, t, true);
  const tg = target(childId, weekStartJdn, t);
  if (!tg) return;
  const r = tapCheck(s.queue, tg, tileServerDone(t), now(), newClientMarkId);
  setQueue(r.queue);
  if (r.outcome === 'tick' || r.outcome === 'retried') play('pop');
  flusher.schedule(childId);
  if (r.outcome === 'tick') maybeCelebrateSection(childId, t);
}

const confirmedBig = new Set<string>();

/** Counter − / + (daily numbers). */
export function bumpCounter(weekStartJdn: Jdn, t: DayTile, delta: number): void {
  const s = get();
  const childId = s.childId;
  if (childId === null || s.lock.locked) return;
  if (stateOfTile(s, childId, weekStartJdn, t) === 'locked') return refuse(childId, t, false, weekStartJdn);
  const current = valueOfTile(s, childId, t) ?? 0;
  const saved = t.value ?? 0;
  const next = current + delta;
  if (delta < 0 && next < saved) return refuse(childId, t, saved > 0);
  if (delta > 0 && next > 20 && !confirmedBig.has(tileUiKey(childId, t))) {
    showOverlay({ kind: 'thatMany', tile: t, weekStartJdn, value: next });
    return;
  }
  setNumberValue(weekStartJdn, t, next);
}

export function confirmThatMany(yes: boolean): void {
  const o = get().overlay;
  if (o?.kind !== 'thatMany') return;
  closeOverlay();
  const childId = get().childId;
  if (!yes || childId === null) return;
  confirmedBig.add(tileUiKey(childId, o.tile));
  setNumberValue(o.weekStartJdn, o.tile, o.value);
}

export function openPad(weekStartJdn: Jdn, t: DayTile): void {
  const s = get();
  if (s.childId === null || s.lock.locked) return;
  if (stateOfTile(s, s.childId, weekStartJdn, t) === 'locked') return refuse(s.childId, t, false, weekStartJdn);
  showOverlay({ kind: 'pad', tile: t, weekStartJdn });
}

/**
 * Number pad ✓ (already soft-capped by the pad). Empty or 0: nothing is queued. Not higher than the saved value:
 * numbers only go up from the kids site, so wiggle + "Saved! Ask a parent" like the counter's − does.
 */
export function submitPad(value: number | null): void {
  const o = get().overlay;
  closeOverlay();
  if (o?.kind !== 'pad' || value === null || value <= 0) return;
  const childId = get().childId;
  const saved = o.tile.value ?? 0;
  if (childId !== null && saved > 0 && value <= saved) return refuse(childId, o.tile, true);
  setNumberValue(o.weekStartJdn, o.tile, value);
}

function setNumberValue(weekStartJdn: Jdn, t: DayTile, value: number): void {
  const s = get();
  const childId = s.childId;
  if (childId === null) return;
  const tg = target(childId, weekStartJdn, t);
  if (!tg) return;
  const r = setNumber(s.queue, tg, value, t.value, now(), newClientMarkId);
  setQueue(r.queue);
  if (r.outcome !== 'unchanged') play('pop');
  flusher.schedule(childId);
  if (r.outcome === 'set') maybeCelebrateSection(childId, t);
}

/** "I'm done!": send everything now, tick "Report Missions" for that day, celebrate (design §3.6). */
export function imDone(): void {
  const s = get();
  const childId = s.childId;
  if (childId === null || s.lock.locked) return;
  const d = dayModel(s, childId, s.dayJdn);
  let q = releaseHeld(s.queue, childId);
  if (d?.report && !tileServerDone(d.report) && d.report.writable && !isWeekClosed(s, childId, d.weekStartJdn) && !entryFor(q, childId, d.report.taskId, d.report.dayJdn)) {
    const tg = target(childId, d.weekStartJdn, d.report);
    if (tg) q = releaseHeld(tapCheck(q, tg, false, now(), newClientMarkId).queue, childId);
  }
  setQueue(q);
  const jdn = s.dayJdn;
  const ws = d?.weekStartJdn ?? weekStartFriday(jdn);
  const celebrate = (): void => {
    // A past week the site turned out to have closed: no "Great job" for marks that were not kept.
    if (isWeekClosed(get(), childId, ws)) return;
    const p = dayProgress(get(), childId, jdn);
    set({ doneDays: { ...get().doneDays, [`${childId}:${jdn}`]: true } });
    play('done');
    showOverlay({ kind: 'dayDone', count: p?.done ?? 0 });
  };
  const flushed = flusher.flushNow(childId, { skipHold: true });
  // The current week never closes, so celebrate at once. A past week may be refused by the site: wait for the answer.
  if (ws === s.window.currentWeekStartJdn) celebrate();
  else void flushed.then(celebrate, celebrate);
}

export function isDayDone(s: AppState, childId: ChildId, jdn: Jdn): boolean {
  if (s.doneDays[`${childId}:${jdn}`]) return true;
  const d = dayModel(s, childId, jdn);
  return !!d?.report && stateOfTile(s, childId, d.weekStartJdn, d.report) === 'saved';
}

/** Section finished: bounce + stars, once per section per day (design §3.7). */
function maybeCelebrateSection(childId: ChildId, t: DayTile): void {
  const s = get();
  const day = t.dayJdn ?? (s.tab === 'day' ? s.dayJdn : null);
  if (day === null) return;
  const d = dayModel(s, childId, day);
  const section = d?.sections.find((x) => x.sectionIndex === t.item.sectionIndex);
  if (!d || !section || section.tiles.length < 2) return;
  const all = section.tiles.every((x) => countsAsDone(stateOfTile(s, childId, d.weekStartJdn, x)));
  const key = `${childId}:${day}:${section.sectionIndex}`;
  if (all && !s.celebrated[key]) set({ celebrated: { ...s.celebrated, [key]: now() } });
}

// ───────────────────────── Flush results ─────────────────────────

function onResponse(batch: Batch, res: MarksResponse, applied: AppliedResults): void {
  set({ networkDown: false });
  if (get().today === null || res.today.todayJdn !== get().today?.todayJdn) {
    set({ today: res.today });
    applyServerToday(res.today, computeWindow(res.today.todayJdn));
  }
  acceptWeek(res.week);
  const justSaved = { ...get().justSaved };
  const t = now();
  const ticked = applied.saved.filter((e) => markChecked(e.mark) !== false);
  for (const e of ticked) justSaved[`${e.childId}:${e.mark.missionKey}@${'dayJdn' in e.mark ? e.mark.dayJdn : 'w'}`] = t;
  set({ justSaved });
  if (ticked.length > 0) play('chime');
  if (applied.rejected.some((r) => r.reason === 'not_found' || r.reason === 'kind_mismatch')) void ensureWeek(batch.childId, batch.weekStartJdn, { force: true });
  if (applied.rejected.some((r) => r.reason === 'week_closed') || res.week.status === 'closed') {
    const ws = batch.weekStartJdn;
    const doneDays = Object.fromEntries(
      Object.entries(get().doneDays).filter(([k]) => {
        const [c, j] = k.split(':').map(Number);
        return !(c === batch.childId && j !== undefined && j >= ws && j < ws + 7);
      }),
    );
    set({ closedWeeks: { ...get().closedWeeks, [weekKey(batch.childId, ws)]: true }, doneDays });
    if (get().overlay?.kind === 'dayDone') closeOverlay();
  }
  if (res.awards.medal) showOverlay({ kind: 'medal' });
  if (res.awards.rank) {
    const rank = res.awards.rank;
    set({ children: (get().children ?? []).map((c) => (c.id === batch.childId ? { ...c, rank: rank.name, rankOrd: rank.ord } : c)) });
    showOverlay({ kind: 'rank', name: rank.name });
  }
}

/** Weeks to re-fetch once the network is back (the outcome of a request was unknown). */
const toReconcile = new Map<string, { childId: ChildId; ws: Jdn }>();

function onNetworkError(batch: Batch): void {
  toReconcile.set(weekKey(batch.childId, batch.weekStartJdn), { childId: batch.childId, ws: batch.weekStartJdn });
  const s = get();
  set({ networkDown: true });
  recordError('network', 'Could not reach the server');
  if (!s.noInternetShown) {
    set({ noInternetShown: true });
    showOverlay({ kind: 'noInternet' });
  }
}

function onApiError(batch: Batch, e: ApiError): void {
  recordError(e.code, e.message);
  if (authProblem(e)) return goAskParent(e);
  if (e.code === 'not_your_child') {
    set({ childId: null, screen: { name: 'picker' } });
    void loadChildren();
  } else if (e.code === 'outside_window') void loadChildren();
  else if (e.code === 'no_missions') set({ noMissions: { ...get().noMissions, [String(batch.childId)]: true } });
}

async function reconcileWeeks(): Promise<void> {
  if (get().lock.locked) return;
  const list = [...toReconcile.values()];
  toReconcile.clear();
  for (const { childId, ws } of list) await ensureWeek(childId, ws, { force: true });
}

export type SyncState = 'off' | 'sending' | 'waiting' | 'problem' | 'ok';

/** Sync cloud (derived): off / sending / waiting / problem (a mark failed) / ok. Never 'ok' while anything failed. */
export function syncState(s: AppState): SyncState {
  if (!s.online || s.networkDown) return 'off';
  if (s.sending) return 'sending';
  if (s.queue.entries.some((e) => e.state === 'failed')) return 'problem';
  const pending = s.queue.entries.some((e) => e.state === 'held' || e.state === 'queued' || e.state === 'sending');
  return pending ? 'waiting' : 'ok';
}

// ───────────────────────── Shabbos lock ─────────────────────────

function refreshLock(): void {
  const before = get().lock;
  const city = cityForTz(deviceTz(), nowDate());
  const lock = lockState(nowDate(), city, padMinutesFor(city));
  const changed = before.locked !== lock.locked;
  if (changed || (lock.locked && before.locked && lock.until.getTime() !== before.until.getTime())) set({ lock });
  setSoundEnabled(!lock.locked && !get().prefs.muted);
  if (changed && !lock.locked) {
    if (bootDeferred) void boot();
    else {
      void flusher.flushAll({ ignoreBackoff: true });
      const s = get();
      if (s.childId !== null && s.screen.name === 'child') void ensureWeek(s.childId, s.tab === 'day' ? weekStartFriday(s.dayJdn) : s.weekTabStart, { force: true });
    }
  }
  if (changed && lock.locked) set({ overlay: null, pendingOverlays: [], parent: null });
}

// ───────────────────────── Parent area / prefs ─────────────────────────

export function openParentGate(): void {
  set({ parent: 'gate' });
}
export function parentGatePassed(): void {
  set({ parent: 'area' });
}
export function closeParent(): void {
  set({ parent: null });
}

export function setLangMode(langMode: LangMode): void {
  const prefs = { ...get().prefs, langMode };
  savePrefs(local, prefs);
  set({ prefs });
  applyLang(langMode);
}

export function toggleMute(): void {
  const prefs = { ...get().prefs, muted: !get().prefs.muted };
  savePrefs(local, prefs);
  set({ prefs });
  setSoundEnabled(!prefs.muted && !get().lock.locked);
}

/** The page is always English and left-to-right; the mode only orders the two lines of a mission name. */
export function applyLang(mode: LangMode): void {
  const html = document.documentElement;
  html.dir = 'ltr';
  html.lang = 'en';
  html.dataset['langMode'] = mode;
}

// ───────────────────────── Lifecycle ─────────────────────────

let started = false;

export function start(): void {
  if (started) return;
  started = true;
  applyLang(get().prefs.langMode);
  setSoundEnabled(!get().prefs.muted);
  refreshLock();
  setInterval(refreshLock, 60_000);
  setInterval(() => {
    // Expire pop/wiggle markers so they do not replay on later redraws.
    const t = now();
    const s = get();
    const prune = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).filter(([, v]) => t - v < 4000));
    if (Object.keys(s.justSaved).length || Object.keys(s.wiggle).length) set({ justSaved: prune(s.justSaved), wiggle: prune(s.wiggle) });
  }, 5000);
  const hidden = () => void flusher.flushAll({ skipHold: true, keepalive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') return hidden();
    refreshLock();
    const s = get();
    if (s.lock.locked) return;
    if (s.childId !== null && s.screen.name === 'child') void ensureWeek(s.childId, s.tab === 'day' ? weekStartFriday(s.dayJdn) : s.weekTabStart);
  });
  addEventListener('pagehide', hidden);
  addEventListener('online', () => {
    set({ online: true, networkDown: false });
    if (get().lock.locked) return;
    void reconcileWeeks().then(() => flusher.flushAll({ ignoreBackoff: true }));
  });
  addEventListener('offline', () => set({ online: false }));
  void boot();
}

/** The "resting" screen's retry. */
export function retryAll(): void {
  void boot();
}

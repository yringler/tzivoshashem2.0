/**
 * The device's queue of unsent marks (docs/KIDS_APP_PLAN.md §3.6, design §2.3 and §8.4).
 *
 * Pure core: every function takes a QueueData and returns a new one (no mutation, no clock, no storage).
 * The storage adapter at the bottom persists it in localStorage["kids:v1:queue"]. Entries hold only ids and
 * values (no names, no mission text).
 *
 * Life of an entry:  held (take-back window) → queued → sending → removed (saved / already / rejected)
 *                                                          ↘ queued again once (failed / unverified) → failed
 * A check entry carries the wanted state of the box (tick or untick). Tapping a tile whose entry has not been sent yet
 * just deletes the entry; tapping it once more after that queues the opposite of what the tile shows. Numbers only go up.
 */
import { KIDS_LIMITS, type ChildId, type ClientMarkId, type Jdn, type KidsWeek, type KidsWindow, type Mark, type MarkResult, type MissionKey, type RejectReason, type TaskId } from '../contract.js';

export type QueueEntryState = 'held' | 'queued' | 'sending' | 'failed';

export interface QueueEntry {
  clientMarkId: ClientMarkId;
  userId: string;
  childId: ChildId;
  weekStartJdn: Jdn;
  mark: Mark;
  state: QueueEntryState;
  /** ms epoch; meaningful while `held`. */
  heldUntil: number;
  /** Failed/unverified results so far. */
  attempts: number;
  queuedAt: number;
}

export interface QueueData {
  userId: string | null;
  entries: QueueEntry[];
}

/** What a tap targets: one control of one child (a daily cell, or a weekly item when dayJdn is null). */
export interface MarkTarget {
  userId: string;
  childId: ChildId;
  weekStartJdn: Jdn;
  missionKey: MissionKey;
  taskId: TaskId;
  dayJdn: Jdn | null;
}

/** After this many failed/unverified results an entry stops retrying by itself and waits for a tap. */
export const AUTO_RETRIES = 1;

export const emptyQueue = (userId: string | null = null): QueueData => ({ userId, entries: [] });

export const markDay = (m: Mark): Jdn | null => (m.kind === 'dailyCheck' || m.kind === 'dailyNumber' ? m.dayJdn : null);
export const markValue = (m: Mark): number | null => (m.kind === 'dailyNumber' || m.kind === 'weeklyNumber' ? m.value : null);
/** Wanted box state of a check mark (null for numbers). */
export const markChecked = (m: Mark): boolean | null => (m.kind === 'dailyCheck' || m.kind === 'weeklyCheck' ? m.checked : null);

const sameTarget = (e: QueueEntry, childId: ChildId, taskId: TaskId, dayJdn: Jdn | null): boolean =>
  e.childId === childId && e.mark.taskId === taskId && markDay(e.mark) === dayJdn;

/** The entry a tile shows: the editable (non-sending) one if there is one, else the one in flight. */
export function entryFor(q: QueueData, childId: ChildId, taskId: TaskId, dayJdn: Jdn | null): QueueEntry | null {
  let sending: QueueEntry | null = null;
  for (const e of q.entries) {
    if (!sameTarget(e, childId, taskId, dayJdn)) continue;
    if (e.state !== 'sending') return e;
    sending = e;
  }
  return sending;
}

function replace(q: QueueData, entries: QueueEntry[]): QueueData {
  return { userId: q.userId, entries };
}

function newEntry(t: MarkTarget, mark: Mark, now: number, hold: boolean): QueueEntry {
  return {
    clientMarkId: mark.clientMarkId,
    userId: t.userId,
    childId: t.childId,
    weekStartJdn: t.weekStartJdn,
    mark,
    state: hold ? 'held' : 'queued',
    heldUntil: hold ? now + KIDS_LIMITS.takeBackMs : now,
    attempts: 0,
    queuedAt: now,
  };
}

/** `tick` / `untick`: a new held entry with that wanted state. */
export type TapOutcome = 'tick' | 'untick' | 'cancelled' | 'retried';

/**
 * Tap on a check tile (daily box or weekly checkbox). `serverChecked` is the box as the server last showed it.
 *  - `held` / `queued` (not sent yet) → the entry is deleted (take-back: nothing is sent, the tile shows the server state)
 *  - `failed` → re-queued ("try again")
 *  - otherwise → a new `held` entry for the opposite of what the tile shows now (the in-flight entry's wanted state
 *    while one is `sending`, else the server's)
 */
export function tapCheck(
  q: QueueData,
  t: MarkTarget,
  serverChecked: boolean,
  now: number,
  newId: () => ClientMarkId,
): { queue: QueueData; outcome: TapOutcome } {
  const existing = q.entries.filter((e) => sameTarget(e, t.childId, t.taskId, t.dayJdn));
  const pending = existing.find((e) => e.state === 'held' || e.state === 'queued');
  if (pending) return { queue: replace(q, q.entries.filter((e) => e !== pending)), outcome: 'cancelled' };
  const failed = existing.find((e) => e.state === 'failed');
  if (failed) {
    return { queue: replace(q, q.entries.map((e) => (e === failed ? { ...e, state: 'queued' as const, queuedAt: now } : e))), outcome: 'retried' };
  }
  const sending = existing.find((e) => e.state === 'sending');
  const shown = sending ? (markChecked(sending.mark) ?? serverChecked) : serverChecked;
  const checked = !shown;
  const base = { clientMarkId: newId(), missionKey: t.missionKey, taskId: t.taskId, checked };
  const mark: Mark = t.dayJdn === null ? { ...base, kind: 'weeklyCheck' } : { ...base, kind: 'dailyCheck', dayJdn: t.dayJdn };
  return { queue: replace(q, [...q.entries, newEntry(t, mark, now, true)]), outcome: checked ? 'tick' : 'untick' };
}

export type NumberOutcome = 'set' | 'cleared' | 'unchanged';

/**
 * Set the pending value of a number control (counter or number pad).
 * Values not higher than the saved value (or below 1) delete the pending entry: lowering a saved number is
 * never done from this site. Values above KIDS_LIMITS.numberMax are clamped. Each change restarts the
 * take-back window (`hold`), or queues at once (`hold: false`).
 */
export function setNumber(
  q: QueueData,
  t: MarkTarget,
  value: number,
  saved: number | null,
  now: number,
  newId: () => ClientMarkId,
  opts: { hold: boolean } = { hold: true },
): { queue: QueueData; outcome: NumberOutcome } {
  const v = Math.min(KIDS_LIMITS.numberMax, Math.floor(value));
  const editable = q.entries.find((e) => sameTarget(e, t.childId, t.taskId, t.dayJdn) && e.state !== 'sending');
  if (!Number.isFinite(v) || v < KIDS_LIMITS.numberMin || v <= (saved ?? 0)) {
    if (!editable) return { queue: q, outcome: 'unchanged' };
    return { queue: replace(q, q.entries.filter((e) => e !== editable)), outcome: 'cleared' };
  }
  const state: QueueEntryState = opts.hold ? 'held' : 'queued';
  const heldUntil = opts.hold ? now + KIDS_LIMITS.takeBackMs : now;
  if (editable) {
    const mark = { ...editable.mark, value: v } as Mark;
    const updated: QueueEntry = { ...editable, mark, state, heldUntil, attempts: 0, queuedAt: now };
    return { queue: replace(q, q.entries.map((e) => (e === editable ? updated : e))), outcome: 'set' };
  }
  const base = { clientMarkId: newId(), missionKey: t.missionKey, taskId: t.taskId, value: v };
  const mark: Mark = t.dayJdn === null ? { ...base, kind: 'weeklyNumber' } : { ...base, kind: 'dailyNumber', dayJdn: t.dayJdn };
  return { queue: replace(q, [...q.entries, newEntry(t, mark, now, opts.hold)]), outcome: 'set' };
}

/** `held` entries whose take-back window has passed become `queued`. */
export function promoteHeld(q: QueueData, now: number): QueueData {
  if (!q.entries.some((e) => e.state === 'held' && e.heldUntil <= now)) return q;
  return replace(q, q.entries.map((e) => (e.state === 'held' && e.heldUntil <= now ? { ...e, state: 'queued' as const } : e)));
}

/** Skip the take-back window ("I'm done!", app hidden, leaving the child). */
export function releaseHeld(q: QueueData, childId?: ChildId): QueueData {
  if (!q.entries.some((e) => e.state === 'held' && (childId === undefined || e.childId === childId))) return q;
  return replace(q, q.entries.map((e) => (e.state === 'held' && (childId === undefined || e.childId === childId) ? { ...e, state: 'queued' as const, heldUntil: e.queuedAt } : e)));
}

/** Earliest take-back deadline among the child's held entries (null when none). */
export function nextHeldDeadline(q: QueueData, childId: ChildId): number | null {
  let min: number | null = null;
  for (const e of q.entries) if (e.childId === childId && e.state === 'held' && (min === null || e.heldUntil < min)) min = e.heldUntil;
  return min;
}

export function childrenWithWork(q: QueueData): ChildId[] {
  return [...new Set(q.entries.filter((e) => e.state === 'held' || e.state === 'queued').map((e) => e.childId))];
}

export function hasInFlight(q: QueueData, childId: ChildId): boolean {
  return q.entries.some((e) => e.childId === childId && e.state === 'sending');
}

export interface Batch {
  childId: ChildId;
  weekStartJdn: Jdn;
  entries: QueueEntry[];
}

/**
 * The next request for a child: queued entries of one week (the week of the oldest queued entry), at most
 * KIDS_LIMITS.maxMarksPerFlush, at most one per control. Held, sending and failed entries are not included.
 */
export function takeBatch(q: QueueData, childId: ChildId): Batch | null {
  const queued = q.entries.filter((e) => e.childId === childId && e.state === 'queued').sort((a, b) => a.queuedAt - b.queuedAt);
  const first = queued[0];
  if (!first) return null;
  const seen = new Set<string>();
  const entries: QueueEntry[] = [];
  for (const e of queued) {
    if (e.weekStartJdn !== first.weekStartJdn) continue;
    const k = `${e.mark.taskId}:${markDay(e.mark) ?? 'w'}`;
    if (seen.has(k)) continue;
    seen.add(k);
    entries.push(e);
    if (entries.length >= KIDS_LIMITS.maxMarksPerFlush) break;
  }
  return { childId, weekStartJdn: first.weekStartJdn, entries };
}

function setState(q: QueueData, ids: ReadonlySet<ClientMarkId>, state: QueueEntryState): QueueData {
  return replace(q, q.entries.map((e) => (ids.has(e.clientMarkId) ? { ...e, state } : e)));
}

export const markSending = (q: QueueData, ids: Iterable<ClientMarkId>): QueueData => setState(q, new Set(ids), 'sending');

/** No response (network error) or a retryable error: the entries go back to `queued`. */
export const revertSending = (q: QueueData, ids: Iterable<ClientMarkId>): QueueData => {
  const set = new Set(ids);
  return replace(q, q.entries.map((e) => (set.has(e.clientMarkId) && e.state === 'sending' ? { ...e, state: 'queued' as const } : e)));
};

export interface AppliedResults {
  queue: QueueData;
  /** Written now and confirmed: tile saved + celebration. */
  saved: QueueEntry[];
  /** The site already had it: tile saved, no celebration. */
  already: QueueEntry[];
  rejected: { entry: QueueEntry; reason: RejectReason }[];
  /** Failed/unverified and re-queued for the next flush. */
  retrying: QueueEntry[];
  /** Failed/unverified again: the tile shows "try again". */
  failed: QueueEntry[];
}

/** Apply one /api/marks response. Entries of the request without a result go back to `queued`. */
export function applyResults(q: QueueData, sent: readonly QueueEntry[], results: readonly MarkResult[]): AppliedResults {
  const byId = new Map(results.map((r) => [r.clientMarkId, r] as const));
  const out: AppliedResults = { queue: q, saved: [], already: [], rejected: [], retrying: [], failed: [] };
  const remove = new Set<ClientMarkId>();
  const update = new Map<ClientMarkId, QueueEntry>();
  for (const e of sent) {
    const r = byId.get(e.clientMarkId);
    if (!r) {
      update.set(e.clientMarkId, { ...e, state: 'queued' });
      continue;
    }
    switch (r.status) {
      case 'saved':
        out.saved.push(e);
        remove.add(e.clientMarkId);
        break;
      case 'already':
        out.already.push(e);
        remove.add(e.clientMarkId);
        break;
      case 'rejected':
        out.rejected.push({ entry: e, reason: r.reason });
        remove.add(e.clientMarkId);
        break;
      case 'failed':
      case 'unverified': {
        const attempts = e.attempts + 1;
        const next: QueueEntry = { ...e, attempts, state: attempts <= AUTO_RETRIES ? 'queued' : 'failed' };
        update.set(e.clientMarkId, next);
        (next.state === 'queued' ? out.retrying : out.failed).push(next);
        break;
      }
    }
  }
  out.queue = replace(
    q,
    q.entries.filter((e) => !remove.has(e.clientMarkId)).map((e) => update.get(e.clientMarkId) ?? e),
  );
  return out;
}

/** "Try again" on a failed tile. */
export function retryFailed(q: QueueData, clientMarkId: ClientMarkId, now: number): QueueData {
  return replace(q, q.entries.map((e) => (e.clientMarkId === clientMarkId && e.state === 'failed' ? { ...e, state: 'queued' as const, queuedAt: now } : e)));
}

export function dropWhere(q: QueueData, pred: (e: QueueEntry) => boolean): QueueData {
  if (!q.entries.some(pred)) return q;
  return replace(q, q.entries.filter((e) => !pred(e)));
}

export const dropIds = (q: QueueData, ids: Iterable<ClientMarkId>): QueueData => {
  const set = new Set(ids);
  return dropWhere(q, (e) => set.has(e.clientMarkId));
};

export const dropWeek = (q: QueueData, childId: ChildId, weekStartJdn: Jdn): QueueData =>
  dropWhere(q, (e) => e.childId === childId && e.weekStartJdn === weekStartJdn && e.state !== 'sending');

export const dropChild = (q: QueueData, childId: ChildId): QueueData => dropWhere(q, (e) => e.childId === childId && e.state !== 'sending');

/** Silently drop entries whose week or day has left the window (design §8.4). */
export function pruneToWindow(q: QueueData, w: KidsWindow): QueueData {
  return dropWhere(q, (e) => {
    if (e.state === 'sending') return false;
    if (!w.weekStartJdns.includes(e.weekStartJdn)) return true;
    const day = markDay(e.mark);
    return day !== null && (day < w.startJdn || day > w.endJdn);
  });
}

/** A queue is never sent under another account (design §8.4). */
export function forUser(q: QueueData, userId: string): QueueData {
  if (q.userId === userId && q.entries.every((e) => e.userId === userId)) return q;
  if (q.userId !== null && q.userId !== userId) return emptyQueue(userId);
  return { userId, entries: q.entries.filter((e) => e.userId === userId) };
}

/** App start: a request that was in flight when the tab closed is resent; expired held entries count as queued. */
export function onStart(q: QueueData, now: number): QueueData {
  return promoteHeld(replace(q, q.entries.map((e) => (e.state === 'sending' ? { ...e, state: 'queued' as const } : e))), now);
}

/** Whether a week (as the server last sent it) already shows a mark as done (a box in the wanted state, a number reached). */
export function weekShowsMark(week: KidsWeek, m: Mark): boolean {
  for (const item of week.items) {
    if (item.kind === 'daily') {
      if (m.kind !== 'dailyCheck' && m.kind !== 'dailyNumber') continue;
      const cell = item.cells.find((c) => c.jdn === m.dayJdn && (c.state === 'box' || c.state === 'number') && c.taskId === m.taskId);
      if (!cell) continue;
      if (cell.state === 'box') return m.kind === 'dailyCheck' && cell.checked === m.checked;
      if (cell.state === 'number') return m.kind === 'dailyNumber' && (cell.value ?? 0) >= m.value;
    } else if (item.taskId === m.taskId) {
      if (item.kind === 'weeklyCheckbox') return m.kind === 'weeklyCheck' && item.checked === m.checked;
      return m.kind === 'weeklyNumber' && (item.value ?? 0) >= m.value;
    }
  }
  return false;
}

/**
 * After a request whose outcome is unknown (network error), the week is re-fetched: marks it shows as done
 * are treated as saved (removed); the rest go back to `queued`.
 */
export function reconcile(q: QueueData, ids: Iterable<ClientMarkId>, week: KidsWeek): { queue: QueueData; saved: QueueEntry[] } {
  const set = new Set(ids);
  const saved: QueueEntry[] = [];
  const entries: QueueEntry[] = [];
  for (const e of q.entries) {
    if (set.has(e.clientMarkId) && e.childId === week.childId && e.weekStartJdn === week.weekStartJdn && e.state !== 'held') {
      if (weekShowsMark(week, e.mark)) {
        saved.push(e);
        continue;
      }
      entries.push(e.state === 'sending' ? { ...e, state: 'queued' } : e);
      continue;
    }
    entries.push(e);
  }
  return { queue: replace(q, entries), saved };
}

/**
 * Drop pending checks the server already shows in the wanted state (changed elsewhere) and numbers already reached.
 * Run after every fresh week.
 */
export function dropSatisfied(q: QueueData, week: KidsWeek): QueueData {
  return dropWhere(q, (e) => e.childId === week.childId && e.weekStartJdn === week.weekStartJdn && e.state !== 'sending' && e.state !== 'held' && weekShowsMark(week, e.mark));
}

// ───────────────────────── ids ─────────────────────────

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const CLIENT_MARK_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function newClientMarkId(): ClientMarkId {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += ID_ALPHABET[b % ID_ALPHABET.length];
  return s;
}

// ───────────────────────── storage adapter ─────────────────────────

export const QUEUE_STORAGE_KEY = 'kids:v1:queue';

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
/** Entries saved before unticking existed have no `checked`: they were ticks. */
const isCheckedField = (v: unknown): boolean => v === undefined || typeof v === 'boolean';

function validMark(m: unknown): m is Mark {
  if (!m || typeof m !== 'object') return false;
  const r = m as Record<string, unknown>;
  if (typeof r['clientMarkId'] !== 'string' || !CLIENT_MARK_ID_RE.test(r['clientMarkId'])) return false;
  if (typeof r['missionKey'] !== 'string' || !isInt(r['taskId'])) return false;
  switch (r['kind']) {
    case 'dailyCheck':
      return isInt(r['dayJdn']) && isCheckedField(r['checked']);
    case 'dailyNumber':
      return isInt(r['dayJdn']) && isInt(r['value']);
    case 'weeklyCheck':
      return isCheckedField(r['checked']);
    case 'weeklyNumber':
      return isInt(r['value']);
    default:
      return false;
  }
}

const STATES: readonly QueueEntryState[] = ['held', 'queued', 'sending', 'failed'];

function validEntry(e: unknown): e is QueueEntry {
  if (!e || typeof e !== 'object') return false;
  const r = e as Record<string, unknown>;
  return (
    typeof r['clientMarkId'] === 'string' &&
    typeof r['userId'] === 'string' &&
    isInt(r['childId']) &&
    isInt(r['weekStartJdn']) &&
    validMark(r['mark']) &&
    (r['mark'] as Mark).clientMarkId === r['clientMarkId'] &&
    STATES.includes(r['state'] as QueueEntryState) &&
    typeof r['heldUntil'] === 'number' &&
    isInt(r['attempts']) &&
    typeof r['queuedAt'] === 'number'
  );
}

function withChecked(e: QueueEntry): QueueEntry {
  const m = e.mark;
  if ((m.kind === 'dailyCheck' || m.kind === 'weeklyCheck') && typeof m.checked !== 'boolean') return { ...e, mark: { ...m, checked: true } };
  return e;
}

export function parseQueue(raw: string | null): QueueData {
  if (!raw) return emptyQueue();
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object') return emptyQueue();
    const r = v as Record<string, unknown>;
    const userId = typeof r['userId'] === 'string' ? r['userId'] : null;
    const entries = Array.isArray(r['entries']) ? r['entries'].filter(validEntry).map(withChecked) : [];
    return { userId, entries };
  } catch {
    return emptyQueue();
  }
}

export function loadQueue(storage: KeyValueStorage | null): QueueData {
  try {
    return parseQueue(storage?.getItem(QUEUE_STORAGE_KEY) ?? null);
  } catch {
    return emptyQueue();
  }
}

export function saveQueue(storage: KeyValueStorage | null, q: QueueData): void {
  try {
    storage?.setItem(QUEUE_STORAGE_KEY, JSON.stringify(q));
  } catch {
    /* storage full or blocked: the queue lives in memory only */
  }
}

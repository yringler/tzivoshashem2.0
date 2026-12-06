/**
 * Flush scheduler (docs/KIDS_APP_PLAN.md §3.6, design §8.2). Per child: one request in flight, at most
 * KIDS_LIMITS.maxMarksPerFlush marks and one week per request (several weeks → sequential requests).
 *
 * Triggers (called by the app): `schedule` after a tap (debounced), `flushNow` when leaving a day/tab, switching
 * child, "I'm done!", the page being hidden, coming back online, app start and the end of the Shabbos lock.
 * Paused while `isPaused()` (Shabbos lock, signed out, not connected).
 *
 * All side effects go through `FlusherDeps`, so the scheduling is unit-tested with fake timers and a fake api.
 */
import { ApiError } from '../api.js';
import { KIDS_LIMITS, type ChildId, type KidsWindow, type MarksRequest, type MarksResponse } from '../contract.js';
import {
  type AppliedResults,
  type Batch,
  type QueueData,
  applyResults,
  childrenWithWork,
  dropChild,
  dropIds,
  hasInFlight,
  markSending,
  nextHeldDeadline,
  promoteHeld,
  pruneToWindow,
  releaseHeld,
  revertSending,
  takeBatch,
} from './queue.js';

export type TimerHandle = unknown;

export interface FlusherDeps {
  getQueue(): QueueData;
  setQueue(q: QueueData): void;
  postMarks(req: MarksRequest, opts: { keepalive: boolean }): Promise<MarksResponse>;
  now(): number;
  setTimer(fn: () => void, ms: number): TimerHandle;
  clearTimer(h: TimerHandle): void;
  /** True while nothing may be sent (Shabbos lock, signed out, not connected). */
  isPaused(): boolean;
  /** Last window the server reported (entries outside it are dropped silently before sending). */
  getWindow(): KidsWindow | null;
  onResponse(batch: Batch, res: MarksResponse, applied: AppliedResults): void;
  /** Network failure: the batch is back in the queue; `batch` lets the app re-fetch the week to reconcile. */
  onNetworkError(batch: Batch): void;
  /** Any ApiError (after the queue has been updated). */
  onApiError(batch: Batch, err: ApiError): void;
  /** In-flight state changed (sync cloud). */
  onActivity(): void;
}

export const BACKOFF_MIN_MS = 5_000;
export const BACKOFF_MAX_MS = 60_000;

interface ChildTimers {
  debounce: TimerHandle | null;
  held: TimerHandle | null;
  backoff: TimerHandle | null;
}

export class Flusher {
  private readonly running = new Map<ChildId, Promise<void>>();
  private readonly again = new Set<ChildId>();
  private readonly timers = new Map<ChildId, ChildTimers>();
  private readonly backoffMs = new Map<ChildId, number>();
  /** Children waiting for a backoff timer: other triggers do not send for them before it fires. */
  private readonly backingOff = new Set<ChildId>();

  constructor(private readonly deps: FlusherDeps) {}

  /** Anything in flight right now? */
  get sending(): boolean {
    return this.running.size > 0;
  }

  isBackingOff(childId: ChildId): boolean {
    return this.backingOff.has(childId);
  }

  private t(childId: ChildId): ChildTimers {
    let t = this.timers.get(childId);
    if (!t) {
      t = { debounce: null, held: null, backoff: null };
      this.timers.set(childId, t);
    }
    return t;
  }

  private clear(childId: ChildId, which: keyof ChildTimers): void {
    const t = this.t(childId);
    const h = t[which];
    if (h !== null) this.deps.clearTimer(h);
    t[which] = null;
  }

  /** After a tap: flush flushDebounceMs after the last one. */
  schedule(childId: ChildId): void {
    this.clear(childId, 'debounce');
    this.t(childId).debounce = this.deps.setTimer(() => {
      this.t(childId).debounce = null;
      void this.flush(childId);
    }, KIDS_LIMITS.flushDebounceMs);
  }

  /** Flush now. `skipHold` sends taps still in their take-back window too. */
  flushNow(childId: ChildId, opts: { skipHold?: boolean; keepalive?: boolean } = {}): Promise<void> {
    if (opts.skipHold) this.deps.setQueue(releaseHeld(this.deps.getQueue(), childId));
    this.clear(childId, 'debounce');
    return this.flush(childId, opts.keepalive ?? false);
  }

  /** Flush every child with pending work (app start, online, Shabbos lock ended, page hidden). */
  flushAll(opts: { skipHold?: boolean; keepalive?: boolean; ignoreBackoff?: boolean } = {}): Promise<void> {
    if (opts.skipHold) this.deps.setQueue(releaseHeld(this.deps.getQueue()));
    const ids = childrenWithWork(this.deps.getQueue());
    if (opts.ignoreBackoff) for (const id of ids) this.resetBackoff(id);
    return Promise.all(ids.map((id) => this.flushNow(id, { keepalive: opts.keepalive ?? false }))).then(() => undefined);
  }

  resetBackoff(childId: ChildId): void {
    this.backoffMs.delete(childId);
    this.backingOff.delete(childId);
    this.clear(childId, 'backoff');
  }

  dispose(): void {
    for (const id of this.timers.keys()) {
      this.clear(id, 'debounce');
      this.clear(id, 'held');
      this.clear(id, 'backoff');
    }
  }

  private flush(childId: ChildId, keepalive = false): Promise<void> {
    const running = this.running.get(childId);
    if (running) {
      this.again.add(childId);
      return running;
    }
    const p = this.loop(childId, keepalive).finally(() => {
      this.running.delete(childId);
      this.deps.onActivity();
      if (this.again.delete(childId)) void this.flush(childId);
    });
    this.running.set(childId, p);
    this.deps.onActivity();
    return p;
  }

  private armHeldTimer(childId: ChildId): void {
    this.clear(childId, 'held');
    const deadline = nextHeldDeadline(this.deps.getQueue(), childId);
    if (deadline === null) return;
    this.t(childId).held = this.deps.setTimer(() => {
      this.t(childId).held = null;
      void this.flush(childId);
    }, Math.max(0, deadline - this.deps.now()));
  }

  private armBackoff(childId: ChildId, ms?: number): void {
    const prev = this.backoffMs.get(childId);
    const next = ms ?? (prev === undefined ? BACKOFF_MIN_MS : Math.min(BACKOFF_MAX_MS, prev * 2));
    this.backoffMs.set(childId, ms === undefined ? next : prev ?? BACKOFF_MIN_MS);
    this.backingOff.add(childId);
    this.clear(childId, 'backoff');
    this.t(childId).backoff = this.deps.setTimer(() => {
      this.t(childId).backoff = null;
      this.backingOff.delete(childId);
      void this.flush(childId);
    }, next);
  }

  private async loop(childId: ChildId, keepalive: boolean): Promise<void> {
    for (;;) {
      if (this.deps.isPaused() || this.backingOff.has(childId)) return;
      let q = this.deps.getQueue();
      const w = this.deps.getWindow();
      if (w) q = pruneToWindow(q, w);
      q = promoteHeld(q, this.deps.now());
      this.deps.setQueue(q);
      if (hasInFlight(q, childId)) return;
      const batch = takeBatch(q, childId);
      if (!batch) {
        this.armHeldTimer(childId);
        return;
      }
      const ids = batch.entries.map((e) => e.clientMarkId);
      this.deps.setQueue(markSending(this.deps.getQueue(), ids));
      const req: MarksRequest = { childId, weekStartJdn: batch.weekStartJdn, marks: batch.entries.map((e) => e.mark) };
      let res: MarksResponse;
      try {
        res = await this.deps.postMarks(req, { keepalive });
      } catch (e) {
        if (!this.handleError(batch, ids, e)) return;
        continue;
      }
      this.backoffMs.delete(childId);
      const applied = applyResults(this.deps.getQueue(), batch.entries, res.results);
      this.deps.setQueue(applied.queue);
      this.deps.onResponse(batch, res, applied);
    }
  }

  /** @returns true when the loop may continue with the next batch. */
  private handleError(batch: Batch, ids: string[], e: unknown): boolean {
    const childId = batch.childId;
    if (!(e instanceof ApiError)) {
      this.deps.setQueue(revertSending(this.deps.getQueue(), ids));
      this.armBackoff(childId);
      this.deps.onNetworkError(batch);
      return false;
    }
    switch (e.code) {
      case 'outside_window':
      case 'bad_request':
      case 'no_missions':
        // Drop the batch silently and go on with the rest.
        this.deps.setQueue(dropIds(this.deps.getQueue(), ids));
        this.deps.onApiError(batch, e);
        return true;
      case 'not_your_child':
        this.deps.setQueue(dropChild(dropIds(this.deps.getQueue(), ids), childId));
        this.deps.onApiError(batch, e);
        return false;
      case 'busy':
      case 'rate_limited':
        this.deps.setQueue(revertSending(this.deps.getQueue(), ids));
        this.armBackoff(childId, Math.max(1, e.retryAfter ?? 5) * 1000);
        this.deps.onApiError(batch, e);
        return false;
      case 'signed_out':
      case 'not_connected':
      case 'reconnect':
      case 'th_rejected':
      case 'cross_origin':
        // Kept for after the parent has fixed it; the app pauses the flusher.
        this.deps.setQueue(revertSending(this.deps.getQueue(), ids));
        this.deps.onApiError(batch, e);
        return false;
      default:
        // site_unreachable, site_changed, server_*: keep, retry later.
        this.deps.setQueue(revertSending(this.deps.getQueue(), ids));
        this.armBackoff(childId);
        this.deps.onApiError(batch, e);
        return false;
    }
  }
}

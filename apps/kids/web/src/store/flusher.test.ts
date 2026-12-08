import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NetworkError } from '../api.js';
import { KIDS_LIMITS, type MarksRequest, type MarksResponse } from '../contract.js';
import { computeWindow } from '../model/window.js';
import { TODAY, WEEK, sampleWeek } from '../testing/fixtures.js';
import { BACKOFF_MIN_MS, Flusher } from './flusher.js';
import { type QueueData, emptyQueue, tapCheck } from './queue.js';

let n = 0;
const id = () => `id_${String(++n).padStart(6, '0')}`;

function setup(post: (req: MarksRequest) => Promise<MarksResponse>) {
  let queue: QueueData = emptyQueue('u1');
  let paused = false;
  const calls: MarksRequest[] = [];
  const events: string[] = [];
  const f = new Flusher({
    getQueue: () => queue,
    setQueue: (q) => {
      queue = q;
    },
    postMarks: (req) => {
      calls.push(req);
      return post(req);
    },
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    isPaused: () => paused,
    getWindow: () => computeWindow(TODAY),
    onResponse: () => events.push('response'),
    onNetworkError: () => events.push('network'),
    onApiError: (_b, e) => events.push(`api:${e.code}`),
    onActivity: () => undefined,
  });
  const tap = (taskId: number, childId = 1) => {
    queue = tapCheck(queue, { userId: 'u1', childId, weekStartJdn: WEEK, missionKey: `k${taskId}`, taskId, dayJdn: TODAY }, false, Date.now(), id).queue;
    f.schedule(childId);
  };
  return {
    f,
    tap,
    calls,
    events,
    get queue() {
      return queue;
    },
    pause: (v: boolean) => {
      paused = v;
    },
  };
}

const ok = (req: MarksRequest): Promise<MarksResponse> =>
  Promise.resolve({ results: req.marks.map((m) => ({ clientMarkId: m.clientMarkId, status: 'saved' as const })), week: sampleWeek(), today: { todayJdn: TODAY, source: 'client' }, awards: { medal: false, rank: null } });

describe('Flusher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends once, after the take-back window and the debounce, all taps together', async () => {
    const s = setup(ok);
    s.tap(1);
    await vi.advanceTimersByTimeAsync(2000);
    s.tap(2);
    await vi.advanceTimersByTimeAsync(KIDS_LIMITS.flushDebounceMs - 1);
    expect(s.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.marks.map((m) => m.taskId)).toEqual([1, 2]);
    expect(s.queue.entries).toHaveLength(0);
  });

  it('a cancelled tap is never sent', async () => {
    const s = setup(ok);
    s.tap(1);
    s.tap(1); // take back
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.calls).toHaveLength(0);
  });

  it('flushNow with skipHold sends held taps at once', async () => {
    const s = setup(ok);
    s.tap(1);
    await s.f.flushNow(1, { skipHold: true });
    expect(s.calls).toHaveLength(1);
  });

  it('nothing is sent while paused (Shabbos lock)', async () => {
    const s = setup(ok);
    s.pause(true);
    s.tap(1);
    await s.f.flushNow(1, { skipHold: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.calls).toHaveLength(0);
    s.pause(false);
    await s.f.flushAll();
    expect(s.calls).toHaveLength(1);
  });

  it('splits more than 30 marks into sequential requests', async () => {
    const s = setup(ok);
    for (let i = 0; i < KIDS_LIMITS.maxMarksPerFlush + 3; i++) s.tap(100 + i);
    await s.f.flushNow(1, { skipHold: true });
    expect(s.calls.map((c) => c.marks.length)).toEqual([KIDS_LIMITS.maxMarksPerFlush, 3]);
  });

  it('one request in flight per child', async () => {
    const pending: (() => void)[] = [];
    const s = setup((req) => new Promise((r) => pending.push(() => void ok(req).then(r))));
    s.tap(1);
    const p = s.f.flushNow(1, { skipHold: true });
    s.tap(2);
    void s.f.flushNow(1, { skipHold: true });
    expect(s.calls).toHaveLength(1);
    pending.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls).toHaveLength(2);
    pending.shift()?.();
    await p;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls).toHaveLength(2);
    expect(s.queue.entries).toHaveLength(0);
  });

  it('network error: back to queued, then retried with backoff', async () => {
    let fail = true;
    const s = setup((req) => (fail ? Promise.reject(new NetworkError('offline')) : ok(req)));
    s.tap(1);
    await s.f.flushNow(1, { skipHold: true });
    expect(s.events).toEqual(['network']);
    expect(s.queue.entries[0]?.state).toBe('queued');
    fail = false;
    await vi.advanceTimersByTimeAsync(BACKOFF_MIN_MS + 10);
    expect(s.calls).toHaveLength(2);
    expect(s.queue.entries).toHaveLength(0);
  });

  it('429: waits retryAfter seconds', async () => {
    let fail = true;
    const s = setup((req) => (fail ? Promise.reject(new ApiError(429, 'rate_limited', 'slow down', 20)) : ok(req)));
    s.tap(1);
    await s.f.flushNow(1, { skipHold: true });
    fail = false;
    await vi.advanceTimersByTimeAsync(19_000);
    expect(s.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(s.calls).toHaveLength(2);
  });

  it('401 keeps the queue and stops', async () => {
    const s = setup(() => Promise.reject(new ApiError(401, 'signed_out', 'no', null)));
    s.tap(1);
    await s.f.flushNow(1, { skipHold: true });
    expect(s.events).toEqual(['api:signed_out']);
    expect(s.queue.entries[0]?.state).toBe('queued');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.calls).toHaveLength(1);
  });

  it('outside_window drops the batch silently', async () => {
    const s = setup(() => Promise.reject(new ApiError(403, 'outside_window', 'old', null)));
    s.tap(1);
    await s.f.flushNow(1, { skipHold: true });
    expect(s.queue.entries).toHaveLength(0);
  });
});

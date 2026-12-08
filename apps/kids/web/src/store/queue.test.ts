import { describe, expect, it } from 'vitest';
import { KIDS_LIMITS, type Mark } from '../contract.js';
import { computeWindow } from '../model/window.js';
import { TODAY, WEEK, sampleWeek } from '../testing/fixtures.js';
import {
  type MarkTarget,
  type QueueData,
  CLIENT_MARK_ID_RE,
  applyResults,
  dropSatisfied,
  emptyQueue,
  entryFor,
  forUser,
  markSending,
  newClientMarkId,
  onStart,
  parseQueue,
  promoteHeld,
  pruneToWindow,
  reconcile,
  releaseHeld,
  retryFailed,
  revertSending,
  setNumber,
  takeBatch,
  tapCheck,
} from './queue.js';

let n = 0;
const id = () => `id_${String(++n).padStart(6, '0')}`;
const T0 = 1_000_000;
const target = (taskId: number, dayJdn: number | null = TODAY, childId = 1): MarkTarget => ({ userId: 'u1', childId, weekStartJdn: WEEK, missionKey: `k${taskId}`, taskId, dayJdn });

describe('take-back window', () => {
  it('a tap is held, and a second tap while held cancels it', () => {
    let q = emptyQueue('u1');
    const a = tapCheck(q, target(1), false, T0, id);
    expect(a.outcome).toBe('tick');
    q = a.queue;
    expect(q.entries[0]?.state).toBe('held');
    expect(q.entries[0]?.heldUntil).toBe(T0 + KIDS_LIMITS.takeBackMs);
    expect(q.entries[0]?.mark.kind).toBe('dailyCheck');
    const b = tapCheck(q, target(1), false, T0 + 1000, id);
    expect(b.outcome).toBe('cancelled');
    expect(b.queue.entries).toHaveLength(0);
  });

  it('weekly checks have no day', () => {
    const q = tapCheck(emptyQueue('u1'), target(9, null), false, T0, id).queue;
    expect(q.entries[0]?.mark).toMatchObject({ kind: 'weeklyCheck', taskId: 9 });
    expect('dayJdn' in (q.entries[0]?.mark ?? {})).toBe(false);
  });

  it('held → queued once the window passes; nothing earlier', () => {
    const q = tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue;
    expect(promoteHeld(q, T0 + 4999).entries[0]?.state).toBe('held');
    expect(promoteHeld(q, T0 + 5000).entries[0]?.state).toBe('queued');
  });

  it('a tap on a queued (not yet sent) tick still takes it back', () => {
    const q = promoteHeld(tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue, T0 + 6000);
    const r = tapCheck(q, target(1), false, T0 + 7000, id);
    expect(r.outcome).toBe('cancelled');
    expect(r.queue.entries).toHaveLength(0);
  });

  it('a tap on a ticked box queues an untick; tapping again takes the untick back', () => {
    const a = tapCheck(emptyQueue('u1'), target(1), true, T0, id);
    expect(a.outcome).toBe('untick');
    expect(a.queue.entries[0]?.mark).toMatchObject({ kind: 'dailyCheck', checked: false });
    expect(a.queue.entries[0]?.state).toBe('held');
    const b = tapCheck(a.queue, target(1), true, T0 + 100, id);
    expect(b.outcome).toBe('cancelled');
    expect(b.queue.entries).toHaveLength(0);
  });

  it('while a mark is sending, a tap queues the opposite of what it is sending', () => {
    let q = promoteHeld(tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue, T0 + 6000);
    q = markSending(q, q.entries.map((e) => e.clientMarkId));
    const r = tapCheck(q, target(1), false, T0 + 7000, id);
    expect(r.outcome).toBe('untick');
    expect(r.queue.entries.map((e) => [e.state, (e.mark as { checked: boolean }).checked])).toEqual([
      ['sending', true],
      ['held', false],
    ]);
    expect(entryFor(r.queue, 1, 1, TODAY)?.state).toBe('held');
  });

  it('an untick is satisfied once the server shows the box empty', () => {
    const week = sampleWeek();
    const item = week.items.find((i) => i.kind === 'daily' && i.cells.some((c) => c.state === 'box' && c.jdn === TODAY));
    const cell = item?.kind === 'daily' ? item.cells.find((c) => c.jdn === TODAY) : undefined;
    if (!item || cell?.state !== 'box') throw new Error('fixture');
    const tg = { ...target(cell.taskId), childId: week.childId, missionKey: item.key, weekStartJdn: week.weekStartJdn };
    let q = promoteHeld(tapCheck(emptyQueue('u1'), tg, true, T0, id).queue, T0 + 6000);
    cell.checked = true;
    expect(dropSatisfied(q, week).entries).toHaveLength(1);
    cell.checked = false;
    q = dropSatisfied(q, week);
    expect(q.entries).toHaveLength(0);
  });

  it('queue entries saved before unticking existed load as ticks', () => {
    const q = tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue;
    const raw = JSON.parse(JSON.stringify(q)) as { entries: { mark: Record<string, unknown> }[] };
    delete raw.entries[0]?.mark['checked'];
    expect(parseQueue(JSON.stringify(raw)).entries[0]?.mark).toMatchObject({ kind: 'dailyCheck', checked: true });
  });

  it('releaseHeld skips the window for one child only', () => {
    let q = tapCheck(emptyQueue('u1'), target(1, TODAY, 1), false, T0, id).queue;
    q = tapCheck(q, target(2, TODAY, 2), false, T0, id).queue;
    q = releaseHeld(q, 1);
    expect(q.entries.map((e) => e.state)).toEqual(['queued', 'held']);
  });
});

describe('numbers', () => {
  it('counter: never below the saved value, equal deletes the entry', () => {
    let q: QueueData = emptyQueue('u1');
    q = setNumber(q, target(5), 4, 3, T0, id).queue;
    expect(q.entries[0]?.mark).toMatchObject({ kind: 'dailyNumber', value: 4 });
    q = setNumber(q, target(5), 5, 3, T0 + 100, id).queue;
    expect(q.entries).toHaveLength(1);
    expect(q.entries[0]?.mark).toMatchObject({ value: 5 });
    expect(q.entries[0]?.heldUntil).toBe(T0 + 100 + KIDS_LIMITS.takeBackMs);
    const r = setNumber(q, target(5), 3, 3, T0 + 200, id);
    expect(r.outcome).toBe('cleared');
    expect(r.queue.entries).toHaveLength(0);
  });

  it('number pad: 0, empty or not higher queues nothing; values clamp to 999', () => {
    expect(setNumber(emptyQueue('u1'), target(5, null), 0, null, T0, id).outcome).toBe('unchanged');
    expect(setNumber(emptyQueue('u1'), target(5, null), 7, 7, T0, id).outcome).toBe('unchanged');
    const q = setNumber(emptyQueue('u1'), target(5, null), 5000, null, T0, id).queue;
    expect(q.entries[0]?.mark).toMatchObject({ kind: 'weeklyNumber', value: 999 });
  });
});

describe('batches and results', () => {
  function queued(count: number, week = WEEK): QueueData {
    let q = emptyQueue('u1');
    for (let i = 0; i < count; i++) q = tapCheck(q, { ...target(1000 + i), weekStartJdn: week }, false, T0 + i, id).queue;
    return promoteHeld(q, T0 + 10_000);
  }

  it('splits at maxMarksPerFlush and keeps one week per request', () => {
    let q = queued(KIDS_LIMITS.maxMarksPerFlush + 5);
    const older = tapCheck(emptyQueue('u1'), { ...target(1), weekStartJdn: WEEK - 7 }, false, T0 - 1, id).queue.entries;
    q = promoteHeld({ ...q, entries: [...q.entries, ...older] }, T0 + 10_000);
    const b1 = takeBatch(q, 1);
    expect(b1?.weekStartJdn).toBe(WEEK - 7);
    expect(b1?.entries).toHaveLength(1);
    q = markSending(q, b1?.entries.map((e) => e.clientMarkId) ?? []);
    const b2 = takeBatch(q, 1);
    expect(b2?.weekStartJdn).toBe(WEEK);
    expect(b2?.entries).toHaveLength(KIDS_LIMITS.maxMarksPerFlush);
  });

  it('applies results: saved/already/rejected removed, failed retried once then kept as failed', () => {
    let q = queued(5);
    const b = takeBatch(q, 1);
    if (!b) throw new Error('no batch');
    q = markSending(q, b.entries.map((e) => e.clientMarkId));
    const [a, c, d, e, f] = b.entries.map((x) => x.clientMarkId) as [string, string, string, string, string];
    const r = applyResults(q, b.entries, [
      { clientMarkId: a, status: 'saved' },
      { clientMarkId: c, status: 'already' },
      { clientMarkId: d, status: 'rejected', reason: 'not_found' },
      { clientMarkId: e, status: 'failed' },
      { clientMarkId: f, status: 'unverified' },
    ]);
    expect(r.saved).toHaveLength(1);
    expect(r.already).toHaveLength(1);
    expect(r.rejected[0]?.reason).toBe('not_found');
    expect(r.retrying).toHaveLength(2);
    expect(r.queue.entries.map((x) => x.state)).toEqual(['queued', 'queued']);
    // second failure → failed, waits for a tap
    const b2 = takeBatch(r.queue, 1);
    if (!b2) throw new Error('no batch');
    const r2 = applyResults(markSending(r.queue, [e, f]), b2.entries, [
      { clientMarkId: e, status: 'failed' },
      { clientMarkId: f, status: 'saved' },
    ]);
    expect(r2.failed).toHaveLength(1);
    expect(r2.queue.entries).toHaveLength(1);
    expect(r2.queue.entries[0]?.state).toBe('failed');
    expect(takeBatch(r2.queue, 1)).toBeNull();
    // tap the failed tile = try again
    const again = tapCheck(r2.queue, target(1003), false, T0 + 20_000, id);
    expect(again.outcome).toBe('retried');
    expect(retryFailed(r2.queue, e, T0).entries[0]?.state).toBe('queued');
  });

  it('a missing result puts the entry back in the queue; revertSending too', () => {
    let q = queued(2);
    const b = takeBatch(q, 1);
    if (!b) throw new Error('no batch');
    q = markSending(q, b.entries.map((e) => e.clientMarkId));
    const r = applyResults(q, b.entries, []);
    expect(r.queue.entries.every((e) => e.state === 'queued')).toBe(true);
    expect(revertSending(q, b.entries.map((e) => e.clientMarkId)).entries.every((e) => e.state === 'queued')).toBe(true);
  });

  it('entryFor prefers the editable entry over the one in flight', () => {
    let q = setNumber(emptyQueue('u1'), target(5), 4, null, T0, id, { hold: false }).queue;
    q = markSending(q, [q.entries[0]?.clientMarkId ?? '']);
    q = setNumber(q, target(5), 6, null, T0 + 10, id).queue;
    expect(q.entries).toHaveLength(2);
    expect(entryFor(q, 1, 5, TODAY)?.state).toBe('held');
  });
});

describe('hygiene', () => {
  it('drops entries outside the window', () => {
    const w = computeWindow(TODAY);
    let q = tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue;
    q = tapCheck(q, { ...target(2, w.startJdn - 1), weekStartJdn: WEEK - 21 }, false, T0, id).queue;
    q = tapCheck(q, target(3, TODAY + 1), false, T0, id).queue;
    expect(pruneToWindow(q, w).entries.map((e) => e.mark.taskId)).toEqual([1]);
  });

  it('discards a queue from another account', () => {
    const q = tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue;
    expect(forUser(q, 'u1')).toBe(q);
    expect(forUser(q, 'u2').entries).toHaveLength(0);
    expect(forUser(q, 'u2').userId).toBe('u2');
  });

  it('on start: sending → queued, expired held → queued', () => {
    let q = tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue;
    q = tapCheck(q, target(2), false, T0 + 60_000, id).queue;
    q = markSending(q, [q.entries[0]?.clientMarkId ?? '']);
    expect(onStart(q, T0 + 61_000).entries.map((e) => e.state)).toEqual(['queued', 'held']);
  });

  it('reconcile: marks the fresh week shows are saved, the rest re-queued', () => {
    const week = sampleWeek();
    // 'מודה אני' (taskBase 200) is checked on day 0 and 1 in the fixture
    let q = emptyQueue('u1');
    q = tapCheck(q, { ...target(200, WEEK), childId: 10001 }, false, T0, id).queue;
    q = tapCheck(q, { ...target(202, WEEK + 2), childId: 10001 }, false, T0, id).queue;
    q = markSending(q, q.entries.map((e) => e.clientMarkId));
    const r = reconcile(q, q.entries.map((e) => e.clientMarkId), week);
    expect(r.saved.map((e) => e.mark.taskId)).toEqual([200]);
    expect(r.queue.entries.map((e) => [e.mark.taskId, e.state])).toEqual([[202, 'queued']]);
  });
});

describe('storage', () => {
  it('round-trips and drops malformed entries', () => {
    const q = tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue;
    const raw = JSON.stringify({ ...q, entries: [...q.entries, { junk: true }, { ...q.entries[0], mark: { kind: 'delete' } }] });
    expect(parseQueue(raw)).toEqual(q);
    expect(parseQueue('not json')).toEqual(emptyQueue());
    expect(parseQueue(null)).toEqual(emptyQueue());
  });

  it('ids match the contract pattern', () => {
    for (let i = 0; i < 20; i++) expect(newClientMarkId()).toMatch(CLIENT_MARK_ID_RE);
  });

  it('marks never express a removal', () => {
    const kinds = new Set<Mark['kind']>(['dailyCheck', 'dailyNumber', 'weeklyCheck', 'weeklyNumber']);
    const q = setNumber(tapCheck(emptyQueue('u1'), target(1), false, T0, id).queue, target(2), 3, null, T0, id).queue;
    for (const e of q.entries) {
      expect(kinds.has(e.mark.kind)).toBe(true);
      if ('value' in e.mark) expect(e.mark.value).toBeGreaterThan(0);
    }
  });
});

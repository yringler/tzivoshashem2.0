import { describe, expect, it } from 'vitest';
import { type AppState, store, syncState } from './app.js';
import type { QueueEntry, QueueEntryState } from './queue.js';

const entry = (state: QueueEntryState): QueueEntry => ({
  clientMarkId: `m-${state}`,
  userId: 'u',
  childId: 1,
  weekStartJdn: 2461379,
  mark: { clientMarkId: `m-${state}`, missionKey: '1:0', taskId: 1, kind: 'dailyCheck', dayJdn: 2461379, checked: true },
  state,
  heldUntil: 0,
  attempts: 0,
  queuedAt: 0,
});

const withQueue = (states: QueueEntryState[], patch: Partial<AppState> = {}): AppState => ({
  ...store.getState(),
  online: true,
  networkDown: false,
  sending: false,
  queue: { userId: 'u', entries: states.map(entry) },
  ...patch,
});

describe('sync cloud', () => {
  it('ok only when nothing is pending or failed', () => {
    expect(syncState(withQueue([]))).toBe('ok');
    expect(syncState(withQueue(['queued']))).toBe('waiting');
    expect(syncState(withQueue(['held']))).toBe('waiting');
  });
  it('a failed mark is a problem, never "everything is saved" (design §3.4)', () => {
    expect(syncState(withQueue(['failed']))).toBe('problem');
    expect(syncState(withQueue(['failed', 'queued']))).toBe('problem');
  });
  it('offline and sending win', () => {
    expect(syncState(withQueue(['failed'], { networkDown: true }))).toBe('off');
    expect(syncState(withQueue(['failed'], { sending: true }))).toBe('sending');
  });
});

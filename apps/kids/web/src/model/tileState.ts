/** What a tile shows, from the server's state plus the device queue (design §3.4 tile states). Pure. */
import type { QueueEntryState } from '../store/queue.js';

export type TileState = 'empty' | 'held' | 'saving' | 'saved' | 'failed' | 'locked';

export interface TileInput {
  /** Box checked, or number > 0, on the server's latest week. */
  serverDone: boolean;
  /** The server would accept a mark now. */
  writable: boolean;
  /** The week is closed (read-only) for this session. */
  closed: boolean;
  /** 'check' tiles are done once; 'number' tiles can still be raised after a save. */
  control: 'check' | 'number';
}

function fromEntry(s: QueueEntryState): TileState {
  switch (s) {
    case 'held':
      return 'held';
    case 'queued':
    case 'sending':
      return 'saving';
    case 'failed':
      return 'failed';
  }
}

export function tileState(t: TileInput, entry: QueueEntryState | null): TileState {
  if (t.control === 'check') {
    if (t.serverDone) return 'saved';
    if (entry && !t.closed) return fromEntry(entry);
    return !t.writable || t.closed ? 'locked' : 'empty';
  }
  if (entry && !t.closed) return fromEntry(entry);
  if (t.serverDone) return 'saved';
  return !t.writable || t.closed ? 'locked' : 'empty';
}

/** A tile counts as done for progress rings and tallies (optimistic: a pending tap counts). */
export function countsAsDone(s: TileState): boolean {
  return s === 'saved' || s === 'held' || s === 'saving';
}

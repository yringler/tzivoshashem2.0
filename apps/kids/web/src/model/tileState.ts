/** What a tile shows, from the server's state plus the device queue (design §3.4 tile states). Pure. */
import type { QueueEntryState } from '../store/queue.js';

export type TileState = 'empty' | 'held' | 'saving' | 'saved' | 'failed' | 'locked';

/** The tile's queue entry: its state and, for a check tile, the wanted box state (null for numbers). */
export interface TileEntry {
  state: QueueEntryState;
  checked: boolean | null;
}

export interface TileInput {
  /** Box checked, or number > 0, on the server's latest week. */
  serverDone: boolean;
  /** The server would accept a mark now. */
  writable: boolean;
  /** The week is closed (read-only) for this session. */
  closed: boolean;
  /** 'check' tiles toggle (tick / untick); 'number' tiles can still be raised after a save. */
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

export function tileState(t: TileInput, entry: TileEntry | null): TileState {
  if (t.control === 'check') {
    const resting: TileState = t.serverDone ? 'saved' : !t.writable || t.closed ? 'locked' : 'empty';
    if (!entry || t.closed) return resting;
    // Already in the wanted state on the server (changed elsewhere, or the reply is on its way): show the server.
    const want = entry.checked ?? true;
    if (want === t.serverDone) return resting;
    if (want) return fromEntry(entry.state);
    // A pending untick looks empty at once (optimistic); only a failure shows.
    return entry.state === 'failed' ? 'failed' : 'empty';
  }
  if (entry && !t.closed) return fromEntry(entry.state);
  if (t.serverDone) return 'saved';
  return !t.writable || t.closed ? 'locked' : 'empty';
}

/** A tile counts as done for progress rings and tallies (optimistic: a pending tap counts). */
export function countsAsDone(s: TileState): boolean {
  return s === 'saved' || s === 'held' || s === 'saving';
}

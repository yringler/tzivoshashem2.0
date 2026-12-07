/**
 * Per-isolate state for flushes: "one flush per child at a time" and the memory of past weeks the official site
 * refused to keep writes for. Neither is shared between isolates; that is acceptable because writes are additive and
 * idempotent (a second isolate can at worst repeat a write that is already there).
 *
 * Known gap: number writes (add_mark) overwrite. Two devices sending different values for the same number at the same
 * moment can land on different isolates; if the lower write lands last it wins. handleMarks narrows this by rewriting
 * a number once when the re-fetch shows it below what it wrote, but a race where the higher write's re-fetch runs
 * before the lower write lands is not covered. A D1-backed per-child lease would close it (not built: rare, and a
 * parent can fix the number on tzivoshashem.com).
 */
import type { ChildId, Jdn } from '@th/core/types';
import { TtlLru } from '@th/server/lru';
import { KIDS_SERVER } from './limits.js';

export class FlushLocks {
  private readonly held = new Set<string>();

  /** Takes the lock for this user's child, or returns null if a flush for it is already running. */
  tryAcquire(userId: string, childId: ChildId): (() => void) | null {
    const key = `${userId}:${childId}`;
    if (this.held.has(key)) return null;
    this.held.add(key);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.held.delete(key);
    };
  }

  isHeld(userId: string, childId: ChildId): boolean {
    return this.held.has(`${userId}:${childId}`);
  }
}

export class ClosedWeeks {
  private readonly lru = new TtlLru<string, true>(KIDS_SERVER.closedWeekMax, KIDS_SERVER.closedWeekTtlMs);

  private static key(userId: string, childId: ChildId, weekStartJdn: Jdn): string {
    return `${userId}:${childId}:${weekStartJdn}`;
  }

  isClosed(userId: string, childId: ChildId, weekStartJdn: Jdn, nowMs: number): boolean {
    return this.lru.get(ClosedWeeks.key(userId, childId, weekStartJdn), nowMs) === true;
  }

  close(userId: string, childId: ChildId, weekStartJdn: Jdn, nowMs: number): void {
    this.lru.set(ClosedWeeks.key(userId, childId, weekStartJdn), true, nowMs);
  }
}

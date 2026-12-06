/** Small bounded LRU map with a per-entry TTL (per-isolate caches). */
export class TtlLru<K, V> {
  private readonly m = new Map<K, { v: V; at: number }>();

  constructor(
    private readonly max: number,
    private readonly ttlMs: number,
  ) {}

  get(k: K, nowMs: number): V | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (nowMs - e.at >= this.ttlMs) {
      this.m.delete(k);
      return undefined;
    }
    // refresh recency (not age)
    this.m.delete(k);
    this.m.set(k, e);
    return e.v;
  }

  set(k: K, v: V, nowMs: number): void {
    this.m.delete(k);
    this.m.set(k, { v, at: nowMs });
    while (this.m.size > this.max) {
      const oldest = this.m.keys().next();
      if (oldest.done) break;
      this.m.delete(oldest.value);
    }
  }

  delete(k: K): void {
    this.m.delete(k);
  }

  get size(): number {
    return this.m.size;
  }
}

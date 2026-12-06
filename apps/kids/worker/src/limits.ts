/**
 * Kids Worker rate limits (app_rate_limit table). Keys are `${bucket}:${userId}`, so account deletion in the sheets
 * app clears them. `connect` and the magic-link buckets are shared with the sheets app (@th/server/handlers).
 */
import type { RateRule } from '@th/server/store';

export const KIDS_RATE = {
  /** children + week reads (each week read is one official-site page fetch) */
  kidsRead: { window: 3600, max: 400 },
  /** POST /api/marks requests */
  kidsFlush: { window: 3600, max: 120 },
  /** marks submitted per day (cost = batch size), design §8.3 */
  kidsMarks: { window: 24 * 3600, max: 600 },
} as const satisfies Record<string, RateRule>;

/** Per-flush body limit and the lock/closed-week memory sizes. */
export const KIDS_SERVER = {
  closedWeekTtlMs: 6 * 3600 * 1000,
  closedWeekMax: 2000,
  busyRetryAfterS: 2,
  /** Between official-site writes, as in the sheets app. */
  writeDelayMs: 250,
} as const;

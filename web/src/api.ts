/** Typed calls to the Worker's JSON API (same origin, cookie auth). */
import type { SheetLayout } from '../../core/layout.js';
import type { Jdn, ScannedSheet, SyncPlan, WriteOp } from '../../core/types.js';
import type { NumberReading } from '../../scan/claude.js';
import type { ReviewItem } from '../../scan/toSheet.js';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: { method?: 'GET' | 'POST'; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    credentials: 'same-origin',
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: init?.body !== undefined ? JSON.stringify(init.body) : null,
  });
  if (res.status === 401) {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    throw new ApiError(401, 'Signed out', {});
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* non-JSON */
  }
  if (!res.ok) throw new ApiError(res.status, typeof body['error'] === 'string' ? body['error'] : `HTTP ${res.status}`, body);
  return body as T;
}

export interface ChildSummary {
  id: number;
  first: string;
  last: string;
  firstHe: string;
  lastHe: string;
  grade: string;
  rank: string;
}
export interface MissionInfo {
  key: string;
  section: string;
  name: string;
  kind: string;
}
export interface PlanResponse {
  plan: SyncPlan;
  layoutMismatch: boolean;
  liveLayoutHash: string;
  missions: MissionInfo[];
}
export interface ApplyResponse {
  done: WriteOp[];
  failed: { op: WriteOp; error: string }[];
  unverified: WriteOp[];
  plan: SyncPlan;
}
export interface OfficialResponse {
  sheet: ScannedSheet;
  review: ReviewItem[];
  plan: SyncPlan;
  missions: MissionInfo[];
  weekStartJdn: Jdn;
  parsha: string | null;
}

export const api = {
  children: () => call<{ children: ChildSummary[]; todayJdn: Jdn; currentWeekJdn: Jdn }>('/api/children'),
  layout: async (hash: string): Promise<SheetLayout | null> => {
    try {
      return await call<SheetLayout>(`/api/layout/${encodeURIComponent(hash)}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  readNumbers: (crops: { missionKey: string; dayIndex?: number; png: string }[], context: { missionKey: string; name: string }[]) =>
    call<{ readings: NumberReading[] }>('/api/read-numbers', { method: 'POST', body: { crops, context } }),
  plan: (sheet: ScannedSheet, allowRemovals: boolean) => call<PlanResponse>('/api/plan', { method: 'POST', body: { sheet, allowRemovals } }),
  apply: (sheet: ScannedSheet, allowRemovals: boolean, expectedOps: WriteOp[]) =>
    call<ApplyResponse>('/api/apply', { method: 'POST', body: { sheet, allowRemovals, expectedOps } }),
  scanOfficial: (body: { childId: number; week?: Jdn; mediaType: string; image: string; allowRemovals: boolean }) =>
    call<OfficialResponse>('/api/scan-official', { method: 'POST', body }),
};

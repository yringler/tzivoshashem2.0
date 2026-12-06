/** Typed calls to the Worker's JSON API (same origin, Better Auth session cookie). */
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

/** Called when the server says the session is gone or the site account must be (re)connected. */
let onAuthProblem: (e: ApiError) => void = () => undefined;
export function setAuthProblemHandler(fn: (e: ApiError) => void): void {
  onAuthProblem = fn;
}

export const errorCode = (e: unknown): string | null => (e instanceof ApiError && typeof e.body['code'] === 'string' ? e.body['code'] : null);

async function call<T>(path: string, init?: { method?: 'GET' | 'POST'; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    credentials: 'same-origin',
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: init?.body !== undefined ? JSON.stringify(init.body) : null,
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    const err = new ApiError(res.status, typeof body['error'] === 'string' ? body['error'] : `HTTP ${res.status}`, body);
    const code = errorCode(err);
    if (res.status === 401 || code === 'not_connected' || code === 'reconnect') onAuthProblem(err);
    throw err;
  }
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

export interface Me {
  email: string;
  connected: boolean;
  ai: { usedToday: number; dailyLimit: number };
}

/** Matches the server's LIMITS.maxCrops. */
export const MAX_CROPS_PER_CALL = 60;

export const api = {
  me: () => call<Me>('/api/me'),
  requestLink: (email: string) => call<{ status: boolean }>('/api/auth/sign-in/magic-link', { method: 'POST', body: { email, callbackURL: '/' } }),
  signOut: () => call<{ success: boolean }>('/api/auth/sign-out', { method: 'POST', body: {} }),
  connect: (password: string) => call<{ connected: true }>('/api/th/connect', { method: 'POST', body: { password } }),
  disconnect: () => call<{ connected: false }>('/api/th/disconnect', { method: 'POST', body: {} }),
  deleteAccount: () => call<{ deleted: true }>('/api/account/delete', { method: 'POST', body: { confirm: 'DELETE' } }),
  children: () => call<{ children: ChildSummary[]; todayJdn: Jdn; currentWeekJdn: Jdn }>('/api/children'),
  layout: async (hash: string): Promise<SheetLayout | null> => {
    try {
      return await call<SheetLayout>(`/api/layout/${encodeURIComponent(hash)}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  /** Sends crops in chunks of MAX_CROPS_PER_CALL (each chunk is one AI call against the daily quota). */
  readNumbers: async (crops: { missionKey: string; dayIndex?: number; png: string }[], context: { missionKey: string; name: string }[]) => {
    const readings: NumberReading[] = [];
    for (let i = 0; i < crops.length; i += MAX_CROPS_PER_CALL) {
      const r = await call<{ readings: NumberReading[] }>('/api/read-numbers', { method: 'POST', body: { crops: crops.slice(i, i + MAX_CROPS_PER_CALL), context } });
      readings.push(...r.readings);
    }
    return { readings };
  },
  plan: (sheet: ScannedSheet, allowRemovals: boolean) => call<PlanResponse>('/api/plan', { method: 'POST', body: { sheet, allowRemovals } }),
  apply: (sheet: ScannedSheet, allowRemovals: boolean, expectedOps: WriteOp[]) =>
    call<ApplyResponse>('/api/apply', { method: 'POST', body: { sheet, allowRemovals, expectedOps } }),
  scanOfficial: (body: { childId: number; week?: Jdn; mediaType: string; image: string; allowRemovals: boolean }) =>
    call<OfficialResponse>('/api/scan-official', { method: 'POST', body }),
};

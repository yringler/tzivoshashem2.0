/**
 * Typed calls to the kids Worker (same origin, Better Auth session cookie). Every /api request (not
 * /api/auth/*) carries the device's date and time zone (contract CLIENT_DATE_HEADER / CLIENT_TZ_HEADER).
 */
import { deviceTz, localIsoDate } from './clock.js';
import {
  CLIENT_DATE_HEADER,
  CLIENT_TZ_HEADER,
  type ApiErrorBody,
  type ChildId,
  type ErrorCode,
  type Jdn,
  type KidsEndpoints,
  type MarksRequest,
} from './contract.js';

const ERROR_CODES: readonly ErrorCode[] = [
  'signed_out',
  'not_connected',
  'reconnect',
  'th_rejected',
  'not_your_child',
  'outside_window',
  'no_missions',
  'site_unreachable',
  'site_changed',
  'busy',
  'rate_limited',
  'bad_request',
  'cross_origin',
  'server_misconfigured',
  'server_error',
];

/** A non-2xx answer from the Worker. `code` is what the UI switches on. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly retryAfter: number | null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** No answer at all (offline, DNS, connection dropped). Whether the server acted is unknown. */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkError';
  }
}

function codeFromStatus(status: number): ErrorCode {
  if (status === 401) return 'signed_out';
  if (status === 429) return 'rate_limited';
  if (status === 400) return 'bad_request';
  if (status === 502 || status === 504) return 'site_unreachable';
  if (status === 503) return 'server_misconfigured';
  return 'server_error';
}

export function toApiError(status: number, body: unknown, retryAfterHeader: string | null): ApiError {
  const b = (body && typeof body === 'object' ? body : {}) as Partial<ApiErrorBody>;
  const code = typeof b.code === 'string' && ERROR_CODES.includes(b.code) ? b.code : codeFromStatus(status);
  const header = retryAfterHeader !== null ? Number(retryAfterHeader) : NaN;
  const retryAfter = typeof b.retryAfter === 'number' ? b.retryAfter : Number.isFinite(header) ? header : null;
  return new ApiError(status, code, typeof b.error === 'string' ? b.error : `HTTP ${status}`, retryAfter);
}

interface CallInit {
  method?: 'GET' | 'POST';
  body?: unknown;
  keepalive?: boolean;
  /** /api/auth/* calls do not carry the client date headers. */
  auth?: boolean;
}

async function call<T>(path: string, init: CallInit = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (!init.auth) {
    headers[CLIENT_DATE_HEADER] = localIsoDate();
    const tz = deviceTz();
    if (tz) headers[CLIENT_TZ_HEADER] = tz;
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : null,
      keepalive: init.keepalive ?? false,
    });
  } catch (e) {
    throw new NetworkError(e instanceof Error ? e.message : String(e));
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok) throw toApiError(res.status, body, res.headers.get('Retry-After'));
  return body as T;
}

type Res<K extends keyof KidsEndpoints> = KidsEndpoints[K]['res'];

/** The calls the UI makes. Swappable in tests (see `setApi`). */
export interface KidsApi {
  me(): Promise<Res<'GET /api/me'>>;
  children(): Promise<Res<'GET /api/children'>>;
  week(childId: ChildId, weekJdn?: Jdn): Promise<Res<'GET /api/week/:childId'>>;
  marks(req: MarksRequest, opts?: { keepalive?: boolean }): Promise<Res<'POST /api/marks'>>;
  connect(password: string): Promise<Res<'POST /api/th/connect'>>;
  requestLink(email: string): Promise<unknown>;
  signOut(): Promise<unknown>;
}

export const httpApi: KidsApi = {
  me: () => call('/api/me'),
  children: () => call('/api/children'),
  week: (childId, weekJdn) => call(`/api/week/${encodeURIComponent(String(childId))}${weekJdn !== undefined ? `?week=${weekJdn}` : ''}`),
  marks: (req, opts) => call('/api/marks', { method: 'POST', body: req, keepalive: opts?.keepalive ?? false }),
  connect: (password) => call('/api/th/connect', { method: 'POST', body: { password } }),
  requestLink: (email) => call('/api/auth/sign-in/magic-link', { method: 'POST', body: { email, callbackURL: '/' }, auth: true }),
  signOut: () => call('/api/auth/sign-out', { method: 'POST', body: {}, auth: true }),
};

/** Error codes that mean "a parent has to act" (sign in or connect). */
export const authProblem = (e: unknown): ApiError | null =>
  e instanceof ApiError && (e.code === 'signed_out' || e.code === 'not_connected' || e.code === 'reconnect' || e.status === 401) ? e : null;

/** Error codes for which the official site (or our server) is unusable right now: the "resting" screen. */
export const isResting = (e: unknown): boolean =>
  e instanceof ApiError && (e.code === 'site_unreachable' || e.code === 'site_changed' || e.code === 'server_misconfigured' || e.code === 'server_error');

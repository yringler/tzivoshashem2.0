/**
 * Kids' Missions site: HTTP API contract between the kids Worker and the kids web UI.
 *
 * Location: apps/kids/shared/contract.ts (moved here from docs/kids-api-contract.ts in the monorepo restructure)
 *   - imported by the Worker as   '../../shared/contract.js'  (from apps/kids/worker/src/*)
 *   - imported by the web UI as   '../../shared/contract.js'  (from apps/kids/web/src/*)
 *
 * Rules for this file:
 *   - Self-contained: no imports (it must type-check in Workers, DOM and Node configs alike).
 *   - Types and `as const` constants only. No runtime logic beyond constants.
 *   - Every change is a breaking change for one side: change both sides in the same commit.
 *
 * Plan and rationale: docs/KIDS_APP_PLAN.md. Product spec: docs/KIDS_APP_DESIGN.md.
 */

// ───────────────────────── Primitives ─────────────────────────

/** Julian Day Number, the site's day id (2461381 = 2026-12-06). Weeks start on a Friday. */
export type Jdn = number;
export type ChildId = number;
export type TaskId = number;
/** `${sectionIndex}:${rowIndex}`. Stable within one week only; never use it across weeks. */
export type MissionKey = string;
/** Client-generated id for one mark (correlates results; also de-duplicates re-sends). /^[A-Za-z0-9_-]{8,64}$/ */
export type ClientMarkId = string;
/** "YYYY-MM-DD" */
export type IsoDate = string;

// ───────────────────────── Constants both sides rely on ─────────────────────────

export const KIDS_API_VERSION = 1 as const;

/**
 * Sent by the web UI on every /api request (not /api/auth/*). The Worker derives "today" from them
 * (see docs/KIDS_APP_PLAN.md §2.4). Missing or malformed headers are not an error: the Worker falls back to
 * its TIMEZONE var and reports `today.source = 'server_default'`.
 */
export const CLIENT_DATE_HEADER = 'X-Client-Date'; // device-local calendar date, IsoDate
export const CLIENT_TZ_HEADER = 'X-Client-TZ'; // IANA zone from Intl.DateTimeFormat().resolvedOptions().timeZone

export const KIDS_LIMITS = {
  /** Marks per POST /api/marks. The client splits larger queues. Keeps one request well inside subrequest limits. */
  maxMarksPerFlush: 30,
  /** Number marks: 1..999. 0 is never sent (it would clear the value on the official site). */
  numberMin: 1,
  numberMax: 999,
  /** Window = the current site week plus this many weeks before it. */
  weeksBack: 2,
  /** Client-only: how long a tap is held on the device before it can be sent. */
  takeBackMs: 5_000,
  /** Client-only: flush this long after the last tap (if nothing else triggered a flush). */
  flushDebounceMs: 5_000,
  /** Max request body for POST /api/marks, bytes. */
  maxMarksBodyBytes: 16 * 1024,
} as const;

export const OFFICIAL_SITE_URL = 'https://tzivoshashem.com' as const;

// ───────────────────────── Errors ─────────────────────────

/**
 * Every non-2xx JSON response has this body. The UI switches on `code`, never on `error` (English text for logs
 * and the parent area only).
 *
 * code                 HTTP  UI behaviour (design §3.8)
 * signed_out            401  "Ask a parent to sign in" screen; keep the device queue
 * not_connected         409  parent → Connect screen
 * reconnect             409  parent → Connect screen (stored password no longer works / key gone)
 * th_rejected           400  Connect screen: password not accepted
 * not_your_child        404  drop that child's queue, back to picker
 * outside_window        403  week/day no longer in the window: drop affected marks silently, reload
 * no_missions           404  picker: avatar greyed, "no missions"
 * site_unreachable      502  "The missions are resting" screen; no writes
 * site_changed          502  same (parse failure or WeekMismatchError)
 * busy                  409  another flush for this child is running; retry after `retryAfter` s
 * rate_limited          429  keep queue, back off `retryAfter` s, cloud shows "waiting"
 * bad_request           400  client bug: log, drop the batch's marks that caused it
 * cross_origin          403  never expected from our UI
 * server_misconfigured  503  "resting" screen
 * server_error          500  "resting" screen, retry later
 */
export type ErrorCode =
  | 'signed_out'
  | 'not_connected'
  | 'reconnect'
  | 'th_rejected'
  | 'not_your_child'
  | 'outside_window'
  | 'no_missions'
  | 'site_unreachable'
  | 'site_changed'
  | 'busy'
  | 'rate_limited'
  | 'bad_request'
  | 'cross_origin'
  | 'server_misconfigured'
  | 'server_error';

export interface ApiErrorBody {
  error: string;
  code: ErrorCode;
  /** Seconds; present for `busy` and `rate_limited` (also sent as a Retry-After header). */
  retryAfter?: number;
}

// ───────────────────────── Shared response pieces ─────────────────────────

export interface TodayInfo {
  /** The "today" every rule on this response used (window end, future-day check). */
  todayJdn: Jdn;
  /**
   * client          the client's X-Client-Date was accepted
   * timezone        the client's date was implausible; computed from X-Client-TZ and the server clock
   * server_default  no usable headers; computed from the Worker's TIMEZONE var
   */
  source: 'client' | 'timezone' | 'server_default';
}

export interface KidsWindow {
  /** Friday two weeks before the current week: weekStartFriday(today) - 7 * weeksBack. */
  startJdn: Jdn;
  /** = today. Nothing after it is writable or selectable. */
  endJdn: Jdn;
  currentWeekStartJdn: Jdn;
  /** [current, previous, two back]: the only weeks GET /api/week accepts. */
  weekStartJdns: readonly [Jdn, Jdn, Jdn];
}

// ───────────────────────── GET /api/me ─────────────────────────

export interface MeResponse {
  /** Opaque Better Auth user id. The device queue is tagged with it and discarded if it changes. */
  userId: string;
  /** Shown only in the parent area. */
  email: string;
  /** A tzivoshashem.com password is stored for this account (by either app). */
  connected: boolean;
  links: {
    /** The paper-sheets app (disconnect, delete account). null when the SHEETS_APP_URL var is unset. */
    sheetsApp: string | null;
    officialSite: typeof OFFICIAL_SITE_URL;
  };
  /** Present only under the local demo server: the UI must use this fixed clock instead of Date.now(). */
  demo?: { nowIso: string };
}

// ───────────────────────── POST /api/th/connect ─────────────────────────
// Same endpoint and behaviour as the sheets app (shared handler in @th/server). Username = the account email.

export interface ConnectRequest {
  password: string; // 1..200 chars
}

export interface ConnectResponse {
  connected: true;
}

// ───────────────────────── GET /api/children ─────────────────────────

export interface KidChild {
  id: ChildId;
  /** English first name (may be ''). No last name, school, city, grade or photo is ever sent. */
  first: string;
  /** Hebrew first name (may be ''). The avatar letter is its first letter, else `first`'s. */
  firstHe: string;
  gender: 'M' | 'F' | null;
  /** Rank name as the site gives it, e.g. "Major". */
  rank: string;
  rankOrd: number | null;
}

export interface ChildrenResponse {
  /** In the order getChildren returns them (the picker keeps this order; the UI moves the last child first). */
  children: KidChild[];
  today: TodayInfo;
  window: KidsWindow;
}

// ───────────────────────── GET /api/week/:childId?week=<jdn> ─────────────────────────
// `week` = any JDN inside the wanted week (the client sends its Friday); omitted = current week.
// 403 outside_window if the week is not one of window.weekStartJdns.

/**
 * open    writes are attempted normally
 * closed  the official site refused or did not keep writes to this past week; everything is read-only
 *         (remembered per Worker isolate for a few hours; the client also remembers it for the session)
 */
export type WeekStatus = 'open' | 'closed';

/**
 * day      a daily cell (shown on its day)
 * shabbos  weekly item bound to the Shabbos JDN: shown on the Shabbos day in the Day view, not in the Week tab
 * week     other weekly items: Week tab
 * pesukim  read-only tester-verified items (disabled or mechunachId): the collapsed "My Pesukim" row
 */
export type Placement = 'shabbos' | 'week' | 'pesukim';

export type KidsCell =
  | { state: 'box'; dayIndex: number; jdn: Jdn; taskId: TaskId; checked: boolean; writable: boolean }
  | { state: 'number'; dayIndex: number; jdn: Jdn; taskId: TaskId; value: number | null; writable: boolean }
  | { state: 'future'; dayIndex: number; jdn: Jdn }
  | { state: 'unavailable'; dayIndex: number; jdn: Jdn };

interface KidsItemBase {
  key: MissionKey;
  /** Site section name, unchanged (the UI maps it through its glossary). */
  section: string;
  /** Index into KidsWeek.sections. */
  sectionIndex: number;
  /** Site mission name, unchanged. */
  name: string;
  /** Site description, unchanged (shown in the "?" bubble). */
  description: string;
  mandatory: boolean;
  /** Campaign logo stem (icon fallback), e.g. "Tefilla". */
  campaign: string | null;
}

export interface KidsDailyItem extends KidsItemBase {
  kind: 'daily';
  /** 'report' = the "Report Missions" row; the UI turns it into the "I'm done!" button instead of a tile. */
  role: 'mission' | 'report';
  /** Always 7 cells, Friday → Thursday. */
  cells: KidsCell[];
}

interface KidsWeeklyBase extends KidsItemBase {
  taskId: TaskId;
  /** The JDN the official page binds this item to (Shabbos items: the Shabbos JDN). Informational only. */
  jdn: Jdn;
  placement: Placement;
  activeRange: { start: Jdn; end: Jdn } | null;
  /** isRangeActive(activeRange, weekStartJdn, today); always true when activeRange is null. Inactive → hide. */
  active: boolean;
  /**
   * The server would accept a mark for this item now (in window, not future, not read-only, active, week open).
   * Independent of `checked` / `value`: a checked box is "saved", not "unwritable".
   */
  writable: boolean;
}

export interface KidsWeeklyCheckItem extends KidsWeeklyBase {
  kind: 'weeklyCheckbox';
  checked: boolean;
  /** disabled on the site, or tester-verified (mechunachId). Always placement 'pesukim'. */
  readOnly: boolean;
}

export interface KidsWeeklyNumberItem extends KidsWeeklyBase {
  kind: 'weeklyNumber';
  value: number | null;
  quota: { amount: number; unit: 'kapitelach' | 'minutes' } | null;
}

export type KidsItem = KidsDailyItem | KidsWeeklyCheckItem | KidsWeeklyNumberItem;

export interface KidsWeek {
  childId: ChildId;
  /** Friday. */
  weekStartJdn: Jdn;
  /** weekStartJdn + 1. */
  shabbosJdn: Jdn;
  /** As the site gives it (may contain nikud). */
  parsha: string | null;
  /** e.g. 'Dec 4 - Dec 10 / כ"ד כסלו - ל\' כסלו' */
  dateRangeLabel: string | null;
  /** Section names in site order (they change week to week; never hardcode). */
  sections: string[];
  /** In site order. Empty array = this child has no missions this week. */
  items: KidsItem[];
  status: WeekStatus;
}

export interface WeekResponse {
  week: KidsWeek;
  today: TodayInfo;
  window: KidsWindow;
}

// ───────────────────────── POST /api/marks ─────────────────────────
// One flush: validate against the live page → throttled writes → one updateMedalsRanks → re-fetch → verify.
// Checkboxes can be checked or unchecked (checked: false), like on the official site. Numbers only go up: they must be
// higher than the live value and are never cleared.

interface MarkBase {
  clientMarkId: ClientMarkId;
  /** From the KidsWeek the tap was made on. Used for diagnostics and as a cross-check; taskId is authoritative. */
  missionKey: MissionKey;
  taskId: TaskId;
}

/**
 * `checked` on the two check kinds is the wanted state of the box: true = tick it, false = untick it.
 * A request without it means true (older clients only ever ticked).
 */
export type Mark =
  | (MarkBase & { kind: 'dailyCheck'; dayJdn: Jdn; checked: boolean })
  | (MarkBase & { kind: 'dailyNumber'; dayJdn: Jdn; value: number })
  | (MarkBase & { kind: 'weeklyCheck'; checked: boolean })
  | (MarkBase & { kind: 'weeklyNumber'; value: number });

export type MarkKind = Mark['kind'];

export interface MarksRequest {
  childId: ChildId;
  /** Friday of the week every mark belongs to (one week per request). */
  weekStartJdn: Jdn;
  /** 1..KIDS_LIMITS.maxMarksPerFlush; at most one mark per (taskId, dayJdn). */
  marks: Mark[];
}

/**
 * Why a mark was not attempted. The tile goes back to empty (or stays saved, for `already`-like cases the
 * server reports as status 'already' instead).
 *
 * not_found       no live control with this taskId (+ dayJdn): the week changed → reload the week
 * kind_mismatch   the live control is a different kind (box vs number, daily vs weekly)
 * future          day after today
 * unavailable     cell is 'unavailable' on that day
 * read_only       disabled / tester-verified item
 * inactive        outside its activeRange
 * outside_window  day or week outside the window
 * not_higher      number not greater than the live value (lowering is never done from this site)
 * invalid_value   number not an integer in 1..999
 * week_closed     this past week is known to refuse writes
 * duplicate       another mark in the same request targets the same control (first one wins)
 */
export type RejectReason =
  | 'not_found'
  | 'kind_mismatch'
  | 'future'
  | 'unavailable'
  | 'read_only'
  | 'inactive'
  | 'outside_window'
  | 'not_higher'
  | 'invalid_value'
  | 'week_closed'
  | 'duplicate';

/**
 * saved       written now and confirmed by the re-fetch
 * already     the live page already had it (box already in the wanted state, or value >= requested); nothing written
 * failed      the official site returned an error for the write
 * unverified  the write returned OK but the re-fetch does not show it
 * rejected    not attempted (see reason)
 */
export type MarkResult =
  | { clientMarkId: ClientMarkId; status: 'saved' | 'already' | 'failed' | 'unverified' }
  | { clientMarkId: ClientMarkId; status: 'rejected'; reason: RejectReason };

export type MarkStatus = MarkResult['status'];

export interface Awards {
  /** updateMedalsRanks reported a medal (inner fields are undocumented: generic card only). */
  medal: boolean;
  /** updateMedalsRanks reported a promotion; the new rank re-read from getChildren (null if the re-read failed). */
  rank: { name: string; ord: number | null } | null;
}

export interface MarksResponse {
  /** One entry per request mark, same order. */
  results: MarkResult[];
  /** The week as re-fetched after writing (or as validated, when nothing was written). Redraw from it. */
  week: KidsWeek;
  today: TodayInfo;
  awards: Awards;
}

// ───────────────────────── Endpoint map (for a typed client) ─────────────────────────

export interface KidsEndpoints {
  'GET /api/me': { query: null; body: null; res: MeResponse };
  'POST /api/th/connect': { query: null; body: ConnectRequest; res: ConnectResponse };
  'GET /api/children': { query: null; body: null; res: ChildrenResponse };
  /** Path: /api/week/<childId>; query: ?week=<jdn> (optional). */
  'GET /api/week/:childId': { query: { week?: Jdn }; body: null; res: WeekResponse };
  'POST /api/marks': { query: null; body: MarksRequest; res: MarksResponse };
}

/**
 * Better Auth endpoints the kids Worker exposes (allow-list shared with the sheets app; not typed here because
 * Better Auth owns their shapes):
 *   POST /api/auth/sign-in/magic-link   { email, callbackURL: '/' }
 *   GET  /api/auth/magic-link/verify    (reached from the /auth/confirm page)
 *   POST /api/auth/sign-out             {}
 *   GET  /api/auth/get-session
 * Plus the server-rendered GET /auth/confirm page.
 */
export type KidsEndpoint = keyof KidsEndpoints;

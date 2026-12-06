/**
 * Types for the (unofficial) tzivoshashem.com family mission API.
 * IDs from the server are numeric strings in JSON; in the domain model we use numbers.
 */

/** Julian Day Number — the site's day ID (e.g. 2461381 = 2026-12-06). */
export type Jdn = number;
export type ChildId = number;
export type TaskId = number;

// ───────────────────────── Raw API responses ─────────────────────────

export type Flag = 0 | 1;

export interface ParentInfo {
  id: string;
  father: string;
  mother: string;
  fatherPic: string | null;
  motherPic: string | null;
  gear: number;
}

/** One child as returned by getChildren.php (subset typed; extra fields kept via index signature). */
export interface ChildInfoRaw {
  user_id: string;
  first: string;
  last: string;
  first_he: string;
  last_he: string;
  gender: 'M' | 'F';
  school: string;
  city: string;
  grade: string;
  school_id: string;
  class_id: string;
  user_serial: string;
  admin_id: string;
  rank: string;
  rankOrd: string;
  rankImg: string;
  reg_year: string;
  mobile_pic: string | null;
  chayolei: Flag;
  chayoleiRegistered: boolean;
  tehillimSignIn: Flag;
  user_registered: string;
  [extra: string]: unknown;
}

export interface GetChildrenResponse {
  parent: ParentInfo;
  children: Record<string, ChildInfoRaw>;
  msg: string;
  keepOpen: unknown[];
}

/** Write endpoints return JSON `1`, `"1"`, or `false`. */
export type WriteResponse = 1 | '1' | true | false | 0 | '0';

export interface UpdateMedalsRanksResponse {
  medal?: { subject_id: string | number; [k: string]: unknown } | false | null;
  rank?: { rank_ord: number | string; [k: string]: unknown } | false | null;
}

// ───────────────────────── Write function names ─────────────────────────

export type AddFunction = 'add_daily_task_mark2' | 'add_task_mark' | 'add_mark';
export type DeleteFunction = 'delete_daily_task_mark2' | 'delete_task_mark';

// ───────────────────────── Parsed mission model ─────────────────────────

/** A daily cell (one day of a daily mission). */
export type DailyCell =
  | { state: 'box'; dayIndex: number; jdn: Jdn; taskId: TaskId; checked: boolean }
  | { state: 'number'; dayIndex: number; jdn: Jdn; taskId: TaskId; value: number | null }
  | { state: 'future'; dayIndex: number; jdn: Jdn } // not yet writable
  | { state: 'unavailable'; dayIndex: number; jdn: Jdn };

interface MissionBase {
  /** Stable key within a week: `${sectionIndex}:${rowIndex}` — use for print/scan matching. */
  key: string;
  section: string;
  name: string;
  description: string;
  mandatory: boolean;
  /** Campaign logo file stem, e.g. "Chitas", "Tefilla". */
  campaign: string | null;
  pictureUrl: string | null;
}

export interface DailyMission extends MissionBase {
  kind: 'daily';
  /** Always 7 cells, Friday → Thursday. */
  cells: DailyCell[];
}

export interface WeeklyCheckboxMission extends MissionBase {
  kind: 'weeklyCheckbox';
  taskId: TaskId;
  jdn: Jdn;
  checked: boolean;
  /** Read-only (e.g. tester-verified 12 Pesukim items). */
  disabled: boolean;
  mechunachId: string | null;
  /** Only valid inside this JDN range (holiday sections). */
  activeRange: { start: Jdn; end: Jdn } | null;
}

export interface WeeklyNumberMission extends MissionBase {
  kind: 'weeklyNumber';
  taskId: TaskId;
  jdn: Jdn;
  value: number | null;
  quota: { amount: number; unit: 'kapitelach' | 'minutes' } | null;
  activeRange: { start: Jdn; end: Jdn } | null;
}

export type Mission = DailyMission | WeeklyCheckboxMission | WeeklyNumberMission;

export interface MissionWeek {
  childId: ChildId;
  /** Friday of the week. */
  weekStartJdn: Jdn;
  parsha: string | null;
  dateRangeLabel: string | null;
  previousWeekJdn: Jdn | null;
  sections: string[];
  missions: Mission[];
}

// ───────────────────────── Scan / sync model ─────────────────────────

export type ScannedCell =
  | { missionKey: string; dayIndex: number; checked: boolean; confidence?: number }
  | { missionKey: string; dayIndex: number; value: number | null; confidence?: number }
  | { missionKey: string; checked: boolean; confidence?: number }
  | { missionKey: string; value: number | null; confidence?: number };

export interface ScannedSheet {
  childId: ChildId;
  weekStartJdn: Jdn;
  layoutHash: string;
  cells: ScannedCell[];
}

export type WriteOp =
  | { op: 'addDaily'; childId: ChildId; taskId: TaskId; jdn: Jdn; label: string }
  | { op: 'deleteDaily'; childId: ChildId; taskId: TaskId; jdn: Jdn; label: string }
  | { op: 'addWeekly'; childId: ChildId; taskId: TaskId; jdn: Jdn; mechunachId: string | null; label: string }
  | { op: 'deleteWeekly'; childId: ChildId; taskId: TaskId; jdn: Jdn; mechunachId: string | null; label: string }
  | { op: 'setNumber'; childId: ChildId; taskId: TaskId; jdn: Jdn; value: number; label: string };

export interface SyncPlan {
  ops: WriteOp[];
  skipped: { missionKey: string; dayIndex?: number; reason: string }[];
  layoutMismatch: boolean;
}

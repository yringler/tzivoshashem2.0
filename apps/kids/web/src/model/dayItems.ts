/**
 * One day of one child (design §3.4): daily cells for that day, grouped by the site's sections in site order,
 * plus the weekly items bound to Shabbos when the day is the week's Shabbos. Pure.
 */
import type {
  Jdn,
  KidsDailyItem,
  KidsItem,
  KidsWeek,
  KidsWeeklyCheckItem,
  KidsWeeklyNumberItem,
  MarkKind,
  TaskId,
} from '../contract.js';

export interface DayTile {
  /** Unique on screen and across days: `${missionKey}@${dayJdn ?? 'w'}`. */
  uiKey: string;
  item: KidsItem;
  kind: MarkKind;
  taskId: TaskId;
  /** null for weekly items. */
  dayJdn: Jdn | null;
  checked: boolean;
  value: number | null;
  writable: boolean;
}

export interface DaySection {
  sectionIndex: number;
  name: string;
  tiles: DayTile[];
}

export interface DayModel {
  jdn: Jdn;
  weekStartJdn: Jdn;
  isShabbos: boolean;
  sections: DaySection[];
  /** The "Report Missions" cell for that day (the "I'm done!" button), when the week has one and it is a box. */
  report: DayTile | null;
}

export const tileKey = (missionKey: string, dayJdn: Jdn | null): string => `${missionKey}@${dayJdn ?? 'w'}`;

export function dailyTile(item: KidsDailyItem, dayJdn: Jdn): DayTile | null {
  const cell = item.cells.find((c) => c.jdn === dayJdn);
  if (!cell) return null;
  if (cell.state === 'box') {
    return { uiKey: tileKey(item.key, dayJdn), item, kind: 'dailyCheck', taskId: cell.taskId, dayJdn, checked: cell.checked, value: null, writable: cell.writable };
  }
  if (cell.state === 'number') {
    return { uiKey: tileKey(item.key, dayJdn), item, kind: 'dailyNumber', taskId: cell.taskId, dayJdn, checked: false, value: cell.value, writable: cell.writable };
  }
  return null;
}

export function weeklyTile(item: KidsWeeklyCheckItem | KidsWeeklyNumberItem): DayTile {
  if (item.kind === 'weeklyCheckbox') {
    return { uiKey: tileKey(item.key, null), item, kind: 'weeklyCheck', taskId: item.taskId, dayJdn: null, checked: item.checked, value: null, writable: item.writable && !item.readOnly };
  }
  return { uiKey: tileKey(item.key, null), item, kind: 'weeklyNumber', taskId: item.taskId, dayJdn: null, checked: false, value: item.value, writable: item.writable };
}

export function tileServerDone(t: DayTile): boolean {
  return t.kind === 'dailyNumber' || t.kind === 'weeklyNumber' ? (t.value ?? 0) > 0 : t.checked;
}

function group(week: KidsWeek, tiles: DayTile[]): DaySection[] {
  const bySection = new Map<number, DayTile[]>();
  for (const t of tiles) {
    const list = bySection.get(t.item.sectionIndex) ?? [];
    list.push(t);
    bySection.set(t.item.sectionIndex, list);
  }
  return [...bySection.entries()]
    .sort(([a], [b]) => a - b)
    .map(([sectionIndex, list]) => ({ sectionIndex, name: week.sections[sectionIndex] ?? list[0]?.item.section ?? '', tiles: list }));
}

export function buildDay(week: KidsWeek, dayJdn: Jdn): DayModel {
  const tiles: DayTile[] = [];
  let report: DayTile | null = null;
  const isShabbos = dayJdn === week.shabbosJdn;
  for (const item of week.items) {
    if (item.kind === 'daily') {
      const t = dailyTile(item, dayJdn);
      if (!t) continue;
      if (item.role === 'report') {
        if (t.kind === 'dailyCheck' && !report) report = t;
        continue;
      }
      tiles.push(t);
    } else if (isShabbos && item.placement === 'shabbos' && item.active) {
      if (item.kind === 'weeklyCheckbox' && item.readOnly) continue;
      tiles.push(weeklyTile(item));
    }
  }
  return { jdn: dayJdn, weekStartJdn: week.weekStartJdn, isShabbos, sections: group(week, tiles), report };
}

/** Every tile of the day (sections flattened, report excluded). */
export function allTiles(day: DayModel): DayTile[] {
  return day.sections.flatMap((s) => s.tiles);
}

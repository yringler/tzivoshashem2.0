/**
 * The Week tab (design §3.5): the star-missions strip (mandatory daily missions, one dot per day, a star at 5),
 * the weekly items that belong to the week (active only, grouped by section) and the "My Pesukim" items. Pure.
 */
import type { Jdn, KidsDailyItem, KidsWeek, KidsWeeklyCheckItem } from '../contract.js';
import { type DaySection, type DayTile, weeklyTile } from './dayItems.js';

/** The official sheet's "5 of 7" sticker: a star mission done on 5 days earns a star in the strip. */
export const STAR_TARGET = 5;

export type StarDot = 'done' | 'open' | 'future' | 'off';

export interface StarRow {
  item: KidsDailyItem;
  dots: StarDot[];
  count: number;
  reached: boolean;
}

export function starDot(cell: KidsDailyItem['cells'][number], todayJdn: Jdn, isDone: (jdn: Jdn) => boolean): StarDot {
  if (cell.jdn > todayJdn || cell.state === 'future') return 'future';
  if (cell.state === 'unavailable') return 'off';
  if (isDone(cell.jdn)) return 'done';
  if (cell.state === 'box') return cell.checked ? 'done' : 'open';
  return (cell.value ?? 0) > 0 ? 'done' : 'open';
}

/**
 * @param pendingDone optional: a mission+day the device has a pending mark for (counts as done, optimistic)
 */
export function buildStarStrip(week: KidsWeek, todayJdn: Jdn, pendingDone: (item: KidsDailyItem, jdn: Jdn) => boolean = () => false): StarRow[] {
  const rows: StarRow[] = [];
  for (const item of week.items) {
    if (item.kind !== 'daily' || item.role !== 'mission' || !item.mandatory) continue;
    const dots = item.cells.map((c) => starDot(c, todayJdn, (jdn) => pendingDone(item, jdn)));
    const count = dots.filter((d) => d === 'done').length;
    rows.push({ item, dots, count, reached: count >= STAR_TARGET });
  }
  return rows;
}

/** Weekly items placed in the Week tab, active only, grouped by section in site order. */
export function buildWeekSections(week: KidsWeek): DaySection[] {
  const bySection = new Map<number, DayTile[]>();
  for (const item of week.items) {
    if (item.kind === 'daily' || item.placement !== 'week' || !item.active) continue;
    if (item.kind === 'weeklyCheckbox' && item.readOnly) continue;
    const list = bySection.get(item.sectionIndex) ?? [];
    list.push(weeklyTile(item));
    bySection.set(item.sectionIndex, list);
  }
  return [...bySection.entries()]
    .sort(([a], [b]) => a - b)
    .map(([sectionIndex, tiles]) => ({ sectionIndex, name: week.sections[sectionIndex] ?? '', tiles }));
}

export function pesukimItems(week: KidsWeek): KidsWeeklyCheckItem[] {
  return week.items.filter((i): i is KidsWeeklyCheckItem => i.kind === 'weeklyCheckbox' && i.placement === 'pesukim');
}

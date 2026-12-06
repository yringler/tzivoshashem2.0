/** Test fixtures: a small contract-shaped week (Fri 2461379 … Thu 2461385; today = Sunday 2461381). */
import type { KidsCell, KidsDailyItem, KidsWeek, KidsWeeklyCheckItem, KidsWeeklyNumberItem } from '../contract.js';

export const WEEK = 2461379;
export const TODAY = 2461381;

export function cells(taskBase: number, opts: { number?: boolean; unavailable?: number[]; checked?: number[]; values?: Record<number, number> } = {}): KidsCell[] {
  return Array.from({ length: 7 }, (_, i): KidsCell => {
    const jdn = WEEK + i;
    if (opts.unavailable?.includes(i)) return { state: 'unavailable', dayIndex: i, jdn };
    if (opts.number) return { state: 'number', dayIndex: i, jdn, taskId: taskBase + i, value: opts.values?.[i] ?? null, writable: jdn <= TODAY };
    if (jdn > TODAY) return { state: 'future', dayIndex: i, jdn };
    return { state: 'box', dayIndex: i, jdn, taskId: taskBase + i, checked: opts.checked?.includes(i) ?? false, writable: true };
  });
}

export function daily(key: string, sectionIndex: number, name: string, taskBase: number, extra: Partial<KidsDailyItem> & { cellOpts?: Parameters<typeof cells>[1] } = {}): KidsDailyItem {
  const { cellOpts, ...rest } = extra;
  return {
    kind: 'daily',
    role: 'mission',
    key,
    section: '',
    sectionIndex,
    name,
    description: `${name} description`,
    mandatory: false,
    campaign: null,
    cells: cells(taskBase, cellOpts),
    ...rest,
  };
}

export function weeklyCheck(key: string, sectionIndex: number, name: string, taskId: number, extra: Partial<KidsWeeklyCheckItem> = {}): KidsWeeklyCheckItem {
  return {
    kind: 'weeklyCheckbox',
    key,
    section: '',
    sectionIndex,
    name,
    description: '',
    mandatory: false,
    campaign: null,
    taskId,
    jdn: TODAY,
    placement: 'week',
    activeRange: null,
    active: true,
    writable: true,
    checked: false,
    readOnly: false,
    ...extra,
  };
}

export function weeklyNumber(key: string, sectionIndex: number, name: string, taskId: number, extra: Partial<KidsWeeklyNumberItem> = {}): KidsWeeklyNumberItem {
  return {
    kind: 'weeklyNumber',
    key,
    section: '',
    sectionIndex,
    name,
    description: '',
    mandatory: false,
    campaign: null,
    taskId,
    jdn: TODAY,
    placement: 'week',
    activeRange: null,
    active: true,
    writable: true,
    value: null,
    quota: null,
    ...extra,
  };
}

export function sampleWeek(): KidsWeek {
  return {
    childId: 10001,
    weekStartJdn: WEEK,
    shabbosJdn: WEEK + 1,
    parsha: 'וַיֵּשֶׁב',
    dateRangeLabel: 'Dec 4 - Dec 10',
    sections: ['Report Your Missions Daily', 'Waking up like a Chayol', 'Say the 12 Pesukim', 'Sometime during the week', 'Shabbos Davening', 'Learn the 12 Pesukim'],
    items: [
      daily('0:0', 0, 'Report Missions', 100, { role: 'report' }),
      daily('1:0', 1, 'מודה אני', 200, { mandatory: true, cellOpts: { checked: [0, 1] } }),
      daily('1:1', 1, 'Hallel', 300, { cellOpts: { unavailable: [0] } }),
      daily('2:0', 2, 'Say the 12 Pessukim:', 400, { cellOpts: { number: true, values: { 1: 3 } } }),
      weeklyCheck('3:0', 3, 'Rebbe Video', 500),
      weeklyNumber('3:1', 3, 'Learning with Parents', 501),
      weeklyCheck('3:2', 3, 'Rally', 502, { active: false }),
      weeklyCheck('4:0', 4, 'Kabolas Shabbos', 600, { placement: 'shabbos', jdn: WEEK + 1 }),
      weeklyCheck('5:0', 5, 'Learn: Possuk Torah-Words', 700, { placement: 'pesukim', readOnly: true, writable: false, checked: true }),
      weeklyCheck('5:1', 5, 'Learn: Possuk Torah-Translation', 701, { placement: 'pesukim', readOnly: true, writable: false }),
    ],
    status: 'open',
  };
}

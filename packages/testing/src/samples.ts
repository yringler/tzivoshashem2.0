/** Test-only helpers for the redacted reference samples (Node APIs OK here; not in core/). */
import { readFileSync } from 'node:fs';
import { parseMissionPage } from '@th/core/parseMissionPage';
import type { DailyMission, GetChildrenResponse, Mission, MissionWeek, WeeklyCheckboxMission, WeeklyNumberMission } from '@th/core/types';

const sample = (name: string): string => readFileSync(new URL(`../../../reference/samples/${name}`, import.meta.url), 'utf8');

export const SAMPLE_CHILD_ID = 10001;
/** "Today" in the sample (header data-date 26-12-06, Sunday). */
export const SAMPLE_TODAY_JDN = 2461381;
export const SAMPLE_WEEK_START_JDN = 2461379;

export const missionPageHtml = (): string => sample('getMissionPage.response.html');
export const parsedSample = (): MissionWeek => JSON.parse(sample('getMissionPage.parsed.json')) as MissionWeek;
export const childrenSample = (): GetChildrenResponse => JSON.parse(sample('getChildren.response.json')) as GetChildrenResponse;

/** Fresh parsed week (deep copy each call, safe to mutate). */
export const sampleWeek = (): MissionWeek => parseMissionPage(missionPageHtml(), SAMPLE_CHILD_ID);

export function mission(week: MissionWeek, key: string): Mission {
  const m = week.missions.find((x) => x.key === key);
  if (!m) throw new Error(`no mission ${key}`);
  return m;
}
export function daily(week: MissionWeek, key: string): DailyMission {
  const m = mission(week, key);
  if (m.kind !== 'daily') throw new Error(`${key} is ${m.kind}`);
  return m;
}
export function weeklyCheckbox(week: MissionWeek, key: string): WeeklyCheckboxMission {
  const m = mission(week, key);
  if (m.kind !== 'weeklyCheckbox') throw new Error(`${key} is ${m.kind}`);
  return m;
}
export function weeklyNumber(week: MissionWeek, key: string): WeeklyNumberMission {
  const m = mission(week, key);
  if (m.kind !== 'weeklyNumber') throw new Error(`${key} is ${m.kind}`);
  return m;
}

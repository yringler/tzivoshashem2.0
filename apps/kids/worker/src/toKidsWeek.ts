/** Parsed official week → the contract's KidsWeek (writable flags from the same rules the planner enforces). */
import { cellWritable, isReportMission, isWeeklyActive, isWeeklyReadOnly, itemWritable, type KidsRuleContext } from '@th/core/kids';
import type { Mission, MissionWeek, WeeklyCheckboxMission, WeeklyNumberMission } from '@th/core/types';
import type { KidsCell, KidsItem, KidsWeek, Placement } from '../../shared/contract.js';

const sectionIndexOf = (key: string): number => Number(key.split(':')[0]);

function placementOf(m: WeeklyCheckboxMission | WeeklyNumberMission, weekStartJdn: number): Placement {
  if (isWeeklyReadOnly(m)) return 'pesukim';
  return m.jdn === weekStartJdn + 1 ? 'shabbos' : 'week';
}

function itemOf(m: Mission, week: MissionWeek, ctx: KidsRuleContext): KidsItem {
  // pictureUrl is dropped on purpose: never shown, never loaded.
  const base = {
    key: m.key,
    section: m.section,
    sectionIndex: sectionIndexOf(m.key),
    name: m.name,
    description: m.description,
    mandatory: m.mandatory,
    campaign: m.campaign,
  };
  if (m.kind === 'daily') {
    const cells = m.cells.map((c): KidsCell => {
      switch (c.state) {
        case 'box':
          return { state: 'box', dayIndex: c.dayIndex, jdn: c.jdn, taskId: c.taskId, checked: c.checked, writable: cellWritable(c, week.weekStartJdn, ctx) };
        case 'number':
          return { state: 'number', dayIndex: c.dayIndex, jdn: c.jdn, taskId: c.taskId, value: c.value, writable: cellWritable(c, week.weekStartJdn, ctx) };
        case 'future':
        case 'unavailable':
          return { state: c.state, dayIndex: c.dayIndex, jdn: c.jdn };
      }
    });
    return { ...base, kind: 'daily', role: isReportMission(m) ? 'report' : 'mission', cells };
  }
  const weekly = {
    ...base,
    taskId: m.taskId,
    jdn: m.jdn,
    placement: placementOf(m, week.weekStartJdn),
    activeRange: m.activeRange,
    active: isWeeklyActive(m, week.weekStartJdn, ctx.todayJdn),
    writable: itemWritable(m, week.weekStartJdn, ctx),
  };
  if (m.kind === 'weeklyCheckbox') return { ...weekly, kind: 'weeklyCheckbox', checked: m.checked, readOnly: isWeeklyReadOnly(m) };
  return { ...weekly, kind: 'weeklyNumber', value: m.value, quota: m.quota };
}

export function toKidsWeek(week: MissionWeek, ctx: KidsRuleContext): KidsWeek {
  return {
    childId: week.childId,
    weekStartJdn: week.weekStartJdn,
    shabbosJdn: week.weekStartJdn + 1,
    parsha: week.parsha,
    dateRangeLabel: week.dateRangeLabel,
    sections: [...week.sections],
    items: week.missions.map((m) => itemOf(m, week, ctx)),
    status: ctx.open === false ? 'closed' : 'open',
  };
}

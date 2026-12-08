import { describe, expect, test } from 'vitest';
import {
  cellWritable,
  isReportMission,
  isWeekInWindow,
  itemWritable,
  kidsWindow,
  planKidsMarks,
  verifyKidsMarks,
  type KidsOp,
  type KidsMarkInput,
  type KidsRuleContext,
} from './kids.js';
import { SAMPLE_TODAY_JDN, SAMPLE_WEEK_START_JDN, daily, mission, sampleWeek, weeklyCheckbox, weeklyNumber } from '@th/testing/samples';

const W = SAMPLE_WEEK_START_JDN; // Friday 2461379
const TODAY = SAMPLE_TODAY_JDN; // Sunday 2461381
const ctx: KidsRuleContext = { todayJdn: TODAY, window: kidsWindow(TODAY) };

function taskOf(key: string, dayIndex = 0): number {
  const c = daily(sampleWeek(), key).cells[dayIndex];
  if (!c || (c.state !== 'box' && c.state !== 'number')) throw new Error(`no task at ${key}/${dayIndex}`);
  return c.taskId;
}

describe('kidsWindow', () => {
  test('current week + the two before it; ends today', () => {
    const w = kidsWindow(TODAY);
    expect(w.currentWeekStartJdn).toBe(W);
    expect(w.weekStartJdns).toEqual([W, W - 7, W - 14]);
    expect(w.startJdn).toBe(W - 14);
    expect(w.endJdn).toBe(TODAY);
  });

  test('a Friday starts a new window', () => {
    const w = kidsWindow(W + 7);
    expect(w.weekStartJdns).toEqual([W + 7, W, W - 7]);
  });

  test('week membership: no future week, no third week back', () => {
    const w = kidsWindow(TODAY);
    expect(isWeekInWindow(W, w)).toBe(true);
    expect(isWeekInWindow(W - 7, w)).toBe(true);
    expect(isWeekInWindow(W - 14, w)).toBe(true);
    expect(isWeekInWindow(W - 21, w)).toBe(false);
    expect(isWeekInWindow(W + 7, w)).toBe(false);
    expect(isWeekInWindow(W + 1, w)).toBe(false); // not a Friday
  });
});

describe('planKidsMarks', () => {
  test('unchecked daily box in the window → addDaily with jdn/childId from the live page', () => {
    const week = sampleWeek();
    const taskId = taskOf('1:0', 1);
    const [v] = planKidsMarks(week, [{ kind: 'dailyCheck', checked: true, taskId, dayJdn: W + 1 }], ctx);
    expect(v).toEqual({ i: 0, status: 'write', op: expect.objectContaining({ op: 'addDaily', childId: week.childId, taskId, jdn: W + 1 }) });
  });

  test('already checked → already (nothing to write)', () => {
    const week = sampleWeek();
    const c = daily(week, '1:0').cells[0];
    if (c?.state !== 'box') throw new Error('expected box');
    c.checked = true;
    expect(planKidsMarks(week, [{ kind: 'dailyCheck', checked: true, taskId: c.taskId, dayJdn: W }], ctx)[0]).toEqual({ i: 0, status: 'already' });
  });

  test('checked:false on a ticked box → deleteDaily / deleteWeekly from the live page; on an empty box → already', () => {
    const week = sampleWeek();
    const c = daily(week, '1:0').cells[0];
    if (c?.state !== 'box') throw new Error('expected box');
    c.checked = true;
    const w = weeklyCheckbox(week, '8:0');
    w.checked = true;
    const v = planKidsMarks(
      week,
      [
        { kind: 'dailyCheck', checked: false, taskId: c.taskId, dayJdn: W },
        { kind: 'weeklyCheck', checked: false, taskId: w.taskId },
        { kind: 'dailyCheck', checked: false, taskId: taskOf('1:0', 1), dayJdn: W + 1 },
      ],
      { todayJdn: W + 1, window: kidsWindow(W + 1) },
    );
    expect(v[0]).toEqual({ i: 0, status: 'write', op: expect.objectContaining({ op: 'deleteDaily', childId: week.childId, taskId: c.taskId, jdn: W }) });
    expect(v[1]).toEqual({ i: 1, status: 'write', op: expect.objectContaining({ op: 'deleteWeekly', taskId: w.taskId, jdn: w.jdn, mechunachId: null }) });
    expect(v[2]).toEqual({ i: 2, status: 'already' });
  });

  test('future day (after today) → future; day before the window → outside_window', () => {
    const week = sampleWeek();
    const taskId = taskOf('1:0');
    const [future] = planKidsMarks(week, [{ kind: 'dailyCheck', checked: true, taskId, dayJdn: W + 3 }], ctx);
    expect(future).toEqual({ i: 0, status: 'rejected', reason: 'future' });
    // Same page, but "today" is three weeks later: the week is no longer in the window at all.
    const later = kidsWindow(TODAY + 21);
    const [old] = planKidsMarks(week, [{ kind: 'dailyCheck', checked: true, taskId, dayJdn: W }], { todayJdn: TODAY + 21, window: later });
    expect(old).toEqual({ i: 0, status: 'rejected', reason: 'outside_window' });
  });

  test('a box cell whose day is after today is still future (client clock ahead of the page)', () => {
    const week = sampleWeek();
    const taskId = taskOf('1:0', 2);
    const [v] = planKidsMarks(week, [{ kind: 'dailyCheck', checked: true, taskId, dayJdn: W + 2 }], { todayJdn: W + 1, window: kidsWindow(W + 1) });
    expect(v).toEqual({ i: 0, status: 'rejected', reason: 'future' });
  });

  test('unavailable cell → unavailable', () => {
    const week = sampleWeek();
    const taskId = taskOf('2:4', 1); // Hallel: day 0 is unavailable
    expect(planKidsMarks(week, [{ kind: 'dailyCheck', checked: true, taskId, dayJdn: W }], ctx)[0]).toEqual({ i: 0, status: 'rejected', reason: 'unavailable' });
  });

  test('unknown taskId → not_found; wrong kind → kind_mismatch', () => {
    const week = sampleWeek();
    const marks: KidsMarkInput[] = [
      { kind: 'dailyCheck', checked: true, taskId: 1, dayJdn: W },
      { kind: 'weeklyCheck', checked: true, taskId: taskOf('1:0') },
      { kind: 'dailyNumber', taskId: taskOf('1:0'), dayJdn: W, value: 3 },
      { kind: 'dailyCheck', checked: true, taskId: taskOf('4:0'), dayJdn: W },
      { kind: 'weeklyNumber', taskId: weeklyCheckbox(week, '5:1').taskId, value: 3 },
      { kind: 'dailyCheck', checked: true, taskId: weeklyCheckbox(week, '5:1').taskId, dayJdn: W },
    ];
    expect(planKidsMarks(week, marks, ctx).map((v) => (v.status === 'rejected' ? v.reason : v.status))).toEqual([
      'not_found',
      'kind_mismatch',
      'kind_mismatch',
      'kind_mismatch',
      'kind_mismatch',
      'kind_mismatch',
    ]);
  });

  test('duplicate target in one request → first wins', () => {
    const week = sampleWeek();
    const taskId = taskOf('1:0');
    const v = planKidsMarks(week, [{ kind: 'dailyCheck', checked: true, taskId, dayJdn: W }, { kind: 'dailyCheck', checked: true, taskId, dayJdn: W }, { kind: 'dailyCheck', checked: true, taskId, dayJdn: W + 1 }], ctx);
    expect(v.map((x) => x.status)).toEqual(['write', 'rejected', 'write']);
    expect(v[1]).toEqual({ i: 1, status: 'rejected', reason: 'duplicate' });
  });

  describe('numbers are additive only', () => {
    test('higher → setNumber; equal → already; lower → not_higher; 0 / >999 / fractions → invalid_value', () => {
      const week = sampleWeek();
      const c = daily(week, '4:0').cells[0];
      if (c?.state !== 'number') throw new Error('expected number');
      c.value = 5;
      const v = planKidsMarks(
        week,
        [
          { kind: 'dailyNumber', taskId: c.taskId, dayJdn: W, value: 6 },
          { kind: 'dailyNumber', taskId: c.taskId, dayJdn: W + 1, value: 5 },
          { kind: 'dailyNumber', taskId: c.taskId, dayJdn: W + 2, value: 4 },
        ],
        ctx,
      );
      expect(v[0]).toEqual({ i: 0, status: 'write', op: expect.objectContaining({ op: 'setNumber', value: 6, jdn: W }) });
      // day 1 and 2 have no value yet: 5 and 4 are both higher than nothing
      expect(v.slice(1).map((x) => x.status)).toEqual(['write', 'write']);

      const same = planKidsMarks(week, [{ kind: 'dailyNumber', taskId: c.taskId, dayJdn: W, value: 5 }], ctx)[0];
      expect(same).toEqual({ i: 0, status: 'already' });
      const lower = planKidsMarks(week, [{ kind: 'dailyNumber', taskId: c.taskId, dayJdn: W, value: 4 }], ctx)[0];
      expect(lower).toEqual({ i: 0, status: 'rejected', reason: 'not_higher' });
      for (const value of [0, -1, 1000, 2.5, Number.NaN]) {
        const r = planKidsMarks(week, [{ kind: 'dailyNumber', taskId: c.taskId, dayJdn: W, value }], ctx)[0];
        expect(r).toEqual({ i: 0, status: 'rejected', reason: 'invalid_value' });
      }
    });

    test('weekly number: same rules', () => {
      const week = sampleWeek();
      const m = weeklyNumber(week, '5:0');
      m.value = 10;
      const v = planKidsMarks(
        week,
        [{ kind: 'weeklyNumber', taskId: m.taskId, value: 9 }],
        ctx,
      );
      expect(v[0]).toEqual({ i: 0, status: 'rejected', reason: 'not_higher' });
      const up = planKidsMarks(week, [{ kind: 'weeklyNumber', taskId: m.taskId, value: 11 }], ctx)[0];
      expect(up).toEqual({ i: 0, status: 'write', op: expect.objectContaining({ op: 'setNumber', taskId: m.taskId, jdn: m.jdn, value: 11 }) });
    });
  });

  test('weekly checkbox: addWeekly with the live jdn and mechunachId', () => {
    const week = sampleWeek();
    const m = weeklyCheckbox(week, '8:0');
    const [v] = planKidsMarks(week, [{ kind: 'weeklyCheck', checked: true, taskId: m.taskId }], ctx);
    expect(v).toEqual({ i: 0, status: 'write', op: expect.objectContaining({ op: 'addWeekly', taskId: m.taskId, jdn: m.jdn, mechunachId: null }) });
  });

  test('read-only (disabled or tester-verified) and inactive items are refused', () => {
    const week = sampleWeek();
    const pasuk = weeklyCheckbox(week, '12:0'); // disabled on the site
    pasuk.checked = false;
    const verified = weeklyCheckbox(week, '5:1');
    verified.mechunachId = '77';
    const kinus = weeklyCheckbox(week, '10:4'); // range starts on Thursday (after today)
    const v = planKidsMarks(
      week,
      [
        { kind: 'weeklyCheck', checked: true, taskId: pasuk.taskId },
        { kind: 'weeklyCheck', checked: true, taskId: verified.taskId },
        { kind: 'weeklyCheck', checked: true, taskId: kinus.taskId },
      ],
      ctx,
    );
    expect(v.map((x) => (x.status === 'rejected' ? x.reason : x.status))).toEqual(['read_only', 'read_only', 'inactive']);
  });

  test('a weekly item bound to a day after today (Shabbos items on Friday) → future, and not writable', () => {
    const week = sampleWeek();
    const shabbos = weeklyCheckbox(week, '8:0'); // Kabolas Shabbos: jdn = Saturday
    expect(shabbos.jdn).toBe(W + 1);
    const friday: KidsRuleContext = { todayJdn: W, window: kidsWindow(W) };
    const [v] = planKidsMarks(week, [{ kind: 'weeklyCheck', checked: true, taskId: shabbos.taskId }], friday);
    expect(v).toEqual({ i: 0, status: 'rejected', reason: 'future' });
    expect(itemWritable(shabbos, W, friday)).toBe(false);
    expect(itemWritable(shabbos, W, { todayJdn: W + 1, window: kidsWindow(W + 1) })).toBe(true);
  });

  test('a closed week rejects every writable mark with week_closed', () => {
    const week = sampleWeek();
    const v = planKidsMarks(week, [{ kind: 'dailyCheck', checked: true, taskId: taskOf('1:0'), dayJdn: W }], { ...ctx, open: false });
    expect(v[0]).toEqual({ i: 0, status: 'rejected', reason: 'week_closed' });
  });

  test('a page outside the window: everything outside_window', () => {
    const week = sampleWeek();
    const v = planKidsMarks(week, [{ kind: 'weeklyCheck', checked: true, taskId: weeklyCheckbox(week, '8:0').taskId }], { todayJdn: TODAY - 7, window: kidsWindow(TODAY - 7) });
    expect(v[0]).toEqual({ i: 0, status: 'rejected', reason: 'outside_window' });
  });

  test('the planner never produces anything but additive ops', () => {
    const week = sampleWeek();
    const marks: KidsMarkInput[] = [];
    for (const m of week.missions) {
      if (m.kind === 'daily') {
        for (const c of m.cells) if (c.state === 'box') marks.push({ kind: 'dailyCheck', checked: true, taskId: c.taskId, dayJdn: c.jdn });
        else if (c.state === 'number') marks.push({ kind: 'dailyNumber', taskId: c.taskId, dayJdn: c.jdn, value: 1 });
      } else if (m.kind === 'weeklyCheckbox') marks.push({ kind: 'weeklyCheck', checked: true, taskId: m.taskId });
      else marks.push({ kind: 'weeklyNumber', taskId: m.taskId, value: 1 });
    }
    const ops = planKidsMarks(week, marks, ctx).flatMap((v) => (v.status === 'write' ? [v.op.op] : []));
    expect(ops.length).toBeGreaterThan(20);
    expect(new Set(ops)).toEqual(new Set(['addDaily', 'addWeekly', 'setNumber']));
  });
});

describe('verifyKidsMarks', () => {
  test('confirms checked boxes and numbers at least the written value', () => {
    const before = sampleWeek();
    const box = taskOf('1:0');
    const num = taskOf('4:0');
    const weekly = weeklyCheckbox(before, '8:0');
    const wn = weeklyNumber(before, '5:0');
    const written: { i: number; op: KidsOp }[] = [
      { i: 0, op: { op: 'addDaily', childId: 1, taskId: box, jdn: W, label: '' } },
      { i: 1, op: { op: 'setNumber', childId: 1, taskId: num, jdn: W, value: 4, label: '' } },
      { i: 2, op: { op: 'addWeekly', childId: 1, taskId: weekly.taskId, jdn: weekly.jdn, mechunachId: null, label: '' } },
      { i: 3, op: { op: 'setNumber', childId: 1, taskId: wn.taskId, jdn: wn.jdn, value: 7, label: '' } },
    ];
    expect(verifyKidsMarks(before, written)).toEqual(new Set());

    const after = sampleWeek();
    const c0 = daily(after, '1:0').cells[0];
    const n0 = daily(after, '4:0').cells[0];
    if (c0?.state !== 'box' || n0?.state !== 'number') throw new Error('shape');
    c0.checked = true;
    n0.value = 9; // another device went higher: still confirmed
    weeklyCheckbox(after, '8:0').checked = true;
    weeklyNumber(after, '5:0').value = 6; // lower than written: not confirmed
    expect(verifyKidsMarks(after, written)).toEqual(new Set([0, 1, 2]));
  });

  test('confirms unticks once the box is empty', () => {
    const week = sampleWeek();
    const box = taskOf('1:0');
    const weekly = weeklyCheckbox(week, '8:0');
    const written: { i: number; op: KidsOp }[] = [
      { i: 0, op: { op: 'deleteDaily', childId: 1, taskId: box, jdn: W, label: '' } },
      { i: 1, op: { op: 'deleteWeekly', childId: 1, taskId: weekly.taskId, jdn: weekly.jdn, mechunachId: null, label: '' } },
    ];
    expect(verifyKidsMarks(week, written)).toEqual(new Set([0, 1]));
    const c0 = daily(week, '1:0').cells[0];
    if (c0?.state !== 'box') throw new Error('shape');
    c0.checked = true;
    weekly.checked = true;
    expect(verifyKidsMarks(week, written)).toEqual(new Set());
  });
});

describe('writable flags (shared with the week view)', () => {
  test('cells: in window, not future, week open', () => {
    const week = sampleWeek();
    const cells = daily(week, '1:0').cells;
    expect(cells.map((c) => cellWritable(c, W, ctx))).toEqual([true, true, true, false, false, false, false]);
    expect(cells.map((c) => cellWritable(c, W, { ...ctx, open: false })).some(Boolean)).toBe(false);
    const hallel = daily(week, '2:4').cells;
    expect(cellWritable(hallel[0]!, W, ctx)).toBe(false);
  });

  test('weekly items: not read-only, active, open', () => {
    const week = sampleWeek();
    expect(itemWritable(weeklyCheckbox(week, '8:0'), W, ctx)).toBe(true);
    expect(itemWritable(weeklyCheckbox(week, '12:0'), W, ctx)).toBe(false);
    expect(itemWritable(weeklyCheckbox(week, '10:4'), W, ctx)).toBe(false);
    expect(itemWritable(weeklyCheckbox(week, '8:0'), W, { ...ctx, open: false })).toBe(false);
  });

  test('report row', () => {
    const week = sampleWeek();
    expect(isReportMission(mission(week, '0:0'))).toBe(true);
    expect(isReportMission(mission(week, '1:0'))).toBe(false);
  });
});

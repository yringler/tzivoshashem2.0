import { describe, expect, test, vi } from 'vitest';
import { layoutHash } from './parseMissionPage.js';
import { applyPlan, fetchWeek, planSync, WeekMismatchError, type PlanOptions } from './sync.js';
import type { TzivosHashemClient } from './client.js';
import type { MissionWeek, ScannedCell, ScannedSheet, SyncPlan } from './types.js';
import { SAMPLE_CHILD_ID, SAMPLE_TODAY_JDN, daily, missionPageHtml, sampleWeek, weeklyCheckbox, weeklyNumber } from '@th/testing/samples';

const today: PlanOptions = { todayJdn: SAMPLE_TODAY_JDN };

async function sheetFor(week: MissionWeek, cells: ScannedCell[]): Promise<ScannedSheet> {
  return { childId: week.childId, weekStartJdn: week.weekStartJdn, layoutHash: await layoutHash(week), cells };
}

async function plan(week: MissionWeek, cells: ScannedCell[], opts: PlanOptions = today): Promise<SyncPlan> {
  return planSync(week, await sheetFor(week, cells), opts);
}

describe('planSync — checkboxes', () => {
  test('additive: paper check on an unchecked box → addDaily', async () => {
    const w = sampleWeek();
    const p = await plan(w, [{ missionKey: '0:0', dayIndex: 2, checked: true }]);
    expect(p.ops).toEqual([
      { op: 'addDaily', childId: SAMPLE_CHILD_ID, taskId: 17956563, jdn: 2461381, label: 'Report Your Missions Daily / Report Missions [day 2]' },
    ]);
    expect(p.skipped).toEqual([]);
    expect(p.layoutMismatch).toBe(false);
  });

  test('no-op when paper agrees with the site', async () => {
    const w = sampleWeek();
    const c = daily(w, '0:0').cells[1];
    if (c?.state !== 'box') throw new Error('fixture');
    c.checked = true;
    const p = await plan(w, [
      { missionKey: '0:0', dayIndex: 1, checked: true },
      { missionKey: '0:0', dayIndex: 0, checked: false },
    ]);
    expect(p.ops).toEqual([]);
  });

  test('blank on paper vs checked on site: kept by default, deleted only with allowRemovals', async () => {
    const w = sampleWeek();
    const c = daily(w, '1:0').cells[0];
    if (c?.state !== 'box') throw new Error('fixture');
    c.checked = true;
    weeklyCheckbox(w, '6:0').checked = true;
    const cells: ScannedCell[] = [
      { missionKey: '1:0', dayIndex: 0, checked: false },
      { missionKey: '6:0', checked: false },
    ];
    expect((await plan(w, cells)).ops).toEqual([]);
    const p = await plan(w, cells, { ...today, allowRemovals: true });
    expect(p.ops.map((o) => [o.op, o.taskId, o.jdn])).toEqual([
      ['deleteDaily', c.taskId, 2461379],
      ['deleteWeekly', 17902132, 2461380],
    ]);
  });

  test('weekly checkbox add carries jdn and mechunachId', async () => {
    const w = sampleWeek();
    const p = await plan(w, [{ missionKey: '6:0', checked: true }]);
    expect(p.ops).toEqual([
      { op: 'addWeekly', childId: SAMPLE_CHILD_ID, taskId: 17902132, jdn: 2461380, mechunachId: null, label: 'Preparing for Shabbos / Weekly Job' },
    ]);
  });
});

describe('planSync — skips', () => {
  test('future day (no ID yet) is skipped, even with allowRemovals', async () => {
    const w = sampleWeek();
    const p = await plan(w, [{ missionKey: '0:0', dayIndex: 3, checked: true }], { ...today, allowRemovals: true });
    expect(p.ops).toEqual([]);
    expect(p.skipped).toEqual([{ missionKey: '0:0', dayIndex: 3, reason: 'future day' }]);
  });

  test('a box cell dated after todayJdn is skipped as future', async () => {
    const w = sampleWeek();
    const p = await plan(w, [{ missionKey: '0:0', dayIndex: 2, checked: true }], { todayJdn: SAMPLE_TODAY_JDN - 1 });
    expect(p.skipped[0]?.reason).toBe('future day');
    expect(p.ops).toEqual([]);
  });

  test('number cells on future days are skipped (inputs exist but must not be written)', async () => {
    const w = sampleWeek();
    const p = await plan(w, [{ missionKey: '4:0', dayIndex: 5, value: 3 }]);
    expect(p.ops).toEqual([]);
    expect(p.skipped[0]?.reason).toBe('future day');
  });

  test('unavailable day is skipped', async () => {
    const w = sampleWeek();
    const p = await plan(w, [{ missionKey: '2:4', dayIndex: 0, checked: true }]);
    expect(p.ops).toEqual([]);
    expect(p.skipped).toEqual([{ missionKey: '2:4', dayIndex: 0, reason: 'unavailable' }]);
  });

  test('disabled (read-only) weekly item is skipped', async () => {
    const w = sampleWeek();
    const p = await plan(w, [{ missionKey: '12:0', checked: false }], { ...today, allowRemovals: true });
    expect(p.ops).toEqual([]);
    expect(p.skipped).toEqual([{ missionKey: '12:0', dayIndex: undefined, reason: 'read-only' }]);
  });

  test('outside activeRange is skipped; inside is written', async () => {
    const w = sampleWeek();
    const before = await plan(w, [{ missionKey: '10:4', checked: true }]); // range 2461384..2461385, today 2461381
    expect(before.ops).toEqual([]);
    expect(before.skipped[0]?.reason).toBe('outside active range');
    const during = await plan(w, [{ missionKey: '10:4', checked: true }], { todayJdn: 2461384 });
    expect(during.ops.map((o) => o.op)).toEqual(['addWeekly']);
    const inRange = await plan(w, [{ missionKey: '11:3', value: 4 }]);
    expect(inRange.ops.map((o) => o.op)).toEqual(['setNumber']);
    // Synced after the holiday ended: still written, because the range overlaps the sheet's week.
    const late = await plan(w, [{ missionKey: '10:4', checked: true }], { todayJdn: 2461400 });
    expect(late.ops.map((o) => o.op)).toEqual(['addWeekly']);
  });

  test('confidence below minConfidence is skipped; missing confidence counts as 1', async () => {
    const w = sampleWeek();
    const p = await plan(
      w,
      [
        { missionKey: '0:0', dayIndex: 0, checked: true, confidence: 0.5 },
        { missionKey: '0:0', dayIndex: 1, checked: true, confidence: 0.9 },
        { missionKey: '0:0', dayIndex: 2, checked: true },
      ],
      { ...today, minConfidence: 0.8 },
    );
    expect(p.ops.map((o) => o.jdn)).toEqual([2461380, 2461381]);
    expect(p.skipped).toEqual([{ missionKey: '0:0', dayIndex: 0, reason: 'low confidence' }]);
  });

  test('unknown mission key, missing dayIndex, bad dayIndex, kind mismatches', async () => {
    const w = sampleWeek();
    const p = await plan(w, [
      { missionKey: '99:0', checked: true },
      { missionKey: '0:0', checked: true },
      { missionKey: '0:0', dayIndex: 9, checked: true },
      { missionKey: '0:0', dayIndex: 0, value: 1 },
      { missionKey: '4:0', dayIndex: 0, checked: true },
      { missionKey: '6:0', value: 1 },
      { missionKey: '7:0', checked: true },
    ]);
    expect(p.ops).toEqual([]);
    expect(p.skipped.map((s) => s.reason)).toEqual([
      'mission not found (layout changed?)',
      'daily mission needs dayIndex',
      'no such day',
      'expected checkbox',
      'expected number',
      'expected checkbox',
      'expected number',
    ]);
  });

  test('throws if the sheet is for another child or week', async () => {
    const w = sampleWeek();
    const s = await sheetFor(w, []);
    await expect(planSync(w, { ...s, childId: 1 }, today)).rejects.toThrow(/does not match/);
    await expect(planSync(w, { ...s, weekStartJdn: s.weekStartJdn - 7 }, today)).rejects.toThrow(/does not match/);
  });

  test('flags layoutMismatch when the hash differs', async () => {
    const w = sampleWeek();
    const s = await sheetFor(w, []);
    expect((await planSync(w, { ...s, layoutHash: '0000000000000000' }, today)).layoutMismatch).toBe(true);
  });
});

describe('planSync — number semantics', () => {
  test('blank and 0 on paper are no-ops when the site is empty', async () => {
    const w = sampleWeek();
    const p = await plan(w, [
      { missionKey: '4:0', dayIndex: 0, value: null },
      { missionKey: '4:0', dayIndex: 1, value: 0 },
      { missionKey: '7:0', value: null },
      { missionKey: '7:1', value: 0 },
    ], { ...today, allowRemovals: true });
    expect(p.ops).toEqual([]);
  });

  test('a value sets (overwrites) via setNumber, daily and weekly', async () => {
    const w = sampleWeek();
    const c = daily(w, '4:0').cells[1];
    if (c?.state !== 'number') throw new Error('fixture');
    c.value = 2;
    const p = await plan(w, [
      { missionKey: '4:0', dayIndex: 0, value: 12 },
      { missionKey: '4:0', dayIndex: 1, value: 5 },
      { missionKey: '7:0', value: 12 },
    ]);
    expect(p.ops.map((o) => (o.op === 'setNumber' ? [o.taskId, o.jdn, o.value] : o.op))).toEqual([
      [18350548, 2461379, 12],
      [18350548, 2461380, 5],
      [18255439, 2461380, 12],
    ]);
  });

  test('same value is a no-op', async () => {
    const w = sampleWeek();
    weeklyNumber(w, '7:0').value = 12;
    expect((await plan(w, [{ missionKey: '7:0', value: 12 }])).ops).toEqual([]);
  });

  test('blank/0 on paper vs a site value: kept by default, cleared to 0 with allowRemovals', async () => {
    const w = sampleWeek();
    weeklyNumber(w, '7:0').value = 12;
    weeklyNumber(w, '7:1').value = 30;
    const cells: ScannedCell[] = [
      { missionKey: '7:0', value: null },
      { missionKey: '7:1', value: 0 },
    ];
    expect((await plan(w, cells)).ops).toEqual([]);
    const p = await plan(w, cells, { ...today, allowRemovals: true });
    expect(p.ops.map((o) => (o.op === 'setNumber' ? o.value : -1))).toEqual([0, 0]);
  });

  test('lower non-zero value overwrites even without allowRemovals (paper is the reading)', async () => {
    const w = sampleWeek();
    weeklyNumber(w, '7:0').value = 12;
    const p = await plan(w, [{ missionKey: '7:0', value: 5 }]);
    expect(p.ops.map((o) => (o.op === 'setNumber' ? o.value : -1))).toEqual([5]);
  });

  test('invalid numbers (negative, fractional, > 999) are skipped, not sent', async () => {
    const w = sampleWeek();
    const p = await plan(w, [
      { missionKey: '7:0', value: -1 },
      { missionKey: '7:1', value: 1.5 },
      { missionKey: '4:0', dayIndex: 0, value: 1000 },
    ]);
    expect(p.ops).toEqual([]);
    expect(p.skipped.map((s) => s.reason)).toEqual(['invalid number', 'invalid number', 'invalid number']);
  });
});

describe('layoutHash', () => {
  test('stable: same input → same 16-hex hash; independent of child and state', async () => {
    const a = await layoutHash(sampleWeek());
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await layoutHash(sampleWeek())).toBe(a);
    const other = sampleWeek();
    other.childId = 20002;
    expect(await layoutHash(other)).toBe(a);
  });

  test('checking boxes / entering numbers does not change it', async () => {
    const base = await layoutHash(sampleWeek());
    const w = sampleWeek();
    const c = daily(w, '0:0').cells[0];
    if (c?.state !== 'box') throw new Error('fixture');
    c.checked = true;
    weeklyCheckbox(w, '6:0').checked = true;
    weeklyNumber(w, '7:0').value = 12;
    const n = daily(w, '4:0').cells[0];
    if (n?.state !== 'number') throw new Error('fixture');
    n.value = 7;
    expect(await layoutHash(w)).toBe(base);
  });

  test("a 'future' → 'box' transition (next day arrives) does not change it", async () => {
    const base = await layoutHash(sampleWeek());
    const w = sampleWeek();
    const m = daily(w, '0:0');
    m.cells[3] = { state: 'box', dayIndex: 3, jdn: 2461382, taskId: 17956563, checked: false };
    expect(await layoutHash(w)).toBe(base);
  });

  test('changing a name, kind or unavailable pattern changes it', async () => {
    const base = await layoutHash(sampleWeek());

    const renamed = sampleWeek();
    daily(renamed, '0:0').name = 'Report Missions!';
    expect(await layoutHash(renamed)).not.toBe(base);

    const section = sampleWeek();
    daily(section, '0:0').section = 'Other';
    expect(await layoutHash(section)).not.toBe(base);

    const kind = sampleWeek();
    const job = weeklyCheckbox(kind, '6:0');
    const asNumber: MissionWeek['missions'][number] = {
      key: job.key, section: job.section, name: job.name, description: job.description, mandatory: job.mandatory,
      campaign: job.campaign, pictureUrl: job.pictureUrl, kind: 'weeklyNumber', taskId: job.taskId, jdn: job.jdn,
      value: null, quota: null, activeRange: null,
    };
    kind.missions = kind.missions.map((m) => (m.key === '6:0' ? asNumber : m));
    expect(await layoutHash(kind)).not.toBe(base);

    const unavail = sampleWeek();
    daily(unavail, '0:0').cells[0] = { state: 'unavailable', dayIndex: 0, jdn: 2461379 };
    expect(await layoutHash(unavail)).not.toBe(base);

    const removed = sampleWeek();
    removed.missions = removed.missions.filter((m) => m.key !== '9:6');
    expect(await layoutHash(removed)).not.toBe(base);
  });
});

describe('fetchWeek / applyPlan', () => {
  function fakeClient(html: string): { client: TzivosHashemClient; calls: string[] } {
    const calls: string[] = [];
    const rec = (name: string) => vi.fn(async (...args: unknown[]) => void calls.push(`${name}(${args.join(',')})`));
    const client = {
      getMissionPageHtml: vi.fn(async () => html),
      addDailyMark: rec('addDaily'),
      deleteDailyMark: rec('deleteDaily'),
      addWeeklyMark: rec('addWeekly'),
      deleteWeeklyMark: rec('deleteWeekly'),
      setNumber: vi.fn(async (...args: unknown[]) => {
        if (args[3] === 13) throw new Error('boom');
        calls.push(`setNumber(${args.join(',')})`);
      }),
    } as unknown as TzivosHashemClient;
    return { client, calls };
  }

  test('fetchWeek accepts any day inside the requested week', async () => {
    const { client } = fakeClient(missionPageHtml());
    expect((await fetchWeek(client, SAMPLE_CHILD_ID, 2461385)).weekStartJdn).toBe(2461379);
    expect((await fetchWeek(client, SAMPLE_CHILD_ID)).weekStartJdn).toBe(2461379);
  });

  test('fetchWeek rejects a page for a different week (server ignored d=)', async () => {
    const { client } = fakeClient(missionPageHtml());
    await expect(fetchWeek(client, SAMPLE_CHILD_ID, 2461378)).rejects.toBeInstanceOf(WeekMismatchError);
  });

  test('applyPlan dispatches each op and collects failures', async () => {
    const { client, calls } = fakeClient('');
    const label = 'x';
    const result = await applyPlan(client, {
      layoutMismatch: false,
      skipped: [],
      ops: [
        { op: 'addDaily', childId: 1, taskId: 2, jdn: 3, label },
        { op: 'deleteDaily', childId: 1, taskId: 2, jdn: 3, label },
        { op: 'addWeekly', childId: 1, taskId: 2, jdn: 3, mechunachId: null, label },
        { op: 'deleteWeekly', childId: 1, taskId: 2, jdn: 3, mechunachId: '9', label },
        { op: 'setNumber', childId: 1, taskId: 2, jdn: 3, value: 13, label },
        { op: 'setNumber', childId: 1, taskId: 2, jdn: 3, value: 4, label },
      ],
    });
    expect(calls).toEqual(['addDaily(1,2,3)', 'deleteDaily(1,2,3)', 'addWeekly(1,2,3,)', 'deleteWeekly(1,2,3,9)', 'setNumber(1,2,3,4)']);
    expect(result.done).toHaveLength(5);
    expect(result.failed).toEqual([{ op: expect.objectContaining({ value: 13 }), error: 'boom' }]);
  });
});

import { afterEach, describe, expect, test, vi } from 'vitest';
import { TzivosHashemClient } from '@th/core/client';
import { parseMissionPage } from '@th/core/parseMissionPage';
import { applyState, createStatefulFakeSite, materialiseDays, shiftWeekHtml } from './statefulFakeSite.js';
import { childrenSample, missionPageHtml, SAMPLE_CHILD_ID, SAMPLE_TODAY_JDN, SAMPLE_WEEK_START_JDN } from './samples.js';

const W = SAMPLE_WEEK_START_JDN;

afterEach(() => vi.unstubAllGlobals());

describe('page transforms', () => {
  test('shiftWeekHtml moves the week (ids, ranges, previous link)', () => {
    const shifted = parseMissionPage(shiftWeekHtml(missionPageHtml(), -14), SAMPLE_CHILD_ID);
    const orig = parseMissionPage(missionPageHtml(), SAMPLE_CHILD_ID);
    expect(shifted.weekStartJdn).toBe(W - 14);
    expect(shifted.previousWeekJdn).toBe((orig.previousWeekJdn ?? 0) - 14);
    expect(shifted.missions.length).toBe(orig.missions.length);
    const chanukah = shifted.missions.find((m) => m.key === '10:0');
    expect(chanukah && chanukah.kind !== 'daily' ? chanukah.activeRange : null).toEqual({ start: W - 14, end: W - 14 + 6 });
    const weekly = shifted.missions.find((m) => m.key === '8:0');
    expect(weekly && weekly.kind !== 'daily' ? weekly.jdn : null).toBe(W - 14 + 1);
    expect(orig.dateRangeLabel).toMatch(/^Dec 4 - Dec 10 \//);
    expect(shifted.dateRangeLabel).toBe('Nov 20 - Nov 26');
  });

  test('materialiseDays: past weeks are all boxes, today is the last box', () => {
    const past = parseMissionPage(materialiseDays(shiftWeekHtml(missionPageHtml(), -7), W - 7, SAMPLE_TODAY_JDN), SAMPLE_CHILD_ID);
    const row = past.missions.find((m) => m.key === '1:0');
    expect(row?.kind === 'daily' ? row.cells.map((c) => c.state) : null).toEqual(Array(7).fill('box'));
    const cur = parseMissionPage(materialiseDays(missionPageHtml(), W, W + 4), SAMPLE_CHILD_ID);
    const r2 = cur.missions.find((m) => m.key === '1:0');
    expect(r2?.kind === 'daily' ? r2.cells.map((c) => c.state) : null).toEqual(['box', 'box', 'box', 'box', 'box', 'future', 'future']);
    const early = parseMissionPage(materialiseDays(missionPageHtml(), W, W), SAMPLE_CHILD_ID);
    const r3 = early.missions.find((m) => m.key === '1:0');
    expect(r3?.kind === 'daily' ? r3.cells.map((c) => c.state) : null).toEqual(['box', 'future', 'future', 'future', 'future', 'future', 'future']);
  });

  test('applyState round-trips marks through the real parser', () => {
    const week = parseMissionPage(missionPageHtml(), SAMPLE_CHILD_ID);
    const row = week.missions.find((m) => m.key === '1:0');
    const num = week.missions.find((m) => m.key === '4:0');
    const weekly = week.missions.find((m) => m.key === '8:0');
    if (row?.kind !== 'daily' || num?.kind !== 'daily' || weekly?.kind !== 'weeklyCheckbox') throw new Error('shape');
    const box = row.cells[1];
    const n = num.cells[2];
    if (box?.state !== 'box' || n?.state !== 'number') throw new Error('shape');
    const after = parseMissionPage(
      applyState(missionPageHtml(), new Map<string, true | number>([[`${box.taskId}:${box.jdn}`, true], [`${n.taskId}:${n.jdn}`, 12], [`${weekly.taskId}:${weekly.jdn}`, true]])),
      SAMPLE_CHILD_ID,
    );
    const row2 = after.missions.find((m) => m.key === '1:0');
    const num2 = after.missions.find((m) => m.key === '4:0');
    const weekly2 = after.missions.find((m) => m.key === '8:0');
    expect(row2?.kind === 'daily' ? row2.cells.map((c) => c.state === 'box' && c.checked) : null).toEqual([false, true, false, false, false, false, false]);
    expect(num2?.kind === 'daily' ? num2.cells[2] : null).toMatchObject({ state: 'number', value: 12 });
    expect(weekly2?.kind === 'weeklyCheckbox' ? weekly2.checked : null).toBe(true);
  });
});

describe('createStatefulFakeSite', () => {
  function setup(over: { closedPastWeeks?: boolean } = {}) {
    const site = createStatefulFakeSite({
      sampleHtml: missionPageHtml(),
      accounts: { 'a@x.org': { password: 'pw', familyId: 1, children: childrenSample() } },
      todayJdn: () => SAMPLE_TODAY_JDN,
      ...over,
    });
    vi.stubGlobal('fetch', site.fetch);
    return site;
  }

  test('keeps writes per child and serves them on the week they belong to', async () => {
    const site = setup();
    const c = new TzivosHashemClient({ writeDelayMs: 0 });
    await c.login('a@x.org', 'pw');
    const prev = parseMissionPage(await c.getMissionPageHtml(SAMPLE_CHILD_ID, W - 7), SAMPLE_CHILD_ID);
    const row = prev.missions.find((m) => m.key === '1:0');
    const cell = row?.kind === 'daily' ? row.cells[3] : undefined;
    if (cell?.state !== 'box') throw new Error('shape');
    await c.addDailyMark(SAMPLE_CHILD_ID, cell.taskId, cell.jdn);
    const again = parseMissionPage(await c.getMissionPageHtml(SAMPLE_CHILD_ID, W - 7), SAMPLE_CHILD_ID);
    const row2 = again.missions.find((m) => m.key === '1:0');
    expect(row2?.kind === 'daily' ? row2.cells[3] : null).toMatchObject({ state: 'box', checked: true });
    // Another child does not see it.
    const other = parseMissionPage(await c.getMissionPageHtml(SAMPLE_CHILD_ID + 1, W - 7), SAMPLE_CHILD_ID + 1);
    const row3 = other.missions.find((m) => m.key === '1:0');
    expect(row3?.kind === 'daily' ? row3.cells[3] : null).toMatchObject({ state: 'box', checked: false });
    // Current week by default.
    expect(parseMissionPage(await c.getMissionPageHtml(SAMPLE_CHILD_ID), SAMPLE_CHILD_ID).weekStartJdn).toBe(W);
  });

  test('closedPastWeeks refuses past-week writes; deletes untick', async () => {
    const site = setup({ closedPastWeeks: true });
    const c = new TzivosHashemClient({ writeDelayMs: 0 });
    await c.login('a@x.org', 'pw');
    await expect(c.addDailyMark(SAMPLE_CHILD_ID, 17956555, W - 7)).rejects.toThrow(/false/);
    await c.addDailyMark(SAMPLE_CHILD_ID, 17956555, W);
    expect(site.state.get(SAMPLE_CHILD_ID)?.get(`17956555:${W}`)).toBe(true);
    await c.deleteDailyMark(SAMPLE_CHILD_ID, 17956555, W);
    expect(site.state.get(SAMPLE_CHILD_ID)?.has(`17956555:${W}`)).toBe(false);
    expect(site.writes.map((w) => [w.fn, w.ok])).toEqual([['add_daily_task_mark2', false], ['add_daily_task_mark2', true], ['delete_daily_task_mark2', true]]);
    expect(site.deletes.length).toBe(1);
  });

  test('medals only after writes; every 10th such call has a medal', async () => {
    const site = setup();
    const c = new TzivosHashemClient({ writeDelayMs: 0 });
    await c.login('a@x.org', 'pw');
    expect(await c.updateMedalsRanks(SAMPLE_CHILD_ID)).toEqual({});
    const got: boolean[] = [];
    for (let i = 0; i < 10; i++) {
      await c.addDailyMark(SAMPLE_CHILD_ID, 17956555, W);
      got.push(!!(await c.updateMedalsRanks(SAMPLE_CHILD_ID)).medal);
    }
    expect(got.filter(Boolean).length).toBe(1);
    expect(got.at(-1)).toBe(true);
    expect(site.medalsCalls.length).toBe(11);
  });
});

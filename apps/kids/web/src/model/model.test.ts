import { describe, expect, it } from 'vitest';
import { TODAY, WEEK, sampleWeek } from '../testing/fixtures.js';
import { allTiles, buildDay, tileServerDone } from './dayItems.js';
import { parsePesukim, pesukimDone } from './pesukim.js';
import { buildRibbon, offerYesterday, progressFraction } from './ribbon.js';
import type { QueueEntryState } from '../store/queue.js';
import { countsAsDone, tileState } from './tileState.js';
import { buildStarStrip, buildWeekSections, pesukimItems } from './weekItems.js';
import { clampDay, computeWindow, isSelectableDay, stepDay, weekPosition } from './window.js';

describe('window', () => {
  const w = computeWindow(TODAY); // Sunday 2026-12-06
  it('current week + 2 before it', () => {
    expect(w).toEqual({ startJdn: WEEK - 14, endJdn: TODAY, currentWeekStartJdn: WEEK, weekStartJdns: [WEEK, WEEK - 7, WEEK - 14] });
    expect(weekPosition(w, WEEK - 7)).toBe(1);
    expect(weekPosition(w, WEEK - 21)).toBe(-1);
  });
  it('on a Friday the window is 15 days, on a Thursday 21', () => {
    const fri = computeWindow(WEEK);
    expect(fri.endJdn - fri.startJdn + 1).toBe(15);
    const thu = computeWindow(WEEK + 6);
    expect(thu.endJdn - thu.startJdn + 1).toBe(21);
    expect(thu.currentWeekStartJdn).toBe(WEEK);
  });
  it('day steps stop at today and at the window start', () => {
    expect(stepDay(w, TODAY, 1)).toEqual({ ok: false, reason: 'not_yet' });
    expect(stepDay(w, TODAY, -1)).toEqual({ ok: true, jdn: TODAY - 1 });
    expect(stepDay(w, w.startJdn, -1)).toEqual({ ok: false, reason: 'thats_all' });
    expect(isSelectableDay(w, TODAY + 1)).toBe(false);
    expect(clampDay(w, w.startJdn - 3)).toBe(TODAY);
    expect(clampDay(w, TODAY - 2)).toBe(TODAY - 2);
  });
});

describe('ribbon', () => {
  const w = computeWindow(TODAY);
  it('is one continuous strip of 21 days, oldest week first, future days locked', () => {
    const r = buildRibbon(w, TODAY, (jdn) => ({ done: jdn % 3, total: 3 }));
    expect(r.map((x) => x.weekStartJdn)).toEqual([WEEK - 14, WEEK - 7, WEEK]);
    expect(r.map((x) => x.position)).toEqual([2, 1, 0]);
    const chips = r.flatMap((x) => x.chips);
    expect(chips).toHaveLength(21);
    expect(chips.map((c) => c.jdn)).toEqual(Array.from({ length: 21 }, (_, i) => WEEK - 14 + i));
    const today = chips.find((c) => c.isToday);
    expect(today?.jdn).toBe(TODAY);
    expect(today?.isSelected).toBe(true);
    expect(chips.filter((c) => c.isFuture).map((c) => c.jdn)).toEqual([TODAY + 1, TODAY + 2, TODAY + 3, TODAY + 4]);
    expect(chips.filter((c) => c.isFuture).every((c) => c.progress === null)).toBe(true);
    expect(chips.filter((c) => c.isShabbos).map((c) => c.weekday)).toEqual([6, 6, 6]);
    expect(chips[0]?.isPastWeek).toBe(true);
    expect(chips[20]?.isPastWeek).toBe(false);
  });
  it('progress and the yesterday banner', () => {
    expect(progressFraction({ done: 1, total: 4 })).toBe(0.25);
    expect(progressFraction(null)).toBe(0);
    expect(offerYesterday(w, TODAY, { done: 0, total: 5 })).toBe(true);
    expect(offerYesterday(w, TODAY, { done: 1, total: 5 })).toBe(false);
    expect(offerYesterday(w, TODAY, null)).toBe(false);
    expect(offerYesterday(w, TODAY - 1, { done: 0, total: 5 })).toBe(false);
  });
});

describe('day items', () => {
  const week = sampleWeek();
  it('a weekday: daily cells grouped by section, unavailable left out, report separate', () => {
    const fri = buildDay(week, WEEK);
    expect(fri.report?.taskId).toBe(100);
    expect(fri.sections.map((s) => s.name)).toEqual(['Waking up like a Chayol', 'Say the 12 Pesukim']);
    expect(allTiles(fri).map((t) => t.item.name)).toEqual(['מודה אני', 'Say the 12 Pessukim:']); // Hallel unavailable Friday
    const sun = buildDay(week, TODAY);
    expect(allTiles(sun).map((t) => [t.kind, t.taskId])).toEqual([
      ['dailyCheck', 202],
      ['dailyCheck', 302],
      ['dailyNumber', 402],
    ]);
  });
  it('the Shabbos day also has the Shabbos-placed weekly items', () => {
    const sat = buildDay(week, WEEK + 1);
    expect(sat.isShabbos).toBe(true);
    const names = allTiles(sat).map((t) => t.item.name);
    expect(names).toContain('Kabolas Shabbos');
    expect(names).not.toContain('Rebbe Video');
    expect(allTiles(sat).find((t) => t.item.name === 'מודה אני')?.checked).toBe(true);
  });
  it('future days: number cells exist (not writable), boxes do not', () => {
    const thu = buildDay(week, WEEK + 6);
    expect(allTiles(thu).map((t) => [t.kind, t.writable])).toEqual([['dailyNumber', false]]);
    expect(thu.report).toBeNull();
  });
  it('server done', () => {
    const sat = buildDay(week, WEEK + 1);
    const n = allTiles(sat).find((t) => t.kind === 'dailyNumber');
    expect(n && tileServerDone(n)).toBe(true);
  });
});

describe('week items', () => {
  const week = sampleWeek();
  it('star strip: mandatory daily missions, 7 dots', () => {
    const rows = buildStarStrip(week, TODAY);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.dots).toEqual(['done', 'done', 'open', 'future', 'future', 'future', 'future']);
    expect(rows[0]?.count).toBe(2);
    expect(rows[0]?.reached).toBe(false);
    const pending = buildStarStrip(week, TODAY, (_i, jdn) => (jdn === TODAY ? true : null));
    expect(pending[0]?.count).toBe(3);
  });
  it('weekly items: placement week and active only', () => {
    const s = buildWeekSections(week);
    expect(s.flatMap((x) => x.tiles.map((t) => t.item.name))).toEqual(['Rebbe Video', 'Learning with Parents']);
  });
  it('pesukim', () => {
    const p = pesukimItems(week);
    expect(p).toHaveLength(2);
    expect(pesukimDone(p)).toBe(1);
    expect(parsePesukim(p)).toEqual([{ name: 'Torah', parts: { words: true, translation: false }, stars: 1 }]);
    expect(parsePesukim([{ ...p[0]!, name: 'Something else' }])).toBeNull();
  });
});

describe('tile state', () => {
  const base = { serverDone: false, writable: true, closed: false, control: 'check' as const };
  const tick = (state: QueueEntryState) => ({ state, checked: true });
  const untick = (state: QueueEntryState) => ({ state, checked: false });
  it('check tiles', () => {
    expect(tileState(base, null)).toBe('empty');
    expect(tileState(base, tick('held'))).toBe('held');
    expect(tileState(base, tick('queued'))).toBe('saving');
    expect(tileState(base, tick('sending'))).toBe('saving');
    expect(tileState(base, tick('failed'))).toBe('failed');
    expect(tileState({ ...base, serverDone: true }, tick('held'))).toBe('saved');
    expect(tileState({ ...base, writable: false }, null)).toBe('locked');
    expect(tileState({ ...base, closed: true }, tick('queued'))).toBe('locked');
  });
  it('check tiles: a pending untick shows empty at once; a failed one shows try again', () => {
    const done = { ...base, serverDone: true };
    expect(tileState(done, null)).toBe('saved');
    expect(tileState(done, untick('held'))).toBe('empty');
    expect(tileState(done, untick('sending'))).toBe('empty');
    expect(tileState(done, untick('failed'))).toBe('failed');
    expect(tileState(base, untick('queued'))).toBe('empty');
    expect(tileState({ ...done, closed: true }, untick('queued'))).toBe('saved');
  });
  it('number tiles: a pending raise wins over the saved value', () => {
    const n = { ...base, control: 'number' as const, serverDone: true };
    expect(tileState(n, null)).toBe('saved');
    expect(tileState(n, { state: 'held', checked: null })).toBe('held');
    expect(countsAsDone('saving')).toBe(true);
    expect(countsAsDone('failed')).toBe(false);
  });
});

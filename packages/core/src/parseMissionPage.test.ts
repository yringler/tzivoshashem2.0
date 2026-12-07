import { describe, expect, test } from 'vitest';
import { parseMissionPage } from './parseMissionPage.js';
import {
  SAMPLE_CHILD_ID,
  SAMPLE_WEEK_START_JDN,
  daily,
  parsedSample,
  sampleWeek,
  weeklyCheckbox,
  weeklyNumber,
} from '@th/testing/samples';

describe('parseMissionPage — reference sample', () => {
  const week = sampleWeek();

  test('matches the committed parsed fixture exactly', () => {
    expect(JSON.parse(JSON.stringify(week))).toEqual(parsedSample());
  });

  test('header fields', () => {
    expect(week.childId).toBe(SAMPLE_CHILD_ID);
    expect(week.weekStartJdn).toBe(SAMPLE_WEEK_START_JDN);
    expect(week.previousWeekJdn).toBe(2461378);
    expect(week.parsha).toBe('וַיֵּשֶׁב');
    expect(week.dateRangeLabel).toMatch(/^Dec 4 - Dec 10/);
  });

  test('sections only include panels with missions', () => {
    expect(week.sections[0]).toBe('Report Your Missions Daily');
    expect(week.sections).toContain('חנוכה');
    expect(week.sections).not.toContain('Mechunachim');
    expect(week.sections).not.toContain('Recruits');
  });

  test('keys are unique and section:row shaped', () => {
    const keys = week.missions.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(k).toMatch(/^\d+:\d+$/);
  });

  test('daily missions: 24, each with 7 cells Fri→Thu with consecutive JDNs', () => {
    const dailies = week.missions.filter((m) => m.kind === 'daily');
    expect(dailies).toHaveLength(24);
    for (const m of dailies) {
      expect(m.cells).toHaveLength(7);
      m.cells.forEach((c, i) => {
        expect(c.dayIndex).toBe(i);
        expect(c.jdn).toBe(SAMPLE_WEEK_START_JDN + i);
      });
    }
  });

  test('box / future cells: days ≤ today have IDs, later days are future', () => {
    const report = daily(week, '0:0');
    expect(report.name).toBe('Report Missions');
    expect(report.cells.slice(0, 3).map((c) => c.state)).toEqual(['box', 'box', 'box']);
    expect(report.cells.slice(3).every((c) => c.state === 'future')).toBe(true);
    const c0 = report.cells[0];
    expect(c0).toEqual({ state: 'box', dayIndex: 0, jdn: 2461379, taskId: 17956563, checked: false });
  });

  test('unavailable cell (Hallel on Friday)', () => {
    const hallel = daily(week, '2:4');
    expect(hallel.name).toBe('הלל');
    expect(hallel.cells[0]?.state).toBe('unavailable');
    expect(hallel.cells[1]?.state).toBe('box');
  });

  test('daily number row (12 Pesukim): number inputs on all 7 days, including future', () => {
    const p = daily(week, '4:0');
    expect(p.cells.every((c) => c.state === 'number')).toBe(true);
    expect(p.cells[6]).toEqual({ state: 'number', dayIndex: 6, jdn: 2461385, taskId: 18350548, value: null });
  });

  test('mandatory star stripped from name', () => {
    const tehillim = daily(week, '2:3');
    expect(tehillim.name).toBe('Daily Tehillim');
    expect(tehillim.mandatory).toBe(true);
    expect(tehillim.campaign).toBe('Chitas');
  });

  test('weekly checkbox / number / quota / active range / disabled', () => {
    const job = weeklyCheckbox(week, '6:0');
    expect(job).toMatchObject({ name: 'Weekly Job', taskId: 17902132, jdn: 2461380, checked: false, disabled: false, mechunachId: null, activeRange: null });

    const tq = weeklyNumber(week, '7:0');
    expect(tq).toMatchObject({ name: 'Tehillim Quota', taskId: 18255439, value: null, quota: { amount: 12, unit: 'kapitelach' } });
    expect(weeklyNumber(week, '7:1').quota).toEqual({ amount: 43, unit: 'minutes' });

    expect(weeklyCheckbox(week, '10:4').activeRange).toEqual({ start: 2461384, end: 2461385 });
    expect(weeklyNumber(week, '11:3').activeRange).toEqual({ start: 2461379, end: 2461385 });

    const learn = weeklyCheckbox(week, '12:0');
    expect(learn).toMatchObject({ checked: true, disabled: true, mechunachId: null });
  });

  test('never exposes the admin key in parsed output', () => {
    const json = JSON.stringify(week);
    expect(json).not.toMatch(/admin=/);
    expect(json).not.toMatch(/printLink/);
  });
});

/** Minimal synthetic fragment for states the redacted sample does not contain (OPEN_QUESTIONS #9). */
function fragment(cells: string[], weekly = ''): string {
  return `
<div class="slick-slider"><div class="item" data-date="26-12-06"><div class="day"><span class="hebrew">וַיֵּשֶׁב</span></div>
<div class="date">Dec 4 - Dec 10</div></div></div>
<a id="previous" href="../mobile/missionsNew.html?id=10001&d=2461378">prev</a>
<div class="panel panel-default"><div class="panel-heading">Daily <span>stuff</span></div>
<div class="panel-body dailyPanel"><ul>
<li class="task daily"><div class="short"><span class='mandStar'>*</span>  Row  </div><div class="dailyBoxes"><table><tr>
${cells.map((c) => `<td>${c}</td>`).join('\n')}
</tr></table></div></li>
</ul></div></div>
<div class="panel panel-default"><div class="panel-heading">Weekly</div><div class="panel-body"><ul>${weekly}</ul></div></div>
<div class="panel panel-default"><div class="panel-heading">Empty section</div><div class="panel-body"><ul></ul></div></div>`;
}

describe('parseMissionPage — synthetic states', () => {
  const box = (id: string, inner: 'checked' | 'unchecked'): string =>
    `<span class='dMark'><span class='dMarkID' id='${id}'></span><span class='${inner}'></span></span>`;

  test('checked dMark via ":1" suffix and via span.checked; number value attribute', () => {
    const html = fragment(
      [
        box('5:2461379:1', 'checked'),
        box('5:2461380:0', 'checked'), // contradicting id suffix — span.checked wins
        box('5:2461381:1', 'unchecked'), // id suffix wins
        `<input type="number" class="textInput" id="6:2461382" value="12">`,
        `<input type="number" class="textInput" id="6:2461383" value="">`,
        `<span class="unavilable-box"></span>`,
        `<span class='dMark'><span class='unchecked'>T</span></span>`,
      ],
      `<li class="task"><div class="short">Job</div><div class="actions"><input type="checkbox" class="box-check weekly" id="7" value="7:2461380:" checked></div></li>
       <li class="task" data="2461379:2461385"><div class="short">Count</div><input type="number" class="textInput" id="8:2461381" value="3"></li>
       <li class="task"><div class="short">Learn</div><input type="checkbox" class="box-check weekly" id="9" value="9:2461381:42" checked disabled></li>`,
    );
    const w = parseMissionPage(html, 1);
    expect(w.weekStartJdn).toBe(2461379);
    expect(w.sections).toEqual(['Daily stuff', 'Weekly']);
    const row = w.missions[0];
    if (row?.kind !== 'daily') throw new Error('expected daily');
    expect(row.name).toBe('Row');
    expect(row.mandatory).toBe(true);
    expect(row.cells.map((c) => (c.state === 'box' ? c.checked : c.state === 'number' ? c.value : c.state))).toEqual([
      true,
      true,
      true,
      12,
      null,
      'unavailable',
      'future',
    ]);
    expect(w.missions[1]).toMatchObject({ kind: 'weeklyCheckbox', taskId: 7, jdn: 2461380, checked: true, disabled: false, mechunachId: null });
    expect(w.missions[2]).toMatchObject({ kind: 'weeklyNumber', taskId: 8, value: 3, activeRange: { start: 2461379, end: 2461385 } });
    expect(w.missions[3]).toMatchObject({ kind: 'weeklyCheckbox', checked: true, disabled: true, mechunachId: '42' });
  });

  test('week start falls back to header data-date when no IDs are present', () => {
    const html = fragment(Array.from({ length: 7 }, () => `<span class='dMark'><span class='unchecked'>M</span></span>`));
    expect(parseMissionPage(html, 1).weekStartJdn).toBe(2461379);
  });

  test('throws on a page with no week information (e.g. login page)', () => {
    expect(() => parseMissionPage('<html><body>Please log in</body></html>', 1)).toThrow(/Cannot determine week/);
  });
});

import { parse, type HTMLElement } from 'node-html-parser';
import { jdnFromDataDate, weekStartFriday } from './jdn.js';
import { LAYOUT_VERSION } from './layout.js';
import type {
  ChildId,
  DailyCell,
  DailyMission,
  Jdn,
  Mission,
  MissionWeek,
  WeeklyCheckboxMission,
  WeeklyNumberMission,
} from './types.js';

const clean = (s: string | undefined | null): string =>
  (s ?? '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();

const num = (s: string | undefined | null): number | null => {
  if (s === undefined || s === null || s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

function campaignOf(li: HTMLElement): string | null {
  const src = li.querySelector('.rowImg img')?.getAttribute('src');
  const m = src ? /campaignLogos\/([^/]+?)\.svg/i.exec(src) : null;
  return m?.[1] ?? null;
}

function pictureOf(li: HTMLElement): string | null {
  const src = li.querySelector('.mediumPic img')?.getAttribute('src');
  return src ? new URL(src.replace(/^\.\.\//, '/'), 'https://tzivoshashem.com').toString() : null;
}

function rangeOf(li: HTMLElement): { start: Jdn; end: Jdn } | null {
  const d = li.getAttribute('data');
  const m = d ? /^(\d+):(\d+)$/.exec(d) : null;
  return m ? { start: Number(m[1]), end: Number(m[2]) } : null;
}

/** Collect every day-ID present so we can find the week's Friday robustly. */
function inferWeekStart(root: HTMLElement): Jdn {
  const ids: number[] = [];
  for (const el of root.querySelectorAll('span.dMarkID')) {
    const d = Number((el.getAttribute('id') ?? '').split(':')[1]);
    if (d) ids.push(d);
  }
  for (const el of root.querySelectorAll('input.textInput')) {
    const d = Number((el.getAttribute('id') ?? '').split(':')[1]);
    if (d) ids.push(d);
  }
  if (ids.length) return weekStartFriday(Math.min(...ids));
  const dataDate = root.querySelector('.slick-slider .item')?.getAttribute('data-date');
  const j = dataDate ? jdnFromDataDate(dataDate) : null;
  if (j === null) throw new Error('Cannot determine week from mission page');
  return weekStartFriday(j);
}

function parseDailyCells(li: HTMLElement, weekStart: Jdn): DailyCell[] {
  const tds = li.querySelectorAll('.dailyBoxes > table td');
  const cells: DailyCell[] = [];
  tds.forEach((td, dayIndex) => {
    const jdn = weekStart + dayIndex;
    const markId = td.querySelector('span.dMarkID')?.getAttribute('id');
    const numInput = td.querySelector('input.textInput');
    if (markId) {
      const [t, d, s] = markId.split(':');
      // State is the 3rd id part; the sibling span.checked is a second signal (OPEN_QUESTIONS #9).
      const checked = s === '1' || td.querySelector('span.dMark > span.checked') !== null;
      cells.push({ state: 'box', dayIndex, jdn: Number(d) || jdn, taskId: Number(t), checked });
    } else if (numInput) {
      const [t, d] = (numInput.getAttribute('id') ?? '').split(':');
      cells.push({ state: 'number', dayIndex, jdn: Number(d) || jdn, taskId: Number(t), value: num(numInput.getAttribute('value')) });
    } else if (td.querySelector('.unavilable-box, .unavailable-box')) {
      cells.push({ state: 'unavailable', dayIndex, jdn });
    } else {
      cells.push({ state: 'future', dayIndex, jdn });
    }
  });
  return cells;
}

export function parseMissionPage(html: string, childId: ChildId): MissionWeek {
  const root = parse(html, { comment: false, blockTextElements: { script: false, style: false } });
  const weekStartJdn = inferWeekStart(root);

  const parsha = clean(root.querySelector('.slick-slider .day .hebrew')?.text) || null;
  const dateRangeLabel =
    root.querySelectorAll('.slick-slider .date').map((e) => clean(e.text)).find((t) => t.length > 0) ?? null;
  const prevHref = root.querySelector('#previous')?.getAttribute('href') ?? '';
  const prevM = /[?&]d=(\d+)/.exec(prevHref);
  const previousWeekJdn = prevM ? Number(prevM[1]) : null;

  const sections: string[] = [];
  const missions: Mission[] = [];

  root.querySelectorAll('.panel').forEach((panel) => {
    const heading = clean(panel.querySelector('.panel-heading')?.text);
    const lis = panel.querySelectorAll('li.task');
    if (!heading || lis.length === 0) return;
    const sectionIndex = sections.push(heading) - 1;

    lis.forEach((li, rowIndex) => {
      const base = {
        key: `${sectionIndex}:${rowIndex}`,
        section: heading,
        name: clean(li.querySelector('.short')?.text),
        description: clean(li.querySelector('.long')?.text),
        mandatory: li.querySelector('.short .mandStar') !== null,
        campaign: campaignOf(li),
        pictureUrl: pictureOf(li),
      };

      if (li.classList.contains('daily')) {
        const m: DailyMission = { ...base, kind: 'daily', cells: parseDailyCells(li, weekStartJdn) };
        missions.push(m);
        return;
      }

      const checkbox = li.querySelector('input.box-check');
      const numberInput = li.querySelector('input.textInput');
      if (checkbox) {
        const [t, d, mech] = (checkbox.getAttribute('value') ?? '').split(':');
        const m: WeeklyCheckboxMission = {
          ...base,
          kind: 'weeklyCheckbox',
          taskId: Number(t),
          jdn: Number(d),
          checked: checkbox.hasAttribute('checked'),
          disabled: checkbox.hasAttribute('disabled'),
          mechunachId: mech ? mech : null,
          activeRange: rangeOf(li),
        };
        missions.push(m);
      } else if (numberInput) {
        const [t, d] = (numberInput.getAttribute('id') ?? '').split(':');
        const qty = num(li.querySelector('.tQty')?.text);
        const min = num(li.querySelector('.tMin')?.text);
        const m: WeeklyNumberMission = {
          ...base,
          kind: 'weeklyNumber',
          taskId: Number(t),
          jdn: Number(d),
          value: num(numberInput.getAttribute('value')),
          quota: qty !== null ? { amount: qty, unit: 'kapitelach' } : min !== null ? { amount: min, unit: 'minutes' } : null,
          activeRange: rangeOf(li),
        };
        missions.push(m);
      }
    });
  });

  return { childId, weekStartJdn, parsha, dateRangeLabel, previousWeekJdn, sections, missions };
}

/** Hash of the printable layout — detects mission-list changes between print and scan. */
export async function layoutHash(week: MissionWeek): Promise<string> {
  const shape = week.missions.map((m) => [m.key, m.section, m.name, m.kind, m.kind === 'daily' ? m.cells.map((c) => c.state === 'unavailable' ? 'x' : c.state === 'number' ? 'n' : 'b').join('') : '']);
  const data = new TextEncoder().encode(JSON.stringify([LAYOUT_VERSION, shape]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

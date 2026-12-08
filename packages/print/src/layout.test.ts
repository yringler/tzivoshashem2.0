import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMissionPage, layoutHash } from '@th/core/parseMissionPage';
import { FIDUCIAL_IDS, FIDUCIAL_QUIET_MM, LAYOUT_VERSION, PAGE_LETTER, fiducialRect, type Rect, type SheetLayout } from '@th/core/layout';
import { isPesukim } from '@th/core/missions';
import type { MissionWeek } from '@th/core/types';
import { COL_W, GEOM, buildLayout, planSheet } from './layout.js';

const html = readFileSync('reference/samples/getMissionPage.response.html', 'utf8');
const sampleWeek = (): MissionWeek => parseMissionPage(html, 10001);

const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });

async function sampleLayout(): Promise<SheetLayout> {
  const week = sampleWeek();
  return buildLayout(week, await layoutHash(week));
}

describe('buildLayout (sample week)', () => {
  it('is deterministic and child-independent', async () => {
    const a = await sampleLayout();
    const b = await sampleLayout();
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const other = { ...sampleWeek(), childId: 10002 };
    const c = buildLayout(other, await layoutHash(other));
    expect(JSON.stringify(c)).toBe(JSON.stringify(a));
    expect(JSON.stringify(a)).not.toMatch(/Yosef|10001/);
  });

  it('ignores checked/value state (only the shape matters)', async () => {
    const week = sampleWeek();
    const flipped: MissionWeek = {
      ...week,
      missions: week.missions.map((m) =>
        m.kind === 'weeklyCheckbox' ? { ...m, checked: !m.checked } : m.kind === 'weeklyNumber' ? { ...m, value: 7 } : m,
      ),
    };
    expect(buildLayout(flipped, 'x')).toEqual(buildLayout(week, 'x'));
  });

  it('has the expected page count and metadata', async () => {
    const l = await sampleLayout();
    expect(l.v).toBe(LAYOUT_VERSION);
    expect(l.page).toEqual({ w: PAGE_LETTER.w, h: PAGE_LETTER.h });
    expect(l.pages).toBe(2);
    for (const c of l.cells) expect(c.page).toBeGreaterThanOrEqual(0), expect(c.page).toBeLessThan(l.pages);
  });

  it('keeps every cell on the page, clear of fiducial quiet zones, the QR and each other', async () => {
    const l = await sampleLayout();
    const fids = FIDUCIAL_IDS.map((i) => grow(fiducialRect(i, l.page), FIDUCIAL_QUIET_MM));
    for (const f of fids) expect(overlaps(f, l.qrRect)).toBe(false);
    for (const c of l.cells) {
      const r = c.rect;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(l.page.w);
      expect(r.y + r.h).toBeLessThanOrEqual(l.page.h);
      for (const f of fids) expect(overlaps(r, f)).toBe(false);
      expect(overlaps(r, l.qrRect)).toBe(false);
    }
    for (let p = 0; p < l.pages; p++) {
      const onPage = l.cells.filter((c) => c.page === p);
      for (let i = 0; i < onPage.length; i++)
        for (let j = i + 1; j < onPage.length; j++) {
          const a = onPage[i];
          const b = onPage[j];
          if (a && b) expect(overlaps(a.rect, b.rect), `${a.missionKey}/${a.dayIndex} vs ${b.missionKey}/${b.dayIndex}`).toBe(false);
        }
    }
  });

  it('uses boxes of at least 6 mm (daily) / 8 mm (weekly) and 3-digit combs inside their field', async () => {
    const l = await sampleLayout();
    for (const c of l.cells) {
      if (c.kind === 'checkbox') {
        const min = c.dayIndex === undefined ? 8 : 6;
        expect(c.rect.w).toBeGreaterThanOrEqual(min);
        expect(c.rect.h).toBeGreaterThanOrEqual(min);
      } else {
        expect(c.digitRects).toHaveLength(3);
        for (const d of c.digitRects) {
          expect(d.w).toBeGreaterThanOrEqual(8);
          expect(d.h).toBeGreaterThanOrEqual(8);
          expect(d.x).toBeGreaterThanOrEqual(c.rect.x - 1e-6);
          expect(d.x + d.w).toBeLessThanOrEqual(c.rect.x + c.rect.w + 1e-6);
        }
      }
    }
  });

  it('covers every printable mission with the right cells', async () => {
    const week = sampleWeek();
    const l = await sampleLayout();
    const cellsOf = (key: string) => l.cells.filter((c) => c.missionKey === key);
    for (const m of week.missions) {
      const cs = cellsOf(m.key);
      if (isPesukim(m)) {
        expect(cs).toHaveLength(0);
        expect(l.missions.some((x) => x.key === m.key)).toBe(false);
      } else if (m.kind === 'weeklyCheckbox') {
        if (m.disabled) {
          expect(cs).toHaveLength(0);
          expect(l.missions.some((x) => x.key === m.key)).toBe(false);
        } else {
          expect(cs).toHaveLength(1);
          expect(cs[0]?.kind).toBe('checkbox');
          expect(cs[0]?.dayIndex).toBeUndefined();
        }
      } else if (m.kind === 'weeklyNumber') {
        expect(cs.map((c) => c.kind)).toEqual(['number']);
      } else {
        const expected = m.cells.filter((c) => c.state !== 'unavailable').map((c) => c.dayIndex);
        expect(cs.map((c) => c.dayIndex)).toEqual(expected);
        const isNum = m.cells.some((c) => c.state === 'number');
        for (const c of cs) expect(c.kind).toBe(isNum ? 'number' : 'checkbox');
      }
    }
    // Sample specifics: הלל (2:4) is unavailable on Friday; future days are still cells.
    expect(cellsOf('2:4').map((c) => c.dayIndex)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(cellsOf('0:0').map((c) => c.dayIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(l.missions.filter((m) => /12 Pe/.test(m.section))).toHaveLength(0);
    expect(cellsOf('4:0')).toHaveLength(0); // "Say the 12 Pessukim" daily-number row
  });

  it('aligns daily columns: same dayIndex ⇒ same x within each newspaper column', async () => {
    const l = await sampleLayout();
    const colStep = COL_W + GEOM.colGap;
    const xs = new Map<number, Set<number>>();
    for (const c of l.cells) {
      if (c.kind !== 'checkbox' || c.dayIndex === undefined) continue;
      const col = c.rect.x >= GEOM.left + colStep ? 1 : 0;
      const rel = Math.round((c.rect.x - col * colStep) * 100) / 100;
      (xs.get(c.dayIndex) ?? xs.set(c.dayIndex, new Set()).get(c.dayIndex))?.add(rel);
    }
    expect(xs.size).toBe(7);
    for (const s of xs.values()) expect(s.size).toBe(1);
  });

  it('puts a day header above every column stretch of daily rows', async () => {
    const plan = planSheet(sampleWeek());
    const headers = plan.decorations.filter((d) => d.t === 'dayHeader');
    for (const d of plan.decorations) {
      if (d.t !== 'dailyRow') continue;
      const above = headers.filter((h) => h.page === d.page && h.rect.x === d.rect.x && h.rect.y < d.rect.y);
      expect(above.length, d.missionKey).toBeGreaterThan(0);
      // Nothing but daily rows / section bands between the nearest header and this row.
      const h = above.reduce((a, b) => (b.rect.y > a.rect.y ? b : a));
      const between = plan.decorations.filter(
        (x) => x.t === 'weeklyItem' && x.page === d.page && x.rect.x === d.rect.x && x.rect.y > h.rect.y && x.rect.y < d.rect.y,
      );
      expect(between, d.missionKey).toHaveLength(0);
    }
  });

  it('keeps every row inside its column', async () => {
    const plan = planSheet(sampleWeek());
    for (const d of plan.decorations) {
      if (d.t !== 'dailyRow' && d.t !== 'weeklyItem') continue;
      expect(d.rect.w).toBeCloseTo(COL_W, 1);
      expect(d.rect.y + d.rect.h).toBeLessThanOrEqual(GEOM.bottom + 1e-6);
    }
  });

  it('round-trips through JSON', async () => {
    const l = await sampleLayout();
    expect(JSON.parse(JSON.stringify(l))).toEqual(l);
  });

  it('fits a small week on one page and excludes unavailable cells', () => {
    const week = sampleWeek();
    const small: MissionWeek = {
      ...week,
      missions: week.missions.filter((m) => m.key === '2:4' || m.key === '6:0' || m.key === '5:0'),
    };
    const plan = planSheet(small);
    expect(plan.pages).toBe(1);
    expect(plan.cells).toHaveLength(6 + 1 + 1);
    const row = plan.decorations.find((d) => d.t === 'dailyRow');
    expect(row && row.t === 'dailyRow' ? row.unavailable.map((u) => u.dayIndex) : null).toEqual([0]);
  });
});

import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { toScannedSheet, numberCropsToRead, cellId } from './toSheet.js';
import { renderReviewHtml } from './report.js';
import { planSync } from '@th/core/sync';
import { layoutHash } from '@th/core/parseMissionPage';
import { LAYOUT_VERSION, type CellReading, type GrayImage, type ScanPageResult, type SheetLayout } from '@th/core/layout';

type NoCrop<T> = T extends unknown ? Omit<T, 'crop'> : never;
import type { MissionWeek } from '@th/core/types';

const crop: GrayImage = { width: 2, height: 2, data: new Uint8Array([0, 255, 255, 0]) };
const layout = { v: LAYOUT_VERSION, layoutHash: 'h', page: { w: 215.9, h: 279.4 }, pages: 1, qrRect: { x: 0, y: 0, w: 1, h: 1 }, cells: [], missions: [] } as SheetLayout;

function page(readings: NoCrop<CellReading>[], qr: Partial<ScanPageResult['qr']> = {}): ScanPageResult {
  return {
    qr: { v: 1, c: 10001, w: 2461379, h: 'h', ...qr },
    layout,
    rectified: crop,
    pxPerMm: 4,
    readings: readings.map((r) => ({ ...r, crop }) as CellReading),
    warnings: [],
  };
}

const readings: NoCrop<CellReading>[] = [
  { kind: 'checkbox', missionKey: '0:0', dayIndex: 0, fillRatio: 0.4, decision: 'checked' },
  { kind: 'checkbox', missionKey: '0:0', dayIndex: 1, fillRatio: 0.01, decision: 'empty' },
  { kind: 'checkbox', missionKey: '0:0', dayIndex: 2, fillRatio: 0.1, decision: 'review' },
  { kind: 'number', missionKey: '5:0', fillRatio: 0.2, blank: false },
  { kind: 'number', missionKey: '7:0', fillRatio: 0.0, blank: true },
  { kind: 'number', missionKey: '7:1', fillRatio: 0.2, blank: false },
  { kind: 'number', missionKey: '2:3', dayIndex: 1, fillRatio: 0.2, blank: false },
];
const numbers = [
  { missionKey: '5:0', value: 12, confidence: 0.95 },
  { missionKey: '7:1', value: 3, confidence: 0.5 },
  // 2:3@1 missing → unread
];

describe('toScannedSheet', () => {
  test('additive default: review/unread/low-confidence excluded, blanks omitted', () => {
    const { sheet, review, outcomes } = toScannedSheet([page(readings)], numbers);
    expect(sheet).toMatchObject({ childId: 10001, weekStartJdn: 2461379, layoutHash: 'h' });
    expect(sheet.cells).toEqual([
      { missionKey: '0:0', dayIndex: 0, checked: true, confidence: 1 },
      { missionKey: '0:0', dayIndex: 1, checked: false, confidence: 1 },
      { missionKey: '5:0', value: 12, confidence: 0.95 },
    ]);
    expect(review.map((r) => [r.missionKey, r.reason])).toEqual([
      ['0:0', 'checkbox-ambiguous'],
      ['7:1', 'number-low-confidence'],
      ['2:3', 'number-unread'],
    ]);
    expect(outcomes).toHaveLength(readings.length);
  });

  test('allowRemovals: blank combs become value:null (clear) cells', () => {
    const { sheet } = toScannedSheet([page(readings)], numbers, { allowRemovals: true });
    expect(sheet.cells).toContainEqual({ missionKey: '7:0', value: null, confidence: 1 });
  });

  test('overrides win and carry confidence 1', () => {
    const { sheet, review } = toScannedSheet([page(readings)], numbers, {
      overrides: { [cellId('0:0', 2)]: { checked: true }, [cellId('7:1')]: { value: 8 }, [cellId('0:0', 0)]: { skip: true } },
    });
    expect(sheet.cells).toContainEqual({ missionKey: '0:0', dayIndex: 2, checked: true, confidence: 1 });
    expect(sheet.cells).toContainEqual({ missionKey: '7:1', value: 8, confidence: 1 });
    expect(sheet.cells.some((c) => c.missionKey === '0:0' && 'dayIndex' in c && c.dayIndex === 0)).toBe(false);
    expect(review.map((r) => r.missionKey)).toEqual(['2:3']);
  });

  test('pages from different sheets are rejected; duplicate cells dedupe', () => {
    expect(() => toScannedSheet([page(readings), page(readings, { c: 2 })], [])).toThrow(/different sheets/);
    const { sheet } = toScannedSheet([page(readings, { p: 0 }), page(readings, { p: 1 })], numbers);
    expect(sheet.cells).toHaveLength(3);
  });

  test('numberCropsToRead skips blanks', () => {
    expect(numberCropsToRead([page(readings)]).map((c) => cellId(c.missionKey, c.dayIndex))).toEqual(['5:0@w', '7:1@w', '2:3@1']);
  });

  test('plans additively against the sample week; report renders without secrets', async () => {
    const week = JSON.parse(readFileSync(new URL('../../../reference/samples/getMissionPage.parsed.json', import.meta.url), 'utf8')) as MissionWeek;
    const h = await layoutHash(week);
    const { sheet, review, outcomes } = toScannedSheet([page(readings, { c: week.childId, w: week.weekStartJdn, h })], numbers);
    const plan = await planSync(week, sheet, { todayJdn: week.weekStartJdn + 2 });
    expect(plan.layoutMismatch).toBe(false);
    expect(plan.ops.some((o) => o.op.startsWith('delete'))).toBe(false);
    expect(plan.ops).toContainEqual(expect.objectContaining({ op: 'addDaily', jdn: week.weekStartJdn }));
    const html = renderReviewHtml({ outcomes, review, plan, missions: week.missions, allowRemovals: false });
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('Report Missions');
    expect(html).not.toMatch(/PHPSESSID|admin=|password/i);
  });
});

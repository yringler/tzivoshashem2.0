/** Strict validation of untrusted JSON bodies (no `any`, no schema lib): the sheet/plan parts of the paper app. */
import type { ScannedCell, ScannedSheet, WriteOp } from '@th/core/types';
import { BadRequest, childIdOf, isInt, jdnOf, missionKey, obj, optConfidence, optDayIndex } from '@th/server/validate';

export * from '@th/server/validate';

export function cell(v: unknown): ScannedCell {
  const o = obj(v, 'cell');
  const key = missionKey(o['missionKey']);
  const day = optDayIndex(o['dayIndex']);
  const confidence = optConfidence(o['confidence'], 'confidence');
  const conf = confidence === undefined ? {} : { confidence };
  if ('checked' in o) {
    if (typeof o['checked'] !== 'boolean') throw new BadRequest('checked must be boolean');
    if ('value' in o) throw new BadRequest('cell has both checked and value');
    return day === undefined ? { missionKey: key, checked: o['checked'], ...conf } : { missionKey: key, dayIndex: day, checked: o['checked'], ...conf };
  }
  if ('value' in o) {
    const val = o['value'];
    if (val !== null && !isInt(val, 0, 999)) throw new BadRequest('value must be an integer 0..999 or null');
    return day === undefined ? { missionKey: key, value: val, ...conf } : { missionKey: key, dayIndex: day, value: val, ...conf };
  }
  throw new BadRequest('cell needs checked or value');
}

export function sheet(v: unknown): ScannedSheet {
  const o = obj(v, 'sheet');
  if (!Array.isArray(o['cells']) || o['cells'].length > 1000) throw new BadRequest('sheet.cells must be an array (≤1000)');
  if (typeof o['layoutHash'] !== 'string' || !/^[0-9a-zA-Z_-]{1,128}$/.test(o['layoutHash'])) throw new BadRequest('bad layoutHash');
  return {
    childId: childIdOf(o['childId']),
    weekStartJdn: jdnOf(o['weekStartJdn'], 'weekStartJdn'),
    layoutHash: o['layoutHash'],
    cells: (o['cells'] as unknown[]).map(cell),
  };
}

/** Canonical, order-insensitive fingerprint of write ops (labels excluded) — for "did the plan change?". */
export function opsFingerprint(ops: readonly unknown[]): string {
  const norm = ops.map((op) => {
    const o = obj(op, 'op');
    return JSON.stringify([o['op'], o['childId'], o['taskId'], o['jdn'], o['value'] ?? null, o['mechunachId'] ?? null]);
  });
  return JSON.stringify(norm.sort());
}

export function expectedOps(v: unknown): unknown[] {
  if (!Array.isArray(v) || v.length > 1000) throw new BadRequest('expectedOps must be an array');
  return v;
}

export type { WriteOp };

/** Strict validation of untrusted JSON bodies (no `any`, no schema lib). */
import type { ScannedCell, ScannedSheet, WriteOp } from '../../core/types.js';

export class BadRequest extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const MISSION_KEY = /^\d{1,3}:\d{1,3}$/;

export function obj(v: unknown, what = 'body'): Record<string, unknown> {
  if (!isObj(v)) throw new BadRequest(`${what} must be an object`);
  return v;
}

export function optBool(v: unknown, what: string): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v !== 'boolean') throw new BadRequest(`${what} must be a boolean`);
  return v;
}

export function optConfidence(v: unknown, what: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !(v >= 0 && v <= 1)) throw new BadRequest(`${what} must be 0..1`);
  return v;
}

export function missionKey(v: unknown): string {
  if (typeof v !== 'string' || !MISSION_KEY.test(v)) throw new BadRequest('bad missionKey');
  return v;
}

export function optDayIndex(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isInt(v, 0, 6)) throw new BadRequest('bad dayIndex');
  return v;
}

export function childIdOf(v: unknown): number {
  if (typeof v === 'string' && /^\d{1,10}$/.test(v)) v = Number(v);
  if (!isInt(v, 1, 2 ** 31)) throw new BadRequest('bad childId');
  return v;
}

export function jdnOf(v: unknown, what = 'jdn'): number {
  if (!isInt(v, 2_400_000, 2_600_000)) throw new BadRequest(`bad ${what}`);
  return v;
}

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

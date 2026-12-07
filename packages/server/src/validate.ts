/** Strict validation of untrusted JSON bodies (no `any`, no schema lib). Generic parts shared by the apps. */

export class BadRequest extends Error {}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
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

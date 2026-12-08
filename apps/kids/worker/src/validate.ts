/** Strict parsing of the untrusted POST /api/marks body (no casts, no schema library). Any violation → 400. */
import { weekStartFriday } from '@th/core/jdn';
import type { KidsMarkInput } from '@th/core/kids';
import { BadRequest, childIdOf, isInt, isObj, jdnOf, missionKey } from '@th/server/validate';
import { KIDS_LIMITS, type Mark, type MarksRequest } from '../../shared/contract.js';

const CLIENT_MARK_ID = /^[A-Za-z0-9_-]{8,64}$/;
const KINDS = new Set<string>(['dailyCheck', 'dailyNumber', 'weeklyCheck', 'weeklyNumber']);

function taskIdOf(v: unknown): number {
  if (!isInt(v, 1, 2 ** 31)) throw new BadRequest('bad taskId');
  return v;
}

/** Numbers: any finite number reaches the planner (which rejects non-integers and > 999 as invalid_value), but 0 or less is a client bug: 0 would clear the value on the official site. */
function valueOf(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new BadRequest('value must be a number');
  if (v < KIDS_LIMITS.numberMin) throw new BadRequest(`value must be at least ${KIDS_LIMITS.numberMin}`);
  return v;
}

/** Wanted state of a box: absent means true (clients before unticking existed only ever ticked). */
function checkedOf(v: unknown): boolean {
  if (v === undefined) return true;
  if (typeof v !== 'boolean') throw new BadRequest('checked must be a boolean');
  return v;
}

function markOf(v: unknown): Mark {
  if (!isObj(v)) throw new BadRequest('mark must be an object');
  const clientMarkId = v['clientMarkId'];
  if (typeof clientMarkId !== 'string' || !CLIENT_MARK_ID.test(clientMarkId)) throw new BadRequest('bad clientMarkId');
  const kind = v['kind'];
  if (typeof kind !== 'string' || !KINDS.has(kind)) throw new BadRequest('bad kind');
  const base = { clientMarkId, missionKey: missionKey(v['missionKey']), taskId: taskIdOf(v['taskId']) };
  switch (kind) {
    case 'dailyCheck':
      return { ...base, kind, dayJdn: jdnOf(v['dayJdn'], 'dayJdn'), checked: checkedOf(v['checked']) };
    case 'dailyNumber':
      return { ...base, kind, dayJdn: jdnOf(v['dayJdn'], 'dayJdn'), value: valueOf(v['value']) };
    case 'weeklyCheck':
      return { ...base, kind, checked: checkedOf(v['checked']) };
    case 'weeklyNumber':
      return { ...base, kind, value: valueOf(v['value']) };
    default:
      throw new BadRequest('bad kind');
  }
}

export function parseMarksRequest(body: Record<string, unknown>): MarksRequest {
  const childId = childIdOf(body['childId']);
  const weekStartJdn = jdnOf(body['weekStartJdn'], 'weekStartJdn');
  if (weekStartFriday(weekStartJdn) !== weekStartJdn) throw new BadRequest('weekStartJdn must be a Friday');
  const raw = body['marks'];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > KIDS_LIMITS.maxMarksPerFlush) {
    throw new BadRequest(`marks must be an array of 1..${KIDS_LIMITS.maxMarksPerFlush}`);
  }
  const marks = raw.map(markOf);
  if (new Set(marks.map((m) => m.clientMarkId)).size !== marks.length) throw new BadRequest('duplicate clientMarkId');
  return { childId, weekStartJdn, marks };
}

/** Contract mark → the core planner's input (the index in the array correlates results). */
export function toPlannerInput(m: Mark): KidsMarkInput {
  switch (m.kind) {
    case 'dailyCheck':
      return { kind: m.kind, taskId: m.taskId, dayJdn: m.dayJdn, checked: m.checked, missionKey: m.missionKey };
    case 'dailyNumber':
      return { kind: m.kind, taskId: m.taskId, dayJdn: m.dayJdn, value: m.value, missionKey: m.missionKey };
    case 'weeklyCheck':
      return { kind: m.kind, taskId: m.taskId, checked: m.checked, missionKey: m.missionKey };
    case 'weeklyNumber':
      return { kind: m.kind, taskId: m.taskId, value: m.value, missionKey: m.missionKey };
  }
}

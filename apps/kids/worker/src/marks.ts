/**
 * POST /api/marks: validate → rate limits → per-child lock → ownership + window → live page → plan →
 * throttled writes → one updateMedalsRanks → re-fetch → verify (docs/KIDS_APP_PLAN.md §2.5).
 */
import { WriteRefusedError, type TzivosHashemClient } from '@th/core/client';
import { kidsWindow, planKidsMarks, verifyKidsMarks, isWeekInWindow, type KidsOp } from '@th/core/kids';
import type { MissionWeek, UpdateMedalsRanksResponse } from '@th/core/types';
import type { SessionUser } from '@th/server/auth';
import { enforceRate } from '@th/server/handlers';
import { json, readJson } from '@th/server/http';
import { resolveToday } from '@th/server/today';
import { KIDS_LIMITS, type Awards, type MarkResult, type MarksResponse } from '../../shared/contract.js';
import type { Env, KidsRuntime } from './app.js';
import { kidsError } from './errors.js';
import { KIDS_RATE, KIDS_SERVER } from './limits.js';
import { fetchLiveWeek } from './liveWeek.js';
import { ownKid } from './children.js';
import { toKidsWeek } from './toKidsWeek.js';
import { parseMarksRequest, toPlannerInput } from './validate.js';

export interface AppliedOp {
  i: number;
  op: KidsOp;
  ok: boolean;
  /** Not ok because the site explicitly answered `false` (a refusal), not because of an error page or the network. */
  refused: boolean;
}

/**
 * Writes planned ops one by one, in order. Deletes only ever come from a box the child unticked (planKidsMarks).
 * A failed write does not stop the batch (each mark gets its own result).
 */
export async function applyOps(client: TzivosHashemClient, ops: readonly { i: number; op: KidsOp }[], log: (m: string) => void): Promise<AppliedOp[]> {
  const out: AppliedOp[] = [];
  for (const { i, op } of ops) {
    try {
      switch (op.op) {
        case 'addDaily':
          await client.addDailyMark(op.childId, op.taskId, op.jdn);
          break;
        case 'deleteDaily':
          await client.deleteDailyMark(op.childId, op.taskId, op.jdn);
          break;
        case 'addWeekly':
          await client.addWeeklyMark(op.childId, op.taskId, op.jdn, op.mechunachId);
          break;
        case 'deleteWeekly':
          await client.deleteWeeklyMark(op.childId, op.taskId, op.jdn, op.mechunachId);
          break;
        case 'setNumber':
          await client.setNumber(op.childId, op.taskId, op.jdn, op.value);
          break;
      }
      out.push({ i, op, ok: true, refused: false });
    } catch (e) {
      log(`kids write failed (${op.op}): ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`);
      out.push({ i, op, ok: false, refused: e instanceof WriteRefusedError });
    }
  }
  return out;
}

export async function handleMarks(rt: KidsRuntime, req: Request, env: Env, user: SessionUser): Promise<Response> {
  const { deps, sessions } = rt;
  const nowMs = deps.now().getTime();
  const body = parseMarksRequest(await readJson(req, KIDS_LIMITS.maxMarksBodyBytes));

  await enforceRate(env.DB, 'kidsFlush', user.id, KIDS_RATE.kidsFlush, nowMs, 'saves');

  const release = rt.locks.tryAcquire(user.id, body.childId);
  if (!release) {
    throw kidsError(409, 'busy', 'Another save for this child is still running.', { retryAfter: KIDS_SERVER.busyRetryAfterS });
  }
  try {
    await ownKid(sessions, env, user, body.childId);
    const today = resolveToday(req.headers, env, deps.now());
    const window = kidsWindow(today.todayJdn);
    if (!isWeekInWindow(body.weekStartJdn, window)) throw kidsError(403, 'outside_window', 'This week can no longer be changed here.');

    const live = await fetchLiveWeek(sessions, env, user, body.childId, body.weekStartJdn, deps.log);
    const noAwards: Awards = { medal: false, rank: null };

    if (rt.closed.isClosed(user.id, body.childId, body.weekStartJdn, nowMs)) {
      const res: MarksResponse = {
        results: body.marks.map((m) => ({ clientMarkId: m.clientMarkId, status: 'rejected', reason: 'week_closed' })),
        week: toKidsWeek(live, { todayJdn: today.todayJdn, window, open: false }),
        today,
        awards: noAwards,
      };
      return jsonOk(res);
    }

    const verdicts = planKidsMarks(live, body.marks.map(toPlannerInput), { todayJdn: today.todayJdn, window });
    for (const [i, v] of verdicts.entries()) {
      const m = body.marks[i];
      if (v.status === 'write' && m && !keyMatches(live, m.missionKey, m.taskId)) {
        deps.log(`kids marks: missionKey ${m.missionKey} does not match taskId ${m.taskId} (taskId used)`);
      }
    }
    const toWrite = verdicts.flatMap((v) => (v.status === 'write' ? [{ i: v.i, op: v.op }] : []));
    // The daily quota is charged only for real writes, after the busy, ownership and window checks, so retries of a
    // busy batch and marks that are already there do not use it up.
    if (toWrite.length > 0) await enforceRate(env.DB, 'kidsMarks', user.id, KIDS_RATE.kidsMarks, nowMs, 'missions marked today', toWrite.length);

    let applied: AppliedOp[] = [];
    let after: MissionWeek = live;
    let verified = new Set<number>();
    let medals: UpdateMedalsRanksResponse | null = null;
    if (toWrite.length > 0) {
      const client = (await sessions.siteFor(env, user)).client;
      applied = await applyOps(client, toWrite, deps.log);
      if (applied.some((a) => a.ok)) {
        try {
          medals = await client.updateMedalsRanks(body.childId);
        } catch {
          medals = null; // no award; the marks themselves are what matter
        }
      }
      after = await fetchLiveWeek(sessions, env, user, body.childId, body.weekStartJdn, deps.log);
      verified = verifyKidsMarks(after, applied.filter((a) => a.ok));
      // add_mark overwrites, so two isolates racing on one number could lower it (FlushLocks is per isolate). If the
      // page shows a number that another write changed to below ours (above what we read, below what we wrote), raise
      // it back once (still only raising: never below what we sent). A write the site simply did not keep is left alone.
      const lowered = applied.filter((a) => a.ok && !verified.has(a.i) && overwrittenLower(live, after, a.op));
      if (lowered.length > 0) {
        deps.log(`kids marks: ${lowered.length} number(s) lower than written after the batch; rewriting once`);
        await applyOps(client, lowered, deps.log);
        after = await fetchLiveWeek(sessions, env, user, body.childId, body.weekStartJdn, deps.log);
        verified = verifyKidsMarks(after, applied.filter((a) => a.ok));
      }
    }

    // A past week where the site answered every write (refused it, or accepted it without keeping it) and none stuck:
    // the official site has closed it. A write that simply errored (an error page, a dropped connection) says nothing
    // about the week, so any such error keeps it open: those marks come back 'failed' and the client retries. A
    // current-week failure never closes a week.
    let open = true;
    const answered = applied.filter((a) => a.ok || a.refused);
    if (body.weekStartJdn < window.currentWeekStartJdn && answered.length > 0 && answered.length === applied.length && verified.size === 0) {
      rt.closed.close(user.id, body.childId, body.weekStartJdn, nowMs);
      open = false;
      deps.log(`kids marks: past week ${body.weekStartJdn} kept none of ${applied.length} writes; marked closed`);
    }

    const okByI = new Map(applied.map((a) => [a.i, a.ok]));
    const results = verdicts.map((v, i): MarkResult => {
      const clientMarkId = body.marks[i]?.clientMarkId ?? '';
      if (v.status === 'already') return { clientMarkId, status: 'already' };
      if (v.status === 'rejected') return { clientMarkId, status: 'rejected', reason: v.reason };
      if (!okByI.get(v.i)) return { clientMarkId, status: 'failed' };
      return { clientMarkId, status: verified.has(v.i) ? 'saved' : 'unverified' };
    });

    const res: MarksResponse = {
      results,
      week: toKidsWeek(after, { todayJdn: today.todayJdn, window, open }),
      today,
      awards: await awardsFrom(rt, env, user, body.childId, medals),
    };
    return jsonOk(res);
  } finally {
    release();
  }
}

async function awardsFrom(rt: KidsRuntime, env: Env, user: SessionUser, childId: number, res: UpdateMedalsRanksResponse | null): Promise<Awards> {
  if (!res) return { medal: false, rank: null };
  const medal = !!res.medal;
  if (!res.rank) return { medal, rank: null };
  try {
    const kid = (await rt.sessions.familyChildren(env, user, { fresh: true })).find((c) => c.id === childId);
    return { medal, rank: kid ? { name: kid.rank, ord: kid.rankOrd } : null };
  } catch {
    return { medal, rank: null };
  }
}

const jsonOk = (data: MarksResponse): Response => json(data);

/** Value of a number control on a page (null when the page has no such control). */
function numberOn(week: MissionWeek, taskId: number, jdn: number): number | null {
  for (const m of week.missions) {
    if (m.kind === 'daily') {
      const c = m.cells.find((x) => x.state === 'number' && x.taskId === taskId && x.jdn === jdn);
      if (c && c.state === 'number') return c.value ?? 0;
      continue;
    }
    if (m.kind === 'weeklyNumber' && m.taskId === taskId) return m.value ?? 0;
  }
  return null;
}

/** A number another write changed after we read it, to something below the value we wrote (a concurrent lower write won). */
function overwrittenLower(live: MissionWeek, after: MissionWeek, op: KidsOp): boolean {
  if (op.op !== 'setNumber') return false;
  const before = numberOn(live, op.taskId, op.jdn);
  const now = numberOn(after, op.taskId, op.jdn);
  return before !== null && now !== null && now > before && now < op.value;
}

/** missionKey is only a diagnostic cross-check: true when the key names the control the taskId found. */
function keyMatches(live: MissionWeek, missionKey: string, taskId: number): boolean {
  const m = live.missions.find((x) => x.key === missionKey);
  if (!m) return false;
  if (m.kind === 'daily') return m.cells.some((c) => (c.state === 'box' || c.state === 'number') && c.taskId === taskId);
  return m.taskId === taskId;
}

/** Reading the official week for the kids Worker: checks the week returned is the one asked for. */
import { AuthError } from '@th/core/client';
import { WeekMismatchError } from '@th/core/sync';
import type { ChildId, Jdn, MissionWeek } from '@th/core/types';
import type { SessionUser } from '@th/server/auth';
import type { SharedEnv } from '@th/server/env';
import { HttpError, siteError } from '@th/server/http';
import type { SiteSessions } from '@th/server/site';
import { kidsError } from './errors.js';

/**
 * Fetch + parse one week. A page for a different week (the site ignored `d=`) or a page the parser cannot read is
 * `site_changed` (502); an unreachable site is `site_unreachable` (502). Nothing is ever written after either.
 */
export async function fetchLiveWeek(sessions: SiteSessions, env: SharedEnv, user: SessionUser, childId: ChildId, weekStartJdn: Jdn): Promise<MissionWeek> {
  let week: MissionWeek;
  try {
    week = await sessions.fetchWeek(env, user, childId, weekStartJdn);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof AuthError || e instanceof TypeError) throw siteError(e);
    throw kidsError(502, 'site_changed', 'Could not read the missions page from tzivoshashem.com.');
  }
  if (week.weekStartJdn !== weekStartJdn) {
    throw new WeekMismatchError(`Asked for the week of JDN ${weekStartJdn} but the site returned the week starting ${week.weekStartJdn}`);
  }
  return week;
}

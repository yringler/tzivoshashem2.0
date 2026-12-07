/** Reading the official week for the kids Worker: checks the week returned is the one asked for. */
import { AuthError, redact } from '@th/core/client';
import { WeekMismatchError } from '@th/core/sync';
import type { ChildId, Jdn, MissionWeek } from '@th/core/types';
import { ConfigError, type SessionUser } from '@th/server/auth';
import { CredentialKeyError } from '@th/server/crypto';
import type { SharedEnv } from '@th/server/env';
import { HttpError, siteError } from '@th/server/http';
import type { SiteSessions } from '@th/server/site';
import { kidsError } from './errors.js';

/**
 * Fetch + parse one week. A page for a different week (the site ignored `d=`) or a page the parser cannot read is
 * `site_changed` (502); an unreachable site is `site_unreachable` (502). Nothing is ever written after either.
 * Server-side problems (missing keys or config) are rethrown so kidsErrorResponse reports them as such, and every
 * other error is logged (redacted) before it becomes `site_changed`, so the operator can see the real cause.
 */
export async function fetchLiveWeek(
  sessions: SiteSessions,
  env: SharedEnv,
  user: SessionUser,
  childId: ChildId,
  weekStartJdn: Jdn,
  log: (m: string) => void = () => {},
): Promise<MissionWeek> {
  let week: MissionWeek;
  try {
    week = await sessions.fetchWeek(env, user, childId, weekStartJdn);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof AuthError || e instanceof TypeError) throw siteError(e);
    if (e instanceof ConfigError || e instanceof CredentialKeyError) throw e;
    log(`kids week read failed (${e instanceof Error ? e.name : typeof e}): ${redact(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
    throw kidsError(502, 'site_changed', 'Could not read the missions page from tzivoshashem.com.');
  }
  if (week.weekStartJdn !== weekStartJdn) {
    throw new WeekMismatchError(`Asked for the week of JDN ${weekStartJdn} but the site returned the week starting ${week.weekStartJdn}`);
  }
  return week;
}

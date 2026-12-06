/** The family's children as the kids UI sees them (first names, rank and gender only). */
import type { ChildId } from '@th/core/types';
import type { SessionUser } from '@th/server/auth';
import type { ChildSummary } from '@th/server/children';
import type { SharedEnv } from '@th/server/env';
import { HttpError } from '@th/server/http';
import type { SiteSessions } from '@th/server/site';
import type { KidChild } from '../../shared/contract.js';
import { kidsError } from './errors.js';

/** No last name, school, city, grade or photo is ever sent. */
export const toKidChild = (c: ChildSummary): KidChild => ({ id: c.id, first: c.first, firstHe: c.firstHe, gender: c.gender, rank: c.rank, rankOrd: c.rankOrd });

/** Only ever touch this user's own children: another family's child id → 404 `not_your_child`, before any site call for it. */
export async function ownKid(sessions: SiteSessions, env: SharedEnv, user: SessionUser, id: ChildId): Promise<ChildSummary> {
  try {
    return await sessions.ownChild(env, user, id);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw kidsError(404, 'not_your_child', 'Not one of your children.');
    throw e;
  }
}

/** The family's children as the apps show them (from the site's getChildren). */
import type { ChildId, GetChildrenResponse } from '@th/core/types';

export interface ChildSummary {
  id: ChildId;
  first: string;
  last: string;
  firstHe: string;
  lastHe: string;
  grade: string;
  rank: string;
  /** Position of `rank` in the site's ladder (rankOrd), null when missing. */
  rankOrd: number | null;
  gender: 'M' | 'F' | null;
}

const ordOf = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isInteger(n) ? n : null;
};

export function summarizeChildren(res: GetChildrenResponse): ChildSummary[] {
  return Object.values(res.children)
    .map((c) => ({
      id: Number(c.user_id),
      first: String(c.first ?? ''),
      last: String(c.last ?? ''),
      firstHe: String(c.first_he ?? ''),
      lastHe: String(c.last_he ?? ''),
      grade: String(c.grade ?? ''),
      rank: String(c.rank ?? ''),
      rankOrd: ordOf(c.rankOrd),
      gender: c.gender === 'M' || c.gender === 'F' ? c.gender : null,
    }))
    .filter((c) => Number.isInteger(c.id) && c.id > 0)
    .sort((a, b) => a.id - b.id);
}

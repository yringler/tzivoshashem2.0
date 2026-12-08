import type { Mission } from './types.js';

/**
 * The 12 Pesukim campaign: "Say the 12 Pessukim" (daily counts), "Learn the 12 Pesukim" (tester-verified,
 * read-only) and "Teach the 12 Pesukim". The site gives these no structural marker (no class/id, and their
 * campaign logo is shared with other missions), so match the section heading, allowing both of the site's spellings.
 */
const PESUKIM = /\b12\s+pes{1,2}ukim\b/i;

export const isPesukim = (m: Pick<Mission, 'section' | 'name'>): boolean => PESUKIM.test(m.section) || PESUKIM.test(m.name);

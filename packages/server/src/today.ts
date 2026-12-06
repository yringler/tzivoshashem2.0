/** "Today" for the never-write-future-days rule. */
import { jdnFromYmd } from '@th/core/jdn';
import type { Jdn } from '@th/core/types';

/** "today" as a JDN in the family's time zone. */
export function todayJdnIn(tz: string, now: Date): Jdn {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error('date formatting failed');
  return jdnFromYmd(Number(m[1]), Number(m[2]), Number(m[3]));
}

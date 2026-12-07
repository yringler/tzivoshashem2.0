/**
 * The continuous day strip over the whole window (design §4.2): every day from the window's first Friday to
 * the Thursday that ends the current week, grouped by site week. Future days are shown but not selectable.
 */
import { weekday } from '@th/core/jdn';
import type { Jdn, KidsWindow } from '../contract.js';

export interface DayProgress {
  done: number;
  total: number;
}

export interface RibbonChip {
  jdn: Jdn;
  weekStartJdn: Jdn;
  /** 0 = Friday … 6 = Thursday (site order). */
  dayIndex: number;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  isToday: boolean;
  isFuture: boolean;
  isShabbos: boolean;
  isSelected: boolean;
  /** Older weeks are slightly dimmed. */
  isPastWeek: boolean;
  /** null = not known (week not loaded) or future. */
  progress: DayProgress | null;
}

export interface RibbonWeek {
  weekStartJdn: Jdn;
  /** 0 = this week, 1 = last week, 2 = two weeks ago. */
  position: number;
  chips: RibbonChip[];
}

export function buildRibbon(w: KidsWindow, selectedJdn: Jdn, progressFor: (jdn: Jdn) => DayProgress | null): RibbonWeek[] {
  const weeks: RibbonWeek[] = [];
  const oldestFirst = [...w.weekStartJdns].sort((a, b) => a - b);
  for (const ws of oldestFirst) {
    const chips: RibbonChip[] = [];
    for (let i = 0; i < 7; i++) {
      const jdn = ws + i;
      const isFuture = jdn > w.endJdn;
      chips.push({
        jdn,
        weekStartJdn: ws,
        dayIndex: i,
        weekday: weekday(jdn),
        isToday: jdn === w.endJdn,
        isFuture,
        isShabbos: i === 1,
        isSelected: jdn === selectedJdn,
        isPastWeek: ws !== w.currentWeekStartJdn,
        progress: isFuture ? null : progressFor(jdn),
      });
    }
    weeks.push({ weekStartJdn: ws, position: w.weekStartJdns.indexOf(ws), chips });
  }
  return weeks;
}

/** Fraction 0..1 for the progress ring (0 when unknown or empty). */
export function progressFraction(p: DayProgress | null): number {
  if (!p || p.total <= 0) return 0;
  return Math.min(1, Math.max(0, p.done / p.total));
}

/**
 * "Fill in yesterday?" banner (design §3.4): shown on today only, when yesterday is in the window, its week
 * is loaded, it has missions, and nothing at all is marked on it yet.
 */
export function offerYesterday(w: KidsWindow, selectedJdn: Jdn, yesterday: DayProgress | null): boolean {
  if (selectedJdn !== w.endJdn) return false;
  if (w.endJdn - 1 < w.startJdn) return false;
  return yesterday !== null && yesterday.total > 0 && yesterday.done === 0;
}

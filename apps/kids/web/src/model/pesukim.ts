/** "My Pesukim" (design §3.5): read-only tester-verified items, parsed from "Learn: Possuk <name>-<part>". Pure. */
import type { KidsWeeklyCheckItem } from '../contract.js';

export type PossukPart = 'words' | 'translation' | 'explanation';

export interface Possuk {
  name: string;
  parts: Partial<Record<PossukPart, boolean>>;
  /** Number of parts done (0..3): one star each. */
  stars: number;
}

const RE = /^\s*learn\s*:\s*possuk\s+(.+?)\s*-\s*(words|translation|explanation)\s*$/i;

/** null when any name does not fit the pattern (the UI then shows a plain read-only list). */
export function parsePesukim(items: readonly KidsWeeklyCheckItem[]): Possuk[] | null {
  const out = new Map<string, Possuk>();
  for (const it of items) {
    const m = RE.exec(it.name);
    if (!m) return null;
    const name = m[1] ?? '';
    const part = (m[2] ?? '').toLowerCase() as PossukPart;
    const p = out.get(name) ?? { name, parts: {}, stars: 0 };
    p.parts[part] = it.checked;
    if (it.checked) p.stars++;
    out.set(name, p);
  }
  return [...out.values()];
}

/** The count on the collapsed row: items done. */
export function pesukimDone(items: readonly KidsWeeklyCheckItem[]): number {
  return items.filter((i) => i.checked).length;
}

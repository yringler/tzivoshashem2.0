/** Device preferences in localStorage["kids:v1:prefs"] (design §9.4: no names, no credentials). */
import type { ChildId } from './contract.js';
import type { KeyValueStorage } from './store/queue.js';

/** Which line of a mission name is the big one. The rest of the app is English only. */
export type LangMode = 'he-en' | 'en-he';

export interface Prefs {
  lastChildId: ChildId | null;
  /** childId → index into CHILD_COLOURS, assigned by position and remembered. */
  childColours: Record<string, number>;
  muted: boolean;
  langMode: LangMode;
}

export const PREFS_KEY = 'kids:v1:prefs';
/** Where to come back to after a sign-in (same child and day; design §3.8). */
export const RESUME_KEY = 'kids:v1:resume';
export const STORAGE_PREFIX = 'kids:';

/** design §6.1 */
export const CHILD_COLOURS = ['#4FA8D8', '#4FB286', '#9B8CE8', '#F2789F', '#FFB648', '#E4572E', '#38B6B0', '#8D6E63'] as const;

export const defaultPrefs = (): Prefs => ({ lastChildId: null, childColours: {}, muted: false, langMode: 'he-en' });

export function parsePrefs(raw: string | null): Prefs {
  const d = defaultPrefs();
  if (!raw) return d;
  try {
    const v = JSON.parse(raw) as Partial<Prefs> | null;
    if (!v || typeof v !== 'object') return d;
    const colours: Record<string, number> = {};
    if (v.childColours && typeof v.childColours === 'object') {
      for (const [k, i] of Object.entries(v.childColours)) if (Number.isInteger(i) && i >= 0 && i < CHILD_COLOURS.length) colours[k] = i;
    }
    return {
      lastChildId: typeof v.lastChildId === 'number' && Number.isInteger(v.lastChildId) ? v.lastChildId : null,
      childColours: colours,
      muted: v.muted === true,
      langMode: v.langMode === 'en-he' ? 'en-he' : 'he-en',
    };
  } catch {
    return d;
  }
}

export function loadPrefs(storage: KeyValueStorage | null): Prefs {
  try {
    return parsePrefs(storage?.getItem(PREFS_KEY) ?? null);
  } catch {
    return defaultPrefs();
  }
}

export function savePrefs(storage: KeyValueStorage | null, p: Prefs): void {
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

/**
 * Give every child a colour: kept if remembered, otherwise the first colour not used yet, starting from the
 * child's position. Pure.
 */
export function assignColours(prefs: Prefs, childIds: readonly ChildId[]): Record<string, number> {
  const out: Record<string, number> = { ...prefs.childColours };
  const used = new Set(childIds.map((id) => out[String(id)]).filter((i): i is number => i !== undefined));
  childIds.forEach((id, pos) => {
    if (out[String(id)] !== undefined) return;
    let i = pos % CHILD_COLOURS.length;
    for (let k = 0; k < CHILD_COLOURS.length && used.has(i); k++) i = (i + 1) % CHILD_COLOURS.length;
    out[String(id)] = i;
    used.add(i);
  });
  return out;
}

/** Picker order: the site's order, with the last child moved first (design §3.3). */
export function pickerOrder<T extends { id: ChildId }>(children: readonly T[], lastChildId: ChildId | null): T[] {
  const last = children.find((c) => c.id === lastChildId);
  return last ? [last, ...children.filter((c) => c !== last)] : [...children];
}

export function browserStorage(kind: 'local' | 'session'): KeyValueStorage | null {
  try {
    return kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage;
  } catch {
    return null;
  }
}

/** Parent "Sign out": clear every kids:* key (design §9.4). */
export function clearKidsStorage(storages: (Storage | null)[]): void {
  for (const s of storages) {
    if (!s) continue;
    try {
      const keys: string[] = [];
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k?.startsWith(STORAGE_PREFIX)) keys.push(k);
      }
      for (const k of keys) s.removeItem(k);
    } catch {
      /* ignore */
    }
  }
}

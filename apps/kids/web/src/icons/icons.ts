/**
 * Icon names (design §7.3) → drawn icons. The glossary uses the design's final names from day one; names the
 * MVP has not drawn yet map onto the nearest drawn icon through ICON_ALIASES (docs/KIDS_APP_PLAN.md §3.5).
 *
 * Bodies are compile-time constants (./drawings.ts) and are the only markup ever rendered with
 * dangerouslySetInnerHTML; nothing from the site or the network goes through here.
 */
import { DRAWINGS, type MvpIconName } from './drawings.js';

export type { MvpIconName };

/** Names the design lists that the MVP does not draw yet. */
export const ICON_ALIASES = {
  'washing-cup-drops': 'washing-cup',
  'cup-bedside': 'washing-cup',
  tehillim: 'harp',
  'harp-count': 'harp',
  'notes-moon': 'music-notes',
  'notes-bubble': 'music-notes',
  'siddur-afternoon': 'siddur-sun',
  'shul-sun': 'shul',
  'shul-afternoon': 'shul',
  'flame-note': 'candles',
  'flame-bubble': 'candles',
  'sefer-plus': 'sefer',
  'sefer-page': 'sefer',
  'story-bubble': 'two-seforim',
  bentcher: 'siddur',
  'rain-cloud': 'cloud-waiting',
  tray: 'shabbos-table',
  'latke-donut': 'apple',
  'big-menorah': 'menorah',
  'menorah-box': 'menorah',
  'menorah-hand': 'menorah',
  'menorah-group': 'menorah',
  'car-menorah': 'menorah',
  flag: 'megaphone',
  'camera-pencil': 'pencil-notebook',
  pamphlet: 'checklist',
  'spinner-dots': 'cloud-sending',
} as const satisfies Record<string, MvpIconName>;

export type AliasIconName = keyof typeof ICON_ALIASES;
export type IconName = MvpIconName | AliasIconName;

export const ICONS: Readonly<Record<MvpIconName, string>> = DRAWINGS;
export const MVP_ICON_NAMES = Object.keys(DRAWINGS) as MvpIconName[];
export const ALL_ICON_NAMES: readonly IconName[] = [...MVP_ICON_NAMES, ...(Object.keys(ICON_ALIASES) as AliasIconName[])];

/** Icons that imply direction: mirrored under dir=rtl. */
export const DIRECTIONAL_ICONS: ReadonlySet<MvpIconName> = new Set(['prev', 'next', 'take-back', 'try-again', 'backspace']);

export function isIconName(s: string): s is IconName {
  return Object.hasOwn(DRAWINGS, s) || Object.hasOwn(ICON_ALIASES, s);
}

/** A drawn icon for any name; unknown → `mission-generic`. */
export function resolveIcon(name: string): MvpIconName {
  if (Object.hasOwn(DRAWINGS, name)) return name as MvpIconName;
  if (Object.hasOwn(ICON_ALIASES, name)) return ICON_ALIASES[name as AliasIconName];
  return 'mission-generic';
}

/** Inner markup of a drawn icon. */
export function iconBody(name: string): string {
  return ICONS[resolveIcon(name)];
}

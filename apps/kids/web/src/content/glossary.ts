/**
 * Glossary (design §5.2, docs/KIDS_APP_PLAN.md §3.4): maps the site's mission and section names to what a child
 * sees: a short Hebrew label, a smaller English line and an icon. Matched by normalised name (+ campaign),
 * never by the week-local `key`. Anything without an entry falls back to the site's own text with an icon
 * from its campaign, so nothing is ever hidden for lack of an entry.
 *
 * Hebrew wording is a proposal and needs review by a Chabad educator (design §12 q15).
 */
import type { IconName } from '../icons/icons.js';

export interface Bilingual {
  he: string;
  en: string;
}

export interface GlossaryEntry extends Bilingual {
  /** Site names this entry matches (normalised before comparing). */
  names: string[];
  /** Optional campaign the name must come with (for names the site reuses across campaigns). */
  campaign?: string;
  icon: IconName;
  /** Question shown on the counter / number pad ("How many times?"). */
  ask?: Bilingual;
}

export type SectionAccent = 'morning' | 'davening' | 'night' | 'shabbos' | 'holiday' | 'mivtzoim' | 'week' | 'plain';

export interface SectionEntry extends Bilingual {
  names: string[];
  icon: IconName;
  accent: SectionAccent;
  /** Not shown as a section (the "Report Missions" section is the "I'm done!" button). */
  hidden?: true;
}

export type ItemLabel =
  | { kind: 'glossary'; he: string; en: string; icon: IconName; ask: Bilingual | null }
  | { kind: 'fallback'; text: string; dir: 'rtl' | 'ltr'; icon: IconName; ask: Bilingual | null };

export type SectionLabel =
  | { kind: 'glossary'; he: string; en: string; icon: IconName; accent: SectionAccent; hidden: boolean }
  | { kind: 'fallback'; text: string; dir: 'rtl' | 'ltr'; icon: IconName; accent: SectionAccent; hidden: boolean };

const HOW_MANY: Bilingual = { he: 'כמה?', en: 'How many?' };
const HOW_MANY_GAVE: Bilingual = { he: 'כמה חילקת?', en: 'How many did you give out?' };
const HOW_MANY_MINUTES: Bilingual = { he: 'כמה דקות?', en: 'How many minutes?' };

export const SECTIONS: readonly SectionEntry[] = [
  { names: ['Report Your Missions Daily'], he: 'סיימתי', en: "I'm done", icon: 'report', accent: 'plain', hidden: true },
  { names: ['Waking up like a Chayol'], he: 'בבוקר', en: 'Morning', icon: 'sunrise', accent: 'morning' },
  { names: ['Davening like a Chayol'], he: 'תפילה', en: 'Davening', icon: 'siddur', accent: 'davening' },
  { names: ['Going to sleep like a Chayol'], he: 'בלילה', en: 'Night', icon: 'bedtime', accent: 'night' },
  { names: ['Say the 12 Pesukim'], he: 'י"ב פסוקים', en: '12 Pesukim', icon: 'pesukim', accent: 'davening' },
  { names: ['Sometime during the week'], he: 'פעם בשבוע', en: 'This week', icon: 'calendar-week', accent: 'week' },
  { names: ['Preparing for Shabbos'], he: 'הכנה לשבת', en: 'Getting ready for Shabbos', icon: 'challah', accent: 'shabbos' },
  { names: ['Shabbos Mevorchim'], he: 'שבת מברכים', en: 'Shabbos Mevorchim', icon: 'new-moon', accent: 'shabbos' },
  { names: ['Shabbos Davening'], he: 'תפילות שבת', en: 'Shabbos davening', icon: 'shul', accent: 'shabbos' },
  { names: ['During the Shabbos Meal'], he: 'סעודת שבת', en: 'Shabbos meal', icon: 'shabbos-table', accent: 'shabbos' },
  { names: ['חנוכה', 'Chanukah'], he: 'חנוכה', en: 'Chanukah', icon: 'menorah', accent: 'holiday' },
  { names: ['מבצעים', 'Mivtzoim'], he: 'מבצעים', en: 'Mivtzoim', icon: 'megaphone', accent: 'mivtzoim' },
  { names: ['Learn the 12 Pesukim'], he: 'הפסוקים שלי', en: 'My Pesukim', icon: 'medal-scroll', accent: 'week' },
];

export const ITEMS: readonly GlossaryEntry[] = [
  { names: ['Report Missions'], he: 'סיימתי', en: "I'm done", icon: 'report' },
  // Morning
  { names: ['מודה אני'], he: 'מודה אני', en: 'Modeh Ani', icon: 'sunrise-heart' },
  { names: ['נעגל וואסער'], he: 'נעגל וואסער', en: 'Negel Vasser', icon: 'washing-cup' },
  { names: ['Getting Dressed Modestly'], he: 'לבוש צנוע', en: 'Getting dressed', icon: 'shirt' },
  { names: ['ציצית'], he: 'ציצית', en: 'Tzitzis', icon: 'tzitzis' },
  { names: ['נטילת ידים'], he: 'נטילת ידים', en: 'Netilas Yadayim', icon: 'washing-cup-drops' },
  // Davening
  { names: ['Daily Sefer Hamitzvos'], he: 'ספר המצוות', en: 'Sefer Hamitzvos', icon: 'sefer' },
  { names: ['New Tanya Lines'], he: 'תניא', en: 'Tanya', icon: 'sefer' },
  { names: ["Rebbe's Kapitel"], he: 'הקאפיטל של הרבי', en: "Rebbe's Kapitel", icon: 'tehillim' },
  { names: ['Daily Tehillim'], he: 'תהלים', en: 'Tehillim', icon: 'harp' },
  { names: ['הלל'], he: 'הלל', en: 'Hallel', icon: 'notes-moon' },
  { names: ['Daily Tzedaka'], he: 'צדקה', en: 'Tzedaka', icon: 'pushka' },
  { names: ['Shacharis'], he: 'שחרית', en: 'Shacharis', icon: 'siddur-sun' },
  { names: ['Mincha'], he: 'מנחה', en: 'Mincha', icon: 'siddur-afternoon' },
  // Night
  { names: ['Homework'], he: 'שיעורי בית', en: 'Homework', icon: 'pencil-notebook' },
  { names: ['מנורה'], he: 'מנורה', en: 'Menorah', icon: 'menorah' },
  { names: ['הנרות הללו'], he: 'הנרות הללו', en: 'Haneiros Halolu', icon: 'flame-note' },
  { names: ['הוספה בתורה'], he: 'הוספה בתורה', en: 'Extra Torah', icon: 'sefer-plus' },
  { names: ['חנוכה געלט'], he: 'חנוכה געלט', en: 'Chanukah gelt', icon: 'coins' },
  { names: ['ברכות'], he: 'ברכות', en: 'Brachos', icon: 'apple-bubble' },
  { names: ['קריאת שמע'], he: 'קריאת שמע', en: 'Shema', icon: 'shema' },
  { names: ['Prepare נעגל וואסער'], he: 'להכין נעגל וואסער', en: 'Prepare Negel Vasser', icon: 'cup-bedside' },
  { names: ['Bedtime'], he: 'לישון בזמן', en: 'Bedtime', icon: 'bedtime' },
  // 12 Pesukim
  { names: ['Say the 12 Pessukim', 'Say the 12 Pesukim'], he: 'י"ב פסוקים', en: '12 Pesukim', icon: 'pesukim', ask: { he: 'כמה פעמים היום?', en: 'How many times?' } },
  // Sometime during the week
  { names: ['Learning with Parents'], he: 'לימוד עם הורים', en: 'Learning with parents', icon: 'two-seforim', ask: HOW_MANY },
  { names: ['והלכת בדרכיו'], he: 'והלכת בדרכיו', en: 'Squad meeting', icon: 'footsteps' },
  { names: ['Rebbe Video'], he: 'וידאו של הרבי', en: 'Rebbe video', icon: 'play-screen' },
  { names: ['ותן טל ומטר'], he: 'ותן טל ומטר', en: "V'sein Tal Umatar", icon: 'rain-cloud' },
  // Shabbos
  { names: ['Weekly Job'], he: 'תפקיד לשבת', en: 'Shabbos job', icon: 'broom' },
  { names: ['Tehillim Quota'], he: 'תהלים', en: 'Tehillim (how many)', icon: 'harp-count', ask: { he: 'כמה קאפיטלעך אמרת?', en: 'How many kapitlach did you say?' } },
  { names: ['Tehillim Minutes'], he: 'דקות תהלים', en: 'Tehillim minutes', icon: 'clock', ask: HOW_MANY_MINUTES },
  { names: ['In shul or group'], he: 'תהלים בשול', en: 'Tehillim in shul', icon: 'shul' },
  { names: ['Kabolas Shabbos', 'Kabbalas Shabbos'], he: 'קבלת שבת', en: 'Kabolas Shabbos', icon: 'candles' },
  { names: ['Shabbos Shacharis'], he: 'שחרית של שבת', en: 'Shabbos Shacharis', icon: 'shul-sun' },
  { names: ['Krias HaTorah'], he: 'קריאת התורה', en: 'Krias HaTorah', icon: 'torah-scroll' },
  { names: ['Shabbos Mincha'], he: 'מנחה של שבת', en: 'Shabbos Mincha', icon: 'shul-afternoon' },
  { names: ['Shabbos Meal Help'], he: 'עזרה בסעודה', en: 'Helping at the meal', icon: 'tray' },
  { names: ['Rebbe Story'], he: 'סיפור של הרבי', en: 'Rebbe story', icon: 'story-bubble' },
  { names: ['Sicha'], he: 'שיחה', en: 'Sicha', icon: 'sefer-page' },
  { names: ["Rebbe's Niggun"], he: 'ניגון של הרבי', en: "Rebbe's niggun", icon: 'music-notes' },
  { names: ['Sing Niggun'], he: 'ניגון', en: 'Niggun', icon: 'music-notes' },
  { names: ['Explain Niggun'], he: 'הסבר הניגון', en: 'About the niggun', icon: 'notes-bubble' },
  { names: ['Horachamon'], he: 'הרחמן', en: 'Horachamon', icon: 'bentcher' },
  // Chanukah
  { names: ['שמן'], he: 'שמן', en: 'Oil foods', icon: 'latke-donut' },
  { names: ['דריידל'], he: 'דריידל', en: 'Dreidel', icon: 'dreidel' },
  { names: ['מנורות ציבוריות'], he: 'מנורה ציבורית', en: 'Public menorah', icon: 'big-menorah' },
  { names: ['דבר תורה'], he: 'דבר תורה', en: 'Dvar Torah', icon: 'flame-bubble' },
  { names: ["כינוס צבאות ה'"], he: 'כינוס', en: 'Rally', icon: 'flag' },
  // Mivtzoim
  { names: ['Preparations'], campaign: 'Mivtzoim', he: 'הכנות למבצעים', en: 'Mivtzoim prep', icon: 'menorah-box' },
  { names: ['Chanukah Car Parade'], he: 'שיירת מנורות', en: 'Car parade', icon: 'car-menorah' },
  { names: ['Mitzvah Chanukah Report'], he: 'דו"ח מבצעים', en: 'My report', icon: 'camera-pencil' },
  { names: ['Pamphlet Report'], he: 'עלונים', en: 'Pamphlets', icon: 'pamphlet', ask: HOW_MANY_GAVE },
  { names: ['Dreidel Report'], he: 'דריידלעך', en: 'Dreidels', icon: 'dreidel', ask: HOW_MANY_GAVE },
  { names: ['Menora Personal Report'], he: 'מנורות', en: 'Menorahs', icon: 'menorah-hand', ask: HOW_MANY_GAVE },
  { names: ['Menora Group Report'], he: 'מנורות בקבוצה', en: 'Group menorahs', icon: 'menorah-group', ask: HOW_MANY_GAVE },
  { names: ['Mivtzah Chanukah Report'], he: 'דקות מבצעים', en: 'Mivtzoim minutes', icon: 'clock', ask: HOW_MANY_MINUTES },
];

/** Name families matched by prefix (after normalising). */
const PREFIX_FAMILIES: readonly { prefix: string; entry: GlossaryEntry }[] = [
  { prefix: 'learn possuk', entry: { names: [], he: 'פסוק', en: 'Possuk', icon: 'medal-scroll' } },
  { prefix: 'והלכת בדרכיו', entry: ITEMS.find((e) => e.names.includes('והלכת בדרכיו')) as GlossaryEntry },
];

/** Icon by `campaign` when a name has no entry (design §7.3). Keys are normalised. */
export const CAMPAIGN_ICONS: Readonly<Record<string, IconName>> = {
  'cheshbon hanefesh': 'checklist',
  tefilla: 'siddur',
  tehillim: 'harp',
  chitas: 'three-seforim',
  tanya: 'sefer',
  'sefer hamitzvos': 'sefer',
  mivtzoim: 'megaphone',
  niggunim: 'music-notes',
  hiskashrus: 'heart-link',
  'father son': 'two-seforim',
  'yom dipagra': 'calendar-star',
  'brias haguf': 'apple',
  footsteps: 'footsteps',
};

/**
 * NFKC, lower-case, strip nikud and teamim (U+0591–U+05C7), drop quote-like marks (' " ׳ ״ ’ ‘ “ ” ` *),
 * other punctuation → space, collapse spaces.
 */
export function normalise(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[֑-ׇ]/g, '')
    .replace(/['"׳״‘’“”`*]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Direction of the first strong character (Hebrew → rtl; otherwise ltr). */
export function textDir(s: string): 'rtl' | 'ltr' {
  for (const ch of s) {
    if (/[֐-׿יִ-ﭏ]/.test(ch)) return 'rtl';
    if (/\p{L}/u.test(ch)) return 'ltr';
  }
  return 'ltr';
}

function buildIndex<T extends { names: readonly string[] }>(entries: readonly T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const e of entries) {
    for (const n of e.names) {
      const k = normalise(n);
      const list = m.get(k) ?? [];
      list.push(e);
      m.set(k, list);
    }
  }
  return m;
}

const ITEM_INDEX = buildIndex(ITEMS);
const SECTION_INDEX = buildIndex(SECTIONS);

export function campaignIcon(campaign: string | null): IconName {
  if (!campaign) return 'mission-generic';
  return CAMPAIGN_ICONS[normalise(campaign)] ?? 'mission-generic';
}

/** Glossary entry for a site mission name: exact name + campaign → exact name → known prefix family. */
export function findItem(name: string, campaign: string | null): GlossaryEntry | null {
  const k = normalise(name);
  const candidates = ITEM_INDEX.get(k) ?? [];
  const c = campaign ? normalise(campaign) : null;
  const withCampaign = candidates.find((e) => e.campaign !== undefined && c !== null && normalise(e.campaign) === c);
  if (withCampaign) return withCampaign;
  const plain = candidates.find((e) => e.campaign === undefined);
  if (plain) return plain;
  for (const f of PREFIX_FAMILIES) if (k === f.prefix || k.startsWith(`${f.prefix} `)) return f.entry;
  return null;
}

export function lookupItem(name: string, campaign: string | null): ItemLabel {
  const e = findItem(name, campaign);
  if (e) return { kind: 'glossary', he: e.he, en: e.en, icon: e.icon, ask: e.ask ?? null };
  const text = name.trim().replace(/[\s:*]+$/u, '');
  return { kind: 'fallback', text, dir: textDir(text), icon: campaignIcon(campaign), ask: null };
}

export function lookupSection(name: string): SectionLabel {
  const e = SECTION_INDEX.get(normalise(name))?.[0];
  if (e) return { kind: 'glossary', he: e.he, en: e.en, icon: e.icon, accent: e.accent, hidden: e.hidden ?? false };
  const text = name.trim();
  return { kind: 'fallback', text, dir: textDir(text), icon: 'section-generic', accent: 'plain', hidden: false };
}

// ───────────── Pesukim and ranks (Hebrew large, the site's English small) ─────────────

/**
 * The Rebbe's 12 Pesukim (and Veshinantam), keyed by the first word(s) of the site's transliteration. The Hebrew
 * opening words are a proposal for review with the rest of the glossary.
 */
const PESUKIM: readonly (readonly [string, string])[] = [
  ['torah', 'תורה צוה'],
  ['shema', 'שמע ישראל'],
  ['bechol', 'בכל דור ודור'],
  ['bereishis', 'בראשית ברא'],
  ['veshinantam', 'ושננתם'],
  ['yagati', 'יגעתי'],
  ['yagata', 'יגעתי'],
  ['ki karov', 'כי קרוב'],
  ['vehinei', 'והנה ה׳ נצב'],
  ['hinei', 'והנה ה׳ נצב'],
  ['veahavta', 'ואהבת לרעך'],
  ['ach', 'אך צדיקים'],
  ['al tira', 'אל תירא'],
  ['utzu', 'עוצו עצה'],
  ['vead', 'ועד זקנה'],
  ['ad ziknah', 'ועד זקנה'],
];

/** A possuk name from the site → Hebrew + the site's English (null when unknown: show the site's text). */
export function lookupPossuk(name: string): Bilingual | null {
  const k = normalise(name);
  const hit = PESUKIM.find(([p]) => k === p || k.startsWith(`${p} `));
  return hit ? { he: hit[1], en: name.trim() } : null;
}

/** Tzivos Hashem ranks (the site's English) → the IDF Hebrew rank names. */
const RANKS: Readonly<Record<string, string>> = {
  private: 'טוראי',
  'private first class': 'טוראי ראשון',
  corporal: 'רב טוראי',
  sergeant: 'סמל',
  'staff sergeant': 'סמל ראשון',
  'sergeant major': 'רב סמל',
  'second lieutenant': 'סגן משנה',
  'first lieutenant': 'סגן',
  lieutenant: 'סגן',
  captain: 'סרן',
  major: 'רב סרן',
  'lieutenant colonel': 'סגן אלוף',
  colonel: 'אלוף משנה',
  'brigadier general': 'תת אלוף',
  'major general': 'אלוף',
  'lieutenant general': 'רב אלוף',
  general: 'רב אלוף',
};

export function lookupRank(name: string | null): Bilingual | null {
  if (!name) return null;
  const he = RANKS[normalise(name)];
  return he ? { he, en: name.trim() } : null;
}

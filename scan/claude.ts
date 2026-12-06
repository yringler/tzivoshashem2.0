/**
 * Claude vision reads for the scanner. Portable: Node 22, Cloudflare Workers (no Node APIs).
 *
 *  - readNumbers(): handwritten digits in the custom sheet's comb boxes — ONE request with all crops.
 *  - readOfficialSheet(): fallback for the site's own printout (no fiducials) — the whole photo plus the
 *    parsed mission list; the output schema mirrors the week's missions exactly, so the model can't invent rows.
 *
 * Both use structured outputs (`output_config.format` json_schema) and then re-validate the result in code.
 * The model is Claude Haiku 5.5 (cheap enough to open the app to anyone): it supports structured outputs and
 * `effort`, but has no server-side refusal fallback, so a refusal is surfaced as a ClaudeReadError (the UI then
 * asks the user to type the numbers / review by hand). max_tokens is kept tight to cap the cost of one call.
 * The client is constructed with explicit options (apiKey + baseURL) so it never picks up ambient
 * ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / profile credentials from the environment.
 */
import Anthropic from '@anthropic-ai/sdk';
import { layoutHash } from '../core/parseMissionPage.js';
import { dateFromJdn } from '../core/jdn.js';
import type { Mission, MissionWeek, ScannedCell, ScannedSheet } from '../core/types.js';
import { bytesToBase64 } from './png.js';
import type { ReviewItem } from './toSheet.js';

/** Override per deployment with the Worker var CLAUDE_MODEL (CLI: env CLAUDE_MODEL). */
export const DEFAULT_MODEL = 'claude-haiku-5-5';
export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

export interface ClaudeOptions {
  apiKey: string;
  model?: string;
  /** Defaults to https://api.anthropic.com — deliberately NOT read from ANTHROPIC_BASE_URL. */
  baseURL?: string;
  /** Injected fetch (tests). */
  fetch?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

export class ClaudeReadError extends Error {}

export interface NumberCrop {
  missionKey: string;
  dayIndex?: number;
  png: Uint8Array;
}

export interface NumberReading {
  missionKey: string;
  dayIndex?: number;
  /** null = the model saw no number (blank) or could not read it. */
  value: number | null;
  /** 0..1 */
  confidence: number;
}

type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

function makeClient(opts: ClaudeOptions): Anthropic {
  if (!opts.apiKey) throw new ClaudeReadError('Missing Anthropic API key');
  return new Anthropic({
    apiKey: opts.apiKey,
    baseURL: opts.baseURL ?? DEFAULT_ANTHROPIC_BASE_URL,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    maxRetries: opts.maxRetries ?? 2,
    timeout: opts.timeoutMs ?? 120_000,
  });
}

type JsonSchema = Record<string, unknown>;

/** One structured-output request. Thinking stays adaptive (the default); `effort` bounds how much it thinks. */
async function structuredCall(
  opts: ClaudeOptions,
  req: {
    system: string;
    content: Anthropic.ContentBlockParam[];
    schema: JsonSchema;
    effort: 'low' | 'medium' | 'high';
    maxTokens: number;
  },
): Promise<unknown> {
  const client = makeClient(opts);
  const res = await client.messages.create({
    model: opts.model ?? DEFAULT_MODEL,
    max_tokens: req.maxTokens,
    system: req.system,
    messages: [{ role: 'user', content: req.content }],
    output_config: { effort: req.effort, format: { type: 'json_schema', schema: req.schema } },
  });
  if (res.stop_reason === 'refusal') throw new ClaudeReadError('The model declined to read this image');
  if (res.stop_reason === 'max_tokens') throw new ClaudeReadError('Model output was truncated (max_tokens)');
  const text = res.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ClaudeReadError('Model returned non-JSON output');
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt3 = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 999;
const isConf = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

// ───────────────────────── readNumbers ─────────────────────────

const NUMBER_STATUS = ['number', 'blank', 'unreadable'] as const;

export function numbersSchema(ids: string[]): JsonSchema {
  return {
    type: 'object',
    properties: {
      readings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', enum: ids },
            status: { type: 'string', enum: [...NUMBER_STATUS] },
            value: { type: 'integer', description: '0-999 when status is "number", otherwise 0' },
            confidence: { type: 'number', description: '0.0-1.0' },
          },
          required: ['id', 'status', 'value', 'confidence'],
          additionalProperties: false,
        },
      },
    },
    required: ['readings'],
    additionalProperties: false,
  };
}

const NUMBERS_SYSTEM = `You read handwritten numbers written by children on a printed worksheet.
Each image is a crop of one answer field: a row of up to 3 printed digit boxes (a "comb"), read left to right.
The child writes a whole number from 0 to 999, one digit per box; digits may spill outside the boxes, and
leading boxes are often left empty (e.g. "12" written in the last two boxes, or just in the first two).
Ignore the printed box outlines, faint grid lines, smudges and stray marks.
For every crop id you are given, return exactly one reading:
- status "number" with the integer value if you can read it,
- status "blank" (value 0) if nothing is written,
- status "unreadable" (value 0) if something is written but you cannot read it as a number.
confidence is your probability (0.0-1.0) that the reading is exactly right. Be calibrated: use < 0.7 when a digit
could plausibly be another digit (1/7, 4/9, 5/6, 0/6...).`;

/** Validate the model's output against the crops. Throws ClaudeReadError on any structural violation. */
export function validateNumberOutput(raw: unknown, crops: Pick<NumberCrop, 'missionKey' | 'dayIndex'>[]): NumberReading[] {
  if (!isObj(raw) || !Array.isArray(raw['readings'])) throw new ClaudeReadError('Output missing readings[]');
  const byId = new Map<string, { value: number | null; confidence: number }>();
  for (const r of raw['readings'] as unknown[]) {
    if (!isObj(r)) throw new ClaudeReadError('Reading is not an object');
    const id = r['id'];
    if (typeof id !== 'string' || !/^c\d+$/.test(id) || Number(id.slice(1)) >= crops.length) {
      throw new ClaudeReadError(`Unknown crop id ${JSON.stringify(id)}`);
    }
    if (byId.has(id)) throw new ClaudeReadError(`Duplicate crop id ${id}`);
    const status = r['status'];
    if (status !== 'number' && status !== 'blank' && status !== 'unreadable') throw new ClaudeReadError(`Bad status for ${id}`);
    if (!isConf(r['confidence'])) throw new ClaudeReadError(`Bad confidence for ${id}`);
    if (status === 'number') {
      if (!isInt3(r['value'])) throw new ClaudeReadError(`Value out of range for ${id}: ${JSON.stringify(r['value'])}`);
      byId.set(id, { value: r['value'], confidence: r['confidence'] });
    } else {
      byId.set(id, { value: null, confidence: status === 'blank' ? r['confidence'] : 0 });
    }
  }
  return crops.map((c, i) => {
    const got = byId.get(`c${i}`) ?? { value: null, confidence: 0 }; // missing ⇒ unread, forces review
    const out: NumberReading = { missionKey: c.missionKey, value: got.value, confidence: got.confidence };
    if (c.dayIndex !== undefined) out.dayIndex = c.dayIndex;
    return out;
  });
}

/** ~45 output tokens per reading plus room for (low-effort) thinking. */
export const numbersMaxTokens = (n: number): number => Math.min(8000, 1500 + 60 * n);
/** One object per mission (≤ ~60 tokens each for a full week) plus medium-effort thinking. */
export const OFFICIAL_MAX_TOKENS = 8000;

const DAY_NAMES = ['Friday', 'Shabbos', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'];

/** Read all number crops in ONE request. Returns one reading per crop, in input order. */
export async function readNumbers(
  crops: NumberCrop[],
  opts: ClaudeOptions & { context?: { missionKey: string; name: string }[] },
): Promise<NumberReading[]> {
  if (crops.length === 0) return [];
  if (crops.length > 100) throw new ClaudeReadError(`Too many crops (${crops.length}); max 100 per request`);
  const names = new Map((opts.context ?? []).map((c) => [c.missionKey, c.name]));
  const ids = crops.map((_, i) => `c${i}`);
  const content: Anthropic.ContentBlockParam[] = [];
  crops.forEach((c, i) => {
    const what = names.get(c.missionKey);
    const day = c.dayIndex !== undefined ? `, ${DAY_NAMES[c.dayIndex] ?? `day ${c.dayIndex}`}` : '';
    content.push({ type: 'text', text: `Crop id c${i}${what ? ` — "${what}"` : ''}${day}:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: bytesToBase64(c.png) } });
  });
  content.push({ type: 'text', text: `Return one reading for each of these ${crops.length} crop ids: ${ids.join(', ')}.` });
  const raw = await structuredCall(opts, { system: NUMBERS_SYSTEM, content, schema: numbersSchema(ids), effort: 'low', maxTokens: numbersMaxTokens(crops.length) });
  return validateNumberOutput(raw, crops);
}

// ───────────────────────── readOfficialSheet (fallback) ─────────────────────────

const DAY_STATUS = ['checked', 'empty', 'unclear', 'not_applicable'] as const;
const BOX_STATUS = ['checked', 'empty', 'unclear'] as const;
type BoxStatus = (typeof BOX_STATUS)[number];

const isDailyNumber = (m: Mission): boolean => m.kind === 'daily' && m.cells.some((c) => c.state === 'number');

/** Missions the official sheet can carry and we may write. Disabled (read-only) items are left out. */
export function officialMissions(week: MissionWeek): Mission[] {
  return week.missions.filter((m) => !(m.kind === 'weeklyCheckbox' && m.disabled));
}

const numberField: JsonSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['number', 'blank', 'unclear'] },
    value: { type: 'integer', description: '0-999 when status is "number", otherwise 0' },
  },
  required: ['status', 'value'],
  additionalProperties: false,
};

/** Strict schema mirroring the week's missions: one property per mission id (m0, m1, …), all required. */
export function officialSheetSchema(missions: Mission[]): JsonSchema {
  const props: Record<string, JsonSchema> = {};
  missions.forEach((m, i) => {
    const conf = { type: 'number', description: '0.0-1.0' };
    if (m.kind === 'daily') {
      const day = isDailyNumber(m) ? numberField : { type: 'string', enum: [...DAY_STATUS] };
      const p: Record<string, JsonSchema> = {};
      for (let d = 0; d < 7; d++) p[`d${d}`] = day;
      p['confidence'] = conf;
      props[`m${i}`] = { type: 'object', properties: p, required: Object.keys(p), additionalProperties: false };
    } else if (m.kind === 'weeklyCheckbox') {
      props[`m${i}`] = {
        type: 'object',
        properties: { status: { type: 'string', enum: [...BOX_STATUS] }, confidence: conf },
        required: ['status', 'confidence'],
        additionalProperties: false,
      };
    } else {
      props[`m${i}`] = {
        type: 'object',
        properties: { status: { type: 'string', enum: ['number', 'blank', 'unclear'] }, value: { type: 'integer' }, confidence: conf },
        required: ['status', 'value', 'confidence'],
        additionalProperties: false,
      };
    }
  });
  return { type: 'object', properties: props, required: Object.keys(props), additionalProperties: false };
}

const OFFICIAL_SYSTEM = `You read a photo of a child's paper "Mission Report" weekly sheet from tzivoshashem.com.
The sheet lists missions in sections. Daily missions have 7 small boxes for Friday..Thursday (labelled with a
Hebrew date over a day letter: F, ש, S, M, T, W, T). Weekly missions have one box at the right. Number missions
have a handwritten number on a line. Boxes printed with an X are not applicable.
You are given the exact list of missions (id, section, name). Report ONLY those ids — never add rows — and match
each by its printed name and section. A box counts as "checked" if it has a clear check, X drawn by the child,
fill or scribble; "empty" if blank; "unclear" if you can't tell or can't find the row. confidence is your
probability (0.0-1.0) that everything you reported for that mission is right.`;

function missionLine(m: Mission, i: number): string {
  const kind =
    m.kind === 'daily' ? (isDailyNumber(m) ? 'daily number (7 days)' : 'daily boxes (7 days)') : m.kind === 'weeklyCheckbox' ? 'weekly box' : 'weekly number';
  return `m${i} | ${m.section} | ${m.name}${m.mandatory ? ' *' : ''} | ${kind}`;
}

export interface OfficialSheetResult {
  sheet: ScannedSheet;
  review: ReviewItem[];
}

/**
 * Fallback reader for the site's own printout. Output cells are ScannedSheet-compatible and carry the
 * per-mission confidence. 'unclear' answers are excluded and returned as review items. Blank numbers
 * become `value: null` cells only with allowRemovals (same policy as toScannedSheet).
 */
export async function readOfficialSheet(
  image: { bytes: Uint8Array; mediaType: ImageMediaType },
  week: MissionWeek,
  opts: ClaudeOptions & { allowRemovals?: boolean },
): Promise<OfficialSheetResult> {
  const missions = officialMissions(week);
  if (missions.length === 0) throw new ClaudeReadError('Week has no writable missions');
  const days = Array.from({ length: 7 }, (_, d) => `${DAY_NAMES[d]} ${dateFromJdn(week.weekStartJdn + d).toISOString().slice(0, 10)}`);
  const content: Anthropic.ContentBlockParam[] = [
    { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: bytesToBase64(image.bytes) } },
    {
      type: 'text',
      text: [
        `Week: ${days.join(', ')}${week.parsha ? ` (Parshas ${week.parsha})` : ''}. d0 = Friday … d6 = Thursday.`,
        'Missions (id | section | name | kind):',
        ...missions.map(missionLine),
        'Fill in every mission id.',
      ].join('\n'),
    },
  ];
  const raw = await structuredCall(opts, { system: OFFICIAL_SYSTEM, content, schema: officialSheetSchema(missions), effort: 'medium', maxTokens: OFFICIAL_MAX_TOKENS });
  return officialToSheet(raw, week, missions, { allowRemovals: opts.allowRemovals ?? false, layoutHash: await layoutHash(week) });
}

/** Validate + convert the official-sheet output. Exported for tests. */
export function officialToSheet(
  raw: unknown,
  week: MissionWeek,
  missions: Mission[],
  opts: { allowRemovals: boolean; layoutHash: string },
): OfficialSheetResult {
  if (!isObj(raw)) throw new ClaudeReadError('Output is not an object');
  const known = new Set(missions.map((_, i) => `m${i}`));
  for (const k of Object.keys(raw)) if (!known.has(k)) throw new ClaudeReadError(`Unknown mission id ${k}`);
  const cells: ScannedCell[] = [];
  const review: ReviewItem[] = [];

  const takeNumber = (missionKey: string, dayIndex: number | undefined, f: unknown, confidence: number): void => {
    if (!isObj(f)) throw new ClaudeReadError(`Bad number field for ${missionKey}`);
    const status = f['status'];
    if (status === 'number') {
      if (!isInt3(f['value'])) throw new ClaudeReadError(`Value out of range for ${missionKey}`);
      cells.push(dayIndex === undefined ? { missionKey, value: f['value'], confidence } : { missionKey, dayIndex, value: f['value'], confidence });
    } else if (status === 'blank') {
      if (opts.allowRemovals) cells.push(dayIndex === undefined ? { missionKey, value: null, confidence } : { missionKey, dayIndex, value: null, confidence });
    } else if (status === 'unclear') {
      review.push(withDay({ kind: 'number', missionKey, reason: 'number-unread', fillRatio: null, value: null, confidence }, dayIndex));
    } else throw new ClaudeReadError(`Bad status for ${missionKey}`);
  };
  const takeBox = (missionKey: string, dayIndex: number | undefined, status: unknown, confidence: number): void => {
    if (status === 'not_applicable') return;
    if (status !== 'checked' && status !== 'empty' && status !== 'unclear') throw new ClaudeReadError(`Bad status for ${missionKey}`);
    if ((status as BoxStatus) === 'unclear') {
      review.push(withDay({ kind: 'checkbox', missionKey, reason: 'checkbox-ambiguous', fillRatio: null, confidence }, dayIndex));
      return;
    }
    const checked = status === 'checked';
    cells.push(dayIndex === undefined ? { missionKey, checked, confidence } : { missionKey, dayIndex, checked, confidence });
  };

  missions.forEach((m, i) => {
    const o = raw[`m${i}`];
    if (!isObj(o)) throw new ClaudeReadError(`Missing mission m${i}`);
    const confidence = o['confidence'];
    if (!isConf(confidence)) throw new ClaudeReadError(`Bad confidence for m${i}`);
    if (m.kind === 'daily') {
      const num = isDailyNumber(m);
      for (let d = 0; d < 7; d++) {
        const cell = m.cells[d];
        if (!cell || cell.state === 'unavailable') continue;
        if (num) takeNumber(m.key, d, o[`d${d}`], confidence);
        else takeBox(m.key, d, o[`d${d}`], confidence);
      }
    } else if (m.kind === 'weeklyCheckbox') {
      takeBox(m.key, undefined, o['status'], confidence);
    } else {
      takeNumber(m.key, undefined, o, confidence);
    }
  });

  return {
    sheet: { childId: week.childId, weekStartJdn: week.weekStartJdn, layoutHash: opts.layoutHash, cells },
    review,
  };
}

function withDay<T extends object>(o: T, dayIndex: number | undefined): T & { dayIndex?: number } {
  return dayIndex === undefined ? o : { ...o, dayIndex };
}

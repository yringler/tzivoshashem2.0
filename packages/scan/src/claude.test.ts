import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ClaudeReadError,
  officialMissions,
  officialToSheet,
  readNumbers,
  readOfficialSheet,
  validateNumberOutput,
} from './claude.js';
import type { MissionWeek } from '@th/core/types';

const week = JSON.parse(readFileSync(new URL('../../../reference/samples/getMissionPage.parsed.json', import.meta.url), 'utf8')) as MissionWeek;

interface Captured { url: string; headers: Headers; body: Record<string, unknown> }

function mockFetch(output: unknown, extra: Record<string, unknown> = {}): { fetch: typeof fetch; calls: Captured[] } {
  const calls: Captured[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    const msg = {
      id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5',
      content: [{ type: 'text', text: JSON.stringify(output) }],
      stop_reason: 'end_turn', stop_sequence: null, stop_details: null,
      usage: { input_tokens: 10, output_tokens: 10 },
      ...extra,
    };
    return new Response(JSON.stringify(msg), { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_1' } });
  };
  return { fetch: f as typeof fetch, calls };
}

const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
const crops = [
  { missionKey: '5:0', png },
  { missionKey: '7:0', png },
  { missionKey: '2:3', dayIndex: 2, png },
];

describe('readNumbers', () => {
  test('one request with every crop labelled, a strict schema, explicit base URL', async () => {
    const { fetch, calls } = mockFetch({
      readings: [
        { id: 'c0', status: 'number', value: 12, confidence: 0.95 },
        { id: 'c1', status: 'blank', value: 0, confidence: 0.9 },
        { id: 'c2', status: 'unreadable', value: 0, confidence: 0.4 },
      ],
    });
    const out = await readNumbers(crops, { apiKey: 'sk-test', fetch, context: [{ missionKey: '5:0', name: 'Tehillim' }] });
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.url.startsWith('https://api.anthropic.com/v1/messages')).toBe(true);
    expect(c.headers.get('x-api-key') ?? c.headers.get('authorization')).toMatch(/sk-test$/);
    // Haiku 5.5 has no server-side refusal fallback: neither the beta header nor `fallbacks` is sent.
    expect(c.headers.get('anthropic-beta')).toBeNull();
    expect(c.body['fallbacks']).toBeUndefined();
    expect(c.body['model']).toBe('claude-haiku-5-5');
    expect(c.body['max_tokens']).toBe(1500 + 60 * 3);
    expect((c.body['output_config'] as { effort: string }).effort).toBe('low');
    const content = (c.body['messages'] as { content: { type: string; text?: string; source?: { data: string; media_type: string } }[] }[])[0]!.content;
    const images = content.filter((b) => b.type === 'image');
    expect(images).toHaveLength(3);
    expect(images[0]!.source!.media_type).toBe('image/png');
    expect(content.filter((b) => b.type === 'text').map((b) => b.text).join('\n')).toMatch(/c0 — "Tehillim"[\s\S]*c1[\s\S]*c2/);
    const fmt = (c.body['output_config'] as { format: { type: string; schema: { properties: { readings: { items: { properties: { id: { enum: string[] } } } } } } } }).format;
    expect(fmt.type).toBe('json_schema');
    expect(fmt.schema.properties.readings.items.properties.id.enum).toEqual(['c0', 'c1', 'c2']);
    expect(c.body['tool_choice']).toBeUndefined();
    expect(out).toEqual([
      { missionKey: '5:0', value: 12, confidence: 0.95 },
      { missionKey: '7:0', value: null, confidence: 0.9 },
      { missionKey: '2:3', dayIndex: 2, value: null, confidence: 0 },
    ]);
  });

  test('ignores ambient ANTHROPIC_BASE_URL unless passed explicitly', async () => {
    const prev = process.env['ANTHROPIC_BASE_URL'];
    process.env['ANTHROPIC_BASE_URL'] = 'https://evil.example';
    try {
      const { fetch, calls } = mockFetch({ readings: [] });
      await readNumbers([crops[0]!], { apiKey: 'k', fetch });
      expect(calls[0]!.url.startsWith('https://api.anthropic.com/')).toBe(true);
      await readNumbers([crops[0]!], { apiKey: 'k', fetch, baseURL: 'https://proxy.example' });
      expect(calls[1]!.url.startsWith('https://proxy.example/')).toBe(true);
    } finally {
      if (prev === undefined) delete process.env['ANTHROPIC_BASE_URL'];
      else process.env['ANTHROPIC_BASE_URL'] = prev;
    }
  });

  test('no crops ⇒ no request', async () => {
    const { fetch, calls } = mockFetch({ readings: [] });
    expect(await readNumbers([], { apiKey: 'k', fetch })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  test('refusal is an error', async () => {
    const { fetch } = mockFetch({}, { stop_reason: 'refusal', content: [] });
    await expect(readNumbers(crops, { apiKey: 'k', fetch })).rejects.toBeInstanceOf(ClaudeReadError);
  });

  test('missing readings become unread (confidence 0)', async () => {
    const { fetch } = mockFetch({ readings: [{ id: 'c1', status: 'number', value: 7, confidence: 1 }] });
    const out = await readNumbers(crops, { apiKey: 'k', fetch });
    expect(out.map((r) => [r.value, r.confidence])).toEqual([[null, 0], [7, 1], [null, 0]]);
  });
});

describe('validateNumberOutput', () => {
  const ok = (r: object) => ({ readings: [{ id: 'c0', status: 'number', value: 5, confidence: 0.9, ...r }] });
  test.each([
    ['value > 999', ok({ value: 1000 })],
    ['negative', ok({ value: -1 })],
    ['fractional', ok({ value: 1.5 })],
    ['unknown id', ok({ id: 'c9' })],
    ['non-c id', ok({ id: '5:0' })],
    ['confidence > 1', ok({ confidence: 1.2 })],
    ['bad status', ok({ status: 'maybe' })],
    ['not an object', [1, 2]],
  ])('rejects %s', (_n, raw) => {
    expect(() => validateNumberOutput(raw, crops)).toThrow(ClaudeReadError);
  });
  test('rejects duplicates', () => {
    const r = { id: 'c0', status: 'blank', value: 0, confidence: 1 };
    expect(() => validateNumberOutput({ readings: [r, r] }, crops)).toThrow(/Duplicate/);
  });
});

describe('readOfficialSheet', () => {
  const missions = officialMissions(week);

  function fullOutput(): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    missions.forEach((m, i) => {
      if (m.kind === 'daily') {
        const num = m.cells.some((c) => c.state === 'number');
        const o: Record<string, unknown> = { confidence: 0.9 };
        for (let d = 0; d < 7; d++) o[`d${d}`] = num ? { status: 'blank', value: 0 } : 'empty';
        out[`m${i}`] = o;
      } else if (m.kind === 'weeklyCheckbox') out[`m${i}`] = { status: 'empty', confidence: 0.9 };
      else out[`m${i}`] = { status: 'blank', value: 0, confidence: 0.9 };
    });
    return out;
  }

  test('schema mirrors the missions; image + mission list in one request; output → sheet', async () => {
    const out = fullOutput();
    const dailyIdx = missions.findIndex((m) => m.key === '0:0');
    out[`m${dailyIdx}`]!['d1'] = 'checked';
    out[`m${dailyIdx}`]!['d2'] = 'unclear';
    const wn = missions.findIndex((m) => m.kind === 'weeklyNumber');
    out[`m${wn}`] = { status: 'number', value: 12, confidence: 0.8 };
    const { fetch, calls } = mockFetch(out);
    const res = await readOfficialSheet({ bytes: png, mediaType: 'image/jpeg' }, week, { apiKey: 'k', fetch });
    expect(calls).toHaveLength(1);
    const schema = (calls[0]!.body['output_config'] as { format: { schema: { required: string[]; additionalProperties: boolean } } }).format.schema;
    expect(schema.required).toHaveLength(missions.length);
    expect(schema.additionalProperties).toBe(false);
    const text = JSON.stringify(calls[0]!.body['messages']);
    expect(text).toContain('image/jpeg');
    expect(text).toContain('Report Missions');
    expect(res.sheet.childId).toBe(week.childId);
    expect(res.sheet.cells).toContainEqual({ missionKey: '0:0', dayIndex: 1, checked: true, confidence: 0.9 });
    expect(res.sheet.cells).toContainEqual({ missionKey: missions[wn]!.key, value: 12, confidence: 0.8 });
    expect(res.review).toContainEqual(expect.objectContaining({ missionKey: '0:0', dayIndex: 2, reason: 'checkbox-ambiguous' }));
    // additive: blank numbers produce no cells
    expect(res.sheet.cells.some((c) => 'value' in c && c.value === null)).toBe(false);
  });

  test('never accepts invented rows or out-of-range numbers', () => {
    const extra = { ...fullOutput(), m999: { status: 'checked', confidence: 1 } };
    expect(() => officialToSheet(extra, week, missions, { allowRemovals: false, layoutHash: 'x' })).toThrow(/Unknown mission/);
    const bad = fullOutput();
    const wn = missions.findIndex((m) => m.kind === 'weeklyNumber');
    bad[`m${wn}`] = { status: 'number', value: 5000, confidence: 1 };
    expect(() => officialToSheet(bad, week, missions, { allowRemovals: false, layoutHash: 'x' })).toThrow(/out of range/);
    const missing = fullOutput();
    delete missing['m0'];
    expect(() => officialToSheet(missing, week, missions, { allowRemovals: false, layoutHash: 'x' })).toThrow(/Missing/);
  });

  test('disabled items are not in the schema', () => {
    expect(missions.some((m) => m.kind === 'weeklyCheckbox' && m.disabled)).toBe(false);
  });
});

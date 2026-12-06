import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encode } from 'fast-png';
import { layoutHash } from '../../core/parseMissionPage.js';
import { buildLayout } from '../../print/layout.js';
import { photograph, renderSheet, type MarkKind } from '../../scan/testing/synth.js';
import { childrenSample, missionPageHtml, sampleWeek } from '../../test/samples.js';
import { run } from './scan.js';

const dir = mkdtempSync(join(tmpdir(), 'th-scan-'));
const calls: string[] = [];
let anthropicCalls = 0;

beforeAll(async () => {
  const week = sampleWeek();
  const hash = await layoutHash(week);
  const layout = buildLayout(week, hash);
  const pg = 1; // has number combs
  const marks = new Map<number, MarkKind>();
  layout.cells.forEach((c, i) => {
    if (c.page === pg) marks.set(i, c.kind === 'number' ? 'digits' : c.dayIndex !== undefined && c.dayIndex <= 2 ? 'check' : 'none');
  });
  const img = renderSheet({ layout, page: pg, qr: { v: 1, c: week.childId, w: week.weekStartJdn, h: hash, p: pg }, marks, seed: 7 });
  const photo = photograph(img, layout.page, { seed: 9, rotationDeg: 3, keystone: 0.04, noise: 3 });
  writeFileSync(join(dir, 'photo.png'), encode({ width: photo.image.width, height: photo.image.height, data: new Uint8Array(photo.image.data), channels: 4 }));

  vi.stubEnv('TH_USER', 'u');
  vi.stubEnv('TH_PASS', 'p');
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-06T17:00:00') });
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === 'api.anthropic.com') {
      anthropicCalls++;
      const body = JSON.parse(String(init?.body)) as { output_config: { format: { schema: { properties: { readings: { items: { properties: { id: { enum: string[] } } } } } } } } };
      const ids = body.output_config.format.schema.properties.readings.items.properties.id.enum;
      const out = { readings: ids.map((id) => ({ id, status: 'number', value: 12, confidence: 0.95 })) };
      return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
    }
    calls.push(url.pathname);
    switch (url.pathname) {
      case '/mobile/reg/ajax/auth.php': return new Response(btoa(`100001:${'ab'.repeat(32)}`), { headers: { 'Set-Cookie': 'PHPSESSID=x; path=/' } });
      case '/mobile/reg/ajax/getChildren.php': return new Response(JSON.stringify(childrenSample()));
      case '/mobile/getMissionPage.php': return new Response(missionPageHtml());
      default: return new Response('1');
    }
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe('th scan', () => {
  test('dry run by default: regenerates the missing layout, reads numbers in one call, writes nothing', async () => {
    const report = join(dir, 'report.html');
    const code = await run([join(dir, 'photo.png'), '--layouts', join(dir, 'layouts'), '--report', report]);
    expect(code).toBe(0);
    expect(existsSync(join(dir, 'layouts', `${await layoutHash(sampleWeek())}.json`))).toBe(true);
    expect(anthropicCalls).toBe(1);
    expect(calls.some((c) => c.endsWith('_functions.php'))).toBe(false);
    const html = readFileSync(report, 'utf8');
    expect(html).toContain('data:image/png;base64');
    expect(html).not.toMatch(/PHPSESSID|sk-test/);
  });

  test('--yes writes, then re-fetches to verify', async () => {
    calls.length = 0;
    const code = await run([join(dir, 'photo.png'), '--layouts', join(dir, 'layouts'), '--yes']);
    const writes = calls.filter((c) => c.endsWith('_functions.php'));
    expect(writes.length).toBeGreaterThan(0);
    expect(calls).toContain('/ajax/updateMedalsRanks.php');
    expect(code).toBe(1); // the fake site does not persist ⇒ unverified
  });
});

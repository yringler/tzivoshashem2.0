/**
 * `th scan <image…> [--dry-run] [--allow-removals] [--yes] [--layouts layouts/] [--report out/report.html] [--min-confidence 0.7]`
 *
 * Photo/scan of a sheet printed by `th print` → fiducials + QR → layout → checkbox fill ratios (CV) and
 * handwritten numbers (ONE Claude request) → ScannedSheet → plan against the live week.
 * Default is a dry run; writing needs --yes. Additive only unless --allow-removals.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { TzivosHashemClient } from '../../core/client.js';
import { decodeQrPayload, type RgbaImage, type ScanPageResult, type SheetLayout } from '../../core/layout.js';
import { layoutHash, parseMissionPage } from '../../core/parseMissionPage.js';
import { syncSheet } from '../../core/sync.js';
import type { SyncPlan, WriteOp } from '../../core/types.js';
import { buildLayout } from '../../print/layout.js';
import { readNumbers, type NumberReading } from '../../scan/claude.js';
import { decodeImageFile } from '../../scan/decode-node.js';
import { toGray } from '../../scan/image.js';
import { scanPage } from '../../scan/pipeline.js';
import { encodeGrayPng } from '../../scan/png.js';
import { decodeQrText } from '../../scan/qr.js';
import { renderReviewHtml, type ReviewReportInput } from '../../scan/report.js';
import { numberCropsToRead, toScannedSheet, type ReviewItem } from '../../scan/toSheet.js';
import { loadLayout, saveLayout } from '../layoutStore.js';
import { UsageError, debugLog, loggedInClient, parseArgs, todayJdn, usageFail } from '../shared.js';

export const summary = 'Scan a filled-in sheet photo and sync it to the site (dry run unless --yes)';
const USAGE =
  'th scan <image…> [--dry-run] [--allow-removals] [--yes] [--layouts layouts/] [--report out/report.html] [--min-confidence 0.7]';

const DAYS = ['Fri', 'Shabbos', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu'];

export function parseConfidence(s: string | undefined, dflt: number): number {
  if (s === undefined) return dflt;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new UsageError(`--min-confidence must be 0..1 (got "${s}")`);
  return n;
}

const isRemoval = (o: WriteOp): boolean => o.op === 'deleteDaily' || o.op === 'deleteWeekly' || (o.op === 'setNumber' && o.value === 0);
const opLine = (o: WriteOp): string => `  ${isRemoval(o) ? '−' : '+'} ${o.label}${o.op === 'setNumber' ? ` = ${o.value}` : ''}`;

/** Human-readable plan (+ review list). Shared with scan-official. */
export function formatPlan(plan: SyncPlan, review: ReviewItem[], names: Map<string, string>): string {
  const label = (k: string, d?: number): string => `${names.get(k) ?? k}${d !== undefined ? ` [${DAYS[d] ?? d}]` : ''}`;
  const lines: string[] = [];
  if (plan.layoutMismatch) lines.push('⚠ The site’s missions changed since this sheet was printed (layoutHash differs).');
  if (review.length) {
    lines.push(`Needs review — NOT included (${review.length}):`);
    for (const r of review) {
      const ai = r.value !== undefined ? ` ai=${r.value ?? '∅'}${r.confidence !== undefined ? ` (${Math.round(r.confidence * 100)}%)` : ''}` : '';
      lines.push(`  ? ${label(r.missionKey, r.dayIndex)} — ${r.reason}${r.fillRatio !== null ? ` fill=${(r.fillRatio * 100).toFixed(1)}%` : ''}${ai}`);
    }
  }
  lines.push(plan.ops.length ? `Plan: ${plan.ops.length} write(s):` : 'Plan: nothing to write — the site is up to date.');
  lines.push(...plan.ops.map(opLine));
  if (plan.skipped.length) {
    const byReason = new Map<string, number>();
    for (const s of plan.skipped) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
    lines.push(`Skipped: ${[...byReason].map(([r, n]) => `${n} ${r}`).join(', ')}`);
  }
  return lines.join('\n');
}

export async function writeReport(path: string, input: ReviewReportInput): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, renderReviewHtml(input), 'utf8');
  console.log(`Review report: ${path}`);
}

/**
 * Layout resolver: stored copy, else regenerate from the live week (only if its layoutHash still equals the QR's).
 * Regeneration needs child + week, which come from the QR read off the unrectified photo.
 */
function makeResolver(dir: string, img: RgbaImage, client: () => Promise<TzivosHashemClient>): (hash: string) => Promise<SheetLayout | null> {
  return async (hash) => {
    const stored = await loadLayout(hash, dir);
    if (stored) return stored;
    const qr = decodeQrPayload(decodeQrText(toGray(img)) ?? '');
    if (!qr || qr.h !== hash) {
      throw new Error(`Layout ${hash} not found in ${dir}/ and the QR could not be re-read to regenerate it`);
    }
    console.log(`Layout ${hash} not in ${dir}/ — regenerating from the live week…`);
    const live = parseMissionPage(await (await client()).getMissionPageHtml(qr.c, qr.w), qr.c);
    const liveHash = await layoutHash(live);
    if (liveHash !== hash) {
      throw new Error(`Layout ${hash} is missing and the site's missions changed since printing (now ${liveHash}) — cannot locate the boxes`);
    }
    const layout = buildLayout(live, hash);
    await saveLayout(layout, dir);
    return layout;
  };
}

export async function run(args: string[]): Promise<number> {
  let parsed;
  let minConfidence: number;
  try {
    parsed = parseArgs(args, {
      string: ['layouts', 'report', 'min-confidence'],
      boolean: ['dry-run', 'allow-removals', 'yes', 'help'],
      alias: { y: 'yes', h: 'help' },
    });
    if (parsed.flags.help) {
      console.log(`usage: ${USAGE}`);
      return 0;
    }
    if (parsed.positionals.length === 0) throw new UsageError('Missing <image> (JPEG, PNG or PDF; several for multi-page sheets)');
    minConfidence = parseConfidence(parsed.options['min-confidence'], 0.7);
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }
  const dir = parsed.options.layouts ?? 'layouts';
  const allowRemovals = parsed.flags['allow-removals'];
  const write = parsed.flags.yes && !parsed.flags['dry-run'];

  let clientP: Promise<TzivosHashemClient> | null = null;
  const client = (): Promise<TzivosHashemClient> => (clientP ??= loggedInClient({ writeDelayMs: 250 }));

  // 1. Decode + scan every page.
  const pages: ScanPageResult[] = [];
  for (const file of parsed.positionals) {
    const imgs = await decodeImageFile(file);
    for (const [i, img] of imgs.entries()) {
      const name = imgs.length > 1 ? `${file} (page ${i + 1})` : file;
      try {
        const page = await scanPage(img, makeResolver(dir, img, client));
        pages.push(page);
        for (const w of page.warnings) console.warn(`warning: ${name}: ${w}`);
        debugLog(`${name}: child ${page.qr.c}, week ${page.qr.w}, layout ${page.qr.h}, ${page.readings.length} cells`);
      } catch (e) {
        console.error(`error: ${name}: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
    }
  }
  const first = pages[0];
  if (!first) {
    console.error('error: no pages decoded');
    return 1;
  }

  // 2. Numbers: one Claude request for every non-blank comb.
  const toRead = numberCropsToRead(pages);
  let numbers: NumberReading[] = [];
  if (toRead.length) {
    const apiKey = process.env['ANTHROPIC_API_KEY'];
    if (!apiKey) {
      console.warn(`warning: ANTHROPIC_API_KEY not set — ${toRead.length} handwritten number(s) left for review`);
    } else {
      console.log(`Reading ${toRead.length} handwritten number(s)…`);
      numbers = await readNumbers(
        toRead.map((c) => ({ ...(c.dayIndex !== undefined ? { dayIndex: c.dayIndex } : {}), missionKey: c.missionKey, png: encodeGrayPng(c.crop) })),
        {
          apiKey,
          ...((process.env['CLAUDE_MODEL'] || process.env['ANTHROPIC_MODEL']) ? { model: (process.env['CLAUDE_MODEL'] || process.env['ANTHROPIC_MODEL']) as string } : {}),
          context: first.layout.missions.map((m) => ({ missionKey: m.key, name: m.name })),
        },
      );
    }
  }

  // 3. Sheet + plan (+ write when --yes).
  const { sheet, review, outcomes } = toScannedSheet(pages, numbers, { allowRemovals, minConfidence });
  const names = new Map(first.layout.missions.map((m) => [m.key, `${m.section} / ${m.name}`]));
  const c = await client();
  const opts = { allowRemovals, minConfidence, todayJdn: todayJdn() };
  const dry = await syncSheet(c, sheet, { ...opts, dryRun: true });
  console.log(`Child ${sheet.childId}, week starting JDN ${sheet.weekStartJdn} (${allowRemovals ? 'paper is source of truth' : 'additive only'})`);
  console.log(formatPlan(dry.plan, review, names));

  const reportBase: ReviewReportInput = {
    title: `Scan review — child ${sheet.childId}`,
    subtitle: `Week starting JDN ${sheet.weekStartJdn} · layout ${sheet.layoutHash}`,
    outcomes, review, missions: first.layout.missions, plan: dry.plan, allowRemovals,
    warnings: pages.flatMap((p) => p.warnings),
  };

  if (!write || dry.plan.ops.length === 0) {
    if (parsed.options.report) await writeReport(parsed.options.report, reportBase);
    if (dry.plan.ops.length) console.log(`\nDry run. Re-run with --yes to write ${dry.plan.ops.length} change(s).`);
    return 0;
  }
  if (dry.plan.layoutMismatch) {
    console.error('Refusing to write: the mission list changed since printing. Re-print the sheet (or use scan-official).');
    if (parsed.options.report) await writeReport(parsed.options.report, reportBase);
    return 1;
  }

  const res = await syncSheet(c, sheet, opts);
  const failed = res.result?.failed ?? [];
  console.log(`\nWrote ${res.result?.done.length ?? 0} change(s); ${failed.length} failed; ${res.unverified.length} unverified after re-fetch.`);
  for (const f of failed) console.log(`  ✗ ${f.op.label}: ${f.error}`);
  for (const u of res.unverified) console.log(`  ? not persisted: ${u.label}`);
  if (parsed.options.report) await writeReport(parsed.options.report, { ...reportBase, plan: res.plan, failed, unverified: res.unverified });
  return failed.length || res.unverified.length ? 1 : 0;
}

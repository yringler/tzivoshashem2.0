/**
 * `th scan-official <image> --child <id> [--week <jdn|yyyy-mm-dd>] [--dry-run] [--allow-removals] [--yes] [--report out/report.html] [--min-confidence 0.7]`
 *
 * Fallback for the site's own printed "Mission Report" (no fiducials/QR): the whole photo + the parsed mission
 * list go to Claude with a schema mirroring the week's missions. Same gating as `th scan`.
 */
import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { parseMissionPage } from '../../core/parseMissionPage.js';
import { syncSheet } from '../../core/sync.js';
import { readOfficialSheet } from '../../scan/claude.js';
import { decodeImageBytes, readExifOrientation, sniffImageKind } from '../../scan/decode-node.js';
import { downscale, downscaleFactorFor, grayToRgba, toGray } from '../../scan/image.js';
import { UsageError, loggedInClient, parseArgs, parseChildId, parseWeekArg, todayJdn, usageFail } from '../shared.js';
import { formatPlan, parseConfidence, writeReport } from './scan.js';

export const summary = 'Read a photo of the site’s official printed sheet with AI and sync it (dry run unless --yes)';
const USAGE =
  'th scan-official <image> --child <id> [--week <jdn|yyyy-mm-dd>] [--dry-run] [--allow-removals] [--yes] [--report out/report.html] [--min-confidence 0.7]';

const MAX_BYTES = 4.5 * 1024 * 1024;
const MAX_DIM = 2400;

/** The photo as Claude accepts it (≤ ~5 MB): the original JPEG/PNG if small enough, else a downscaled grayscale JPEG. */
export async function prepareImage(bytes: Uint8Array, name: string): Promise<{ bytes: Uint8Array; mediaType: 'image/jpeg' | 'image/png' }> {
  const kind = sniffImageKind(bytes);
  const [img] = await decodeImageBytes(bytes, name); // validates + applies EXIF orientation
  if (!img) throw new Error(`${name}: no image`);
  const upright = kind === 'png' || (kind === 'jpeg' && readExifOrientation(bytes) === 1);
  if (upright && bytes.length <= MAX_BYTES && Math.max(img.width, img.height) <= MAX_DIM) {
    return { bytes, mediaType: kind === 'jpeg' ? 'image/jpeg' : 'image/png' };
  }
  const gray = downscale(toGray(img), downscaleFactorFor(img, MAX_DIM));
  const rgba = grayToRgba(gray);
  const out = jpeg.encode({ width: rgba.width, height: rgba.height, data: rgba.data }, 85);
  return { bytes: new Uint8Array(out.data), mediaType: 'image/jpeg' };
}

export async function run(args: string[]): Promise<number> {
  let parsed;
  let childId: number;
  let week: number | undefined;
  let minConfidence: number;
  try {
    parsed = parseArgs(args, {
      string: ['child', 'week', 'report', 'min-confidence'],
      boolean: ['dry-run', 'allow-removals', 'yes', 'help'],
      alias: { y: 'yes', h: 'help' },
    });
    if (parsed.flags.help) {
      console.log(`usage: ${USAGE}`);
      return 0;
    }
    if (parsed.positionals.length !== 1) throw new UsageError('Give exactly one <image>');
    childId = parseChildId(parsed.options.child);
    week = parseWeekArg(parsed.options.week);
    minConfidence = parseConfidence(parsed.options['min-confidence'], 0.7);
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }
  const apiKey = process.env['ANTHROPIC_API_KEY'];
  if (!apiKey) {
    console.error('error: ANTHROPIC_API_KEY is required for scan-official');
    return 1;
  }
  const file = parsed.positionals[0] as string;
  const allowRemovals = parsed.flags['allow-removals'];
  const write = parsed.flags.yes && !parsed.flags['dry-run'];

  const image = await prepareImage(new Uint8Array(await readFile(file)), file);
  const client = await loggedInClient({ writeDelayMs: 250 });
  const kids = await client.getChildren();
  if (!kids.children[String(childId)]) {
    console.error(`error: ${childId} is not one of your children (see \`th children\`)`);
    return 1;
  }
  const live = parseMissionPage(await client.getMissionPageHtml(childId, week), childId);
  console.log(`Reading the official sheet for child ${childId}, week starting JDN ${live.weekStartJdn}…`);
  const { sheet, review } = await readOfficialSheet(image, live, {
    apiKey,
    allowRemovals,
    ...((process.env['CLAUDE_MODEL'] || process.env['ANTHROPIC_MODEL']) ? { model: (process.env['CLAUDE_MODEL'] || process.env['ANTHROPIC_MODEL']) as string } : {}),
  });

  const names = new Map(live.missions.map((m) => [m.key, `${m.section} / ${m.name}`]));
  const opts = { allowRemovals, minConfidence, todayJdn: todayJdn() };
  const dry = await syncSheet(client, sheet, { ...opts, dryRun: true });
  console.log(formatPlan(dry.plan, review, names));
  const report = { title: `Official sheet review — child ${childId}`, subtitle: `Week starting JDN ${live.weekStartJdn}`, review, missions: live.missions, allowRemovals };

  if (!write || dry.plan.ops.length === 0) {
    if (parsed.options.report) await writeReport(parsed.options.report, { ...report, plan: dry.plan });
    if (dry.plan.ops.length) console.log(`\nDry run. Re-run with --yes to write ${dry.plan.ops.length} change(s).`);
    return 0;
  }
  const res = await syncSheet(client, sheet, opts);
  const failed = res.result?.failed ?? [];
  console.log(`\nWrote ${res.result?.done.length ?? 0} change(s); ${failed.length} failed; ${res.unverified.length} unverified after re-fetch.`);
  for (const f of failed) console.log(`  ✗ ${f.op.label}: ${f.error}`);
  for (const u of res.unverified) console.log(`  ? not persisted: ${u.label}`);
  if (parsed.options.report) await writeReport(parsed.options.report, { ...report, plan: res.plan, failed, unverified: res.unverified });
  return failed.length || res.unverified.length ? 1 : 0;
}

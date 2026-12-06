/**
 * `th print <childId|all> [--week <jdn|yyyy-mm-dd>] [-o out/] [--sample] [--html] [--layouts dir]`
 *
 * One PDF per child (+ one combined all-kids PDF for `all`), and each sheet's layout JSON saved by
 * layoutHash so `th scan` can find the boxes. `--sample` renders the redacted reference fixtures
 * without logging in.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseMissionPage, layoutHash } from '@th/core/parseMissionPage';
import type { ChildInfoRaw, GetChildrenResponse, Jdn, MissionWeek } from '@th/core/types';
import { buildLayout } from '@th/print/layout';
import { renderSheetsHtml, type SheetInput } from '@th/print/html';
import { embeddedFontCss } from '@th/print/fonts-node';
import { htmlToPdf } from '@th/print/pdf';
import { saveLayout } from '../layoutStore.js';
import { UsageError, loggedInClient, parseArgs, parseChildId, parseWeekArg, usageFail } from '../shared.js';

export const summary = 'Print paper mission sheets (PDF) for a child or all kids';

const USAGE = 'th print <childId|all> [--week <jdn|yyyy-mm-dd>] [-o out/] [--sample] [--html] [--layouts layouts/]';

// Resolved from this file, so `--sample` works from any working directory.
const SAMPLE_HTML = new URL('../../../../reference/samples/getMissionPage.response.html', import.meta.url);
const SAMPLE_CHILDREN = new URL('../../../../reference/samples/getChildren.response.json', import.meta.url);

interface Source {
  children: ChildInfoRaw[];
  week(childId: number, weekJdn: Jdn | undefined): Promise<MissionWeek>;
}

async function sampleSource(): Promise<Source> {
  const kids = JSON.parse(await readFile(SAMPLE_CHILDREN, 'utf8')) as GetChildrenResponse;
  const html = await readFile(SAMPLE_HTML, 'utf8');
  return {
    children: Object.values(kids.children),
    // The fixture is one week of one child; reuse it for every sample child.
    week: async (childId) => ({ ...parseMissionPage(html, 10001), childId }),
  };
}

async function liveSource(): Promise<Source> {
  const client = await loggedInClient();
  const kids = await client.getChildren();
  return {
    children: Object.values(kids.children),
    week: async (childId, weekJdn) => parseMissionPage(await client.getMissionPageHtml(childId, weekJdn), childId),
  };
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'child';

export async function run(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs(args, { string: ['week', 'out', 'layouts'], boolean: ['sample', 'html', 'help'], alias: { o: 'out', h: 'help' } });
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }
  if (parsed.flags.help) {
    console.log(`usage: ${USAGE}`);
    return 0;
  }
  const target = parsed.positionals[0];
  let weekJdn: Jdn | undefined;
  let childFilter: number | 'all';
  try {
    if (parsed.positionals.length !== 1) throw new UsageError('Expected exactly one <childId|all>');
    childFilter = target === 'all' ? 'all' : parseChildId(target);
    weekJdn = parseWeekArg(parsed.options.week);
  } catch (e) {
    if (e instanceof UsageError) return usageFail(e, USAGE);
    throw e;
  }
  const outDir = parsed.options.out ?? 'out';
  const layoutsDir = parsed.options.layouts ?? 'layouts';

  const source = parsed.flags.sample ? await sampleSource() : await liveSource();
  const kids = childFilter === 'all' ? source.children : source.children.filter((c) => Number(c.user_id) === childFilter);
  if (kids.length === 0) {
    console.error(`error: child ${String(childFilter)} is not one of your children (see \`th children\`)`);
    return 1;
  }

  const fontCss = embeddedFontCss();
  await mkdir(outDir, { recursive: true });
  const sheets: SheetInput[] = [];
  for (const kid of kids) {
    const childId = Number(kid.user_id);
    const week = await source.week(childId, weekJdn);
    const hash = await layoutHash(week);
    const layout = buildLayout(week, hash);
    const layoutPath = await saveLayout(layout, layoutsDir);
    const sheet: SheetInput = {
      week,
      child: { first: kid.first, last: kid.last, firstHe: kid.first_he, lastHe: kid.last_he },
      layout,
    };
    sheets.push(sheet);

    const base = join(outDir, `${childId}-${slug(kid.first)}-${week.weekStartJdn}`);
    const html = await renderSheetsHtml([sheet], { fontCss, title: `${kid.first} — week ${week.weekStartJdn}` });
    if (parsed.flags.html) await writeFile(`${base}.html`, html, 'utf8');
    await htmlToPdf(html, `${base}.pdf`);
    console.log(`${kid.first.padEnd(12)} ${base}.pdf  (${layout.pages} page${layout.pages === 1 ? '' : 's'}, ${layout.cells.length} boxes, layout ${hash} → ${layoutPath})`);
  }

  if (childFilter === 'all' && sheets.length > 1) {
    const weekStart = sheets[0]?.week.weekStartJdn ?? 0;
    const base = join(outDir, `all-${weekStart}`);
    const html = await renderSheetsHtml(sheets, { fontCss, title: `All kids — week ${weekStart}` });
    if (parsed.flags.html) await writeFile(`${base}.html`, html, 'utf8');
    await htmlToPdf(html, `${base}.pdf`);
    const pages = sheets.reduce((n, s) => n + s.layout.pages, 0);
    console.log(`${'all kids'.padEnd(12)} ${base}.pdf  (${pages} pages)`);
  }
  return 0;
}

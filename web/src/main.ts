/**
 * Mission Sheets web UI (vanilla TS).
 * Screens: sign in (magic link) → connect Tzivos Hashem (password only; username = sign-in email) → tabs.
 * Tabs: Print · Scan (custom sheet, CV in the browser) · Official sheet (AI fallback). Settings: disconnect,
 * delete account, sign out.
 * Flow for Scan: photo(s) → scanPage (browser) → non-blank number crops → /api/read-numbers → toScannedSheet
 * → /api/plan → review (fix cells, allow-removals) → /api/apply with the approved ops → result.
 */
import type { ScanPageResult } from '../../core/layout.js';
import { dateFromJdn } from '../../core/jdn.js';
import type { Jdn, ScannedCell, ScannedSheet, WriteOp } from '../../core/types.js';
import type { NumberReading } from '../../scan/claude.js';
import { scanPage } from '../../scan/pipeline.js';
import { bytesToBase64, encodeGrayPng } from '../../scan/png.js';
import { cellId, numberCropsToRead, toScannedSheet, type CellOverride } from '../../scan/toSheet.js';
import { api, ApiError, errorCode, setAuthProblemHandler, type ApplyResponse, type ChildSummary, type Me, type PlanResponse } from './api.js';
import { clear, h, nextFrame } from './dom.js';
import { fileToJpegBase64, fileToRgba, grayToDataUrl } from './image.js';

const DAYS = ['Fri', 'Shabbos', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu'];
const main = document.getElementById('main') as HTMLElement;
const tabsNav = document.querySelector('nav.tabs') as HTMLElement;
const settingsBtn = document.getElementById('settings-btn') as HTMLButtonElement;

let me: Me | null = null;

let children: ChildSummary[] = [];
let currentWeekJdn: Jdn = 0;

// ───────────────────────── helpers ─────────────────────────

const fmtDate = (jdn: Jdn): string =>
  dateFromJdn(jdn).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const weekLabel = (start: Jdn): string => `${fmtDate(start)} – ${fmtDate(start + 6)}`;
const childName = (id: number): string => {
  const c = children.find((k) => k.id === id);
  return c ? `${c.first} ${c.last}`.trim() : `Child ${id}`;
};
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isQuota = (e: unknown): boolean => e instanceof ApiError && e.status === 429;
/** Signed out / site not connected: the API layer already switched to the sign-in or connect screen. */
const isAuthProblem = (e: unknown): boolean =>
  e instanceof ApiError && (e.status === 401 || errorCode(e) === 'not_connected' || errorCode(e) === 'reconnect');

function banner(kind: 'error' | 'info' | 'ok' | 'warn', text: string): HTMLElement {
  return h('div', { class: `banner ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, text);
}

function busy(text: string): void {
  clear(main, h('div', { class: 'busy' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', null, text)));
}

function weekSelect(name: string): HTMLSelectElement {
  return h(
    'select',
    { name, class: 'big' },
    h('option', { value: String(currentWeekJdn - 7) }, `Last week (${weekLabel(currentWeekJdn - 7)})`),
    h('option', { value: String(currentWeekJdn), selected: true }, `This week (${weekLabel(currentWeekJdn)})`),
    h('option', { value: String(currentWeekJdn + 7) }, `Next week (${weekLabel(currentWeekJdn + 7)})`),
  );
}

function childSelect(name: string, withAll: boolean): HTMLSelectElement {
  return h(
    'select',
    { name, class: 'big' },
    withAll && children.length > 1 ? h('option', { value: 'all' }, '👨‍👩‍👧‍👦 All children') : null,
    children.map((c) => h('option', { value: String(c.id) }, `${c.first} ${c.last}`.trim())),
  );
}

// ───────────────────────── tabs ─────────────────────────

type Tab = 'print' | 'scan' | 'official';

function selectTab(tab: Tab): void {
  tabsNav.hidden = false;
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.tabs button')) {
    b.setAttribute('aria-selected', String(b.dataset['tab'] === tab));
  }
  if (tab === 'print') showPrint();
  else if (tab === 'scan') showScan();
  else showOfficial();
}

// ───────────────────────── Print ─────────────────────────

function showPrint(): void {
  const child = childSelect('child', true);
  const week = weekSelect('week');
  clear(
    main,
    h('section', { class: 'card' },
      h('h2', null, 'Print this week’s sheets'),
      h('label', null, 'Who', child),
      h('label', null, 'Which week', week),
      h('button', {
        class: 'primary huge',
        onclick: () => window.open(`/print/${child.value}?week=${week.value}&autoprint=1`, '_blank', 'noopener'),
      }, '🖨️ Open printable sheets'),
      h('p', { class: 'muted' }, 'Print at 100% (“Actual size”), not “Fit to page”. Each sheet has a QR code that tells the scanner whose sheet it is.'),
    ),
  );
}

// ───────────────────────── Review model (shared by Scan + Official) ─────────────────────────

interface Row {
  id: string;
  kind: 'checkbox' | 'number';
  missionKey: string;
  dayIndex?: number;
  cropUrl?: string;
  fillRatio?: number | null;
  /** What the reader decided on its own. */
  detected: string;
  needsReview: boolean;
  /** Automatic cell (before overrides). */
  auto: { checked: boolean } | { value: number | null } | null;
  /** The reader's unsure guess for a number, offered as a one-tap answer. */
  suggestion?: number;
}

interface Review {
  source: 'paper' | 'official';
  childId: number;
  weekStartJdn: Jdn;
  rows: Row[];
  overrides: Record<string, CellOverride>;
  allowRemovals: boolean;
  missions: Map<string, { section: string; name: string }>;
  warnings: string[];
  buildSheet(): ScannedSheet;
  plan: PlanResponse | null;
  planError: string | null;
  seq: number;
}

let review: Review | null = null;

const rowLabel = (r: Review, key: string, day?: number): string => {
  const m = r.missions.get(key);
  return `${m ? m.name : key}${day !== undefined ? ` · ${DAYS[day] ?? day}` : ''}`;
};

function effective(r: Review, row: Row): { checked: boolean } | { value: number | null } | null {
  const ov = r.overrides[row.id];
  if (ov) return 'skip' in ov ? null : ov;
  if (row.auto && 'value' in row.auto && row.auto.value === null && !r.allowRemovals) return null;
  return row.auto;
}

function setOverride(row: Row, ov: CellOverride | null): void {
  if (!review) return;
  if (ov === null) delete review.overrides[row.id];
  else review.overrides[row.id] = ov;
  renderReview();
  void replan();
}

let planTimer: ReturnType<typeof setTimeout> | undefined;
async function replan(): Promise<void> {
  const r = review;
  if (!r) return;
  const seq = ++r.seq;
  r.planError = null;
  if (planTimer) clearTimeout(planTimer);
  await new Promise((res) => (planTimer = setTimeout(res, 250)));
  if (seq !== r.seq) return;
  try {
    const p = await api.plan(r.buildSheet(), r.allowRemovals);
    if (seq !== r.seq || review !== r) return;
    r.plan = p;
  } catch (e) {
    if (seq !== r.seq || isAuthProblem(e)) return;
    r.plan = null;
    r.planError = errText(e);
  }
  renderReview();
}

function cellControls(r: Review, row: Row): HTMLElement {
  const eff = effective(r, row);
  if (row.kind === 'checkbox') {
    const state = eff === null || !('checked' in eff) ? 'skip' : eff.checked ? 'yes' : 'no';
    const btn = (key: 'yes' | 'no' | 'skip', text: string, ov: CellOverride) =>
      h('button', { class: `seg ${state === key ? 'on' : ''} seg-${key}`, 'aria-pressed': String(state === key), onclick: () => setOverride(row, ov) }, text);
    return h('div', { class: 'segs' }, btn('yes', '✓ Done', { checked: true }), btn('no', '✗ Not done', { checked: false }), btn('skip', 'Skip', { skip: true }));
  }
  const val = eff !== null && 'value' in eff && eff.value !== null ? String(eff.value) : '';
  const input = h('input', {
    type: 'number', inputmode: 'numeric', min: '0', max: '999', class: 'num', value: val, placeholder: eff === null ? 'Number' : 'blank',
    'aria-label': `Number for ${rowLabel(r, row.missionKey, row.dayIndex)}`,
    onchange: (ev: Event) => {
      const t = (ev.target as HTMLInputElement).value.trim();
      const n = Number(t);
      if (t === '') setOverride(row, { value: null });
      else if (Number.isInteger(n) && n >= 0 && n <= 999) setOverride(row, { value: n });
    },
  });
  const sugg = row.suggestion;
  return h('div', { class: 'segs' }, input,
    sugg !== undefined && eff === null ? h('button', { class: 'seg seg-yes', onclick: () => setOverride(row, { value: sugg }) }, `Use “${sugg}”`) : null,
    h('button', { class: `seg ${eff === null ? 'on' : ''}`, onclick: () => setOverride(row, { skip: true }) }, 'Skip'));
}

function rowEl(r: Review, row: Row): HTMLElement {
  const changed = r.overrides[row.id] !== undefined;
  return h('li', { class: `row ${row.needsReview && !changed ? 'attn' : ''}` },
    h('div', { class: 'row-head' },
      h('div', { class: 'row-title' }, rowLabel(r, row.missionKey, row.dayIndex)),
      h('div', { class: 'row-detected muted' }, row.detected, changed ? ' → changed by you' : ''),
    ),
    row.cropUrl ? h('img', { class: 'crop', src: row.cropUrl, alt: 'what was on the paper' }) : null,
    cellControls(r, row),
  );
}

function planEl(r: Review): HTMLElement {
  if (r.planError) return banner('error', `Could not check the website: ${r.planError}`);
  const p = r.plan;
  if (!p) return h('p', { class: 'muted' }, 'Checking the website…');
  const adds = p.plan.ops.filter((o) => !isRemoval(o));
  const dels = p.plan.ops.filter(isRemoval);
  return h('div', null,
    p.layoutMismatch ? banner('warn', 'The missions on the website changed since this sheet was printed. Check the plan carefully.') : null,
    p.plan.ops.length === 0 ? h('p', { class: 'big-text' }, '🎉 Nothing new — the website is already up to date.') : null,
    adds.length ? h('div', null, h('h3', null, `Will add (${adds.length})`), h('ul', { class: 'ops' }, adds.map((o) => h('li', { class: 'op-add' }, opText(o))))) : null,
    dels.length ? h('div', null, h('h3', { class: 'danger' }, `Will REMOVE (${dels.length})`), h('ul', { class: 'ops' }, dels.map((o) => h('li', { class: 'op-del' }, opText(o))))) : null,
    p.plan.skipped.length
      ? h('details', null, h('summary', null, `Skipped (${p.plan.skipped.length})`),
          h('ul', { class: 'ops' }, p.plan.skipped.map((s) => h('li', { class: 'muted' }, `${rowLabel(r, s.missionKey, s.dayIndex)} — ${s.reason}`))))
      : null,
  );
}

const isRemoval = (o: WriteOp): boolean => o.op === 'deleteDaily' || o.op === 'deleteWeekly' || (o.op === 'setNumber' && o.value === 0);
const opText = (o: WriteOp): string => `${o.label.replace(/ \[day (\d)\]$/, (_m, d: string) => ` · ${DAYS[Number(d)] ?? d}`)}${o.op === 'setNumber' ? ` = ${o.value}` : ''}`;

function renderReview(): void {
  const r = review;
  if (!r) return;
  const attn = r.rows.filter((x) => x.needsReview);
  const rest = r.rows.filter((x) => !x.needsReview);
  const ops = r.plan?.plan.ops ?? [];
  const submit = h('button', {
    class: 'primary huge', disabled: !r.plan || ops.length === 0,
    onclick: () => void submitReview(),
  }, ops.length ? `✅ Submit ${ops.length} change${ops.length === 1 ? '' : 's'} to site` : 'Nothing to submit');
  const removals = h('input', {
    type: 'checkbox', checked: r.allowRemovals,
    onchange: (ev: Event) => {
      r.allowRemovals = (ev.target as HTMLInputElement).checked;
      renderReview();
      void replan();
    },
  });
  clear(main,
    h('section', { class: 'card' },
      h('h2', null, `${childName(r.childId)} — ${weekLabel(r.weekStartJdn)}`),
      r.warnings.map((w) => banner('warn', w)),
      attn.length
        ? h('div', null, h('h3', null, `👀 Please check (${attn.length})`), h('p', { class: 'muted' }, 'The scanner wasn’t sure about these. Tap the right answer.'),
            h('ul', { class: 'rows' }, attn.map((x) => rowEl(r, x))))
        : h('p', { class: 'ok-text' }, '👍 Everything was read clearly.'),
      h('details', null, h('summary', null, `All ${rest.length} other boxes`), h('ul', { class: 'rows' }, rest.map((x) => rowEl(r, x)))),
    ),
    h('section', { class: 'card' },
      h('h2', null, 'What will change on the website'),
      planEl(r),
      h('label', { class: 'check' }, removals,
        h('span', null, 'Paper is the source of truth — also ', h('b', null, 'remove'), ' marks that are blank on paper (normally off)')),
    ),
    h('div', { class: 'sticky' }, submit),
  );
}

async function submitReview(): Promise<void> {
  const r = review;
  if (!r?.plan) return;
  const ops = r.plan.plan.ops;
  const dels = ops.filter(isRemoval).length;
  if (dels && !confirm(`This will REMOVE ${dels} mark${dels === 1 ? '' : 's'} from the website. Continue?`)) return;
  busy(`Saving ${ops.length} change${ops.length === 1 ? '' : 's'}…`);
  let res: ApplyResponse;
  try {
    res = await api.apply(r.buildSheet(), r.allowRemovals, ops);
  } catch (e) {
    if (isAuthProblem(e)) return;
    if (e instanceof ApiError && e.status === 409) {
      r.plan = null;
      renderReview();
      main.prepend(banner('warn', `${e.message}`));
      void replan();
      return;
    }
    renderReview();
    main.prepend(banner('error', `Saving failed: ${errText(e)}`));
    return;
  }
  showResult(r, res);
}

function showResult(r: Review, res: ApplyResponse): void {
  const ok = res.failed.length === 0 && res.unverified.length === 0;
  clear(main,
    h('section', { class: 'card' },
      h('h2', null, ok ? '🎉 All saved!' : 'Saved, with problems'),
      h('p', { class: 'big-text' }, `${res.done.length} change${res.done.length === 1 ? '' : 's'} sent for ${childName(r.childId)}.`),
      res.failed.length ? h('div', null, h('h3', { class: 'danger' }, `Failed (${res.failed.length})`), h('ul', { class: 'ops' }, res.failed.map((f) => h('li', null, `${opText(f.op)} — ${f.error}`)))) : null,
      res.unverified.length
        ? h('div', null, h('h3', { class: 'danger' }, `Not showing on the website yet (${res.unverified.length})`),
            h('p', { class: 'muted' }, 'The site said OK but these are not there when we re-checked. Try again later or mark them on the website.'),
            h('ul', { class: 'ops' }, res.unverified.map((o) => h('li', null, opText(o)))))
        : null,
      h('button', { class: 'primary huge', onclick: () => { review = null; selectTab('scan'); } }, '📷 Scan another sheet'),
    ),
  );
}

// ───────────────────────── Scan (custom sheet) ─────────────────────────

function showScan(): void {
  if (review?.source === 'paper') return renderReview();
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', multiple: true, class: 'hidden', id: 'cam' });
  const gallery = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden', id: 'gal' });
  const go = (ev: Event): void => {
    const files = [...((ev.target as HTMLInputElement).files ?? [])];
    if (files.length) void runScan(files);
  };
  camera.addEventListener('change', go);
  gallery.addEventListener('change', go);
  clear(main,
    h('section', { class: 'card' },
      h('h2', null, 'Scan a filled-in sheet'),
      h('p', null, 'Lay the sheet flat in good light. Get all four black corner squares in the photo.'),
      camera, gallery,
      h('label', { for: 'cam', class: 'primary huge filebtn' }, '📷 Take a photo'),
      h('label', { for: 'gal', class: 'secondary huge filebtn' }, '🖼️ Choose photos'),
      h('p', { class: 'muted' }, 'Two-page sheet? Pick both photos together.'),
    ),
  );
}

async function runScan(files: File[]): Promise<void> {
  const pages: ScanPageResult[] = [];
  const warnings: string[] = [];
  const layoutCache = new Map<string, Promise<Awaited<ReturnType<typeof api.layout>>>>();
  const resolve = (hash: string) => {
    let p = layoutCache.get(hash);
    if (!p) layoutCache.set(hash, (p = api.layout(hash)));
    return p;
  };
  try {
    for (let i = 0; i < files.length; i++) {
      busy(`Reading photo ${i + 1} of ${files.length}…`);
      await nextFrame();
      const rgba = await fileToRgba(files[i] as File);
      try {
        const page = await scanPage(rgba, resolve);
        pages.push(page);
        warnings.push(...page.warnings.map((w) => (files.length > 1 ? `Photo ${i + 1}: ${w}` : w)));
      } catch (e) {
        throw new Error(`${files.length > 1 ? `Photo ${i + 1}: ` : ''}${friendlyScanError(errText(e))}`);
      }
    }
    const first = pages[0];
    if (!first) throw new Error('No photo');
    const layout = first.layout;
    const missions = new Map(layout.missions.map((m) => [m.key, { section: m.section, name: m.name }]));

    const toRead = numberCropsToRead(pages);
    let numbers: NumberReading[] = [];
    if (toRead.length) {
      busy(`Reading ${toRead.length} handwritten number${toRead.length === 1 ? '' : 's'}…`);
      await nextFrame();
      const crops = toRead.map((c) => {
        const png = bytesToBase64(encodeGrayPng(c.crop));
        return c.dayIndex !== undefined ? { missionKey: c.missionKey, dayIndex: c.dayIndex, png } : { missionKey: c.missionKey, png };
      });
      try {
        numbers = (await api.readNumbers(crops, layout.missions.map((m) => ({ missionKey: m.key, name: m.name })))).readings;
      } catch (e) {
        if (isAuthProblem(e)) return;
        warnings.push(isQuota(e) ? `${errText(e)} Please type them in below.` : `Couldn’t read the numbers automatically (${errText(e)}). Please type them in below.`);
      }
    }

    const base = toScannedSheet(pages, numbers, { allowRemovals: true });
    const rows: Row[] = base.outcomes.map((o) => {
      const row: Row = {
        id: o.id, kind: o.kind, missionKey: o.missionKey, cropUrl: grayToDataUrl(o.crop), fillRatio: o.fillRatio,
        needsReview: o.decision === 'review' || o.decision === 'unread' || o.decision === 'low-confidence',
        detected: describeOutcome(o.decision, o.value, o.confidence),
        auto: o.cell === null ? null : 'checked' in o.cell ? { checked: o.cell.checked } : { value: o.cell.value },
      };
      if (o.dayIndex !== undefined) row.dayIndex = o.dayIndex;
      if (o.decision === 'low-confidence' && typeof o.value === 'number') row.suggestion = o.value;
      return row;
    });
    review = {
      source: 'paper', childId: first.qr.c, weekStartJdn: first.qr.w, rows, overrides: {}, allowRemovals: false, missions, warnings,
      buildSheet() {
        return toScannedSheet(pages, numbers, { allowRemovals: this.allowRemovals, overrides: this.overrides }).sheet;
      },
      plan: null, planError: null, seq: 0,
    };
    renderReview();
    void replan();
  } catch (e) {
    if (isAuthProblem(e)) return;
    showScan();
    main.prepend(banner('error', errText(e)));
  }
}

function friendlyScanError(msg: string): string {
  if (/fiducial|corner/i.test(msg)) return `Couldn’t find the 4 corner squares. ${msg.includes('—') ? msg.slice(msg.indexOf('—') + 1).trim() : 'Make sure the whole sheet is in the photo.'}`;
  if (/^unknown layout/i.test(msg)) return 'This sheet wasn’t printed from this app (or its layout was lost). Print a new one from the Print tab.';
  return msg;
}

function describeOutcome(decision: string, value?: number | null, confidence?: number): string {
  const conf = confidence !== undefined ? ` (${Math.round(confidence * 100)}% sure)` : '';
  switch (decision) {
    case 'checked': return 'Marked ✓';
    case 'empty': return 'Empty';
    case 'review': return 'Not sure if marked';
    case 'blank': return 'Blank';
    case 'number': return `Read “${value ?? ''}”${conf}`;
    case 'low-confidence': return `Maybe “${value ?? '?'}”${conf}`;
    default: return 'Couldn’t read the number';
  }
}

// ───────────────────────── Official sheet (AI fallback) ─────────────────────────

function showOfficial(): void {
  if (review?.source === 'official') return renderReview();
  const child = childSelect('child', false);
  const week = weekSelect('week');
  const file = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden', id: 'off' });
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    if (f) void runOfficial(f, Number(child.value), Number(week.value));
  });
  clear(main,
    h('section', { class: 'card' },
      h('h2', null, 'Official tzivoshashem.com sheet'),
      h('p', null, 'Use this for the site’s own printed “Mission Report”. The whole photo is read by AI, so please double-check the result.'),
      h('label', null, 'Whose sheet', child),
      h('label', null, 'Which week', week),
      file,
      h('label', { for: 'off', class: 'primary huge filebtn' }, '📷 Photo of the sheet'),
    ),
  );
}

async function runOfficial(file: File, childId: number, week: Jdn): Promise<void> {
  busy('Reading the sheet… (this can take up to a minute)');
  try {
    // ≤ 1600 px: the server refuses > 2000 px / 1.5 MB (the model downsizes larger images anyway).
    const image = await fileToJpegBase64(file, 1600, 0.82);
    const res = await api.scanOfficial({ childId, week, mediaType: 'image/jpeg', image, allowRemovals: true });
    const missions = new Map(res.missions.map((m) => [m.key, { section: m.section, name: m.name }]));
    const rows: Row[] = [];
    const addRow = (c: { missionKey: string; dayIndex?: number }, kind: 'checkbox' | 'number', auto: Row['auto'], needsReview: boolean, detected: string): void => {
      const row: Row = { id: cellId(c.missionKey, c.dayIndex), kind, missionKey: c.missionKey, detected, needsReview, auto };
      if (c.dayIndex !== undefined) row.dayIndex = c.dayIndex;
      rows.push(row);
    };
    for (const it of res.review) addRow(it, it.kind, null, true, it.kind === 'checkbox' ? 'Not sure if marked' : 'Couldn’t read the number');
    for (const c of res.sheet.cells) {
      const conf = c.confidence !== undefined ? ` (${Math.round(c.confidence * 100)}% sure)` : '';
      const low = (c.confidence ?? 1) < 0.7;
      if ('checked' in c) addRow(c, 'checkbox', { checked: c.checked }, low, `${c.checked ? 'Marked ✓' : 'Empty'}${conf}`);
      else addRow(c, 'number', { value: c.value }, low, c.value === null ? 'Blank' : `Read “${c.value}”${conf}`);
    }
    const baseCells = res.sheet.cells;
    review = {
      source: 'official', childId, weekStartJdn: res.weekStartJdn, rows, overrides: {}, allowRemovals: false, missions,
      warnings: ['Read by AI from the official sheet — check the plan before submitting.'],
      buildSheet() {
        const out = new Map<string, ScannedCell>();
        for (const c of baseCells) {
          if ('value' in c && c.value === null && !this.allowRemovals) continue;
          out.set(cellId(c.missionKey, 'dayIndex' in c ? c.dayIndex : undefined), c);
        }
        for (const [id, ov] of Object.entries(this.overrides)) {
          const row = rows.find((x) => x.id === id);
          if (!row) continue;
          if ('skip' in ov) { out.delete(id); continue; }
          const cell: ScannedCell = 'checked' in ov
            ? (row.dayIndex !== undefined ? { missionKey: row.missionKey, dayIndex: row.dayIndex, checked: ov.checked, confidence: 1 } : { missionKey: row.missionKey, checked: ov.checked, confidence: 1 })
            : (row.dayIndex !== undefined ? { missionKey: row.missionKey, dayIndex: row.dayIndex, value: ov.value, confidence: 1 } : { missionKey: row.missionKey, value: ov.value, confidence: 1 });
          out.set(id, cell);
        }
        return { ...res.sheet, cells: [...out.values()] };
      },
      plan: null, planError: null, seq: 0,
    };
    renderReview();
    void replan();
  } catch (e) {
    if (isAuthProblem(e)) return;
    showOfficial();
    main.prepend(banner('error', errText(e)));
  }
}

// ───────────────────────── Sign in / connect / settings ─────────────────────────

const PRIVACY = 'Your Tzivos Hashem password is encrypted before it is stored and is only used to sign in to tzivoshashem.com when you print or sync. You can remove it at any time in Settings → Disconnect.';

function chrome(signedIn: boolean, connected: boolean): void {
  settingsBtn.hidden = !signedIn;
  tabsNav.hidden = !connected;
  if (!connected) for (const b of document.querySelectorAll<HTMLButtonElement>('nav.tabs button')) b.setAttribute('aria-selected', 'false');
}

function showSignIn(message?: { kind: 'error' | 'info'; text: string }): void {
  me = null;
  review = null;
  chrome(false, false);
  const email = h('input', { type: 'email', name: 'email', class: 'text', autocomplete: 'email', inputmode: 'email', required: true, placeholder: 'you@example.com', id: 'email' });
  const form = h('form', { class: 'card', novalidate: true },
    h('h2', null, 'Sign in'),
    h('p', null, 'Use the email address you use as your username on tzivoshashem.com. We’ll email you a sign-in link — no password needed.'),
    message ? banner(message.kind, message.text) : null,
    h('label', { for: 'email' }, 'Email address', email),
    h('button', { class: 'primary huge', type: 'submit' }, '✉️ Email me a sign-in link'),
  );
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const addr = email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
      showSignIn({ kind: 'error', text: 'Please enter a valid email address.' });
      return;
    }
    void (async () => {
      busy('Sending…');
      try {
        await api.requestLink(addr);
        showCheckInbox(addr);
      } catch (e) {
        showSignIn({ kind: 'error', text: errText(e) });
      }
    })();
  });
  clear(main, form, aboutCard());
  email.focus();
}

function showCheckInbox(addr: string): void {
  clear(main,
    h('section', { class: 'card center' },
      h('div', { class: 'big-icon', 'aria-hidden': 'true' }, '📬'),
      h('h2', null, 'Check your inbox'),
      h('p', null, 'We sent a sign-in link to ', h('b', null, addr), '.'),
      h('p', { class: 'muted' }, 'Open it on this phone. The link works once and expires in 10 minutes. Nothing there? Check spam, or try again.'),
      h('button', { class: 'secondary huge', type: 'button', onclick: () => showSignIn() }, 'Use a different email'),
    ),
  );
}

function aboutCard(): HTMLElement {
  return h('section', { class: 'card' },
    h('h3', null, 'What is this?'),
    h('p', null, 'Print your children’s weekly Tzivos Hashem missions as a paper sheet. After the week, take a photo — the app reads the boxes and updates tzivoshashem.com for you, after you check it.'),
  );
}

function showConnect(reason?: string): void {
  if (!me) return showSignIn();
  const account = me;
  review = null;
  chrome(true, false);
  const pw = h('input', { type: 'password', name: 'password', class: 'text', autocomplete: 'current-password', required: true, id: 'th-pw' });
  const form = h('form', { class: 'card' },
    h('h2', null, 'Connect Tzivos Hashem'),
    reason ? banner('warn', reason) : null,
    h('p', null, 'To print sheets and save marks, this app signs in to tzivoshashem.com for you.'),
    h('label', null, 'Tzivos Hashem username', h('input', { type: 'email', class: 'text', value: account.email, readonly: true, autocomplete: 'username', 'aria-readonly': 'true' })),
    h('p', { class: 'muted' }, 'Your username there must be this email address. To use another one, sign out and sign in with that email.'),
    h('label', { for: 'th-pw' }, 'Tzivos Hashem password', pw),
    h('button', { class: 'primary huge', type: 'submit' }, '🔗 Connect'),
    h('div', { class: 'privacy' }, h('b', null, '🔒 Privacy: '), PRIVACY, ' Nothing about your children is stored by this app.'),
  );
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!pw.value) return;
    const password = pw.value;
    pw.value = '';
    void (async () => {
      busy('Checking with tzivoshashem.com…');
      try {
        await api.connect(password);
        account.connected = true;
        await enterApp();
      } catch (e) {
        showConnect(errText(e));
      }
    })();
  });
  clear(main, form);
}

function showSettings(): void {
  if (!me) return showSignIn();
  const account = me;
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.tabs button')) b.setAttribute('aria-selected', 'false');
  const confirmBox = h('input', { type: 'text', class: 'text', autocomplete: 'off', placeholder: 'DELETE', 'aria-label': 'Type DELETE to confirm', id: 'del-confirm' });
  const run = (label: string, fn: () => Promise<void>) => () =>
    void (async () => {
      busy(label);
      try {
        await fn();
      } catch (e) {
        showSettings();
        main.prepend(banner('error', errText(e)));
      }
    })();
  clear(main,
    h('section', { class: 'card' },
      h('h2', null, 'Settings'),
      h('p', null, 'Signed in as ', h('b', null, account.email)),
      h('p', { class: 'muted' }, `AI reads today: ${account.ai.usedToday} of ${account.ai.dailyLimit}.`),
      h('button', { class: 'secondary huge', type: 'button', onclick: run('Signing out…', async () => { await api.signOut(); showSignIn({ kind: 'info', text: 'You are signed out.' }); }) }, 'Sign out'),
    ),
    h('section', { class: 'card' },
      h('h2', null, 'Tzivos Hashem'),
      account.connected
        ? h('div', null,
            h('p', null, '✅ Connected as ', h('b', null, account.email), '.'),
            h('p', { class: 'muted' }, PRIVACY),
            h('button', { class: 'secondary huge', type: 'button', onclick: run('Disconnecting…', async () => { await api.disconnect(); account.connected = false; showConnect('Disconnected. Your saved password was deleted.'); }) }, 'Disconnect Tzivos Hashem'),
            h('p', { class: 'muted' }, 'Disconnecting deletes your saved password. Your account stays.'))
        : h('div', null, h('p', null, 'Not connected.'), h('button', { class: 'primary huge', type: 'button', onclick: () => showConnect() }, '🔗 Connect')),
    ),
    h('section', { class: 'card danger-zone' },
      h('h2', null, 'Delete my account'),
      h('p', null, 'Deletes your account, your saved Tzivos Hashem password and your usage counters from this app. Nothing changes on tzivoshashem.com.'),
      h('label', { for: 'del-confirm' }, 'Type DELETE to confirm', confirmBox),
      h('button', {
        class: 'danger-btn huge', type: 'button',
        onclick: () => {
          if (confirmBox.value.trim() !== 'DELETE') {
            confirmBox.focus();
            return;
          }
          run('Deleting…', async () => { await api.deleteAccount(); showSignIn({ kind: 'info', text: 'Your account was deleted.' }); })();
        },
      }, 'Delete my account'),
    ),
    account.connected ? h('button', { class: 'secondary huge', type: 'button', onclick: () => selectTab('print') }, '← Back') : null,
  );
}

async function enterApp(): Promise<void> {
  chrome(true, true);
  busy('Loading your children…');
  try {
    const res = await api.children();
    children = res.children;
    currentWeekJdn = res.currentWeekJdn;
  } catch (e) {
    if (isAuthProblem(e)) return;
    clear(main, banner('error', `Couldn’t load your children: ${errText(e)}`), h('button', { class: 'secondary huge', type: 'button', onclick: () => void enterApp() }, 'Try again'));
    return;
  }
  selectTab(location.hash === '#scan' ? 'scan' : location.hash === '#official' ? 'official' : 'print');
}

// ───────────────────────── boot ─────────────────────────

async function boot(): Promise<void> {
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.tabs button')) {
    b.addEventListener('click', () => selectTab((b.dataset['tab'] ?? 'print') as Tab));
  }
  settingsBtn.addEventListener('click', () => showSettings());
  setAuthProblemHandler((e) => {
    if (e.status === 401) showSignIn({ kind: 'info', text: 'Please sign in again.' });
    else {
      if (me) me.connected = false;
      showConnect(e.message);
    }
  });
  const params = new URLSearchParams(location.search);
  const failed = params.get('signin') === 'failed' || params.has('error');
  if (params.toString()) history.replaceState(null, '', location.pathname + location.hash);
  try {
    me = await api.me();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      showSignIn(failed ? { kind: 'error', text: 'That sign-in link didn’t work (it may have expired or been used already). Request a new one.' } : undefined);
    } else clear(main, banner('error', `Couldn’t reach the app: ${errText(e)}`));
    return;
  }
  if (!me.connected) showConnect();
  else await enterApp();
}

void boot();

/**
 * SheetLayout + MissionWeek → one printable HTML document (Letter, mm-exact absolute positioning).
 *
 * PURE: no Node APIs — the Cloudflare Worker uses this too. Fonts come in via `opts.fontCss`.
 */
import QRCode from 'qrcode';
import { HDate, Locale, gematriya } from '@hebcal/core';
import {
  ARUCO_4X4_50,
  FIDUCIAL_IDS,
  FIDUCIAL_QUIET_MM,
  encodeQrPayload,
  fiducialRect,
  type LayoutCell,
  type Rect,
  type SheetLayout,
} from '@th/core/layout';
import { dateFromJdn } from '@th/core/jdn';
import type { Jdn, Mission, MissionWeek } from '@th/core/types';
import { GEOM, planSheet, type Decoration } from './layout.js';

export interface SheetInput {
  week: MissionWeek;
  child: { first: string; last: string; firstHe?: string; lastHe?: string };
  layout: SheetLayout;
}

// ───────────────────────── small helpers ─────────────────────────

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const mm = (n: number): string => `${Math.round(n * 1000) / 1000}mm`;
const pos = (r: Rect): string => `left:${mm(r.x)};top:${mm(r.y)};width:${mm(r.w)};height:${mm(r.h)}`;

/** Bidi-isolated text; direction auto-detected from the first strong character. */
const bidi = (s: string): string => `<bdi dir="auto">${esc(s)}</bdi>`;

export const DAY_NAMES_EN = ['Fri', 'Shabbos', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu'] as const;
export const DAY_LETTERS_HE = ['ו׳', 'ש״ק', 'א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳'] as const;
/** Compact English day names for the narrow per-column day header. */
export const DAY_ABBR_EN = ['Fri', 'Shab', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu'] as const;

/** Hebrew day of month only, like כ״ד. */
export function hebrewDayOfMonth(jdn: Jdn): string {
  const d = dateFromJdn(jdn);
  return gematriya(new HDate(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).getDate());
}

/** Hebrew date like כ״ד כסלו (no year, no niqqud). */
export function hebrewDate(jdn: Jdn): string {
  const d = dateFromJdn(jdn);
  const hd = new HDate(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  return `${gematriya(hd.getDate())} ${Locale.gettext(hd.getMonthName(), 'he-x-NoNikud')}`;
}

function gregorianShort(jdn: Jdn): string {
  const d = dateFromJdn(jdn);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getUTCMonth()] ?? ''} ${d.getUTCDate()}`;
}

/** Section accent colours (cycled by section index). Dark enough for text, tinted for bands. */
const ACCENTS = ['#2563eb', '#16a34a', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#dc2626', '#4d7c0f', '#9333ea', '#0d9488', '#c2410c', '#1d4ed8', '#be185d'];
const accent = (i: number): string => ACCENTS[((i % ACCENTS.length) + ACCENTS.length) % ACCENTS.length] ?? '#2563eb';

const STAR_SVG =
  '<svg class="star" viewBox="0 0 24 24" aria-label="mandatory"><path d="M12 1.8l3.1 6.6 7.2.9-5.3 5 1.4 7.1L12 17.9l-6.4 3.5L7 14.3l-5.3-5 7.2-.9z" fill="#facc15" stroke="#92400e" stroke-width="1.6" stroke-linejoin="round"/></svg>';

const X_ICON =
  '<svg viewBox="0 0 10 10" style="width:3mm;height:3mm;vertical-align:-0.5mm"><path d="M2 2L8 8M8 2L2 8" stroke="#111827" stroke-width="1.6" stroke-linecap="round"/></svg>';

const CROSS_SVG =
  '<svg viewBox="0 0 10 10" preserveAspectRatio="none"><path d="M2 2L8 8M8 2L2 8" stroke="#9ca3af" stroke-width="0.9" stroke-linecap="round"/></svg>';

/** Fiducial `id` as a 6×6-module SVG (black border, 1 = white data bit). */
export function arucoSvg(id: number): string {
  const bits = ARUCO_4X4_50[id];
  if (!bits) throw new RangeError(`no ArUco pattern for id ${id}`);
  let white = '';
  bits.forEach((row, r) =>
    row.forEach((b, c) => {
      if (b === 1) white += `<rect x="${c + 1}" y="${r + 1}" width="1" height="1"/>`;
    }),
  );
  return `<svg viewBox="0 0 6 6" shape-rendering="crispEdges" width="100%" height="100%"><rect width="6" height="6" fill="#000"/><g fill="#fff">${white}</g></svg>`;
}

/** Shrink long labels so they stay on one line (heuristic, mm). */
function fitFont(text: string, widthMm: number, maxMm: number, minMm: number): number {
  const avgCharEm = /[֐-׿]/.test(text) ? 0.52 : 0.56;
  const need = text.length * avgCharEm;
  const size = need > 0 ? widthMm / need : maxMm;
  return Math.max(minMm, Math.min(maxMm, Math.round(size * 100) / 100));
}

// ───────────────────────── CSS ─────────────────────────

const CSS = `
@page { size: letter; margin: 0 }
* { box-sizing: border-box }
html, body { margin: 0; padding: 0; background: #fff }
body { font-family: 'Noto Sans Hebrew', 'Noto Sans', sans-serif; color: #1f2937;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
bdi { unicode-bidi: isolate }
.page { position: relative; width: 215.9mm; height: 279.4mm; overflow: hidden; background: #fff;
  break-after: page; page-break-after: always; }
.page:last-child { break-after: auto; page-break-after: auto }
@media screen { body { background: #e5e7eb } .page { margin: 6mm auto; box-shadow: 0 1mm 4mm rgba(0,0,0,.25) } }
.a { position: absolute }
.fid svg, .qr svg { display: block; width: 100%; height: 100% }
.box { background: #fff; border: 0.4mm solid #8b8f96; border-radius: 0.7mm }
.comb { background: #fff; border: 0.4mm solid #8b8f96; border-radius: 0.7mm }
.comb .div { position: absolute; top: 25%; bottom: 0; width: 0; border-left: 0.3mm solid #b0b4ba }
.na { background: #e5e7eb; border: 0.3mm solid #d1d5db; border-radius: 0.7mm }
.na svg { display: block; width: 100%; height: 100% }
.hdr-org { font-size: 2.6mm; letter-spacing: 0.5mm; font-weight: 700; color: #1d4ed8; text-transform: uppercase }
.hdr-name { font-weight: 700; line-height: 1.1; color: #111827; white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis; text-align: left; unicode-bidi: isolate }
.hdr-week { font-size: 3.3mm; color: #374151; white-space: nowrap }
.hdr-week b { color: #111827 }
.pg { font-size: 2.6mm; color: #6b7280; text-align: right; white-space: nowrap }
.sec { border-radius: 1.2mm; display: flex; align-items: center; padding: 0 2.5mm; font-weight: 700;
  font-size: 3.4mm; white-space: nowrap; overflow: hidden }
.sec .cont { font-weight: 400; font-size: 2.6mm; margin-left: 2mm; opacity: .8 }
.dh-col { text-align: center; display: flex; flex-direction: column; justify-content: flex-end; align-items: center;
  line-height: 1.08; border-radius: 1mm; padding-bottom: 0.6mm; white-space: nowrap }
.dh-col .en { font-size: 2.3mm; font-weight: 700; color: #111827 }
.dh-col .he { font-size: 2.4mm; font-weight: 700; color: #1d4ed8 }
.dh-col .hd { font-size: 2.2mm; color: #4b5563 }
.dh-col.shabbos { background: #eef2ff }
.dh-hint { display: flex; align-items: flex-end; font-size: 2.3mm; line-height: 1.2; color: #6b7280; padding: 0 1mm 1mm 1mm }
.stripe { background: #f6f7f9; border-radius: 1mm }
.lbl { display: flex; flex-direction: column; justify-content: center; padding-left: 1.5mm; overflow: hidden }
.lbl .nm { font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #111827; line-height: 1.2 }
.lbl .ds { font-size: 2.3mm; color: #6b7280; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.25 }
.lbl .quota { font-size: 2.5mm; color: #1d4ed8; font-weight: 700; line-height: 1.25 }
.star { width: 3.4mm; height: 3.4mm; vertical-align: -0.5mm; margin-right: 0.8mm }
.cap { text-align: center; font-size: 2.5mm; line-height: 1.15; color: #374151; white-space: nowrap }
.cap b { color: #111827 }
.foot { font-size: 2.5mm; color: #6b7280; text-align: center; line-height: 1.4 }
.foot b { color: #374151 }
`;

// ───────────────────────── rendering ─────────────────────────

function renderCell(c: LayoutCell): string {
  if (c.kind === 'checkbox') return `<div class="a box" style="${pos(c.rect)}"></div>`;
  const divs = c.digitRects
    .slice(1)
    .map((d) => `<div class="div" style="left:${mm(d.x - c.rect.x - 0.15)}"></div>`)
    .join('');
  return `<div class="a comb" style="${pos(c.rect)}">${divs}</div>`;
}

function missionLabel(m: Mission, r: Rect, opts: { showDesc: boolean; maxFont: number; afterName?: string }): string {
  const star = m.mandatory ? STAR_SVG : '';
  const textW = r.w - 2 - (m.mandatory ? 4.5 : 0);
  const fs = fitFont(m.name, textW, opts.maxFont, 2.5);
  let extra = '';
  if (m.kind === 'weeklyNumber' && m.quota) {
    const unit = m.quota.unit === 'minutes' ? 'minutes' : 'kapitelach';
    extra = `<div class="quota">My goal: ${esc(String(m.quota.amount))} ${unit}</div>`;
  } else if (opts.showDesc && m.description.trim() !== '') {
    extra = `<div class="ds">${bidi(m.description.trim())}</div>`;
  }
  return `<div class="a lbl" style="${pos(r)}"><div class="nm" style="font-size:${mm(fs)}">${star}${bidi(m.name)}${opts.afterName ?? ''}</div>${extra}</div>`;
}

function renderDecoration(d: Decoration, week: MissionWeek, byKey: Map<string, Mission>): string {
  switch (d.t) {
    case 'dayHeader': {
      const hint = `<div class="a dh-hint" style="${pos(d.labelRect)}">Did it? Mark the box with a big ${X_ICON}</div>`;
      const cols = d.cols
        .map((c) => {
          const jdn = week.weekStartJdn + c.dayIndex;
          const cls = c.dayIndex === 1 ? 'dh-col shabbos' : 'dh-col';
          return `<div class="a ${cls}" style="${pos(c.rect)}"><span class="en">${DAY_ABBR_EN[c.dayIndex] ?? ''}</span><span class="he" dir="rtl">${esc(DAY_LETTERS_HE[c.dayIndex] ?? '')}</span><span class="hd" dir="rtl">${esc(hebrewDayOfMonth(jdn))}</span></div>`;
        })
        .join('');
      return hint + cols;
    }
    case 'section': {
      const color = accent(d.sectionIndex);
      const cont = d.continued ? '<span class="cont">(continued)</span>' : '';
      return `<div class="a sec" style="${pos(d.rect)};background:${color}1f;border-left:1.6mm solid ${color};color:${color}">${bidi(d.title)}${cont}</div>`;
    }
    case 'dailyRow': {
      const m = byKey.get(d.missionKey);
      if (!m) return '';
      const stripe = d.stripe % 2 === 1 ? `<div class="a stripe" style="${pos(d.rect)}"></div>` : '';
      const na = d.unavailable.map((u) => `<div class="a na" style="${pos(u.rect)}">${CROSS_SVG}</div>`).join('');
      return stripe + missionLabel(m, d.labelRect, { showDesc: true, maxFont: 3.3 }) + na;
    }
    case 'dailyNumber': {
      const m = byKey.get(d.missionKey);
      if (!m) return '';
      const caps = d.captions
        .map((c) => {
          const jdn = week.weekStartJdn + c.dayIndex;
          return `<div class="a cap" style="${pos(c.rect)}"><b>${DAY_NAMES_EN[c.dayIndex] ?? ''}</b> <bdi dir="rtl">${esc(hebrewDate(jdn))}</bdi></div>`;
        })
        .join('');
      const na = d.unavailable.map((u) => `<div class="a na" style="${pos(u.rect)}">${CROSS_SVG}</div>`).join('');
      const afterName = '<span style="font-weight:400;font-size:2.5mm;color:#6b7280;margin-left:2.5mm">write how many each day, one digit per box</span>';
      const label = missionLabel(m, d.labelRect, { showDesc: false, maxFont: 3.6, afterName });
      return label + caps + na;
    }
    case 'weeklyItem': {
      const m = byKey.get(d.missionKey);
      if (!m) return '';
      const stripe = d.stripe % 2 === 1 ? `<div class="a stripe" style="${pos(d.rect)}"></div>` : '';
      return stripe + missionLabel(m, d.labelRect, { showDesc: true, maxFont: 3.4 });
    }
  }
}

function weekLine(week: MissionWeek): string {
  const parsha = week.parsha ? `<b>Parshas ${bidi(week.parsha)}</b> · ` : '';
  const start = week.weekStartJdn;
  const end = start + 6;
  const greg = `${gregorianShort(start)} – ${gregorianShort(end)}`;
  const heb = `<bdi dir="rtl">${esc(hebrewDate(start))} – ${esc(hebrewDate(end))}</bdi>`;
  return `${parsha}${greg} · ${heb}`;
}

async function renderPage(sheet: SheetInput, pageIndex: number, decorations: Decoration[], byKey: Map<string, Mission>): Promise<string> {
  const { week, child, layout } = sheet;
  const parts: string[] = [];

  // Fiducials.
  FIDUCIAL_IDS.forEach((id) => {
    parts.push(`<div class="a fid" style="${pos(fiducialRect(id, layout.page))}">${arucoSvg(id)}</div>`);
  });

  // QR.
  const payload = encodeQrPayload(
    layout.pages > 1
      ? { v: 1, c: week.childId, w: week.weekStartJdn, h: layout.layoutHash, p: pageIndex }
      : { v: 1, c: week.childId, w: week.weekStartJdn, h: layout.layoutHash },
  );
  const qrSvg = await QRCode.toString(payload, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#000000', light: '#ffffff' } });
  parts.push(`<div class="a qr" style="${pos(layout.qrRect)}">${qrSvg}</div>`);

  // Header (between the top-left fiducial and the QR).
  const hx = 27;
  const hw = fiducialRect(5, layout.page).x - FIDUCIAL_QUIET_MM - hx;
  const he = [child.firstHe, child.lastHe].filter((s): s is string => !!s && s.trim() !== '').join(' ');
  // Hebrew name only (English as fallback). Shrink to fit, then clip with an ellipsis so it can never
  // run into the QR code: the box is exactly as wide as the gap and overflow is hidden.
  const nameText = he || `${child.first} ${child.last}`.trim();
  const nameFs = fitFont(nameText, hw, 7.2, 4.5);
  const nameDir = /[\u0590-\u05FF]/.test(nameText) ? 'rtl' : 'ltr';
  parts.push(`<div class="a hdr-org" style="left:${mm(hx)};top:${mm(8.5)};width:${mm(hw)}">Tzivos Hashem · My Mission Report</div>`);
  parts.push(`<div class="a hdr-name" dir="${nameDir}" style="left:${mm(hx)};top:${mm(12.5)};width:${mm(hw)};font-size:${mm(nameFs)}">${esc(nameText)}</div>`);
  parts.push(`<div class="a hdr-week" style="left:${mm(hx)};top:${mm(22)};width:${mm(hw)}">${weekLine(week)}</div>`);
  if (layout.pages > 1) {
    parts.push(`<div class="a pg" style="left:${mm(hx)};top:${mm(28.5)};width:${mm(hw)}">Page ${pageIndex + 1} of ${layout.pages}</div>`);
  }

  // Decorations, then answer cells on top.
  for (const d of decorations) if (d.page === pageIndex) parts.push(renderDecoration(d, week, byKey));
  for (const c of layout.cells) if (c.page === pageIndex) parts.push(renderCell(c));

  // Footer between the bottom fiducials, split around the bottom-middle one.
  const fy = layout.page.h - 8 - 14 + 1;
  const fx = 28;
  const mid = fiducialRect(4, layout.page);
  const leftW = mid.x - FIDUCIAL_QUIET_MM - fx;
  const rightX = mid.x + mid.w + FIDUCIAL_QUIET_MM;
  const rightW = layout.page.w - fx - rightX;
  parts.push(
    `<div class="a foot" style="left:${mm(fx)};top:${mm(fy)};width:${mm(leftW)}">` +
      `Use a dark pencil or pen. Mark inside the boxes only.<br>Keep the black squares and the QR code clean.</div>`,
  );
  parts.push(
    `<div class="a foot" style="left:${mm(rightX)};top:${mm(fy)};width:${mm(rightW)}">` +
      `<b>${STAR_SVG} = mandatory mission</b> · grey box = not today<br><span style="color:#9ca3af">${esc(layout.layoutHash.slice(0, 8))}</span></div>`,
  );

  return `<section class="page">${parts.join('\n')}</section>`;
}

/** One HTML document containing every page of every sheet, in order. */
export async function renderSheetsHtml(sheets: SheetInput[], opts: { fontCss?: string; title?: string } = {}): Promise<string> {
  const pages: string[] = [];
  for (const sheet of sheets) {
    const plan = planSheet(sheet.week);
    if (plan.pages !== sheet.layout.pages || plan.cells.length !== sheet.layout.cells.length) {
      throw new Error(`layout ${sheet.layout.layoutHash} does not match the week's shape (child ${sheet.week.childId})`);
    }
    const byKey = new Map(sheet.week.missions.map((m) => [m.key, m] as const));
    for (let p = 0; p < sheet.layout.pages; p++) pages.push(await renderPage(sheet, p, plan.decorations, byKey));
  }
  const title = esc(opts.title ?? 'Tzivos Hashem mission sheets');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>${opts.fontCss ?? ''}
${CSS}</style></head>
<body>
${pages.join('\n')}
</body></html>`;
}

/** Re-exported so callers can reuse the page geometry constants. */
export { GEOM };

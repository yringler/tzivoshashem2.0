/**
 * Self-contained HTML review report (crops inlined as data: PNG URLs). Portable.
 * Contains only scan data and plan ops — never credentials, cookies, or raw site HTML.
 */
import type { SyncPlan, WriteOp } from '../core/types.js';
import { grayPngDataUrl } from './png.js';
import type { CellOutcome, ReviewItem } from './toSheet.js';

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

const DAYS = ['Fri', 'Shabbos', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu'];

export interface ReviewReportInput {
  title?: string;
  /** e.g. child name + week label (already non-secret). */
  subtitle?: string;
  outcomes?: CellOutcome[];
  /** Extra review items without an outcome row (official-sheet fallback). */
  review?: ReviewItem[];
  missions?: { key: string; section: string; name: string }[];
  plan?: SyncPlan;
  /** After applying: ops that did not persist. */
  unverified?: WriteOp[];
  failed?: { op: WriteOp; error: string }[];
  warnings?: string[];
  allowRemovals?: boolean;
}

const decisionClass: Record<string, string> = {
  checked: 'ok', number: 'ok', empty: 'muted', blank: 'muted', review: 'warn', unread: 'warn', 'low-confidence': 'warn',
};

export function renderReviewHtml(input: ReviewReportInput): string {
  const names = new Map((input.missions ?? []).map((m) => [m.key, `${m.section} / ${m.name}`]));
  const label = (key: string, day?: number): string => `${names.get(key) ?? key}${day !== undefined ? ` — ${DAYS[day] ?? `day ${day}`}` : ''}`;
  const parts: string[] = [];
  parts.push(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(input.title ?? 'Scan review')}</title><style>
body{font:15px/1.4 system-ui,sans-serif;margin:16px;color:#222}h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:24px 0 8px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;vertical-align:middle}
img.crop{image-rendering:pixelated;max-height:72px;max-width:220px;border:1px solid #ccc;background:#fff}
.ok{color:#176d2c;font-weight:600}.warn{color:#a15c00;font-weight:600}.muted{color:#777}.del{color:#b00020}
.pill{display:inline-block;border-radius:10px;padding:1px 8px;background:#eee;font-size:13px}
</style></head><body>`);
  parts.push(`<h1>${esc(input.title ?? 'Scan review')}</h1>`);
  if (input.subtitle) parts.push(`<p>${esc(input.subtitle)}</p>`);
  if (input.allowRemovals !== undefined) {
    parts.push(`<p>Policy: <span class="pill">${input.allowRemovals ? 'paper is source of truth (removals allowed)' : 'additive only'}</span></p>`);
  }
  if (input.warnings?.length) parts.push(`<ul>${input.warnings.map((w) => `<li class="warn">${esc(w)}</li>`).join('')}</ul>`);

  if (input.plan) {
    const p = input.plan;
    parts.push(`<h2>Plan: ${p.ops.length} write${p.ops.length === 1 ? '' : 's'}${p.layoutMismatch ? ' <span class="warn">(layout changed since printing!)</span>' : ''}</h2>`);
    if (p.ops.length) {
      parts.push('<table><tr><th>Op</th><th>Item</th><th>Value</th></tr>');
      for (const op of p.ops) {
        const del = op.op.startsWith('delete') || (op.op === 'setNumber' && op.value === 0);
        parts.push(`<tr><td class="${del ? 'del' : 'ok'}">${esc(op.op)}</td><td>${esc(op.label)}</td><td>${op.op === 'setNumber' ? op.value : ''}</td></tr>`);
      }
      parts.push('</table>');
    }
    if (p.skipped.length) {
      parts.push(`<h2>Skipped (${p.skipped.length})</h2><table><tr><th>Item</th><th>Reason</th></tr>`);
      for (const s of p.skipped) parts.push(`<tr><td>${esc(label(s.missionKey, s.dayIndex))}</td><td class="muted">${esc(s.reason)}</td></tr>`);
      parts.push('</table>');
    }
  }
  if (input.failed?.length) {
    parts.push(`<h2 class="del">Failed writes (${input.failed.length})</h2><ul>${input.failed.map((f) => `<li>${esc(f.op.label)}: ${esc(f.error)}</li>`).join('')}</ul>`);
  }
  if (input.unverified?.length) {
    parts.push(`<h2 class="warn">Not verified after writing (${input.unverified.length})</h2><ul>${input.unverified.map((o) => `<li>${esc(o.label)}</li>`).join('')}</ul>`);
  }

  const review = input.review ?? [];
  if (review.length) {
    parts.push(`<h2 class="warn">Needs review (${review.length})</h2><table><tr><th>Crop</th><th>Item</th><th>Reason</th><th>Fill</th><th>AI</th></tr>`);
    for (const r of review) {
      parts.push(`<tr><td>${r.crop ? `<img class="crop" alt="" src="${grayPngDataUrl(r.crop)}">` : ''}</td><td>${esc(label(r.missionKey, r.dayIndex))}</td><td class="warn">${esc(r.reason)}</td><td>${r.fillRatio === null ? '' : pct(r.fillRatio)}</td><td>${aiText(r.value, r.confidence)}</td></tr>`);
    }
    parts.push('</table>');
  }

  if (input.outcomes?.length) {
    parts.push(`<h2>All cells (${input.outcomes.length})</h2><table><tr><th>Crop</th><th>Item</th><th>Page</th><th>Fill</th><th>Decision</th><th>AI</th><th>Sent</th></tr>`);
    for (const o of input.outcomes) {
      const sent = o.cell === null ? '<span class="muted">—</span>' : 'checked' in o.cell ? (o.cell.checked ? '☑' : '☐') : String(o.cell.value ?? '∅');
      parts.push(`<tr><td><img class="crop" alt="" src="${grayPngDataUrl(o.crop)}"></td><td>${esc(label(o.missionKey, o.dayIndex))}</td><td>${o.page + 1}</td><td>${pct(o.fillRatio)}</td><td class="${decisionClass[o.decision] ?? ''}">${esc(o.decision)}${o.override ? ' <span class="pill">override</span>' : ''}</td><td>${aiText(o.value, o.confidence)}</td><td>${sent}</td></tr>`);
    }
    parts.push('</table>');
  }
  parts.push('</body></html>');
  return parts.join('\n');
}

const pct = (r: number): string => `${(r * 100).toFixed(1)}%`;
const aiText = (v: number | null | undefined, c: number | undefined): string =>
  v === undefined && c === undefined ? '' : `${v === null || v === undefined ? '∅' : v}${c !== undefined ? ` <span class="muted">(${Math.round(c * 100)}%)</span>` : ''}`;

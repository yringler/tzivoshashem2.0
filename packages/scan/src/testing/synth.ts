/**
 * Test-only helpers: rasterise a SheetLayout page and "photograph" it (perspective, lighting,
 * blur, noise). Deterministic given the seed. Not shipped to the browser bundle.
 */
import QRCode from 'qrcode';
import {
  ARUCO_4X4_50,
  LAYOUT_VERSION,
  PAGE_LETTER,
  encodeQrPayload,
  fiducialRect,
  type GrayImage,
  type LayoutCell,
  type QrPayload,
  type Rect,
  type RgbaImage,
  type SheetLayout,
} from '@th/core/layout';
import { apply, invert, solveHomography, type Mat3 } from '../homography.js';
import { boxBlur, sampleBilinear, type Point } from '../image.js';

// ───────────────────────── RNG ─────────────────────────

export interface Rng {
  (): number;
  gauss(): number;
  range(a: number, b: number): number;
}

export function makeRng(seed: number): Rng {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = next as Rng;
  rng.gauss = () => {
    const u = Math.max(1e-12, next());
    const v = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  rng.range = (a, b) => a + (b - a) * next();
  return rng;
}

// ───────────────────────── page canvas ─────────────────────────

export class PageCanvas {
  readonly img: GrayImage;
  constructor(
    readonly page: { w: number; h: number },
    readonly pxPerMm: number,
    paper = 245,
  ) {
    const w = Math.round(page.w * pxPerMm);
    const h = Math.round(page.h * pxPerMm);
    this.img = { width: w, height: h, data: new Uint8Array(w * h).fill(paper) };
  }

  /** Wrap an existing page raster (e.g. a rendered print) so marks can be drawn on it. */
  static fromImage(img: GrayImage, page: { w: number; h: number }): PageCanvas {
    const c = new PageCanvas(page, img.width / page.w);
    (c as { img: GrayImage }).img = { width: img.width, height: img.height, data: img.data.slice() };
    return c;
  }

  /** Fill a mm rect (darken-only blend with antialiased edges). */
  fillRect(r: Rect, v: number): void {
    const s = this.pxPerMm;
    const x0 = r.x * s;
    const y0 = r.y * s;
    const x1 = (r.x + r.w) * s;
    const y1 = (r.y + r.h) * s;
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.img.height, Math.ceil(y1)); y++) {
      const cy = Math.min(y + 1, y1) - Math.max(y, y0);
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.img.width, Math.ceil(x1)); x++) {
        const cx = Math.min(x + 1, x1) - Math.max(x, x0);
        this.blend(x, y, v, cx * cy);
      }
    }
  }

  strokeRect(r: Rect, widthMm: number, v: number): void {
    const t = widthMm;
    this.fillRect({ x: r.x, y: r.y, w: r.w, h: t }, v);
    this.fillRect({ x: r.x, y: r.y + r.h - t, w: r.w, h: t }, v);
    this.fillRect({ x: r.x, y: r.y + t, w: t, h: r.h - 2 * t }, v);
    this.fillRect({ x: r.x + r.w - t, y: r.y + t, w: t, h: r.h - 2 * t }, v);
  }

  private blend(x: number, y: number, v: number, alpha: number): void {
    if (alpha <= 0) return;
    const i = y * this.img.width + x;
    const cur = this.img.data[i]!;
    const nv = cur + (Math.min(cur, v) - cur) * Math.min(1, alpha);
    this.img.data[i] = Math.round(nv);
  }

  /** Thick polyline in mm, pencil-like (ink value jittered per pixel). */
  polyline(pts: readonly Point[], widthMm: number, ink: number, rng: Rng, texture = 18): void {
    const s = this.pxPerMm;
    const hw = (widthMm * s) / 2;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = { x: pts[k]!.x * s, y: pts[k]!.y * s };
      const b = { x: pts[k + 1]!.x * s, y: pts[k + 1]!.y * s };
      const minX = Math.max(0, Math.floor(Math.min(a.x, b.x) - hw - 1));
      const maxX = Math.min(this.img.width - 1, Math.ceil(Math.max(a.x, b.x) + hw + 1));
      const minY = Math.max(0, Math.floor(Math.min(a.y, b.y) - hw - 1));
      const maxY = Math.min(this.img.height - 1, Math.ceil(Math.max(a.y, b.y) + hw + 1));
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const L2 = dx * dx + dy * dy || 1;
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / L2));
          const d = Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
          const alpha = hw + 0.5 - d;
          if (alpha > 0) this.blend(x, y, ink + rng.gauss() * texture, alpha);
        }
      }
    }
  }

  dot(c: Point, rMm: number, ink: number): void {
    const s = this.pxPerMm;
    const R = rMm * s;
    const cx = c.x * s;
    const cy = c.y * s;
    for (let y = Math.floor(cy - R - 1); y <= Math.ceil(cy + R + 1); y++) {
      for (let x = Math.floor(cx - R - 1); x <= Math.ceil(cx + R + 1); x++) {
        if (x < 0 || y < 0 || x >= this.img.width || y >= this.img.height) continue;
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        this.blend(x, y, ink, R + 0.5 - d);
      }
    }
  }
}

/** Draw fiducials `ids` (default the four corners, like a sheet printed before ids 4 and 5). */
export function drawFiducials(c: PageCanvas, ids: readonly number[] = [0, 1, 2, 3]): void {
  for (const id of ids) {
    const r = fiducialRect(id, c.page);
    const m = r.w / 6;
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 6; col++) {
        const border = row === 0 || col === 0 || row === 5 || col === 5;
        const white = !border && ARUCO_4X4_50[id]![row - 1]![col - 1] === 1;
        if (!white) c.fillRect({ x: r.x + col * m, y: r.y + row * m, w: m, h: m }, 15);
      }
    }
  }
}

/** QR in `rect` with a 2-module quiet zone inside the rect (as print/ does). */
export function drawQr(c: PageCanvas, rect: Rect, text: string): void {
  const q = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = q.modules.size;
  const m = rect.w / (n + 4);
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      if (q.modules.get(r, col)) c.fillRect({ x: rect.x + (col + 2) * m, y: rect.y + (r + 2) * m, w: m, h: m }, 15);
    }
  }
}

export function drawCellOutlines(c: PageCanvas, layout: SheetLayout, page: number, gray = 170): void {
  for (const cell of layout.cells) {
    if (cell.page !== page) continue;
    if (cell.kind === 'checkbox') c.strokeRect(cell.rect, 0.3, gray);
    else for (const d of cell.digitRects) c.strokeRect(d, 0.3, gray);
  }
}

export type MarkKind = 'check' | 'x' | 'scribble' | 'fill' | 'dot' | 'smallCheck' | 'digits' | 'none';

/** Pencil mark inside (and a bit beyond) a cell's rect. */
export function drawMark(c: PageCanvas, cell: LayoutCell, kind: MarkKind, rng: Rng): void {
  const r = cell.rect;
  const ink = rng.range(70, 160);
  const w = rng.range(0.5, 0.8);
  const P = (fx: number, fy: number): Point => ({
    x: r.x + r.w * (fx + rng.gauss() * 0.03),
    y: r.y + r.h * (fy + rng.gauss() * 0.03),
  });
  switch (kind) {
    case 'none':
      return;
    case 'check':
      c.polyline([P(0.12, 0.5), P(0.25, 0.62), P(0.42, 0.85), P(0.62, 0.45), P(0.95, -0.1)], w, ink, rng);
      return;
    case 'smallCheck':
      c.polyline([P(0.3, 0.5), P(0.45, 0.72), P(0.75, 0.25)], w, ink, rng);
      return;
    case 'x':
      c.polyline([P(0.08, 0.1), P(0.92, 0.9)], w, ink, rng);
      c.polyline([P(0.9, 0.08), P(0.1, 0.92)], w, ink, rng);
      return;
    case 'scribble': {
      const pts: Point[] = [];
      for (let k = 0; k < 14; k++) pts.push(P(k % 2 ? 0.85 : 0.15, 0.12 + (0.76 * k) / 13));
      c.polyline(pts, w + 0.4, ink, rng);
      return;
    }
    case 'fill': {
      // Coloured in solid, spilling a little past the box (dense back-and-forth strokes).
      const pts: Point[] = [];
      for (let k = 0; k < 30; k++) pts.push(P(k % 2 ? 1.05 : -0.05, -0.05 + (1.1 * k) / 29));
      c.polyline(pts, w + 0.4, ink, rng, 10);
      return;
    }
    case 'dot':
      c.dot(P(rng.range(0.3, 0.7), rng.range(0.3, 0.7)), rng.range(0.2, 0.35), rng.range(120, 170));
      return;
    case 'digits': {
      if (cell.kind !== 'number') return;
      const nDigits = 1 + Math.floor(rng() * cell.digitRects.length);
      const boxes = cell.digitRects.slice(cell.digitRects.length - nDigits);
      for (const d of boxes) {
        const Q = (fx: number, fy: number): Point => ({ x: d.x + d.w * (fx + rng.gauss() * 0.03), y: d.y + d.h * (fy + rng.gauss() * 0.03) });
        // A "2"-ish or "7"-ish glyph.
        if (rng() < 0.5) c.polyline([Q(0.25, 0.2), Q(0.75, 0.2), Q(0.4, 0.85)], w, ink, rng);
        else c.polyline([Q(0.25, 0.3), Q(0.5, 0.15), Q(0.75, 0.3), Q(0.25, 0.85), Q(0.78, 0.85)], w, ink, rng);
      }
      return;
    }
  }
}

export interface SheetSpec {
  layout: SheetLayout;
  qr: QrPayload;
  page?: number;
  /** Mark per cell index (index into layout.cells); missing ⇒ none. */
  marks: Map<number, MarkKind>;
  seed: number;
  pxPerMm?: number;
}

/** Rasterise the printed + pencilled page. */
export function renderSheet(spec: SheetSpec): GrayImage {
  const page = spec.page ?? 0;
  const c = new PageCanvas(spec.layout.page, spec.pxPerMm ?? 10);
  const rng = makeRng(spec.seed);
  drawFiducials(c);
  drawQr(c, spec.layout.qrRect, encodeQrPayload(spec.qr));
  drawCellOutlines(c, spec.layout, page);
  spec.layout.cells.forEach((cell, i) => {
    if (cell.page !== page) return;
    drawMark(c, cell, spec.marks.get(i) ?? 'none', rng);
  });
  return c.img;
}

// ───────────────────────── photograph ─────────────────────────

export interface PhotoOptions {
  seed: number;
  /** Approximate page height in the photo, px. */
  pageHeightPx?: number;
  /** In-plane rotation, degrees. */
  rotationDeg?: number;
  /** Keystone strength (0 = none, 0.1 = top edge 10% narrower than bottom). */
  keystone?: number;
  /** Additional random corner jitter as a fraction of page width. */
  jitter?: number;
  rotate180?: boolean;
  /** Illumination: darkest corner multiplier (1 = flat). */
  lightMin?: number;
  /** Box blur radius px (0 = none). */
  blur?: number;
  /** Gaussian noise sigma. */
  noise?: number;
  /** Fraction of the page height added as margin around it. */
  margin?: number;
  /**
   * Cast shadow (a hand or the phone): a half-plane through a random point of the page at a random
   * angle, multiplied by `1 - depth`, with a soft edge `softness` (fraction of page height) wide.
   */
  shadow?: { depth: number; softness: number };
  /** Radial falloff: corners are multiplied by `1 - vignette`. */
  vignette?: number;
  /** Overall exposure multiplier (0.4 = a dim room: paper ends up ~100 instead of ~245). */
  exposure?: number;
  /** Shot-like noise: sigma grows with sqrt(brightness), sigma = shotNoise × sqrt(v / 255). */
  shotNoise?: number;
  /**
   * Radial lens distortion k (barrel for k > 0): a photo pixel at normalised radius r (1 = frame
   * corner) shows the scene point at r × (1 + k r²). Bends straight lines, which the corner-marker
   * homography cannot model, so boxes mid-page land off their layout position.
   */
  lens?: number;
  /** Phone-style unsharp mask amount (bright/dark halos beside edges), radius 2 px. */
  sharpen?: number;
}

export interface Photo {
  image: RgbaImage;
  /** Page mm → photo px. */
  H: Mat3;
}

export function photograph(pageImg: GrayImage, page: { w: number; h: number }, opts: PhotoOptions): Photo {
  const rng = makeRng(opts.seed);
  const ph = opts.pageHeightPx ?? 2600;
  const s = ph / page.h;
  const pw = page.w * s;
  const margin = (opts.margin ?? 0.08) * ph;
  const k = opts.keystone ?? 0;
  const j = (opts.jitter ?? 0) * pw;
  // Page corners in an upright frame centred at the origin, with keystone + jitter.
  const local: Point[] = [
    { x: -pw / 2 * (1 - k), y: -ph / 2 },
    { x: pw / 2 * (1 - k), y: -ph / 2 },
    { x: pw / 2, y: ph / 2 },
    { x: -pw / 2, y: ph / 2 },
  ].map((p) => ({ x: p.x + rng.gauss() * j, y: p.y + rng.gauss() * j }));
  const th = (((opts.rotationDeg ?? 0) + (opts.rotate180 ? 180 : 0)) * Math.PI) / 180;
  const ct = Math.cos(th);
  const st = Math.sin(th);
  const rot = local.map((p) => ({ x: p.x * ct - p.y * st, y: p.x * st + p.y * ct }));
  const minX = Math.min(...rot.map((p) => p.x));
  const minY = Math.min(...rot.map((p) => p.y));
  const W = Math.round(Math.max(...rot.map((p) => p.x)) - minX + 2 * margin);
  const Hh = Math.round(Math.max(...rot.map((p) => p.y)) - minY + 2 * margin);
  const cx = W / 2;
  const cy = Hh / 2;
  const dst = rot.map((p) => ({ x: p.x - minX + margin, y: p.y - minY + margin }));
  const src: Point[] = [
    { x: 0, y: 0 },
    { x: page.w, y: 0 },
    { x: page.w, y: page.h },
    { x: 0, y: page.h },
  ];
  const H = solveHomography(src, dst);
  const Hinv = invert(H);
  const rs = pageImg.width / page.w;
  const lightMin = opts.lightMin ?? 1;
  const ga = rng.range(0, 2 * Math.PI);
  const gdx = Math.cos(ga);
  const gdy = Math.sin(ga);
  const diag = Math.hypot(W, Hh) / 2;
  // Shadow edge: through a random point of the page's middle, at a random angle.
  const sh = opts.shadow;
  const srng = makeRng(opts.seed ^ 0x5bd1e995); // own stream: existing photos stay bit-identical
  const sa = srng.range(0, 2 * Math.PI);
  const snx = Math.cos(sa);
  const sny = Math.sin(sa);
  const sp = apply(H, page.w * srng.range(0.3, 0.7), page.h * srng.range(0.3, 0.7));
  const soft = Math.max(1, (sh?.softness ?? 0) * ph);
  const vig = opts.vignette ?? 0;
  const exposure = opts.exposure ?? 1;
  const lens = opts.lens ?? 0;
  const out = new Uint8Array(W * Hh);
  for (let y = 0; y < Hh; y++) {
    for (let x = 0; x < W; x++) {
      let qx = x + 0.5;
      let qy = y + 0.5;
      if (lens) {
        const f = 1 + (lens * ((qx - cx) ** 2 + (qy - cy) ** 2)) / (diag * diag);
        qx = cx + (qx - cx) * f;
        qy = cy + (qy - cy) * f;
      }
      const p = apply(Hinv, qx, qy);
      let v: number;
      if (p.x >= 0 && p.y >= 0 && p.x < page.w && p.y < page.h) v = sampleBilinear(pageImg, p.x * rs, p.y * rs);
      else v = 95 + 10 * Math.sin(x * 0.05) * Math.cos(y * 0.031);
      // Linear light gradient across the frame, from lightMin to 1.
      const tpos = (((x - cx) * gdx + (y - cy) * gdy) / diag + 1) / 2;
      v *= lightMin + (1 - lightMin) * tpos;
      if (sh) {
        const d = ((x - sp.x) * snx + (y - sp.y) * sny) / soft; // <0 inside the shadow
        const t = d <= -0.5 ? 1 : d >= 0.5 ? 0 : 0.5 - d; // linear ramp across the soft edge
        v *= 1 - sh.depth * (t * t * (3 - 2 * t));
      }
      if (vig) {
        const r2 = ((x - cx) ** 2 + (y - cy) ** 2) / (diag * diag);
        v *= 1 - vig * r2;
      }
      v *= exposure;
      out[y * W + x] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
  let g: GrayImage = { width: W, height: Hh, data: out };
  if (opts.blur) g = boxBlur(g, opts.blur);
  if (opts.sharpen) {
    const b = boxBlur(g, 2);
    const a = opts.sharpen;
    const d = new Uint8Array(g.data.length);
    for (let i = 0; i < d.length; i++) d[i] = Math.max(0, Math.min(255, Math.round(g.data[i]! + a * (g.data[i]! - b.data[i]!))));
    g = { width: W, height: Hh, data: d };
  }
  const sigma = opts.noise ?? 0;
  const shot = opts.shotNoise ?? 0;
  const rgba = new Uint8ClampedArray(W * Hh * 4);
  for (let i = 0; i < W * Hh; i++) {
    const g0 = g.data[i]!;
    const v = g0 + (sigma ? rng.gauss() * sigma : 0) + (shot ? rng.gauss() * shot * Math.sqrt(g0 / 255) : 0);
    rgba[i * 4] = v * 1.0 + 3;
    rgba[i * 4 + 1] = v * 0.98;
    rgba[i * 4 + 2] = v * 0.92;
    rgba[i * 4 + 3] = 255;
  }
  return { image: { width: W, height: Hh, data: rgba }, H };
}

// ───────────────────────── a small hand-made layout ─────────────────────────

/** Minimal Letter layout: 10 daily rows × 7 boxes, 4 weekly boxes, 2 number combs. */
export function makeTestLayout(layoutHash = 'testhash'): SheetLayout {
  const cells: LayoutCell[] = [];
  const box = 9;
  for (let row = 0; row < 10; row++) {
    for (let d = 0; d < 7; d++) {
      cells.push({ kind: 'checkbox', page: 0, missionKey: `0:${row}`, dayIndex: d, rect: { x: 80 + d * 17, y: 45 + row * 12, w: box, h: box } });
    }
  }
  for (let k = 0; k < 4; k++) {
    cells.push({ kind: 'checkbox', page: 0, missionKey: `1:${k}`, rect: { x: 80 + (k % 2) * 60, y: 172 + Math.floor(k / 2) * 14, w: box, h: box } });
  }
  for (let k = 0; k < 2; k++) {
    const x = 60 + k * 70;
    const y = 210;
    const digitRects: Rect[] = [0, 1, 2].map((d) => ({ x: x + d * 8, y, w: 8, h: 10 }));
    cells.push({ kind: 'number', page: 0, missionKey: `2:${k}`, rect: { x, y, w: 24, h: 10 }, digitRects });
  }
  return {
    v: LAYOUT_VERSION,
    layoutHash,
    page: { w: PAGE_LETTER.w, h: PAGE_LETTER.h },
    pages: 1,
    qrRect: { x: PAGE_LETTER.w - 8 - 14 - 3 - 2 - 26, y: 8, w: 26, h: 26 },
    cells,
    missions: [],
  };
}

/** Deterministic random marks: clear marks on some boxes, faint dots on others. */
export function randomMarks(layout: SheetLayout, seed: number, page = 0): Map<number, MarkKind> {
  const rng = makeRng(seed);
  const marks = new Map<number, MarkKind>();
  layout.cells.forEach((cell, i) => {
    if (cell.page !== page) return;
    const r = rng();
    if (cell.kind === 'number') {
      marks.set(i, r < 0.6 ? 'digits' : r < 0.75 ? 'dot' : 'none');
      return;
    }
    marks.set(i, r < 0.2 ? 'check' : r < 0.3 ? 'x' : r < 0.38 ? 'scribble' : r < 0.45 ? 'smallCheck' : r < 0.55 ? 'dot' : 'none');
  });
  return marks;
}
